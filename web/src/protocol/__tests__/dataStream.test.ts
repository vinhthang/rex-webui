import { describe, expect, it, vi } from 'vitest';
import { RexTerminalDataStream } from '../dataStream';
import { loadSnapshotWasm } from '../snapshotWasm';
import { encodeTestSnapshot } from './snapshotWasm.test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

class FakeBinaryWS {
  static instances: FakeBinaryWS[] = [];
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Uint8Array[] = [];
  url: string;
  protocols?: string | string[];

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeBinaryWS.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send(data: ArrayBuffer | Uint8Array) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.sent.push(u8.slice());
  }
  close(code = 1000, reason = '') {
    this.onclose?.({ code, reason });
  }
  emitBinary(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.slice().buffer });
  }
}

function makeWelcomeFrame(nonce: bigint): Uint8Array {
  const b = new Uint8Array(32);
  b[0] = 0x81;
  b.fill(0x5a, 1, 17);
  const dv = new DataView(b.buffer);
  dv.setUint32(20, 60000, true);
  dv.setBigUint64(24, nonce, true);
  return b;
}

describe('RexTerminalDataStream', () => {
  it.each(['complete', 'error', 'no snapshot'] as const)(
    'notifies once when initial hydration finishes (%s)',
    async (path) => {
      FakeBinaryWS.instances = [];
      const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
      let resolveInitial!: (vt: string) => void;
      const initialVt = new Promise<string>((resolve) => { resolveInitial = resolve; });
      const vtChunks: string[] = [];
      const onHydrated = vi.fn(() => {
        expect(vtChunks.join('')).toBe(path === 'no snapshot' ? 'live output' : 'initial screen');
      });
      const fetchInitialVt = vi.fn(() => initialVt);
      const stream = new RexTerminalDataStream({
        url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
        wasm,
        fetchTicket: async () => 'AAECAwQFBgcICQoLDA0ODw',
        fetchInitialVt,
        onVtData: (bytes) => vtChunks.push(new TextDecoder().decode(bytes)),
        onHydrated,
        WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
      });

      try {
        stream.start();
        await vi.waitFor(() => expect(FakeBinaryWS.instances[0]?.sent).toHaveLength(1));
        const ws = FakeBinaryWS.instances[0];
        ws.emitBinary(makeWelcomeFrame(1n));
        expect(onHydrated).not.toHaveBeenCalled();
        if (path === 'no snapshot') {
          ws.emitBinary(new TextEncoder().encode('live output'));
          expect(fetchInitialVt).not.toHaveBeenCalled();
        } else {
          const snapshot = encodeTestSnapshot(80, 24, new Uint8Array([1, 2, 3, 4]));
          if (path === 'error') snapshot[snapshot.length - 12] ^= 0xff;
          expect(wasm.scan(snapshot).status).toBe(path);
          ws.emitBinary(snapshot);
          expect(fetchInitialVt).toHaveBeenCalledOnce();
          expect(onHydrated).not.toHaveBeenCalled();
          resolveInitial('initial screen');
        }
        await vi.waitFor(() => expect(onHydrated).toHaveBeenCalledOnce());
        ws.emitBinary(new TextEncoder().encode(' more output'));
        ws.close(1006, 'reconnect');
        await vi.waitFor(() => expect(FakeBinaryWS.instances[1]?.sent).toHaveLength(1));
        FakeBinaryWS.instances[1].emitBinary(makeWelcomeFrame(1n));
        expect(onHydrated).toHaveBeenCalledOnce();
      } finally {
        stream.stop();
      }
    },
  );

  it('performs HELLO -> WELCOME -> ghostsnp.wasm scan -> format(vt) hydration -> live APC demux -> RESUME', async () => {
    FakeBinaryWS.instances = [];
    const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
    const vtChunks: string[] = [];
    const apcs: unknown[] = [];

    const stream = new RexTerminalDataStream({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      wasm,
      fetchTicket: async () => 'AAECAwQFBgcICQoLDA0ODw',
      fetchInitialVt: async () => '\x1b[2J$ ',
      onVtData: (bytes) => vtChunks.push(new TextDecoder().decode(bytes)),
      onApc: (msg) => apcs.push(msg),
      WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
    });

    stream.start();
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(1));
    const ws1 = FakeBinaryWS.instances[0];
    await vi.waitFor(() => expect(ws1.sent).toHaveLength(1));

    // Verify 17-byte HELLO
    expect(ws1.sent[0].length).toBe(17);
    expect(ws1.sent[0][0]).toBe(0x01);
    expect(ws1.sent[0][16]).toBe(15);

    const nonce = 7777777n;
    ws1.emitBinary(makeWelcomeFrame(nonce));

    const snap = encodeTestSnapshot(100, 30, new TextEncoder().encode('state'));
    const tail = new TextEncoder().encode(
      `\x1b_rex1;7777777;{"type":"resize","cols":100,"rows":30}\x1b\\echo ok\n`,
    );
    const frame = new Uint8Array(snap.length + tail.length);
    frame.set(snap, 0);
    frame.set(tail, snap.length);
    ws1.emitBinary(frame);

    await vi.waitFor(() => expect(vtChunks.join('')).toBe('\x1b[2J$ echo ok\n'));
    expect(apcs).toEqual([{ type: 'resize', cols: 100, rows: 30 }]);

    // Drop connection -> should automatically send RESUME (0x02) with exact frame.length received!
    ws1.close(1006, 'network lost');
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(2));
    const ws2 = FakeBinaryWS.instances[1];
    await vi.waitFor(() => expect(ws2.sent).toHaveLength(1));
    expect(ws2.sent[0].length).toBe(25);
    expect(ws2.sent[0][0]).toBe(0x02);
    const received = new DataView(ws2.sent[0].buffer).getBigUint64(17, true);
    expect(received).toBe(BigInt(frame.length));

    stream.stop();
  });

  it('retries with exponential backoff when fetchTicket rejects instead of dying', async () => {
    vi.useFakeTimers();
    try {
      FakeBinaryWS.instances = [];
      const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
      let attempt = 0;
      const vtChunks: string[] = [];

      const stream = new RexTerminalDataStream({
        url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
        wasm,
        fetchTicket: async () => {
          attempt++;
          if (attempt === 1) throw new Error('temporary 503');
          return 'AAECAwQFBgcICQoLDA0ODw';
        },
        fetchInitialVt: async () => '',
        onVtData: (bytes) => vtChunks.push(new TextDecoder().decode(bytes)),
        WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
      });

      stream.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(attempt).toBeGreaterThanOrEqual(2);
      expect(FakeBinaryWS.instances).toHaveLength(1);

      const ws = FakeBinaryWS.instances[0];
      ws.emitBinary(makeWelcomeFrame(1n));
      ws.emitBinary(new TextEncoder().encode('hello-after-retry'));
      expect(vtChunks.join('')).toBe('hello-after-retry');
      stream.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves initialVt ordering before resumed live chunks when socket drops mid-hydration', async () => {
    FakeBinaryWS.instances = [];
    const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
    const vtChunks: string[] = [];
    let resolveInitial!: (v: string) => void;
    const initialP = new Promise<string>((res) => {
      resolveInitial = res;
    });

    const stream = new RexTerminalDataStream({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      wasm,
      fetchTicket: async () => 'AAECAwQFBgcICQoLDA0ODw',
      fetchInitialVt: () => initialP,
      onVtData: (bytes) => vtChunks.push(new TextDecoder().decode(bytes)),
      WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
    });

    stream.start();
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(1));
    const ws1 = FakeBinaryWS.instances[0];
    await vi.waitFor(() => expect(ws1.sent).toHaveLength(1));
    ws1.emitBinary(makeWelcomeFrame(10n));

    const snap = encodeTestSnapshot(80, 24, new TextEncoder().encode('snap'));
    const tail1 = new TextEncoder().encode('TAIL1|');
    const combined = new Uint8Array(snap.length + tail1.length);
    combined.set(snap, 0);
    combined.set(tail1, snap.length);
    ws1.emitBinary(combined);

    // Drop and resume BEFORE fetchInitialVt resolves
    ws1.close(1006, 'drop mid-hydration');
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(2));
    const ws2 = FakeBinaryWS.instances[1];
    await vi.waitFor(() => expect(ws2.sent).toHaveLength(1));
    ws2.emitBinary(makeWelcomeFrame(10n));
    ws2.emitBinary(new TextEncoder().encode('LIVE_AFTER'));

    // Before hydration resolves, resumed live bytes must stay queued (not overtake initialVt)
    expect(vtChunks).toEqual([]);

    resolveInitial('INITIAL_SCREEN|');
    await vi.waitFor(() => expect(vtChunks.join('')).toBe('INITIAL_SCREEN|TAIL1|LIVE_AFTER'));
    stream.stop();
  });

  it('does not push raw binary bytes to xterm when WASM scan returns error or exceeds maxSnapshotBytes', async () => {
    FakeBinaryWS.instances = [];
    const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
    const vtChunks: string[] = [];

    const stream = new RexTerminalDataStream({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      wasm,
      fetchTicket: async () => 'AAECAwQFBgcICQoLDA0ODw',
      fetchInitialVt: async () => 'FALLBACK_VT',
      onVtData: (bytes) => vtChunks.push(new TextDecoder().decode(bytes)),
      WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
    });

    stream.start();
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(1));
    const ws1 = FakeBinaryWS.instances[0];
    await vi.waitFor(() => expect(ws1.sent).toHaveLength(1));
    ws1.emitBinary(makeWelcomeFrame(20n));

    // Corrupt CRC inside snapshot
    const corrupt = encodeTestSnapshot(80, 24, new Uint8Array([1, 2, 3, 4]));
    corrupt[corrupt.length - 12] ^= 0xff;
    ws1.emitBinary(corrupt);

    await vi.waitFor(() => expect(vtChunks.join('')).toBe('FALLBACK_VT'));
    expect(vtChunks.join('')).not.toContain('GHOSTSNP');
    stream.stop();

    // Case 2: oversized incomplete snapshot aborted via maxSnapshotBytes
    FakeBinaryWS.instances = [];
    const vtChunks2: string[] = [];
    const stream2 = new RexTerminalDataStream({
      url: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      wasm,
      fetchTicket: async () => 'AAECAwQFBgcICQoLDA0ODw',
      fetchInitialVt: async () => 'CAPPED_FALLBACK',
      onVtData: (bytes) => vtChunks2.push(new TextDecoder().decode(bytes)),
      WebSocketCtor: FakeBinaryWS as unknown as typeof WebSocket,
      maxSnapshotBytes: 32,
    });
    stream2.start();
    await vi.waitFor(() => expect(FakeBinaryWS.instances).toHaveLength(1));
    const ws2 = FakeBinaryWS.instances[0];
    await vi.waitFor(() => expect(ws2.sent).toHaveLength(1));
    ws2.emitBinary(makeWelcomeFrame(21n));

    // Valid GHOSTSNP header + >32 byte payload without TAG_FINISH
    const bigHeader = new Uint8Array(64);
    bigHeader.set(new TextEncoder().encode('GHOSTSNP'), 0);
    new DataView(bigHeader.buffer).setUint16(8, 1, true);
    new DataView(bigHeader.buffer).setUint16(10, 2, true);
    new DataView(bigHeader.buffer).setUint32(12, 1024, true);
    ws2.emitBinary(bigHeader);

    await vi.waitFor(() => expect(vtChunks2.join('')).toBe('CAPPED_FALLBACK'));
    expect(vtChunks2.join('')).not.toContain('GHOSTSNP');
    stream2.stop();
  });
});
