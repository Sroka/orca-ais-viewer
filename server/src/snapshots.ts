import {
  VESSEL_FRESHNESS_MS,
  parseTileKey,
  tileBBox,
  tileKeyAt,
  type TileKey,
  type Vessel,
} from '@ais/shared';
import type { VesselRepository } from './db.ts';

export interface TileSnapshot {
  /** Server time when the query started; everything newer arrives as updates. */
  serverTime: number;
  vessels: Vessel[];
}

/**
 * Serves tile snapshots from PostGIS behind a short-lived cache with
 * single-flight, so a crowd of viewers opening the same harbour costs one
 * query per tile per `ttlMs`.
 */
export class SnapshotService {
  private readonly cache = new Map<TileKey, { expires: number; value: Promise<TileSnapshot> }>();

  private readonly repo: VesselRepository;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(repo: VesselRepository, ttlMs = 1000, now: () => number = Date.now) {
    this.repo = repo;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  get(tile: TileKey): Promise<TileSnapshot> {
    const t = this.now();
    const hit = this.cache.get(tile);
    if (hit && hit.expires > t) return hit.value;

    if (this.cache.size > 1000) {
      for (const [k, e] of this.cache) if (e.expires <= t) this.cache.delete(k);
    }

    const value = this.query(tile, t);
    this.cache.set(tile, { expires: t + this.ttlMs, value });
    value.catch(() => this.cache.delete(tile));
    return value;
  }

  private async query(tile: TileKey, serverTime: number): Promise<TileSnapshot> {
    const parsed = parseTileKey(tile);
    if (!parsed) throw new Error(`invalid tile ${tile}`);
    const rows = await this.repo.freshInBBox(tileBBox(parsed), serverTime - VESSEL_FRESHNESS_MS);
    // The envelope query also matches points on shared edges; keep exactly
    // the vessels this tile owns, matching the clients' tile math.
    return { serverTime, vessels: rows.filter((v) => tileKeyAt(v.lon, v.lat, parsed.z) === tile) };
  }
}
