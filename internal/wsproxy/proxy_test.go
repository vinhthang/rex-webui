package wsproxy_test

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/vinhthang/rex-webui/internal/wsproxy"
)

func TestProxyPreservesSubprotocolsAndZeroByteBinaryHalfCloseFrames(t *testing.T) {
	// Mock remote Rex /api/data endpoint verifying it receives an empty binary frame
	// (rex.data.bytes.v1 upload half-close) and replies with data + empty binary frame + 1000 close.
	mockRex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			Subprotocols: []string{"rex.data.bytes.v1", "rex.control.v1"},
		})
		if err != nil {
			t.Errorf("mockRex accept: %v", err)
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "")

		typ, data, err := conn.Read(r.Context())
		if err != nil || typ != websocket.MessageBinary || string(data) != "payload-chunk" {
			t.Errorf("expected payload-chunk binary frame, got (%v, %q, %v)", typ, data, err)
			return
		}
		typ, empty, err := conn.Read(r.Context())
		if err != nil || typ != websocket.MessageBinary || len(empty) != 0 {
			t.Errorf("expected 0-byte binary half-close frame, got (%v, len=%d, %v)", typ, len(empty), err)
			return
		}
		_ = conn.Write(r.Context(), websocket.MessageBinary, []byte("ack-bytes"))
		_ = conn.Write(r.Context(), websocket.MessageBinary, []byte{})
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}))
	defer mockRex.Close()

	dialUpstream := func(ctx context.Context) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", mockRex.Listener.Addr().String())
	}

	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wsproxy.ServeHTTP(w, r, dialUpstream, "/api/data")
	}))
	defer proxySrv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wsURL := "ws://" + proxySrv.Listener.Addr().String() + "/api/hosts/host-arm/data"
	client, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		Subprotocols: []string{"rex.data.bytes.v1"},
	})
	if err != nil {
		t.Fatalf("client dial failed: %v", err)
	}
	defer client.CloseNow()
	if resp.Header.Get("Sec-WebSocket-Protocol") != "rex.data.bytes.v1" {
		t.Fatalf("subprotocol=%q want rex.data.bytes.v1", resp.Header.Get("Sec-WebSocket-Protocol"))
	}

	if err := client.Write(ctx, websocket.MessageBinary, []byte("payload-chunk")); err != nil {
		t.Fatal(err)
	}
	if err := client.Write(ctx, websocket.MessageBinary, []byte{}); err != nil {
		t.Fatal(err)
	}

	typ, got1, err := client.Read(ctx)
	if err != nil || typ != websocket.MessageBinary || string(got1) != "ack-bytes" {
		t.Fatalf("read 1: (%v, %q, %v)", typ, got1, err)
	}
	typ, got2, err := client.Read(ctx)
	if err != nil || typ != websocket.MessageBinary || len(got2) != 0 {
		t.Fatalf("read 2 (expected 0-byte half-close): (%v, len=%d, %v)", typ, len(got2), err)
	}
	_, _, err = client.Read(ctx)
	if websocket.CloseStatus(err) != websocket.StatusNormalClosure {
		t.Fatalf("expected 1000 close status, got %v", err)
	}
}

func TestProxyMasksUpstreamErrorsAndNormalizesReservedCloseCodes(t *testing.T) {
	// 1. Upstream dial error details must NOT leak in 502 body
	failSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wsproxy.ServeHTTP(w, r, func(context.Context) (net.Conn, error) {
			return nil, errors.New("internal-dial-detail-alpha")
		}, "/api/control")
	}))
	defer failSrv.Close()

	resp, err := http.Get(failSrv.URL + "/api/hosts/host-arm/control")
	if err != nil {
		t.Fatal(err)
	}
	bodyBytes, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadGateway {
		t.Fatalf("status=%d want 502", resp.StatusCode)
	}
	if strings.Contains(string(bodyBytes), "internal-dial-detail-alpha") {
		t.Fatalf("502 response leaked internal dial error: %q", string(bodyBytes))
	}

	// 2. Client close frame with no status code (decoded as 1005 StatusNoStatusRcvd) must map to 1000 upstream
	upClosed := make(chan websocket.StatusCode, 1)
	mockRex := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()
		_, _, err = conn.Read(r.Context())
		upClosed <- websocket.CloseStatus(err)
	}))
	defer mockRex.Close()

	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wsproxy.ServeHTTP(w, r, func(ctx context.Context) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", mockRex.Listener.Addr().String())
		}, "/api/control")
	}))
	defer proxySrv.Close()

	// Perform raw WS handshake and send a masked close frame with 0-byte payload (status 1005)
	raw, err := net.Dial("tcp", proxySrv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	wsKey := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
	_, _ = fmt.Fprintf(raw, "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: rex.control.v1\r\n\r\n", wsKey)
	br := bufio.NewReader(raw)
	httpResp, err := http.ReadResponse(br, nil)
	if err != nil || httpResp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("raw upgrade failed: %v %+v", err, httpResp)
	}
	// Masked client close frame with empty payload -> decoded as 1005 StatusNoStatusRcvd
	_, _ = raw.Write([]byte{0x88, 0x80, 0x01, 0x02, 0x03, 0x04})

	select {
	case code := <-upClosed:
		if code != websocket.StatusNormalClosure {
			t.Fatalf("upstream saw close status %v, want 1000 StatusNormalClosure", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for upstream close")
	}
}

func TestIsValidWireCloseCodeBoundaries(t *testing.T) {
	valid := []websocket.StatusCode{1000, 1001, 1002, 1003, 1007, 1010, 1014, 3000, 4000, 4999}
	for _, c := range valid {
		if !wsproxy.IsValidWireCloseCode(c) {
			t.Fatalf("expected close code %d to be valid on wire", c)
		}
	}
	invalid := []websocket.StatusCode{-1, 0, 999, 1004, 1005, 1006, 1015, 2999, 5000}
	for _, c := range invalid {
		if wsproxy.IsValidWireCloseCode(c) {
			t.Fatalf("expected close code %d to be invalid on wire", c)
		}
	}
}
