# Rex WebUI

Multi-host web workbench for [Superlogical Rex](https://github.com/superlogical-ai) (`api_revision: 31`).

## Architecture

- **Go BFF Gateway (`cmd/rex-webui`, `internal/*`)**: Connects to remote Rex hosts via native SSH (`golang.org/x/crypto/ssh` executing `rex __internal dial-stdio`), local `ssh-exec://`, or local `unix://` sockets. Aggregates cross-host `OSC 7501` status over SSE (`/api/fleet/events` with periodic `: ping` heartbeats), enforces Zero-Trust proxy headers (`X-Proxy-Auth-Secret`, `X-Auth-Request-Email`, WebSocket `Origin` matching `PUBLIC_BASE_URL`), sets strict CSP/clickjacking headers, and proxies `rex.control.v1`, `rex.data.terminal.v1`, and `rex.data.bytes.v1` WebSockets.
- **Ghostty Snapshot WASM Codec (`internal/wasmcodec` -> `ghostsnp.wasm`)**: Validates `GHOSTSNP` binary snapshot headers and per-record `CRC32C` frames in WebAssembly before hydrating `@xterm/xterm` WebGL2 and handing live bytes cleanly to `RexApcDemuxer` (`ESC _ rex1;<nonce>;<json> ESC \`).
- **Workbench UI (`web/`)**: Tiled splits, floating layers, zoom, non-destructive mobile Observer/Auto-Fit toggle, touch keybar & multi-line/voice composer, cross-host `OSC 7501` Agent Attention Inbox, and remote file browser / upload-download.

## Zero-Trust Proxy Topology

Outside `--dev-local` mode, `rex-webui` expects a Zero-Trust authenticating reverse proxy (such as `oauth2-proxy`, Pomerium, or Cloudflare Access) in front of it:

1. The proxy terminates TLS at `PUBLIC_BASE_URL`, authenticates the user, and forwards `X-Proxy-Auth-Secret` (matching `PROXY_AUTH_SECRET`) and `X-Auth-Request-Email` (an address listed in `REX_WEBUI_ALLOWED_EMAILS`).
2. WebSocket upgrades require `Origin` to match `PUBLIC_BASE_URL` (or loopback `http(s)://127.0.0.1|localhost|::1` in `--dev-local` mode).
3. `/metrics` requires authentication on the main listener. To expose Prometheus metrics without auth on an internal scrape interface, set `REX_WEBUI_METRICS_LISTEN` / `--metrics-listen` (e.g., `127.0.0.1:9090`).

## Configuration

| Variable | CLI Flag | Required | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `REX_WEBUI_DEV_LOCAL` | `--dev-local` | No | `false` | Run on loopback without upstream SSO headers |
| `PORT` | — | No | `8767` | Default listen port (`8080` is forbidden) |
| `REX_WEBUI_LISTEN` | `--listen` | No | `0.0.0.0:8767` (`127.0.0.1:8767` dev) | Main HTTP/WebSocket bind address |
| `REX_WEBUI_METRICS_LISTEN` | `--metrics-listen` | No | `""` | Optional separate unauthenticated `/metrics` + `/api/health` bind address |
| `PUBLIC_BASE_URL` | — | Prod | `""` | Public `http(s)://` origin allowed for WebSocket upgrades |
| `PROXY_AUTH_SECRET` | — | Prod | `""` | Shared secret verified against `X-Proxy-Auth-Secret` |
| `REX_WEBUI_ALLOWED_EMAILS` | — | Prod | `""` | Comma-separated allowlist for `X-Auth-Request-Email` |
| `REX_WEBUI_HOSTS` | `--host` (repeatable) | No | `""` | Comma-separated `id=scheme://...` host specs (`rex_bin`, `label`, `arch` query params) |
| `SSH_PRIVATE_KEY` | — | `ssh://` | `""` | Inline PEM private key for native SSH transport |
| `SSH_PRIVATE_KEY_PATH` | — | `ssh://` | `""` | Path to PEM private key for native SSH transport |
| `SSH_KNOWN_HOSTS` | — | `ssh://` | `""` | Inline OpenSSH `known_hosts` entries for host key verification |
| `SSH_KNOWN_HOSTS_PATH` | — | `ssh://` | `""` | Path to OpenSSH `known_hosts` file |

## Transport Modes & Container Constraints

- **`ssh://user@host[:port]`**: Native Go SSH client (`known_hosts`-verified, pooled with keepalives). **Use this in Docker/Kubernetes**: the distroless image (`gcr.io/distroless/static-debian12:nonroot`) runs as `nonroot` with no shell or `/usr/bin/ssh`, and requires explicit `user@` in every `ssh://` URL.
- **`ssh-exec://[user@]alias`**: Invokes local `ssh` (`BatchMode=yes`) and uses `~/.ssh/config` aliases. Intended for local workstation `--dev-local` development; startup fails fast if `ssh` is missing from `PATH`.
- **`unix:///path/to/rex.sock`**: Direct local Unix domain socket connection.

## Local Development

```bash
make build
./bin/rex-webui --dev-local --listen 127.0.0.1:8767 \
  --host "arm10=ssh-exec://arm10?arch=arm64&label=arm10" \
  --host "gce10=ssh-exec://gce10?arch=amd64&label=gce10"
```

## Tests

```bash
make test
```
