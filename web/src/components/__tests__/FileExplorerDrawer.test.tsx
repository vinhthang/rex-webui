import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileExplorerDrawer } from '../FileExplorerDrawer';
import * as bytesTransfer from '../../protocol/bytesTransfer';
import type { RexControlClient } from '../../protocol/controlClient';
import type { DirEntry, ListDirResult } from '../../protocol/types';

function listing(path: string, entries: DirEntry[] = []): ListDirResult {
  return { path, entries, home: '/home/dev', status: 'ok', truncated: false };
}

function mockFileControl(path: string, entries: DirEntry[] = []) {
  const listDir = vi.fn(async (_sid: string, _bid: string, requested: string) => listing(requested || path, entries));
  const sendPaste = vi.fn().mockResolvedValue({});
  const downloadBegin = vi.fn().mockResolvedValue({ ticket: 'ticket', name: 'demo.txt', size: 10, path: path + '/demo.txt' });
  return { control: { listDir, sendPaste, downloadBegin } as unknown as RexControlClient, listDir, sendPaste, downloadBegin };
}

const drawerProps = { open: true, hostId: 'host-arm', sessionId: 's:1', blockId: 'b:1' };

afterEach(() => vi.restoreAllMocks());

describe('FileExplorerDrawer', () => {
  it.each(['/home/dev/github/rex-webui', undefined])('loads pane CWD %s or defaults to the server directory', async (initialCwd) => {
    const { control, listDir } = mockFileControl('/home/dev');
    const { rerender } = render(<FileExplorerDrawer {...drawerProps} open={false} control={control} onClose={vi.fn()} initialCwd={initialCwd} />);
    expect(listDir).not.toHaveBeenCalled();
    rerender(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} initialCwd={initialCwd} />);
    expect(listDir).toHaveBeenCalledExactlyOnceWith('s:1', 'b:1', initialCwd ?? '');
    await waitFor(() => expect(screen.getByLabelText('Remote directory path')).toHaveValue(initialCwd ?? '/home/dev'));
  });

  it('can jump back to the latest Pane CWD without replacing the directory being browsed', async () => {
    const { control, listDir } = mockFileControl('/home/dev', [{ name: 'src' }]);
    const { rerender } = render(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} initialCwd="/repo" />);
    fireEvent.click(await screen.findByRole('button', { name: 'src' }));
    await waitFor(() => expect(screen.getByLabelText('Remote directory path')).toHaveValue('/repo/src'));
    rerender(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} initialCwd="/other/worktree" />);
    expect(screen.getByLabelText('Remote directory path')).toHaveValue('/repo/src');
    fireEvent.click(screen.getByRole('button', { name: 'Pane CWD' }));
    await waitFor(() => expect(screen.getByLabelText('Remote directory path')).toHaveValue('/other/worktree'));
    expect(listDir).toHaveBeenLastCalledWith('s:1', 'b:1', '/other/worktree');
  });

  it('shows file sizes and lets users reveal and hide dotfiles', async () => {
    const { control } = mockFileControl('/tmp', [
      { name: 'tiny.txt', file: { size: 10 } },
      { name: 'notes.txt', file: { size: 1536 } },
      { name: 'archive.zip', file: { size: 2097152 } },
      { name: '.env', file: true },
      { name: '.config' },
    ]);
    render(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} />);
    for (const [name, size] of [['tiny.txt', '10 B'], ['notes.txt', '1.5 KB'], ['archive.zip', '2.0 MB']]) {
      const row = (await screen.findByText(name)).closest('.file-row') as HTMLElement;
      expect(within(row).getByText(size)).toBeInTheDocument();
    }
    expect(screen.queryByText('.env')).toBeNull();
    expect(screen.queryByText('.config')).toBeNull();
    const toggle = screen.getByTestId('files-toggle-dotfiles');
    fireEvent.click(toggle);
    expect(screen.getByText('.env')).toBeInTheDocument();
    expect(screen.getByText('.config')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByText('.env')).toBeNull();
  });

  it('inserts the exact shell-quoted path with bracketed paste', async () => {
    const { control, sendPaste } = mockFileControl("/tmp/Alice's $repo", [{ name: 'demo.txt', file: true }]);
    render(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} />);
    const insert = await screen.findByRole('button', { name: 'Insert path demo.txt' });
    await act(async () => {
      fireEvent.click(insert);
    });
    expect(sendPaste).toHaveBeenCalledExactlyOnceWith('s:1', 'b:1', "'/tmp/Alice'\\''s $repo/demo.txt'");
  });

  it.each([
    ['Hello Rex 👋', 'Hello Rex 👋'],
    ['header\x00content', 'Binary file — download to view'],
  ])('previews text and recognizes binary data (%j)', async (content, expected) => {
    const { control, downloadBegin } = mockFileControl('/tmp', [{ name: 'demo.txt', file: { size: 20 } }]);
    const download = vi.spyOn(bytesTransfer, 'downloadRexFile').mockResolvedValue(new Blob([content]));
    const onClose = vi.fn();
    render(<FileExplorerDrawer {...drawerProps} control={control} onClose={onClose} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview demo.txt' }));
    const panel = screen.getByTestId('file-preview-panel');
    expect(await within(panel).findByText(expected)).toBeInTheDocument();
    expect(downloadBegin).toHaveBeenCalledExactlyOnceWith('s:1', 'b:1', expect.stringMatching(/^download:/), '/tmp/demo.txt');
    expect(download).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ticket: 'ticket', wsUrl: expect.stringContaining('/api/hosts/host-arm/data'), maxBytes: 256 * 1024,
    }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('file-preview-panel')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not transfer previews over the size limit reported by the server', async () => {
    const { control, downloadBegin } = mockFileControl('/tmp', [{ name: 'demo.txt', file: true }]);
    downloadBegin.mockResolvedValue({ ticket: 'ticket', size: 256 * 1024 + 1 });
    const download = vi.spyOn(bytesTransfer, 'downloadRexFile');
    render(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview demo.txt' }));
    expect(await screen.findByText(/too large to preview/i)).toBeInTheDocument();
    expect(download).not.toHaveBeenCalled();
  });

  it.each(['directory', 'host'] as const)('discards a preview response after changing %s', async (scope) => {
    const { control } = mockFileControl('/tmp', [{ name: 'src' }, { name: 'demo.txt', file: true }]);
    let resolveDownload!: (blob: Blob) => void;
    const download = vi.spyOn(bytesTransfer, 'downloadRexFile').mockImplementation(() =>
      new Promise((resolve) => { resolveDownload = resolve; }),
    );
    const { rerender } = render(<FileExplorerDrawer {...drawerProps} control={control} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview demo.txt' }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    if (scope === 'directory') {
      fireEvent.click(screen.getByRole('button', { name: 'src' }));
      await waitFor(() => expect(screen.getByLabelText('Remote directory path')).toHaveValue('/tmp/src'));
    } else {
      rerender(<FileExplorerDrawer {...drawerProps} hostId="host-x64" control={control} onClose={vi.fn()} />);
      await screen.findByText('demo.txt');
    }
    expect(download.mock.calls[0][0].signal?.aborted).toBe(true);
    await act(async () => { resolveDownload(new Blob(['stale response'])); });
    expect(screen.queryByTestId('file-preview-panel')).toBeNull();
    expect(screen.queryByText('stale response')).toBeNull();
  });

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

    await screen.findByText('slow-dir');

    // Start slow navigation into /home/dev/slow-dir
    fireEvent.click(screen.getByText('slow-dir'));
    await waitFor(() => expect(listDir).toHaveBeenCalledWith('s:1', 'b:1', '/home/dev/slow-dir'));

    // Navigate quickly to /tmp which resolves first
    const input = screen.getByLabelText('Remote directory path');
    fireEvent.change(input, { target: { value: '/tmp' } });
    fireEvent.submit(input.closest('form')!);
    await screen.findByText('fresh.txt');

    // Now resolve the stale /home/dev/slow-dir response -> must be ignored!
    await act(async () => {
      resolveSlow(listing('/home/dev/slow-dir', [{ name: 'stale.txt', file: { size: 5 } }]));
    });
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
    await act(async () => {
      resolveHost2(listing('/var', [{ name: 'gce.log', file: { size: 1 } }]));
    });
    expect(screen.getByText('gce.log')).toBeInTheDocument();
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

      fireEvent.click(await screen.findByTitle('Download demo.txt'));

      await screen.findByText(/Downloaded demo.txt/i);
      expect(createSpy).toHaveBeenCalledTimes(1);
      // Must NOT revoke synchronously right after click()
      expect(revokeSpy).not.toHaveBeenCalled();

      await waitFor(() => expect(revokeSpy).toHaveBeenCalledWith('blob:mock-url'), { timeout: 2000 });
    } finally {
      vi.restoreAllMocks();
      globalThis.WebSocket = origWs;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
