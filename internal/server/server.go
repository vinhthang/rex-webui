package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/vinhthang/rex-webui/internal/auth"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/hub"
	"github.com/vinhthang/rex-webui/internal/version"
	"github.com/vinhthang/rex-webui/internal/wsproxy"
)

type DialFunc func(ctx context.Context, host config.HostSpec) (net.Conn, error)

type Options struct {
	SSEHeartbeat time.Duration
}

type Server struct {
	cfg          config.Config
	guard        *auth.Guard
	hub          *hub.Hub
	dial         DialFunc
	static       fs.FS
	hosts        map[string]config.HostSpec
	sseHeartbeat time.Duration
}

func New(cfg config.Config, guard *auth.Guard, h *hub.Hub, dial DialFunc, staticFS fs.FS) *Server {
	return NewWithOptions(cfg, guard, h, dial, staticFS, Options{})
}

func NewWithOptions(cfg config.Config, guard *auth.Guard, h *hub.Hub, dial DialFunc, staticFS fs.FS, opts Options) *Server {
	_ = mime.AddExtensionType(".wasm", "application/wasm")
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json")
	if opts.SSEHeartbeat <= 0 {
		opts.SSEHeartbeat = 20 * time.Second
	}
	byID := make(map[string]config.HostSpec, len(cfg.Hosts))
	for _, hs := range cfg.Hosts {
		byID[hs.ID] = hs
	}
	return &Server{
		cfg:          cfg,
		guard:        guard,
		hub:          h,
		dial:         dial,
		static:       staticFS,
		hosts:        byID,
		sseHeartbeat: opts.SSEHeartbeat,
	}
}

const contentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) MetricsHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /metrics", s.handleMetrics)
	return withSecurityHeaders(mux)
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /metrics", s.handleMetrics)
	mux.HandleFunc("GET /api/me", s.handleMe)
	mux.HandleFunc("GET /api/hosts", s.handleHosts)
	mux.HandleFunc("GET /api/fleet/events", s.handleFleetSSE)
	mux.HandleFunc("GET /api/hosts/{hostId}/control", s.handleControlWS)
	mux.HandleFunc("GET /api/hosts/{hostId}/data", s.handleDataWS)
	mux.HandleFunc("/", s.handleStatic)

	var handler http.Handler = mux
	if s.guard != nil {
		handler = s.guard.Wrap(mux)
	}
	return withSecurityHeaders(handler)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"status":"ok"}`))
}

func (s *Server) handleMetrics(w http.ResponseWriter, _ *http.Request) {
	snap := s.hub.Snapshot()
	online := 0
	for _, h := range snap.Hosts {
		if h.Status == "online" {
			online++
		}
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	fmt.Fprintf(w, "# TYPE rex_webui_hosts_total gauge\nrex_webui_hosts_total %d\n", len(snap.Hosts))
	fmt.Fprintf(w, "# TYPE rex_webui_hosts_online gauge\nrex_webui_hosts_online %d\n", online)
	fmt.Fprintf(w, "# TYPE rex_webui_attention_items gauge\nrex_webui_attention_items %d\n", len(snap.Attention))
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	appVersion := s.cfg.RexVersion
	if appVersion == "" {
		appVersion = version.AppVersion
	}
	commit := s.cfg.RexCommit
	if commit == "" {
		commit = version.ShortCommit()
	}
	payload := map[string]any{
		"email":     auth.UserFromContext(r.Context()),
		"dev_local": s.cfg.DevLocal,
		"version":   appVersion,
		"commit":    commit,
	}
	if s.cfg.RexBuildTime != "" {
		payload["build_time"] = s.cfg.RexBuildTime
	}
	_ = json.NewEncoder(w).Encode(payload)
}

func (s *Server) handleHosts(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(s.hub.Snapshot())
}

func (s *Server) handleFleetSSE(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	writeSnap := func(snap hub.FleetSnapshot) {
		b, _ := json.Marshal(snap)
		_, _ = fmt.Fprintf(w, "event: fleet\ndata: %s\n\n", b)
		flusher.Flush()
	}

	writeSnap(s.hub.Snapshot())
	ch, unsub := s.hub.Subscribe()
	defer unsub()

	ticker := time.NewTicker(s.sseHeartbeat)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case snap, ok := <-ch:
			if !ok {
				return
			}
			writeSnap(snap)
		}
	}
}

func (s *Server) handleControlWS(w http.ResponseWriter, r *http.Request) {
	s.proxyHostWS(w, r, "/api/control")
}

func (s *Server) handleDataWS(w http.ResponseWriter, r *http.Request) {
	s.proxyHostWS(w, r, "/api/data")
}

func (s *Server) proxyHostWS(w http.ResponseWriter, r *http.Request, upstreamPath string) {
	if s.dial == nil {
		http.Error(w, "dialer unconfigured", http.StatusServiceUnavailable)
		return
	}
	hostID := r.PathValue("hostId")
	spec, ok := s.hosts[hostID]
	if !ok {
		http.Error(w, "unknown host", http.StatusNotFound)
		return
	}
	wsproxy.ServeHTTP(w, r, func(ctx context.Context) (net.Conn, error) {
		return s.dial(ctx, spec)
	}, upstreamPath)
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if s.static == nil {
		http.NotFound(w, r)
		return
	}
	clean := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if clean == "" || clean == "." {
		clean = "index.html"
	}
	f, err := s.static.Open(clean)
	if err != nil {
		// SPA fallback for client routes
		clean = "index.html"
		f, err = s.static.Open(clean)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	_ = f.Close()
	if strings.HasPrefix(clean, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
	}
	switch path.Ext(clean) {
	case ".wasm":
		w.Header().Set("Content-Type", "application/wasm")
	case ".webmanifest":
		w.Header().Set("Content-Type", "application/manifest+json")
	}
	if clean == "sw.js" {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Service-Worker-Allowed", "/")
	}
	http.ServeFileFS(w, r, s.static, clean)
}
