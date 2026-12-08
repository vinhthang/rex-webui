export interface DataWelcome {
  kind: 'welcome';
  reconnectToken: Uint8Array;
  windowMs: number;
  nonce: bigint;
  nonceDecimal: string;
}

export interface DataReject {
  kind: 'reject';
  reason: number;
}

export type RexApcMessage =
  | {
      type: 'resize';
      cols: number;
      rows: number;
      cell_width_px?: number;
      cell_height_px?: number;
      owner?: string | null;
    }
  | {
      type: 'theme';
      foreground?: string;
      background?: string;
      cursor?: string;
      palette?: string[];
      scheme?: 'light' | 'dark';
    }
  | {
      type: 'child_exited';
      exit_code: number;
    }
  | {
      type: string;
      [key: string]: unknown;
    };

export function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data && typeof data === 'object' && 'byteLength' in data && !('size' in data)) {
    return new Uint8Array(data as ArrayBuffer);
  }
  return null;
}

export function parseDataWelcome(bytes: Uint8Array): DataWelcome | DataReject {
  if (bytes.length >= 2 && bytes[0] === 0x82) {
    return { kind: 'reject', reason: bytes[1] };
  }
  if (bytes.length !== 32 || bytes[0] !== 0x81) {
    throw new Error(`Invalid DATA_WELCOME frame (len=${bytes.length}, tag=${bytes[0]})`);
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reconnectToken = bytes.slice(1, 17);
  const windowMs = dv.getUint32(20, true);
  const nonce = dv.getBigUint64(24, true);
  if (nonce === 0n) {
    throw new Error('Invalid DATA_WELCOME: zero channel nonce');
  }
  return {
    kind: 'welcome',
    reconnectToken,
    windowMs,
    nonce,
    nonceDecimal: nonce.toString(10),
  };
}

const APC_OPEN_ESC = 0x1b;
const APC_OPEN_UNDERSCORE = 0x5f;
const APC_ST_BACKSLASH = 0x5c;
const REX1_PREFIX = 'rex1;';
const REX1_BYTES = [0x72, 0x65, 0x78, 0x31, 0x3b];
const MAX_APC_BYTES = 1024 * 1024;

function hasRex1Prefix(buf: number[]): boolean {
  if (buf.length < REX1_BYTES.length) return false;
  for (let i = 0; i < REX1_BYTES.length; i++) {
    if (buf[i] !== REX1_BYTES[i]) return false;
  }
  return true;
}

/**
 * Streaming ESC _ rex1;<nonce>;<json> ESC \ demuxer.
 * Handles arbitrary frame splits across WebSocket messages without corrupting UTF-8
 * or leaking non-rex1 application APC sequences.
 */
export class RexApcDemuxer {
  private readonly expectedPrefix: string;
  private readonly onMessage: (msg: RexApcMessage) => void;
  private readonly onVtData: (bytes: Uint8Array) => void;
  private state: 'ground' | 'esc' | 'apc' | 'apc_esc' | 'apc_discard' | 'apc_discard_esc' = 'ground';
  private apcBuf: number[] = [];
  private vtOut: number[] = [];

  constructor(
    nonceDecimal: string,
    handlers: {
      onMessage: (msg: RexApcMessage) => void;
      onVtData: (bytes: Uint8Array) => void;
    },
  ) {
    this.expectedPrefix = `${REX1_PREFIX}${nonceDecimal};`;
    this.onMessage = handlers.onMessage;
    this.onVtData = handlers.onVtData;
  }

  push(chunk: Uint8Array): void {
    this.vtOut.length = 0;

    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      switch (this.state) {
        case 'ground':
          if (b === APC_OPEN_ESC) {
            this.state = 'esc';
          } else {
            this.vtOut.push(b);
          }
          break;

        case 'esc':
          if (b === APC_OPEN_UNDERSCORE) {
            this.state = 'apc';
            this.apcBuf.length = 0;
          } else if (b === APC_OPEN_ESC) {
            // Previous ESC followed immediately by another ESC
            this.vtOut.push(APC_OPEN_ESC);
          } else {
            this.vtOut.push(APC_OPEN_ESC, b);
            this.state = 'ground';
          }
          break;

        case 'apc':
          if (b === APC_OPEN_ESC) {
            this.state = 'apc_esc';
          } else {
            if (this.apcBuf.length < MAX_APC_BYTES) {
              this.apcBuf.push(b);
            } else if (hasRex1Prefix(this.apcBuf)) {
              // Drop oversized rex1; APC silently until ST rather than leaking raw escape bytes
              this.apcBuf.length = 0;
              this.state = 'apc_discard';
            } else {
              // Abort oversized unknown APC and emit as VT safely
              this.flushRawApc(b);
              this.state = 'ground';
            }
          }
          break;

        case 'apc_esc':
          if (b === APC_ST_BACKSLASH) {
            this.handleCompleteApc();
            this.state = 'ground';
          } else if (b === APC_OPEN_ESC) {
            if (this.apcBuf.length < MAX_APC_BYTES) {
              this.apcBuf.push(APC_OPEN_ESC);
            } else if (hasRex1Prefix(this.apcBuf)) {
              this.apcBuf.length = 0;
              this.state = 'apc_discard_esc';
            }
          } else {
            if (this.apcBuf.length + 2 <= MAX_APC_BYTES) {
              this.apcBuf.push(APC_OPEN_ESC, b);
              this.state = 'apc';
            } else if (hasRex1Prefix(this.apcBuf)) {
              this.apcBuf.length = 0;
              this.state = 'apc_discard';
            } else {
              this.flushRawApc(APC_OPEN_ESC);
              this.vtOut.push(b);
              this.state = 'ground';
            }
          }
          break;

        case 'apc_discard':
          if (b === APC_OPEN_ESC) {
            this.state = 'apc_discard_esc';
          }
          break;

        case 'apc_discard_esc':
          if (b === APC_ST_BACKSLASH) {
            this.state = 'ground';
          } else if (b !== APC_OPEN_ESC) {
            this.state = 'apc_discard';
          }
          break;
      }
    }

    if (this.vtOut.length > 0) {
      this.onVtData(new Uint8Array(this.vtOut));
    }
  }

  private flushRawApc(trailing?: number): void {
    this.vtOut.push(APC_OPEN_ESC, APC_OPEN_UNDERSCORE);
    for (let j = 0; j < this.apcBuf.length; j++) this.vtOut.push(this.apcBuf[j]);
    if (trailing !== undefined) this.vtOut.push(trailing);
    this.apcBuf.length = 0;
  }

  private handleCompleteApc(): void {
    const raw = new Uint8Array(this.apcBuf);
    this.apcBuf.length = 0;
    const text = new TextDecoder().decode(raw);

    if (text.startsWith(this.expectedPrefix)) {
      const jsonStr = text.slice(this.expectedPrefix.length);
      try {
        const msg = JSON.parse(jsonStr) as RexApcMessage;
        if (msg && typeof msg.type === 'string') {
          this.onMessage(msg);
          return;
        }
      } catch {
        // Malformed payload matching nonce: strip safely rather than corrupting terminal display
        return;
      }
      return;
    }

    if (text.startsWith(REX1_PREFIX)) {
      // Forged rex1 APC whose nonce does not match WELCOME.nonce -> strip safely per Rex spec
      return;
    }

    // Regular non-rex1 program APC -> pass through untouched to xterm.js
    this.vtOut.push(APC_OPEN_ESC, APC_OPEN_UNDERSCORE);
    for (let j = 0; j < raw.length; j++) this.vtOut.push(raw[j]);
    this.vtOut.push(APC_OPEN_ESC, APC_ST_BACKSLASH);
  }
}
