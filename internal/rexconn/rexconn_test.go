package rexconn_test

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.uber.org/goleak"
	"golang.org/x/crypto/ssh"

	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/rexconn"
)

type pipeConn struct {
	net.Conn
}

func startMockSSHRexServer(t *testing.T, handler http.Handler) (addr string, knownHostsPath string, keyPath string, wrongKnownHostsPath string, cleanup func()) {
	t.Helper()

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}

	_, otherPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	otherSigner, err := ssh.NewSignerFromKey(otherPriv)
	if err != nil {
		t.Fatal(err)
	}

	_, clientPub, clientPriv := func() (ed25519.PublicKey, ed25519.PublicKey, ed25519.PrivateKey) {
		pub, priv, genErr := ed25519.GenerateKey(rand.Reader)
		if genErr != nil {
			t.Fatal(genErr)
		}
		return pub, pub, priv
	}()
	_ = clientPub
	clientSSHPub, err := ssh.NewPublicKey(clientPriv.Public())
	if err != nil {
		t.Fatal(err)
	}

	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}
	clientKeyPEM := pem.EncodeToMemory(pemBlock)

	backendSrv := httptest.NewServer(handler)
	backendAddr := backendSrv.Listener.Addr().String()

	srvCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(clientSSHPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized key")
		},
	}
	srvCfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	keyPath = filepath.Join(dir, "id_ed25519")
	if err := os.WriteFile(keyPath, clientKeyPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	knownHostsPath = filepath.Join(dir, "known_hosts")
	line := fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))
	if err := os.WriteFile(knownHostsPath, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}
	wrongKnownHostsPath = filepath.Join(dir, "wrong_known_hosts")
	wrongLine := fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(otherSigner.PublicKey())))
	if err := os.WriteFile(wrongKnownHostsPath, []byte(wrongLine), 0o644); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	ctx, cancel := context.WithCancel(context.Background())

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			tcpConn, acceptErr := ln.Accept()
			if acceptErr != nil {
				return
			}
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer c.Close()
				_, chans, reqs, hsErr := ssh.NewServerConn(c, srvCfg)
				if hsErr != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for newChan := range chans {
					if newChan.ChannelType() != "session" {
						_ = newChan.Reject(ssh.UnknownChannelType, "unknown")
						continue
					}
					ch, chReqs, chErr := newChan.Accept()
					if chErr != nil {
						continue
					}
					wg.Add(1)
					go func(channel ssh.Channel, in <-chan *ssh.Request) {
						defer wg.Done()
						defer channel.Close()
						for req := range in {
							if req.Type == "exec" {
								var payload struct{ Cmd string }
								_ = ssh.Unmarshal(req.Payload, &payload)
								if payload.Cmd != "/usr/bin/rex __internal dial-stdio" {
									_ = req.Reply(false, nil)
									return
								}
								_ = req.Reply(true, nil)
								upConn, dialErr := net.Dial("tcp", backendAddr)
								if dialErr != nil {
									return
								}
								go func() {
									_, _ = io.Copy(upConn, channel)
									if tc, ok := upConn.(*net.TCPConn); ok {
										_ = tc.CloseWrite()
									}
								}()
								go func() {
									<-ctx.Done()
									_ = upConn.Close()
									_ = channel.Close()
								}()
								_, _ = io.Copy(channel, upConn)
								_ = upConn.Close()
								_, _ = channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							}
						}
					}(ch, chReqs)
				}
			}(tcpConn)
		}
	}()

	cleanup = func() {
		cancel()
		_ = ln.Close()
		backendSrv.Close()
		wg.Wait()
	}
	return ln.Addr().String(), knownHostsPath, keyPath, wrongKnownHostsPath, cleanup
}

func TestSSHDialerKnownHostsAndConcurrentStreams(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprintf(w, "rex-ok:%s", r.URL.Path)
	})
	addr, khPath, keyPath, wrongKHPath, cleanup := startMockSSHRexServer(t, handler)
	defer cleanup()

	badMgr, err := rexconn.NewManager(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: wrongKHPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer badMgr.Close()

	badHost := config.HostSpec{
		ID:       "bad",
		Endpoint: "ssh://opc@" + addr,
		RexBin:   "/usr/bin/rex",
	}
	if _, err := badMgr.Dial(context.Background(), badHost); err == nil {
		t.Fatal("expected known_hosts mismatch to reject SSH dial")
	}

	mgr, err := rexconn.NewManager(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	host := config.HostSpec{
		ID:       "arm10",
		Endpoint: "ssh://opc@" + addr,
		RexBin:   "/usr/bin/rex",
	}

	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			conn, dialErr := mgr.Dial(ctx, host)
			if dialErr != nil {
				t.Errorf("dial %d: %v", idx, dialErr)
				return
			}
			defer conn.Close()
			path := fmt.Sprintf("/probe/%d", idx)
			_, _ = fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n", path)
			resp, respErr := http.ReadResponse(bufio.NewReader(conn), nil)
			if respErr != nil {
				t.Errorf("read resp %d: %v", idx, respErr)
				return
			}
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if string(body) != "rex-ok:"+path {
				t.Errorf("body=%q want %q", string(body), "rex-ok:"+path)
			}
		}(i)
	}
	wg.Wait()
}

func generateTestSSHMaterial(t *testing.T, addr string) (knownHostsPath, keyPath string) {
	t.Helper()
	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	keyPath = filepath.Join(dir, "id_ed25519")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(pemBlock), 0o600); err != nil {
		t.Fatal(err)
	}
	knownHostsPath = filepath.Join(dir, "known_hosts")
	line := fmt.Sprintf("%s %s", addr, string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))
	if err := os.WriteFile(knownHostsPath, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}
	return knownHostsPath, keyPath
}

func TestSSHHandshakeTimesOutOnSilentServer(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var connsMu sync.Mutex
	var conns []net.Conn
	defer func() {
		_ = ln.Close()
		connsMu.Lock()
		for _, c := range conns {
			_ = c.Close()
		}
		connsMu.Unlock()
	}()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			connsMu.Lock()
			conns = append(conns, c)
			connsMu.Unlock()
		}
	}()

	khPath, keyPath := generateTestSSHMaterial(t, ln.Addr().String())
	mgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	}, rexconn.Options{
		HandshakeTimeout: 200 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	errCh := make(chan error, 1)
	go func() {
		_, dialErr := mgr.Dial(context.Background(), config.HostSpec{
			ID:       "silent",
			Endpoint: "ssh://opc@" + ln.Addr().String(),
			RexBin:   "/usr/bin/rex",
		})
		errCh <- dialErr
	}()

	select {
	case dialErr := <-errCh:
		if dialErr == nil {
			t.Fatal("expected handshake timeout error, got nil")
		}
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("Dial hung past 1.5s on silent SSH server")
	}
}

func TestSSHNewSessionTimesOutAndEvictsPooledClient(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientPub, err := ssh.NewPublicKey(clientPriv.Public())
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "id_ed25519")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(pemBlock), 0o600); err != nil {
		t.Fatal(err)
	}
	khPath := filepath.Join(dir, "known_hosts")
	line := fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))
	if err := os.WriteFile(khPath, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}

	srvCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(clientPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized")
		},
	}
	srvCfg.AddHostKey(hostSigner)

	var connCount atomic.Int32
	var wg sync.WaitGroup
	ctx, cancel := context.WithCancel(context.Background())
	defer func() {
		cancel()
		_ = ln.Close()
		wg.Wait()
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			connCount.Add(1)
			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				sconn, chans, reqs, err := ssh.NewServerConn(conn, srvCfg)
				if err != nil {
					return
				}
				defer sconn.Close()
				go ssh.DiscardRequests(reqs)
				// Drain channel requests without replying so NewSession() hangs on channel-open
				for {
					select {
					case <-ctx.Done():
						return
					case _, ok := <-chans:
						if !ok {
							return
						}
					}
				}
			}(c)
		}
	}()

	mgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	}, rexconn.Options{
		HandshakeTimeout: 500 * time.Millisecond,
		SessionTimeout:   150 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	errCh := make(chan error, 1)
	go func() {
		_, dialErr := mgr.Dial(context.Background(), config.HostSpec{
			ID:       "stalled-sess",
			Endpoint: "ssh://opc@" + ln.Addr().String(),
			RexBin:   "/usr/bin/rex",
		})
		errCh <- dialErr
	}()

	select {
	case dialErr := <-errCh:
		if dialErr == nil {
			t.Fatal("expected NewSession timeout error, got nil")
		}
		if got := connCount.Load(); got != 2 {
			t.Fatalf("expected pooled client eviction + 1 reconnect (2 conns), got %d", got)
		}
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("Dial hung past 1.5s when SSH NewSession stalled")
	}
}

func TestSSHKeepaliveDropsUnresponsivePooledClient(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}
	_, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	clientPub, err := ssh.NewPublicKey(clientPriv.Public())
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "id_ed25519")
	if err := os.WriteFile(keyPath, pem.EncodeToMemory(pemBlock), 0o600); err != nil {
		t.Fatal(err)
	}
	khPath := filepath.Join(dir, "known_hosts")
	line := fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))
	if err := os.WriteFile(khPath, []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}

	srvCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(clientPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized")
		},
	}
	srvCfg.AddHostKey(hostSigner)

	var stall atomic.Bool
	var connCount atomic.Int32
	var wg sync.WaitGroup
	ctx, cancel := context.WithCancel(context.Background())
	defer func() {
		cancel()
		_ = ln.Close()
		wg.Wait()
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			connCount.Add(1)
			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				sconn, chans, reqs, err := ssh.NewServerConn(conn, srvCfg)
				if err != nil {
					return
				}
				defer sconn.Close()

				wg.Add(1)
				go func() {
					defer wg.Done()
					for req := range reqs {
						if stall.Load() {
							// Simulate blackholed server: block without replying until ctx done
							<-ctx.Done()
							return
						}
						if req.WantReply {
							_ = req.Reply(true, nil)
						}
					}
				}()

				for {
					select {
					case <-ctx.Done():
						return
					case newChan, ok := <-chans:
						if !ok {
							return
						}
						ch, chReqs, err := newChan.Accept()
						if err != nil {
							continue
						}
						go func(channel ssh.Channel, in <-chan *ssh.Request) {
							defer channel.Close()
							for req := range in {
								if req.Type == "exec" {
									_ = req.Reply(true, nil)
									return
								}
							}
						}(ch, chReqs)
					}
				}
			}(c)
		}
	}()

	mgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	}, rexconn.Options{
		HandshakeTimeout:  500 * time.Millisecond,
		SessionTimeout:    500 * time.Millisecond,
		KeepaliveInterval: 60 * time.Millisecond,
		KeepaliveTimeout:  60 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	host := config.HostSpec{ID: "ka-host", Endpoint: "ssh://opc@" + ln.Addr().String(), RexBin: "/usr/bin/rex"}
	c1, err := mgr.Dial(context.Background(), host)
	if err != nil {
		t.Fatalf("initial Dial: %v", err)
	}
	_ = c1.Close()

	stall.Store(true)
	// Wait for keepalive to detect the stalled server and evict pooled client
	deadline := time.Now().Add(1500 * time.Millisecond)
	for time.Now().Before(deadline) && mgr.PooledClientCount() > 0 {
		time.Sleep(25 * time.Millisecond)
	}
	if got := mgr.PooledClientCount(); got != 0 {
		t.Fatalf("expected keepalive to drop unresponsive pooled client, still have %d", got)
	}

	stall.Store(false)
	c2, err := mgr.Dial(context.Background(), host)
	if err != nil {
		t.Fatalf("reconnect Dial after keepalive eviction: %v", err)
	}
	_ = c2.Close()
	if got := connCount.Load(); got != 2 {
		t.Fatalf("expected 2 SSH connections after keepalive eviction, got %d", got)
	}
}
