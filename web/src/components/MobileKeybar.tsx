import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Keyboard,
  Mic,
  MicOff,
  RotateCcw,
  SlidersHorizontal,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { cleanPasteText } from '../protocol/keyMapper';
import type { ResumeChoice } from '../protocol/paneMetadata';
import {
  createSpeechDictation,
  isSpeechRecognitionSupported,
  type SpeechDictationHandle,
  type VoiceLocale,
} from '../protocol/speechInput';
import type { ClientKeyPayload } from '../protocol/types';

const VOICE_LANG_STORAGE_KEY = 'rex-webui:voice-lang';

function readInitialVoiceLang(): VoiceLocale {
  if (typeof window !== 'undefined') {
    const saved = window.localStorage?.getItem(VOICE_LANG_STORAGE_KEY);
    if (saved === 'vi-VN' || saved === 'en-US') return saved;
  }
  return 'en-US';
}

export interface MobileKeybarProps {
  onClientKey: (key: ClientKeyPayload) => void;
  onWrite: (text: string) => void | Promise<unknown>;
  onPaste?: (text: string) => void | Promise<unknown>;
  onNextPane: () => void;
  paneCount?: number;
  paneIndex?: number;
  resumeChoice?: ResumeChoice | null;
  rawMode?: boolean;
  onRawModeChange?: (raw: boolean) => void;
  defaultKeysExpanded?: boolean;
  onKeysExpandedChange?: (expanded: boolean) => void;
  desktopMode?: boolean;
  onClose?: () => void;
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
  defaultKeysExpanded = true,
  onKeysExpandedChange,
  desktopMode = false,
  onClose,
}: MobileKeybarProps) {
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [superMod, setSuperMod] = useState(false);
  const [internalRaw, setInternalRaw] = useState(false);
  const [keysExpanded, setKeysExpanded] = useState(defaultKeysExpanded);
  const [draft, setDraft] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceLang, setVoiceLang] = useState<VoiceLocale>(readInitialVoiceLang);
  const [interimText, setInterimText] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const speechRef = useRef<SpeechDictationHandle | null>(null);

  const isRaw = desktopMode ? false : (rawMode ?? internalRaw);
  const showKeyStrip = isRaw || keysExpanded;
  const speechSupported = isSpeechRecognitionSupported();

  useEffect(() => {
    try {
      window.localStorage?.setItem(VOICE_LANG_STORAGE_KEY, voiceLang);
    } catch {
      // Ignore storage failures
    }
  }, [voiceLang]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(136, Math.max(36, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    return () => {
      speechRef.current?.stop();
      speechRef.current = null;
    };
  }, []);

  const setMode = (nextRaw: boolean) => {
    setInternalRaw(nextRaw);
    onRawModeChange?.(nextRaw);
  };

  const toggleKeys = () => {
    const next = !keysExpanded;
    setKeysExpanded(next);
    onKeysExpandedChange?.(next);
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
    void onWrite(item.seq);
  };

  const stopVoice = () => {
    speechRef.current?.stop();
    speechRef.current = null;
    setListening(false);
    setInterimText('');
  };

  const toggleVoice = () => {
    if (listening) {
      stopVoice();
      return;
    }
    setVoiceError(null);
    const handle = createSpeechDictation({
      lang: voiceLang,
      onTranscript: (finalChunk, interimChunk) => {
        setInterimText(interimChunk);
        const cleanFinal = finalChunk.trim();
        if (cleanFinal) {
          setDraft((prev) => {
            if (!prev) return cleanFinal;
            return /\s$/.test(prev) ? `${prev}${cleanFinal}` : `${prev} ${cleanFinal}`;
          });
        }
      },
      onError: (msg) => {
        setVoiceError(msg);
        setListening(false);
        setInterimText('');
        speechRef.current = null;
      },
      onEnd: () => {
        setListening(false);
        setInterimText('');
        speechRef.current = null;
      },
    });
    if (!handle) {
      if (!isSpeechRecognitionSupported()) {
        setVoiceError('Web Speech voice input is unavailable here — use your keyboard mic.');
      }
      return;
    }
    speechRef.current = handle;
    setListening(true);
  };

  const insertNewlineAtCursor = () => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const next = `${draft.slice(0, start)}\n${draft.slice(end)}`;
    setDraft(next);
    queueMicrotask(() => {
      const target = inputRef.current;
      if (!target) return;
      target.focus();
      const caret = start + 1;
      target.setSelectionRange?.(caret, caret);
    });
  };

  const submitPrompt = async () => {
    if (listening) stopVoice();
    const cleaned = cleanPasteText(draft);
    setDraft('');
    if (!cleaned) {
      await onWrite('\r');
    } else if (cleaned.includes('\n') && onPaste) {
      await onPaste(cleaned);
      await new Promise((r) => setTimeout(r, 35));
      await onWrite('\r');
    } else {
      await onWrite(`${cleaned}\r`);
    }
    queueMicrotask(() => inputRef.current?.focus());
  };

  return (
    <div className="mobile-floating-dock" data-testid="mobile-keybar">
      {showKeyStrip && (
        <div className="mobile-keybar" role="toolbar" aria-label="Mobile terminal keys">
          {isRaw && (
            <button
              type="button"
              className="kb-btn kb-mode active"
              data-testid="mobile-input-mode-toggle"
              title="Switch back to floating Prompt composer"
              onClick={() => setMode(false)}
            >
              <Keyboard size={12} />
              <span>Prompt</span>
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
          <button
            type="button"
            className="kb-btn kb-warn"
            onClick={() => void onWrite('\x03')}
            title="Interrupt (^C)"
          >
            ^C
          </button>
          <button
            type="button"
            className="kb-btn"
            onClick={() =>
              onClientKey({
                key: 'enter',
                mods: 'shift',
                consumed_mods: '',
                text: '',
                unshifted_codepoint: 13,
                composing: false,
                action: 'press',
              })
            }
            title="Shift+Enter newline inside TUI"
          >
            ↵ Line
          </button>
          {KEY_DEFS.map((k) => (
            <button key={k.label} type="button" className="kb-btn" onClick={() => handleKeyPress(k)}>
              {k.label}
            </button>
          ))}
          <button type="button" className="kb-btn" onClick={() => void onWrite('/exit\r')} title="Send /exit">
            /exit
          </button>
          {paneCount > 1 && (
            <button type="button" className="kb-btn kb-pane" onClick={onNextPane} title="Cycle pane focus">
              Pane {paneIndex + 1}/{paneCount}
            </button>
          )}
        </div>
      )}

      {!isRaw && (
        <div className="mobile-composer-card">
          {(voiceError || interimText) && (
            <div className={`mobile-voice-banner ${voiceError ? 'err' : ''}`}>
              {voiceError || `Listening: ${interimText}`}
            </div>
          )}

          <textarea
            ref={inputRef}
            rows={2}
            data-testid="mobile-composer-input"
            className="mobile-composer-input"
            placeholder={
              desktopMode
                ? 'Type multi-line prompt or voice input (Shift+Enter = new line, Enter = send)...'
                : 'Type multi-line prompt (Enter = new line, ↑ = send)...'
            }
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint={desktopMode ? 'send' : 'enter'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void submitPrompt();
                return;
              }
              if (desktopMode && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                void submitPrompt();
                return;
              }
              if (desktopMode && e.key === 'Escape' && onClose) {
                e.preventDefault();
                onClose();
              }
            }}
          />

          <div className="mobile-composer-toolbar">
            <div className="mobile-composer-left">
              <button
                type="button"
                className="kb-chip"
                data-testid="composer-newline-btn"
                title="Insert new line"
                onClick={insertNewlineAtCursor}
              >
                <span>↵</span>
              </button>
              <button
                type="button"
                className={`kb-chip ${keysExpanded ? 'active' : ''}`}
                data-testid="mobile-keys-toggle"
                onClick={toggleKeys}
                title="Toggle terminal key strip"
              >
                <SlidersHorizontal size={12} />
                <span>Keys</span>
              </button>
              {!desktopMode && (
                <button
                  type="button"
                  className="kb-chip"
                  data-testid="mobile-input-mode-toggle"
                  onClick={() => setMode(true)}
                  title="Switch to Direct Raw Keys (vim/htop)"
                >
                  <TerminalIcon size={12} />
                  <span>Raw</span>
                </button>
              )}
              {resumeChoice && (
                <button
                  type="button"
                  className="kb-chip kb-chip-accent"
                  onClick={() => void onWrite(`${resumeChoice.commandLine}\r`)}
                >
                  <RotateCcw size={11} />
                  <span>{resumeChoice.label}</span>
                </button>
              )}
              {paneCount > 1 && (
                <button type="button" className="kb-chip" onClick={onNextPane}>
                  {paneIndex + 1}/{paneCount}
                </button>
              )}
            </div>

            <div className="mobile-composer-right">
              <button
                type="button"
                className="kb-chip"
                data-testid="mobile-voice-lang"
                onClick={() => setVoiceLang((l) => (l === 'en-US' ? 'vi-VN' : 'en-US'))}
                title="Switch dictation language (EN / VI)"
              >
                {voiceLang === 'vi-VN' ? 'VI' : 'EN'}
              </button>
              <button
                type="button"
                data-testid="mobile-voice-btn"
                className={`mobile-voice-btn ${listening ? 'listening' : ''} ${!speechSupported ? 'unsupported' : ''}`}
                aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                aria-pressed={listening}
                title={speechSupported ? 'Voice dictation' : 'Web Speech unavailable — use keyboard mic'}
                onClick={toggleVoice}
              >
                {listening ? <MicOff size={15} /> : <Mic size={15} />}
              </button>
              <button
                type="button"
                data-testid="mobile-composer-send"
                className="mobile-composer-send"
                aria-label="Send input"
                onClick={() => void submitPrompt()}
              >
                <ArrowUp size={16} />
              </button>
              {desktopMode && onClose && (
                <button
                  type="button"
                  data-testid="composer-close-btn"
                  className="kb-chip"
                  aria-label="Close composer"
                  title="Close floating composer"
                  onClick={onClose}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
