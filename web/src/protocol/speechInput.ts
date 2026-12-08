export type VoiceLocale = 'en-US' | 'vi-VN';

export interface SpeechDictationHandle {
  stop(): void;
}

export interface SpeechDictationOptions {
  lang: VoiceLocale;
  onTranscript: (finalText: string, interimText: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
  win?: Window;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechCtor(win?: Window): SpeechRecognitionCtor | null {
  const target = win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!target) return null;
  const anyWin = target as unknown as Record<string, unknown>;
  const ctor = anyWin.SpeechRecognition ?? anyWin.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null;
}

export function isSpeechRecognitionSupported(win?: Window): boolean {
  return getSpeechCtor(win) !== null;
}

function mapSpeechError(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission denied. Allow mic access in browser settings.';
    case 'audio-capture':
      return 'No microphone detected on this device.';
    case 'network':
      return 'Speech recognition network error.';
    default:
      return `Voice input error: ${code || 'unknown'}`;
  }
}

export function createSpeechDictation(opts: SpeechDictationOptions): SpeechDictationHandle | null {
  const Ctor = getSpeechCtor(opts.win);
  if (!Ctor) return null;

  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = opts.lang;

  rec.onresult = (ev: any) => {
    let finalChunk = '';
    let interimChunk = '';
    const results = ev?.results;
    const startIdx = typeof ev?.resultIndex === 'number' ? ev.resultIndex : 0;
    if (!results) return;
    for (let i = startIdx; i < results.length; i++) {
      const item = results[i];
      const text = item?.[0]?.transcript ?? '';
      if (!text) continue;
      if (item.isFinal) {
        finalChunk += text;
      } else {
        interimChunk += text;
      }
    }
    if (finalChunk || interimChunk) {
      opts.onTranscript(finalChunk, interimChunk);
    }
  };

  rec.onerror = (ev: any) => {
    const code = String(ev?.error || '');
    if (code === 'no-speech' || code === 'aborted') return;
    opts.onError?.(mapSpeechError(code));
  };

  rec.onend = () => {
    rec.onend = null;
    opts.onEnd?.();
  };

  try {
    rec.start();
  } catch (err) {
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    opts.onError?.((err as Error).message || 'Failed to start voice input.');
    return null;
  }

  return {
    stop() {
      rec.onresult = null;
      rec.onerror = null;
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped recognition errors
      }
    },
  };
}
