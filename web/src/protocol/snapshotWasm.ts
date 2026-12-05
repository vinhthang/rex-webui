export interface SnapshotWasmCodec {
  activeAllocs(): number;
  scan(bytes: Uint8Array):
    | { status: 'not_snapshot' }
    | { status: 'incomplete' }
    | { status: 'error'; code: number }
    | { status: 'complete'; snapshotLen: number; cols: number; rows: number; trailing: Uint8Array };
}

interface RawExports {
  memory: WebAssembly.Memory;
  wasm_alloc(size: number): number;
  wasm_free(ptr: number, size: number): void;
  active_allocs(): number;
  ghostsnp_scan(ptr: number, totalLen: number, outColsPtr: number, outRowsPtr: number): number;
}

export async function loadSnapshotWasm(source: ArrayBuffer | Uint8Array | Response): Promise<SnapshotWasmCodec> {
  let bytes: ArrayBuffer;
  if (source instanceof Response) {
    bytes = await source.arrayBuffer();
  } else if (source instanceof Uint8Array) {
    bytes = source.slice().buffer;
  } else {
    bytes = source;
  }
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exp = instance.exports as unknown as RawExports;

  return {
    activeAllocs: () => exp.active_allocs(),
    scan(input: Uint8Array) {
      if (input.length === 0) return { status: 'incomplete' };
      const bufPtr = exp.wasm_alloc(input.length);
      const outPtr = exp.wasm_alloc(8);
      if (bufPtr === 0 || outPtr === 0) {
        if (outPtr !== 0) exp.wasm_free(outPtr, 8);
        if (bufPtr !== 0) exp.wasm_free(bufPtr, input.length);
        return { status: 'error', code: -4 };
      }
      try {
        new Uint8Array(exp.memory.buffer, bufPtr, input.length).set(input);
        const rc = exp.ghostsnp_scan(bufPtr, input.length, outPtr, outPtr + 4);
        if (rc === -1) return { status: 'not_snapshot' };
        if (rc === 0) return { status: 'incomplete' };
        if (rc < 0) return { status: 'error', code: rc };
        const dv = new DataView(exp.memory.buffer, outPtr, 8);
        const cols = dv.getUint32(0, true);
        const rows = dv.getUint32(4, true);
        return {
          status: 'complete',
          snapshotLen: rc,
          cols,
          rows,
          trailing: input.subarray(rc),
        };
      } finally {
        exp.wasm_free(outPtr, 8);
        exp.wasm_free(bufPtr, input.length);
      }
    },
  };
}

export function splitSnapshotPrefix(codec: SnapshotWasmCodec, bytes: Uint8Array) {
  return codec.scan(bytes);
}
