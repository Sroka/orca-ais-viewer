import { VESSEL_FRESHNESS_MS, dataTileOf, type TileKey, type Vessel } from '@ais/shared';

/**
 * Absent-from-snapshot vessels updated this recently are kept: their update
 * may have been committed just after the snapshot query began. A vessel that
 * really left is removed anyway by the move update its old tile receives.
 */
const SNAPSHOT_RACE_MARGIN_MS = 5000;

interface TileEntry {
  members: Set<number>;
  /** Server time of the newest data received for this tile. */
  syncedAt: number;
  /** True once a snapshot arrived, so `syncedAt` is safe to use for deltas. */
  complete: boolean;
  /** Pinned tiles are subscribed and never evicted. */
  pinned: boolean;
}

export interface VesselStoreSnapshot {
  tiles: Array<{ tile: TileKey; syncedAt: number; complete: boolean }>;
  vessels: Vessel[];
}

/**
 * Client-side cache of vessels, partitioned by data tile.
 *
 * - Each vessel is stored once by MMSI and belongs to exactly one tile, the
 *   one its position falls in, so vessels on tile edges or crossing tiles are
 *   never duplicated.
 * - Tiles stay cached after unsubscribing, so panning back renders at once
 *   and resubscribes with `since` for a delta. Unpinned tiles are evicted LRU
 *   beyond `maxTiles`, and dropped once older than the freshness window,
 *   when all their data would be stale anyway.
 * - Older reports never overwrite newer ones, whatever order messages
 *   (snapshot vs. live update) arrive in.
 */
export class VesselStore {
  private readonly vessels = new Map<number, Vessel>();
  // Map iteration order doubles as LRU order (oldest first).
  private readonly tiles = new Map<TileKey, TileEntry>();
  private readonly listeners = new Set<() => void>();
  private _version = 0;
  private readonly maxTiles: number;

  constructor(maxTiles = 64) {
    this.maxTiles = maxTiles;
  }

  // --- subscription lifecycle -------------------------------------------

  /** Marks a tile as subscribed (creating its entry); returns `since` for a delta, if any. */
  pin(tile: TileKey): number | undefined {
    let entry = this.tiles.get(tile);
    if (entry) {
      entry.pinned = true;
    } else {
      entry = { members: new Set(), syncedAt: 0, complete: false, pinned: true };
      this.tiles.set(tile, entry);
      this.evictOverflow();
    }
    return entry.complete ? entry.syncedAt : undefined;
  }

  unpin(tile: TileKey): void {
    const entry = this.tiles.get(tile);
    if (!entry) return;
    entry.pinned = false;
    this.evictOverflow();
  }

  /** Marks tiles as recently used (call with what is on screen). */
  touch(tiles: Iterable<TileKey>): void {
    for (const tile of tiles) {
      const entry = this.tiles.get(tile);
      if (!entry) continue;
      this.tiles.delete(tile);
      this.tiles.set(tile, entry);
    }
  }

  // --- server data -------------------------------------------------------

  applySnapshot(tile: TileKey, serverTime: number, vessels: readonly Vessel[], present?: readonly number[]): void {
    const entry = this.tiles.get(tile);
    if (!entry) return; // evicted while the snapshot was in flight

    for (const v of vessels) this.upsert(v);

    const keep = new Set(present ?? vessels.map((v) => v.mmsi));
    for (const mmsi of [...entry.members]) {
      if (keep.has(mmsi)) continue;
      const v = this.vessels.get(mmsi);
      if (v && v.receivedAt > serverTime - SNAPSHOT_RACE_MARGIN_MS) continue;
      this.removeVessel(mmsi);
    }

    entry.syncedAt = Math.max(entry.syncedAt, serverTime);
    entry.complete = true;
    this.emit();
  }

  applyUpdate(tile: TileKey, serverTime: number, vessels: readonly Vessel[]): void {
    for (const v of vessels) this.upsert(v);
    const entry = this.tiles.get(tile);
    if (entry) entry.syncedAt = Math.max(entry.syncedAt, serverTime);
    this.emit();
  }

  /** Drops vessels and unpinned tiles older than the freshness window. */
  sweep(serverNow: number): void {
    const cutoff = serverNow - VESSEL_FRESHNESS_MS;
    let changed = false;
    for (const [mmsi, v] of this.vessels) {
      if (v.updatedAt <= cutoff) {
        this.removeVessel(mmsi);
        changed = true;
      }
    }
    for (const [tile, entry] of this.tiles) {
      if (!entry.pinned && entry.syncedAt <= cutoff) {
        this.dropTile(tile);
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

  *vesselsIn(tiles: Iterable<TileKey>): Iterable<Vessel> {
    for (const tile of tiles) {
      const entry = this.tiles.get(tile);
      if (!entry) continue;
      for (const mmsi of entry.members) {
        const v = this.vessels.get(mmsi);
        if (v) yield v;
      }
    }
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
      tiles: [...this.tiles].map(([tile, e]) => ({ tile, syncedAt: e.syncedAt, complete: e.complete })),
      vessels: [...this.vessels.values()],
    };
  }

  /** Restores a persisted cache, dropping anything already stale. */
  hydrate(snapshot: VesselStoreSnapshot, serverNow: number): void {
    const cutoff = serverNow - VESSEL_FRESHNESS_MS;
    for (const t of snapshot.tiles) {
      if (t.syncedAt <= cutoff || this.tiles.has(t.tile)) continue;
      this.tiles.set(t.tile, { members: new Set(), syncedAt: t.syncedAt, complete: t.complete, pinned: false });
    }
    for (const v of snapshot.vessels) if (v.updatedAt > cutoff) this.upsert(v);
    this.evictOverflow();
    this.emit();
  }

  // --- internals -----------------------------------------------------------

  private upsert(v: Vessel): void {
    const prev = this.vessels.get(v.mmsi);
    if (prev && prev.updatedAt > v.updatedAt) return;

    const tile = dataTileOf(v.lon, v.lat);
    const prevTile = prev ? dataTileOf(prev.lon, prev.lat) : undefined;
    if (prevTile !== undefined && prevTile !== tile) this.tiles.get(prevTile)?.members.delete(v.mmsi);

    const entry = this.tiles.get(tile);
    if (!entry) {
      // Moved somewhere we hold no data for: forget it rather than keep a ghost.
      this.vessels.delete(v.mmsi);
      return;
    }
    this.vessels.set(v.mmsi, prev?.name && !v.name ? { ...v, name: prev.name } : v);
    entry.members.add(v.mmsi);
  }

  private removeVessel(mmsi: number): void {
    const v = this.vessels.get(mmsi);
    if (!v) return;
    this.vessels.delete(mmsi);
    this.tiles.get(dataTileOf(v.lon, v.lat))?.members.delete(mmsi);
  }

  private dropTile(tile: TileKey): void {
    const entry = this.tiles.get(tile);
    if (!entry) return;
    for (const mmsi of entry.members) this.vessels.delete(mmsi);
    this.tiles.delete(tile);
  }

  private evictOverflow(): void {
    if (this.tiles.size <= this.maxTiles) return;
    let changed = false;
    for (const [tile, entry] of this.tiles) {
      if (this.tiles.size <= this.maxTiles) break;
      if (entry.pinned) continue;
      this.dropTile(tile);
      changed = true;
    }
    if (changed) this.emit();
  }

  private emit(): void {
    this._version++;
    for (const l of this.listeners) l();
  }
}
