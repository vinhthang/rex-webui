import { useState } from 'react';
import type { ClientKeyPayload } from '../protocol/types';

export interface MobileKeybarProps {
  onClientKey: (key: ClientKeyPayload) => void;
  onWrite: (text: string) => void;
  onNextPane: () => void;
}

const KEY_DEFS: Array<{ label: string; keyCode: string; codepoint: number; seq: string }> = [
  { label: 'Esc', keyCode: 'escape', codepoint: 27, seq: '\x1b' },
  { label: 'Tab', keyCode: 'tab', codepoint: 9, seq: '\t' },
  { label: '←', keyCode: 'arrow_left', codepoint: 0, seq: '\x1b[D' },
  { label: '↓', keyCode: 'arrow_down', codepoint: 0, seq: '\x1b[B' },
  { label: '↑', keyCode: 'arrow_up', codepoint: 0, seq: '\x1b[A' },
  { label: '→', keyCode: 'arrow_right', codepoint: 0, seq: '\x1b[C' },
  { label: 'C', keyCode: 'key_c', codepoint: 99, seq: 'c' },
  { label: 'D', keyCode: 'key_d', codepoint: 100, seq: 'd' },
  { label: 'Z', keyCode: 'key_z', codepoint: 122, seq: 'z' },
  { label: 'L', keyCode: 'key_l', codepoint: 108, seq: 'l' },
  { label: '|', keyCode: 'backslash', codepoint: 124, seq: '|' },
  { label: '/', keyCode: 'slash', codepoint: 47, seq: '/' },
  { label: '-', keyCode: 'minus', codepoint: 45, seq: '-' },
  { label: '~', keyCode: 'backquote', codepoint: 126, seq: '~' },
  { label: 'Enter', keyCode: 'enter', codepoint: 13, seq: '\r' },
];

export function MobileKeybar({ onClientKey, onWrite, onNextPane }: MobileKeybarProps) {
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [superMod, setSuperMod] = useState(false);

  const activeMods = (): string => {
    const m: string[] = [];
    if (ctrl) m.push('ctrl');
    if (alt) m.push('alt');
    if (superMod) m.push('super');
    return m.join('+');
  };

  const handleKeyPress = (item: (typeof KEY_DEFS)[number]) => {
    const mods = activeMods();
    if (mods) {
      onClientKey({
        key: item.keyCode,
        mods,
        consumed_mods: '',
        text: '',
        unshifted_codepoint: item.codepoint,
        composing: false,
        action: 'press',
      });
      setCtrl(false);
      setAlt(false);
      setSuperMod(false);
      return;
    }
    onWrite(item.seq);
  };

  return (
    <div className="mobile-keybar" data-testid="mobile-keybar" role="toolbar" aria-label="Mobile terminal keys">
      <button
        type="button"
        className={`kb-btn kb-mod ${ctrl ? 'active' : ''}`}
        aria-pressed={ctrl}
        onClick={() => setCtrl((v) => !v)}
      >
        Ctrl
      </button>
      <button
        type="button"
        className={`kb-btn kb-mod ${alt ? 'active' : ''}`}
        aria-pressed={alt}
        onClick={() => setAlt((v) => !v)}
      >
        Alt
      </button>
      <button
        type="button"
        className={`kb-btn kb-mod ${superMod ? 'active' : ''}`}
        aria-pressed={superMod}
        onClick={() => setSuperMod((v) => !v)}
      >
        Super
      </button>
      {KEY_DEFS.map((k) => (
        <button key={k.label} type="button" className="kb-btn" onClick={() => handleKeyPress(k)}>
          {k.label}
        </button>
      ))}
      <button type="button" className="kb-btn kb-pane" onClick={onNextPane} title="Cycle pane focus">
        Pane →
      </button>
    </div>
  );
}
