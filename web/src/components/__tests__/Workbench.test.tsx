import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WebglAddon } from '@xterm/addon-webgl';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { MobileKeybar } from '../MobileKeybar';
import { AgentInboxDrawer } from '../AgentInboxDrawer';
import { DiagnosticsDrawer } from '../DiagnosticsDrawer';
import { MobileHomeScreen } from '../MobileHomeScreen';
import { SplitStage } from '../SplitStage';
import { TerminalPane } from '../TerminalPane';
import type { RexControlClient } from '../../protocol/controlClient';
import type { SnapshotWasmCodec } from '../../protocol/snapshotWasm';

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: vi.fn(function () {
    return { activate() {}, dispose() {}, onContextLoss() {} };
  }),
}));

const noopWasm: SnapshotWasmCodec = {
  activeAllocs: () => 0,
  scan: () => ({ status: 'not_snapshot' }),
};

function makeMockControl(): RexControlClient {
  return {
    terminalWrite: vi.fn().mockResolvedValue({ bytes_written: 0 }),
    sendClientKey: vi.fn().mockResolvedValue({ handled: true }),
    sendPaste: vi.fn().mockResolvedValue({}),
    dataConnect: vi.fn().mockReturnValue(new Promise(() => {})),
    terminalFormatVt: vi.fn().mockResolvedValue(''),
    terminalProcess: vi.fn().mockResolvedValue({ foreground: { pid: 100, name: 'bash' }, home: '/home/dev' }),
    terminalPorts: vi.fn().mockResolvedValue({ status: 'ok', ports: [] }),
    programResumeRecords: vi.fn().mockResolvedValue({ records: [] }),
    uploadBegin: vi.fn().mockResolvedValue({ ticket: 't', expires_in_ms: 1000 }),
  } as unknown as RexControlClient;
}

function mockSessionFleet(width: number, serverInfo?: { version: string; commit: string; build_time: string }) {
  const sessionsByHost = {
    'host-arm': [{ session_id: 's:main', label: 'main' }, { session_id: 's:study', label: 'study' }],
    'host-x64': [{ session_id: 's:other', label: 'other' }, { session_id: 's:icy', label: 'icy-terrace' }],
  };
  const requests: Array<{ host: string; method: string; sid: string }> = [];
  const connections: FleetSocket[] = [];
  const view = (host: keyof typeof sessionsByHost, sid: string) => ({
    session_id: sid,
    label: sessionsByHost[host].find((session) => session.session_id === sid)?.label,
    windows: [],
    revision: 1,
  });
  class FleetSocket {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    host: keyof typeof sessionsByHost;
    attached = new Set<string>();
    constructor(url: string) {
      this.host = new URL(url).pathname.split('/')[3] as keyof typeof sessionsByHost;
      connections.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        this.emit({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } });
      });
    }
    emit(msg: object) {
      this.onmessage?.({ data: JSON.stringify(msg) });
    }
    send(raw: string) {
      const req = JSON.parse(raw);
      if (req.type !== 'request') return;
      const sid = req.payload.session_id;
      requests.push({ host: this.host, method: req.method, sid });
      const sessions = sessionsByHost[this.host];
      let payload: unknown = {};
      let error: { code: string; message: string } | undefined;
      switch (req.method) {
        case 'session.bootstrap': {
          const session = sessions[0];
          if (session) this.attached.add(session.session_id);
          payload = {
            client_id: 'c:1',
            attach_all: { sessions },
            selected_session: session ? { session, view: view(this.host, session.session_id) } : null,
          };
          break;
        }
        case 'session.attach':
          this.attached.add(sid);
          payload = { view: view(this.host, sid) };
          break;
        case 'session.view':
          payload = view(this.host, sid);
          break;
        case 'session.list':
          payload = { sessions };
          break;
        case 'session.destroy':
          if (!this.attached.has(sid)) {
            error = { code: 'conflict', message: '409 not attached' };
          } else {
            sessionsByHost[this.host] = sessions.filter((s) => s.session_id !== sid);
            this.attached.delete(sid);
            this.destroyed(sid);
          }
          break;
      }
      queueMicrotask(() => this.emit({ type: 'response', id: req.id, payload, error }));
    }
    destroyed(sid: string) {
      this.emit({ type: 'event', payload: { type: 'session_destroyed', payload: { session_id: sid } } });
    }
    close() {
      this.readyState = 3;
    }
  }
  const origWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  vi.stubGlobal('WebSocket', FleetSocket);
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (input === '/api/hosts') {
      return new Response(JSON.stringify({
        hosts: Object.entries(sessionsByHost).map(([id, sessions]) => ({ id, label: id, status: 'online', sessions })),
        attention: [],
      }));
    }
    if (input === '/api/me') return serverInfo ? Response.json(serverInfo) : { ok: false };
    return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')));
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    requests,
    sessionsByHost,
    connections,
    fetchMock,
    restore() {
      vi.unstubAllGlobals();
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      window.history.replaceState({}, '', '/');
    },
  };
}

describe('Batch 1 workbench behavior', () => {
  it('fetches the server build once per mount and shows it in Mobile Home Diagnostics', async () => {
    const buildTime = '2026-12-08T08:00:00Z';
    const fleet = mockSessionFleet(400, { version: '0.6.0', commit: '6dce7f3', build_time: buildTime });
    const { unmount } = render(<StrictMode><App /></StrictMode>);
    try {
      fireEvent.click(screen.getByTestId('diagnostics-toggle'));
      expect(await screen.findByText('0.6.0 · 6dce7f3')).toBeInTheDocument();
      expect(screen.getByText(buildTime)).toHaveAttribute('datetime', buildTime);
      expect(fleet.fetchMock.mock.calls.filter(([url]) => url === '/api/me')).toHaveLength(1);
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it.each([1440, 400])('offers a new window and session deletion for an attached empty session at %ipx', async (width) => {
    const fleet = mockSessionFleet(width);
    if (width === 400) window.history.replaceState({}, '', '#terminal');
    const { unmount } = render(<App />);
    try {
      const empty = await screen.findByTestId('empty-session-state');
      expect(empty).toHaveTextContent('main');
      expect(screen.queryByText('Connecting to Rex host...')).toBeNull();
      const newWindow = within(empty).getByTestId('empty-session-new-window');
      expect(newWindow).toHaveTextContent('+ Open New Window');
      fireEvent.click(newWindow);
      expect(fleet.requests).toContainEqual({ host: 'host-arm', method: 'session.new_window', sid: 's:main' });
      const destroy = within(empty).getByTestId('empty-session-destroy');
      expect(destroy).toHaveTextContent('Delete Session');
      fireEvent.click(destroy);
      await waitFor(() => expect(fleet.requests).toContainEqual({ host: 'host-arm', method: 'session.destroy', sid: 's:main' }));
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it('confirms desktop session deletion, retries after an attachment conflict, and handles the last session', async () => {
    const fleet = mockSessionFleet(1440);
    const { unmount } = render(<App />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Delete session study' }));
      expect(fleet.requests.filter((r) => r.method === 'session.destroy')).toEqual([]);
      fireEvent.click(screen.getByTestId('confirm-delete-session-s:study'));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete session study' })).toBeNull());
      await waitFor(() => expect(fleet.requests.filter((r) => r.sid === 's:study').map((r) => r.method))
        .toEqual(['session.destroy', 'session.attach', 'session.destroy']));
      fireEvent.click(screen.getByRole('button', { name: 'Delete session main' }));
      fireEvent.click(screen.getByTestId('confirm-delete-session-s:main'));
      expect(await screen.findByTestId('no-sessions-state')).toHaveTextContent('+ Create Session');
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it('confirms mobile action sheet deletion, opens the next session, and drops stale Mobile Home rows', async () => {
    const fleet = mockSessionFleet(400);
    const { unmount } = render(<App />);
    try {
      fireEvent.click(await screen.findByTestId('mobile-session-host-arm-main'));
      await waitFor(() => expect(window.location.hash).toBe('#terminal?host=host-arm&session=main'));
      window.history.back();
      await screen.findByTestId('mobile-home-screen');
      expect(window.location.hash).toBe('');
      window.history.forward();
      await screen.findByTestId('mobile-terminal-header');
      fireEvent.click(screen.getByTestId('mobile-more-btn'));
      const sheet = within(screen.getByTestId('mobile-action-sheet'));
      fireEvent.click(sheet.getByRole('button', { name: 'Delete session main' }));
      fireEvent.click(sheet.getByTestId('confirm-delete-session-s:main'));
      await waitFor(() => expect(screen.getByTestId('mobile-terminal-header')).toHaveTextContent('study'));
      expect(fleet.requests).toContainEqual({ host: 'host-arm', method: 'session.attach', sid: 's:study' });
      fireEvent.click(screen.getByTestId('mobile-back-btn'));
      expect(window.location.hash).toBe('');
      expect(screen.queryByTestId('mobile-session-host-arm-main')).toBeNull();
      fireEvent.click(screen.getByTestId('mobile-session-host-arm-study'));
      fireEvent.click(await screen.findByTestId('empty-session-destroy'));
      expect(await screen.findByTestId('no-sessions-state')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-home-screen')).toBeInTheDocument();
      expect(screen.queryByTestId('mobile-session-host-arm-study')).toBeNull();
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it('deletes Mobile Home sessions on another host through a temporary control connection', async () => {
    const fleet = mockSessionFleet(400);
    const { unmount } = render(<App />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Delete session icy-terrace' }));
      fireEvent.click(screen.getByTestId('confirm-delete-session-s:icy'));
      await waitFor(() => expect(screen.queryByTestId('mobile-session-host-x64-icy-terrace')).toBeNull());
      expect(fleet.requests.filter((r) => r.host === 'host-x64').map((r) => r.method))
        .toEqual(['session.attach', 'session.destroy']);
      expect(fleet.connections.find((connection) => connection.host === 'host-x64')?.readyState).toBe(3);
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it('switches away from an active session destroyed by the server', async () => {
    const fleet = mockSessionFleet(1440);
    const { unmount } = render(<App />);
    try {
      expect(await screen.findByTestId('empty-session-state')).toHaveTextContent('main');
      fleet.sessionsByHost['host-arm'].shift();
      act(() => fleet.connections[0].destroyed('s:main'));
      await waitFor(() => expect(screen.getByTestId('empty-session-state')).toHaveTextContent('study'));
      expect(fleet.requests).toContainEqual({ host: 'host-arm', method: 'session.attach', sid: 's:study' });
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it.each([
    ['#host=host-x64&session=icy-terrace', 'host-x64', 'icy-terrace'],
    ['#host=host-x64&session=missing', 'host-x64', 'other'],
    ['#host=missing&session=icy-terrace', 'host-arm', 'main'],
  ])('selects and attaches the route for %s', async (hash, host, label) => {
    const fleet = mockSessionFleet(1440);
    window.history.replaceState({}, '', hash);
    const { unmount } = render(<App />);
    try {
      expect(await screen.findByTestId('empty-session-state')).toHaveTextContent(label);
      expect(fleet.connections[0].host).toBe(host);
      if (label === 'icy-terrace') {
        expect(fleet.requests).toContainEqual({ host, method: 'session.attach', sid: 's:icy' });
      }
      expect(window.location.hash).toBe(`#host=${host}&session=${label}`);
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it('reattaches on same-host and cross-host history navigation', async () => {
    const fleet = mockSessionFleet(1440);
    const { unmount } = render(<App />);
    try {
      expect(await screen.findByTestId('empty-session-state')).toHaveTextContent('main');
      for (const [host, label] of [['host-arm', 'study'], ['host-x64', 'icy-terrace']]) {
        act(() => {
          window.history.replaceState({}, '', `#host=${host}&session=${label}`);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await waitFor(() => expect(screen.getByTestId('empty-session-state')).toHaveTextContent(label));
      }
    } finally {
      unmount();
      fleet.restore();
    }
  });

  it.each(['live VT', 'empty snapshot'] as const)('shows terminal hydration until %s is ready', async (path) => {
    const control = makeMockControl();
    vi.mocked(control.dataConnect).mockResolvedValue({ ticket: 'AAECAwQFBgcICQoLDA0ODw', expires_in_ms: 1000 });
    const wasm = path === 'live VT' ? noopWasm : {
      ...noopWasm,
      scan: () => ({ status: 'complete' as const, snapshotLen: 10, cols: 80, rows: 24, trailing: new Uint8Array() }),
    };
    let socket: DataSocket | undefined;
    class DataSocket {
      onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
      constructor() { socket = this; }
      close() {}
    }
    vi.stubGlobal('WebSocket', DataSocket);
    const { unmount } = render(
      <TerminalPane hostId="host-arm" sessionId="s:main" blockId="b:1" focused
        ownershipMode="observer" control={control} wasm={wasm} compactMobile onFocus={vi.fn()} onResizeFit={vi.fn()} />,
    );
    try {
      expect(screen.getByTestId('pane-hydrating-indicator')).toHaveTextContent('Syncing terminal…');
      await waitFor(() => expect(socket).toBeDefined());
      await act(async () => {
        const welcome = new ArrayBuffer(32);
        new Uint8Array(welcome)[0] = 0x81;
        new DataView(welcome).setBigUint64(24, 1n, true);
        socket?.onmessage?.({ data: welcome });
        const frame = path === 'live VT' ? 'terminal ready' : 'GHOSTSNP00';
        socket?.onmessage?.({ data: new TextEncoder().encode(frame).buffer });
      });
      expect(screen.queryByTestId('pane-hydrating-indicator')).toBeNull();
    } finally {
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])('loads WebGL only outside compact mobile mode (compactMobile=%s)', async (compactMobile) => {
    vi.mocked(WebglAddon).mockClear();
    await act(async () => {
      render(
        <TerminalPane hostId="host-arm" sessionId="s:main" blockId="b:1" focused ownershipMode="owner"
          control={makeMockControl()} wasm={noopWasm} compactMobile={compactMobile} onFocus={vi.fn()} onResizeFit={vi.fn()} />,
      );
    });
    expect(WebglAddon).toHaveBeenCalledTimes(compactMobile ? 0 : 1);
  });
});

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
            key: 'host-arm|block:1',
            host_id: 'host-arm',
            host_label: 'host-arm',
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
    expect(onJump).toHaveBeenCalledWith('host-arm', 'session:1', 'block:1');
  });

  it('keeps DiagnosticsDrawer hidden when closed and displays telemetry when open', () => {
    const baseProps = {
      hostId: 'host-arm',
      sessionId: 'session:1',
      clientId: 'client:1',
      lastSeq: 42,
      apiRevision: 31,
      ownershipMode: 'owner' as const,
      wasmReady: true,
      serverInfo: { version: '0.6.0', commit: '6dce7f3' },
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
    expect(screen.getByText('Build')).toBeInTheDocument();
    expect(screen.getByText('0.6.0 · 6dce7f3')).toBeInTheDocument();
  });

  it('renders smart proc·cwd badge, port pill, trusted resume action, and hides redundant OWNER badge', () => {
    const ctrl = makeMockControl();
    const { rerender } = render(
      <TerminalPane
        hostId="host-arm"
        sessionId="session:1"
        blockId="block:1"
        label="shell"
        focused={true}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        metadata={{
          foregroundName: 'bash',
          cwd: '/home/dev/github/rex-webui',
          home: '/home/dev',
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
        hostId="host-arm"
        sessionId="session:1"
        blockId="block:1"
        label="shell"
        focused={true}
        ownershipMode="observer"
        control={ctrl}
        wasm={noopWasm}
        metadata={{ foregroundName: 'bash', cwd: '/home/dev', home: '/home/dev', ports: [], resumeRecords: [] }}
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
        hostId="host-arm"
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
        hostId="host-arm"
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

  it('renders MobileHomeScreen with fleet hosts, sessions, attention cards, and quick session creation', () => {
    const onOpenSession = vi.fn();
    const onCreateSession = vi.fn();
    render(
      <MobileHomeScreen
        hosts={[
          {
            id: 'host-arm',
            label: 'host-arm',
            arch: 'arm64',
            status: 'online',
            session_count: 1,
            sessions: [{ session_id: 'session:study', label: 'study' }],
          },
          {
            id: 'host-x64',
            label: 'host-x64',
            arch: 'amd64',
            status: 'online',
            session_count: 1,
            sessions: [{ session_id: 'session:icy', label: 'icy-terrace' }],
          },
        ]}
        selectedHostId="host-arm"
        activeSessionId="session:study"
        liveSessions={[{ session_id: 'session:study', label: 'study' }]}
        attention={[
          {
            key: 'host-arm|b1',
            host_id: 'host-arm',
            host_label: 'host-arm',
            session_id: 'session:study',
            block_id: 'block:1',
            state: 'done',
            app: 'agy',
            msg: 'finished build',
          },
        ]}
        unreadAttentionCount={1}
        onOpenSession={onOpenSession}
        onCreateSession={onCreateSession}
        onOpenInbox={vi.fn()}
        onOpenDiagnostics={vi.fn()}
        onJumpAttention={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mobile-home-screen')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-host-host-arm')).toBeInTheDocument();
    expect(screen.getByText('icy-terrace')).toBeInTheDocument();
    expect(screen.getByText(/finished build/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /study/i }));
    expect(onOpenSession).toHaveBeenCalledWith('host-arm', 'session:study');

    const input = screen.getByLabelText(/New session on host-arm/i);
    fireEvent.change(input, { target: { value: 'dev' } });
    fireEvent.click(screen.getByRole('button', { name: /Create on host-arm/i }));
    expect(onCreateSession).toHaveBeenCalledWith('host-arm', 'dev');
  });

  it('supports hybrid Prompt composer, multi-line newlines with bracketed paste, voice dictation, and Raw toggle in MobileKeybar', async () => {
    const onKey = vi.fn();
    const onWrite = vi.fn();
    const onPaste = vi.fn(async () => {});
    const onRawModeChange = vi.fn();

    let recInstance: any = null;
    class MockSpeechRec {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        recInstance = this;
      }
      start = vi.fn();
      stop = vi.fn();
    }
    const origRec = (window as any).webkitSpeechRecognition;
    (window as any).webkitSpeechRecognition = MockSpeechRec;

    try {
      render(
        <MobileKeybar
          onClientKey={onKey}
          onWrite={onWrite}
          onPaste={onPaste}
          onNextPane={vi.fn()}
          rawMode={false}
          onRawModeChange={onRawModeChange}
        />,
      );

      const composer = screen.getByTestId('mobile-composer-input') as HTMLTextAreaElement;
      const sendBtn = screen.getByTestId('mobile-composer-send');
      expect(composer.getAttribute('enterkeyhint')).toBe('enter');

      // Plain Enter must NOT submit so mobile users can insert newlines freely
      fireEvent.change(composer, { target: { value: 'line 1' } });
      fireEvent.keyDown(composer, { key: 'Enter' });
      expect(onWrite).not.toHaveBeenCalled();
      expect(onPaste).not.toHaveBeenCalled();

      // Multi-line submit sends bracketed paste first, then \r
      fireEvent.change(composer, { target: { value: 'line 1\nline 2' } });
      fireEvent.click(sendBtn);
      await vi.waitFor(() => expect(onPaste).toHaveBeenCalledWith('line 1\nline 2'));
      await vi.waitFor(() => expect(onWrite).toHaveBeenCalledWith('\r'));
      expect(composer.value).toBe('');

      // Voice lang toggle EN -> VI and mic dictation appends into composer
      const langBtn = screen.getByTestId('mobile-voice-lang');
      expect(langBtn).toHaveTextContent(/en/i);
      fireEvent.click(langBtn);
      expect(langBtn).toHaveTextContent(/vi/i);

      fireEvent.click(screen.getByTestId('mobile-voice-btn'));
      expect(recInstance).not.toBeNull();
      expect(recInstance.lang).toBe('vi-VN');
      recInstance.onresult({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: 'check git status' } }],
      });
      await vi.waitFor(() => expect(composer.value).toContain('check git status'));

      // Hardware shortcut Ctrl+Enter submits current text
      fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
      await vi.waitFor(() => expect(onWrite).toHaveBeenCalledWith('check git status\r'));

      // Empty click sends bare \r
      fireEvent.click(sendBtn);
      expect(onWrite).toHaveBeenLastCalledWith('\r');

      fireEvent.click(screen.getByTestId('mobile-input-mode-toggle'));
      expect(onRawModeChange).toHaveBeenCalledWith(true);
    } finally {
      (window as any).webkitSpeechRecognition = origRec;
    }
  });

  it('omits duplicate .pane-header chrome when TerminalPane is rendered in compactMobile mode', () => {
    const ctrl = makeMockControl();
    const { container } = render(
      <TerminalPane
        hostId="host-arm"
        sessionId="session:1"
        blockId="block:m1"
        label="shell"
        focused={true}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        metadata={{
          foregroundName: 'bash',
          cwd: '/home/dev',
          home: '/home/dev',
          ports: [],
          resumeRecords: [],
        }}
        compactMobile={true}
        onFocus={vi.fn()}
        onResizeFit={vi.fn()}
      />,
    );

    expect(screen.getByTestId('terminal-pane-block:m1')).toBeInTheDocument();
    expect(container.querySelector('.pane-header')).toBeNull();
    expect(screen.queryByTestId('pane-proc-cwd')).toBeNull();
  });

  it('forwards Shift+Enter and Alt+Enter via client.key without leaking CR, and routes multi-line paste via sendPaste', () => {
    const ctrl = makeMockControl();
    const { container } = render(
      <TerminalPane
        hostId="host-arm"
        sessionId="session:1"
        blockId="block:1"
        label="shell"
        focused={true}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocus={vi.fn()}
        onResizeFit={vi.fn()}
      />,
    );

    const textarea = container.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null;
    expect(textarea).not.toBeNull();

    fireEvent.keyDown(textarea!, { key: 'Enter', code: 'Enter', shiftKey: true });
    expect(ctrl.sendClientKey).toHaveBeenCalledWith(
      'session:1',
      'block:1',
      expect.objectContaining({ key: 'enter', mods: 'shift', action: 'press' }),
    );

    fireEvent.keyDown(textarea!, { key: 'Enter', code: 'Enter', altKey: true });
    expect(ctrl.sendClientKey).toHaveBeenCalledWith(
      'session:1',
      'block:1',
      expect.objectContaining({ key: 'enter', mods: 'alt', action: 'press' }),
    );
    expect(ctrl.terminalWrite).not.toHaveBeenCalled();

    const mount = container.querySelector('.xterm-mount') as HTMLDivElement | null;
    expect(mount).not.toBeNull();
    const pasteEv = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEv, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? 'first line\r\nsecond line' : '') },
    });
    mount!.dispatchEvent(pasteEv);
    expect(pasteEv.defaultPrevented).toBe(true);
    expect(ctrl.sendPaste).toHaveBeenCalledWith('session:1', 'block:1', 'first line\nsecond line');
  });

  it('inserts newline at cursor via composer-newline-btn and supports Desktop mode Enter-to-send / Shift+Enter newline', async () => {
    const onKey = vi.fn();
    const onWrite = vi.fn();
    const onPaste = vi.fn(async () => {});
    const onClose = vi.fn();

    const { rerender } = render(
      <MobileKeybar onClientKey={onKey} onWrite={onWrite} onPaste={onPaste} onNextPane={vi.fn()} />,
    );

    const composer = screen.getByTestId('mobile-composer-input') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'first' } });
    fireEvent.click(screen.getByTestId('composer-newline-btn'));
    expect(composer.value).toBe('first\n');
    expect(onWrite).not.toHaveBeenCalled();
    expect(onPaste).not.toHaveBeenCalled();

    fireEvent.change(composer, { target: { value: 'line 1\nline 2' } });
    fireEvent.click(screen.getByTestId('mobile-composer-send'));
    await vi.waitFor(() => expect(onPaste).toHaveBeenCalledWith('line 1\nline 2'));
    await vi.waitFor(() => expect(onWrite).toHaveBeenCalledWith('\r'));

    onWrite.mockClear();
    onPaste.mockClear();
    rerender(
      <MobileKeybar
        onClientKey={onKey}
        onWrite={onWrite}
        onPaste={onPaste}
        onNextPane={vi.fn()}
        desktopMode={true}
        onClose={onClose}
      />,
    );

    const desktopComposer = screen.getByTestId('mobile-composer-input') as HTMLTextAreaElement;
    fireEvent.change(desktopComposer, { target: { value: 'hello' } });
    fireEvent.keyDown(desktopComposer, { key: 'Enter', shiftKey: true });
    expect(onWrite).not.toHaveBeenCalled();
    expect(onPaste).not.toHaveBeenCalled();

    fireEvent.keyDown(desktopComposer, { key: 'Enter', shiftKey: false });
    await vi.waitFor(() => expect(onWrite).toHaveBeenCalledWith('hello\r'));

    fireEvent.click(screen.getByTestId('composer-close-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('toggles floating multi-line + voice composer from Desktop topbar and closes cleanly', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm'));
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;

    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
    window.history.replaceState({}, '', '/');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/ghostsnp.wasm')) {
        return {
          ok: true,
          arrayBuffer: async () => wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
        } as unknown as Response;
      }
      if (url === '/api/hosts') {
        return {
          ok: true,
          json: async () => ({
            hosts: [
              { id: 'host-arm', label: 'host-arm', arch: 'arm64', status: 'online', session_count: 1, sessions: [{ session_id: 'session:study', label: 'study' }] },
            ],
            attention: [],
          }),
        } as unknown as Response;
      }
      return { ok: false } as Response;
    }) as unknown as typeof fetch;

    const studyView = {
      revision: 1,
      session_id: 'session:study',
      label: 'study',
      active_window_id: 'win:1',
      windows: [
        {
          window_id: 'win:1',
          label: 'lab',
          focused_block_id: 'block:1',
          layers: [
            {
              layer_id: 'layer:1',
              kind: 'tiled',
              bounds: [0, 0, 1, 1],
              layout: { rect: [0, 0, 1, 1], block_id: 'block:1' },
              blocks: [{ block_id: 'block:1', label: 'shell' }],
            },
          ],
        },
      ],
    };

    class DesktopMockWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor(public url: string) {
        queueMicrotask(() => this.onopen?.());
      }
      send(raw: string) {
        if (!this.url.endsWith('/control')) return;
        const msg = JSON.parse(raw);
        if (msg.type === 'hello') {
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) }));
          return;
        }
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: 'session:study', label: 'study' }] },
                  selected_session: { session: { session_id: 'session:study', label: 'study' }, view: studyView },
                },
              }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 2, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = DesktopMockWs as unknown as typeof WebSocket;

    try {
      const { container } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('desktop-composer-toggle')).toBeInTheDocument());
      expect(screen.queryByTestId('mobile-composer-input')).toBeNull();

      fireEvent.click(screen.getByTestId('desktop-composer-toggle'));
      await vi.waitFor(() => expect(screen.getByTestId('mobile-composer-input')).toBeInTheDocument());
      expect(container.querySelector('.desktop-floating-dock')).not.toBeNull();

      fireEvent.click(screen.getByTestId('composer-close-btn'));
      await vi.waitFor(() => expect(screen.queryByTestId('mobile-composer-input')).toBeNull());
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: origHeight });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('drives App mobile Home -> full-bleed Terminal -> keyboard-open visualViewport resize -> Home Back flow', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm'));
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    const origVv = window.visualViewport;

    const vvListeners = new Map<string, Set<() => void>>();
    const mockVv = {
      height: 844,
      offsetTop: 0,
      addEventListener: (ev: string, fn: () => void) => {
        if (!vvListeners.has(ev)) vvListeners.set(ev, new Set());
        vvListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        vvListeners.get(ev)?.delete(fn);
      },
    };

    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: mockVv });
    window.history.replaceState({}, '', '/');

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/ghostsnp.wasm')) {
        return {
          ok: true,
          arrayBuffer: async () => wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
        } as unknown as Response;
      }
      if (url === '/api/hosts') {
        return {
          ok: true,
          json: async () => ({
            hosts: [
              { id: 'host-arm', label: 'host-arm', arch: 'arm64', status: 'online', session_count: 1, sessions: [{ session_id: 'session:study', label: 'study' }] },
              { id: 'host-x64', label: 'host-x64', arch: 'amd64', status: 'online', session_count: 1, sessions: [{ session_id: 'session:icy', label: 'icy-terrace' }] },
            ],
            attention: [],
          }),
        } as unknown as Response;
      }
      return { ok: false } as Response;
    }) as unknown as typeof fetch;

    const studyView = {
      revision: 1,
      session_id: 'session:study',
      label: 'study',
      active_window_id: 'win:1',
      windows: [
        {
          window_id: 'win:1',
          label: 'lab',
          focused_block_id: 'block:1',
          layers: [
            {
              layer_id: 'layer:1',
              kind: 'tiled',
              bounds: [0, 0, 1, 1],
              layout: { rect: [0, 0, 1, 1], block_id: 'block:1' },
              blocks: [{ block_id: 'block:1', label: 'shell' }],
            },
          ],
        },
      ],
    };

    class MockControlWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor(public url: string, public protocols?: string | string[]) {
        queueMicrotask(() => this.onopen?.());
      }
      send(raw: string) {
        if (!this.url.endsWith('/control')) return;
        const msg = JSON.parse(raw);
        if (msg.type === 'hello') {
          queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) }));
          return;
        }
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: 'session:study', label: 'study' }] },
                  selected_session: { session: { session_id: 'session:study', label: 'study' }, view: studyView },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.attach') {
          queueMicrotask(() =>
            this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 2, payload: { view: studyView } }) }),
          );
          return;
        }
        if (msg.method === 'com.superlogical.terminal.format' && msg.payload?.args?.format === 'text') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 3,
                payload: { content: 'LONG_HISTORY_LINE_1\nLONG_HISTORY_LINE_99\n> ready', eof: true },
              }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 3, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = MockControlWs as unknown as typeof WebSocket;

    try {
      const { container } = render(<App />);

      await vi.waitFor(() => expect(screen.getByTestId('mobile-host-host-arm')).toBeInTheDocument());
      expect(screen.getByTestId('mobile-home-screen')).toBeInTheDocument();
      expect(screen.getByTestId('mobile-host-host-x64')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('mobile-session-host-arm-study'));
      await vi.waitFor(() => {
        expect(screen.getByTestId('mobile-terminal-header')).toBeInTheDocument();
        expect(screen.getByTestId('mobile-composer-input')).toBeInTheDocument();
        expect(screen.getByTestId('mobile-composer-send')).toBeInTheDocument();
      });
      expect(container.querySelector('.pane-header')).toBeNull();
      expect(container.querySelector('.window-tabs')).toBeNull();

      mockVv.height = 430;
      for (const fn of vvListeners.get('resize') ?? []) fn();
      await vi.waitFor(() => {
        expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('430px');
        expect(document.documentElement.dataset.keyboardOpen).toBe('true');
      });

      // Toggle Reader view to navigate unwrapped long output while composer stays mounted
      fireEvent.click(screen.getByTestId('mobile-reader-toggle'));
      await vi.waitFor(() =>
        expect(screen.getByTestId('mobile-reader-view')).toHaveTextContent('LONG_HISTORY_LINE_1'),
      );
      expect(screen.getByTestId('mobile-composer-input')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('mobile-back-btn'));
      await vi.waitFor(() => expect(screen.getByTestId('mobile-home-screen')).toBeInTheDocument());
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: origHeight });
      Object.defineProperty(window, 'visualViewport', { configurable: true, writable: true, value: origVv });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('uses latest onResizeFit via ref on ResizeObserver and cancels mount rAF on unmount', () => {
    const origRO = globalThis.ResizeObserver;
    const origRAF = globalThis.requestAnimationFrame;
    const origCAF = globalThis.cancelAnimationFrame;

    let roCallback: ResizeObserverCallback | null = null;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    let nextId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextId++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      const ctrl = makeMockControl();
      const fnEarly = vi.fn();
      const { unmount: unmountEarly } = render(
        <TerminalPane
          hostId="host-arm"
          sessionId="session:1"
          blockId="block:raf"
          focused={true}
          ownershipMode="owner"
          control={ctrl}
          wasm={noopWasm}
          onFocus={vi.fn()}
          onResizeFit={fnEarly}
        />,
      );
      fnEarly.mockClear();
      unmountEarly();
      for (const cb of Array.from(rafQueue.values())) cb(0);
      expect(fnEarly).not.toHaveBeenCalled();

      rafQueue.clear();
      const fn1 = vi.fn();
      const fn2 = vi.fn();
      const { rerender, unmount } = render(
        <TerminalPane
          hostId="host-arm"
          sessionId="session:1"
          blockId="block:ro"
          focused={true}
          ownershipMode="owner"
          control={ctrl}
          wasm={noopWasm}
          onFocus={vi.fn()}
          onResizeFit={fn1}
        />,
      );
      for (const cb of Array.from(rafQueue.values())) cb(0);
      fn1.mockClear();

      rerender(
        <TerminalPane
          hostId="host-arm"
          sessionId="session:1"
          blockId="block:ro"
          focused={true}
          ownershipMode="owner"
          control={ctrl}
          wasm={noopWasm}
          onFocus={vi.fn()}
          onResizeFit={fn2}
        />,
      );
      roCallback?.([], {} as ResizeObserver);
      expect(fn2).toHaveBeenCalled();
      expect(fn1).not.toHaveBeenCalled();
      unmount();
    } finally {
      globalThis.ResizeObserver = origRO;
      globalThis.requestAnimationFrame = origRAF;
      globalThis.cancelAnimationFrame = origCAF;
    }
  });

  it('throttles split divider pointermove to animation frames and cleans up on pointercancel or unmount', () => {
    const origRAF = globalThis.requestAnimationFrame;
    const origCAF = globalThis.cancelAnimationFrame;
    let nextId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextId++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      const ctrl = makeMockControl();
      const onResizeSplit = vi.fn();
      const splitWin = {
        window_id: 'win:1',
        label: 'lab',
        focused_block_id: 'block:1',
        layers: [
          {
            layer_id: 'layer:t',
            kind: 'tiled' as const,
            bounds: [0, 0, 1, 1] as [number, number, number, number],
            layout: {
              rect: [0, 0, 1, 1] as [number, number, number, number],
              split: {
                direction: 'horizontal' as const,
                ratio: 0.5,
                before: { rect: [0, 0, 0.5, 1] as [number, number, number, number], block_id: 'block:1' },
                after: { rect: [0.5, 0, 0.5, 1] as [number, number, number, number], block_id: 'block:2' },
              },
            },
            blocks: [{ block_id: 'block:1' }, { block_id: 'block:2' }],
          },
        ],
      };

      const { unmount } = render(
        <SplitStage
          hostId="host-arm"
          sessionId="session:1"
          windowView={splitWin}
          ownershipMode="owner"
          control={ctrl}
          wasm={noopWasm}
          onFocusBlock={vi.fn()}
          onResizeFit={vi.fn()}
          onResizeSplit={onResizeSplit}
          onCloseBlock={vi.fn()}
        />,
      );

      const sep = screen.getByRole('separator');
      fireEvent.pointerDown(sep, { clientX: 500, clientY: 100 });
      for (let i = 0; i < 5; i++) {
        fireEvent(window, new MouseEvent('pointermove', { clientX: 400 + i * 10, clientY: 100 }));
      }
      for (const cb of Array.from(rafQueue.values())) {
        rafQueue.clear();
        cb(0);
      }
      expect(onResizeSplit).toHaveBeenCalledTimes(1);

      // pointercancel must stop dragging
      fireEvent(window, new Event('pointercancel'));
      onResizeSplit.mockClear();
      fireEvent(window, new MouseEvent('pointermove', { clientX: 300, clientY: 100 }));
      for (const cb of Array.from(rafQueue.values())) cb(0);
      expect(onResizeSplit).not.toHaveBeenCalled();

      // unmount mid-drag must detach listeners and cancel pending rAF
      fireEvent.pointerDown(sep, { clientX: 500, clientY: 100 });
      fireEvent(window, new MouseEvent('pointermove', { clientX: 420, clientY: 100 }));
      unmount();
      fireEvent(window, new MouseEvent('pointermove', { clientX: 350, clientY: 100 }));
      for (const cb of Array.from(rafQueue.values())) cb(0);
      expect(onResizeSplit).not.toHaveBeenCalled();
    } finally {
      globalThis.requestAnimationFrame = origRAF;
      globalThis.cancelAnimationFrame = origCAF;
    }
  });

  it('preserves TerminalPane mount across zoom toggle without re-running dataConnect', () => {
    const ctrl = makeMockControl();
    const baseWin = {
      window_id: 'win:1',
      label: 'lab',
      focused_block_id: 'block:1',
      layers: [
        {
          layer_id: 'layer:t',
          kind: 'tiled' as const,
          bounds: [0, 0, 1, 1] as [number, number, number, number],
          layout: {
            rect: [0, 0, 1, 1] as [number, number, number, number],
            split: {
              direction: 'horizontal' as const,
              ratio: 0.5,
              before: { rect: [0, 0, 0.5, 1] as [number, number, number, number], block_id: 'block:1' },
              after: { rect: [0.5, 0, 0.5, 1] as [number, number, number, number], block_id: 'block:2' },
            },
          },
          blocks: [{ block_id: 'block:1' }, { block_id: 'block:2' }],
        },
      ],
    };

    const { rerender, unmount } = render(
      <SplitStage
        hostId="host-arm"
        sessionId="session:1"
        windowView={baseWin}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocusBlock={vi.fn()}
        onResizeFit={vi.fn()}
        onResizeSplit={vi.fn()}
        onCloseBlock={vi.fn()}
      />,
    );
    expect(ctrl.dataConnect).toHaveBeenCalledTimes(2);

    rerender(
      <SplitStage
        hostId="host-arm"
        sessionId="session:1"
        windowView={{ ...baseWin, zoomed_block_id: 'block:1' }}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocusBlock={vi.fn()}
        onResizeFit={vi.fn()}
        onResizeSplit={vi.fn()}
        onCloseBlock={vi.fn()}
      />,
    );
    expect(screen.getByTestId('terminal-pane-block:1')).toBeVisible();
    expect(screen.getByTestId('terminal-pane-block:2')).not.toBeVisible();
    expect(ctrl.dataConnect).toHaveBeenCalledTimes(2);

    rerender(
      <SplitStage
        hostId="host-arm"
        sessionId="session:1"
        windowView={baseWin}
        ownershipMode="owner"
        control={ctrl}
        wasm={noopWasm}
        onFocusBlock={vi.fn()}
        onResizeFit={vi.fn()}
        onResizeSplit={vi.fn()}
        onCloseBlock={vi.fn()}
      />,
    );
    expect(ctrl.dataConnect).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('surfaces rejected layout RPCs in errorBanner and prunes localAttention on block_closed and session_destroyed', async () => {
    const origWidth = window.innerWidth;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/hosts')) {
        return new Response(
          JSON.stringify({
            hosts: [{ id: 'host-arm', label: 'host-arm', status: 'online', session_count: 1, sessions: [{ session_id: 'session:1', label: 'main' }] }],
            attention: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')), { status: 200 });
    }) as unknown as typeof fetch;

    const view1 = {
      revision: 1,
      session_id: 'session:1',
      label: 'main',
      active_window_id: 'win:1',
      windows: [
        {
          window_id: 'win:1',
          label: 'w1',
          focused_block_id: 'block:1',
          layers: [
            {
              layer_id: 'layer:t',
              kind: 'tiled',
              bounds: [0, 0, 1, 1],
              layout: {
                rect: [0, 0, 1, 1],
                split: {
                  direction: 'horizontal',
                  ratio: 0.5,
                  before: { rect: [0, 0, 0.5, 1], block_id: 'block:1' },
                  after: { rect: [0.5, 0, 0.5, 1], block_id: 'block:2' },
                },
              },
              blocks: [{ block_id: 'block:1' }, { block_id: 'block:2' }],
            },
          ],
        },
      ],
    };

    let activeWs: MockAppWs | null = null;
    class MockAppWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor(_url: string, _proto: string) {
        activeWs = this;
        queueMicrotask(() => {
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) });
        });
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: 'session:1', label: 'main' }] },
                  selected_session: { session: { session_id: 'session:1', label: 'main' }, view: view1 },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.new_split') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 2,
                error: { code: 'limit_reached', message: 'quota exceeded' },
              }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 3, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = MockAppWs as unknown as typeof WebSocket;

    try {
      const { container, unmount } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-block:1')).toBeInTheDocument());

      // Trigger rejected split -> must populate error-banner without unhandled rejection
      fireEvent.click(screen.getByTitle('Split horizontal'));
      await vi.waitFor(() => {
        const banner = container.querySelector('.error-banner');
        expect(banner).not.toBeNull();
        expect(banner?.textContent).toMatch(/quota exceeded/i);
      });

      // Emit OSC 7501 attention on block:2, then close block:2 -> attention must be pruned
      activeWs?.onmessage?.({
        data: JSON.stringify({
          type: 'event',
          seq: 10,
          payload: {
            type: 'session_event',
            payload: {
              session_id: 'session:1',
              event: {
                type: 'block_event',
                payload: {
                  block_id: 'block:2',
                  name: 'program_status_changed',
                  payload: { id: 'r2', record: { state: 'done', app: 'bash', msg: 'stale-block-alert' } },
                },
              },
            },
          },
        }),
      });
      await vi.waitFor(() => expect(screen.getByTestId('inbox-toggle')).toHaveTextContent('1'));

      activeWs?.onmessage?.({
        data: JSON.stringify({
          type: 'event',
          seq: 11,
          payload: {
            type: 'session_event',
            payload: {
              session_id: 'session:1',
              event: { type: 'block_closed', payload: { block_id: 'block:2' } },
            },
          },
        }),
      });
      await vi.waitFor(() => expect(screen.getByTestId('inbox-toggle').querySelector('.badge')).toBeNull());

      // Emit attention on block:1, then destroy session:1 -> attention must be pruned
      activeWs?.onmessage?.({
        data: JSON.stringify({
          type: 'event',
          seq: 12,
          payload: {
            type: 'session_event',
            payload: {
              session_id: 'session:1',
              event: {
                type: 'block_event',
                payload: {
                  block_id: 'block:1',
                  name: 'program_status_changed',
                  payload: { id: 'r1', record: { state: 'done', app: 'bash', msg: 'session-alert' } },
                },
              },
            },
          },
        }),
      });
      await vi.waitFor(() => expect(screen.getByTestId('inbox-toggle')).toHaveTextContent('1'));

      activeWs?.onmessage?.({
        data: JSON.stringify({
          type: 'event',
          seq: 13,
          payload: { type: 'session_destroyed', payload: { session_id: 'session:1' } },
        }),
      });
      await vi.waitFor(() => expect(screen.getByTestId('inbox-toggle').querySelector('.badge')).toBeNull());
      unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('characterizes desktop host switching, session creation, window tab rename, ownership toggle, and cross-host inbox jump', async () => {
    const origWidth = window.innerWidth;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/hosts')) {
        return new Response(
          JSON.stringify({
            hosts: [
              { id: 'host-arm', label: 'host-arm', status: 'online', session_count: 1, sessions: [{ session_id: 's:arm', label: 'arm-main' }] },
              { id: 'host-x64', label: 'host-x64', status: 'online', session_count: 1, sessions: [{ session_id: 's:gce', label: 'gce-main' }] },
            ],
            attention: [
              {
                key: 'host-arm|b:arm|r1',
                host_id: 'host-arm',
                host_label: 'host-arm',
                session_id: 's:arm',
                block_id: 'b:arm',
                state: 'done',
                app: 'pytest',
                msg: 'host-arm tests done',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')), { status: 200 });
    }) as unknown as typeof fetch;

    const makeView = (sid: string, bid: string, winLabel = 'w1') => ({
      revision: 1,
      session_id: sid,
      label: sid === 's:arm' ? 'arm-main' : 'gce-main',
      active_window_id: 'win:1',
      windows: [
        {
          window_id: 'win:1',
          label: winLabel,
          focused_block_id: bid,
          layers: [
            {
              layer_id: 'layer:t',
              kind: 'tiled',
              bounds: [0, 0, 1, 1],
              layout: { rect: [0, 0, 1, 1], block_id: bid },
              blocks: [{ block_id: bid }],
            },
          ],
        },
      ],
    });

    const rpcCalls: Array<{ url: string; method: string; payload: any }> = [];
    let gceRenamedLabel = 'gce-win';

    class MockDesktopWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      url: string;
      constructor(url: string) {
        this.url = url;
        queueMicrotask(() => {
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) });
        });
      }
      send(raw: string) {
        const msg = JSON.parse(raw);
        rpcCalls.push({ url: this.url, method: msg.method, payload: msg.payload });
        const isGce = this.url.includes('/host-x64/');
        if (msg.method === 'session.bootstrap') {
          const sid = isGce ? 's:gce' : 's:arm';
          const bid = isGce ? 'b:gce' : 'b:arm';
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: sid, label: isGce ? 'gce-main' : 'arm-main' }] },
                  selected_session: { session: { session_id: sid, label: isGce ? 'gce-main' : 'arm-main' }, view: makeView(sid, bid, isGce ? gceRenamedLabel : 'arm-win') },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.create') {
          queueMicrotask(() =>
            this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 2, payload: { session_id: 's:created', label: msg.payload?.label } }) }),
          );
          return;
        }
        if (msg.method === 'session.list') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 2,
                payload: { sessions: [{ session_id: 's:gce', label: 'gce-main' }, { session_id: 's:created', label: 'deploy' }] },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.set_window_label') {
          gceRenamedLabel = msg.payload?.label || gceRenamedLabel;
        }
        if (msg.method === 'session.attach' || msg.method === 'session.view') {
          const sid = msg.payload?.session_id || (isGce ? 's:gce' : 's:arm');
          const bid = sid === 's:created' ? 'b:created' : isGce ? 'b:gce' : 'b:arm';
          const view = makeView(sid, bid, isGce ? gceRenamedLabel : 'arm-win');
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 3,
                payload: msg.method === 'session.attach' ? { view } : view,
              }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 4, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = MockDesktopWs as unknown as typeof WebSocket;

    try {
      const { unmount } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:arm')).toBeInTheDocument());
      expect(screen.getByTestId('active-host-badge')).toHaveTextContent('host-arm');

      // 1. Toggle View-Only ownership
      const ownerBtn = screen.getByTestId('ownership-toggle');
      expect(ownerBtn).toHaveTextContent('Owner');
      fireEvent.click(ownerBtn);
      expect(ownerBtn).toHaveTextContent('View-Only');
      fireEvent.click(ownerBtn);
      expect(ownerBtn).toHaveTextContent('Owner');

      // 2. Switch to host-x64 host
      fireEvent.click(screen.getByTestId('host-item-host-x64'));
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:gce')).toBeInTheDocument());
      expect(screen.getByTestId('active-host-badge')).toHaveTextContent('host-x64');

      // 3. Inline rename window tab
      fireEvent.doubleClick(screen.getByRole('button', { name: 'gce-win' }));
      const renameInput = screen.getByDisplayValue('gce-win');
      fireEvent.change(renameInput, { target: { value: 'ops-tab' } });
      fireEvent.keyDown(renameInput, { key: 'Enter' });
      await vi.waitFor(() => expect(screen.getByRole('button', { name: 'ops-tab' })).toBeInTheDocument());

      // 4. Create new session on host-x64
      fireEvent.click(screen.getByTestId('new-session-btn'));
      const sessInput = screen.getByLabelText('New session label');
      fireEvent.change(sessInput, { target: { value: 'deploy' } });
      fireEvent.submit(sessInput.closest('form')!);
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:created')).toBeInTheDocument());

      // 5. Cross-host jump from Inbox back to host-arm
      fireEvent.click(screen.getByTestId('inbox-toggle'));
      expect(screen.getByText(/host-arm tests done/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /jump/i }));
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:arm')).toBeInTheDocument());
      expect(rpcCalls.some((c) => c.url.includes('/host-arm/') && c.method === 'session.focus_block' && c.payload?.block_id === 'b:arm')).toBe(true);
      unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('bootstraps session and re-claims block ownership when initial /control handshake fails and auto-retry succeeds', async () => {
    const origWidth = window.innerWidth;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/hosts')) {
        return new Response(
          JSON.stringify({
            hosts: [{ id: 'host-arm', label: 'host-arm', status: 'online', session_count: 1, sessions: [{ session_id: 's:retry', label: 'main' }] }],
            attention: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')), { status: 200 });
    }) as unknown as typeof fetch;

    let ctrlAttempt = 0;
    const ownCalls: string[][] = [];

    class RetryDesktopWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      url: string;
      constructor(url: string) {
        this.url = url;
        if (url.endsWith('/control')) {
          ctrlAttempt++;
          const attempt = ctrlAttempt;
          queueMicrotask(() => {
            if (attempt === 1) {
              this.readyState = 3;
              this.onclose?.({ code: 1006, reason: 'initial drop' });
              return;
            }
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:retry' } }) });
          });
        } else {
          queueMicrotask(() => this.onopen?.());
        }
      }
      send(raw: string) {
        if (typeof raw !== 'string') return;
        const msg = JSON.parse(raw);
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:retry',
                  attach_all: { sessions: [{ session_id: 's:retry', label: 'main' }] },
                  selected_session: {
                    session: { session_id: 's:retry', label: 'main' },
                    view: {
                      revision: 1,
                      session_id: 's:retry',
                      label: 'main',
                      active_window_id: 'win:1',
                      windows: [
                        {
                          window_id: 'win:1',
                          label: 'w1',
                          focused_block_id: 'b:retry',
                          layers: [{ layer_id: 'l:1', kind: 'tiled', bounds: [0, 0, 1, 1], layout: { rect: [0, 0, 1, 1], block_id: 'b:retry' }, blocks: [{ block_id: 'b:retry' }] }],
                        },
                      ],
                    },
                  },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.own_block') {
          ownCalls.push(msg.payload?.block_ids ?? []);
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 2, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = RetryDesktopWs as unknown as typeof WebSocket;

    try {
      const { unmount } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:retry')).toBeInTheDocument(), { timeout: 2500 });
      expect(screen.getByTestId('active-host-badge')).toHaveTextContent('host-arm · open');
      await vi.waitFor(() => expect(ownCalls.length).toBeGreaterThanOrEqual(1));
      unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('surfaces Switch session RPC errors in errorBanner when interactive switchSession fails', async () => {
    const origWidth = window.innerWidth;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/hosts')) {
        return new Response(
          JSON.stringify({
            hosts: [{ id: 'host-arm', label: 'host-arm', status: 'online', session_count: 2, sessions: [{ session_id: 's:1', label: 'main' }, { session_id: 's:stale', label: 'gone' }] }],
            attention: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')), { status: 200 });
    }) as unknown as typeof fetch;

    class StaleSwitchWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor(url: string) {
        queueMicrotask(() => {
          this.onopen?.();
          if (url.endsWith('/control')) {
            this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) });
          }
        });
      }
      send(raw: string) {
        if (typeof raw !== 'string') return;
        const msg = JSON.parse(raw);
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: 's:1', label: 'main' }, { session_id: 's:stale', label: 'gone' }] },
                  selected_session: {
                    session: { session_id: 's:1', label: 'main' },
                    view: {
                      revision: 1,
                      session_id: 's:1',
                      label: 'main',
                      active_window_id: 'win:1',
                      windows: [{ window_id: 'win:1', label: 'w1', focused_block_id: 'b:1', layers: [{ layer_id: 'l:1', kind: 'tiled', bounds: [0, 0, 1, 1], layout: { rect: [0, 0, 1, 1], block_id: 'b:1' }, blocks: [{ block_id: 'b:1' }] }] }],
                    },
                  },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.attach' && msg.payload?.session_id === 's:stale') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 2,
                error: { code: 'not_found', message: 'session gone' },
              }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 3, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = StaleSwitchWs as unknown as typeof WebSocket;

    try {
      const { container, unmount } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('terminal-pane-b:1')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('session-item-gone'));
      await vi.waitFor(() => {
        expect(container.querySelector('.error-banner')?.textContent).toMatch(/Switch session: not_found: session gone/i);
      });
      unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });

  it('auto-refreshes mobile reader scrollback when cycling panes while reader view is open', async () => {
    const origWidth = window.innerWidth;
    const origFetch = globalThis.fetch;
    const origWs = globalThis.WebSocket;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    window.location.hash = '';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/hosts')) {
        return new Response(
          JSON.stringify({
            hosts: [{ id: 'host-arm', label: 'host-arm', status: 'online', session_count: 1, sessions: [{ session_id: 's:1', label: 'study' }] }],
            attention: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(readFileSync(resolve(process.cwd(), 'public/ghostsnp.wasm')), { status: 200 });
    }) as unknown as typeof fetch;

    let focusedBid = 'b:1';
    const makeTwoPaneView = () => ({
      revision: 1,
      session_id: 's:1',
      label: 'study',
      active_window_id: 'win:1',
      windows: [
        {
          window_id: 'win:1',
          label: 'w1',
          focused_block_id: focusedBid,
          layers: [
            {
              layer_id: 'l:1',
              kind: 'tiled',
              bounds: [0, 0, 1, 1],
              layout: {
                rect: [0, 0, 1, 1],
                split: {
                  split_id: 'sp:1',
                  direction: 'horizontal',
                  ratio: 0.5,
                  before: { rect: [0, 0, 0.5, 1], block_id: 'b:1' },
                  after: { rect: [0.5, 0, 0.5, 1], block_id: 'b:2' },
                },
              },
              blocks: [{ block_id: 'b:1' }, { block_id: 'b:2' }],
            },
          ],
        },
      ],
    });

    class MobileReaderWs {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      constructor(url: string) {
        queueMicrotask(() => {
          this.onopen?.();
          if (url.endsWith('/control')) {
            this.onmessage?.({ data: JSON.stringify({ type: 'welcome', api_revision: 31, client: { client_id: 'c:1' } }) });
          }
        });
      }
      send(raw: string) {
        if (typeof raw !== 'string') return;
        const msg = JSON.parse(raw);
        if (msg.method === 'session.bootstrap') {
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({
                type: 'response',
                id: msg.id,
                seq: 1,
                payload: {
                  client_id: 'c:1',
                  attach_all: { sessions: [{ session_id: 's:1', label: 'study' }] },
                  selected_session: { session: { session_id: 's:1', label: 'study' }, view: makeTwoPaneView() },
                },
              }),
            }),
          );
          return;
        }
        if (msg.method === 'session.focus_block') {
          focusedBid = msg.payload?.block_id || focusedBid;
        }
        if (msg.method === 'session.view') {
          queueMicrotask(() =>
            this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 2, payload: makeTwoPaneView() }) }),
          );
          return;
        }
        if (msg.method === 'com.superlogical.terminal.format' && msg.payload?.args?.format === 'text') {
          const bid = msg.payload?.block_id;
          queueMicrotask(() =>
            this.onmessage?.({
              data: JSON.stringify({ type: 'response', id: msg.id, seq: 3, payload: { content: `TEXT_FOR_${bid}`, eof: true } }),
            }),
          );
          return;
        }
        queueMicrotask(() =>
          this.onmessage?.({ data: JSON.stringify({ type: 'response', id: msg.id, seq: 4, payload: { records: [], ports: [] } }) }),
        );
      }
      close() {
        this.readyState = 3;
      }
    }
    globalThis.WebSocket = MobileReaderWs as unknown as typeof WebSocket;

    try {
      const { unmount } = render(<App />);
      await vi.waitFor(() => expect(screen.getByTestId('mobile-session-host-arm-study')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('mobile-session-host-arm-study'));
      await vi.waitFor(() => expect(screen.getByTestId('mobile-reader-toggle')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('mobile-reader-toggle'));
      await vi.waitFor(() => expect(screen.getByTestId('mobile-reader-view')).toHaveTextContent('TEXT_FOR_b:1'));

      fireEvent.click(screen.getByRole('button', { name: '1/2' }));
      await vi.waitFor(() => expect(screen.getByTestId('mobile-reader-view')).toHaveTextContent('TEXT_FOR_b:2'));
      unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origWidth });
      window.location.hash = '';
      globalThis.fetch = origFetch;
      globalThis.WebSocket = origWs;
    }
  });
});
