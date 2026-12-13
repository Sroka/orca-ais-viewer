import {
  VESSEL_FRESHNESS_MS,
  ancestorAt,
  childrenOf,
  parseTileKey,
  tileKey,
  tileKeyAt,
  type Tile,
  type TileKey,
  type Vessel,
} from '@ais/shared';

/**
 * A vessel absent from a snapshot but received this recently is kept: its
 * update may have been committed just after the snapshot query began. A
 * vessel that really left is removed anyway by the move update its old tile
 * receives.
 */
const SNAPSHOT_RACE_MARGIN_MS = 5000;

interface TileEntry {
  tile: Tile;
  /** Server time up to which this tile's data is known complete. */
  syncedAt: number;
  /** A snapshot arrived at some point, so `syncedAt` is meaningful. */
  complete: boolean;
  /** Subscribed with a snapshot on the current connection: ticks advance `syncedAt`. */
  live: boolean;
  /** Subscribed tiles are never evicted. */
  pinned: boolean;
}

export interface VesselStoreSnapshot {
  version: 2;
  tiles: Array<{ tile: TileKey; syncedAt: number; complete: boolean }>;
  vessels: Vessel[];
}

/**
 * Client-side cache of vessels and of the tiles they were loaded through,
 * across tile zoom levels.
 *
 * - Vessels are stored once, by MMSI. Tile membership is not stored: a
 *   vessel is "in" every cached tile that contains its position, at whatever
 *   zoom. So a z12 tile and its z14 descendants share one copy of each
 *   vessel, and a cached parent renders its children instantly on zoom-in.
 * - A tile is resynced with `since` = the newest point up to which its area
 *   is known complete: from itself, any cached ancestor, or all four cached
 *   children. Zooming in or out therefore costs a delta, not a refetch.
 * - Tiles stay cached after unsubscribing. Unpinned tiles are evicted LRU
 *   beyond `maxTiles` and dropped once older than the freshness window, when
 *   everything they could vouch for is stale anyway. Vessels outside every
 *   cached tile are dropped with them.
 * - Older reports never overwrite newer ones, whatever order snapshots and
 *   live updates arrive in.
 */
export class VesselStore {
  private readonly vessels = new Map<number, Vessel>();
  // Map iteration order doubles as LRU order (oldest first).
  private readonly tiles = new Map<TileKey, TileEntry>();
  /** Cached tiles per zoom, to test coverage without scanning every tile. */
  private readonly zoomCounts = new Map<number, number>();
  private readonly listeners = new Set<() => void>();
  private _version = 0;
  private readonly maxTiles: number;

  constructor(maxTiles = 64) {
    this.maxTiles = maxTiles;
  }

  // --- subscription lifecycle -------------------------------------------

  /** Marks a tile as subscribed (creating it); returns `since` for a delta, if the area is covered. */
  pin(key: TileKey): number | undefined {
    const entry = this.tiles.get(key) ?? this.addTile(key);
    if (!entry) return undefined;
    entry.pinned = true;
    entry.live = false;
    this.evictOverflow();
    return this.coveredSince(entry.tile);
  }

  unpin(key: TileKey): void {
    const entry = this.tiles.get(key);
    if (!entry) return;
    entry.pinned = false;
    entry.live = false;
    this.evictOverflow();
  }

  /** The connection dropped: nothing is live until resubscribed. */
  connectionLost(): void {
    for (const entry of this.tiles.values()) entry.live = false;
  }

  /** Marks tiles as recently used (call with what is on screen). */
  touch(keys: Iterable<TileKey>): void {
    for (const key of keys) {
      const entry = this.tiles.get(key);
      if (!entry) continue;
      this.tiles.delete(key);
      this.tiles.set(key, entry);
    }
  }

  // --- server data -------------------------------------------------------

  applySnapshot(key: TileKey, serverTime: number, vessels: readonly Vessel[], present?: readonly number[]): void {
    const entry = this.tiles.get(key);
    if (!entry) return; // evicted while the snapshot was in flight

    for (const v of vessels) this.upsert(v);

    const keep = new Set(present ?? vessels.map((v) => v.mmsi));
    for (const v of [...this.vessels.values()]) {
      if (keep.has(v.mmsi) || !this.inTile(v, entry.tile)) continue;
      if (v.receivedAt > serverTime - SNAPSHOT_RACE_MARGIN_MS) continue;
      this.vessels.delete(v.mmsi);
    }

    entry.syncedAt = Math.max(entry.syncedAt, serverTime);
    entry.complete = true;
    entry.live = entry.pinned;
    this.emit();
  }

  applyUpdate(key: TileKey, serverTime: number, vessels: readonly Vessel[]): void {
    for (const v of vessels) this.upsert(v);
    const entry = this.tiles.get(key);
    if (entry?.live) entry.syncedAt = Math.max(entry.syncedAt, serverTime);
    this.emit();
  }

  /** Everything published before `serverTime` has arrived: live tiles are in sync up to it. */
  tick(serverTime: number): void {
    for (const entry of this.tiles.values()) if (entry.live) entry.syncedAt = Math.max(entry.syncedAt, serverTime);
  }

  /** Drops vessels and unpinned tiles older than the freshness window. */
  sweep(serverNow: number): void {
    const cutoff = serverNow - VESSEL_FRESHNESS_MS;
    let changed = false;
    for (const [mmsi, v] of this.vessels) {
      if (v.updatedAt <= cutoff) {
        this.vessels.delete(mmsi);
        changed = true;
      }
    }
    for (const [key, entry] of this.tiles) {
      if (!entry.pinned && entry.syncedAt <= cutoff) {
        this.dropTile(key);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  // --- reads ---------------------------------------------------------------

  get version(): number {
    return this._version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(mmsi: number): Vessel | undefined {
    return this.vessels.get(mmsi);
  }

  /** Vessels inside any of `keys`, all tiles at zoom `z`. */
  vesselsIn(z: number, keys: ReadonlySet<TileKey>): Vessel[] {
    const out: Vessel[] = [];
    if (keys.size === 0) return out;
    for (const v of this.vessels.values()) if (keys.has(tileKeyAt(v.lon, v.lat, z))) out.push(v);
    return out;
  }

  get cachedTiles(): TileKey[] {
    return [...this.tiles.keys()];
  }

  get size(): number {
    return this.vessels.size;
  }

  // --- persistence ---------------------------------------------------------

  toSnapshot(): VesselStoreSnapshot {
    return {
      version: 2,
      tiles: [...this.tiles].map(([tile, e]) => ({ tile, syncedAt: e.syncedAt, complete: e.complete })),
      vessels: [...this.vessels.values()],
    };
  }

  /** Restores a persisted cache, dropping anything already stale. */
  hydrate(snapshot: VesselStoreSnapshot, serverNow: number): void {
    if (snapshot.version !== 2) return;
    const cutoff = serverNow - VESSEL_FRESHNESS_MS;
    for (const t of snapshot.tiles) {
      if (t.syncedAt <= cutoff || this.tiles.has(t.tile)) continue;
      const entry = this.addTile(t.tile);
      if (entry) Object.assign(entry, { syncedAt: t.syncedAt, complete: t.complete });
    }
    for (const v of snapshot.vessels) if (v.updatedAt > cutoff) this.upsert(v);
    this.evictOverflow();
    this.emit();
  }

  // --- internals -----------------------------------------------------------

  /** Newest time up to which `tile`'s whole area is known complete. */
  private coveredSince(tile: Tile): number | undefined {
    let best: number | undefined;
    const consider = (t: number) => (best = best === undefined ? t : Math.max(best, t));

    const self = this.tiles.get(tileKey(tile));
    if (self?.complete) consider(self.syncedAt);

    for (const z of this.zoomCounts.keys()) {
      if (z >= tile.z) continue;
      const parent = this.tiles.get(tileKey(ancestorAt(tile, z)));
      if (parent?.complete) consider(parent.syncedAt);
    }

    const children = childrenOf(tile).map((c) => this.tiles.get(tileKey(c)));
    if (children.every((c) => c?.complete)) consider(Math.min(...children.map((c) => c!.syncedAt)));

    return best;
  }

  private addTile(key: TileKey): TileEntry | undefined {
    const tile = parseTileKey(key);
    if (!tile) return undefined;
    const entry: TileEntry = { tile, syncedAt: 0, complete: false, live: false, pinned: false };
    this.tiles.set(key, entry);
    this.zoomCounts.set(tile.z, (this.zoomCounts.get(tile.z) ?? 0) + 1);
    return entry;
  }

  private inTile(v: Vessel, tile: Tile): boolean {
    return tileKeyAt(v.lon, v.lat, tile.z) === tileKey(tile);
  }

  /** Is the position inside some cached tile? */
  private covered(v: Vessel): boolean {
    for (const z of this.zoomCounts.keys()) if (this.tiles.has(tileKeyAt(v.lon, v.lat, z))) return true;
    return false;
  }

  private upsert(v: Vessel): void {
    const prev = this.vessels.get(v.mmsi);
    if (prev && prev.updatedAt > v.updatedAt) return;
    if (!this.covered(v)) {
      // Moved somewhere we hold no data for: forget it rather than keep a ghost.
      this.vessels.delete(v.mmsi);
      return;
    }
    this.vessels.set(v.mmsi, prev?.name && !v.name ? { ...v, name: prev.name } : v);
  }

  private dropTile(key: TileKey): void {
    const entry = this.tiles.get(key);
    if (!entry) return;
    this.tiles.delete(key);
    const left = (this.zoomCounts.get(entry.tile.z) ?? 1) - 1;
    if (left > 0) this.zoomCounts.set(entry.tile.z, left);
    else this.zoomCounts.delete(entry.tile.z);
    for (const [mmsi, v] of this.vessels) {
      if (this.inTile(v, entry.tile) && !this.covered(v)) this.vessels.delete(mmsi);
    }
  }

  private evictOverflow(): void {
    if (this.tiles.size <= this.maxTiles) return;
    let changed = false;
    for (const [key, entry] of this.tiles) {
      if (this.tiles.size <= this.maxTiles) break;
      if (entry.pinned) continue;
      this.dropTile(key);
      changed = true;
    }
    if (changed) this.emit();
  }

  private emit(): void {
    this._version++;
    for (const l of this.listeners) l();
  }
}
