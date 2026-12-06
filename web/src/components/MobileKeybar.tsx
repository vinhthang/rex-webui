import { useRef, useState } from 'react';
import { CornerDownLeft, Keyboard, RotateCcw, Terminal as TerminalIcon } from 'lucide-react';
import type { ResumeChoice } from '../protocol/paneMetadata';
import type { ClientKeyPayload } from '../protocol/types';

export interface MobileKeybarProps {
  onClientKey: (key: ClientKeyPayload) => void;
  onWrite: (text: string) => void;
  onPaste?: (text: string) => void;
  onNextPane: () => void;
  paneCount?: number;
  paneIndex?: number;
  resumeChoice?: ResumeChoice | null;
  rawMode?: boolean;
  onRawModeChange?: (raw: boolean) => void;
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

export function MobileKeybar({
  onClientKey,
  onWrite,
  onPaste,
  onNextPane,
  paneCount = 1,
  paneIndex = 0,
  resumeChoice = null,
  rawMode,
  onRawModeChange,
}: MobileKeybarProps) {
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [superMod, setSuperMod] = useState(false);
  const [internalRaw, setInternalRaw] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const isRaw = rawMode ?? internalRaw;

  const setMode = (nextRaw: boolean) => {
    setInternalRaw(nextRaw);
    onRawModeChange?.(nextRaw);
  };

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

  const submitPrompt = () => {
    const value = draft;
    setDraft('');
    if (!value) {
      onWrite('\r');
    } else if (value.includes('\n') && onPaste) {
      onPaste(value);
      onWrite('\r');
    } else {
      onWrite(`${value}\r`);
    }
    queueMicrotask(() => inputRef.current?.focus());
  };

  return (
    <div className="mobile-dock" data-testid="mobile-keybar">
      <div className="mobile-keybar" role="toolbar" aria-label="Mobile terminal keys">
        <button
          type="button"
          className={`kb-btn kb-mode ${isRaw ? 'active' : ''}`}
          data-testid="mobile-input-mode-toggle"
          title={isRaw ? 'Switch to Prompt composer' : 'Switch to Direct Raw Keys (vim/htop)'}
          onClick={() => setMode(!isRaw)}
        >
          {isRaw ? <TerminalIcon size={12} /> : <Keyboard size={12} />}
          <span>{isRaw ? 'Raw' : 'Prompt'}</span>
        </button>

        {resumeChoice && (
          <button
            type="button"
            className="kb-btn kb-resume"
            onClick={() => onWrite(`${resumeChoice.commandLine}\r`)}
          >
            <RotateCcw size={12} /> {resumeChoice.label}
          </button>
        )}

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
        <button type="button" className="kb-btn kb-warn" onClick={() => onWrite('\x03')} title="Interrupt (^C)">
          ^C
        </button>
        {KEY_DEFS.map((k) => (
          <button key={k.label} type="button" className="kb-btn" onClick={() => handleKeyPress(k)}>
            {k.label}
          </button>
        ))}
        <button type="button" className="kb-btn" onClick={() => onWrite('/exit\r')} title="Send /exit">
          /exit
        </button>
        {paneCount > 1 && (
          <button type="button" className="kb-btn kb-pane" onClick={onNextPane} title="Cycle pane focus">
            Pane {paneIndex + 1}/{paneCount}
          </button>
        )}
      </div>

      {!isRaw && (
        <div className="mobile-composer-row">
          <textarea
            ref={inputRef}
            rows={1}
            data-testid="mobile-composer-input"
            className="mobile-composer-input"
            placeholder="Command or agy prompt..."
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="send"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitPrompt();
              }
            }}
          />
          <button
            type="button"
            data-testid="mobile-composer-send"
            className="mobile-composer-send"
            aria-label="Send input"
            onClick={submitPrompt}
          >
            <CornerDownLeft size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
