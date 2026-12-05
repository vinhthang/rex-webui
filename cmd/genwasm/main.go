package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/vinhthang/rex-webui/internal/wasmcodec"
)

func main() {
	out := flag.String("out", "web/public/ghostsnp.wasm", "output wasm file path")
	flag.Parse()

	if err := os.MkdirAll(filepath.Dir(*out), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "mkdir failed: %v\n", err)
		os.Exit(1)
	}
	wasm := wasmcodec.EncodeModule()
	if err := os.WriteFile(*out, wasm, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "write failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("wrote %d bytes to %s\n", len(wasm), *out)
}
