import { describe, expect, it, vi } from 'vitest';
import { downloadRexFile, uploadRexFileBatch } from '../bytesTransfer';

class MockBytesWS {
  static last: MockBytesWS | null = null;
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Uint8Array[] = [];
  closedCode: number | null = null;

  constructor(_url: string, _proto: string) {
    MockBytesWS.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: ArrayBuffer | Uint8Array) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.sent.push(u8.slice());
  }
  close(code = 1000, reason = '') {
    this.closedCode = code;
    this.onclose?.({ code, reason });
  }
  emit(bytes: Uint8Array) {
    this.onmessage?.({ data: bytes.slice().buffer });
  }
}

function welcome32(): Uint8Array {
  const b = new Uint8Array(32);
  b[0] = 0x81;
  b[24] = 1;
  return b;
}

describe('rex.data.bytes.v1 upload & download', () => {
  it('completes download only after receiving empty binary half-close and 1000 close', async () => {
    MockBytesWS.last = null;
    const p = downloadRexFile({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/arm10/data',
      ticket: 'AAECAwQFBgcICQoLDA0ODw',
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    });
    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const ws = MockBytesWS.last!;
    ws.emit(welcome32());
    ws.emit(new TextEncoder().encode('hello '));
    ws.emit(new TextEncoder().encode('rex'));
    ws.emit(new Uint8Array(0)); // empty half-close frame
    ws.close(1000, '');

    const blob = await p;
    const text = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsText(blob);
    });
    expect(text).toBe('hello rex');
  });

  it('uploads chunks then sends empty binary half-close frame', async () => {
    MockBytesWS.last = null;
    const file = new File(['abc123'], 'demo.txt', { type: 'text/plain' });
    const p = uploadRexFileBatch({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/arm10/data',
      files: [{ file, ticket: 'AAECAwQFBgcICQoLDA0ODw' }],
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    });

    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const ws = MockBytesWS.last!;
    ws.emit(welcome32());
    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    expect(new TextDecoder().decode(ws.sent[1])).toBe('abc123');
    expect(ws.sent[2].length).toBe(0); // mandatory empty binary half-close!
    ws.close(1000, '');
    await p;
  });
});
