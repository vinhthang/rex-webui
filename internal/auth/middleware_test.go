package auth_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/vinhthang/rex-webui/internal/auth"
)

func TestMiddlewareEnforcesZeroTrustProxySecretEmailAndOrigin(t *testing.T) {
	okHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := auth.UserFromContext(r.Context())
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(user))
	})

	guard := auth.NewGuard(auth.Options{
		DevLocal:       false,
		ProxySecret:    "s3cr3t-proxy-token",
		AllowedEmails:  []string{"thanghv@gmail.com"},
		AllowedOrigins: []string{"https://rex.vinhthang.dev"},
		PublicPaths:    map[string]bool{"/api/health": true, "/metrics": true},
	})
	srv := guard.Wrap(okHandler)

	// 1. Public health endpoint allows unauthenticated check even with spoofed headers
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Header.Set("X-Auth-Request-Email", "attacker@evil.example")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("/api/health code=%d want 200", rec.Code)
	}

	// 2. Spoofed email without X-Proxy-Auth-Secret is rejected 401
	req = httptest.NewRequest(http.MethodGet, "/api/hosts", nil)
	req.Header.Set("X-Auth-Request-Email", "thanghv@gmail.com")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing secret code=%d want 401", rec.Code)
	}

	// 3. Valid secret + unallowlisted email is rejected 403
	req = httptest.NewRequest(http.MethodGet, "/api/hosts", nil)
	req.Header.Set("X-Proxy-Auth-Secret", "s3cr3t-proxy-token")
	req.Header.Set("X-Auth-Request-Email", "stranger@evil.example")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("disallowed email code=%d want 403", rec.Code)
	}

	// 4. WebSocket upgrade with wrong Origin is rejected 403
	req = httptest.NewRequest(http.MethodGet, "/api/hosts/arm10/control", nil)
	req.Header.Set("X-Proxy-Auth-Secret", "s3cr3t-proxy-token")
	req.Header.Set("X-Auth-Request-Email", "thanghv@gmail.com")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bad WS origin code=%d want 403", rec.Code)
	}

	// 5. Valid secret + allowlisted email + matching origin passes
	req = httptest.NewRequest(http.MethodGet, "/api/hosts/arm10/control", nil)
	req.Header.Set("X-Proxy-Auth-Secret", "s3cr3t-proxy-token")
	req.Header.Set("X-Auth-Request-Email", "ThangHV@gmail.com")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Origin", "https://rex.vinhthang.dev")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Body.String() != "thanghv@gmail.com" {
		t.Fatalf("valid request got (%d, %q)", rec.Code, rec.Body.String())
	}
}

func TestDevLocalRejectsExternalOriginOnWebSocket(t *testing.T) {
	guard := auth.NewGuard(auth.Options{DevLocal: true})
	srv := guard.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/api/hosts/arm10/control", nil)
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Origin", "https://evil.example")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("dev-local evil origin got %d want 403", rec.Code)
	}

	req.Header.Set("Origin", "http://127.0.0.1:8767")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dev-local 127.0.0.1 origin got %d want 200", rec.Code)
	}

	req.Header.Set("Origin", "http://localhost:8767")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("dev-local localhost origin got %d want 200", rec.Code)
	}

	// Missing Origin on WS must fail 403
	req.Header.Del("Origin")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("dev-local missing origin got %d want 403", rec.Code)
	}

	// Invalid Origin URL must fail 403
	req.Header.Set("Origin", "://not a url")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("dev-local malformed origin got %d want 403", rec.Code)
	}
}
