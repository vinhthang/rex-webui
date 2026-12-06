import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileKeybar } from '../MobileKeybar';
import { AgentInboxDrawer } from '../AgentInboxDrawer';
import { DiagnosticsDrawer } from '../DiagnosticsDrawer';
import { SplitStage } from '../SplitStage';
import { TerminalPane } from '../TerminalPane';
import type { RexControlClient } from '../../protocol/controlClient';
import type { SnapshotWasmCodec } from '../../protocol/snapshotWasm';

const noopWasm: SnapshotWasmCodec = {
  scan: () => ({ status: 'none' }),
};

function makeMockControl(): RexControlClient {
  return {
    terminalWrite: vi.fn().mockResolvedValue({ bytes_written: 0 }),
    dataConnect: vi.fn().mockReturnValue(new Promise(() => {})),
    terminalFormatVt: vi.fn().mockResolvedValue(''),
    terminalProcess: vi.fn().mockResolvedValue({ foreground: { pid: 100, name: 'bash' }, home: '/home/opc' }),
    terminalPorts: vi.fn().mockResolvedValue({ status: 'ok', ports: [] }),
    programResumeRecords: vi.fn().mockResolvedValue({ records: [] }),
    uploadBegin: vi.fn().mockResolvedValue({ ticket: 't', expires_in_ms: 1000 }),
  } as unknown as RexControlClient;
}

describe('MobileKeybar & AgentInboxDrawer', () => {
  it('latches sticky Ctrl modifier and sends structured client.key then releases latch', () => {
    const onKey = vi.fn();
    const onText = vi.fn();
    render(<MobileKeybar onClientKey={onKey} onWrite={onText} onNextPane={vi.fn()} />);

    const ctrlBtn = screen.getByRole('button', { name: /ctrl/i });
    fireEvent.click(ctrlBtn);
    expect(ctrlBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'C' }));
    expect(onKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'key_c', mods: 'ctrl' }));
    expect(ctrlBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('renders cross-host OSC 7501 inbox items and invokes jump handler', () => {
    const onJump = vi.fn();
    render(
      <AgentInboxDrawer
        open={true}
        items={[
          {
            key: 'arm10|block:1',
            host_id: 'arm10',
            host_label: 'arm10',
            session_id: 'session:1',
            block_id: 'block:1',
            state: 'done',
            app: 'pytest',
            msg: 'live code passed',
          },
        ]}
        onClose={vi.fn()}
        onJump={onJump}
      />,
    );

    expect(screen.getByText(/live code passed/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /jump/i }));
    expect(onJump).toHaveBeenCalledWith('arm10', 'session:1', 'block:1');
  });

  it('keeps DiagnosticsDrawer hidden when closed and displays telemetry when open', () => {
    const baseProps = {
      hostId: 'arm10',
      sessionId: 'session:1',
      clientId: 'client:1',
      lastSeq: 42,
      apiRevision: 31,
      ownershipMode: 'owner' as const,
      wasmReady: true,
      events: [{ seq: 42, at: '08:30:00', eventType: 'process_changed', summary: 'bash -> agy' }],
      onClear: vi.fn(),
      onClose: vi.fn(),
    };
    const { rerender } = render(<DiagnosticsDrawer open={false} {...baseProps} />);
    expect(screen.queryByTestId('diagnostics-drawer')).toBeNull();

    rerender(<DiagnosticsDrawer open={true} {...baseProps} />);
    expect(screen.getByTestId('diagnostics-drawer')).toBeInTheDocument();
    expect(screen.getByText(/rev 31/i)).toBeInTheDocument();
    expect(screen.getByText(/bash -> agy/i)).toBeInTheDocument();
  });

  it('renders smart proc·cwd badge, port pill, trusted resume action, and hides redundant OWNER badge', () => {
    const ctrl = makeMockControl();
    const { rerender } = render(
      <TerminalPane
        hostId="arm10"
        sessionId="session:1"
        blockId="block:1"
        label="shell"
        focused={true}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        metadata={{
          foregroundName: 'bash',
          cwd: '/home/opc/github/rex-webui',
          home: '/home/opc',
          ports: [{ port: 8767, protocol: 'tcp' }],
          resumeRecords: [{ program: 'agy', chosen: true, trusted: true, command: ['agy', '--conversation=abc'] }],
        }}
        canStash={true}
        onFocus={vi.fn()}
        onResizeFit={vi.fn()}
        onStashBlock={vi.fn()}
      />,
    );

    expect(screen.getByTestId('pane-proc-cwd')).toHaveTextContent('bash · ~/github/rex-webui');
    expect(screen.getByText(':8767')).toBeInTheDocument();
    expect(screen.queryByText('owner')).toBeNull();

    const resumeBtn = screen.getByTestId('pane-resume-btn');
    expect(resumeBtn).toHaveTextContent(/agy/i);
    fireEvent.click(resumeBtn);
    expect(ctrl.terminalWrite).toHaveBeenCalledWith('session:1', 'block:1', 'agy --conversation=abc\r');

    rerender(
      <TerminalPane
        hostId="arm10"
        sessionId="session:1"
        blockId="block:1"
        label="shell"
        focused={true}
        ownershipMode="observer"
        control={ctrl}
        wasm={noopWasm}
        metadata={{ foregroundName: 'bash', cwd: '/home/opc', home: '/home/opc', ports: [], resumeRecords: [] }}
        canStash={false}
        onFocus={vi.fn()}
        onResizeFit={vi.fn()}
      />,
    );
    expect(screen.getByText('observer')).toBeInTheDocument();
    expect(screen.queryByTestId('pane-stash-btn')).toBeNull();
  });

  it('hides minimized floating layers and disables stash when only one visible block remains', () => {
    const ctrl = makeMockControl();
    const singleWin = {
      window_id: 'win:1',
      label: 'lab',
      focused_block_id: 'block:1',
      layers: [
        {
          layer_id: 'layer:t',
          kind: 'tiled' as const,
          bounds: [0, 0, 1, 1] as [number, number, number, number],
          layout: { rect: [0, 0, 1, 1] as [number, number, number, number], block_id: 'block:1' },
          blocks: [{ block_id: 'block:1', label: 'shell' }],
        },
        {
          layer_id: 'layer:fmin',
          kind: 'floating' as const,
          state: 'minimized' as const,
          bounds: [0.1, 0.1, 0.7, 0.7] as [number, number, number, number],
          layout: { rect: [0, 0, 1, 1] as [number, number, number, number], block_id: 'block:2' },
          blocks: [{ block_id: 'block:2', label: 'hidden-bg' }],
        },
      ],
    };
    const { rerender } = render(
      <SplitStage
        hostId="arm10"
        sessionId="session:1"
        windowView={singleWin}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocusBlock={vi.fn()}
        onResizeFit={vi.fn()}
        onResizeSplit={vi.fn()}
        onCloseBlock={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-pane-block:1')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-pane-block:2')).toBeNull();
    expect(screen.queryByTestId('pane-stash-btn')).toBeNull();

    rerender(
      <SplitStage
        hostId="arm10"
        sessionId="session:1"
        windowView={{
          ...singleWin,
          layers: [
            singleWin.layers[0],
            { ...singleWin.layers[1], state: 'normal' as const },
          ],
        }}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocusBlock={vi.fn()}
        onResizeFit={vi.fn()}
        onResizeSplit={vi.fn()}
        onCloseBlock={vi.fn()}
        onStashBlock={vi.fn()}
      />,
    );
    expect(screen.getByTestId('terminal-pane-block:2')).toBeInTheDocument();
    expect(screen.getAllByTestId('pane-stash-btn')).toHaveLength(2);
  });
});
