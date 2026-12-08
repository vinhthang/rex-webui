package rexconn_test

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.uber.org/goleak"
	"golang.org/x/crypto/ssh"

	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/rexconn"
)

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
								if payload.Cmd != "'/usr/bin/rex' __internal dial-stdio" && payload.Cmd != "'/opt/rex bin/rex' __internal dial-stdio" {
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
		Endpoint: "ssh://dev@" + addr,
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
		ID:       "host-arm",
		Endpoint: "ssh://dev@" + addr,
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
			Endpoint: "ssh://dev@" + ln.Addr().String(),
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
			Endpoint: "ssh://dev@" + ln.Addr().String(),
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

	host := config.HostSpec{ID: "ka-host", Endpoint: "ssh://dev@" + ln.Addr().String(), RexBin: "/usr/bin/rex"}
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

func TestSSHExecPassesDoubleDashAndIncludesStderrOnFailure(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	dir := t.TempDir()
	argvScript := filepath.Join(dir, "fake-ssh-argv.sh")
	if err := os.WriteFile(argvScript, []byte("#!/bin/sh\necho \"ARGV:$*\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	mgr1, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{}, rexconn.Options{SSHBinary: argvScript})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr1.Close()

	c1, err := mgr1.Dial(context.Background(), config.HostSpec{ID: "host-arm", Endpoint: "ssh-exec://host-arm"})
	if err != nil {
		t.Fatalf("dial argvScript: %v", err)
	}
	out, readErr := io.ReadAll(c1)
	_ = c1.Close()
	if readErr != nil {
		t.Fatalf("read argvScript: %v", readErr)
	}
	if !strings.Contains(string(out), "-T -- host-arm ") {
		t.Fatalf("expected '--' before alias in ssh argv, got %q", string(out))
	}

	errScript := filepath.Join(dir, "fake-ssh-err.sh")
	if err := os.WriteFile(errScript, []byte("#!/bin/sh\necho \"ssh-exec-diag: host unreachable\" >&2\nexit 255\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	mgr2, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{}, rexconn.Options{SSHBinary: errScript})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr2.Close()

	c2, err := mgr2.Dial(context.Background(), config.HostSpec{ID: "host-arm", Endpoint: "ssh-exec://host-arm"})
	if err != nil {
		t.Fatalf("dial errScript: %v", err)
	}
	_, readErr = io.ReadAll(c2)
	_ = c2.Close()
	if readErr == nil || !strings.Contains(readErr.Error(), "ssh-exec-diag: host unreachable") {
		t.Fatalf("expected stderr diagnostic in Read error on non-zero ssh exit, got %v", readErr)
	}
}

func TestNativeSSHQuotesRexBinAndRequiresUsername(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	addr, khPath, keyPath, _, cleanup := startMockSSHRexServer(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer cleanup()

	// D4: missing URL username when CurrentUserFn fails must fail explicitly
	noUserMgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	}, rexconn.Options{
		CurrentUserFn: func() (string, error) { return "", fmt.Errorf("no passwd entry") },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer noUserMgr.Close()
	if _, err := noUserMgr.Dial(context.Background(), config.HostSpec{
		ID:       "nouser",
		Endpoint: "ssh://" + addr,
	}); err == nil || !strings.Contains(err.Error(), "username") {
		t.Fatalf("expected explicit username error when user.Current fails, got %v", err)
	}

	// Verify native SSH single-quotes RexBin containing spaces
	mgr, err := rexconn.NewManager(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	c, err := mgr.Dial(context.Background(), config.HostSpec{
		ID:       "spaced",
		Endpoint: "ssh://dev@" + addr,
		RexBin:   "/opt/rex bin/rex",
	})
	if err != nil {
		t.Fatalf("dial with spaced rex_bin failed: %v", err)
	}
	_, _ = fmt.Fprint(c, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(c), nil)
	if err != nil {
		t.Fatalf("expected mock server to accept quoted '/opt/rex bin/rex': %v", err)
	}
	_ = resp.Body.Close()
	_ = c.Close()
}

func TestManagerValidateHostsRejectsMissingSSHBinaryForSSHExec(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	// Create valid ephemeral SSH credentials for ssh:// preflight checks
	_, _, keyPath, _, cleanup := func() (string, string, string, string, func()) {
		return startMockSSHRexServer(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
	}()
	khDir := t.TempDir()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	_ = priv
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	khPath := filepath.Join(khDir, "kh")
	if err := os.WriteFile(khPath, []byte("127.0.0.1:22 "+string(ssh.MarshalAuthorizedKey(sshPub))), 0o644); err != nil {
		t.Fatal(err)
	}
	defer cleanup()

	mgrWithCreds, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPath: keyPath,
		KnownHostsPath: khPath,
	}, rexconn.Options{
		SSHBinary: "/nonexistent/rex-missing-ssh",
		CurrentUserFn: func() (string, error) {
			return "", errors.New("no passwd entry")
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgrWithCreds.Close()

	// Valid ssh:// (with explicit user + credentials) and unix:// hosts do not require local ssh binary
	if err := mgrWithCreds.ValidateHosts([]config.HostSpec{
		{ID: "native", Endpoint: "ssh://dev@127.0.0.1:22"},
		{ID: "local", Endpoint: "unix:///tmp/rex.sock"},
	}); err != nil {
		t.Fatalf("unexpected error for non-ssh-exec hosts: %v", err)
	}

	// ssh:// without explicit user and failing CurrentUserFn MUST fail fast at startup
	if err := mgrWithCreds.ValidateHosts([]config.HostSpec{
		{ID: "nouser", Endpoint: "ssh://127.0.0.1:22"},
	}); err == nil || !strings.Contains(err.Error(), "username") {
		t.Fatalf("expected missing SSH username error, got %v", err)
	}

	// Missing credentials for ssh:// must still be rejected even AFTER a valid ssh-exec:// host
	fakeBinDir := t.TempDir()
	fakeSSH := filepath.Join(fakeBinDir, "ssh")
	if err := os.WriteFile(fakeSSH, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	noCredsWithSSH, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{}, rexconn.Options{
		SSHBinary: fakeSSH,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer noCredsWithSSH.Close()
	if err := noCredsWithSSH.ValidateHosts([]config.HostSpec{
		{ID: "exec-ok", Endpoint: "ssh-exec://host-arm"},
		{ID: "native-missing-creds", Endpoint: "ssh://dev@127.0.0.1:22"},
	}); err == nil || !strings.Contains(err.Error(), "SSH_PRIVATE_KEY") {
		t.Fatalf("expected ssh:// missing credentials error after ssh-exec:// host, got %v", err)
	}

	// Missing known_hosts for ssh:// must also be rejected
	rawKey, _ := os.ReadFile(keyPath)
	noKHMgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{PrivateKeyPEM: string(rawKey)}, rexconn.Options{
		SSHBinary: fakeSSH,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer noKHMgr.Close()
	if err := noKHMgr.ValidateHosts([]config.HostSpec{
		{ID: "native-no-kh", Endpoint: "ssh://dev@127.0.0.1:22"},
	}); err == nil || !strings.Contains(err.Error(), "SSH_KNOWN_HOSTS") {
		t.Fatalf("expected ssh:// missing known_hosts error, got %v", err)
	}

	// ssh-exec:// host MUST fail fast if ssh binary is missing
	if err := mgrWithCreds.ValidateHosts([]config.HostSpec{
		{ID: "exec1", Endpoint: "ssh-exec://host-arm"},
	}); err == nil || !strings.Contains(err.Error(), "ssh-exec") {
		t.Fatalf("expected ssh-exec missing ssh binary error, got %v", err)
	}
}

func TestNativeSSHCloseDoesNotStallWhenRemoteDelaysExitStatus(t *testing.T) {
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
	clientSSHPub, err := ssh.NewPublicKey(clientPriv.Public())
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}
	clientKeyPEM := pem.EncodeToMemory(pemBlock)

	srvCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(clientSSHPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, errors.New("unauthorized")
		},
	}
	srvCfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	releaseChan := make(chan struct{})
	var srvWg sync.WaitGroup
	srvWg.Add(1)
	go func() {
		defer srvWg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			srvWg.Add(1)
			go func(conn net.Conn) {
				defer srvWg.Done()
				defer conn.Close()
				_, chans, reqs, err := ssh.NewServerConn(conn, srvCfg)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for nc := range chans {
					ch, chReqs, err := nc.Accept()
					if err != nil {
						continue
					}
					srvWg.Add(1)
					go func(channel ssh.Channel, in <-chan *ssh.Request) {
						defer srvWg.Done()
						for req := range in {
							if req.Type == "exec" {
								_ = req.Reply(true, nil)
								// Hold SSH channel open after exec without sending exit-status or closing channel
								<-releaseChan
								_ = channel.Close()
								return
							}
						}
					}(ch, chReqs)
				}
			}(c)
		}
	}()
	defer func() {
		close(releaseChan)
		_ = ln.Close()
		srvWg.Wait()
	}()

	khLine := fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))
	mgr, err := rexconn.NewManager(config.AuthSSHConfig{
		PrivateKeyPEM:  string(clientKeyPEM),
		KnownHostsData: khLine,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	dialConn, err := mgr.Dial(context.Background(), config.HostSpec{
		ID:       "stall-close",
		Endpoint: "ssh://dev@" + ln.Addr().String(),
	})
	if err != nil {
		t.Fatalf("dial failed: %v", err)
	}

	closedCh := make(chan error, 1)
	go func() {
		closedCh <- dialConn.Close()
	}()

	select {
	case err := <-closedCh:
		if err != nil {
			t.Fatalf("close returned error: %v", err)
		}
	case <-time.After(400 * time.Millisecond):
		t.Fatal("native ssh stdioConn.Close() stalled waiting for remote exit-status")
	}
}

func TestManagerConfigInputsUnixDialAndDefaults(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	if _, err := rexconn.NewManager(config.AuthSSHConfig{PrivateKeyPEM: "bad-pem"}); err == nil {
		t.Fatal("expected invalid PrivateKeyPEM to fail")
	}
	if _, err := rexconn.NewManager(config.AuthSSHConfig{PrivateKeyPath: "/nonexistent/key"}); err == nil {
		t.Fatal("expected missing PrivateKeyPath to fail")
	}
	if _, err := rexconn.NewManager(config.AuthSSHConfig{KnownHostsPath: "/nonexistent/kh"}); err == nil {
		t.Fatal("expected missing KnownHostsPath to fail")
	}

	noCredsMgr, err := rexconn.NewManager(config.AuthSSHConfig{})
	if err != nil {
		t.Fatal(err)
	}
	defer noCredsMgr.Close()
	if _, err := noCredsMgr.Dial(context.Background(), config.HostSpec{ID: "u", Endpoint: "ftp://host"}); err == nil {
		t.Fatal("expected unsupported scheme error")
	}
	if _, err := noCredsMgr.Dial(context.Background(), config.HostSpec{ID: "s", Endpoint: "ssh://dev@127.0.0.1:22"}); err == nil {
		t.Fatal("expected missing signer error")
	}

	// Unix socket with escaped space (short /tmp dir to stay within macOS 104-byte sun_path)
	sockDir, err := os.MkdirTemp("/tmp", "rexu-*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(sockDir)
	sockPath := filepath.Join(sockDir, "rex test.sock")
	uLn, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer uLn.Close()
	go func() {
		c, err := uLn.Accept()
		if err == nil {
			_, _ = c.Write([]byte("unix-ok"))
			_ = c.Close()
		}
	}()
	uConn, err := noCredsMgr.Dial(context.Background(), config.HostSpec{
		ID:       "unix1",
		Endpoint: "unix://" + filepath.ToSlash(filepath.Dir(sockPath)) + "/rex%20test.sock",
	})
	if err != nil {
		t.Fatalf("unix dial failed: %v", err)
	}
	buf, _ := io.ReadAll(uConn)
	_ = uConn.Close()
	if string(buf) != "unix-ok" {
		t.Fatalf("unix read=%q want unix-ok", string(buf))
	}

	// Inline PrivateKeyPEM + KnownHostsData + empty RexBin + KeepaliveTimeout=0 default
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, "pem-ok")
	})
	addr, khPath, keyPath, _, cleanup := startMockSSHRexServer(t, handler)
	defer cleanup()
	keyPEM, err := os.ReadFile(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	khData, err := os.ReadFile(khPath)
	if err != nil {
		t.Fatal(err)
	}

	pemOnlyMgr, err := rexconn.NewManager(config.AuthSSHConfig{PrivateKeyPEM: string(keyPEM)})
	if err != nil {
		t.Fatal(err)
	}
	defer pemOnlyMgr.Close()
	if _, err := pemOnlyMgr.Dial(context.Background(), config.HostSpec{ID: "s", Endpoint: "ssh://dev@" + addr}); err == nil {
		t.Fatal("expected missing known_hosts error")
	}

	mgr, err := rexconn.NewManagerWithOptions(config.AuthSSHConfig{
		PrivateKeyPEM:  string(keyPEM),
		KnownHostsData: string(khData),
	}, rexconn.Options{
		KeepaliveInterval: 30 * time.Millisecond,
		KeepaliveTimeout:  0,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	// Empty RexBin defaults to /usr/bin/rex (which mock server checks)
	conn, err := mgr.Dial(context.Background(), config.HostSpec{
		ID:       "pem-host",
		Endpoint: "ssh://dev@" + addr,
	})
	if err != nil {
		t.Fatalf("PEM/KnownHostsData dial failed: %v", err)
	}
	_, _ = fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	_ = conn.Close()
	if string(body) != "pem-ok" {
		t.Fatalf("body=%q want pem-ok", string(body))
	}
	time.Sleep(80 * time.Millisecond)
	if mgr.PooledClientCount() != 1 {
		t.Fatalf("expected healthy KeepaliveTimeout=0 default to keep client pooled, got %d", mgr.PooledClientCount())
	}

	// Verify ssh-exec username propagation (kills line 151 mutants)
	fakeBinDir := t.TempDir()
	fakeSSH := filepath.Join(fakeBinDir, "ssh")
	if err := os.WriteFile(fakeSSH, []byte("#!/bin/sh\necho \"SSH_ARGS:$*\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fakeBinDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, tc := range []struct {
		endpoint string
		want     string
	}{
		{"ssh-exec://host-arm", "-T -- host-arm "},
		{"ssh-exec://dev@host-arm", "-T -- dev@host-arm "},
	} {
		c, err := noCredsMgr.Dial(context.Background(), config.HostSpec{ID: "se", Endpoint: tc.endpoint})
		if err != nil {
			t.Fatalf("ssh-exec %s: %v", tc.endpoint, err)
		}
		out, _ := io.ReadAll(c)
		_ = c.Close()
		if !strings.Contains(string(out), tc.want) {
			t.Fatalf("endpoint %s output %q missing %q", tc.endpoint, string(out), tc.want)
		}
	}
}

func TestFormatRemoteDialCommandAndWindowsSSHExec(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"), goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"))

	for _, tc := range []struct {
		name string
		spec config.HostSpec
		want string
	}{
		{
			name: "posix linux default",
			spec: config.HostSpec{OS: "linux", RexBin: "/usr/bin/rex"},
			want: "'/usr/bin/rex' __internal dial-stdio",
		},
		{
			name: "macos homebrew",
			spec: config.HostSpec{OS: "darwin", RexBin: "/opt/homebrew/bin/rex"},
			want: "'/opt/homebrew/bin/rex' __internal dial-stdio",
		},
		{
			name: "windows bare exe",
			spec: config.HostSpec{OS: "windows", RexBin: "rex.exe"},
			want: "rex.exe __internal dial-stdio",
		},
		{
			name: "windows spaceless path",
			spec: config.HostSpec{OS: "windows", RexBin: `C:\Tools\rex.exe`},
			want: `C:\Tools\rex.exe __internal dial-stdio`,
		},
		{
			name: "windows cmd spaces",
			spec: config.HostSpec{OS: "windows", RexBin: `C:\Program Files\Rex\rex.exe`},
			want: `"C:\Program Files\Rex\rex.exe" __internal dial-stdio`,
		},
		{
			name: "windows powershell single quote",
			spec: config.HostSpec{OS: "windows", Shell: "powershell", RexBin: `C:\Program Files\Rex's App\rex.exe`},
			want: `& 'C:\Program Files\Rex''s App\rex.exe' __internal dial-stdio`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := rexconn.FormatRemoteDialCommand(tc.spec)
			if got != tc.want {
				t.Fatalf("FormatRemoteDialCommand(%+v) = %q, want %q", tc.spec, got, tc.want)
			}
		})
	}

	var recordedMu sync.Mutex
	var recordedCmds []string
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = fmt.Fprint(w, "win-ok")
	})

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
	srvCfg := &ssh.ServerConfig{
		PublicKeyCallback: func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(clientPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized")
		},
	}
	srvCfg.AddHostKey(hostSigner)
	backend := httptest.NewServer(handler)
	defer backend.Close()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "id_ed25519")
	_ = os.WriteFile(keyPath, pem.EncodeToMemory(pemBlock), 0o600)
	khPath := filepath.Join(dir, "known_hosts")
	_ = os.WriteFile(khPath, []byte(fmt.Sprintf("%s %s", ln.Addr().String(), string(ssh.MarshalAuthorizedKey(hostSigner.PublicKey())))), 0o644)

	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, aErr := ln.Accept()
			if aErr != nil {
				return
			}
			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				_, chans, reqs, hErr := ssh.NewServerConn(conn, srvCfg)
				if hErr != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for nc := range chans {
					ch, chReqs, _ := nc.Accept()
					wg.Add(1)
					go func(channel ssh.Channel, in <-chan *ssh.Request) {
						defer wg.Done()
						defer channel.Close()
						for req := range in {
							if req.Type == "exec" {
								var p struct{ Cmd string }
								_ = ssh.Unmarshal(req.Payload, &p)
								recordedMu.Lock()
								recordedCmds = append(recordedCmds, p.Cmd)
								recordedMu.Unlock()
								_ = req.Reply(true, nil)
								up, _ := net.Dial("tcp", backend.Listener.Addr().String())
								go func() { _, _ = io.Copy(up, channel) }()
								go func() { <-ctx.Done(); _ = up.Close(); _ = channel.Close() }()
								_, _ = io.Copy(channel, up)
								_ = up.Close()
								_, _ = channel.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							}
						}
					}(ch, chReqs)
				}
			}(c)
		}
	}()
	defer func() {
		cancel()
		_ = ln.Close()
		wg.Wait()
	}()

	mgr, err := rexconn.NewManager(config.AuthSSHConfig{PrivateKeyPath: keyPath, KnownHostsPath: khPath})
	if err != nil {
		t.Fatal(err)
	}
	defer mgr.Close()

	for _, spec := range []config.HostSpec{
		{ID: "win-host", Endpoint: "ssh://dev@" + ln.Addr().String(), OS: "windows", RexBin: "rex.exe"},
		{ID: "mac-host", Endpoint: "ssh://dev@" + ln.Addr().String(), OS: "darwin", RexBin: "/opt/homebrew/bin/rex"},
	} {
		c, dErr := mgr.Dial(context.Background(), spec)
		if dErr != nil {
			t.Fatalf("Dial(%s): %v", spec.ID, dErr)
		}
		_, _ = fmt.Fprint(c, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
		resp, rErr := http.ReadResponse(bufio.NewReader(c), nil)
		if rErr != nil {
			t.Fatal(rErr)
		}
		_ = resp.Body.Close()
		_ = c.Close()
	}

	recordedMu.Lock()
	defer recordedMu.Unlock()
	if len(recordedCmds) != 2 ||
		recordedCmds[0] != "rex.exe __internal dial-stdio" ||
		recordedCmds[1] != "'/opt/homebrew/bin/rex' __internal dial-stdio" {
		t.Fatalf("unexpected SSH exec commands: %#v", recordedCmds)
	}

	fakeBin := t.TempDir()
	fakeSSH := filepath.Join(fakeBin, "ssh")
	_ = os.WriteFile(fakeSSH, []byte("#!/bin/sh\necho \"CMD:$*\"\n"), 0o755)
	t.Setenv("PATH", fakeBin+string(os.PathListSeparator)+os.Getenv("PATH"))
	noCredsMgr, err := rexconn.NewManager(config.AuthSSHConfig{})
	if err != nil {
		t.Fatal(err)
	}
	defer noCredsMgr.Close()
	seConn, err := noCredsMgr.Dial(context.Background(), config.HostSpec{
		ID: "win-se", Endpoint: "ssh-exec://dev@win-host", OS: "windows", RexBin: "rex.exe",
	})
	if err != nil {
		t.Fatalf("ssh-exec windows: %v", err)
	}
	seOut, _ := io.ReadAll(seConn)
	_ = seConn.Close()
	if strings.Contains(string(seOut), "export PATH") || !strings.Contains(string(seOut), "rex.exe __internal dial-stdio") {
		t.Fatalf("unexpected Windows ssh-exec cmd: %q", string(seOut))
	}
}
