# Rex WebUI

Multi-host web & mobile workbench for [Superlogical Rex](https://github.com/superlogical-ai) (`api_revision: 31`).

Rex WebUI connects to one or more Rex servers across **Linux**, **macOS**, and **Windows**, multiplexing `rex.control.v1`, `rex.data.terminal.v1`, and `rex.data.bytes.v1` through a Zero-Trust Go BFF into a Ghostty-snapshot + `@xterm/xterm` WebGL2 workbench.

## Features

- **Multi-Host Fleet Sidebar & Switcher**: Connect any mix of Linux (`x86-64` / `arm64`), macOS (`darwin` / `macos`), and native Windows hosts (`os=windows`, `cmd` / `powershell` ConPTY sessions) over `ssh://`, `ssh-exec://`, or `unix://`.
- **Desktop Workbench**: Tiled horizontal/vertical split panes with draggable split dividers, floating layers and stashed-pane tray, pane zoom, inline window/pane renaming, scrollback find bar (`Cmd/Ctrl+F`), live foreground `proc · cwd` & listening `:port` pills, trusted `OSC 7577` session resume actions (`Resume`), and optional diagnostics telemetry drawer.
- **Kitty Keyboard Protocol & Safe Paste**:
  - Forwards physical chorded/non-character keys (`Shift+Enter`, `Option/Alt+Enter`, `Ctrl+Enter`, `Ctrl+J`, `Shift+Tab`, control and navigation keys) through `client.key` so server-side `libghostty` encodes active Kitty keyboard modes cleanly inside TUI coding agents (`agy`, `claude`, `codex`) while preserving IME composition and browser clipboard/search shortcuts.
  - Capture-phase clipboard paste sanitization normalizes line endings and strips unsafe C0/C1/DEL/bidi controls before dispatching `block.event` (`paste`).
  - Optional Desktop **Prompt** button opens the centered floating multi-line & voice composer (`Shift+Enter` for newline, `Enter` to send).
- **Mobile Workbench**:
  - Two-screen mobile flow (fleet home -> full-bleed terminal) with `visualViewport`-anchored layout (`interactive-widget=resizes-content`).
  - Floating multi-line prompt composer (`Enter` / `↵` button inserts a newline, `↑` submits via bracketed paste + `CR`), toggleable quick-key strip (`Ctrl`, `Alt`, `Super`, `^C`, `↵ Line`, arrows), and **Raw** terminal key mode for full-screen TUIs.
  - Built-in Web Speech API voice dictation (`EN` / `VI` toggle) and unwrapped **Reader** scrollback view for scrolling/selecting long terminal output.
- **Cooperative Resize Ownership**: Defaults to Auto-Fit `Owner` mode so desktop and mobile viewports size the active pane naturally, with a one-click **View-Only** (`Observer`) lock.
- **Cross-Host Agent Inbox (`OSC 7501`)**: Aggregates `working` / `done` / `blocked` / `error` agent notifications across all configured hosts over SSE (`/api/fleet/events`) with one-click cross-host pane jump.
- **Remote File Browser & Transfer**: Browse remote directories, download files, and drag-and-drop batch upload over `rex.data.bytes.v1`.

## Architecture

- **Go BFF Gateway (`cmd/rex-webui`, `internal/*`)**:
  - Maintains pooled `golang.org/x/crypto/ssh` control connections executing `rex __internal dial-stdio` (or local `ssh-exec://` / `unix://`), tracks fleet connectivity and `OSC 7501` status in `internal/hub`, and enforces Zero-Trust SSO headers, WebSocket `Origin` checks, and strict CSP/security headers (`internal/auth`, `internal/server`).
  - Embeds built frontend assets and `ghostsnp.wasm` (`internal/server`).
- **Ghostty Snapshot WASM Codec (`internal/wasmcodec` -> `ghostsnp.wasm`)**:
  - Validates `GHOSTSNP` binary snapshot headers and `CRC32C` frames in WebAssembly before hydrating `@xterm/xterm` and stripping duplicate browser-side terminal query replies (`vtInputFilter`).
- **Frontend Workbench (`web/`)**:
  - React 19 + TypeScript + Vite SPA using `@xterm/xterm` (`AddonFit`, `AddonSearch`, `AddonWebLinks`, `AddonWebgl`).

## Configuration

| Variable | CLI Flag | Required | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `REX_WEBUI_DEV_LOCAL` | `--dev-local` | No | `false` | Run on loopback without upstream SSO headers |
| `PORT` | — | No | `8767` | HTTP/WebSocket port (`8080` is disallowed) |
| `REX_WEBUI_LISTEN` | `--listen` | No | `0.0.0.0:8767` (`127.0.0.1:8767` dev) | Main listener bind address |
| `REX_WEBUI_METRICS_LISTEN` | `--metrics-listen` | No | `""` | Optional separate unauthenticated `/metrics` + `/api/health` bind address |
| `PUBLIC_BASE_URL` | — | Prod | `""` | Allowed `http(s)://` origin for WebSocket upgrades |
| `PROXY_AUTH_SECRET` | — | Prod | `""` | Shared secret verified against `X-Proxy-Auth-Secret` |
| `REX_WEBUI_ALLOWED_EMAILS` | — | Prod | `""` | Comma-separated allowlist for `X-Auth-Request-Email` |
| `REX_WEBUI_HOSTS` | `--host` (repeatable) | No | `""` | Comma-separated `id=scheme://...` host specs (see query params below) |
| `SSH_PRIVATE_KEY` | — | `ssh://` | `""` | Inline PEM private key for native SSH transport |
| `SSH_PRIVATE_KEY_PATH` | — | `ssh://` | `""` | Path to PEM private key for native SSH transport |
| `SSH_KNOWN_HOSTS` | — | `ssh://` | `""` | Inline OpenSSH `known_hosts` entries |
| `SSH_KNOWN_HOSTS_PATH` | — | `ssh://` | `""` | Path to OpenSSH `known_hosts` file |

### Host Spec Format (`REX_WEBUI_HOSTS` / `--host`)

```text
<id>=<scheme>://<user@host[:port]|socket_path>?label=<name>&arch=<arch>&os=<linux|darwin|macos|windows>&shell=<posix|cmd|powershell>&rex_bin=<path>
```

| Query Param | Values / Default | Purpose |
| :--- | :--- | :--- |
| `label` | Defaults to `<id>` | Display name in UI & notifications |
| `arch` | e.g. `arm64`, `amd64` | Architecture badge |
| `os` | `linux`, `darwin` (`macos`), `windows` | Sets default `rex_bin` (`rex.exe` on Windows, `/opt/homebrew/bin/rex` on macOS, `/usr/bin/rex` on Linux) and remote command quoting |
| `shell` | `posix`, `cmd`, `powershell` | Controls remote dial command quoting for OpenSSH on Windows (`DefaultShell` `cmd.exe` vs `pwsh.exe`) |
| `rex_bin` | Override binary path | Explicit path on the remote host (URL-encoded if it contains spaces or backslashes) |

## Transport Modes & Cross-Platform Hosts

- **`ssh://user@host[:port]`** *(recommended for containers/Kubernetes)*: Native Go SSH client (`known_hosts`-verified, pooled with keepalives). Distroless runtime (`gcr.io/distroless/static-debian12:nonroot`) contains no `/usr/bin/ssh`, so `user@` must be explicit in every `ssh://` URL.
- **`ssh-exec://[user@]alias`**: Invokes the local OpenSSH client (`BatchMode=yes`) using `~/.ssh/config` aliases (handy for `--dev-local` workstation testing).
- **`unix:///path/to/rex.sock`**: Connects directly to a local Rex server socket.

### Example Multi-OS Fleet (`REX_WEBUI_HOSTS`)

```text
linux-arm=ssh://dev@198.51.100.10:22?arch=arm64&os=linux&label=linux-arm,
linux-x64=ssh://dev@198.51.100.11:22?arch=amd64&os=linux&label=linux-x64,
mac-workstation=ssh://dev@198.51.100.10:2203?arch=arm64&os=darwin&label=mac-workstation,
win-workstation=ssh://dev@198.51.100.20:22?arch=amd64&os=windows&label=win-workstation
```

For workstations behind NAT or overlapping VPNs (such as macOS running another VPN), a `launchd` reverse SSH tunnel (`ssh -N -T -R <gateway_ip>:2203:127.0.0.1:22 gateway-host` with scoped `GatewayPorts clientspecified` on the gateway) lets the gateway reach `rex` on macOS without opening router ports or adding conflicting routes.

## Zero-Trust Proxy Topology

Outside `--dev-local` mode, place an authenticating reverse proxy (such as `oauth2-proxy`, Pomerium, or Cloudflare Access) in front of `rex-webui`:

1. Terminate TLS at `PUBLIC_BASE_URL`, authenticate the user, and inject `X-Proxy-Auth-Secret` (`PROXY_AUTH_SECRET`) and `X-Auth-Request-Email` (`REX_WEBUI_ALLOWED_EMAILS`).
2. WebSocket upgrades enforce an exact `Origin` match against `PUBLIC_BASE_URL` (or loopback origins in `--dev-local`).
3. `/api/health` responds unauthenticated on the main listener for container probes; `/metrics` requires authentication on the main listener unless `REX_WEBUI_METRICS_LISTEN` is configured.

## Local Development & Tests

```bash
# Build ghostsnp.wasm, frontend bundle, and static Go binary -> ./bin/rex-webui
make build

# Run locally against hosts in ~/.ssh/config or a local socket
./bin/rex-webui --dev-local --listen 127.0.0.1:8767 \
  --host "local=unix://$HOME/Library/Application%20Support/rex/server.sock?os=darwin&label=local" \
  --host "dev-vm=ssh-exec://dev-vm?arch=arm64&os=linux&label=dev-vm"

# Run full Go race suite + WASM + Vitest frontend suite
make test
```

## Container Image

```bash
docker build -t rex-webui:local .
```
