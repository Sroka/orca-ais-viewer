import { describe, expect, it } from 'vitest';
import { tileKeyAt } from '@ais/shared';
import { SnapshotService } from '../src/snapshots.ts';
import { FakeRepo, vessel } from './fixtures.ts';

describe('SnapshotService', () => {
  it('returns only fresh vessels owned by the tile', async () => {
    const repo = new FakeRepo();
    const now = 1_000_000;
    const tile = tileKeyAt(4.40, 51.90, 12);
    await repo.upsert([
      vessel(1, 4.40, 51.90, now - 1000),
      vessel(2, 4.40, 51.90, now - 3 * 60_000), // stale
      vessel(3, 4.60, 51.90, now), // other tile
    ]);
    const snap = await new SnapshotService(repo, 1000, () => now).get(tile);
    expect(snap.serverTime).toBe(now);
    expect(snap.vessels.map((v) => v.mmsi)).toEqual([1]);
  });

  it('coalesces concurrent and repeated requests within the TTL', async () => {
    const repo = new FakeRepo();
    let now = 0;
    const svc = new SnapshotService(repo, 1000, () => now);
    const tile = tileKeyAt(4.40, 51.90, 12);
    await Promise.all([svc.get(tile), svc.get(tile), svc.get(tile)]);
    now = 999;
    await svc.get(tile);
    expect(repo.queries).toBe(1);
    now = 1000;
    await svc.get(tile);
    expect(repo.queries).toBe(2);
  });
});
