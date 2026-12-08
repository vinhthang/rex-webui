package hub_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/hub"
)

func mockControlServer(t *testing.T, hostID string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/control" {
			http.NotFound(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":         "welcome",
			"api_revision": 31,
			"client":       map[string]any{"resumed": false, "reconnect_token": "tok"},
			"limits":       map[string]any{"max_message_bytes": 1048576},
		})

		for {
			var req struct {
				Type    string         `json:"type"`
				ID      string         `json:"id"`
				Method  string         `json:"method"`
				Payload map[string]any `json:"payload"`
			}
			if err := wsjson.Read(r.Context(), conn, &req); err != nil {
				return
			}
			switch req.Method {
			case "session.attach_all":
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "response",
					"id":   req.ID,
					"seq":  0,
					"payload": map[string]any{
						"sessions": []map[string]any{
							{"session_id": "session:111", "label": hostID + "-work"},
						},
					},
				})
				// Emit an OSC 7501 block_event
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "event",
					"seq":  1,
					"payload": map[string]any{
						"type": "session_event",
						"payload": map[string]any{
							"session_id": "session:111",
							"event": map[string]any{
								"type": "block_event",
								"payload": map[string]any{
									"block_id":     "block:222",
									"creator_name": "com.superlogical.terminal",
									"name":         "program_status_changed",
									"payload": map[string]any{
										"id":     "",
										"reason": "report",
										"record": map[string]any{
											"state":      "done",
											"app":        "pytest",
											"msg":        "tests passed on " + hostID,
											"updated_at": time.Now().UTC().Format(time.RFC3339),
										},
									},
								},
							},
						},
					},
				})
			case "session.view":
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "response",
					"id":   req.ID,
					"seq":  1,
					"payload": map[string]any{
						"revision":   1,
						"session_id": "session:111",
						"windows": []map[string]any{
							{
								"window_id":        "window:1",
								"focused_block_id": "block:222",
								"layers": []map[string]any{
									{
										"layer_id": "layer:1",
										"kind":     "tiled",
										"blocks": []map[string]any{
											{"block_id": "block:222", "creator_name": "com.superlogical.terminal"},
										},
									},
								},
							},
						},
					},
				})
			case "com.superlogical.terminal.program_status":
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "response",
					"id":   req.ID,
					"seq":  1,
					"payload": map[string]any{
						"records": []map[string]any{
							{
								"state":      "done",
								"app":        "pytest",
								"msg":        "tests passed on " + hostID,
								"updated_at": time.Now().UTC().Format(time.RFC3339),
							},
						},
					},
				})
			default:
				raw, _ := json.Marshal(req)
				_ = raw
				_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "response", "id": req.ID, "seq": 1, "payload": map[string]any{}})
			}
		}
	}))
}

func TestHubAggregatesHealthyAndDegradedHostsAndOSC7501Attention(t *testing.T) {
	srv1 := mockControlServer(t, "host-arm")
	defer srv1.Close()

	dialer := func(ctx context.Context, host config.HostSpec) (net.Conn, error) {
		if host.ID == "host-arm" {
			return (&net.Dialer{}).DialContext(ctx, "tcp", srv1.Listener.Addr().String())
		}
		return nil, context.DeadlineExceeded
	}

	h := hub.New([]config.HostSpec{
		{ID: "host-arm", Label: "host-arm", Arch: "arm64"},
		{ID: "offline", Label: "offline", Arch: "amd64"},
	}, dialer)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap := h.Snapshot()
		if len(snap.Hosts) == 2 && snap.Hosts[0].Status == "online" && snap.Hosts[1].Status == "degraded" && len(snap.Attention) > 0 {
			if snap.Attention[0].HostID != "host-arm" || snap.Attention[0].State != "done" {
				t.Fatalf("unexpected attention item: %+v", snap.Attention[0])
			}
			return
		}
		time.Sleep(30 * time.Millisecond)
	}
	t.Fatalf("hub did not converge in time: %+v", h.Snapshot())
}

func TestHubRemovesAttentionOnPluralIDsPayload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/control" {
			http.NotFound(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":         "welcome",
			"api_revision": 31,
			"client":       map[string]any{"resumed": false, "reconnect_token": "tok"},
		})

		for {
			var req struct {
				ID     string `json:"id"`
				Method string `json:"method"`
			}
			if err := wsjson.Read(r.Context(), conn, &req); err != nil {
				return
			}
			if req.Method == "session.attach_all" {
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type":    "response",
					"id":      req.ID,
					"seq":     0,
					"payload": map[string]any{"sessions": []map[string]any{{"session_id": "session:111", "label": "work"}}},
				})
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "event",
					"seq":  1,
					"payload": map[string]any{
						"type": "session_event",
						"payload": map[string]any{
							"session_id": "session:111",
							"event": map[string]any{
								"type": "block_event",
								"payload": map[string]any{
									"block_id":     "block:222",
									"creator_name": "com.superlogical.terminal",
									"name":         "program_status_changed",
									"payload": map[string]any{
										"id":     "rec-1",
										"reason": "report",
										"record": map[string]any{
											"state": "done",
											"app":   "pytest",
											"msg":   "done",
										},
									},
								},
							},
						},
					},
				})
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "event",
					"seq":  2,
					"payload": map[string]any{
						"type": "session_event",
						"payload": map[string]any{
							"session_id": "session:111",
							"event": map[string]any{
								"type": "block_event",
								"payload": map[string]any{
									"block_id":     "block:222",
									"creator_name": "com.superlogical.terminal",
									"name":         "program_status_removed",
									"payload": map[string]any{
										"ids":    []string{"rec-1"},
										"reason": "cleared",
									},
								},
							},
						},
					},
				})
			} else {
				_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "response", "id": req.ID, "seq": 2, "payload": map[string]any{}})
			}
		}
	}))
	defer srv.Close()

	dialer := func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, dialer)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(2500 * time.Millisecond)
	sawOnline := false
	for time.Now().Before(deadline) {
		snap := h.Snapshot()
		if len(snap.Hosts) == 1 && snap.Hosts[0].Status == "online" {
			sawOnline = true
			if len(snap.Attention) == 0 {
				// Wait briefly to confirm plural remove wasn't missed before insert
				time.Sleep(80 * time.Millisecond)
				if len(h.Snapshot().Attention) == 0 {
					return
				}
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("expected plural program_status_removed to clear attention (sawOnline=%v): %+v", sawOnline, h.Snapshot())
}

func TestHubMarksHostDegradedWhenPingUnanswered(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "welcome", "api_revision": 31})

		var req struct {
			ID     string `json:"id"`
			Method string `json:"method"`
		}
		if err := wsjson.Read(r.Context(), conn, &req); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "response",
			"id":      req.ID,
			"seq":     0,
			"payload": map[string]any{"sessions": []map[string]any{{"session_id": "s1", "label": "work"}}},
		})
		// Simulate blackholed half-open socket: stop reading so pings are never answered
		<-r.Context().Done()
	}))
	defer srv.Close()

	dialer := func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	h := hub.NewWithOptions([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, dialer, hub.Options{
		PingInterval: 60 * time.Millisecond,
		PingTimeout:  60 * time.Millisecond,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(2 * time.Second)
	sawOnline := false
	for time.Now().Before(deadline) {
		st := h.Snapshot().Hosts[0]
		if st.Status == "online" {
			sawOnline = true
		} else if sawOnline && st.Status == "degraded" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("expected online -> degraded on unanswered ping (sawOnline=%v), got %+v", sawOnline, h.Snapshot().Hosts[0])
}

func TestSubscriberAlwaysReceivesLatestSnapshot(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "welcome", "api_revision": 31})

		var req struct {
			ID     string `json:"id"`
			Method string `json:"method"`
		}
		if err := wsjson.Read(r.Context(), conn, &req); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "response",
			"id":      req.ID,
			"seq":     0,
			"payload": map[string]any{"sessions": []map[string]any{}},
		})
		for i := 1; i <= 20; i++ {
			_ = wsjson.Write(r.Context(), conn, map[string]any{
				"type": "event",
				"seq":  i,
				"payload": map[string]any{
					"type": "session_created",
					"payload": map[string]any{
						"session": map[string]any{
							"session_id": fmt.Sprintf("session:%d", i),
							"label":      fmt.Sprintf("s-%d", i),
						},
					},
				},
			})
		}
		<-r.Context().Done()
	}))
	defer srv.Close()

	dialer := func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, dialer)
	ch, unsub := h.Subscribe()
	defer unsub()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if snap := h.Snapshot(); len(snap.Hosts) == 1 && snap.Hosts[0].SessionCount == 20 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if got := h.Snapshot().Hosts[0].SessionCount; got != 20 {
		t.Fatalf("hub did not reach 20 sessions, got %d", got)
	}

	var last hub.FleetSnapshot
	var count int
	for {
		select {
		case s := <-ch:
			last = s
			count++
		default:
			if count == 0 {
				t.Fatal("expected at least 1 queued snapshot on subscriber channel")
			}
			if last.Hosts[0].SessionCount != 20 {
				t.Fatalf("slow subscriber received stale SessionCount=%d, want 20", last.Hosts[0].SessionCount)
			}
			return
		}
	}
}

func TestHubIgnoresInvalidEventsAndDefaultsPingTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "welcome", "api_revision": 31})

		var req struct {
			ID     string `json:"id"`
			Method string `json:"method"`
		}
		if err := wsjson.Read(r.Context(), conn, &req); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "response",
			"id":      req.ID,
			"seq":     0,
			"payload": map[string]any{"sessions": []map[string]any{}},
		})
		// Empty session_id should not notify or append a blank session
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type": "event",
			"seq":  1,
			"payload": map[string]any{
				"type":    "session_created",
				"payload": map[string]any{"session": map[string]any{"session_id": ""}},
			},
		})
		// Unknown event should not notify
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "event",
			"seq":     2,
			"payload": map[string]any{"type": "noop_event", "payload": map[string]any{}},
		})
		// Keep reading so pings succeed cleanly
		for {
			var dummy map[string]any
			if err := wsjson.Read(r.Context(), conn, &dummy); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	dialer := func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	// PingTimeout=0 must default to 10s (not 0) so healthy server stays online
	h := hub.NewWithOptions([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, dialer, hub.Options{
		PingInterval: 30 * time.Millisecond,
		PingTimeout:  0,
	})
	ch, unsub := h.Subscribe()
	defer unsub()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	go h.Run(ctx)

	select {
	case snap := <-ch:
		if snap.Hosts[0].Status != "online" {
			t.Fatalf("expected online snapshot, got %+v", snap.Hosts[0])
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for initial online snapshot")
	}

	// Drain any spurious notifications after invalid events; host must stay online with 0 sessions
	time.Sleep(120 * time.Millisecond)
	select {
	case extra := <-ch:
		t.Fatalf("unexpected notification on invalid/empty events: %+v", extra)
	default:
	}
	if snap := h.Snapshot(); snap.Hosts[0].Status != "online" || snap.Hosts[0].SessionCount != 0 {
		t.Fatalf("unexpected host state: %+v", snap.Hosts[0])
	}
}

func TestHubPrunesStaleSessionAttentionAndResetsBackoffOnReconnect(t *testing.T) {
	var connNum atomic.Int32
	var onlineAtNanos atomic.Int64
	var reconnectDeltaNanos atomic.Int64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()

		n := connNum.Add(1)
		if n == 2 {
			reconnectDeltaNanos.Store(time.Now().UnixNano() - onlineAtNanos.Load())
		}

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "welcome", "api_revision": 31})

		var req struct {
			ID     string `json:"id"`
			Method string `json:"method"`
		}
		if err := wsjson.Read(r.Context(), conn, &req); err != nil {
			return
		}

		if n == 1 {
			_ = wsjson.Write(r.Context(), conn, map[string]any{
				"type":    "response",
				"id":      req.ID,
				"seq":     0,
				"payload": map[string]any{"sessions": []map[string]any{{"session_id": "session:old", "label": "old"}}},
			})
			_ = wsjson.Write(r.Context(), conn, map[string]any{
				"type": "event",
				"seq":  1,
				"payload": map[string]any{
					"type": "session_event",
					"payload": map[string]any{
						"session_id": "session:old",
						"event": map[string]any{
							"type": "block_event",
							"payload": map[string]any{
								"block_id": "block:old",
								"name":     "program_status_changed",
								"payload": map[string]any{
									"id":     "rec-old",
									"record": map[string]any{"state": "done", "app": "bash", "msg": "stale"},
								},
							},
						},
					},
				},
			})
			time.Sleep(50 * time.Millisecond)
			onlineAtNanos.Store(time.Now().UnixNano())
			return
		}

		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "response",
			"id":      req.ID,
			"seq":     0,
			"payload": map[string]any{"sessions": []map[string]any{{"session_id": "session:new", "label": "new"}}},
		})
		<-r.Context().Done()
	}))
	defer srv.Close()

	srv2 := mockControlServer(t, "host-x64")
	defer srv2.Close()

	var dialAttempts atomic.Int32
	dialer := func(ctx context.Context, host config.HostSpec) (net.Conn, error) {
		if host.ID == "host-x64" {
			return (&net.Dialer{}).DialContext(ctx, "tcp", srv2.Listener.Addr().String())
		}
		// Fail first 3 dials so backoff climbs to 1.6s before session #1 goes online
		if dialAttempts.Add(1) <= 3 {
			return nil, errors.New("transient dial error")
		}
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	h := hub.New([]config.HostSpec{
		{ID: "host-arm", Label: "host-arm"},
		{ID: "host-x64", Label: "host-x64"},
	}, dialer)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		snap := h.Snapshot()
		if connNum.Load() >= 2 && snap.Hosts[0].Status == "online" && len(snap.Hosts[0].Sessions) == 1 && snap.Hosts[0].Sessions[0].SessionID == "session:new" && len(snap.Attention) > 0 {
			delta := time.Duration(reconnectDeltaNanos.Load())
			if delta > 600*time.Millisecond {
				t.Fatalf("expected backoff reset to ~200ms after online session, reconnect took %v", delta)
			}
			for _, a := range snap.Attention {
				if a.HostID == "host-arm" {
					t.Fatalf("expected stale host-arm session:old attention to be pruned on reconnect, got %+v", snap.Attention)
				}
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("did not complete reconnect in time (connNum=%d): %+v", connNum.Load(), h.Snapshot())
}

func TestHubPrunesAttentionOnBlockClosedAndSameSessionReconnect(t *testing.T) {
	var connNum atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"rex.control.v1"}})
		if err != nil {
			return
		}
		defer conn.CloseNow()
		n := connNum.Add(1)

		var hello map[string]any
		if err := wsjson.Read(r.Context(), conn, &hello); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{"type": "welcome", "api_revision": 31})

		var req struct {
			ID     string `json:"id"`
			Method string `json:"method"`
		}
		if err := wsjson.Read(r.Context(), conn, &req); err != nil {
			return
		}
		_ = wsjson.Write(r.Context(), conn, map[string]any{
			"type":    "response",
			"id":      req.ID,
			"seq":     0,
			"payload": map[string]any{"sessions": []map[string]any{{"session_id": "session:1", "label": "work"}}},
		})

		if n == 1 {
			emitStatus := func(seq int, blockID, msg string) {
				_ = wsjson.Write(r.Context(), conn, map[string]any{
					"type": "event",
					"seq":  seq,
					"payload": map[string]any{
						"type": "session_event",
						"payload": map[string]any{
							"session_id": "session:1",
							"event": map[string]any{
								"type": "block_event",
								"payload": map[string]any{
									"block_id": blockID,
									"name":     "program_status_changed",
									"payload": map[string]any{
										"id":     "rec-1",
										"record": map[string]any{"state": "done", "app": "bash", "msg": msg},
									},
								},
							},
						},
					},
				})
			}
			emitStatus(1, "block:a", "first")
			emitStatus(2, "block:b", "second")
			_ = wsjson.Write(r.Context(), conn, map[string]any{
				"type": "event",
				"seq":  3,
				"payload": map[string]any{
					"type": "session_event",
					"payload": map[string]any{
						"session_id": "session:1",
						"event": map[string]any{
							"type":    "block_closed",
							"payload": map[string]any{"block_id": "block:a"},
						},
					},
				},
			})
			// Close connection after a brief pause so reconnect clears surviving-session block:b
			time.Sleep(150 * time.Millisecond)
			return
		}
		<-r.Context().Done()
	}))
	defer srv.Close()

	dialer := func(ctx context.Context, _ config.HostSpec) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp", srv.Listener.Addr().String())
	}

	h := hub.New([]config.HostSpec{{ID: "host-arm", Label: "host-arm"}}, dialer)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	go h.Run(ctx)

	deadline := time.Now().Add(2 * time.Second)
	sawBlockAPruned := false
	for time.Now().Before(deadline) {
		snap := h.Snapshot()
		if connNum.Load() == 1 && len(snap.Attention) == 1 && snap.Attention[0].BlockID == "block:b" {
			sawBlockAPruned = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !sawBlockAPruned {
		t.Fatalf("expected block_closed to prune block:a while keeping block:b, got %+v", h.Snapshot().Attention)
	}

	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snap := h.Snapshot()
		if connNum.Load() >= 2 && snap.Hosts[0].Status == "online" && len(snap.Attention) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("expected reconnect session.attach_all on surviving session:1 to clear stale block:b attention, got %+v", h.Snapshot().Attention)
}
