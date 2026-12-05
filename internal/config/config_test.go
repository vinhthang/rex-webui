package config_test

import (
	"testing"

	"github.com/vinhthang/rex-webui/internal/config"
)

func TestLoadRejectsPort8080AndEnforcesDevLocalLoopback(t *testing.T) {
	t.Setenv("PORT", "8080")
	if _, err := config.FromEnv(nil); err == nil {
		t.Fatal("expected PORT=8080 to be rejected per fleet port governance")
	}

	t.Setenv("PORT", "8767")
	t.Setenv("REX_WEBUI_HOSTS", "arm10=ssh-exec://arm10,gce10=ssh-exec://gce10")
	t.Setenv("REX_WEBUI_DEV_LOCAL", "true")
	t.Setenv("REX_WEBUI_LISTEN", "0.0.0.0:8767")
	if _, err := config.FromEnv(nil); err == nil {
		t.Fatal("expected --dev-local on 0.0.0.0 to be rejected")
	}

	t.Setenv("REX_WEBUI_LISTEN", "127.0.0.1:8767")
	cfg, err := config.FromEnv(nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Port != 8767 {
		t.Fatalf("Port=%d want 8767", cfg.Port)
	}
	if len(cfg.Hosts) != 2 || cfg.Hosts[0].ID != "arm10" || cfg.Hosts[1].ID != "gce10" {
		t.Fatalf("unexpected hosts: %+v", cfg.Hosts)
	}
	if cfg.Hosts[0].RexBin != "/usr/bin/rex" {
		t.Fatalf("RexBin=%q want /usr/bin/rex", cfg.Hosts[0].RexBin)
	}
}

func TestProdRequiresProxySecretAndAllowedEmails(t *testing.T) {
	t.Setenv("REX_WEBUI_DEV_LOCAL", "false")
	t.Setenv("PORT", "8767")
	t.Setenv("PROXY_AUTH_SECRET", "")
	t.Setenv("REX_WEBUI_ALLOWED_EMAILS", "thanghv@gmail.com")
	if _, err := config.FromEnv(nil); err == nil {
		t.Fatal("expected missing PROXY_AUTH_SECRET in non-dev mode to fail")
	}

	t.Setenv("PROXY_AUTH_SECRET", "super-secret-value")
	t.Setenv("REX_WEBUI_ALLOWED_EMAILS", "")
	if _, err := config.FromEnv(nil); err == nil {
		t.Fatal("expected missing REX_WEBUI_ALLOWED_EMAILS in non-dev mode to fail")
	}

	// Valid non-dev with CLI override
	t.Setenv("REX_WEBUI_ALLOWED_EMAILS", "thanghv@gmail.com")
	devFalse := false
	cfg, err := config.FromEnv(&config.CLIOverrides{Listen: "127.0.0.1:8767", DevLocal: &devFalse})
	if err != nil || cfg.ListenAddr != "127.0.0.1:8767" {
		t.Fatalf("unexpected err/listen: %v %+v", err, cfg)
	}

	// Port bounds & invalid listen port 8080
	for _, badPort := range []string{"0", "65536", "abc"} {
		t.Setenv("PORT", badPort)
		if _, err := config.FromEnv(&config.CLIOverrides{DevLocal: &devFalse}); err == nil {
			t.Fatalf("expected invalid PORT=%s error", badPort)
		}
	}
	for _, okPort := range []string{"1", "65535"} {
		t.Setenv("PORT", okPort)
		if _, err := config.FromEnv(&config.CLIOverrides{DevLocal: &devFalse}); err != nil {
			t.Fatalf("unexpected error for boundary PORT=%s: %v", okPort, err)
		}
	}
	t.Setenv("PORT", "8767")
	if _, err := config.FromEnv(&config.CLIOverrides{Listen: ":8080", DevLocal: &devFalse}); err == nil {
		t.Fatal("expected CLI --listen :8080 to be rejected")
	}
}
