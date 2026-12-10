import { describe, expect, it, vi } from 'vitest';
import { TileHub } from '../src/hub.ts';
import { IngestPipeline } from '../src/pipeline.ts';
import { FakeRepo } from './fixtures.ts';

const report = (mmsi: number, lon: number) => ({ mmsi, lat: 51.9, lon, cog: 1, sog: 1, heading: null, navStatus: 0 });

describe('IngestPipeline', () => {
  it('keeps the latest report per vessel, stamps, persists, then publishes', async () => {
    const repo = new FakeRepo();
    const hub = new TileHub();
    const publish = vi.spyOn(hub, 'publish');
    const p = new IngestPipeline(repo, hub, () => 5000);
    p.add(report(1, 4.40));
    p.add(report(1, 4.41));
    p.add(report(2, 4.42));
    await p.flush();
    expect(repo.rows.get(1)).toMatchObject({ lon: 4.41, updatedAt: 5000 });
    expect(publish).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ mmsi: 1, lon: 4.41 })]), 5000);
    expect(p.written).toBe(2);
  });

  it('retries a failed batch without clobbering newer reports', async () => {
    const repo = new FakeRepo();
    const p = new IngestPipeline(repo, new TileHub(), () => 1, () => {});
    repo.failNextUpsert = true;
    p.add(report(1, 4.40));
    const flushing = p.flush();
    p.add(report(1, 4.45)); // arrives during the failing write
    await flushing;
    await p.flush();
    expect(repo.rows.get(1)?.lon).toBe(4.45);
  });
});
