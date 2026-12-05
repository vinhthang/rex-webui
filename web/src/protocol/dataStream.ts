import { RexApcDemuxer, parseDataWelcome, toUint8Array, type RexApcMessage } from './apcDemuxer';
import type { SnapshotWasmCodec } from './snapshotWasm';

export function decodeBase64Url16(ticket: string): Uint8Array {
  const b64 = ticket.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? b64 : b64 + '='.repeat(4 - (b64.length % 4));
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (out.length !== 16) {
    throw new Error(`Expected 16-byte Rex ticket, got ${out.length}`);
  }
  return out;
}

export function buildHelloFrame(ticket: Uint8Array): Uint8Array {
  const out = new Uint8Array(17);
  out[0] = 0x01;
  out.set(ticket, 1);
  return out;
}

export function buildResumeFrame(token: Uint8Array, receivedBytes: bigint): Uint8Array {
  const out = new Uint8Array(25);
  out[0] = 0x02;
  out.set(token.subarray(0, 16), 1);
  new DataView(out.buffer).setBigUint64(17, receivedBytes, true);
  return out;
}

export interface DataStreamOptions {
  url: string;
  wasm: SnapshotWasmCodec;
  fetchTicket: () => Promise<string>;
  fetchInitialVt: () => Promise<string>;
  onVtData: (bytes: Uint8Array) => void;
  onApc?: (msg: RexApcMessage) => void;
  onClosedForever?: (code: number, reason: string) => void;
  WebSocketCtor?: typeof WebSocket;
}

export class RexTerminalDataStream {
  private readonly opts: DataStreamOptions;
  private readonly WebSocketCtor: typeof WebSocket;
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectToken: Uint8Array | null = null;
  private receivedBytes = 0n;
  private phase: 'snapshot' | 'hydrating' | 'streaming' = 'snapshot';
  private snapChunks: Uint8Array[] = [];
  private snapLenTotal = 0;
  private postSnapQueue: Uint8Array[] = [];
  private demuxer: RexApcDemuxer | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCount = 0;

  constructor(opts: DataStreamOptions) {
    this.opts = opts;
    this.WebSocketCtor = opts.WebSocketCtor ?? WebSocket;
  }

  start(): void {
    this.stopped = false;
    void this.openConnection(false);
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.close(1000, '');
  }

  private async openConnection(resume: boolean): Promise<void> {
    if (this.stopped) return;

    let handshakeFrame: Uint8Array;
    if (resume && this.reconnectToken) {
      handshakeFrame = buildResumeFrame(this.reconnectToken, this.receivedBytes);
      this.phase = 'streaming';
    } else {
      const ticket = decodeBase64Url16(await this.opts.fetchTicket());
      if (this.stopped) return;
      handshakeFrame = buildHelloFrame(ticket);
      this.receivedBytes = 0n;
      this.phase = 'snapshot';
      this.snapChunks = [];
      this.snapLenTotal = 0;
      this.postSnapQueue = [];
      this.demuxer = null;
    }

    const ws = new this.WebSocketCtor(this.opts.url, 'rex.data.terminal.v1');
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    let welcomed = false;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(handshakeFrame);
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      const bytes = toUint8Array(ev.data);
      if (!bytes) return;

      if (!welcomed) {
        const msg = parseDataWelcome(bytes);
        if (msg.kind === 'reject') {
          this.reconnectToken = null;
          ws.close(1000, 'rejected');
          return;
        }
        welcomed = true;
        this.retryCount = 0;
        this.reconnectToken = msg.reconnectToken;
        if (!this.demuxer) {
          this.demuxer = new RexApcDemuxer(msg.nonceDecimal, {
            onMessage: (apc) => this.opts.onApc?.(apc),
            onVtData: (vt) => this.opts.onVtData(vt),
          });
        }
        return;
      }

      this.receivedBytes += BigInt(bytes.length);
      this.handleStreamChunk(bytes);
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped) return;
      if (ev.code === 1000 || ev.code === 4000) {
        this.opts.onClosedForever?.(ev.code, ev.reason);
        return;
      }
      const canResume = welcomed && this.reconnectToken !== null && ev.code !== 1013;
      const delayMs = Math.min(4000, 50 * Math.pow(2, this.retryCount++));
      if (delayMs === 50) {
        queueMicrotask(() => {
          if (!this.stopped) void this.openConnection(canResume);
        });
      } else {
        this.retryTimer = setTimeout(() => {
          void this.openConnection(canResume);
        }, delayMs);
      }
    };
  }

  private handleStreamChunk(chunk: Uint8Array): void {
    if (this.phase === 'streaming') {
      this.demuxer?.push(chunk);
      return;
    }
    if (this.phase === 'hydrating') {
      this.postSnapQueue.push(chunk);
      return;
    }

    this.snapChunks.push(chunk);
    this.snapLenTotal += chunk.length;
    const joined = concatChunks(this.snapChunks, this.snapLenTotal);
    const res = this.opts.wasm.scan(joined);

    if (res.status === 'incomplete') {
      return;
    }

    this.snapChunks = [];
    this.snapLenTotal = 0;

    if (res.status === 'complete') {
      const trailing = res.trailing.slice();
      this.phase = 'hydrating';
      if (trailing.length > 0) {
        this.postSnapQueue.push(trailing);
      }
      void this.hydrateInitialScreen();
      return;
    }

    // Fallback for non-snapshot streams: pass straight through APC demuxer
    this.phase = 'streaming';
    this.demuxer?.push(joined);
  }

  private async hydrateInitialScreen(): Promise<void> {
    try {
      const initialVt = await this.opts.fetchInitialVt();
      if (this.stopped) return;
      if (initialVt.length > 0) {
        this.opts.onVtData(new TextEncoder().encode(initialVt));
      }
    } finally {
      if (!this.stopped) {
        for (const q of this.postSnapQueue) {
          this.demuxer?.push(q);
        }
        this.postSnapQueue = [];
        this.phase = 'streaming';
      }
    }
  }
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
