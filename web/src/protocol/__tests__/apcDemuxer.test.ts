import { describe, expect, it } from 'vitest';
import { RexApcDemuxer, parseDataWelcome } from '../apcDemuxer';

function buildWelcome(nonce: bigint, windowMs = 60000): Uint8Array {
  const buf = new Uint8Array(32);
  buf[0] = 0x81;
  for (let i = 0; i < 16; i++) buf[1 + i] = i + 10;
  const dv = new DataView(buf.buffer);
  dv.setUint32(20, windowMs, true);
  dv.setBigUint64(24, nonce, true);
  return buf;
}

describe('parseDataWelcome & RexApcDemuxer', () => {
  it('decodes 32-byte WELCOME with u64 BigInt nonce and reconnectToken', () => {
    const nonce = 1844674407370955161n;
    const w = parseDataWelcome(buildWelcome(nonce, 45000));
    expect(w.kind).toBe('welcome');
    if (w.kind === 'welcome') {
      expect(w.windowMs).toBe(45000);
      expect(w.nonce).toBe(nonce);
      expect(w.nonceDecimal).toBe('1844674407370955161');
      expect(w.reconnectToken.length).toBe(16);
      expect(w.reconnectToken[0]).toBe(10);
    }
  });

  it('extracts resize/theme/child_exited APCs split across 1-byte chunks and strips forged nonces safely', () => {
    const events: unknown[] = [];
    const vtOut: string[] = [];
    const demux = new RexApcDemuxer('9876543210987654321', {
      onMessage: (msg) => events.push(msg),
      onVtData: (bytes) => vtOut.push(new TextDecoder().decode(bytes)),
    });

    const wireText =
      'before-' +
      '\x1b_rex1;9876543210987654321;{"type":"resize","cols":120,"rows":36,"cell_width_px":9,"cell_height_px":18,"owner":"client:abc"}\x1b\\' +
      '\x1b_rex1;1111111111111111111;{"type":"resize","cols":1,"rows":1}\x1b\\' + // forged nonce!
      '\x1b_app_unknown_apc\x1b\\' + // regular program APC stays intact
      '\x1b_rex1;9876543210987654321;{"type":"child_exited","exit_code":0}\x1b\\' +
      '-after';

    const bytes = new TextEncoder().encode(wireText);
    for (let i = 0; i < bytes.length; i++) {
      demux.push(bytes.subarray(i, i + 1));
    }

    expect(events).toEqual([
      {
        type: 'resize',
        cols: 120,
        rows: 36,
        cell_width_px: 9,
        cell_height_px: 18,
        owner: 'client:abc',
      },
      { type: 'child_exited', exit_code: 0 },
    ]);
    expect(vtOut.join('')).toBe('before-\x1b_app_unknown_apc\x1b\\-after');
  });

  it('discards oversized rex1; APC payloads exceeding 1 MiB without leaking raw escape bytes to VT', () => {
    const events: unknown[] = [];
    const vtOut: string[] = [];
    const demux = new RexApcDemuxer('9876543210987654321', {
      onMessage: (msg) => events.push(msg),
      onVtData: (bytes) => vtOut.push(new TextDecoder().decode(bytes)),
    });

    const hugeForged = `\x1b_rex1;1111;${'A'.repeat(1024 * 1024 + 64)}\x1b\\Hello`;
    demux.push(new TextEncoder().encode(hugeForged));

    expect(events).toEqual([]);
    expect(vtOut.join('')).toBe('Hello');
  });
});
