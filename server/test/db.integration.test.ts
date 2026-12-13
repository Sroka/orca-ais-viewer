import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tileKeyAt, parseTileKey, tileBBox } from '@ais/shared';
import { createPostgisRepository, type VesselRepository } from '../src/db.ts';
import { vessel } from './fixtures.ts';

/**
 * Runs against a real PostGIS when TEST_DATABASE_URL is set, e.g.
 *   docker compose up -d db
 *   TEST_DATABASE_URL=postgres://ais:ais@localhost:5432/ais npm test
 * Uses MMSIs in a reserved test range and cleans them up.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('PostGIS repository', () => {
  let repo: VesselRepository;
  const base = 990_000_000;
  const now = Date.now();
  const bbox = tileBBox(parseTileKey(tileKeyAt(4.40, 51.90, 12))!);

  beforeAll(async () => {
    repo = await createPostgisRepository(url!);
    await repo.pruneOlderThan(0);
  });
  afterAll(async () => {
    await repo?.close();
  });

  it('upserts, keeps names, and never lets older reports win', async () => {
    expect(await repo.upsert([vessel(base + 1, 4.40, 51.90, now - 2000, { name: 'ALPHA', heading: 12 })])).toEqual([base + 1]);
    expect(await repo.upsert([vessel(base + 1, 4.401, 51.901, now - 1000, { source: 'test' })])).toEqual([base + 1]); // newer, no name
    expect(await repo.upsert([vessel(base + 1, 4.39, 51.89, now - 5000)])).toEqual([]); // older, ignored
    expect(await repo.upsert([vessel(base + 1, 4.401, 51.901, now - 1000)])).toEqual([]); // replay, ignored

    const [v] = (await repo.freshInBBox(bbox, now - 60_000)).filter((x) => x.mmsi === base + 1);
    expect(v).toMatchObject({ mmsi: base + 1, name: 'ALPHA', source: 'test', lon: 4.401, lat: 51.901, heading: null, updatedAt: now - 1000, receivedAt: now - 1000 });
  });

  it('filters by bounding box and freshness', async () => {
    await repo.upsert([
      vessel(base + 2, 4.40, 51.90, now - 10 * 60_000), // stale
      vessel(base + 3, 10.0, 51.90, now), // elsewhere
    ]);
    const mmsis = (await repo.freshInBBox(bbox, now - 2 * 60_000)).map((v) => v.mmsi);
    expect(mmsis).toContain(base + 1);
    expect(mmsis).not.toContain(base + 2);
    expect(mmsis).not.toContain(base + 3);
  });

  it('prunes old rows', async () => {
    expect(await repo.pruneOlderThan(now - 5 * 60_000)).toBeGreaterThanOrEqual(1);
    await repo.pruneOlderThan(now + 60_000);
  });
});
