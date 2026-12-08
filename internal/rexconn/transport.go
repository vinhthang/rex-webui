package rexconn

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/vinhthang/rex-webui/internal/config"
)

type DialFunc func(ctx context.Context, host config.HostSpec) (net.Conn, error)

type Options struct {
	HandshakeTimeout  time.Duration
	SessionTimeout    time.Duration
	KeepaliveInterval time.Duration
	KeepaliveTimeout  time.Duration
}

type Manager struct {
	authSSH    config.AuthSSHConfig
	opts       Options
	signer     ssh.Signer
	hostKeyCB  ssh.HostKeyCallback
	mu         sync.Mutex
	sshClients map[string]*ssh.Client
}

func NewManager(authSSH config.AuthSSHConfig) (*Manager, error) {
	return NewManagerWithOptions(authSSH, Options{})
}

func NewManagerWithOptions(authSSH config.AuthSSHConfig, opts Options) (*Manager, error) {
	if opts.HandshakeTimeout <= 0 {
		opts.HandshakeTimeout = 10 * time.Second
	}
	if opts.SessionTimeout <= 0 {
		opts.SessionTimeout = 10 * time.Second
	}
	if opts.KeepaliveInterval <= 0 {
		opts.KeepaliveInterval = 15 * time.Second
	}
	if opts.KeepaliveTimeout <= 0 {
		opts.KeepaliveTimeout = 10 * time.Second
	}
	m := &Manager{
		authSSH:    authSSH,
		opts:       opts,
		sshClients: make(map[string]*ssh.Client),
	}
	var err error
	if authSSH.PrivateKeyPEM != "" {
		m.signer, err = ssh.ParsePrivateKey([]byte(authSSH.PrivateKeyPEM))
		if err != nil {
			return nil, fmt.Errorf("parse SSH_PRIVATE_KEY: %w", err)
		}
	} else if authSSH.PrivateKeyPath != "" {
		raw, readErr := os.ReadFile(authSSH.PrivateKeyPath)
		if readErr != nil {
			return nil, fmt.Errorf("read SSH_PRIVATE_KEY_PATH: %w", readErr)
		}
		m.signer, err = ssh.ParsePrivateKey(raw)
		if err != nil {
			return nil, fmt.Errorf("parse SSH_PRIVATE_KEY_PATH: %w", err)
		}
	}

	var khPath string
	if authSSH.KnownHostsPath != "" {
		khPath = authSSH.KnownHostsPath
	} else if authSSH.KnownHostsData != "" {
		f, tmpErr := os.CreateTemp("", "rex-known-hosts-*")
		if tmpErr != nil {
			return nil, tmpErr
		}
		if _, wErr := f.WriteString(authSSH.KnownHostsData + "\n"); wErr != nil {
			_ = f.Close()
			return nil, wErr
		}
		_ = f.Close()
		khPath = f.Name()
		defer os.Remove(khPath)
	}
	if khPath != "" {
		m.hostKeyCB, err = knownhosts.New(khPath)
		if err != nil {
			return nil, fmt.Errorf("parse known_hosts: %w", err)
		}
	}
	return m, nil
}

func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, c := range m.sshClients {
		_ = c.Close()
		delete(m.sshClients, id)
	}
}

func (m *Manager) Dial(ctx context.Context, host config.HostSpec) (net.Conn, error) {
	u, err := url.Parse(host.Endpoint)
	if err != nil {
		return nil, err
	}
	rexBin := host.RexBin
	if rexBin == "" {
		rexBin = "/usr/bin/rex"
	}

	switch u.Scheme {
	case "unix":
		path := u.Path
		if unesc, uErr := url.PathUnescape(u.EscapedPath()); uErr == nil && unesc != "" {
			path = unesc
		}
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	case "ssh-exec":
		alias := u.Host
		if u.User != nil && u.User.Username() != "" {
			alias = u.User.Username() + "@" + alias
		}
		return dialSSHExec(ctx, alias, rexBin)
	case "ssh":
		return m.dialSSHNative(ctx, host, u, rexBin)
	default:
		return nil, fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
}

func (m *Manager) dialSSHNative(ctx context.Context, host config.HostSpec, u *url.URL, rexBin string) (net.Conn, error) {
	if m.signer == nil {
		return nil, errors.New("ssh dial requires SSH_PRIVATE_KEY or SSH_PRIVATE_KEY_PATH")
	}
	if m.hostKeyCB == nil {
		return nil, errors.New("ssh dial requires SSH_KNOWN_HOSTS or SSH_KNOWN_HOSTS_PATH")
	}
	addr := u.Host
	if !strings.Contains(addr, ":") {
		addr += ":22"
	}
	username := ""
	if u.User != nil {
		username = u.User.Username()
	}
	if username == "" {
		if cur, err := user.Current(); err == nil {
			username = cur.Username
		}
	}

	client, err := m.getOrConnectSSH(ctx, host.ID, addr, username)
	if err != nil {
		return nil, err
	}
	sess, err := m.openSession(ctx, host.ID, client)
	if err != nil {
		// Stale pooled connection -> reset once and reconnect
		m.dropSSHClient(host.ID, client)
		client, err = m.getOrConnectSSH(ctx, host.ID, addr, username)
		if err != nil {
			return nil, err
		}
		sess, err = m.openSession(ctx, host.ID, client)
		if err != nil {
			m.dropSSHClient(host.ID, client)
			return nil, err
		}
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		return nil, err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		_ = sess.Close()
		return nil, err
	}
	cmd := rexBin + " __internal dial-stdio"
	if err := sess.Start(cmd); err != nil {
		_ = stdin.Close()
		_ = sess.Close()
		return nil, fmt.Errorf("ssh start %q: %w", cmd, err)
	}

	conn := &stdioConn{
		r: stdout,
		w: stdin,
		closeFn: func() error {
			_ = stdin.Close()
			_ = sess.Close()
			_ = sess.Wait()
			return nil
		},
	}
	return conn, nil
}

func (m *Manager) getOrConnectSSH(ctx context.Context, hostID, addr, username string) (*ssh.Client, error) {
	m.mu.Lock()
	existing := m.sshClients[hostID]
	m.mu.Unlock()
	if existing != nil {
		return existing, nil
	}

	cfg := &ssh.ClientConfig{
		User:            username,
		Auth:            []ssh.AuthMethod{ssh.PublicKeys(m.signer)},
		HostKeyCallback: m.hostKeyCB,
		Timeout:         m.opts.HandshakeTimeout,
	}
	d := net.Dialer{Timeout: m.opts.HandshakeTimeout}
	rawConn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(m.opts.HandshakeTimeout)
	if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
		deadline = ctxDeadline
	}
	_ = rawConn.SetDeadline(deadline)

	hsDone := make(chan struct{})
	var hsWg sync.WaitGroup
	if ctx.Done() != nil {
		hsWg.Add(1)
		go func() {
			defer hsWg.Done()
			select {
			case <-ctx.Done():
				_ = rawConn.Close()
			case <-hsDone:
			}
		}()
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, cfg)
	close(hsDone)
	hsWg.Wait()
	if err != nil {
		_ = rawConn.Close()
		return nil, err
	}
	_ = rawConn.SetDeadline(time.Time{})
	client := ssh.NewClient(c, chans, reqs)

	m.mu.Lock()
	if prev := m.sshClients[hostID]; prev != nil {
		m.mu.Unlock()
		_ = client.Close()
		return prev, nil
	}
	m.sshClients[hostID] = client
	m.mu.Unlock()
	return client, nil
}

func (m *Manager) openSession(ctx context.Context, hostID string, client *ssh.Client) (*ssh.Session, error) {
	type res struct {
		sess *ssh.Session
		err  error
	}
	ch := make(chan res, 1)
	go func() {
		s, err := client.NewSession()
		ch <- res{sess: s, err: err}
	}()

	timer := time.NewTimer(m.opts.SessionTimeout)
	defer timer.Stop()

	select {
	case r := <-ch:
		return r.sess, r.err
	case <-timer.C:
		m.dropSSHClient(hostID, client)
		r := <-ch
		if r.sess != nil {
			_ = r.sess.Close()
		}
		return nil, fmt.Errorf("ssh session open timeout after %s", m.opts.SessionTimeout)
	case <-ctx.Done():
		m.dropSSHClient(hostID, client)
		r := <-ch
		if r.sess != nil {
			_ = r.sess.Close()
		}
		return nil, ctx.Err()
	}
}

func (m *Manager) dropSSHClient(hostID string, client *ssh.Client) {
	m.mu.Lock()
	if m.sshClients[hostID] == client {
		delete(m.sshClients, hostID)
	}
	m.mu.Unlock()
	_ = client.Close()
}

func dialSSHExec(ctx context.Context, alias, rexBin string) (net.Conn, error) {
	remoteCmd := fmt.Sprintf("export PATH=\"$HOME/.local/bin:/usr/local/bin:$PATH\" && exec %s __internal dial-stdio", shellSingleQuote(rexBin))
	cmd := exec.Command("ssh", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-T", alias, remoteCmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("ssh-exec start %s: %w", alias, err)
	}

	var closeOnce sync.Once
	conn := &stdioConn{
		r: stdout,
		w: stdin,
		closeFn: func() error {
			var ret error
			closeOnce.Do(func() {
				_ = stdin.Close()
				done := make(chan error, 1)
				go func() { done <- cmd.Wait() }()
				select {
				case <-done:
				case <-time.After(150 * time.Millisecond):
					if cmd.Process != nil {
						_ = cmd.Process.Kill()
					}
					<-done
				}
			})
			return ret
		},
	}
	_ = ctx
	return conn, nil
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

type stdioConn struct {
	r       io.Reader
	w       io.WriteCloser
	closeFn func() error
	once    sync.Once
	closed  bool
	mu      sync.Mutex
}

func (s *stdioConn) Read(p []byte) (int, error)  { return s.r.Read(p) }
func (s *stdioConn) Write(p []byte) (int, error) { return s.w.Write(p) }

func (s *stdioConn) Close() error {
	var err error
	s.once.Do(func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
		err = s.closeFn()
	})
	return err
}

func (s *stdioConn) LocalAddr() net.Addr              { return stdioAddr("local") }
func (s *stdioConn) RemoteAddr() net.Addr             { return stdioAddr("rex-stdio") }
func (s *stdioConn) SetDeadline(time.Time) error      { return nil }
func (s *stdioConn) SetReadDeadline(time.Time) error  { return nil }
func (s *stdioConn) SetWriteDeadline(time.Time) error { return nil }

type stdioAddr string

func (a stdioAddr) Network() string { return "stdio" }
func (a stdioAddr) String() string  { return string(a) }
