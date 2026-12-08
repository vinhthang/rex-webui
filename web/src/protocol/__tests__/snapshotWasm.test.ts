import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSnapshotWasm, splitSnapshotPrefix } from '../snapshotWasm';

const crc32cTable = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32c(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = crc32cTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function encodeTestSnapshot(cols: number, rows: number, extraPayload: Uint8Array): Uint8Array {
  const parts: number[] = [];
  const pushU16 = (v: number) => {
    parts.push(v & 0xff, (v >>> 8) & 0xff);
  };
  const pushU32 = (v: number) => {
    parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  };
  for (const ch of 'GHOSTSNP') parts.push(ch.charCodeAt(0));
  pushU16(1);

  const pushRecord = (tag: number, payload: Uint8Array) => {
    const hdrPayload = new Uint8Array(6 + payload.length);
    const dv = new DataView(hdrPayload.buffer);
    dv.setUint16(0, tag, true);
    dv.setUint32(2, payload.length, true);
    hdrPayload.set(payload, 6);
    const sum = crc32c(hdrPayload);

    pushU16(tag);
    pushU32(payload.length);
    pushU32(sum);
    for (const b of payload) parts.push(b);
  };

  const termPayload = new Uint8Array(4);
  new DataView(termPayload.buffer).setUint16(0, cols, true);
  new DataView(termPayload.buffer).setUint16(2, rows, true);
  pushRecord(1, termPayload);
  if (extraPayload.length > 0) {
    pushRecord(2, extraPayload);
  }
  pushRecord(6, new Uint8Array(0)); // TAG_FINISH
  return new Uint8Array(parts);
}

function encodeSnapshotWithoutTerminal(extraPayload: Uint8Array): Uint8Array {
  const parts: number[] = [];
  const pushU16 = (v: number) => parts.push(v & 0xff, (v >>> 8) & 0xff);
  const pushU32 = (v: number) => parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  for (const ch of 'GHOSTSNP') parts.push(ch.charCodeAt(0));
  pushU16(1);
  const pushRecord = (tag: number, payload: Uint8Array) => {
    const hdrPayload = new Uint8Array(6 + payload.length);
    const dv = new DataView(hdrPayload.buffer);
    dv.setUint16(0, tag, true);
    dv.setUint32(2, payload.length, true);
    hdrPayload.set(payload, 6);
    const sum = crc32c(hdrPayload);
    pushU16(tag);
    pushU32(payload.length);
    pushU32(sum);
    for (const b of payload) parts.push(b);
  };
  if (extraPayload.length > 0) pushRecord(2, extraPayload);
  pushRecord(6, new Uint8Array(0));
  return new Uint8Array(parts);
}

describe('snapshotWasm GHOSTSNP decoder', () => {
  it('verifies CRC32C via WASM and splits snapshot from trailing live VT bytes without dropping a byte', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm'));
    const codec = await loadSnapshotWasm(wasmBytes);

    const snap = encodeTestSnapshot(140, 44, new TextEncoder().encode('grid-state'));
    const live = new TextEncoder().encode('\x1b[32mlive-tail\x1b[0m');
    const combined = new Uint8Array(snap.length + live.length);
    combined.set(snap, 0);
    combined.set(live, snap.length);

    // Partial chunk returns incomplete without mutating or failing
    const partial = splitSnapshotPrefix(codec, combined.subarray(0, snap.length - 1));
    expect(partial.status).toBe('incomplete');

    const parsed = splitSnapshotPrefix(codec, combined);
    expect(parsed.status).toBe('complete');
    if (parsed.status === 'complete') {
      expect(parsed.snapshotLen).toBe(snap.length);
      expect(parsed.cols).toBe(140);
      expect(parsed.rows).toBe(44);
      expect(new TextDecoder().decode(parsed.trailing)).toBe('\x1b[32mlive-tail\x1b[0m');
    }
    expect(codec.activeAllocs()).toBe(0);
  });

  it('rejects bad magic or tampered CRC32C inside WASM and frees scratch buffers', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm'));
    const codec = await loadSnapshotWasm(wasmBytes);

    const snap = encodeTestSnapshot(80, 24, new Uint8Array([1, 2, 3, 4]));
    snap[snap.length - 12] ^= 0xff; // Flip payload bit before TAG_FINISH
    const tampered = splitSnapshotPrefix(codec, snap);
    expect(tampered.status).toBe('error');

    const nonSnapshot = new TextEncoder().encode('\x1b[2Jhello');
    const badMagic = splitSnapshotPrefix(codec, nonSnapshot);
    expect(badMagic.status).toBe('not_snapshot');
    expect(codec.activeAllocs()).toBe(0);
  });

  it('returns 0x0 cols and rows when GHOSTSNP stream omits tag=1 terminal record after dirtying scratch memory', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm'));
    const codec = await loadSnapshotWasm(wasmBytes);

    // Dirty the exact bump-allocated output slot by scanning a snapshot with 140x44 first
    const snapWithTerm = encodeTestSnapshot(140, 44, new Uint8Array([1, 2, 3, 4]));
    const first = splitSnapshotPrefix(codec, snapWithTerm);
    expect(first.status).toBe('complete');

    // Now scan an identical-length snapshot that omits tag=1 (only tag=2 + tag=6)
    const snapNoTerm = encodeSnapshotWithoutTerminal(new Uint8Array(14));
    const second = splitSnapshotPrefix(codec, snapNoTerm);
    expect(second.status).toBe('complete');
    if (second.status === 'complete') {
      expect(second.cols).toBe(0);
      expect(second.rows).toBe(0);
    }
    expect(codec.activeAllocs()).toBe(0);
  });
});
