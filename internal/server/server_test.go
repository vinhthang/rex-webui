package server_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/vinhthang/rex-webui/internal/auth"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/hub"
	"github.com/vinhthang/rex-webui/internal/server"
)

func TestServerRoutesHealthMetricsHostsAndMe(t *testing.T) {
	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm", Endpoint: "ssh-exec://host-arm"}}, nil)
	guard := auth.NewGuard(auth.Options{
		DevLocal:      false,
		ProxySecret:   "proxy-secret-xyz",
		AllowedEmails: []string{"ops@example.com"},
		PublicPaths:   map[string]bool{"/api/health": true, "/metrics": true},
	})
	s := server.New(config.Config{Port: 8767}, guard, h, nil, nil)

	// /api/health open
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"ok"`) {
		t.Fatalf("/api/health got (%d, %s)", rec.Code, rec.Body.String())
	}

	// /metrics open
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "rex_webui_hosts_total") {
		t.Fatalf("/metrics got (%d, %s)", rec.Code, rec.Body.String())
	}

	// /api/hosts blocked without secret
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/hosts", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("/api/hosts unauth got %d", rec.Code)
	}

	// /api/me with secret + email returns authenticated profile
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("X-Proxy-Auth-Secret", "proxy-secret-xyz")
	req.Header.Set("X-Auth-Request-Email", "ops@example.com")
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/me got %d", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil || payload["email"] != "ops@example.com" {
		t.Fatalf("unexpected /api/me payload: %s (%v)", rec.Body.String(), err)
	}
	if payload["version"] != "0.6.0" || payload["commit"] != "dev" {
		t.Fatalf("unexpected default build metadata: %s", rec.Body.String())
	}
	if _, hasBuildTime := payload["build_time"]; hasBuildTime {
		t.Fatalf("unexpected build time without a build stamp: %s", rec.Body.String())
	}
}

func TestMeReturnsConfiguredBuildMetadata(t *testing.T) {
	cfg := config.Config{
		DevLocal:     true,
		RexVersion:   "0.6.1",
		RexCommit:    "6dce7f3d75b4",
		RexBuildTime: "2026-12-08T08:00:00Z",
	}
	s := server.New(cfg, nil, hub.New(nil, nil), nil, nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/me", nil))
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("unexpected /api/me response: %d %s (%v)", rec.Code, rec.Body.String(), err)
	}
	if payload["version"] != cfg.RexVersion || payload["commit"] != cfg.RexCommit || payload["build_time"] != cfg.RexBuildTime {
		t.Fatalf("unexpected configured build metadata: %s", rec.Body.String())
	}
}

func TestStaticIndexNoStoreAndHashedAssetsImmutable(t *testing.T) {
	staticFS := fstest.MapFS{
		"index.html":        {Data: []byte("<html></html>")},
		"ghostsnp.wasm":     {Data: []byte{0x00, 0x61, 0x73, 0x6d}},
		"assets/app-123.js": {Data: []byte("console.log(1)")},
	}
	s := server.New(config.Config{Port: 8767, DevLocal: true}, nil, hub.New(nil, nil), nil, staticFS)
	h := s.Handler()

	recRoot := httptest.NewRecorder()
	h.ServeHTTP(recRoot, httptest.NewRequest(http.MethodGet, "/", nil))
	if cc := recRoot.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") || !strings.Contains(cc, "no-cache") {
		t.Fatalf("GET / Cache-Control=%q want no-cache + no-store", cc)
	}

	recWasm := httptest.NewRecorder()
	h.ServeHTTP(recWasm, httptest.NewRequest(http.MethodGet, "/ghostsnp.wasm", nil))
	if cc := recWasm.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Fatalf("GET /ghostsnp.wasm Cache-Control=%q want no-store", cc)
	}

	recAsset := httptest.NewRecorder()
	h.ServeHTTP(recAsset, httptest.NewRequest(http.MethodGet, "/assets/app-123.js", nil))
	if cc := recAsset.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
		t.Fatalf("GET /assets/app-123.js Cache-Control=%q want immutable", cc)
	}
}

func TestSecurityHeadersOnStaticAndAPIRoutes(t *testing.T) {
	staticFS := fstest.MapFS{"index.html": {Data: []byte("<html></html>")}}
	s := server.New(config.Config{Port: 8767, DevLocal: true}, nil, hub.New(nil, nil), nil, staticFS)
	h := s.Handler()

	for _, p := range []string{"/", "/api/health"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if got := rec.Header().Get("X-Frame-Options"); got != "DENY" {
			t.Fatalf("%s X-Frame-Options=%q want DENY", p, got)
		}
		if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("%s X-Content-Type-Options=%q want nosniff", p, got)
		}
		if got := rec.Header().Get("Referrer-Policy"); got != "strict-origin-when-cross-origin" {
			t.Fatalf("%s Referrer-Policy=%q", p, got)
		}
		csp := rec.Header().Get("Content-Security-Policy")
		for _, must := range []string{"default-src 'self'", "'wasm-unsafe-eval'", "frame-ancestors 'none'", "manifest-src 'self'", "worker-src 'self'"} {
			if !strings.Contains(csp, must) {
				t.Fatalf("%s CSP=%q missing %q", p, csp, must)
			}
		}
	}
}

func TestStaticServiceWorkerAndAppIcon(t *testing.T) {
	staticFS := fstest.MapFS{
		"sw.js":        {Data: []byte("self.skipWaiting();")},
		"icon-192.png": {Data: []byte("\x89PNG\r\n\x1a\n")},
	}
	s := server.New(config.Config{DevLocal: true}, nil, hub.New(nil, nil), nil, staticFS)
	for _, tt := range []struct {
		path        string
		contentType string
		scope       string
	}{
		{"/sw.js", "text/javascript", "/"},
		{"/icon-192.png", "image/png", ""},
	} {
		t.Run(tt.path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tt.path, nil))
			if rec.Code != http.StatusOK {
				t.Fatalf("GET %s = %d: %s", tt.path, rec.Code, rec.Body.String())
			}
			if got := rec.Header().Get("Content-Type"); !strings.Contains(got, tt.contentType) {
				t.Errorf("Content-Type = %q, want %q", got, tt.contentType)
			}
			if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, "no-store") {
				t.Errorf("Cache-Control = %q, want no-store", got)
			}
			if got := rec.Header().Get("Service-Worker-Allowed"); got != tt.scope {
				t.Errorf("Service-Worker-Allowed = %q, want %q", got, tt.scope)
			}
		})
	}
}

func TestWebManifestUsesManifestContentTypeAndNoStore(t *testing.T) {
	staticFS := fstest.MapFS{
		"manifest.webmanifest": {Data: []byte(`{"name":"Rex WebUI","display":"standalone"}`)},
	}
	s := server.New(config.Config{DevLocal: true}, nil, hub.New(nil, nil), nil, staticFS)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /manifest.webmanifest = %d: %s", rec.Code, rec.Body.String())
	}
	for header, want := range map[string]string{
		"Content-Type":            "application/manifest+json",
		"Cache-Control":           "no-store",
		"Content-Security-Policy": "manifest-src 'self'",
	} {
		if got := rec.Header().Get(header); !strings.Contains(got, want) {
			t.Errorf("%s = %q, want it to contain %q", header, got, want)
		}
	}
}

func TestFleetSSEEmitsHeartbeatComments(t *testing.T) {
	h := hub.New(nil, nil)
	s := server.NewWithOptions(config.Config{Port: 8767, DevLocal: true}, nil, h, nil, nil, server.Options{
		SSEHeartbeat: 30 * time.Millisecond,
	})
	ts := httptest.NewServer(s.Handler())
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/fleet/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		if scanner.Text() == ": ping" {
			return
		}
	}
	t.Fatalf("did not receive SSE heartbeat comment ': ping' (err=%v)", scanner.Err())
}

func TestMetricsProtectedOnMainMuxAndServedOnMetricsHandler(t *testing.T) {
	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, nil)
	guard := auth.NewGuard(auth.Options{
		DevLocal:      false,
		ProxySecret:   "proxy-auth-val",
		AllowedEmails: []string{"user@example.com"},
		PublicPaths:   map[string]bool{"/api/health": true},
	})
	s := server.New(config.Config{Port: 8767}, guard, h, nil, nil)

	// Main handler must block unauthenticated /metrics
	recMain := httptest.NewRecorder()
	s.Handler().ServeHTTP(recMain, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if recMain.Code != http.StatusUnauthorized {
		t.Fatalf("main /metrics unauth got %d want 401", recMain.Code)
	}

	// Dedicated MetricsHandler serves /metrics and /api/health, not /api/hosts
	mh := s.MetricsHandler()
	recM := httptest.NewRecorder()
	mh.ServeHTTP(recM, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if recM.Code != http.StatusOK || !strings.Contains(recM.Body.String(), "rex_webui_hosts_total") {
		t.Fatalf("MetricsHandler /metrics got (%d, %s)", recM.Code, recM.Body.String())
	}
	recH := httptest.NewRecorder()
	mh.ServeHTTP(recH, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if recH.Code != http.StatusOK {
		t.Fatalf("MetricsHandler /api/health got %d want 200", recH.Code)
	}
	recHosts := httptest.NewRecorder()
	mh.ServeHTTP(recHosts, httptest.NewRequest(http.MethodGet, "/api/hosts", nil))
	if recHosts.Code != http.StatusNotFound {
		t.Fatalf("MetricsHandler /api/hosts got %d want 404", recHosts.Code)
	}
}

func TestServerEdgePathsAndSSEDefaultHeartbeat(t *testing.T) {
	// 1. SSE with default SSEHeartbeat=0 must not panic on NewTicker(0)
	sZero := server.New(config.Config{
		Port:     8767,
		DevLocal: true,
		Hosts:    []config.HostSpec{{ID: "host-arm", Label: "host-arm"}},
	}, nil, hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, nil), nil, fstest.MapFS{})
	ts := httptest.NewServer(sZero.Handler())
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/fleet/events", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	// 2. Empty static FS returns 404 when index.html is missing
	rec404 := httptest.NewRecorder()
	sZero.Handler().ServeHTTP(rec404, httptest.NewRequest(http.MethodGet, "/missing", nil))
	if rec404.Code != http.StatusNotFound {
		t.Fatalf("missing index.html got %d want 404", rec404.Code)
	}

	// 3. proxyHostWS returns 503 when dial == nil, and 404 for unknown host when dial != nil
	rec503 := httptest.NewRecorder()
	sZero.Handler().ServeHTTP(rec503, httptest.NewRequest(http.MethodGet, "/api/hosts/host-arm/control", nil))
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("nil dialer got %d want 503", rec503.Code)
	}
	sDial := server.New(config.Config{Port: 8767, DevLocal: true}, nil, hub.New(nil, nil), func(context.Context, config.HostSpec) (net.Conn, error) {
		return nil, context.DeadlineExceeded
	}, nil)
	recUnknown := httptest.NewRecorder()
	sDial.Handler().ServeHTTP(recUnknown, httptest.NewRequest(http.MethodGet, "/api/hosts/unknown/data", nil))
	if recUnknown.Code != http.StatusNotFound {
		t.Fatalf("unknown host got %d want 404", recUnknown.Code)
	}

	// 4. Metrics counts online hosts accurately
	mockCtrl := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer c.CloseNow()
		var hello map[string]any
		if err := wsjson.Read(r.Context(), c, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), c, map[string]any{"type": "welcome", "api_revision": 31})
		var reqObj struct {
			ID string `json:"id"`
		}
		if err := wsjson.Read(r.Context(), c, &reqObj); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), c, map[string]any{"type": "response", "id": reqObj.ID, "seq": 0, "payload": map[string]any{"sessions": []any{}}})
		<-r.Context().Done()
	}))
	defer mockCtrl.Close()

	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", mockCtrl.Listener.Addr().String())
	})
	hCtx, hCancel := context.WithCancel(context.Background())
	defer hCancel()
	go h.Run(hCtx)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if snap := h.Snapshot(); len(snap.Hosts) == 1 && snap.Hosts[0].Status == "online" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	sOnline := server.New(config.Config{Port: 8767, DevLocal: true}, nil, h, nil, nil)
	recMetrics := httptest.NewRecorder()
	sOnline.MetricsHandler().ServeHTTP(recMetrics, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if !strings.Contains(recMetrics.Body.String(), "rex_webui_hosts_online 1") {
		t.Fatalf("expected rex_webui_hosts_online 1, got:\n%s", recMetrics.Body.String())
	}
}
