import { describe, expect, it, vi } from 'vitest';
import type { PositionReport } from '../src/ais/parse.ts';
import { TileHub } from '../src/hub.ts';
import { IngestPipeline } from '../src/pipeline.ts';
import { FakeRepo } from './fixtures.ts';

const pos = (mmsi: number, lon: number, updatedAt: number): { kind: 'position'; report: PositionReport } => ({
  kind: 'position',
  report: { mmsi, lat: 51.9, lon, cog: 1, sog: 1, heading: null, navStatus: 0, updatedAt },
});

describe('IngestPipeline', () => {
  it('keeps the newest report per vessel, persists, then publishes with the receive time', async () => {
    const repo = new FakeRepo();
    const hub = new TileHub();
    const publish = vi.spyOn(hub, 'publish');
    const p = new IngestPipeline(repo, hub, () => 5000);
    p.add(pos(1, 4.41, 200));
    p.add(pos(1, 4.40, 100)); // older, arrives late
    p.add(pos(2, 4.42, 300));
    await p.flush();
    expect(repo.rows.get(1)).toMatchObject({ lon: 4.41, updatedAt: 200, receivedAt: 5000 });
    expect(publish).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ mmsi: 1, lon: 4.41 })]), 5000);
    expect(p.written).toBe(2);
  });

  it('publishes only what the database accepted as newer', async () => {
    const repo = new FakeRepo();
    const hub = new TileHub();
    const publish = vi.spyOn(hub, 'publish');
    const p = new IngestPipeline(repo, hub, () => 5000);
    p.add(pos(1, 4.41, 200));
    await p.flush();
    p.add(pos(1, 4.41, 200)); // snapshot replay of the same report
    p.add(pos(2, 4.42, 300));
    await p.flush();
    expect(publish.mock.calls[1]?.[0].map((v) => v.mmsi)).toEqual([2]);
  });

  it('attaches names learned from static data', async () => {
    const repo = new FakeRepo();
    const p = new IngestPipeline(repo, new TileHub(), () => 1);
    p.add({ kind: 'static', mmsi: 1, name: 'ALPHA' });
    p.add(pos(1, 4.40, 1));
    await p.flush();
    expect(repo.rows.get(1)?.name).toBe('ALPHA');
  });

  it('retries a failed batch without clobbering newer reports', async () => {
    const repo = new FakeRepo();
    const p = new IngestPipeline(repo, new TileHub(), () => 1, () => {});
    repo.failNextUpsert = true;
    p.add(pos(1, 4.40, 1));
    const flushing = p.flush();
    p.add(pos(1, 4.45, 2)); // arrives during the failing write
    await flushing;
    await p.flush();
    expect(repo.rows.get(1)?.lon).toBe(4.45);
  });
});
