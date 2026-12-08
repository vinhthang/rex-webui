package wasmcodec_test

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"hash/crc32"
	"os/exec"
	"testing"

	"github.com/vinhthang/rex-webui/internal/wasmcodec"
)

func buildTestGHOSTSNP(cols, rows uint16, extraPayload []byte) []byte {
	castagnoli := crc32.MakeTable(crc32.Castagnoli)
	var out bytes.Buffer
	out.WriteString("GHOSTSNP")
	_ = binary.Write(&out, binary.LittleEndian, uint16(1))

	writeRecord := func(tag uint16, payload []byte) {
		var hdr [10]byte
		binary.LittleEndian.PutUint16(hdr[0:2], tag)
		binary.LittleEndian.PutUint32(hdr[2:6], uint32(len(payload)))
		c := crc32.New(castagnoli)
		_, _ = c.Write(hdr[0:6])
		_, _ = c.Write(payload)
		binary.LittleEndian.PutUint32(hdr[6:10], c.Sum32())
		out.Write(hdr[:])
		out.Write(payload)
	}

	var term [4]byte
	binary.LittleEndian.PutUint16(term[0:2], cols)
	binary.LittleEndian.PutUint16(term[2:4], rows)
	writeRecord(1, term[:])
	if len(extraPayload) > 0 {
		writeRecord(2, extraPayload)
	}
	writeRecord(6, nil) // TAG_FINISH
	return out.Bytes()
}

func TestEncodeModuleIsValidWasmAndDetectsGHOSTSNP(t *testing.T) {
	wasmBytes := wasmcodec.EncodeModule()
	if len(wasmBytes) < 64 {
		t.Fatalf("expected non-empty wasm binary, got %d bytes", len(wasmBytes))
	}
	if !bytes.Equal(wasmBytes[0:4], []byte{0x00, 'a', 's', 'm'}) {
		t.Fatalf("missing \\0asm magic: %x", wasmBytes[0:4])
	}
	snap := buildTestGHOSTSNP(132, 42, []byte("screen-data"))
	res, err := wasmcodec.ScanGHOSTSNPGo(append(snap, []byte("\x1b[32mok\x1b[0m")...))
	if err != nil {
		t.Fatalf("expected valid GHOSTSNP, got %v", err)
	}
	if res.SnapshotLen != len(snap) {
		t.Fatalf("SnapshotLen=%d want %d", res.SnapshotLen, len(snap))
	}
	if res.Cols != 132 || res.Rows != 42 {
		t.Fatalf("dims=(%d,%d) want (132,42)", res.Cols, res.Rows)
	}
}

func TestScanGHOSTSNPRejectsCorruptedCRCAndBadMagic(t *testing.T) {
	snap := buildTestGHOSTSNP(80, 24, []byte("abc"))
	// Corrupt last byte of page payload (just before TAG_FINISH header)
	corrupt := append([]byte(nil), snap...)
	corrupt[len(corrupt)-11] ^= 0xff
	if _, err := wasmcodec.ScanGHOSTSNPGo(corrupt); err == nil {
		t.Fatal("expected CRC mismatch error on corrupted payload")
	}

	badMagic := append([]byte(nil), snap...)
	badMagic[0] = 'X'
	if _, err := wasmcodec.ScanGHOSTSNPGo(badMagic); err == nil {
		t.Fatal("expected invalid magic error")
	}

	truncLen, err := wasmcodec.ScanGHOSTSNPPrefixGo(snap[:len(snap)-2])
	if err != nil || truncLen != 0 {
		t.Fatalf("expected (0, nil) for incomplete prefix, got (%d, %v)", truncLen, err)
	}

	// Stream with no tag=1 terminal record should return 0x0 dims cleanly
	castagnoli := crc32.MakeTable(crc32.Castagnoli)
	var noTerm bytes.Buffer
	noTerm.WriteString("GHOSTSNP")
	_ = binary.Write(&noTerm, binary.LittleEndian, uint16(1))
	var finHdr [10]byte
	binary.LittleEndian.PutUint16(finHdr[0:2], 6)
	binary.LittleEndian.PutUint32(finHdr[2:6], 0)
	c := crc32.New(castagnoli)
	_, _ = c.Write(finHdr[0:6])
	binary.LittleEndian.PutUint32(finHdr[6:10], c.Sum32())
	noTerm.Write(finHdr[:])
	noTermRes, err := wasmcodec.ScanGHOSTSNPGo(noTerm.Bytes())
	if err != nil || noTermRes.Cols != 0 || noTermRes.Rows != 0 {
		t.Fatalf("expected (0, 0, nil) without tag=1, got (%+v, %v)", noTermRes, err)
	}

	// Prefix scanner boundary & error checks
	if n, err := wasmcodec.ScanGHOSTSNPPrefixGo(nil); err != nil || n != 0 {
		t.Fatalf("empty prefix got (%d, %v), want (0, nil)", n, err)
	}
	if n, err := wasmcodec.ScanGHOSTSNPPrefixGo([]byte("GHOSTSNP\x01\x00")); err != nil || n != 0 {
		t.Fatalf("10-byte header prefix got (%d, %v), want (0, nil)", n, err)
	}
	if n, err := wasmcodec.ScanGHOSTSNPPrefixGo(snap); err != nil || n != len(snap) {
		t.Fatalf("complete prefix got (%d, %v), want (%d, nil)", n, err, len(snap))
	}
	if _, err := wasmcodec.ScanGHOSTSNPPrefixGo(corrupt); err == nil {
		t.Fatal("expected ScanGHOSTSNPPrefixGo to fail on corrupt CRC")
	}
	if _, err := wasmcodec.ScanGHOSTSNPPrefixGo(badMagic); err == nil {
		t.Fatal("expected ScanGHOSTSNPPrefixGo to fail on bad magic")
	}
	badVer := append([]byte(nil), snap...)
	badVer[8] = 2
	if _, err := wasmcodec.ScanGHOSTSNPPrefixGo(badVer); err == nil {
		t.Fatal("expected ScanGHOSTSNPPrefixGo to fail on bad version")
	}
	// Payload size boundary: exactly 64 MiB is truncated (not ErrPayloadTooLarge); 64 MiB + 1 is ErrPayloadTooLarge
	var hdrExact [20]byte
	copy(hdrExact[:8], "GHOSTSNP")
	binary.LittleEndian.PutUint16(hdrExact[8:10], 1)
	binary.LittleEndian.PutUint16(hdrExact[10:12], 2)
	binary.LittleEndian.PutUint32(hdrExact[12:16], 64*1024*1024)
	if n, err := wasmcodec.ScanGHOSTSNPPrefixGo(hdrExact[:]); err != nil || n != 0 {
		t.Fatalf("exact 64 MiB header should be incomplete (0, nil), got (%d, %v)", n, err)
	}
	var hdrOver [20]byte
	copy(hdrOver[:], hdrExact[:])
	binary.LittleEndian.PutUint32(hdrOver[12:16], 64*1024*1024+1)
	if _, err := wasmcodec.ScanGHOSTSNPPrefixGo(hdrOver[:]); err == nil {
		t.Fatal("expected >64 MiB payload length to return ErrPayloadTooLarge")
	}

	// ScanGHOSTSNPGo rejects incomplete snapshots at every truncation point + 10-byte bad version boundary
	if _, err := wasmcodec.ScanGHOSTSNPGo([]byte("GHOST")); err == nil {
		t.Fatal("expected ErrTruncatedSnapshot on 5-byte prefix")
	}
	if _, err := wasmcodec.ScanGHOSTSNPGo([]byte("GHOSTSNP\x02\x00")); !errors.Is(err, wasmcodec.ErrUnsupportedVersion) {
		t.Fatalf("expected ErrUnsupportedVersion on 10-byte bad-version header, got %v", err)
	}
	if _, err := wasmcodec.ScanGHOSTSNPGo(hdrExact[:]); err == nil {
		t.Fatal("expected ErrTruncatedSnapshot on truncated record payload")
	}
	if _, err := wasmcodec.ScanGHOSTSNPGo([]byte("GHOSTSNP\x01\x00")); err == nil {
		t.Fatal("expected ErrTruncatedSnapshot on 10-byte header with no TAG_FINISH")
	}
}

func TestDifferentialWasmVsGoReference(t *testing.T) {
	nodePath, err := exec.LookPath("node")
	if err != nil {
		t.Fatalf("node binary required for WASM differential test: %v", err)
	}

	var corpus [][]byte
	// 1. Empty and every prefix of a full multi-record snapshot + trailing VT
	full := append(buildTestGHOSTSNP(132, 43, []byte("payload-bytes")), []byte("\x1b[32mhello\x1b[0m")...)
	for i := 0; i <= len(full); i++ {
		corpus = append(corpus, append([]byte(nil), full[:i]...))
	}
	// 2. Magic mutations at each byte index 0..7
	for idx := 0; idx < 8; idx++ {
		m := append([]byte(nil), full...)
		m[idx] ^= 0x5a
		corpus = append(corpus, m)
	}
	// 3. Version mutations (0, 2, 65535)
	for _, ver := range []uint16{0, 2, 65535} {
		v := append([]byte(nil), full...)
		binary.LittleEndian.PutUint16(v[8:10], ver)
		corpus = append(corpus, v)
	}
	// 4. Valid snapshot without tag=1 terminal record, and with short tag=1 (<4 bytes)
	castagnoli := crc32.MakeTable(crc32.Castagnoli)
	makeRec := func(tag uint16, payload []byte) []byte {
		var hdr [10]byte
		binary.LittleEndian.PutUint16(hdr[0:2], tag)
		binary.LittleEndian.PutUint32(hdr[2:6], uint32(len(payload)))
		c := crc32.New(castagnoli)
		_, _ = c.Write(hdr[0:6])
		_, _ = c.Write(payload)
		binary.LittleEndian.PutUint32(hdr[6:10], c.Sum32())
		return append(hdr[:], payload...)
	}
	noTerm := append([]byte("GHOSTSNP\x01\x00"), makeRec(2, []byte("grid"))...)
	noTerm = append(noTerm, makeRec(6, nil)...)
	corpus = append(corpus, noTerm)

	shortTerm := append([]byte("GHOSTSNP\x01\x00"), makeRec(1, []byte{80, 0})...)
	shortTerm = append(shortTerm, makeRec(6, nil)...)
	corpus = append(corpus, shortTerm)

	// 5. Corrupt header CRC & payload CRC
	corruptHdr := append([]byte(nil), full...)
	corruptHdr[16] ^= 0x01
	corpus = append(corpus, corruptHdr)
	corruptPay := append([]byte(nil), full...)
	corruptPay[20] ^= 0x80
	corpus = append(corpus, corruptPay)

	// 6. Payload length boundary: 64 MiB (truncated -> 0) and 64 MiB + 1 / 0xffffffff (too large -> -3)
	for _, plen := range []uint32{64 * 1024 * 1024, 64*1024*1024 + 1, 0xffffffff} {
		var h [20]byte
		copy(h[:8], "GHOSTSNP")
		binary.LittleEndian.PutUint16(h[8:10], 1)
		binary.LittleEndian.PutUint16(h[10:12], 2)
		binary.LittleEndian.PutUint32(h[12:16], plen)
		corpus = append(corpus, h[:])
	}

	hexCases := make([]string, len(corpus))
	for i, c := range corpus {
		hexCases[i] = hex.EncodeToString(c)
	}
	inBytes, err := json.Marshal(struct {
		WasmHex string   `json:"wasmHex"`
		Cases   []string `json:"cases"`
	}{
		WasmHex: hex.EncodeToString(wasmcodec.EncodeModule()),
		Cases:   hexCases,
	})
	if err != nil {
		t.Fatal(err)
	}

	const jsRunner = `
const fs = require('node:fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const wasmBytes = Buffer.from(input.wasmHex, 'hex');
(async () => {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const exp = instance.exports;
  const results = [];
  for (const h of input.cases) {
    const data = Buffer.from(h, 'hex');
    const allocLen = data.length > 0 ? data.length : 1;
    const bufPtr = exp.wasm_alloc(allocLen);
    const outPtr = exp.wasm_alloc(8);
    if (data.length > 0) {
      new Uint8Array(exp.memory.buffer, bufPtr, data.length).set(data);
    }
    const rc = exp.ghostsnp_scan(bufPtr, data.length, outPtr, outPtr + 4);
    const dv = new DataView(exp.memory.buffer, outPtr, 8);
    const cols = dv.getUint32(0, true);
    const rows = dv.getUint32(4, true);
    exp.wasm_free(outPtr, 8);
    exp.wasm_free(bufPtr, allocLen);
    const active = exp.active_allocs();
    results.push({ rc, cols, rows, active });
  }
  process.stdout.write(JSON.stringify(results));
})().catch((e) => { console.error(e); process.exit(1); });
`
	cmd := exec.Command(nodePath, "-e", jsRunner)
	cmd.Stdin = bytes.NewReader(inBytes)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node wasm runner failed (%v): %s", err, string(out))
	}

	var wasmResults []struct {
		RC     int32  `json:"rc"`
		Cols   uint32 `json:"cols"`
		Rows   uint32 `json:"rows"`
		Active int32  `json:"active"`
	}
	if err := json.Unmarshal(out, &wasmResults); err != nil {
		t.Fatalf("decode node output: %v (%s)", err, string(out))
	}
	if len(wasmResults) != len(corpus) {
		t.Fatalf("result count=%d want %d", len(wasmResults), len(corpus))
	}

	for i, data := range corpus {
		wr := wasmResults[i]
		if wr.Active != 0 {
			t.Fatalf("case %d: leaked WASM allocs=%d", i, wr.Active)
		}
		goLen, goErr := wasmcodec.ScanGHOSTSNPPrefixGo(data)
		switch {
		case wr.RC > 0:
			if goErr != nil || goLen != int(wr.RC) {
				t.Fatalf("case %d: wasm rc=%d, Go=(%d, %v)", i, wr.RC, goLen, goErr)
			}
			fullRes, fullErr := wasmcodec.ScanGHOSTSNPGo(data)
			if fullErr != nil || uint32(fullRes.Cols) != wr.Cols || uint32(fullRes.Rows) != wr.Rows {
				t.Fatalf("case %d: dims mismatch wasm=(%d,%d) go=(%d,%d,%v)", i, wr.Cols, wr.Rows, fullRes.Cols, fullRes.Rows, fullErr)
			}
		case wr.RC == 0:
			if goErr != nil || goLen != 0 {
				t.Fatalf("case %d: wasm rc=0 (incomplete), Go=(%d, %v)", i, goLen, goErr)
			}
		case wr.RC == -1:
			if !errors.Is(goErr, wasmcodec.ErrInvalidMagic) && !errors.Is(goErr, wasmcodec.ErrUnsupportedVersion) {
				t.Fatalf("case %d: wasm rc=-1, Go err=%v", i, goErr)
			}
		case wr.RC == -2:
			if !errors.Is(goErr, wasmcodec.ErrChecksumMismatch) {
				t.Fatalf("case %d: wasm rc=-2, Go err=%v", i, goErr)
			}
		case wr.RC == -3:
			if !errors.Is(goErr, wasmcodec.ErrPayloadTooLarge) {
				t.Fatalf("case %d: wasm rc=-3, Go err=%v", i, goErr)
			}
		default:
			t.Fatalf("case %d: unexpected wasm rc=%d", i, wr.RC)
		}
	}
}

func FuzzScanGHOSTSNP(f *testing.F) {
	f.Add(buildTestGHOSTSNP(80, 24, []byte("hello")))
	f.Add([]byte("GHOSTSNP\x01\x00"))
	f.Add([]byte("GHOSTSNP\x02\x00"))
	f.Add([]byte("\x1b[2Jplain"))

	f.Fuzz(func(t *testing.T, data []byte) {
		prefLen, prefErr := wasmcodec.ScanGHOSTSNPPrefixGo(data)
		fullRes, fullErr := wasmcodec.ScanGHOSTSNPGo(data)
		if prefErr != nil {
			if fullErr == nil {
				t.Fatalf("prefix err=%v but full scan succeeded: %+v", prefErr, fullRes)
			}
			return
		}
		if prefLen > 0 && (fullErr != nil || fullRes.SnapshotLen != prefLen) {
			t.Fatalf("prefix len=%d disagreed with full=(%+v, %v)", prefLen, fullRes, fullErr)
		}
		if prefLen == 0 && !errors.Is(fullErr, wasmcodec.ErrTruncatedSnapshot) {
			t.Fatalf("incomplete prefix expected ErrTruncatedSnapshot, got %v", fullErr)
		}
	})
}
