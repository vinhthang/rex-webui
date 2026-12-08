package wasmcodec

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
)

const (
	magicStr        = "GHOSTSNP"
	snapshotVersion = 1
	tagTerminal     = 1
	tagFinish       = 6
	maxPayloadBytes = 64 * 1024 * 1024
)

var (
	ErrInvalidMagic       = errors.New("ghostsnp: invalid magic")
	ErrUnsupportedVersion = errors.New("ghostsnp: unsupported version")
	ErrChecksumMismatch   = errors.New("ghostsnp: record crc32c mismatch")
	ErrTruncatedSnapshot  = errors.New("ghostsnp: truncated snapshot")
	ErrPayloadTooLarge    = errors.New("ghostsnp: payload exceeds 64 MiB")
)

type ScanResult struct {
	SnapshotLen int
	Cols        uint16
	Rows        uint16
}

var castagnoliTable = crc32.MakeTable(crc32.Castagnoli)

// ScanGHOSTSNPPrefixGo validates a GHOSTSNP snapshot prefix cleanly in Go.
// Returns 0 without error when bytes form a valid but incomplete prefix.
func ScanGHOSTSNPPrefixGo(data []byte) (int, error) {
	res, incomplete, err := scanGHOSTSNP(data)
	if err != nil {
		return 0, err
	}
	if incomplete {
		return 0, nil
	}
	return res.SnapshotLen, nil
}

// ScanGHOSTSNPGo requires a complete GHOSTSNP snapshot at byte zero.
func ScanGHOSTSNPGo(data []byte) (ScanResult, error) {
	res, incomplete, err := scanGHOSTSNP(data)
	if err != nil {
		return ScanResult{}, err
	}
	if incomplete {
		return ScanResult{}, ErrTruncatedSnapshot
	}
	return res, nil
}

func scanGHOSTSNP(data []byte) (ScanResult, bool, error) {
	for i := 0; i < len(data) && i < len(magicStr); i++ {
		if data[i] != magicStr[i] {
			return ScanResult{}, false, ErrInvalidMagic
		}
	}
	if len(data) < 10 {
		return ScanResult{}, true, nil
	}
	ver := binary.LittleEndian.Uint16(data[8:10])
	if ver != snapshotVersion {
		return ScanResult{}, false, fmt.Errorf("%w: %d", ErrUnsupportedVersion, ver)
	}

	var res ScanResult
	off := 10
	for off+10 <= len(data) {
		tag := binary.LittleEndian.Uint16(data[off : off+2])
		payLen := binary.LittleEndian.Uint32(data[off+2 : off+6])
		expectedCRC := binary.LittleEndian.Uint32(data[off+6 : off+10])
		if payLen > maxPayloadBytes {
			return ScanResult{}, false, ErrPayloadTooLarge
		}
		end := off + 10 + int(payLen)
		if end > len(data) {
			return ScanResult{}, true, nil
		}
		h := crc32.New(castagnoliTable)
		_, _ = h.Write(data[off : off+6])
		_, _ = h.Write(data[off+10 : end])
		if h.Sum32() != expectedCRC {
			return ScanResult{}, false, ErrChecksumMismatch
		}
		if tag == tagTerminal && payLen >= 4 {
			res.Cols = binary.LittleEndian.Uint16(data[off+10 : off+12])
			res.Rows = binary.LittleEndian.Uint16(data[off+12 : off+14])
		}
		off = end
		if tag == tagFinish {
			res.SnapshotLen = off
			return res, false, nil
		}
	}
	return ScanResult{}, true, nil
}

// --- Deterministic W3C WebAssembly 1.0 module builder ---

func appendULEB(dst []byte, v uint32) []byte {
	for {
		b := byte(v & 0x7f)
		v >>= 7
		if v == 0 {
			return append(dst, b)
		}
		dst = append(dst, b|0x80)
	}
}

func appendSLEB(dst []byte, v int32) []byte {
	for {
		b := byte(v & 0x7f)
		v >>= 7
		if (v == 0 && (b&0x40) == 0) || (v == -1 && (b&0x40) != 0) {
			return append(dst, b)
		}
		dst = append(dst, b|0x80)
	}
}

func appendSection(dst []byte, id byte, payload []byte) []byte {
	dst = append(dst, id)
	dst = appendULEB(dst, uint32(len(payload)))
	return append(dst, payload...)
}

func appendName(dst []byte, s string) []byte {
	dst = appendULEB(dst, uint32(len(s)))
	return append(dst, s...)
}

// WASM opcodes used in EncodeModule
const (
	opUnreachable = 0x00
	opBlock       = 0x02
	opLoop        = 0x03
	opIf          = 0x04
	opElse        = 0x05
	opEnd         = 0x0b
	opBr          = 0x0c
	opBrIf        = 0x0d
	opReturn      = 0x0f
	opCall        = 0x10

	opLocalGet  = 0x20
	opLocalSet  = 0x21
	opLocalTee  = 0x22
	opGlobalGet = 0x23
	opGlobalSet = 0x24

	opI32Load    = 0x28
	opI32Load16U = 0x2f
	opI32Load8U  = 0x2d
	opI32Store   = 0x36
	opI32Store8  = 0x3a
	opMemSize    = 0x3f
	opMemGrow    = 0x40

	opI32Const = 0x41
	opI32Eqz   = 0x45
	opI32Eq    = 0x46
	opI32Ne    = 0x47
	opI32LtS   = 0x48
	opI32LtU   = 0x49
	opI32GtS   = 0x4a
	opI32GtU   = 0x4b
	opI32LeS   = 0x4c
	opI32GeS   = 0x4e
	opI32GeU   = 0x4f

	opI32Add  = 0x6a
	opI32Sub  = 0x6b
	opI32Mul  = 0x6c
	opI32DivU = 0x6e
	opI32And  = 0x71
	opI32Or   = 0x72
	opI32Xor  = 0x73
	opI32Shl  = 0x74
	opI32ShrU = 0x76

	valI32   = 0x7f
	valVoid  = 0x40
	funcType = 0x60
)

func memArg(align, offset uint32) []byte {
	var b []byte
	b = appendULEB(b, align)
	b = appendULEB(b, offset)
	return b
}

func emitLocalFn(locals []uint32, body []byte) []byte {
	var out []byte
	if len(locals) == 0 {
		out = appendULEB(out, 0)
	} else {
		out = appendULEB(out, 1)
		out = appendULEB(out, uint32(len(locals)))
		for _, n := range locals {
			_ = n
		}
		// simpler: emit count groups of single type valI32
		out = out[:0]
		out = appendULEB(out, 1)
		out = appendULEB(out, uint32(len(locals)))
		out = append(out, valI32)
	}
	out = append(out, body...)
	out = append(out, opEnd)
	var framed []byte
	framed = appendULEB(framed, uint32(len(out)))
	return append(framed, out...)
}

// EncodeModule emits a standalone, zero-dependency W3C WebAssembly 1.0 module
// exporting:
//   - memory (linear memory, initial 2 pages / max 2048 pages)
//   - wasm_alloc(size: i32) -> i32
//   - wasm_free(ptr: i32, size: i32)
//   - active_allocs() -> i32
//   - crc32c(ptr: i32, len: i32) -> i32
//   - ghostsnp_scan(ptr: i32, len: i32, outColsPtr: i32, outRowsPtr: i32) -> i32
func EncodeModule() []byte {
	var wasm []byte
	wasm = append(wasm, 0x00, 'a', 's', 'm', 0x01, 0x00, 0x00, 0x00)

	// Type section (id=1):
	// 0: (i32) -> i32
	// 1: (i32, i32) -> ()
	// 2: () -> i32
	// 3: (i32, i32) -> i32
	// 4: (i32, i32, i32, i32) -> i32
	var types bytes.Buffer
	types.Write(appendULEB(nil, 5))
	// type 0: (i32)->i32
	types.Write([]byte{funcType, 1, valI32, 1, valI32})
	// type 1: (i32,i32)->()
	types.Write([]byte{funcType, 2, valI32, valI32, 0})
	// type 2: ()->i32
	types.Write([]byte{funcType, 0, 1, valI32})
	// type 3: (i32,i32)->i32
	types.Write([]byte{funcType, 2, valI32, valI32, 1, valI32})
	// type 4: (i32,i32,i32,i32)->i32
	types.Write([]byte{funcType, 4, valI32, valI32, valI32, valI32, 1, valI32})
	wasm = appendSection(wasm, 1, types.Bytes())

	// Function section (id=3):
	// fn 0: wasm_alloc -> type 0
	// fn 1: wasm_free -> type 1
	// fn 2: active_allocs -> type 2
	// fn 3: crc32c -> type 3
	// fn 4: crc32c_step(initCrc, ptr, len) -> internal? let's use type 3+internal helper: add type 5?
	// Easier: crc32c_step is (crc, ptr, len)->i32? Instead add type 5: (i32, i32, i32) -> i32
	// Let's keep EncodeModule types exact by appending type 5 right after type 4!
	wasm = wasm[:8]
	types.Reset()
	types.Write(appendULEB(nil, 6))
	types.Write([]byte{funcType, 1, valI32, 1, valI32})                         // 0: wasm_alloc
	types.Write([]byte{funcType, 2, valI32, valI32, 0})                         // 1: wasm_free
	types.Write([]byte{funcType, 0, 1, valI32})                                 // 2: active_allocs
	types.Write([]byte{funcType, 2, valI32, valI32, 1, valI32})                 // 3: crc32c
	types.Write([]byte{funcType, 4, valI32, valI32, valI32, valI32, 1, valI32}) // 4: ghostsnp_scan
	types.Write([]byte{funcType, 3, valI32, valI32, valI32, 1, valI32})         // 5: crc32c_update(crc, ptr, len) -> crc
	wasm = appendSection(wasm, 1, types.Bytes())

	funcs := []byte{6, 0, 1, 2, 3, 4, 5}
	wasm = appendSection(wasm, 3, funcs)

	// Memory section (id=5): 1 memory, has max flag=1, min=2 pages, max=2048 pages
	var mem bytes.Buffer
	mem.Write(appendULEB(nil, 1))
	mem.WriteByte(0x01)
	mem.Write(appendULEB(nil, 2))
	mem.Write(appendULEB(nil, 2048))
	wasm = appendSection(wasm, 5, mem.Bytes())

	// Global section (id=6):
	// global 0: bump ptr (mut i32 = 4096)
	// global 1: active allocs (mut i32 = 0)
	var globals bytes.Buffer
	globals.Write(appendULEB(nil, 2))
	globals.Write([]byte{valI32, 0x01, opI32Const})
	globals.Write(appendSLEB(nil, 4096))
	globals.WriteByte(opEnd)
	globals.Write([]byte{valI32, 0x01, opI32Const})
	globals.Write(appendSLEB(nil, 0))
	globals.WriteByte(opEnd)
	wasm = appendSection(wasm, 6, globals.Bytes())

	// Export section (id=7): memory + 5 public functions
	var exports bytes.Buffer
	exports.Write(appendULEB(nil, 6))
	writeExport := func(name string, kind byte, idx uint32) {
		exports.Write(appendName(nil, name))
		exports.WriteByte(kind)
		exports.Write(appendULEB(nil, idx))
	}
	writeExport("memory", 0x02, 0)
	writeExport("wasm_alloc", 0x00, 0)
	writeExport("wasm_free", 0x00, 1)
	writeExport("active_allocs", 0x00, 2)
	writeExport("crc32c", 0x00, 3)
	writeExport("ghostsnp_scan", 0x00, 4)
	wasm = appendSection(wasm, 7, exports.Bytes())

	// Code section (id=10)
	var code bytes.Buffer
	code.Write(appendULEB(nil, 6))

	// fn 0: wasm_alloc(size: local 0) -> ptr
	// locals: aligned(1), ptr(2), endPtr(3), capBytes(4), pagesNeeded(5)
	fn0 := func() []byte {
		var b bytes.Buffer
		i32c := func(v int32) {
			b.WriteByte(opI32Const)
			b.Write(appendSLEB(nil, v))
		}
		// if size <= 0 { size = 8 }
		b.Write([]byte{opLocalGet, 0})
		i32c(0)
		b.Write([]byte{opI32LeS, opIf, valVoid})
		i32c(8)
		b.Write([]byte{opLocalSet, 0, opEnd})
		// aligned = (size + 7) & -8
		b.Write([]byte{opLocalGet, 0})
		i32c(7)
		b.WriteByte(opI32Add)
		i32c(-8)
		b.Write([]byte{opI32And, opLocalSet, 1})
		// ptr = global.get 0; endPtr = ptr + aligned
		b.Write([]byte{opGlobalGet, 0, opLocalTee, 2, opLocalGet, 1, opI32Add, opLocalSet, 3})
		// capBytes = memory.size * 65536
		b.Write([]byte{opMemSize, 0x00})
		i32c(16)
		b.Write([]byte{opI32Shl, opLocalSet, 4})
		// if endPtr >_u capBytes
		b.Write([]byte{opLocalGet, 3, opLocalGet, 4, opI32GtU, opIf, valVoid})
		// pagesNeeded = ((endPtr - capBytes) + 65535) >> 16
		b.Write([]byte{opLocalGet, 3, opLocalGet, 4, opI32Sub})
		i32c(65535)
		b.WriteByte(opI32Add)
		i32c(16)
		b.Write([]byte{opI32ShrU, opLocalSet, 5})
		b.Write([]byte{opLocalGet, 5, opMemGrow, 0x00})
		i32c(0)
		b.Write([]byte{opI32LtS, opIf, valVoid})
		i32c(0)
		b.Write([]byte{opReturn, opEnd, opEnd})
		// global.set 0 = endPtr; global.set 1 = active + 1; return ptr
		b.Write([]byte{opLocalGet, 3, opGlobalSet, 0})
		b.Write([]byte{opGlobalGet, 1})
		i32c(1)
		b.Write([]byte{opI32Add, opGlobalSet, 1})
		b.Write([]byte{opLocalGet, 2})
		return emitLocalFn([]uint32{0, 0, 0, 0, 0}, b.Bytes())
	}()
	code.Write(fn0)

	// fn 1: wasm_free(ptr: local 0, size: local 1)
	// locals: aligned(2)
	fn1 := func() []byte {
		var b bytes.Buffer
		i32c := func(v int32) {
			b.WriteByte(opI32Const)
			b.Write(appendSLEB(nil, v))
		}
		b.Write([]byte{opLocalGet, 1})
		i32c(0)
		b.Write([]byte{opI32LeS, opIf, valVoid})
		i32c(8)
		b.Write([]byte{opLocalSet, 1, opEnd})
		b.Write([]byte{opLocalGet, 1})
		i32c(7)
		b.WriteByte(opI32Add)
		i32c(-8)
		b.Write([]byte{opI32And, opLocalSet, 2})

		// if global 1 > 0 { global 1 -= 1 }
		b.Write([]byte{opGlobalGet, 1})
		i32c(0)
		b.Write([]byte{opI32GtS, opIf, valVoid})
		b.Write([]byte{opGlobalGet, 1})
		i32c(1)
		b.Write([]byte{opI32Sub, opGlobalSet, 1, opEnd})

		// if global 1 == 0 { global 0 = 4096 } else if ptr + aligned == global 0 { global 0 = ptr }
		b.Write([]byte{opGlobalGet, 1, opI32Eqz, opIf, valVoid})
		i32c(4096)
		b.Write([]byte{opGlobalSet, 0, opElse})
		b.Write([]byte{opLocalGet, 0, opLocalGet, 2, opI32Add, opGlobalGet, 0, opI32Eq, opIf, valVoid})
		b.Write([]byte{opLocalGet, 0, opGlobalSet, 0, opEnd, opEnd})
		return emitLocalFn([]uint32{0}, b.Bytes())
	}()
	code.Write(fn1)

	// fn 2: active_allocs() -> global 1
	fn2 := emitLocalFn(nil, []byte{opGlobalGet, 1})
	code.Write(fn2)

	// fn 3: crc32c(ptr: local 0, len: local 1) -> crc32c_update(-1, ptr, len) ^ -1
	fn3 := func() []byte {
		var b bytes.Buffer
		b.WriteByte(opI32Const)
		b.Write(appendSLEB(nil, -1))
		b.Write([]byte{opLocalGet, 0, opLocalGet, 1, opCall, 5})
		b.WriteByte(opI32Const)
		b.Write(appendSLEB(nil, -1))
		b.WriteByte(opI32Xor)
		return emitLocalFn(nil, b.Bytes())
	}()
	code.Write(fn3)

	// fn 4: ghostsnp_scan(ptr:0, totalLen:1, outColsPtr:2, outRowsPtr:3) -> i32
	// locals: i(4), off(5), tag(6), payLen(7), expectedCRC(8), actualCRC(9), end(10)
	fn4 := func() []byte {
		var b bytes.Buffer
		i32c := func(v int32) {
			b.WriteByte(opI32Const)
			b.Write(appendSLEB(nil, v))
		}
		// Zero output dimensions up front so streams without tagTerminal never leak stale memory
		b.Write([]byte{opLocalGet, 2})
		i32c(0)
		b.Write([]byte{opI32Store})
		b.Write(memArg(0, 0))
		b.Write([]byte{opLocalGet, 3})
		i32c(0)
		b.Write([]byte{opI32Store})
		b.Write(memArg(0, 0))

		// Step 1: check magic prefix up to min(8, totalLen) using bytes at static addr 2048 ("GHOSTSNP")
		// i = 0
		i32c(0)
		b.Write([]byte{opLocalSet, 4})
		b.Write([]byte{opBlock, valVoid, opLoop, valVoid})
		// if i >= 8 || i >= totalLen: break
		b.Write([]byte{opLocalGet, 4})
		i32c(8)
		b.Write([]byte{opI32GeS, opBrIf, 1})
		b.Write([]byte{opLocalGet, 4, opLocalGet, 1, opI32GeS, opBrIf, 1})
		// if ptr[i] != mem[2048+i]: return -1
		b.Write([]byte{opLocalGet, 0, opLocalGet, 4, opI32Add, opI32Load8U})
		b.Write(memArg(0, 0))
		b.Write([]byte{opLocalGet, 4})
		i32c(2048)
		b.Write([]byte{opI32Add, opI32Load8U})
		b.Write(memArg(0, 0))
		b.Write([]byte{opI32Ne, opIf, valVoid})
		i32c(-1)
		b.Write([]byte{opReturn, opEnd})
		// i += 1; br loop
		b.Write([]byte{opLocalGet, 4})
		i32c(1)
		b.Write([]byte{opI32Add, opLocalSet, 4, opBr, 0, opEnd, opEnd})

		// If totalLen < 10: return 0 (incomplete header)
		b.Write([]byte{opLocalGet, 1})
		i32c(10)
		b.Write([]byte{opI32LtS, opIf, valVoid})
		i32c(0)
		b.Write([]byte{opReturn, opEnd})

		// Check version == 1 at ptr + 8
		b.Write([]byte{opLocalGet, 0, opI32Load16U})
		b.Write(memArg(0, 8))
		i32c(1)
		b.Write([]byte{opI32Ne, opIf, valVoid})
		i32c(-1)
		b.Write([]byte{opReturn, opEnd})

		// off = 10
		i32c(10)
		b.Write([]byte{opLocalSet, 5})

		b.Write([]byte{opBlock, valVoid, opLoop, valVoid})
		// if off + 10 > totalLen: return 0
		b.Write([]byte{opLocalGet, 5})
		i32c(10)
		b.Write([]byte{opI32Add, opLocalGet, 1, opI32GtS, opIf, valVoid})
		i32c(0)
		b.Write([]byte{opReturn, opEnd})

		// tag = load16_u(ptr + off + 0)
		b.Write([]byte{opLocalGet, 0, opLocalGet, 5, opI32Add, opI32Load16U})
		b.Write(memArg(0, 0))
		b.Write([]byte{opLocalSet, 6})

		// payLen = load32(ptr + off + 2)
		b.Write([]byte{opLocalGet, 0, opLocalGet, 5, opI32Add, opI32Load})
		b.Write(memArg(0, 2))
		b.Write([]byte{opLocalSet, 7})

		// if payLen >_u 64MiB: return -3
		b.Write([]byte{opLocalGet, 7})
		i32c(maxPayloadBytes)
		b.Write([]byte{opI32GtU, opIf, valVoid})
		i32c(-3)
		b.Write([]byte{opReturn, opEnd})

		// expectedCRC = load32(ptr + off + 6)
		b.Write([]byte{opLocalGet, 0, opLocalGet, 5, opI32Add, opI32Load})
		b.Write(memArg(0, 6))
		b.Write([]byte{opLocalSet, 8})

		// end = off + 10 + payLen
		b.Write([]byte{opLocalGet, 5})
		i32c(10)
		b.Write([]byte{opI32Add, opLocalGet, 7, opI32Add, opLocalSet, 10})

		// if end >_u totalLen: return 0
		b.Write([]byte{opLocalGet, 10, opLocalGet, 1, opI32GtU, opIf, valVoid})
		i32c(0)
		b.Write([]byte{opReturn, opEnd})

		// actualCRC = crc32c_update(crc32c_update(-1, ptr+off, 6), ptr+off+10, payLen) ^ -1
		i32c(-1)
		b.Write([]byte{opLocalGet, 0, opLocalGet, 5, opI32Add})
		i32c(6)
		b.Write([]byte{opCall, 5})
		b.Write([]byte{opLocalGet, 0, opLocalGet, 5, opI32Add})
		i32c(10)
		b.Write([]byte{opI32Add, opLocalGet, 7, opCall, 5})
		i32c(-1)
		b.Write([]byte{opI32Xor, opLocalSet, 9})

		// if actualCRC != expectedCRC: return -2
		b.Write([]byte{opLocalGet, 9, opLocalGet, 8, opI32Ne, opIf, valVoid})
		i32c(-2)
		b.Write([]byte{opReturn, opEnd})

		// if tag == 1 && payLen >= 4 { *outColsPtr = load16_u(ptr+off+10); *outRowsPtr = load16_u(ptr+off+12) }
		b.Write([]byte{opLocalGet, 6})
		i32c(tagTerminal)
		b.Write([]byte{opI32Eq, opLocalGet, 7})
		i32c(4)
		b.Write([]byte{opI32GeU, opI32And, opIf, valVoid})
		b.Write([]byte{opLocalGet, 2, opLocalGet, 0, opLocalGet, 5, opI32Add, opI32Load16U})
		b.Write(memArg(0, 10))
		b.Write([]byte{opI32Store})
		b.Write(memArg(0, 0))
		b.Write([]byte{opLocalGet, 3, opLocalGet, 0, opLocalGet, 5, opI32Add, opI32Load16U})
		b.Write(memArg(0, 12))
		b.Write([]byte{opI32Store})
		b.Write(memArg(0, 0))
		b.WriteByte(opEnd)

		// off = end
		b.Write([]byte{opLocalGet, 10, opLocalSet, 5})

		// if tag == 6: return off
		b.Write([]byte{opLocalGet, 6})
		i32c(tagFinish)
		b.Write([]byte{opI32Eq, opIf, valVoid})
		b.Write([]byte{opLocalGet, 5, opReturn, opEnd})

		// br loop
		b.Write([]byte{opBr, 0, opEnd, opEnd})

		i32c(0)
		return emitLocalFn([]uint32{0, 0, 0, 0, 0, 0, 0}, b.Bytes())
	}()
	code.Write(fn4)

	// fn 5: crc32c_update(crc:0, ptr:1, len:2) -> crc
	// locals: i(3), idx(4)
	fn5 := func() []byte {
		var b bytes.Buffer
		i32c := func(v int32) {
			b.WriteByte(opI32Const)
			b.Write(appendSLEB(nil, v))
		}
		i32c(0)
		b.Write([]byte{opLocalSet, 3})
		b.Write([]byte{opBlock, valVoid, opLoop, valVoid})
		b.Write([]byte{opLocalGet, 3, opLocalGet, 2, opI32GeS, opBrIf, 1})
		// idx = (crc ^ load8_u(ptr+i)) & 0xff
		b.Write([]byte{opLocalGet, 0, opLocalGet, 1, opLocalGet, 3, opI32Add, opI32Load8U})
		b.Write(memArg(0, 0))
		b.WriteByte(opI32Xor)
		i32c(0xff)
		b.Write([]byte{opI32And, opLocalSet, 4})
		// crc = (crc >>> 8) ^ load32(1024 + (idx << 2))
		b.Write([]byte{opLocalGet, 0})
		i32c(8)
		b.Write([]byte{opI32ShrU, opLocalGet, 4})
		i32c(2)
		b.Write([]byte{opI32Shl})
		i32c(1024)
		b.Write([]byte{opI32Add, opI32Load})
		b.Write(memArg(0, 0))
		b.Write([]byte{opI32Xor, opLocalSet, 0})
		// i += 1; br loop
		b.Write([]byte{opLocalGet, 3})
		i32c(1)
		b.Write([]byte{opI32Add, opLocalSet, 3, opBr, 0, opEnd, opEnd})
		b.Write([]byte{opLocalGet, 0})
		return emitLocalFn([]uint32{0, 0}, b.Bytes())
	}()
	code.Write(fn5)

	wasm = appendSection(wasm, 10, code.Bytes())

	// Data section (id=11):
	// seg 0: offset 1024 -> 256 Castagnoli CRC32C u32 LE entries (1024 bytes)
	// seg 1: offset 2048 -> "GHOSTSNP" (8 bytes)
	var dataSec bytes.Buffer
	dataSec.Write(appendULEB(nil, 2))
	// seg 0
	dataSec.WriteByte(0x00) // active memory 0
	dataSec.WriteByte(opI32Const)
	dataSec.Write(appendSLEB(nil, 1024))
	dataSec.WriteByte(opEnd)
	dataSec.Write(appendULEB(nil, 1024))
	var tbl [1024]byte
	for i, v := range castagnoliTable {
		binary.LittleEndian.PutUint32(tbl[i*4:(i+1)*4], v)
	}
	dataSec.Write(tbl[:])
	// seg 1
	dataSec.WriteByte(0x00)
	dataSec.WriteByte(opI32Const)
	dataSec.Write(appendSLEB(nil, 2048))
	dataSec.WriteByte(opEnd)
	dataSec.Write(appendULEB(nil, uint32(len(magicStr))))
	dataSec.WriteString(magicStr)
	wasm = appendSection(wasm, 11, dataSec.Bytes())

	return wasm
}
