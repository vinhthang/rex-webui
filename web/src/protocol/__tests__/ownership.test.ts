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
});
