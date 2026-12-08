package server_test

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/vinhthang/rex-webui/internal/auth"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/hub"
	"github.com/vinhthang/rex-webui/internal/server"
)

func TestServerRoutesHealthMetricsHostsAndMe(t *testing.T) {
	h := hub.New([]config.HostSpec{{ID: "arm10", Label: "arm10", Endpoint: "ssh-exec://arm10"}}, nil)
	guard := auth.NewGuard(auth.Options{
		DevLocal:      false,
		ProxySecret:   "proxy-secret-xyz",
		AllowedEmails: []string{"thanghv@gmail.com"},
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
	req.Header.Set("X-Auth-Request-Email", "thanghv@gmail.com")
	rec = httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/me got %d", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil || payload["email"] != "thanghv@gmail.com" {
		t.Fatalf("unexpected /api/me payload: %s (%v)", rec.Body.String(), err)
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
		for _, must := range []string{"default-src 'self'", "'wasm-unsafe-eval'", "frame-ancestors 'none'"} {
			if !strings.Contains(csp, must) {
				t.Fatalf("%s CSP=%q missing %q", p, csp, must)
			}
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
	h := hub.New([]config.HostSpec{{ID: "arm10", Label: "arm10"}}, nil)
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
