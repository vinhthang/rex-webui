import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FileExplorerDrawer } from '../FileExplorerDrawer';
import type { RexControlClient } from '../../protocol/controlClient';
import type { ListDirResult } from '../../protocol/types';

describe('FileExplorerDrawer', () => {
  it('ignores out-of-order listDir responses and resets state on hostId change', async () => {
    let resolveSlow!: (v: ListDirResult) => void;
    const listDir = vi.fn(async (_sid: string, _bid: string, path: string): Promise<ListDirResult> => {
      if (path === '') {
        return { path: '/home/dev', entries: [{ name: 'slow-dir' }] };
      }
      if (path === '/home/dev/slow-dir') {
        return new Promise<ListDirResult>((res) => {
          resolveSlow = res;
        });
      }
      return { path: '/tmp', entries: [{ name: 'fresh.txt', file: { size: 10 } }] };
    });

    const control = { listDir } as unknown as RexControlClient;
    const { rerender } = render(
      <FileExplorerDrawer
        open={true}
        hostId="host-arm"
        sessionId="s:1"
        blockId="b:1"
        control={control}
        onClose={vi.fn()}
      />,
    );

    await vi.waitFor(() => expect(screen.getByText('slow-dir')).toBeInTheDocument());

    // Start slow navigation into /home/dev/slow-dir
    fireEvent.click(screen.getByText('slow-dir'));
    await vi.waitFor(() => expect(listDir).toHaveBeenCalledWith('s:1', 'b:1', '/home/dev/slow-dir'));

    // Navigate quickly to /tmp which resolves first
    const input = screen.getByLabelText('Remote directory path');
    fireEvent.change(input, { target: { value: '/tmp' } });
    fireEvent.submit(input.closest('form')!);
    await vi.waitFor(() => expect(screen.getByText('fresh.txt')).toBeInTheDocument());

    // Now resolve the stale /home/dev/slow-dir response -> must be ignored!
    resolveSlow({ path: '/home/dev/slow-dir', entries: [{ name: 'stale.txt', file: { size: 5 } }] });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('stale.txt')).toBeNull();
    expect(screen.getByText('fresh.txt')).toBeInTheDocument();

    // Switching hostId resets listing immediately before new host resolves
    let resolveHost2!: (v: ListDirResult) => void;
    listDir.mockImplementationOnce(() => new Promise<ListDirResult>((res) => (resolveHost2 = res)));
    rerender(
      <FileExplorerDrawer
        open={true}
        hostId="host-x64"
        sessionId="s:2"
        blockId="b:2"
        control={control}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText('fresh.txt')).toBeNull();
    resolveHost2({ path: '/var', entries: [{ name: 'gce.log', file: { size: 1 } }] });
    await vi.waitFor(() => expect(screen.getByText('gce.log')).toBeInTheDocument());
  });

  it('defers URL.revokeObjectURL after triggering download anchor click', async () => {
    const origWs = globalThis.WebSocket;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;

    class MockDataWS {
      binaryType = 'arraybuffer';
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        queueMicrotask(() => this.onopen?.());
      }
      send() {
        const welcome = new Uint8Array(32);
        welcome[0] = 0x81;
        welcome[24] = 1;
        queueMicrotask(() => {
          this.onmessage?.({ data: welcome.buffer });
          this.onmessage?.({ data: new TextEncoder().encode('ok').buffer });
          this.onmessage?.({ data: new Uint8Array(0).buffer });
          this.onclose?.({ code: 1000, reason: '' });
        });
      }
      close() {}
    }

    globalThis.WebSocket = MockDataWS as unknown as typeof WebSocket;
    const createSpy = vi.fn(() => 'blob:mock-url');
    const revokeSpy = vi.fn();
    URL.createObjectURL = createSpy;
    URL.revokeObjectURL = revokeSpy;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const control = {
        listDir: vi.fn().mockResolvedValue({ path: '/tmp', entries: [{ name: 'demo.txt', file: { size: 2 } }] }),
        downloadBegin: vi.fn().mockResolvedValue({ ticket: 'AAECAwQFBgcICQoLDA0ODw', name: 'demo.txt', size: 2, path: '/tmp/demo.txt' }),
      } as unknown as RexControlClient;

      render(
        <FileExplorerDrawer
          open={true}
          hostId="host-arm"
          sessionId="s:1"
          blockId="b:1"
          control={control}
          onClose={vi.fn()}
        />,
      );

      await vi.waitFor(() => expect(screen.getByTitle('Download demo.txt')).toBeInTheDocument());
      fireEvent.click(screen.getByTitle('Download demo.txt'));

      await vi.waitFor(() => expect(screen.getByText(/Downloaded demo.txt/i)).toBeInTheDocument());
      expect(createSpy).toHaveBeenCalledTimes(1);
      // Must NOT revoke synchronously right after click()
      expect(revokeSpy).not.toHaveBeenCalled();

      await vi.waitFor(() => expect(revokeSpy).toHaveBeenCalledWith('blob:mock-url'), { timeout: 2000 });
    } finally {
      vi.restoreAllMocks();
      globalThis.WebSocket = origWs;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
