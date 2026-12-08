.PHONY: wasm test-go test-web test build

wasm:
	go run ./cmd/genwasm -out web/public/ghostsnp.wasm

test-go:
	go test -race ./...

test-web: wasm
	pnpm --dir web test

test: test-go test-web

build: wasm
	pnpm --dir web build
	mkdir -p cmd/rex-webui/static
	find cmd/rex-webui/static -mindepth 1 ! -name '.gitkeep' -delete
	cp -R web/dist/* cmd/rex-webui/static/
	CGO_ENABLED=0 go build -ldflags="-s -w -X github.com/vinhthang/rex-webui/internal/version.GitCommit=$$(git rev-parse --short=12 HEAD) -X github.com/vinhthang/rex-webui/internal/version.BuildTime=$$(date -u +%Y-%m-%dT%H:%M:%SZ)" -o bin/rex-webui ./cmd/rex-webui
