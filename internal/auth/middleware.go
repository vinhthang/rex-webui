package auth

import (
	"context"
	"crypto/subtle"
	"net/http"
	"net/url"
	"strings"
)

type ctxKey string

const userEmailKey ctxKey = "rex-webui-user-email"

type Options struct {
	DevLocal       bool
	ProxySecret    string
	AllowedEmails  []string
	AllowedOrigins []string
	PublicPaths    map[string]bool
}

type Guard struct {
	devLocal       bool
	proxySecret    []byte
	allowedEmails  map[string]bool
	allowedOrigins map[string]bool
	publicPaths    map[string]bool
}

func NewGuard(opts Options) *Guard {
	emails := make(map[string]bool, len(opts.AllowedEmails))
	for _, e := range opts.AllowedEmails {
		if norm := strings.ToLower(strings.TrimSpace(e)); norm != "" {
			emails[norm] = true
		}
	}
	origins := make(map[string]bool, len(opts.AllowedOrigins))
	for _, o := range opts.AllowedOrigins {
		if norm := strings.TrimRight(strings.ToLower(strings.TrimSpace(o)), "/"); norm != "" {
			origins[norm] = true
		}
	}
	pub := make(map[string]bool, len(opts.PublicPaths))
	for k, v := range opts.PublicPaths {
		if v {
			pub[k] = true
		}
	}
	return &Guard{
		devLocal:       opts.DevLocal,
		proxySecret:    []byte(opts.ProxySecret),
		allowedEmails:  emails,
		allowedOrigins: origins,
		publicPaths:    pub,
	}
}

func UserFromContext(ctx context.Context) string {
	v, _ := ctx.Value(userEmailKey).(string)
	return v
}

func (g *Guard) Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if g.publicPaths[r.URL.Path] {
			r.Header.Del("X-Auth-Request-Email")
			r.Header.Del("X-Auth-Request-User")
			next.ServeHTTP(w, r)
			return
		}

		userEmail := "dev@localhost"
		if !g.devLocal {
			gotSecret := []byte(r.Header.Get("X-Proxy-Auth-Secret"))
			if len(g.proxySecret) == 0 || subtle.ConstantTimeCompare(gotSecret, g.proxySecret) != 1 {
				http.Error(w, "unauthorized proxy secret", http.StatusUnauthorized)
				return
			}
			email := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Auth-Request-Email")))
			if email == "" || !g.allowedEmails[email] {
				http.Error(w, "forbidden user", http.StatusForbidden)
				return
			}
			userEmail = email
		}

		if isWebSocketUpgrade(r) {
			origin := strings.TrimRight(strings.ToLower(strings.TrimSpace(r.Header.Get("Origin"))), "/")
			if !g.originAllowed(origin) {
				http.Error(w, "forbidden websocket origin", http.StatusForbidden)
				return
			}
		}

		ctx := context.WithValue(r.Context(), userEmailKey, userEmail)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (g *Guard) originAllowed(origin string) bool {
	if origin == "" {
		// Non-browser API/CLI websocket without Origin when already authenticated
		return false
	}
	if g.devLocal {
		u, err := url.Parse(origin)
		if err != nil {
			return false
		}
		h := strings.ToLower(u.Hostname())
		return (u.Scheme == "http" || u.Scheme == "https") && (h == "127.0.0.1" || h == "localhost" || h == "::1")
	}
	if len(g.allowedOrigins) == 0 {
		return false
	}
	return g.allowedOrigins[origin]
}

func isWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket")
}
