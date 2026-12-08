import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentNotificationTracker,
  readBrowserNotificationsEnabled,
  requestNotificationPermission,
  writeBrowserNotificationsEnabled,
} from '../agentNotifications';
import type { AttentionItem } from '../types';

const item: AttentionItem = {
  key: 'host-arm|b:1|r:1',
  host_id: 'host-arm',
  host_label: 'Build server',
  session_id: 's:1',
  block_id: 'b:1',
  state: 'done',
  app: 'pytest',
  msg: 'All tests passed',
  updated_at: '2026-12-08T08:00:00Z',
};
const notify = vi.fn();
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn(async () => FakeNotification.permission);
  static latest: FakeNotification | undefined;
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(title: string, options: NotificationOptions) {
    FakeNotification.latest = this;
    notify(title, options);
  }
}

describe('AgentNotificationTracker', () => {
  beforeEach(() => {
    vi.stubGlobal('Notification', FakeNotification);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    FakeNotification.permission = 'granted';
    FakeNotification.latest = undefined;
    FakeNotification.requestPermission.mockClear();
    notify.mockClear();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const focusedPane = { hostId: item.host_id, sessionId: item.session_id, blockId: item.block_id };
  const options = (overrides: Partial<Parameters<AgentNotificationTracker['update']>[1]> = {}) => ({
    enabled: true,
    focusedPane: null,
    onJump: vi.fn(),
    ...overrides,
  });

  it('records pre-existing alerts as a silent baseline even if notifications are enabled', () => {
    const tracker = new AgentNotificationTracker();
    tracker.update(['done', 'blocked', 'error'].map((state) => ({ ...item, key: state, state })), options());
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(['done', 'blocked', 'error'])('notifies when an existing item becomes %s on a hidden page and jumps on click', (state) => {
    const tracker = new AgentNotificationTracker();
    const onJump = vi.fn();
    const ctx = options({ focusedPane, onJump });
    tracker.update([{ ...item, state: 'working' }], ctx);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    tracker.update([{ ...item, state }], ctx);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(state), expect.objectContaining({ body: item.msg }));
    FakeNotification.latest?.onclick?.();
    expect(onJump).toHaveBeenCalledExactlyOnceWith(item.host_id, item.session_id, item.block_id);
    expect(FakeNotification.latest?.close).toHaveBeenCalledOnce();
  });

  it('alerts for new items on a visible page when their pane is not focused', () => {
    const tracker = new AgentNotificationTracker();
    const ctx = options({ focusedPane: { ...focusedPane, hostId: 'host-x64' } });
    tracker.update([], ctx);
    tracker.update([item], ctx);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('ignores visible focused alerts, idle/working changes, and duplicate polls', () => {
    const tracker = new AgentNotificationTracker();
    tracker.update([], options());
    tracker.update([item], options({ focusedPane }));
    tracker.update([{ ...item }], options());
    tracker.update([{ ...item, state: 'idle' }], options());
    tracker.update([{ ...item, state: 'working' }], options());
    expect(notify).not.toHaveBeenCalled();
    tracker.update([item], options());
    tracker.update([{ ...item }], options());
    expect(notify).toHaveBeenCalledOnce();
  });

  it('requires opt-in plus permission and never replays alerts seen before opt-in', () => {
    const tracker = new AgentNotificationTracker();
    tracker.update([], options({ enabled: false }));
    tracker.update([item], options({ enabled: false }));
    tracker.update([item], options());
    FakeNotification.permission = 'denied';
    tracker.update([{ ...item, key: 'new', state: 'error' }], options());
    expect(notify).not.toHaveBeenCalled();
  });

  it('persists the preference and requests permission only when called', async () => {
    expect(readBrowserNotificationsEnabled()).toBe(false);
    writeBrowserNotificationsEnabled(true);
    expect(window.localStorage.getItem('rex-webui:browser-notifications')).toBe('true');
    expect(readBrowserNotificationsEnabled()).toBe(true);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockResolvedValueOnce('granted');
    await expect(requestNotificationPermission()).resolves.toBe('granted');
    expect(FakeNotification.requestPermission).toHaveBeenCalledOnce();
    writeBrowserNotificationsEnabled(false);
    expect(readBrowserNotificationsEnabled()).toBe(false);
  });
});
