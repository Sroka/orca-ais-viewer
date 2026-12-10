import type { TileKey } from '@ais/shared';

export interface TileSubscriptionManagerOptions {
  /** Called with tiles that just became wanted. */
  onSubscribe: (tiles: TileKey[]) => void;
  /** Called with tiles whose last holder let go and whose grace period ran out. */
  onUnsubscribe: (tiles: TileKey[]) => void;
  /** How long an unreferenced tile stays subscribed, so quick pans don't thrash. */
  graceMs?: number;
}

/**
 * Ref-counted tile subscriptions with a release grace period.
 *
 * Holders `acquire`/`release` tiles (the map viewport is one holder, via
 * `setVisible`; others could pin a followed vessel's tile, say). A tile is
 * subscribed while its count is above zero, and for `graceMs` after it drops
 * to zero. Re-acquiring during the grace period cancels the release, so
 * panning back and forth never resubscribes.
 */
export class TileSubscriptionManager {
  private readonly refs = new Map<TileKey, number>();
  private readonly pendingRelease = new Map<TileKey, ReturnType<typeof setTimeout>>();
  private readonly subscribed = new Set<TileKey>();
  private visible = new Set<TileKey>();
  private readonly opts: Required<TileSubscriptionManagerOptions>;

  constructor(opts: TileSubscriptionManagerOptions) {
    this.opts = { graceMs: 5000, ...opts };
  }

  /** Replaces the viewport's tile set, acquiring new tiles and releasing old ones. */
  setVisible(tiles: Iterable<TileKey>): void {
    const next = new Set(tiles);
    const added = [...next].filter((t) => !this.visible.has(t));
    const removed = [...this.visible].filter((t) => !next.has(t));
    this.visible = next;
    this.acquire(added);
    this.release(removed);
  }

  acquire(tiles: readonly TileKey[]): void {
    const fresh: TileKey[] = [];
    for (const tile of tiles) {
      this.refs.set(tile, (this.refs.get(tile) ?? 0) + 1);
      const timer = this.pendingRelease.get(tile);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.pendingRelease.delete(tile);
      }
      if (!this.subscribed.has(tile)) {
        this.subscribed.add(tile);
        fresh.push(tile);
      }
    }
    if (fresh.length) this.opts.onSubscribe(fresh);
  }

  release(tiles: readonly TileKey[]): void {
    for (const tile of tiles) {
      const count = (this.refs.get(tile) ?? 0) - 1;
      if (count > 0) {
        this.refs.set(tile, count);
        continue;
      }
      this.refs.delete(tile);
      if (!this.subscribed.has(tile) || this.pendingRelease.has(tile)) continue;
      this.pendingRelease.set(
        tile,
        setTimeout(() => {
          this.pendingRelease.delete(tile);
          this.subscribed.delete(tile);
          this.opts.onUnsubscribe([tile]);
        }, this.opts.graceMs),
      );
    }
  }

  /** Tiles currently on screen. */
  get visibleTiles(): ReadonlySet<TileKey> {
    return this.visible;
  }

  /** Every tile with a live subscription, including those in their grace period. */
  get subscribedTiles(): ReadonlySet<TileKey> {
    return this.subscribed;
  }

  isInGrace(tile: TileKey): boolean {
    return this.pendingRelease.has(tile);
  }

  /** Releases everything immediately (e.g. on unmount). */
  dispose(): void {
    for (const timer of this.pendingRelease.values()) clearTimeout(timer);
    this.pendingRelease.clear();
    const all = [...this.subscribed];
    this.subscribed.clear();
    this.refs.clear();
    this.visible.clear();
    if (all.length) this.opts.onUnsubscribe(all);
  }
}
