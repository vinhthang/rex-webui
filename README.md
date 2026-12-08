# Rex WebUI v0.6.0

Rex WebUI is a multi-host terminal workbench for Superlogical Rex. Browse a fleet of Linux, macOS, and Windows hosts, attach to persistent sessions, and follow agent activity from a browser or an installed desktop or mobile app. [Superlogical Rex](https://github.com/superlogical-ai)

## Quick start

Use the Go version declared by the project, Node.js 22, and pnpm 10. Configure a Rex host or start a local Rex daemon before attaching to its sessions. [go.mod](go.mod)

```sh
pnpm --dir web install --frozen-lockfile
make build
./bin/rex-webui --dev-local --listen 127.0.0.1:8767 \
  --host 'lab=ssh-exec://lab?label=Linux%20lab&arch=arm64&os=linux' \
  --host 'mac=ssh-exec://studio?label=Studio&arch=arm64&os=macos'
```

Open `http://127.0.0.1:8767`. The SSH aliases in this example come from your local OpenSSH configuration. For a local Unix socket, use `--host 'local=unix:///path/to/rex.sock'`.

## Architecture

| Layer | Responsibility |
| --- | --- |
| Go gateway | [cmd/rex-webui](cmd/rex-webui) and [internal](internal) serve the embedded frontend, authenticate proxy requests, and connect to Rex via native SSH, OpenSSH, or a Unix socket. The gateway proxies control, terminal data, and file-transfer WebSockets and reports fleet state over server-sent events (SSE). |
| Snapshot and data stream | [internal/wasmcodec](internal/wasmcodec) builds `ghostsnp.wasm`, which validates Ghostty snapshot framing and CRC32C records. The frontend hydrates the initial screen and uses [RexApcDemuxer](web/src/protocol/apcDemuxer.ts) to separate live VT bytes from channel-scoped Rex APC events. |
| Terminal renderer | [TerminalPane](web/src/components/TerminalPane.tsx) renders through `@xterm/xterm`. Desktop attempts WebGL2 and falls back to the default renderer. Compact mobile uses xterm’s Canvas/DOM rendering path without the WebGL addon. |
| Pane ownership | [OwnershipCoordinator](web/src/protocol/ownership.ts) coordinates pane ownership and terminal resize RPCs. View-Only leaves the remote dimensions under the existing owner’s control. |

The workbench uses Rex API revision 31 with minimum revision 24. Control, terminal data, and file bytes use `rex.control.v1`, `rex.data.terminal.v1`, and `rex.data.bytes.v1`, respectively.

## Workbench features

- **Desktop workbench.** Split terminals horizontally or vertically, work with floating panes, stash and restore panes, rename windows and panes, and zoom the active pane. Open the Command Palette with `⌘K`, `Ctrl+Shift+K`, or `Ctrl+Shift+P` to switch hosts or sessions, jump to alerts, or run workbench actions. Bare `Ctrl+K` still goes to the terminal for Readline. `Shift+Enter`, `Option/Alt+Enter`, `Ctrl+J`, `Shift+Tab`, multi-line clipboard paste, and the optional floating **Prompt** composer work out of the box with Kitty Keyboard Protocol TUIs such as `agy`, Claude Code, and Codex while preserving IME composition.
- **Kitty keyboard and safe paste.** Rex forwards chords such as `Shift+Enter`, `Alt+Enter`, `Ctrl+Enter`, `Ctrl+J`, and `Shift+Tab` through `client.key` so server-side Ghostty can encode the active Kitty keyboard mode. Clipboard paste normalizes line endings and strips unsafe C0, C1, DEL, and bidirectional control characters.
- **Mobile workbench.** Start at the fleet Home screen and tap a session to open the full-bleed Terminal screen. The Reader view shows unwrapped scrollback for selection and reading. The touch keybar and multi-line composer support EN and VI voice input when the browser provides it. Use Auto-Fit to own terminal dimensions or lock View-Only to observe. **Syncing terminal…** appears while the initial snapshot hydrates.
- **Session links and recovery.** Share `#host=lab&session=work` on desktop or `#terminal?host=lab&session=work` for the mobile terminal. The URL accepts a session label or ID, and browser Back and Forward restore routes. A session with zero windows can open a new window in place. Delete a session through the two-step confirmation in a session list or mobile session controls, which sends `session.destroy`.
- **Remote files.** Files opens at the focused pane’s known CWD, and **Pane CWD** jumps back after browsing elsewhere. Toggle dotfiles, inspect human-readable sizes, preview UTF-8 files up to 256 KB, or paste a shell-quoted path into the terminal. Download files from the drawer or upload from the drawer or by dropping files onto a terminal pane.
- **Agent alerts and diagnostics.** The **Agent Attention Inbox** aggregates `OSC 7501` activity across hosts and can jump directly to a pane. Enable **Browser notifications** in the inbox to receive new done, blocked, and error alerts when the page is hidden or the alerting pane is out of focus. Open **Diag** for protocol events, connection and ownership state, and the build `version`, `commit`, and `build_time` when stamped.

## Install as a desktop or mobile app

Open Rex on its HTTPS URL. On desktop or Mobile Home, select **Install**. From the desktop Command Palette, select **Install Rex App**. If the browser provides an install prompt, Rex opens it directly. Otherwise Rex shows the steps for your browser. **Hide install button** saves your preference on that origin. The palette action remains available in a regular browser window.

| Platform | Browser install path |
| --- | --- |
| Chrome or Helium on desktop | Use the install icon in the address bar when offered. In Chrome, the menu also offers **Cast, save, and share → Install page as app…**. [Chrome Help](https://support.google.com/chrome/answer/9658361?hl=en-EN) |
| Microsoft Edge on desktop | Use the install icon in the address bar or **More tools → Apps → Install this site as an app**. [Microsoft Support](https://support.microsoft.com/en-US/edge/install-manage-or-uninstall-apps-in-microsoft-edge) |
| Safari on macOS | Choose **File → Add to Dock…**, then click **Add**. Launch the app from the Dock or Spotlight. [Apple Support](https://support.apple.com/en-ca/104996) |
| Safari on iPhone or iPad | Choose **Share → Add to Home Screen**. Enable **Open as Web App** if offered, then tap **Add**. [Apple iPhone User Guide](https://support.apple.com/en-mide/guide/iphone/iph42ab2f3a7/27/ios/27) |
| Chrome on Android | Open the browser menu and choose **Add to home screen → Install** when offered. [Chrome Help](https://support.google.com/chrome/answer/9658361?co=GENIE_PLATFORM%3DAndroid&hl=en) |

Installed desktop apps can use the Window Controls Overlay when the browser supports and enables it. Rex reserves room for native window buttons and makes the unused topbar area draggable. The manifest also provides standalone mode.

The production app registers a root-scoped service worker. Page navigations go to the network for SSO, and failed connections show an offline page with a **Reload** button. The worker caches successful, unredirected static bundles and app icons. API requests, SSE, and WebSocket connections remain browser-managed. Live sessions require a network connection.

## Zero-Trust proxy and security headers

1. Serve the gateway behind an authenticating reverse proxy at `PUBLIC_BASE_URL`. Terminate TLS at the proxy and let it authenticate the user.
2. Have the proxy supply `X-Proxy-Auth-Secret` matching `PROXY_AUTH_SECRET` and `X-Auth-Request-Email` matching an entry in `REX_WEBUI_ALLOWED_EMAILS`. Strip client-supplied values before injecting these headers.
3. Forward WebSocket upgrades with their `Origin` intact. The gateway checks that the origin matches the configured public origin. In `--dev-local` mode, the gateway binds to loopback and allows loopback browser origins.
4. Use `--metrics-listen` for a separate internal listener that exposes unauthenticated `/metrics` and `/api/health`. On the main listener, `/api/health` is public and `/metrics` is protected.

The gateway sends `Content-Security-Policy` with `worker-src 'self'`, `manifest-src 'self'`, and `'wasm-unsafe-eval'` for the Ghostty codec. It also sets `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff`. The manifest and service worker use `Cache-Control: no-store`, and `/sw.js` declares its root scope with `Service-Worker-Allowed: /`.

## Configuration

| Environment variable | CLI flag | Default and purpose |
| --- | --- | --- |
| `REX_WEBUI_DEV_LOCAL` | `--dev-local` | `false`. Enables loopback-only development without upstream SSO headers. |
| `PORT` | — | `8767`. Supplies the port when the main address is unset. Port `8080` is forbidden. |
| `REX_WEBUI_LISTEN` | `--listen` | `0.0.0.0:$PORT` in production and `127.0.0.1:$PORT` in dev-local mode. Explicit addresses include a port. |
| `REX_WEBUI_METRICS_LISTEN` | `--metrics-listen` | Empty. Set to an internal `host:port`, such as `127.0.0.1:9090`, to expose a separate scrape listener. |
| `PUBLIC_BASE_URL` | — | Required in production. The public origin, such as `https://rex.example.com`. |
| `PROXY_AUTH_SECRET` | — | Required in production. The proxy-to-gateway shared secret. |
| `REX_WEBUI_ALLOWED_EMAILS` | — | Required in production. Comma-separated allowlist of authenticated users. |
| `REX_WEBUI_HOSTS` | `--host` (repeatable) | Empty. Comma-separated `id=endpoint` entries. Passing any `--host` flags replaces the environment list. |
| `SSH_PRIVATE_KEY` | — | Empty. Inline PEM private key for native SSH. Takes precedence over `SSH_PRIVATE_KEY_PATH`. |
| `SSH_PRIVATE_KEY_PATH` | — | Empty. Path to the PEM private key for native SSH. |
| `SSH_KNOWN_HOSTS` | — | Empty. Inline OpenSSH `known_hosts` entries for native SSH host verification. |
| `SSH_KNOWN_HOSTS_PATH` | — | Empty. Path to an OpenSSH `known_hosts` file. Takes precedence over `SSH_KNOWN_HOSTS`. |

Each native SSH deployment supplies a private key and a known-hosts source. OpenSSH-backed `ssh-exec://` uses the local SSH configuration instead.

### Host endpoints

| Scheme | Example | Behavior |
| --- | --- | --- |
| `ssh://` | `linux=ssh://rexuser@linux.example:22?os=linux&arch=amd64` | Uses the built-in Go SSH client, verifies host keys, and pools SSH connections. |
| `ssh-exec://` | `mac=ssh-exec://studio?os=macos&arch=arm64` | Starts the local OpenSSH executable with `BatchMode=yes`. Suitable for workstation aliases and agent-backed local SSH access. |
| `unix://` | `local=unix:///var/run/rex.sock` | Connects to a Unix socket visible to the gateway process. |

Supply these optional endpoint query parameters. Quote CLI host specs so the shell preserves `&` separators. URL-encode spaces, backslashes, and other reserved characters in parameter values.

| Parameter | Values and defaults |
| --- | --- |
| `label` | Display name. Defaults to the host ID. |
| `arch` | Architecture label such as `arm64` or `amd64`. |
| `os` | `linux`, `macos`, `darwin`, or `windows`. The gateway normalizes `macos` to `darwin`. |
| `shell` | `posix`, `cmd`, or `powershell`. This describes the remote SSH login shell used to invoke Rex. The default follows POSIX quoting on Linux and macOS, and CMD quoting for Windows. Use `shell=powershell` when Windows OpenSSH launches PowerShell. |
| `rex_bin` | Remote Rex executable. Defaults to `/usr/bin/rex` for Linux or an omitted OS, `/opt/homebrew/bin/rex` for macOS, and `rex.exe` for Windows. |

```sh
./bin/rex-webui --dev-local \
  --host 'win=ssh://rexuser@win.example?label=Windows&os=windows&shell=powershell&rex_bin=C%3A%5CProgram%20Files%5CRex%5Crex.exe'
```

The distroless container runs as `nonroot` and has no shell or OpenSSH executable. Use native `ssh://` with the remote login user in each endpoint, or mount a Unix socket the container user can access. Mount SSH keys and known-hosts files with permissions appropriate for the container user.

For a macOS workstation behind NAT, a reverse SSH tunnel lets the gateway reach its SSH server without opening router ports. From the workstation, run `ssh -N -T -R <gateway_ip>:2203:127.0.0.1:22 gateway-host` with scoped `GatewayPorts clientspecified` on the gateway, then configure the Rex host at the gateway address on port `2203`.

## Build and test

```sh
make build
make test
pnpm --dir web typecheck
```

`make build` generates `ghostsnp.wasm`, builds the web app, copies assets into the Go embed directory, and writes `bin/rex-webui` with the Git commit and UTC build time. `make test` runs the Go race suite and Vitest. The server integration tests use loopback listeners.

The Docker build accepts `APP_VERSION`, `GIT_COMMIT`, and `BUILD_TIME`. To stamp a v0.6.0 image explicitly, use:

```sh
docker buildx build --platform linux/arm64 --load \
  --build-arg APP_VERSION=0.6.0 \
  --build-arg GIT_COMMIT="$(git rev-parse HEAD)" \
  --build-arg BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  -t rex-webui:0.6.0 .
```

Release CI publishes Linux arm64 and amd64 images. Tag builds stamp the version from the Git tag, while local `make build` uses the Go source version. The running build exposes its metadata through authenticated `/api/me` and the Diagnostics drawer.
