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
  it('performs HELLO -> WELCOME -> ghostsnp.wasm scan -> format(vt) hydration -> live APC demux -> RESUME', async () => {
    FakeBinaryWS.instances = [];
    const wasm = await loadSnapshotWasm(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
    const vtChunks: string[] = [];
    const apcs: unknown[] = [];

    const stream = new RexTerminalDataStream({
      url: 'ws://127.0.0.1:8767/api/hosts/arm10/data',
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
});
