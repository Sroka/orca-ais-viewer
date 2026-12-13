import postgres from 'postgres';
import type { BBox, Vessel } from '@ais/shared';

export interface VesselRepository {
  /**
   * Upserts the latest state per vessel. Reports not newer than the stored
   * one are ignored; returns the MMSIs actually written.
   */
  upsert(vessels: Vessel[]): Promise<number[]>;
  /** Vessels inside `bbox` whose last report is newer than `freshAfter` (epoch ms). */
  freshInBBox(bbox: BBox, freshAfter: number): Promise<Vessel[]>;
  /** Deletes vessels not heard from since `before`; returns how many. */
  pruneOlderThan(before: number): Promise<number>;
  close(): Promise<void>;
}

const SCHEMA = `
  CREATE EXTENSION IF NOT EXISTS postgis;
  CREATE TABLE IF NOT EXISTS vessels (
    mmsi        integer PRIMARY KEY,
    name        text,
    position    geometry(Point, 4326) NOT NULL,
    cog         real,
    sog         real,
    heading     smallint,
    nav_status  smallint,
    source      text,
    updated_at  timestamptz NOT NULL,   -- report time
    received_at timestamptz NOT NULL    -- ingest time
  );
  ALTER TABLE vessels ADD COLUMN IF NOT EXISTS source text;
  ALTER TABLE vessels ADD COLUMN IF NOT EXISTS received_at timestamptz NOT NULL DEFAULT now();
  CREATE INDEX IF NOT EXISTS vessels_position_gix ON vessels USING gist (position);
  CREATE INDEX IF NOT EXISTS vessels_updated_at_idx ON vessels (updated_at);
`;

interface Row {
  mmsi: number;
  name: string | null;
  lat: number;
  lon: number;
  cog: number | null;
  sog: number | null;
  heading: number | null;
  nav_status: number | null;
  source: string | null;
  updated_at: number;
  received_at: number;
}

export async function createPostgisRepository(url: string): Promise<VesselRepository> {
  const sql = postgres(url, { max: 10, onnotice: () => {} });
  await sql.unsafe(SCHEMA);

  return {
    async upsert(vessels) {
      if (vessels.length === 0) return [];
      const col = <T>(pick: (v: Vessel) => T) => vessels.map(pick);
      // One round trip per flush: unnest parallel arrays into rows.
      const rows = await sql<{ mmsi: number }[]>`
        INSERT INTO vessels (mmsi, name, position, cog, sog, heading, nav_status, source, updated_at, received_at)
        SELECT t.mmsi, t.name, ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326),
               t.cog, t.sog, t.heading, t.nav_status, t.source,
               to_timestamp(t.updated_at / 1000.0), to_timestamp(t.received_at / 1000.0)
        FROM unnest(
          ${col((v) => v.mmsi)}::int[],
          ${col((v) => v.name ?? null)}::text[],
          ${col((v) => v.lon)}::float8[],
          ${col((v) => v.lat)}::float8[],
          ${col((v) => v.cog)}::real[],
          ${col((v) => v.sog)}::real[],
          ${col((v) => v.heading)}::smallint[],
          ${col((v) => v.navStatus)}::smallint[],
          ${col((v) => v.source ?? null)}::text[],
          ${col((v) => v.updatedAt)}::float8[],
          ${col((v) => v.receivedAt)}::float8[]
        ) AS t(mmsi, name, lon, lat, cog, sog, heading, nav_status, source, updated_at, received_at)
        ON CONFLICT (mmsi) DO UPDATE SET
          name       = COALESCE(EXCLUDED.name, vessels.name),
          position   = EXCLUDED.position,
          cog        = EXCLUDED.cog,
          sog        = EXCLUDED.sog,
          heading    = EXCLUDED.heading,
          nav_status = EXCLUDED.nav_status,
          source     = EXCLUDED.source,
          updated_at = EXCLUDED.updated_at,
          received_at = EXCLUDED.received_at
        WHERE vessels.updated_at < EXCLUDED.updated_at
        RETURNING mmsi
      `;
      return rows.map((r) => r.mmsi);
    },

    async freshInBBox({ west, south, east, north }, freshAfter) {
      const rows = await sql<Row[]>`
        SELECT mmsi, name, ST_Y(position) AS lat, ST_X(position) AS lon,
               cog, sog, heading, nav_status, source,
               (extract(epoch FROM updated_at) * 1000)::float8 AS updated_at,
               (extract(epoch FROM received_at) * 1000)::float8 AS received_at
        FROM vessels
        WHERE position && ST_MakeEnvelope(${west}, ${south}, ${east}, ${north}, 4326)
          AND updated_at > to_timestamp(${freshAfter} / 1000.0)
      `;
      return rows.map(rowToVessel);
    },

    async pruneOlderThan(before) {
      const res = await sql`DELETE FROM vessels WHERE updated_at < to_timestamp(${before} / 1000.0)`;
      return res.count;
    },

    close: () => sql.end({ timeout: 5 }),
  };
}

function rowToVessel(r: Row): Vessel {
  return {
    mmsi: r.mmsi,
    ...(r.name ? { name: r.name } : {}),
    lat: r.lat,
    lon: r.lon,
    cog: r.cog,
    sog: r.sog,
    heading: r.heading,
    navStatus: r.nav_status,
    ...(r.source ? { source: r.source } : {}),
    updatedAt: Math.round(r.updated_at),
    receivedAt: Math.round(r.received_at),
  };
}
