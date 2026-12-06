import { describe, expect, it, vi } from 'vitest';
import { computeViewportSnapshot, installVisualViewportVars } from '../visualViewport';

describe('visualViewport', () => {
  it('detects soft keyboard resize from visualViewport height delta', () => {
    expect(computeViewportSnapshot(390, 844, 430, 0)).toEqual({
      width: 390,
      height: 430,
      offsetTop: 0,
      keyboardOpen: true,
    });
    expect(computeViewportSnapshot(390, 844, 844, 0)).toEqual({
      width: 390,
      height: 844,
      offsetTop: 0,
      keyboardOpen: false,
    });
  });

  it('syncs --vvh, --vvo, and data-keyboard-open on visualViewport resize and cleans up listeners', () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockVv = {
      height: 430,
      offsetTop: 12,
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    const scrollTo = vi.fn();
    const fakeWin = {
      innerWidth: 390,
      innerHeight: 844,
      visualViewport: mockVv,
      scrollTo,
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(`win:${ev}`)) listeners.set(`win:${ev}`, new Set());
        listeners.get(`win:${ev}`)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(`win:${ev}`)?.delete(fn);
      },
    } as unknown as Window;

    const onChange = vi.fn();
    const handle = installVisualViewportVars(document, fakeWin, onChange);

    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('430px');
    expect(document.documentElement.style.getPropertyValue('--vvo')).toBe('12px');
    expect(document.documentElement.dataset.keyboardOpen).toBe('true');
    expect(onChange).toHaveBeenCalledWith({
      width: 390,
      height: 430,
      offsetTop: 12,
      keyboardOpen: true,
    });

    mockVv.height = 844;
    mockVv.offsetTop = 0;
    for (const fn of listeners.get('resize') ?? []) fn();

    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('844px');
    expect(document.documentElement.dataset.keyboardOpen).toBe('false');

    handle.dispose();
    expect(listeners.get('resize')?.size ?? 0).toBe(0);
  });
});
