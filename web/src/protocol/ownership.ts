export type OwnershipMode = 'owner' | 'observer';

export const MOBILE_BREAKPOINT_PX = 900;

export function computeOwnershipAction(viewportWidth: number, mobileClaimed: boolean): OwnershipMode {
  if (viewportWidth >= MOBILE_BREAKPOINT_PX) return 'owner';
  return mobileClaimed ? 'owner' : 'observer';
}

export interface OwnershipDeps {
  own: (sessionId: string, blockIds: string[]) => Promise<unknown>;
  disown: (sessionId: string, blockIds: string[]) => Promise<unknown>;
  resize: (
    sessionId: string,
    blockId: string,
    cols: number,
    rows: number,
    cellWidthPx?: number,
    cellHeightPx?: number,
  ) => Promise<unknown>;
}

/**
 * Coordinates desktop automatic block resize ownership vs non-destructive mobile observer mode.
 * Disowns deterministically when transitioning from owner -> observer (LIFO restore).
 */
export class OwnershipCoordinator {
  private readonly deps: OwnershipDeps;
  private ownedBySession = new Map<string, Set<string>>();

  constructor(deps: OwnershipDeps) {
    this.deps = deps;
  }

  async syncViewport(
    sessionId: string,
    blockIds: string[],
    viewportWidth: number,
    mobileClaimed: boolean,
    cols: number,
    rows: number,
    cellWidthPx?: number,
    cellHeightPx?: number,
  ): Promise<OwnershipMode> {
    const mode = computeOwnershipAction(viewportWidth, mobileClaimed);
    const prevOwned = this.ownedBySession.get(sessionId) ?? new Set<string>();

    if (mode === 'observer') {
      if (prevOwned.size > 0) {
        await this.deps.disown(sessionId, Array.from(prevOwned));
        this.ownedBySession.delete(sessionId);
      }
      return 'observer';
    }

    const toClaim = blockIds.filter((id) => !prevOwned.has(id));
    if (toClaim.length > 0) {
      await this.deps.own(sessionId, toClaim);
      const next = new Set(prevOwned);
      for (const id of toClaim) next.add(id);
      this.ownedBySession.set(sessionId, next);
    }

    for (const blockId of blockIds) {
      if (cols > 0 && rows > 0) {
        await this.deps.resize(sessionId, blockId, cols, rows, cellWidthPx, cellHeightPx);
      }
    }
    return 'owner';
  }

  async releaseSession(sessionId: string): Promise<void> {
    const owned = this.ownedBySession.get(sessionId);
    if (owned && owned.size > 0) {
      await this.deps.disown(sessionId, Array.from(owned));
    }
    this.ownedBySession.delete(sessionId);
  }
}
