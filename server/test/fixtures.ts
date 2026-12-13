import type { BBox, Vessel } from '@ais/shared';
import type { VesselRepository } from '../src/db.ts';

export const vessel = (mmsi: number, lon: number, lat: number, updatedAt: number, extra: Partial<Vessel> = {}): Vessel => ({
  mmsi,
  lat,
  lon,
  cog: 90,
  sog: 10,
  heading: null,
  navStatus: 0,
  updatedAt,
  receivedAt: updatedAt,
  ...extra,
});

/** In-memory VesselRepository with the same semantics as the PostGIS one. */
export class FakeRepo implements VesselRepository {
  rows = new Map<number, Vessel>();
  queries = 0;
  failNextUpsert = false;

  async upsert(vessels: Vessel[]) {
    if (this.failNextUpsert) {
      this.failNextUpsert = false;
      throw new Error('db down');
    }
    const written: number[] = [];
    for (const v of vessels) {
      const prev = this.rows.get(v.mmsi);
      if (prev && prev.updatedAt >= v.updatedAt) continue;
      this.rows.set(v.mmsi, { ...v, name: v.name ?? prev?.name });
      written.push(v.mmsi);
    }
    return written;
  }

  async freshInBBox(b: BBox, freshAfter: number) {
    this.queries++;
    return [...this.rows.values()].filter(
      (v) => v.lon >= b.west && v.lon <= b.east && v.lat >= b.south && v.lat <= b.north && v.updatedAt > freshAfter,
    );
  }

  async pruneOlderThan(before: number) {
    let n = 0;
    for (const [k, v] of this.rows) if (v.updatedAt < before) (this.rows.delete(k), n++);
    return n;
  }

  async close() {}
}
