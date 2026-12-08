import type { ClientKeyPayload } from './types';

export type KeyRouteDecision =
  | { kind: 'xterm' }
  | { kind: 'browser' }
  | { kind: 'client_key'; payload: ClientKeyPayload };

export type KeyEventInput = Pick<
  KeyboardEvent,
  'type' | 'key' | 'code' | 'keyCode' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'repeat' | 'isComposing'
>;

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const MODIFIER_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const META_BROWSER_KEYS = new Set(['r', 't', 'w', 'l', 'n', 'q', 'a', 'k', 'p', '=', '+', '-', '0']);
const ZOOM_KEYS = new Set(['=', '+', '-', '0']);

// Disallowed C0 controls (preserving TAB \x09 and LF \x0a), DEL, C1 controls, and bidi overrides.
const UNSAFE_PASTE_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Converts a W3C KeyboardEvent.code into Rex's snake_case physical key identifier. */
export function codeToRexKey(code: string): string {
  if (code === 'NumpadEnter') return 'enter';
  return String(code)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Za-z])([0-9])/g, '$1_$2')
    .toLowerCase();
}

function formatMods(ev: KeyEventInput): string {
  const mods: string[] = [];
  if (ev.shiftKey) mods.push('shift');
  if (ev.ctrlKey) mods.push('ctrl');
  if (ev.altKey) mods.push('alt');
  if (ev.metaKey) mods.push('super');
  return mods.join('+');
}

function resolveUnshiftedCodepoint(code: string): number {
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3).toLowerCase().codePointAt(0) ?? 0;
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.charCodeAt(5);
  }
  return 0;
}

export function isCommandPaletteShortcut(ev: Pick<KeyEventInput, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  const key = ev.key.toLowerCase();
  if (ev.altKey) return false;
  return (ev.metaKey && !ev.ctrlKey && key === 'k') ||
    ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && (key === 'k' || key === 'p'));
}

function isBrowserShortcut(ev: KeyEventInput, hasSelection: boolean): boolean {
  const lowerKey = (ev.key || '').toLowerCase();

  // Clipboard paste shortcuts
  if (ev.metaKey && lowerKey === 'v') return true;
  if (ev.ctrlKey && !ev.altKey && lowerKey === 'v') return true;
  if (ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.code === 'Insert' || ev.key === 'Insert')) {
    return true;
  }

  // Clipboard copy shortcuts
  if ((ev.ctrlKey || ev.metaKey) && lowerKey === 'c' && hasSelection) return true;
  if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && !ev.altKey && lowerKey === 'c') return true;

  // In-app find, browser tabs/reload/zoom, and DevTools
  if (isCommandPaletteShortcut(ev)) return true;
  if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && lowerKey === 'f') return true;
  if (ev.metaKey && !ev.ctrlKey && !ev.altKey && META_BROWSER_KEYS.has(lowerKey)) return true;
  if (ev.ctrlKey && !ev.altKey && !ev.metaKey && ZOOM_KEYS.has(ev.key)) return true;
  if (ev.key === 'F5' || ev.code === 'F5' || ev.key === 'F12' || ev.code === 'F12') return true;
  if (ev.metaKey && ev.altKey && lowerKey === 'i') return true;
  if (ev.ctrlKey && ev.shiftKey && lowerKey === 'i') return true;

  return false;
}

/**
 * Classifies a DOM KeyboardEvent for xterm.js:
 * - `'xterm'`: keep default xterm.js handling (IME, soft keyboards, plain printable chars)
 * - `'browser'`: skip xterm.js without preventing browser default (clipboard, search, zoom, DevTools)
 * - `'client_key'`: forward physical key + modifiers to Rex server-side libghostty via `client.key`
 */
export function mapKeyboardEventToClientKey(
  ev: KeyEventInput,
  opts: { hasSelection: boolean },
): KeyRouteDecision {
  if (MODIFIER_CODES.has(ev.code) || MODIFIER_KEYS.has(ev.key)) {
    return { kind: 'xterm' };
  }

  // Preserve browser IME / Vietnamese Telex / Android soft keyboard composition
  if (
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.key === 'Dead' ||
    ev.key === 'Process' ||
    ev.key === 'Unidentified' ||
    !ev.code
  ) {
    return { kind: 'xterm' };
  }

  if (isBrowserShortcut(ev, opts.hasSelection)) {
    return { kind: 'browser' };
  }

  // Let xterm handle plain un-modified printable keys (including Shift+letter/punctuation) so IME works naturally.
  if (ev.key.length === 1 && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    return { kind: 'xterm' };
  }

  const rexKey = codeToRexKey(ev.code);
  const action: ClientKeyPayload['action'] =
    ev.type === 'keyup' ? 'release' : ev.repeat ? 'repeat' : 'press';

  return {
    kind: 'client_key',
    payload: {
      key: rexKey,
      mods: formatMods(ev),
      consumed_mods: '',
      text: '',
      unshifted_codepoint: resolveUnshiftedCodepoint(ev.code),
      composing: false,
      action,
    },
  };
}

/** Normalizes line endings to LF and strips unsafe C0/C1/DEL/bidi controls before bracketed paste. */
export function cleanPasteText(raw: string): string {
  return String(raw).replace(/\r\n?/g, '\n').replace(UNSAFE_PASTE_RE, '');
}
