package wasmcodec_test

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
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
