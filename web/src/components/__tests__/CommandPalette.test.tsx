import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import type { AttentionItem, HostSummary, SessionSummary } from '../../protocol/types';

const handlers = vi.hoisted(() => ({
  selectHost: vi.fn(),
  openSession: vi.fn(),
  jump: vi.fn(),
  split: vi.fn(),
  setViewOnlyLocked: vi.fn(),
  createSession: vi.fn(),
  setError: vi.fn(),
}));
const liveSessions: SessionSummary[] = [{ session_id: 's:main', label: 'Main' }];
const hosts: HostSummary[] = [
  { id: 'host-arm', label: 'Study Lab', status: 'online', session_count: 1, sessions: liveSessions },
  { id: 'host-x64', label: 'Cloud East', status: 'online', session_count: 1, sessions: [{ session_id: 's:icy', label: 'Icy Terrace' }] },
];
const attention: AttentionItem[] = [{
  key: 'host-x64|b:ci|check', host_id: 'host-x64', host_label: 'Cloud East', session_id: 's:icy',
  block_id: 'b:ci', state: 'done', app: 'pytest', msg: 'Suite passed',
}];

vi.mock('../../hooks/useFleet', () => ({
  useFleet: () => ({
    fleet: { hosts, attention }, fleetReady: true, selectedHostId: 'host-arm',
    setSelectedHostId: handlers.selectHost, activeHost: hosts[0],
  }),
}));

vi.mock('../SplitStage', () => ({ SplitStage: () => null }));

vi.mock('../../protocol/snapshotWasm', () => ({
  loadSnapshotWasm: vi.fn(async () => ({ scan: () => ({ status: 'none' }) })),
}));

vi.mock('../../hooks/useControlSession', () => ({
  useControlSession: () => ({
    sessions: liveSessions, sessionsReady: true, destroyedSessions: new Map(),
    activeSessionId: 's:main', activeSessionLabel: 'Main', sessionView: null,
    controlClient: null, controlStatus: 'open', setErrorBanner: handlers.setError,
    activeBlockIds: [], focusedBlockId: 'b:main', paneMetaByBlock: {}, ownershipMode: 'owner',
    stashedLayers: [], diagEvents: [], mergedAttention: attention, unreadAttentionCount: 1,
    openHostSession: handlers.openSession, jumpToAttention: handlers.jump, handleSplit: handlers.split,
    setViewOnlyLocked: handlers.setViewOnlyLocked, createSessionOnCurrentHost: handlers.createSession,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => ({ ok: input === '/ghostsnp.wasm' })));
});

afterEach(() => vi.unstubAllGlobals());

async function renderWorkbench() {
  await act(async () => { render(<App />); });
}

function openFromTopbar() {
  const toggle = screen.getByTestId('command-palette-toggle');
  toggle.focus();
  fireEvent.click(toggle);
  return screen.getByRole('dialog', { name: 'Command Palette' });
}

const optionLabelSelector = '[role="option"] > span:first-child';

function getOption(ui: ReturnType<typeof within>, label: string) {
  const option = ui.getByText(label, { selector: optionLabelSelector }).closest('[role="option"]');
  if (!option) throw new Error(`No palette option for "${label}"`);
  return option;
}

describe('Command Palette', () => {
  it('opens with Cmd+K, Ctrl+Shift+K, or Ctrl+Shift+P, focuses search, and closes with Escape', async () => {
    await renderWorkbench();
    fireEvent.keyDown(window, { ctrlKey: true, key: 'k' });
    expect(screen.queryByTestId('command-palette')).toBeNull();
    for (const shortcut of [
      { metaKey: true, key: 'k' },
      { ctrlKey: true, shiftKey: true, key: 'K' },
      { ctrlKey: true, shiftKey: true, key: 'P' },
    ]) {
      const event = new KeyboardEvent('keydown', { ...shortcut, bubbles: true, cancelable: true });
      act(() => { window.dispatchEvent(event); });
      expect(event.defaultPrevented, JSON.stringify(shortcut)).toBe(true);
      const palette = screen.getByTestId('command-palette');
      const input = within(palette).getByRole('combobox');
      expect(input).toHaveFocus();
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(screen.queryByTestId('command-palette')).toBeNull();
    }
  });

  it('opens from the topbar, searches across all groups, and closes on the backdrop', async () => {
    await renderWorkbench();
    const palette = openFromTopbar();
    const ui = within(palette);
    const search = ui.getByRole('combobox');
    for (const label of ['Fleet Hosts', 'Host Sessions', 'Agent Alerts', 'Workbench Actions']) {
      expect(ui.getByRole('group', { name: label })).toBeInTheDocument();
    }
    for (const [query, expected] of [
      ['cld est', 'Cloud East'],
      ['icy trc', 'Icy Terrace'],
      ['suite passed', 'Suite passed'],
      ['undo close', 'Undo Last Close'],
    ] as const) {
      fireEvent.change(search, { target: { value: query } });
      expect(getOption(ui, expected)).toBeInTheDocument();
      expect(ui.queryByText('Study Lab', { selector: optionLabelSelector })).toBeNull();
    }
    fireEvent.click(screen.getByTestId('command-palette-backdrop'));
    expect(screen.queryByTestId('command-palette')).toBeNull();
    expect(screen.getByTestId('command-palette-toggle')).toHaveFocus();
  });

  it('cycles options with both arrow keys and executes a split with Enter', async () => {
    await renderWorkbench();
    const ui = within(openFromTopbar());
    const search = ui.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'split' } });
    const horizontal = getOption(ui, 'Split Horizontal');
    const vertical = getOption(ui, 'Split Vertical');
    expect(horizontal).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(vertical).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(horizontal).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(handlers.split).toHaveBeenCalledExactlyOnceWith('horizontal');
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('switches hosts, opens a cross-host session, jumps to an alert, and opens Files', async () => {
    await renderWorkbench();
    const choose = (label: string, group: string) => {
      const ui = within(openFromTopbar());
      fireEvent.click(getOption(within(ui.getByRole('group', { name: group })), label));
    };
    choose('Cloud East', 'Fleet Hosts');
    expect(handlers.selectHost).toHaveBeenCalledExactlyOnceWith('host-x64');
    choose('Icy Terrace', 'Host Sessions');
    expect(handlers.openSession).toHaveBeenCalledExactlyOnceWith('host-x64', 's:icy');
    choose('Suite passed', 'Agent Alerts');
    expect(handlers.jump).toHaveBeenCalledExactlyOnceWith('host-x64', 's:icy', 'b:ci');
    choose('Toggle Files', 'Workbench Actions');
    expect(screen.getByTestId('file-explorer-drawer')).toBeInTheDocument();
  });

  it('opens Inbox and requests notification permission only from the opt-in button', async () => {
    const notify = vi.fn();
    const requestPermission = vi.fn().mockResolvedValue('granted');
    const setItem = vi.fn();
    vi.stubGlobal('Notification', Object.assign(notify, { permission: 'default', requestPermission }));
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    await renderWorkbench();
    fireEvent.click(getOption(within(openFromTopbar()), 'Toggle Inbox'));
    const toggle = screen.getByTestId('inbox-notify-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(requestPermission).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(toggle); });
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(setItem).toHaveBeenLastCalledWith('rex-webui:browser-notifications', 'true');
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(setItem).toHaveBeenLastCalledWith('rex-webui:browser-notifications', 'false');
  });
});
