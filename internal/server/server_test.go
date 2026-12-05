package server_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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
