import type { AttentionItem } from './types';

const STORAGE_KEY = 'rex-webui:browser-notifications';
const ALERT_STATES = new Set(['done', 'blocked', 'error']);

export function readBrowserNotificationsEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeBrowserNotificationsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch {
    // The in-memory preference still applies when storage is unavailable.
  }
}

export function browserNotificationsAvailable(): boolean {
  return typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function';
}

export async function requestNotificationPermission(): Promise<NotificationPermission | null> {
  if (!browserNotificationsAvailable()) return null;
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return null;
  }
}

interface TrackerOptions {
  enabled: boolean;
  focusedPane: { hostId: string; sessionId: string; blockId: string } | null;
  onJump: (hostId: string, sessionId: string, blockId: string) => void;
}

export class AgentNotificationTracker {
  private initialized = false;
  private seen = new Map<string, string>();

  update(items: readonly AttentionItem[], { enabled, focusedPane, onJump }: TrackerOptions): void {
    const canNotify = this.initialized && enabled && typeof Notification !== 'undefined' &&
      Notification.permission === 'granted';
    this.initialized = true;
    for (const item of items) {
      const fingerprint = JSON.stringify([item.state, item.updated_at, item.msg]);
      if (this.seen.get(item.key) === fingerprint) continue;
      this.seen.set(item.key, fingerprint);
      if (!canNotify || !ALERT_STATES.has(item.state)) continue;
      const focused = focusedPane?.hostId === item.host_id &&
        focusedPane.sessionId === item.session_id && focusedPane.blockId === item.block_id;
      if (document.visibilityState !== 'hidden' && focused) continue;

      const app = item.app || 'Agent';
      const host = item.host_label || item.host_id;
      let notification: Notification;
      try {
        notification = new Notification(`${app} ${item.state} · ${host}`, {
          body: item.msg || item.title,
          icon: '/icon.svg',
          tag: item.key,
        });
      } catch {
        // Some browsers grant permission but do not support page notifications.
        continue;
      }
      notification.onclick = () => {
        onJump(item.host_id, item.session_id, item.block_id);
        notification.close();
      };
    }
  }
}
