import { describe, expect, it, vi } from 'vitest';
import { computeOwnershipAction } from '../ownership';

describe('non-destructive mobile Observer Mode vs Desktop ownership', () => {
  it('claims block ownership automatically on desktop >= 900px and skips own_block on mobile < 900px unless claimed', async () => {
    const own = vi.fn(async () => {});
    const disown = vi.fn(async () => {});
    const resize = vi.fn(async () => {});

    // Desktop auto-claims
    expect(computeOwnershipAction(1440, false)).toBe('owner');
    // Mobile defaults to non-destructive observer
    expect(computeOwnershipAction(390, false)).toBe('observer');
    // Mobile overrides when explicitly toggled
    expect(computeOwnershipAction(390, true)).toBe('owner');

    const { OwnershipCoordinator } = await import('../ownership');
    const coord = new OwnershipCoordinator({ own, disown, resize });

    await coord.syncViewport('session:1', ['block:1'], 390, false, 45, 28, 9, 18);
    expect(own).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();

    await coord.syncViewport('session:1', ['block:1'], 390, true, 45, 28, 9, 18);
    expect(own).toHaveBeenCalledWith('session:1', ['block:1']);
    expect(resize).toHaveBeenCalledWith('session:1', 'block:1', 45, 28, 9, 18);

    await coord.syncViewport('session:1', ['block:1'], 390, false, 45, 28, 9, 18);
    expect(disown).toHaveBeenCalledWith('session:1', ['block:1']);
  });
});
