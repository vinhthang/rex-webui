import { parseDataWelcome, toUint8Array } from './apcDemuxer';
import { buildHelloFrame, decodeBase64Url16 } from './dataStream';

const UPLOAD_CHUNK_BYTES = 64 * 1024;
const MAX_UPLOAD_BUFFERED_BYTES = 1024 * 1024;

export async function downloadRexFile(opts: {
  wsUrl: string;
  ticket: string;
  maxBytes?: number;
  signal?: AbortSignal;
  WebSocketCtor?: typeof WebSocket;
}): Promise<Blob> {
  const { signal, maxBytes = Infinity } = opts;
  signal?.throwIfAborted();
  const WSCtor = opts.WebSocketCtor ?? WebSocket;
  const ticketBytes = decodeBase64Url16(opts.ticket);

  return new Promise<Blob>((resolve, reject) => {
    const ws = new WSCtor(opts.wsUrl, 'rex.data.bytes.v1');
    ws.binaryType = 'arraybuffer';
    let welcomed = false;
    let sawEof = false;
    let settled = false;
    let receivedBytes = 0;
    const chunks: Uint8Array<ArrayBuffer>[] = [];

    const finishResolve = (b: Blob) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abortDownload);
      resolve(b);
    };
    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abortDownload);
      reject(err);
    };
    const abortDownload = () => {
      finishReject(signal?.reason ?? new DOMException('Download canceled', 'AbortError'));
      ws.close(1000, 'download canceled');
    };
    signal?.addEventListener('abort', abortDownload, { once: true });

    ws.onopen = () => {
      if (!settled) ws.send(buildHelloFrame(ticketBytes));
    };

    ws.onmessage = (ev) => {
      if (settled) return;
      const bytes = toUint8Array(ev.data);
      if (!bytes) return;
      if (!welcomed) {
        let res: ReturnType<typeof parseDataWelcome>;
        try {
          res = parseDataWelcome(bytes);
        } catch (err) {
          finishReject(err as Error);
          ws.close(1002, 'malformed welcome');
          return;
        }
        if (res.kind === 'reject') {
          finishReject(new Error(`download rejected: 0x${res.reason.toString(16)}`));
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
      receivedBytes += bytes.length;
      if (receivedBytes > maxBytes) {
        finishReject(new RangeError('Download exceeded the byte limit'));
        ws.close(1000, 'download byte limit');
        return;
      }
      chunks.push(new Uint8Array(bytes.slice().buffer));
    };

    ws.onerror = () => finishReject(new Error('download websocket error'));
    ws.onclose = (ev) => {
      if (ev.code === 1000 && sawEof) {
        finishResolve(new Blob(chunks));
      } else {
        finishReject(new Error(`download incomplete (code=${ev.code}, sawEof=${sawEof})`));
      }
    };
  });
}

export async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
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

  return new Promise<void>((resolve, reject) => {
    const ws = new WSCtor(wsUrl, 'rex.data.bytes.v1');
    ws.binaryType = 'arraybuffer';
    let welcomed = false;
    let settled = false;

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const streamFileChunks = async () => {
      try {
        for (let off = 0; off < file.size; off += UPLOAD_CHUNK_BYTES) {
          while (!settled && ws.readyState === 1 && ws.bufferedAmount > MAX_UPLOAD_BUFFERED_BYTES) {
            await new Promise((r) => setTimeout(r, 10));
          }
          if (settled || ws.readyState !== 1) return;
          const slice = file.slice(off, Math.min(file.size, off + UPLOAD_CHUNK_BYTES));
          const chunk = await readBlobBytes(slice);
          if (settled || ws.readyState !== 1) return;
          ws.send(chunk);
        }
        if (!settled && ws.readyState === 1) {
          // Mandatory empty binary half-close frame
          ws.send(new Uint8Array(0));
        }
      } catch (err) {
        finishReject(err as Error);
        ws.close(1011, 'upload read failed');
      }
    };

    ws.onopen = () => ws.send(buildHelloFrame(ticketBytes));

    ws.onmessage = (ev) => {
      const bytes = toUint8Array(ev.data);
      if (!bytes) return;
      if (!welcomed) {
        let res: ReturnType<typeof parseDataWelcome>;
        try {
          res = parseDataWelcome(bytes);
        } catch (err) {
          finishReject(err as Error);
          ws.close(1002, 'malformed welcome');
          return;
        }
        if (res.kind === 'reject') {
          finishReject(new Error(`upload rejected: 0x${res.reason.toString(16)}`));
          ws.close(1000, 'rejected');
          return;
        }
        welcomed = true;
        void streamFileChunks();
      }
    };

    ws.onerror = () => finishReject(new Error('upload websocket error'));
    ws.onclose = (ev) => {
      if (ev.code === 1000) finishResolve();
      else finishReject(new Error(`upload failed (code=${ev.code}, reason=${ev.reason})`));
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
