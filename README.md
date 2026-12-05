# Rex WebUI

Multi-host web workbench for [Superlogical Rex](https://github.com/superlogical-ai) (`api_revision: 31`).

## Architecture
- **Go BFF Gateway (`cmd/rex-webui`, `internal/*`)**: Connects to remote Rex hosts via `golang.org/x/crypto/ssh` (`rex __internal dial-stdio`), `ssh-exec://`, or local `unix://` sockets, aggregates cross-host `OSC 7501` status via SSE (`/api/fleet/events`), enforces Zero-Trust proxy headers (`X-Proxy-Auth-Secret`, `X-Auth-Request-Email`, WebSocket `Origin`), and proxies `rex.control.v1`, `rex.data.terminal.v1`, and `rex.data.bytes.v1` WebSockets.
- **Ghostty Snapshot WASM Codec (`internal/wasmcodec` -> `ghostsnp.wasm`)**: Validates `GHOSTSNP` binary snapshot headers and per-record `CRC32C` frames in WebAssembly before hydrating `@xterm/xterm` WebGL2 and handing live bytes cleanly to `RexApcDemuxer` (`ESC _ rex1;<nonce>;<json> ESC \`).
- **Workbench UI (`web/`)**: Tiled splits, floating layers, zoom, non-destructive mobile Observer Mode (`< 900px` default with explicit `"Claim Size"` toggle), touch keybar, cross-host `OSC 7501` Agent Attention Inbox, and remote file browser / upload-download.

## Local Development

```bash
make build
./bin/rex-webui --dev-local --listen 127.0.0.1:8767 \
  --host "arm10=ssh-exec://arm10?arch=arm64&label=arm10" \
  --host "gce10=ssh-exec://gce10?arch=amd64&label=gce10"
```

## Tests

```bash
go test -race ./...
pnpm --dir web test
```
