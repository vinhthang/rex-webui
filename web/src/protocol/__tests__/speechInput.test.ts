import { describe, expect, it, vi } from 'vitest';
import { createSpeechDictation, isSpeechRecognitionSupported } from '../speechInput';

describe('speechInput', () => {
  it('detects SpeechRecognition / webkitSpeechRecognition availability', () => {
    expect(isSpeechRecognitionSupported({} as unknown as Window)).toBe(false);
    expect(isSpeechRecognitionSupported({ webkitSpeechRecognition: function () {} } as unknown as Window)).toBe(true);
    expect(isSpeechRecognitionSupported({ SpeechRecognition: function () {} } as unknown as Window)).toBe(true);
  });

  it('streams interim and final results with continuous=true and maps permission errors cleanly', () => {
    const start = vi.fn();
    const stop = vi.fn();
    let instance: any = null;

    class MockSpeechRec {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        instance = this;
      }
      start = start;
      stop = stop;
    }

    const fakeWin = { webkitSpeechRecognition: MockSpeechRec } as unknown as Window;
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const onEnd = vi.fn();

    const handle = createSpeechDictation({
      lang: 'vi-VN',
      onTranscript,
      onError,
      onEnd,
      win: fakeWin,
    });

    expect(handle).not.toBeNull();
    expect(instance.continuous).toBe(true);
    expect(instance.interimResults).toBe(true);
    expect(instance.lang).toBe('vi-VN');
    expect(start).toHaveBeenCalledTimes(1);

    instance.onresult({
      resultIndex: 0,
      results: [
        { isFinal: true, 0: { transcript: 'xin chào ' } },
        { isFinal: false, 0: { transcript: 'thế giới' } },
      ],
    });
    expect(onTranscript).toHaveBeenCalledWith('xin chào ', 'thế giới');

    instance.onerror({ error: 'not-allowed' });
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/microphone/i));

    handle?.stop();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(instance.onresult).toBeNull();
    expect(instance.onerror).toBeNull();
    instance.onend?.();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(instance.onend).toBeNull();
  });

  it('catches rec.start() errors, detaches handlers, and returns null cleanly', () => {
    let instance: any = null;
    class ThrowingSpeechRec {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() {
        instance = this;
      }
      start() {
        throw new Error('InvalidStateError');
      }
      stop() {}
    }

    const onError = vi.fn();
    const handle = createSpeechDictation({
      lang: 'en-US',
      onTranscript: vi.fn(),
      onError,
      win: { SpeechRecognition: ThrowingSpeechRec } as unknown as Window,
    });

    expect(handle).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/InvalidStateError/i));
    expect(instance.onresult).toBeNull();
    expect(instance.onerror).toBeNull();
    expect(instance.onend).toBeNull();
  });
});
