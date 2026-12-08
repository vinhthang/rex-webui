package rexconn

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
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
	SSHBinary         string
	CurrentUserFn     func() (string, error)
}

type pooledClient struct {
	client *ssh.Client
	cancel context.CancelFunc
	done   chan struct{}
}

type Manager struct {
	authSSH    config.AuthSSHConfig
	opts       Options
	signer     ssh.Signer
	hostKeyCB  ssh.HostKeyCallback
	mu         sync.Mutex
	sshClients map[string]*pooledClient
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
	if opts.SSHBinary == "" {
		opts.SSHBinary = "ssh"
	}
	if opts.CurrentUserFn == nil {
		opts.CurrentUserFn = func() (string, error) {
			cur, err := user.Current()
			if err != nil {
				return "", err
			}
			return cur.Username, nil
		}
	}
	m := &Manager{
		authSSH:    authSSH,
		opts:       opts,
		sshClients: make(map[string]*pooledClient),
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

func (m *Manager) PooledClientCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sshClients)
}

func (m *Manager) resolveSSHUsername(u *url.URL) string {
	if u.User != nil && u.User.Username() != "" {
		return u.User.Username()
	}
	if curName, curErr := m.opts.CurrentUserFn(); curErr == nil {
		return curName
	}
	return ""
}

func (m *Manager) ValidateHosts(hosts []config.HostSpec) error {
	checkedSSHExec := false
	for _, hs := range hosts {
		u, err := url.Parse(hs.Endpoint)
		if err != nil {
			return fmt.Errorf("host %q endpoint: %w", hs.ID, err)
		}
		switch u.Scheme {
		case "ssh-exec":
			if !checkedSSHExec {
				if _, lookErr := exec.LookPath(m.opts.SSHBinary); lookErr != nil {
					return fmt.Errorf("host %q uses ssh-exec:// which requires %q in PATH (use ssh:// in distroless containers): %w", hs.ID, m.opts.SSHBinary, lookErr)
				}
				checkedSSHExec = true
			}
		case "ssh":
			if m.signer == nil {
				return fmt.Errorf("host %q uses ssh:// which requires SSH_PRIVATE_KEY or SSH_PRIVATE_KEY_PATH", hs.ID)
			}
			if m.hostKeyCB == nil {
				return fmt.Errorf("host %q uses ssh:// which requires SSH_KNOWN_HOSTS or SSH_KNOWN_HOSTS_PATH", hs.ID)
			}
			if m.resolveSSHUsername(u) == "" {
				return fmt.Errorf("host %q uses ssh:// which requires a username (e.g. ssh://user@host)", hs.ID)
			}
		}
	}
	return nil
}

func (m *Manager) Close() {
	m.mu.Lock()
	entries := make([]*pooledClient, 0, len(m.sshClients))
	for id, entry := range m.sshClients {
		entries = append(entries, entry)
		delete(m.sshClients, id)
	}
	m.mu.Unlock()
	for _, entry := range entries {
		entry.cancel()
		_ = entry.client.Close()
		<-entry.done
	}
}

func (m *Manager) Dial(ctx context.Context, host config.HostSpec) (net.Conn, error) {
	u, err := url.Parse(host.Endpoint)
	if err != nil {
		return nil, err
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
		return dialSSHExec(ctx, m.opts.SSHBinary, host.ID, alias, host)
	case "ssh":
		return m.dialSSHNative(ctx, host, u)
	default:
		return nil, fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
}

func (m *Manager) dialSSHNative(ctx context.Context, host config.HostSpec, u *url.URL) (net.Conn, error) {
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
	username := m.resolveSSHUsername(u)
	if username == "" {
		return nil, errors.New("ssh endpoint must specify username (e.g. ssh://user@host)")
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
	cmd := FormatRemoteDialCommand(host)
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
		return existing.client, nil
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
		return prev.client, nil
	}
	pCtx, pCancel := context.WithCancel(context.Background())
	entry := &pooledClient{
		client: client,
		cancel: pCancel,
		done:   make(chan struct{}),
	}
	m.sshClients[hostID] = entry
	m.mu.Unlock()
	go m.keepaliveLoop(pCtx, hostID, entry)
	return client, nil
}

func (m *Manager) keepaliveLoop(ctx context.Context, hostID string, entry *pooledClient) {
	defer close(entry.done)
	ticker := time.NewTicker(m.opts.KeepaliveInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			kaCh := make(chan error, 1)
			go func() {
				_, _, err := entry.client.SendRequest("keepalive@openssh.com", true, nil)
				kaCh <- err
			}()
			kaTimer := time.NewTimer(m.opts.KeepaliveTimeout)
			select {
			case err := <-kaCh:
				kaTimer.Stop()
				if err != nil {
					m.evictEntry(hostID, entry)
					return
				}
			case <-kaTimer.C:
				m.evictEntry(hostID, entry)
				<-kaCh
				return
			case <-ctx.Done():
				kaTimer.Stop()
				<-kaCh
				return
			}
		}
	}
}

func (m *Manager) evictEntry(hostID string, entry *pooledClient) {
	m.mu.Lock()
	if m.sshClients[hostID] == entry {
		delete(m.sshClients, hostID)
	}
	m.mu.Unlock()
	entry.cancel()
	_ = entry.client.Close()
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
	entry := m.sshClients[hostID]
	var waitDone chan struct{}
	if entry != nil && entry.client == client {
		delete(m.sshClients, hostID)
		waitDone = entry.done
		entry.cancel()
	}
	m.mu.Unlock()
	_ = client.Close()
	if waitDone != nil {
		<-waitDone
	}
}

type limitedBuffer struct {
	mu    sync.Mutex
	buf   bytes.Buffer
	limit int
}

func (lb *limitedBuffer) Write(p []byte) (int, error) {
	lb.mu.Lock()
	defer lb.mu.Unlock()
	rem := lb.limit - lb.buf.Len()
	if rem > 0 {
		if len(p) <= rem {
			lb.buf.Write(p)
		} else {
			lb.buf.Write(p[:rem])
		}
	}
	return len(p), nil
}

func (lb *limitedBuffer) String() string {
	lb.mu.Lock()
	defer lb.mu.Unlock()
	return lb.buf.String()
}

func dialSSHExec(ctx context.Context, sshBin, hostID, alias string, host config.HostSpec) (net.Conn, error) {
	dialCmd := FormatRemoteDialCommand(host)
	var remoteCmd string
	if strings.EqualFold(host.OS, "windows") || host.Shell == "cmd" || host.Shell == "powershell" {
		remoteCmd = dialCmd
	} else {
		remoteCmd = fmt.Sprintf("export PATH=\"$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:$PATH\" && exec %s", dialCmd)
	}
	cmd := exec.Command(sshBin, "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-T", "--", alias, remoteCmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	stderrBuf := &limitedBuffer{limit: 4096}
	cmd.Stderr = stderrBuf
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("ssh-exec start %s: %w", alias, err)
	}

	var waitOnce sync.Once
	var waitErr error
	waitDone := make(chan struct{})
	waitCmd := func() {
		waitOnce.Do(func() {
			waitErr = cmd.Wait()
			if waitErr != nil {
				if diag := strings.TrimSpace(stderrBuf.String()); diag != "" {
					log.Printf("ssh-exec host=%s alias=%s failed (%v): %s", hostID, alias, waitErr, diag)
				}
			}
			close(waitDone)
		})
	}

	var closeOnce sync.Once
	conn := &stdioConn{
		r: stdout,
		w: stdin,
		eofErrFn: func() error {
			waitCmd()
			if waitErr != nil {
				if diag := strings.TrimSpace(stderrBuf.String()); diag != "" {
					return fmt.Errorf("ssh-exec %s: %w: %s", alias, waitErr, diag)
				}
				return fmt.Errorf("ssh-exec %s: %w", alias, waitErr)
			}
			return io.EOF
		},
		closeFn: func() error {
			var ret error
			closeOnce.Do(func() {
				_ = stdin.Close()
				go waitCmd()
				select {
				case <-waitDone:
				case <-time.After(150 * time.Millisecond):
					if cmd.Process != nil {
						_ = cmd.Process.Kill()
					}
					<-waitDone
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

func isSafeBareWindowsToken(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isAlpha := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
		isDigit := c >= '0' && c <= '9'
		switch {
		case isAlpha || isDigit:
		case c == '_' || c == '.' || c == '/' || c == ':' || c == '\\' || c == '-':
		default:
			return false
		}
	}
	return true
}

// FormatRemoteDialCommand formats the remote `rex __internal dial-stdio` command
// for POSIX shells, Windows cmd.exe, or Windows PowerShell.
func FormatRemoteDialCommand(host config.HostSpec) string {
	bin := strings.NewReplacer("\r", "", "\n", "").Replace(strings.TrimSpace(host.RexBin))
	if bin == "" {
		switch strings.ToLower(strings.TrimSpace(host.OS)) {
		case "windows":
			bin = "rex.exe"
		case "darwin", "macos":
			bin = "/opt/homebrew/bin/rex"
		default:
			bin = "/usr/bin/rex"
		}
	}
	shell := strings.ToLower(strings.TrimSpace(host.Shell))
	osName := strings.ToLower(strings.TrimSpace(host.OS))
	if shell == "powershell" {
		return "& '" + strings.ReplaceAll(bin, "'", "''") + "' __internal dial-stdio"
	}
	if osName == "windows" || shell == "cmd" {
		if isSafeBareWindowsToken(bin) {
			return bin + " __internal dial-stdio"
		}
		return `"` + strings.ReplaceAll(bin, `"`, `\"`) + `" __internal dial-stdio`
	}
	return shellSingleQuote(bin) + " __internal dial-stdio"
}

type stdioConn struct {
	r        io.Reader
	w        io.WriteCloser
	eofErrFn func() error
	closeFn  func() error
	once     sync.Once
	closed   bool
	mu       sync.Mutex
}

func (s *stdioConn) Read(p []byte) (int, error) {
	n, err := s.r.Read(p)
	if err == io.EOF && s.eofErrFn != nil {
		return n, s.eofErrFn()
	}
	return n, err
}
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
