package main

import (
	"context"
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/vinhthang/rex-webui/internal/auth"
	"github.com/vinhthang/rex-webui/internal/config"
	"github.com/vinhthang/rex-webui/internal/hub"
	"github.com/vinhthang/rex-webui/internal/rexconn"
	"github.com/vinhthang/rex-webui/internal/server"
)

//go:embed all:static
var embeddedStatic embed.FS

type multiHostFlag []string

func (m *multiHostFlag) String() string { return strings.Join(*m, ",") }
func (m *multiHostFlag) Set(v string) error {
	*m = append(*m, v)
	return nil
}

func main() {
	devLocalFlag := flag.Bool("dev-local", false, "run on loopback without upstream SSO headers")
	listenFlag := flag.String("listen", "", "listen address (default 0.0.0.0:8767 or 127.0.0.1:8767 with --dev-local)")
	metricsListenFlag := flag.String("metrics-listen", "", "optional internal listen address for unauthenticated /metrics and /api/health")
	var hostFlags multiHostFlag
	flag.Var(&hostFlags, "host", "Rex host endpoint id=ssh://...|ssh-exec://...|unix://... (repeatable)")
	flag.Parse()

	var devPtr *bool
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "dev-local" {
			devPtr = devLocalFlag
		}
	})

	cfg, err := config.FromEnv(&config.CLIOverrides{
		Listen:        *listenFlag,
		MetricsListen: *metricsListenFlag,
		DevLocal:      devPtr,
		Hosts:         hostFlags,
	})
	if err != nil {
		log.Fatalf("config error: %v", err)
	}

	mgr, err := rexconn.NewManager(cfg.SSH)
	if err != nil {
		log.Fatalf("ssh manager error: %v", err)
	}
	defer mgr.Close()
	if err := mgr.ValidateHosts(cfg.Hosts); err != nil {
		log.Fatalf("host transport error: %v", err)
	}

	var allowedOrigins []string
	if cfg.PublicBaseURL != "" {
		allowedOrigins = append(allowedOrigins, cfg.PublicBaseURL)
	}

	guard := auth.NewGuard(auth.Options{
		DevLocal:       cfg.DevLocal,
		ProxySecret:    cfg.ProxySecret,
		AllowedEmails:  cfg.AllowedEmails,
		AllowedOrigins: allowedOrigins,
		PublicPaths: map[string]bool{
			"/api/health": true,
		},
	})

	fleetHub := hub.New(cfg.Hosts, mgr.Dial)
	staticSub, err := fs.Sub(embeddedStatic, "static")
	if err != nil {
		log.Fatalf("static embed error: %v", err)
	}

	srv := server.New(cfg, guard, fleetHub, mgr.Dial, staticSub)
	httpSrv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go fleetHub.Run(ctx)

	var metricsSrv *http.Server
	if cfg.MetricsListenAddr != "" {
		metricsSrv = &http.Server{
			Addr:              cfg.MetricsListenAddr,
			Handler:           srv.MetricsHandler(),
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			log.Printf("rex-webui metrics listening on %s", cfg.MetricsListenAddr)
			if err := metricsSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				log.Fatalf("metrics listen failed: %v", err)
			}
		}()
	}

	go func() {
		log.Printf("rex-webui listening on %s (dev_local=%v, hosts=%d)", cfg.ListenAddr, cfg.DevLocal, len(cfg.Hosts))
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen failed: %v", err)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if metricsSrv != nil {
		if err := metricsSrv.Shutdown(shutdownCtx); err != nil {
			fmt.Fprintf(os.Stderr, "metrics shutdown error: %v\n", err)
		}
	}
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		fmt.Fprintf(os.Stderr, "shutdown error: %v\n", err)
	}
}
