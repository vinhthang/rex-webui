package wsproxy_test

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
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
	wsURL := "ws://" + proxySrv.Listener.Addr().String() + "/api/hosts/arm10/data"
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
