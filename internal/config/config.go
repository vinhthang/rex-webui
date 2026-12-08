package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/vinhthang/rex-webui/internal/version"
)

type HostSpec struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Endpoint string `json:"endpoint"`
	RexBin   string `json:"rex_bin"`
	Arch     string `json:"arch,omitempty"`
	OS       string `json:"os,omitempty"`
	Shell    string `json:"shell,omitempty"`
}

type AuthSSHConfig struct {
	PrivateKeyPEM  string
	PrivateKeyPath string
	KnownHostsData string
	KnownHostsPath string
}

type Config struct {
	Port              int
	ListenAddr        string
	MetricsListenAddr string
	DevLocal          bool
	ProxySecret       string
	AllowedEmails     []string
	PublicBaseURL     string
	Hosts             []HostSpec
	SSH               AuthSSHConfig
	RexAppName        string
	RexVersion        string
	RexCommit         string
	RexBuildTime      string
}

type CLIOverrides struct {
	Listen        string
	MetricsListen string
	DevLocal      *bool
	Hosts         []string
}

func FromEnv(cli *CLIOverrides) (Config, error) {
	cfg := Config{
		Port:          8767,
		PublicBaseURL: strings.TrimSpace(os.Getenv("PUBLIC_BASE_URL")),
		ProxySecret:   strings.TrimSpace(os.Getenv("PROXY_AUTH_SECRET")),
		RexAppName:    version.AppName,
		RexVersion:    version.AppVersion,
		RexCommit:     version.ShortCommit(),
		RexBuildTime:  version.BuildTime,
	}

	if rawPort := strings.TrimSpace(os.Getenv("PORT")); rawPort != "" {
		p, err := strconv.Atoi(rawPort)
		if err != nil || p < 1 || p > 65535 {
			return Config{}, fmt.Errorf("invalid PORT %q", rawPort)
		}
		cfg.Port = p
	}
	if cfg.Port == 8080 {
		return Config{}, errors.New("port 8080 is forbidden per fleet port governance; use 8767")
	}

	if rawDev := strings.TrimSpace(os.Getenv("REX_WEBUI_DEV_LOCAL")); rawDev != "" {
		b, err := strconv.ParseBool(rawDev)
		if err != nil {
			return Config{}, fmt.Errorf("invalid REX_WEBUI_DEV_LOCAL %q: %w", rawDev, err)
		}
		cfg.DevLocal = b
	}
	if cli != nil && cli.DevLocal != nil {
		cfg.DevLocal = *cli.DevLocal
	}

	cfg.ListenAddr = strings.TrimSpace(os.Getenv("REX_WEBUI_LISTEN"))
	if cli != nil && strings.TrimSpace(cli.Listen) != "" {
		cfg.ListenAddr = strings.TrimSpace(cli.Listen)
	}
	if cfg.ListenAddr == "" {
		if cfg.DevLocal {
			cfg.ListenAddr = fmt.Sprintf("127.0.0.1:%d", cfg.Port)
		} else {
			cfg.ListenAddr = fmt.Sprintf("0.0.0.0:%d", cfg.Port)
		}
	}

	_, portStr, err := net.SplitHostPort(cfg.ListenAddr)
	if err != nil {
		return Config{}, fmt.Errorf("invalid listen address %q: %w", cfg.ListenAddr, err)
	}
	if lp, err := strconv.Atoi(portStr); err == nil {
		if lp == 8080 {
			return Config{}, errors.New("listen port 8080 is forbidden per fleet port governance")
		}
		cfg.Port = lp
	}

	if cfg.DevLocal {
		host, _, _ := net.SplitHostPort(cfg.ListenAddr)
		ip := net.ParseIP(host)
		if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			return Config{}, fmt.Errorf("--dev-local requires a loopback listen address, got %q", cfg.ListenAddr)
		}
	}

	if rawEmails := strings.TrimSpace(os.Getenv("REX_WEBUI_ALLOWED_EMAILS")); rawEmails != "" {
		for _, e := range strings.Split(rawEmails, ",") {
			if clean := strings.ToLower(strings.TrimSpace(e)); clean != "" {
				cfg.AllowedEmails = append(cfg.AllowedEmails, clean)
			}
		}
	}

	if !cfg.DevLocal {
		if cfg.ProxySecret == "" {
			return Config{}, errors.New("PROXY_AUTH_SECRET is required outside --dev-local mode")
		}
		if len(cfg.AllowedEmails) == 0 {
			return Config{}, errors.New("REX_WEBUI_ALLOWED_EMAILS is required outside --dev-local mode")
		}
		if cfg.PublicBaseURL == "" {
			return Config{}, errors.New("PUBLIC_BASE_URL is required outside --dev-local mode")
		}
		pubU, pubErr := url.Parse(cfg.PublicBaseURL)
		if pubErr != nil || (pubU.Scheme != "http" && pubU.Scheme != "https") || pubU.Host == "" {
			return Config{}, fmt.Errorf("invalid PUBLIC_BASE_URL %q: must be an http(s) origin", cfg.PublicBaseURL)
		}
	}

	cfg.MetricsListenAddr = strings.TrimSpace(os.Getenv("REX_WEBUI_METRICS_LISTEN"))
	if cli != nil && strings.TrimSpace(cli.MetricsListen) != "" {
		cfg.MetricsListenAddr = strings.TrimSpace(cli.MetricsListen)
	}
	if cfg.MetricsListenAddr != "" {
		_, mPortStr, mErr := net.SplitHostPort(cfg.MetricsListenAddr)
		if mErr != nil {
			return Config{}, fmt.Errorf("invalid metrics listen address %q: %w", cfg.MetricsListenAddr, mErr)
		}
		mp, mpErr := strconv.Atoi(mPortStr)
		if mpErr != nil || mp < 1 || mp > 65535 {
			return Config{}, fmt.Errorf("invalid metrics listen port in %q", cfg.MetricsListenAddr)
		}
		if mp == 8080 {
			return Config{}, errors.New("metrics listen port 8080 is forbidden per fleet port governance")
		}
	}

	cfg.SSH = AuthSSHConfig{
		PrivateKeyPEM:  strings.TrimSpace(os.Getenv("SSH_PRIVATE_KEY")),
		PrivateKeyPath: strings.TrimSpace(os.Getenv("SSH_PRIVATE_KEY_PATH")),
		KnownHostsData: strings.TrimSpace(os.Getenv("SSH_KNOWN_HOSTS")),
		KnownHostsPath: strings.TrimSpace(os.Getenv("SSH_KNOWN_HOSTS_PATH")),
	}

	var rawHosts []string
	if envHosts := strings.TrimSpace(os.Getenv("REX_WEBUI_HOSTS")); envHosts != "" {
		for _, item := range strings.Split(envHosts, ",") {
			if s := strings.TrimSpace(item); s != "" {
				rawHosts = append(rawHosts, s)
			}
		}
	}
	if cli != nil && len(cli.Hosts) > 0 {
		rawHosts = cli.Hosts
	}
	seenIDs := make(map[string]bool, len(rawHosts))
	for _, spec := range rawHosts {
		h, err := ParseHostSpec(spec)
		if err != nil {
			return Config{}, err
		}
		if seenIDs[h.ID] {
			return Config{}, fmt.Errorf("duplicate host id %q", h.ID)
		}
		seenIDs[h.ID] = true
		cfg.Hosts = append(cfg.Hosts, h)
	}

	return cfg, nil
}

func ParseHostSpec(raw string) (HostSpec, error) {
	eq := strings.IndexByte(raw, '=')
	if eq <= 0 || eq == len(raw)-1 {
		return HostSpec{}, fmt.Errorf("host spec must be id=endpoint, got %q", raw)
	}
	id := strings.TrimSpace(raw[:eq])
	if id == "" || strings.ContainsAny(id, "/ \t\r\n") {
		return HostSpec{}, fmt.Errorf("invalid host id %q", id)
	}
	endpoint := strings.TrimSpace(raw[eq+1:])
	u, err := url.Parse(endpoint)
	if err != nil {
		return HostSpec{}, fmt.Errorf("invalid host endpoint %q: %w", endpoint, err)
	}
	switch u.Scheme {
	case "ssh", "ssh-exec":
		if u.Host == "" || strings.HasPrefix(u.Hostname(), "-") || strings.HasPrefix(u.Host, "-") {
			return HostSpec{}, fmt.Errorf("invalid ssh host in %q", endpoint)
		}
		if u.User != nil && strings.HasPrefix(u.User.Username(), "-") {
			return HostSpec{}, fmt.Errorf("invalid ssh username in %q", endpoint)
		}
	case "unix":
		if u.Path == "" {
			return HostSpec{}, fmt.Errorf("unix endpoint requires path in %q", endpoint)
		}
	default:
		return HostSpec{}, fmt.Errorf("unsupported endpoint scheme %q in %q", u.Scheme, endpoint)
	}

	q := u.Query()
	osName := strings.ToLower(strings.TrimSpace(q.Get("os")))
	if osName == "macos" {
		osName = "darwin"
	}
	switch osName {
	case "", "linux", "darwin", "windows":
	default:
		return HostSpec{}, fmt.Errorf("unsupported host os %q in %q", q.Get("os"), endpoint)
	}
	shell := strings.ToLower(strings.TrimSpace(q.Get("shell")))
	switch shell {
	case "", "posix", "cmd", "powershell":
	default:
		return HostSpec{}, fmt.Errorf("unsupported host shell %q in %q", q.Get("shell"), endpoint)
	}
	rexBin := q.Get("rex_bin")
	if rexBin == "" {
		switch osName {
		case "windows":
			rexBin = "rex.exe"
		case "darwin":
			rexBin = "/opt/homebrew/bin/rex"
		default:
			rexBin = "/usr/bin/rex"
		}
	}
	label := q.Get("label")
	if label == "" {
		label = id
	}
	arch := q.Get("arch")
	u.RawQuery = ""

	return HostSpec{
		ID:       id,
		Label:    label,
		Endpoint: u.String(),
		RexBin:   rexBin,
		Arch:     arch,
		OS:       osName,
		Shell:    shell,
	}, nil
}
