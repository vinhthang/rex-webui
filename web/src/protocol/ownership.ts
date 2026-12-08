export type OwnershipMode = 'owner' | 'observer';

export const MOBILE_BREAKPOINT_PX = 900;

export function computeOwnershipAction(_viewportWidth: number, viewOnlyLocked = false): OwnershipMode {
  return viewOnlyLocked ? 'observer' : 'owner';
}

export interface BlockSize {
  cols: number;
  rows: number;
  cellWidthPx?: number;
  cellHeightPx?: number;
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
  private queueBySession = new Map<string, Promise<unknown>>();
  private desiredModeBySession = new Map<string, OwnershipMode>();

  constructor(deps: OwnershipDeps) {
    this.deps = deps;
  }

  private enqueue<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queueBySession.get(sessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.queueBySession.set(sessionId, next);
    void next.finally(() => {
      if (this.queueBySession.get(sessionId) === next) {
        this.queueBySession.delete(sessionId);
      }
    });
    return next;
  }

  syncViewport(
    sessionId: string,
    blockIds: string[],
    viewportWidth: number,
    viewOnlyLocked: boolean,
    cols: number,
    rows: number,
    cellWidthPx?: number,
    cellHeightPx?: number,
    sizesByBlock?: Record<string, BlockSize>,
  ): Promise<OwnershipMode> {
    const mode = computeOwnershipAction(viewportWidth, viewOnlyLocked);
    this.desiredModeBySession.set(sessionId, mode);

    return this.enqueue(sessionId, async () => {
      const prevOwned = this.ownedBySession.get(sessionId) ?? new Set<string>();

      if (mode === 'observer' || this.desiredModeBySession.get(sessionId) !== 'owner') {
        if (prevOwned.size > 0 && mode === 'observer') {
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

      if (this.desiredModeBySession.get(sessionId) !== 'owner') {
        return 'observer';
      }

      for (const blockId of blockIds) {
        const sz = sizesByBlock?.[blockId];
        const c = sz?.cols ?? cols;
        const r = sz?.rows ?? rows;
        const cw = sz?.cellWidthPx ?? cellWidthPx;
        const ch = sz?.cellHeightPx ?? cellHeightPx;
        if (c > 0 && r > 0) {
          await this.deps.resize(sessionId, blockId, c, r, cw, ch);
        }
      }
      return 'owner';
    });
  }

  releaseSession(sessionId: string): Promise<void> {
    this.desiredModeBySession.set(sessionId, 'observer');
    return this.enqueue(sessionId, async () => {
      const owned = this.ownedBySession.get(sessionId);
      if (owned && owned.size > 0) {
        await this.deps.disown(sessionId, Array.from(owned));
      }
      this.ownedBySession.delete(sessionId);
    });
  }

  /** Clears cached session ownership state so blocks are re-claimed after a control reconnect. */
  reset(): void {
    this.ownedBySession.clear();
    this.desiredModeBySession.clear();
  }
}
