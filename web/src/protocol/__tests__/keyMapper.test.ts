import { describe, expect, it } from 'vitest';
import { cleanPasteText, codeToRexKey, mapKeyboardEventToClientKey } from '../keyMapper';

function keyEv(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    type: 'keydown',
    key: '',
    code: '',
    keyCode: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    ...overrides,
  } as KeyboardEvent;
}

describe('keyMapper', () => {
  it('maps W3C KeyboardEvent.code to Rex snake_case physical keys', () => {
    expect(codeToRexKey('Enter')).toBe('enter');
    expect(codeToRexKey('NumpadEnter')).toBe('enter');
    expect(codeToRexKey('Tab')).toBe('tab');
    expect(codeToRexKey('Escape')).toBe('escape');
    expect(codeToRexKey('Backspace')).toBe('backspace');
    expect(codeToRexKey('ArrowUp')).toBe('arrow_up');
    expect(codeToRexKey('PageDown')).toBe('page_down');
    expect(codeToRexKey('KeyA')).toBe('key_a');
    expect(codeToRexKey('Digit1')).toBe('digit_1');
    expect(codeToRexKey('F1')).toBe('f_1');
  });

  it('routes multi-line and navigation chords to Rex client.key', () => {
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Enter', code: 'Enter', shiftKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: {
        key: 'enter',
        mods: 'shift',
        consumed_mods: '',
        text: '',
        unshifted_codepoint: 0,
        composing: false,
        action: 'press',
      },
    });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Enter', code: 'Enter', altKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: {
        key: 'enter',
        mods: 'alt',
        consumed_mods: '',
        text: '',
        unshifted_codepoint: 0,
        composing: false,
        action: 'press',
      },
    });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Enter', code: 'Enter', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: {
        key: 'enter',
        mods: 'ctrl',
        consumed_mods: '',
        text: '',
        unshifted_codepoint: 0,
        composing: false,
        action: 'press',
      },
    });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'j', code: 'KeyJ', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: {
        key: 'key_j',
        mods: 'ctrl',
        consumed_mods: '',
        text: '',
        unshifted_codepoint: 106,
        composing: false,
        action: 'press',
      },
    });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Tab', code: 'Tab', shiftKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: {
        key: 'tab',
        mods: 'shift',
        consumed_mods: '',
        text: '',
        unshifted_codepoint: 0,
        composing: false,
        action: 'press',
      },
    });

    for (const [key, code, rexKey] of [
      ['Enter', 'Enter', 'enter'],
      ['Escape', 'Escape', 'escape'],
      ['Backspace', 'Backspace', 'backspace'],
      ['Delete', 'Delete', 'delete'],
      ['ArrowLeft', 'ArrowLeft', 'arrow_left'],
      ['Home', 'Home', 'home'],
      ['End', 'End', 'end'],
      ['PageUp', 'PageUp', 'page_up'],
      ['PageDown', 'PageDown', 'page_down'],
      ['F1', 'F1', 'f_1'],
      ['F11', 'F11', 'f_11'],
    ] as const) {
      const mapped = mapKeyboardEventToClientKey(keyEv({ key, code }), { hasSelection: false });
      expect(mapped).toEqual({
        kind: 'client_key',
        payload: expect.objectContaining({ key: rexKey, mods: '', action: 'press' }),
      });
    }
  });

  it('preserves IME composition, Vietnamese Telex, and plain printable input via xterm', () => {
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Enter', code: 'Enter', isComposing: true }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Backspace', code: 'Backspace', keyCode: 229 }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Dead', code: 'KeyA' }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Process', code: 'KeyA' }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Unidentified', code: 'KeyA' }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'a', code: '' }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });

    for (const [key, code, shiftKey] of [
      ['a', 'KeyA', false],
      ['A', 'KeyA', true],
      ['?', 'Slash', true],
      [' ', 'Space', false],
    ] as const) {
      expect(
        mapKeyboardEventToClientKey(keyEv({ key, code, shiftKey }), { hasSelection: false }),
      ).toEqual({ kind: 'xterm' });
    }

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'xterm' });
  });

  it('yields browser clipboard, find, zoom, and devtools shortcuts cleanly while mapping Ctrl+C without selection to ^C', () => {
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'v', code: 'KeyV', metaKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'v', code: 'KeyV', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'Insert', code: 'Insert', shiftKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'c', code: 'KeyC', ctrlKey: true }), { hasSelection: true }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'c', code: 'KeyC', metaKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'client_key', payload: expect.objectContaining({ key: 'key_c', mods: 'super' }) });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'c', code: 'KeyC', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({
      kind: 'client_key',
      payload: expect.objectContaining({ key: 'key_c', mods: 'ctrl', unshifted_codepoint: 99 }),
    });

    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'f', code: 'KeyF', metaKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'r', code: 'KeyR', metaKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: '=', code: 'Equal', ctrlKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'F5', code: 'F5' }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'F12', code: 'F12' }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'i', code: 'KeyI', metaKey: true, altKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
    expect(
      mapKeyboardEventToClientKey(keyEv({ key: 'I', code: 'KeyI', ctrlKey: true, shiftKey: true }), { hasSelection: false }),
    ).toEqual({ kind: 'browser' });
  });

  it('normalizes line endings and strips unsafe C0/C1/DEL/bidi controls from pasted text', () => {
    expect(cleanPasteText('first\r\nsecond\rthird\t\n')).toBe('first\nsecond\nthird\t\n');
    expect(cleanPasteText('safe\x1b[201~evil\x00\x7f\x9b\u202etext')).toBe('safe[201~eviltext');
  });

  it.each([
    { metaKey: true, key: 'k', code: 'KeyK' },
    { metaKey: true, key: 'p', code: 'KeyP' },
    { ctrlKey: true, shiftKey: true, key: 'K', code: 'KeyK' },
    { ctrlKey: true, shiftKey: true, key: 'P', code: 'KeyP' },
  ])('leaves palette shortcut %j available to the workbench', (event) => {
    expect(mapKeyboardEventToClientKey(keyEv(event), { hasSelection: false })).toEqual({ kind: 'browser' });
  });

  it('keeps bare Ctrl+K available to Readline', () => {
    expect(mapKeyboardEventToClientKey(
      keyEv({ ctrlKey: true, shiftKey: false, metaKey: false, key: 'k', code: 'KeyK' }),
      { hasSelection: false },
    )).toEqual({ kind: 'client_key', payload: expect.objectContaining({ key: 'key_k', mods: 'ctrl' }) });
  });
});
