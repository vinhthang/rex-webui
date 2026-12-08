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
  onHydrated?: () => void;
  onApc?: (msg: RexApcMessage) => void;
  onClosedForever?: (code: number, reason: string) => void;
  WebSocketCtor?: typeof WebSocket;
  maxSnapshotBytes?: number;
}

const DEFAULT_MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const GHOSTSNP_MAGIC = new TextEncoder().encode('GHOSTSNP');

function matchesGhostMagicPrefix(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, GHOSTSNP_MAGIC.length);
  for (let i = 0; i < n; i++) {
    if (bytes[i] !== GHOSTSNP_MAGIC[i]) return false;
  }
  return true;
}

export class RexTerminalDataStream {
  private readonly opts: DataStreamOptions;
  private readonly WebSocketCtor: typeof WebSocket;
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectToken: Uint8Array | null = null;
  private receivedBytes = 0n;
  private phase: 'snapshot' | 'hydrating' | 'streaming' = 'snapshot';
  private hydrationGen = 0;
  private hydrated = false;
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
    this.hydrated = false;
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

  private scheduleReconnect(canResume: boolean): void {
    if (this.stopped) return;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const delayMs = Math.min(4000, 50 * Math.pow(2, this.retryCount++));
    if (delayMs === 50) {
      queueMicrotask(() => {
        if (!this.stopped) void this.openConnection(canResume);
      });
    } else {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.stopped) void this.openConnection(canResume);
      }, delayMs);
    }
  }

  private async openConnection(resume: boolean): Promise<void> {
    if (this.stopped) return;

    let handshakeFrame: Uint8Array;
    let ws: WebSocket;
    try {
      if (resume && this.reconnectToken) {
        handshakeFrame = buildResumeFrame(this.reconnectToken, this.receivedBytes);
      } else {
        const ticket = decodeBase64Url16(await this.opts.fetchTicket());
        if (this.stopped) return;
        handshakeFrame = buildHelloFrame(ticket);
        this.receivedBytes = 0n;
        this.hydrationGen++;
        this.phase = 'snapshot';
        this.snapChunks = [];
        this.snapLenTotal = 0;
        this.postSnapQueue = [];
        this.demuxer = null;
      }

      ws = new this.WebSocketCtor(this.opts.url, 'rex.data.terminal.v1');
      ws.binaryType = 'arraybuffer';
    } catch {
      if (!this.stopped) {
        this.scheduleReconnect(false);
      }
      return;
    }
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
        let msg: ReturnType<typeof parseDataWelcome>;
        try {
          msg = parseDataWelcome(bytes);
        } catch {
          this.reconnectToken = null;
          ws.close(1002, 'malformed welcome');
          return;
        }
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
        this.hydrationGen++;
        this.opts.onClosedForever?.(ev.code, ev.reason);
        return;
      }
      const canResume = welcomed && this.reconnectToken !== null && ev.code !== 1013;
      this.scheduleReconnect(canResume);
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

    const maxCap = this.opts.maxSnapshotBytes ?? DEFAULT_MAX_SNAPSHOT_BYTES;
    if (this.snapLenTotal + chunk.length > maxCap) {
      const joined = concatChunks([...this.snapChunks, chunk], this.snapLenTotal + chunk.length);
      this.snapChunks = [];
      this.snapLenTotal = 0;
      if (matchesGhostMagicPrefix(joined)) {
        this.phase = 'hydrating';
        void this.hydrateInitialScreen(this.hydrationGen);
      } else {
        this.startStreaming(joined);
      }
      return;
    }

    this.snapChunks.push(chunk);
    this.snapLenTotal += chunk.length;

    const first = this.snapChunks[0];
    if (!matchesGhostMagicPrefix(first) || (this.snapLenTotal < 10 && !matchesGhostMagicPrefix(concatChunks(this.snapChunks, this.snapLenTotal)))) {
      const joined = concatChunks(this.snapChunks, this.snapLenTotal);
      this.snapChunks = [];
      this.snapLenTotal = 0;
      this.startStreaming(joined);
      return;
    }
    if (this.snapLenTotal < 10) {
      return;
    }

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
      void this.hydrateInitialScreen(this.hydrationGen);
      return;
    }

    if (res.status === 'error') {
      // Corrupted GHOSTSNP snapshot: discard binary bytes and hydrate screen via format(vt)
      this.phase = 'hydrating';
      void this.hydrateInitialScreen(this.hydrationGen);
      return;
    }

    // Fallback for non-snapshot streams: pass straight through APC demuxer
    this.startStreaming(joined);
  }

  private startStreaming(initialChunk?: Uint8Array): void {
    this.phase = 'streaming';
    if (initialChunk) this.demuxer?.push(initialChunk);
    if (this.hydrated || this.stopped) return;
    this.hydrated = true;
    this.opts.onHydrated?.();
  }

  private async hydrateInitialScreen(gen: number): Promise<void> {
    try {
      const initialVt = await this.opts.fetchInitialVt();
      if (this.stopped || gen !== this.hydrationGen) return;
      if (initialVt.length > 0) {
        this.opts.onVtData(new TextEncoder().encode(initialVt));
      }
    } catch {
      // Fallback gracefully to queued live stream if format(vt) fails
    } finally {
      if (!this.stopped && gen === this.hydrationGen) {
        for (const q of this.postSnapQueue) {
          this.demuxer?.push(q);
        }
        this.postSnapQueue = [];
        this.startStreaming();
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
