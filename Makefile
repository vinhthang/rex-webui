.PHONY: wasm test-go test-web test build

wasm:
	go run ./cmd/genwasm -out web/public/ghostsnp.wasm

test-go:
	go test -race ./...

test-web:
	pnpm --dir web test

test: test-go test-web

build: wasm
	pnpm --dir web build
	mkdir -p cmd/rex-webui/static
	rm -rf cmd/rex-webui/static/*
	cp -R web/dist/* cmd/rex-webui/static/
	CGO_ENABLED=0 go build -o bin/rex-webui ./cmd/rex-webui
