import { describe, expect, it, vi } from 'vitest';
import { computeOwnershipAction } from '../ownership';

describe('Auto-Fit ownership vs optional View-Only lock', () => {
  it('defaults both desktop and mobile to owner auto-fit and disowns when View-Only is locked', async () => {
    const own = vi.fn(async () => {});
    const disown = vi.fn(async () => {});
    const resize = vi.fn(async () => {});

    expect(computeOwnershipAction(1440, false)).toBe('owner');
    expect(computeOwnershipAction(390, false)).toBe('owner');
    expect(computeOwnershipAction(390, true)).toBe('observer');
    expect(computeOwnershipAction(1440, true)).toBe('observer');

    const { OwnershipCoordinator } = await import('../ownership');
    const coord = new OwnershipCoordinator({ own, disown, resize });

    await coord.syncViewport('session:1', ['block:1'], 390, false, 45, 22, 9, 18);
    expect(own).toHaveBeenCalledWith('session:1', ['block:1']);
    expect(resize).toHaveBeenCalledWith('session:1', 'block:1', 45, 22, 9, 18);

    await coord.syncViewport('session:1', ['block:1'], 390, true, 45, 22, 9, 18);
    expect(disown).toHaveBeenCalledWith('session:1', ['block:1']);
  });

  it('serializes concurrent owner->observer toggles so stale own() cannot leave session owned or resized', async () => {
    let resolveOwn!: () => void;
    const own = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveOwn = res;
        }),
    );
    const disown = vi.fn(async () => {});
    const resize = vi.fn(async () => {});

    const { OwnershipCoordinator } = await import('../ownership');
    const coord = new OwnershipCoordinator({ own, disown, resize });

    const p1 = coord.syncViewport('session:1', ['block:1'], 1440, false, 80, 24);
    await vi.waitFor(() => expect(own).toHaveBeenCalledTimes(1));
    const p2 = coord.syncViewport('session:1', ['block:1'], 1440, true, 80, 24);

    resolveOwn();
    await Promise.all([p1, p2]);

    expect(disown).toHaveBeenCalledWith('session:1', ['block:1']);
    expect(resize).not.toHaveBeenCalled();
  });

  it('resizes each split pane to its own fitted cols and rows', async () => {
    const own = vi.fn(async () => {});
    const disown = vi.fn(async () => {});
    const resize = vi.fn(async () => {});

    const { OwnershipCoordinator } = await import('../ownership');
    const coord = new OwnershipCoordinator({ own, disown, resize });

    await coord.syncViewport(
      'session:1',
      ['b:1', 'b:2'],
      1440,
      false,
      80,
      24,
      undefined,
      undefined,
      {
        'b:1': { cols: 80, rows: 40 },
        'b:2': { cols: 50, rows: 40 },
      },
    );

    expect(resize).toHaveBeenCalledWith('session:1', 'b:1', 80, 40, undefined, undefined);
    expect(resize).toHaveBeenCalledWith('session:1', 'b:2', 50, 40, undefined, undefined);
  });

  it('clears cached ownership on reset() so subsequent syncViewport re-claims blocks after reconnect', async () => {
    const own = vi.fn(async () => {});
    const disown = vi.fn(async () => {});
    const resize = vi.fn(async () => {});

    const { OwnershipCoordinator } = await import('../ownership');
    const coord = new OwnershipCoordinator({ own, disown, resize });

    await coord.syncViewport('session:1', ['block:1'], 1440, false, 80, 24);
    await coord.syncViewport('session:1', ['block:1'], 1440, false, 80, 24);
    expect(own).toHaveBeenCalledTimes(1);

    (coord as { reset: () => void }).reset();
    await coord.syncViewport('session:1', ['block:1'], 1440, false, 80, 24);
    expect(own).toHaveBeenCalledTimes(2);
  });
});
