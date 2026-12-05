import { parseDataWelcome, toUint8Array } from './apcDemuxer';
import { buildHelloFrame, decodeBase64Url16 } from './dataStream';

const UPLOAD_CHUNK_BYTES = 64 * 1024;

export async function downloadRexFile(opts: {
  wsUrl: string;
  ticket: string;
  WebSocketCtor?: typeof WebSocket;
}): Promise<Blob> {
  const WSCtor = opts.WebSocketCtor ?? WebSocket;
  const ticketBytes = decodeBase64Url16(opts.ticket);

  return new Promise<Blob>((resolve, reject) => {
    const ws = new WSCtor(opts.wsUrl, 'rex.data.bytes.v1');
    ws.binaryType = 'arraybuffer';
    let welcomed = false;
    let sawEof = false;
    const chunks: Uint8Array<ArrayBuffer>[] = [];

    ws.onopen = () => ws.send(buildHelloFrame(ticketBytes));

    ws.onmessage = (ev) => {
      const bytes = toUint8Array(ev.data);
      if (!bytes) return;
      if (!welcomed) {
        const res = parseDataWelcome(bytes);
        if (res.kind === 'reject') {
          reject(new Error(`download rejected: 0x${res.reason.toString(16)}`));
          ws.close(1000, 'rejected');
          return;
        }
        welcomed = true;
        return;
      }
      if (bytes.length === 0) {
        sawEof = true;
        return;
      }
      chunks.push(new Uint8Array(bytes.slice().buffer));
    };

    ws.onerror = () => reject(new Error('download websocket error'));
    ws.onclose = (ev) => {
      if (ev.code === 1000 && sawEof) {
        resolve(new Blob(chunks));
      } else {
        reject(new Error(`download incomplete (code=${ev.code}, sawEof=${sawEof})`));
      }
    };
  });
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const u8 = toUint8Array(reader.result);
      if (u8) resolve(u8);
      else reject(new Error('FileReader returned unexpected result'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(blob);
  });
}

async function uploadSingleFile(
  wsUrl: string,
  file: File,
  ticket: string,
  WSCtor: typeof WebSocket,
): Promise<void> {
  const ticketBytes = decodeBase64Url16(ticket);
  const content = await readBlobBytes(file);

  return new Promise<void>((resolve, reject) => {
    const ws = new WSCtor(wsUrl, 'rex.data.bytes.v1');
    ws.binaryType = 'arraybuffer';
    let welcomed = false;

    ws.onopen = () => ws.send(buildHelloFrame(ticketBytes));

    ws.onmessage = (ev) => {
      const bytes = toUint8Array(ev.data);
      if (!bytes) return;
      if (!welcomed) {
        const res = parseDataWelcome(bytes);
        if (res.kind === 'reject') {
          reject(new Error(`upload rejected: 0x${res.reason.toString(16)}`));
          ws.close(1000, 'rejected');
          return;
        }
        welcomed = true;
        for (let off = 0; off < content.length; off += UPLOAD_CHUNK_BYTES) {
          ws.send(content.subarray(off, Math.min(content.length, off + UPLOAD_CHUNK_BYTES)));
        }
        // Mandatory empty binary half-close frame
        ws.send(new Uint8Array(0));
      }
    };

    ws.onerror = () => reject(new Error('upload websocket error'));
    ws.onclose = (ev) => {
      if (ev.code === 1000) resolve();
      else reject(new Error(`upload failed (code=${ev.code}, reason=${ev.reason})`));
    };
  });
}

export async function uploadRexFileBatch(opts: {
  wsUrl: string;
  files: Array<{ file: File; ticket: string }>;
  WebSocketCtor?: typeof WebSocket;
}): Promise<void> {
  const WSCtor = opts.WebSocketCtor ?? WebSocket;
  for (const item of opts.files) {
    await uploadSingleFile(opts.wsUrl, item.file, item.ticket, WSCtor);
  }
}
