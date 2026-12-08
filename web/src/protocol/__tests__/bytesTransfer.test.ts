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
  bufferedAmount = 0;
  readyState = 1;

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
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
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
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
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

  it.each(['over the byte limit', 'aborted'] as const)('closes a preview download that is %s', async (reason) => {
    MockBytesWS.last = null;
    const controller = new AbortController();
    const result = downloadRexFile({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      ticket: 'AAECAwQFBgcICQoLDA0ODw',
      maxBytes: 4,
      signal: controller.signal,
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    }).then((blob) => ({ blob }), (error) => ({ error }));

    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const ws = MockBytesWS.last!;
    ws.emit(welcome32());
    ws.emit(new Uint8Array(4));
    expect(ws.closedCode).toBeNull();
    if (reason === 'aborted') controller.abort();
    else ws.emit(new Uint8Array(1));

    const closeCode = ws.closedCode;
    if (closeCode === null) {
      ws.emit(new Uint8Array(0));
      ws.close();
    }
    expect(closeCode).not.toBeNull();
    expect(await result).toEqual({ error: expect.objectContaining(
      reason === 'aborted' ? { name: 'AbortError' } : { message: expect.stringMatching(/byte limit/i) },
    ) });
  });

  it('rejects and closes socket when welcome frame is malformed', async () => {
    MockBytesWS.last = null;
    const dlP = downloadRexFile({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      ticket: 'AAECAwQFBgcICQoLDA0ODw',
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    });
    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const dlWs = MockBytesWS.last!;
    dlWs.emit(new Uint8Array([0xff]));
    await expect(dlP).rejects.toThrow();
    expect(dlWs.closedCode).toBe(1002);

    MockBytesWS.last = null;
    const upP = uploadRexFileBatch({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      files: [{ file: new File(['abc'], 'a.txt'), ticket: 'AAECAwQFBgcICQoLDA0ODw' }],
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    });
    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const upWs = MockBytesWS.last!;
    upWs.emit(new Uint8Array([0xff]));
    await expect(upP).rejects.toThrow();
    expect(upWs.closedCode).toBe(1002);
  });

  it('streams upload slices with bufferedAmount backpressure', async () => {
    MockBytesWS.last = null;
    const payload = new Uint8Array(192 * 1024); // 3 x 64 KiB chunks
    const file = new File([payload], 'big.bin');
    const p = uploadRexFileBatch({
      wsUrl: 'ws://127.0.0.1:8767/api/hosts/host-arm/data',
      files: [{ file, ticket: 'AAECAwQFBgcICQoLDA0ODw' }],
      WebSocketCtor: MockBytesWS as unknown as typeof WebSocket,
    });

    await vi.waitFor(() => expect(MockBytesWS.last?.sent).toHaveLength(1));
    const ws = MockBytesWS.last!;
    const origSend = ws.send.bind(ws);
    ws.send = (data) => {
      origSend(data);
      if (ws.sent.length === 2) {
        // After first 64KiB chunk, simulate full socket write buffer (> 1 MiB)
        ws.bufferedAmount = 2 * 1024 * 1024;
      }
    };

    ws.emit(welcome32());
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    // Give microtasks/timers a moment: upload must pause while bufferedAmount > 1 MiB
    await new Promise((r) => setTimeout(r, 40));
    expect(ws.sent).toHaveLength(2);

    // Drain buffer -> remaining 2 chunks + 0-byte half-close frame should complete
    ws.bufferedAmount = 0;
    await vi.waitFor(() => expect(ws.sent).toHaveLength(5));
    expect(ws.sent[4].length).toBe(0);
    ws.close(1000, '');
    await p;
  });
});
