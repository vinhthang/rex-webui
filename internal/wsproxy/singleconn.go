package wsproxy

import (
	"context"
	"errors"
	"net"
	"net/http"
	"sync"
)

// SingleConnHTTPClient returns an HTTP client bound to a single pre-dialed net.Conn
// for WebSocket upgrades over SSH/Unix stdio streams.
func SingleConnHTTPClient(conn net.Conn) *http.Client {
	var once sync.Once
	return &http.Client{
		Transport: &http.Transport{
			DisableCompression: true,
			DialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
				var out net.Conn
				once.Do(func() { out = conn })
				if out == nil {
					return nil, errors.New("single-use dialer exhausted")
				}
				return out, nil
			},
		},
	}
}
