package wsproxy

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"

	"github.com/coder/websocket"
)

type DialUpstreamFn func(ctx context.Context) (net.Conn, error)

// ServeHTTP upgrades the incoming HTTP request to a WebSocket, dials Rex via
// dialFn, opens a matching WebSocket at upstreamPath preserving exact
// Sec-WebSocket-Protocol subprotocols and 0-byte binary half-close messages,
// and tears down both sides deterministically.
func ServeHTTP(w http.ResponseWriter, r *http.Request, dialFn DialUpstreamFn, upstreamPath string) {
	reqSubs := requestedSubprotocols(r.Header.Values("Sec-WebSocket-Protocol"))

	var subprotocols []string
	if len(reqSubs) > 0 {
		subprotocols = reqSubs
	}

	ctx := r.Context()
	rawConn, err := dialFn(ctx)
	if err != nil {
		log.Printf("wsproxy upstream dial failed (%s): %v", upstreamPath, err)
		http.Error(w, "upstream connection failed", http.StatusBadGateway)
		return
	}

	httpClient := singleUseHTTPClient(rawConn)
	compression := websocket.CompressionDisabled

	upConn, upResp, err := websocket.Dial(ctx, "ws://rex.local"+upstreamPath, &websocket.DialOptions{
		HTTPClient:      httpClient,
		Subprotocols:    subprotocols,
		CompressionMode: compression,
	})
	if err != nil {
		_ = rawConn.Close()
		log.Printf("wsproxy upstream handshake failed (%s): %v", upstreamPath, err)
		http.Error(w, "upstream connection failed", http.StatusBadGateway)
		return
	}

	negotiated := upResp.Header.Get("Sec-WebSocket-Protocol")
	var acceptSubs []string
	if negotiated != "" {
		acceptSubs = []string{negotiated}
	}
	clientConn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		Subprotocols:       acceptSubs,
		CompressionMode:    compression,
		InsecureSkipVerify: true, // Origin enforced by auth.Guard before wsproxy
	})
	if err != nil {
		_ = upConn.CloseNow()
		return
	}

	// Preserve Rex's 1 MiB+ message capacity cleanly
	clientConn.SetReadLimit(16 * 1024 * 1024)
	upConn.SetReadLimit(16 * 1024 * 1024)

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		pump(ctx, clientConn, upConn)
	}()
	go func() {
		defer wg.Done()
		pump(ctx, upConn, clientConn)
	}()
	wg.Wait()
}

func pump(ctx context.Context, src, dst *websocket.Conn) {
	for {
		typ, data, err := src.Read(ctx)
		if err != nil {
			code := websocket.CloseStatus(err)
			if isValidWireCloseCode(code) {
				_ = dst.Close(code, "")
			} else if code == websocket.StatusNoStatusRcvd {
				_ = dst.Close(websocket.StatusNormalClosure, "")
			} else {
				_ = dst.CloseNow()
			}
			return
		}
		// Ensure zero-length slices remain valid binary/text frames cleanly
		if data == nil {
			data = []byte{}
		}
		if err := dst.Write(ctx, typ, data); err != nil {
			_ = src.CloseNow()
			return
		}
	}
}

func isValidWireCloseCode(code websocket.StatusCode) bool {
	return code == websocket.StatusNormalClosure ||
		(code >= 1001 && code <= 1003) ||
		(code >= 1007 && code <= 1014) ||
		(code >= 3000 && code <= 4999)
}

func requestedSubprotocols(vals []string) []string {
	var out []string
	for _, v := range vals {
		for _, part := range strings.Split(v, ",") {
			if p := strings.TrimSpace(part); p != "" {
				out = append(out, p)
			}
		}
	}
	return out
}

func singleUseHTTPClient(conn net.Conn) *http.Client {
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
