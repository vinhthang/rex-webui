package hub

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/version"
	"github.com/vinhthang/rex-webui/internal/wsproxy"
)

type DialFunc func(ctx context.Context, host config.HostSpec) (net.Conn, error)

type SessionSummary struct {
	SessionID string `json:"session_id"`
	Label     string `json:"label"`
}

type HostState struct {
	ID           string           `json:"id"`
	Label        string           `json:"label"`
	Arch         string           `json:"arch,omitempty"`
	OS           string           `json:"os,omitempty"`
	Status       string           `json:"status"` // online | degraded | connecting
	APIRevision  int              `json:"api_revision,omitempty"`
	LastError    string           `json:"last_error,omitempty"`
	LastSeenAt   string           `json:"last_seen_at,omitempty"`
	SessionCount int              `json:"session_count"`
	Sessions     []SessionSummary `json:"sessions"`
}

type AttentionItem struct {
	Key       string `json:"key"`
	HostID    string `json:"host_id"`
	HostLabel string `json:"host_label"`
	SessionID string `json:"session_id"`
	BlockID   string `json:"block_id"`
	State     string `json:"state"`
	Kind      string `json:"kind,omitempty"`
	App       string `json:"app,omitempty"`
	Title     string `json:"title,omitempty"`
	Msg       string `json:"msg,omitempty"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

type FleetSnapshot struct {
	Hosts     []HostState     `json:"hosts"`
	Attention []AttentionItem `json:"attention"`
}

type Options struct {
	PingInterval time.Duration
	PingTimeout  time.Duration
}

type Hub struct {
	specs     []config.HostSpec
	dial      DialFunc
	opts      Options
	mu        sync.RWMutex
	hosts     map[string]HostState
	attention map[string]AttentionItem
	subsMu    sync.Mutex
	subs      map[chan FleetSnapshot]struct{}
	reqSeq    atomic.Int64
}

func New(specs []config.HostSpec, dial DialFunc) *Hub {
	return NewWithOptions(specs, dial, Options{})
}

func NewWithOptions(specs []config.HostSpec, dial DialFunc, opts Options) *Hub {
	if opts.PingInterval <= 0 {
		opts.PingInterval = 20 * time.Second
	}
	if opts.PingTimeout <= 0 {
		opts.PingTimeout = 10 * time.Second
	}
	hosts := make(map[string]HostState, len(specs))
	for _, s := range specs {
		hosts[s.ID] = HostState{
			ID:     s.ID,
			Label:  s.Label,
			Arch:   s.Arch,
			OS:     s.OS,
			Status: "connecting",
		}
	}
	return &Hub{
		specs:     append([]config.HostSpec(nil), specs...),
		dial:      dial,
		opts:      opts,
		hosts:     hosts,
		attention: make(map[string]AttentionItem),
		subs:      make(map[chan FleetSnapshot]struct{}),
	}
}

func (h *Hub) Run(ctx context.Context) {
	if h.dial == nil {
		return
	}
	var wg sync.WaitGroup
	for _, spec := range h.specs {
		wg.Add(1)
		go func(hs config.HostSpec) {
			defer wg.Done()
			h.watchHost(ctx, hs)
		}(spec)
	}
	wg.Wait()
}

func (h *Hub) Snapshot() FleetSnapshot {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := FleetSnapshot{
		Hosts:     make([]HostState, 0, len(h.specs)),
		Attention: make([]AttentionItem, 0, len(h.attention)),
	}
	for _, s := range h.specs {
		st := h.hosts[s.ID]
		st.Sessions = append([]SessionSummary(nil), st.Sessions...)
		out.Hosts = append(out.Hosts, st)
	}
	for _, item := range h.attention {
		out.Attention = append(out.Attention, item)
	}
	return out
}

func (h *Hub) Subscribe() (<-chan FleetSnapshot, func()) {
	ch := make(chan FleetSnapshot, 1)
	h.subsMu.Lock()
	h.subs[ch] = struct{}{}
	h.subsMu.Unlock()
	return ch, func() {
		h.subsMu.Lock()
		delete(h.subs, ch)
		h.subsMu.Unlock()
		close(ch)
	}
}

func (h *Hub) notify() {
	snap := h.Snapshot()
	h.subsMu.Lock()
	defer h.subsMu.Unlock()
	for ch := range h.subs {
		// Evict any unread older snapshot so slow SSE clients always get the latest state.
		select {
		case <-ch:
		default:
		}
		select {
		case ch <- snap:
		default:
		}
	}
}

func (h *Hub) setDegraded(spec config.HostSpec, err error) {
	h.mu.Lock()
	st := h.hosts[spec.ID]
	st.Status = "degraded"
	st.LastError = err.Error()
	h.hosts[spec.ID] = st
	h.mu.Unlock()
	h.notify()
}

func (h *Hub) watchHost(ctx context.Context, spec config.HostSpec) {
	backoff := 200 * time.Millisecond
	for {
		if ctx.Err() != nil {
			return
		}
		wasOnline, err := h.runSingleSession(ctx, spec)
		if ctx.Err() != nil {
			return
		}
		if wasOnline {
			backoff = 200 * time.Millisecond
		}
		if err != nil {
			h.setDegraded(spec, err)
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		if !wasOnline {
			backoff *= 2
			if backoff > 10*time.Second {
				backoff = 10 * time.Second
			}
		}
	}
}

func (h *Hub) nextReqID(prefix string) string {
	return fmt.Sprintf("%s-%d", prefix, h.reqSeq.Add(1))
}

func (h *Hub) runSingleSession(ctx context.Context, spec config.HostSpec) (bool, error) {
	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	rawConn, err := h.dial(dialCtx, spec)
	cancel()
	if err != nil {
		return false, err
	}

	httpClient := wsproxy.SingleConnHTTPClient(rawConn)

	wsCtx, wsCancel := context.WithTimeout(ctx, 15*time.Second)
	ws, _, err := websocket.Dial(wsCtx, "ws://rex.local/api/control", &websocket.DialOptions{
		HTTPClient:   httpClient,
		Subprotocols: []string{"rex.control.v1"},
	})
	wsCancel()
	if err != nil {
		_ = rawConn.Close()
		return false, err
	}
	ws.SetReadLimit(4 * 1024 * 1024)

	wasOnline := false
	sessCtx, sessCancel := context.WithCancel(ctx)
	var pingWg sync.WaitGroup
	defer func() {
		sessCancel()
		_ = ws.CloseNow()
		pingWg.Wait()
	}()

	pingWg.Add(1)
	go func() {
		defer pingWg.Done()
		ticker := time.NewTicker(h.opts.PingInterval)
		defer ticker.Stop()
		for {
			select {
			case <-sessCtx.Done():
				return
			case <-ticker.C:
				pCtx, pCancel := context.WithTimeout(sessCtx, h.opts.PingTimeout)
				pErr := ws.Ping(pCtx)
				pCancel()
				if pErr != nil {
					_ = ws.CloseNow()
					sessCancel()
					return
				}
			}
		}
	}()

	hello := map[string]any{
		"type":             "hello",
		"api_revision":     version.APIRevision,
		"api_min_revision": version.APIMinRevision,
		"client": map[string]any{
			"kind":     "app",
			"platform": "web",
			"name":     version.AppName + "-hub",
			"version":  version.AppVersion,
			"label":    "hub-" + spec.ID,
		},
	}
	if err := wsjson.Write(sessCtx, ws, hello); err != nil {
		return wasOnline, err
	}

	var welcome struct {
		Type        string `json:"type"`
		APIRevision int    `json:"api_revision"`
	}
	if err := wsjson.Read(sessCtx, ws, &welcome); err != nil {
		return wasOnline, err
	}
	if welcome.Type != "welcome" {
		return wasOnline, fmt.Errorf("expected welcome, got %q", welcome.Type)
	}

	attachReqID := h.nextReqID("attach")
	if err := wsjson.Write(sessCtx, ws, map[string]any{
		"type":    "request",
		"id":      attachReqID,
		"method":  "session.attach_all",
		"payload": map[string]any{"event_scope": "all"},
	}); err != nil {
		return wasOnline, err
	}

	for {
		var raw map[string]json.RawMessage
		if err := wsjson.Read(sessCtx, ws, &raw); err != nil {
			return wasOnline, err
		}
		var msgType string
		_ = json.Unmarshal(raw["type"], &msgType)
		switch msgType {
		case "response":
			var resp struct {
				ID      string          `json:"id"`
				Payload json.RawMessage `json:"payload"`
				Error   *struct {
					Code    string `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			b, _ := json.Marshal(raw)
			_ = json.Unmarshal(b, &resp)
			if resp.ID == attachReqID {
				if resp.Error != nil {
					return wasOnline, fmt.Errorf("%s: %s", resp.Error.Code, resp.Error.Message)
				}
				var attachRes struct {
					Sessions []SessionSummary `json:"sessions"`
				}
				_ = json.Unmarshal(resp.Payload, &attachRes)
				h.mu.Lock()
				st := h.hosts[spec.ID]
				st.Status = "online"
				st.APIRevision = welcome.APIRevision
				st.LastError = ""
				st.LastSeenAt = time.Now().UTC().Format(time.RFC3339)
				st.Sessions = attachRes.Sessions
				st.SessionCount = len(attachRes.Sessions)
				h.hosts[spec.ID] = st
				for k, item := range h.attention {
					if item.HostID == spec.ID {
						delete(h.attention, k)
					}
				}
				h.mu.Unlock()
				wasOnline = true
				h.notify()
			}
		case "event":
			h.handleEvent(spec, raw["payload"])
		}
	}
}

func (h *Hub) handleEvent(spec config.HostSpec, rawPayload json.RawMessage) {
	var ev struct {
		Type    string          `json:"type"`
		Payload json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(rawPayload, &ev); err != nil {
		return
	}
	changed := false
	switch ev.Type {
	case "session_created":
		var sc struct {
			Session SessionSummary `json:"session"`
		}
		if json.Unmarshal(ev.Payload, &sc) == nil && sc.Session.SessionID != "" {
			h.mu.Lock()
			st := h.hosts[spec.ID]
			found := false
			for _, cur := range st.Sessions {
				if cur.SessionID == sc.Session.SessionID {
					found = true
				}
			}
			if !found {
				st.Sessions = append(st.Sessions, sc.Session)
				st.SessionCount = len(st.Sessions)
				h.hosts[spec.ID] = st
				changed = true
			}
			h.mu.Unlock()
		}
	case "session_destroyed":
		var sd struct {
			SessionID string `json:"session_id"`
		}
		if json.Unmarshal(ev.Payload, &sd) == nil && sd.SessionID != "" {
			h.mu.Lock()
			st := h.hosts[spec.ID]
			filtered := st.Sessions[:0]
			for _, cur := range st.Sessions {
				if cur.SessionID != sd.SessionID {
					filtered = append(filtered, cur)
				}
			}
			st.Sessions = filtered
			st.SessionCount = len(filtered)
			h.hosts[spec.ID] = st
			for k, item := range h.attention {
				if item.HostID == spec.ID && item.SessionID == sd.SessionID {
					delete(h.attention, k)
				}
			}
			h.mu.Unlock()
			changed = true
		}
	case "session_event":
		var se struct {
			SessionID string `json:"session_id"`
			Event     struct {
				Type    string          `json:"type"`
				Payload json.RawMessage `json:"payload"`
			} `json:"event"`
		}
		if json.Unmarshal(ev.Payload, &se) == nil {
			switch se.Event.Type {
			case "block_closed":
				var closed struct {
					BlockID string `json:"block_id"`
				}
				if json.Unmarshal(se.Event.Payload, &closed) == nil && closed.BlockID != "" {
					h.mu.Lock()
					for k, item := range h.attention {
						if item.HostID == spec.ID && item.BlockID == closed.BlockID {
							delete(h.attention, k)
							changed = true
						}
					}
					h.mu.Unlock()
				}
			case "block_event":
				var be struct {
					BlockID     string `json:"block_id"`
					CreatorName string `json:"creator_name"`
					Name        string `json:"name"`
					Payload     struct {
						ID     string   `json:"id"`
						IDs    []string `json:"ids"`
						Reason string   `json:"reason"`
						Record struct {
							ID           string `json:"id"`
							State        string `json:"state"`
							Kind         string `json:"kind"`
							App          string `json:"app"`
							EffectiveApp string `json:"effective_app"`
							Title        string `json:"title"`
							Msg          string `json:"msg"`
							UpdatedAt    string `json:"updated_at"`
						} `json:"record"`
					} `json:"payload"`
				}
				if json.Unmarshal(se.Event.Payload, &be) == nil {
					key := spec.ID + "|" + be.BlockID + "|" + be.Payload.ID
					switch be.Name {
					case "program_status_changed":
						r := be.Payload.Record
						if r.State != "" {
							app := r.EffectiveApp
							if app == "" {
								app = r.App
							}
							h.mu.Lock()
							h.attention[key] = AttentionItem{
								Key:       key,
								HostID:    spec.ID,
								HostLabel: spec.Label,
								SessionID: se.SessionID,
								BlockID:   be.BlockID,
								State:     r.State,
								Kind:      r.Kind,
								App:       app,
								Title:     r.Title,
								Msg:       r.Msg,
								UpdatedAt: r.UpdatedAt,
							}
							h.mu.Unlock()
							changed = true
						}
					case "program_status_removed":
						ids := make([]string, 0, 1+len(be.Payload.IDs))
						if be.Payload.ID != "" {
							ids = append(ids, be.Payload.ID)
						}
						for _, id := range be.Payload.IDs {
							if id != "" {
								ids = append(ids, id)
							}
						}
						if len(ids) == 0 {
							ids = append(ids, "")
						}
						h.mu.Lock()
						for _, id := range ids {
							removeKey := spec.ID + "|" + be.BlockID + "|" + id
							if _, exists := h.attention[removeKey]; exists {
								delete(h.attention, removeKey)
								changed = true
							}
						}
						h.mu.Unlock()
					}
				}
			}
		}
	}
	if changed {
		h.notify()
	}
}
