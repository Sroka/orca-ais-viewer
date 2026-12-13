import { describe, expect, it } from 'vitest';
import { ancestorAt, childrenOf, parseTileKey, tileKey, type TileKey } from '@ais/shared';
import { VesselStore } from './VesselStore';
import { T1, T2, T3, inTile, v } from './testUtils';

const NOW = 10_000_000;
const zoomOf = (key: TileKey) => parseTileKey(key)!.z;
const mmsis = (store: VesselStore, tiles: TileKey[]) =>
  store
    .vesselsIn(zoomOf(tiles[0]!), new Set(tiles))
    .map((x) => x.mmsi)
    .sort();
const children = (key: TileKey) => childrenOf(parseTileKey(key)!).map(tileKey);

describe('VesselStore', () => {
  it('applies a snapshot and live updates to a pinned tile', () => {
    const s = new VesselStore();
    expect(s.pin(T1)).toBeUndefined(); // nothing cached yet: full snapshot
    s.applySnapshot(T1, NOW, [v(1, T1, NOW - 10), v(2, T1, NOW - 20)]);
    s.applyUpdate(T1, NOW + 1000, [v(3, T1, NOW + 1000)]);
    expect(mmsis(s, [T1])).toEqual([1, 2, 3]);
    s.unpin(T1);
    expect(s.pin(T1)).toBe(NOW + 1000); // complete: resubscribe as delta
  });

  it('advances the sync point of quiet live tiles on ticks only', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.tick(NOW - 1); // before the snapshot: not live yet
    s.applySnapshot(T1, NOW, []);
    s.tick(NOW + 5000);
    s.connectionLost();
    s.tick(NOW + 9000); // a tick after a drop can't vouch for the gap
    s.unpin(T1);
    expect(s.pin(T1)).toBe(NOW + 5000);
  });

  it('never lets an older report overwrite a newer one', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applyUpdate(T1, NOW, [v(1, T1, NOW, { sog: 5 })]);
    s.applySnapshot(T1, NOW - 500, [v(1, T1, NOW - 500, { sog: 1 })]); // late snapshot
    expect(s.get(1)?.sog).toBe(5);
  });

  it('keeps one copy per vessel as it moves between tiles', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.pin(T2);
    s.applyUpdate(T1, NOW, [v(1, T1, NOW)]);
    s.applyUpdate(T1, NOW + 1, [v(1, T2, NOW + 1)]); // published to old + new tile
    s.applyUpdate(T2, NOW + 1, [v(1, T2, NOW + 1)]);
    expect(mmsis(s, [T1])).toEqual([]);
    expect(mmsis(s, [T2])).toEqual([1]);
    expect(s.size).toBe(1);
  });

  it('forgets vessels that move outside every cached tile', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applyUpdate(T1, NOW, [v(1, T1, NOW)]);
    s.applyUpdate(T1, NOW + 1, [v(1, T3, NOW + 1)]);
    expect(s.size).toBe(0);
  });

  it('removes vessels absent from a full snapshot, but not ones received after it', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applyUpdate(T1, NOW - 60_000, [v(1, T1, NOW - 60_000)]);
    s.applyUpdate(T1, NOW + 100, [v(2, T1, NOW + 100)]); // raced the snapshot query
    s.applySnapshot(T1, NOW, [v(3, T1, NOW - 5)]);
    expect(mmsis(s, [T1])).toEqual([2, 3]);
  });

  it('reconciles a delta snapshot using the membership list', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applySnapshot(T1, NOW, [v(1, T1, NOW - 100), v(2, T1, NOW - 100)]);
    s.unpin(T1);
    expect(s.pin(T1)).toBe(NOW);
    // Vessel 2 left meanwhile, 1 is unchanged, 4 is new.
    s.applySnapshot(T1, NOW + 30_000, [v(4, T1, NOW + 20_000)], [1, 4]);
    expect(mmsis(s, [T1])).toEqual([1, 4]);
  });

  it('sweeps stale vessels and stale unpinned tiles', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.pin(T2);
    s.applySnapshot(T1, NOW, [v(1, T1, NOW - 119_000), v(2, T1, NOW - 121_000)]);
    s.applySnapshot(T2, NOW - 130_000, []);
    s.unpin(T2);
    s.sweep(NOW);
    expect(mmsis(s, [T1])).toEqual([1]);
    expect(s.cachedTiles).toEqual([T1]);
  });

  it('evicts least recently used unpinned tiles beyond capacity', () => {
    const s = new VesselStore(2);
    for (const t of [T1, T2]) {
      s.pin(t);
      s.applySnapshot(t, NOW, [v(t === T1 ? 1 : 2, t, NOW)]);
      s.unpin(t);
    }
    s.touch([T1]); // T2 is now the LRU
    s.pin(T3);
    expect(s.cachedTiles.sort()).toEqual([T1, T3].sort());
    expect(s.get(2)).toBeUndefined();
    expect(s.get(1)).toBeDefined();
  });

  it('never evicts pinned tiles', () => {
    const s = new VesselStore(1);
    s.pin(T1);
    s.pin(T2);
    expect(s.cachedTiles.sort()).toEqual([T1, T2]);
  });

  it('round-trips through a persisted snapshot, dropping stale data', () => {
    const a = new VesselStore();
    a.pin(T1);
    a.applySnapshot(T1, NOW, [v(1, T1, NOW - 1000, { name: 'ALPHA' }), v(2, T1, NOW - 100_000)]);
    const b = new VesselStore();
    b.hydrate(JSON.parse(JSON.stringify(a.toSnapshot())), NOW + 30_000);
    expect(b.get(1)?.name).toBe('ALPHA');
    expect(b.get(2)).toBeUndefined();
    expect(b.pin(T1)).toBe(NOW); // resumes as a delta
  });

  it('keeps the name when a later report lacks it', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applyUpdate(T1, NOW, [v(1, T1, NOW, { name: 'ALPHA' })]);
    s.applyUpdate(T1, NOW + 1, [{ ...v(1, T1, NOW + 1), ...inTile(T1, 0.4, 0.4) }]);
    expect(s.get(1)?.name).toBe('ALPHA');
  });
});

describe('VesselStore across tile zoom levels', () => {
  const [C0, C1, C2, C3] = children(T1) as [TileKey, TileKey, TileKey, TileKey];

  it('serves a zoomed-in child from its cached parent, then resyncs it as a delta', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applySnapshot(T1, NOW, [v(1, C0, NOW), v(2, C3, NOW)]);
    // Zoom in: the child is drawn before any reply and asks only for changes.
    expect(s.pin(C0)).toBe(NOW);
    expect(mmsis(s, [C0])).toEqual([1]);
    expect(mmsis(s, [C3])).toEqual([2]);
    expect(s.size).toBe(2); // shared, not copied
  });

  it('resyncs a zoomed-out parent as a delta when all four children are cached', () => {
    const s = new VesselStore();
    [C0, C1, C2, C3].forEach((c, i) => {
      s.pin(c);
      s.applySnapshot(c, NOW + i * 1000, [v(i + 1, c, NOW)]);
    });
    expect(s.pin(T1)).toBe(NOW); // oldest child bounds what is known
    expect(mmsis(s, [T1])).toEqual([1, 2, 3, 4]);
  });

  it('asks for a full snapshot when children cover only part of the parent', () => {
    const s = new VesselStore();
    s.pin(C0);
    s.applySnapshot(C0, NOW, [v(1, C0, NOW)]);
    expect(s.pin(T1)).toBeUndefined();
    expect(mmsis(s, [T1])).toEqual([1]); // still drawn instantly
  });

  it('uses a grand-ancestor too', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applySnapshot(T1, NOW, []);
    const grandchild = tileKey(childrenOf(parseTileKey(C2)!)[1]!);
    expect(tileKey(ancestorAt(parseTileKey(grandchild)!, 12))).toBe(T1);
    expect(s.pin(grandchild)).toBe(NOW);
  });

  it('reconciles a child snapshot without touching vessels elsewhere in the parent', () => {
    const s = new VesselStore();
    s.pin(T1);
    s.applySnapshot(T1, NOW, [v(1, C0, NOW - 60_000), v(2, C3, NOW - 60_000)]);
    s.pin(C0);
    s.applySnapshot(C0, NOW + 1000, [], []); // vessel 1 left C0
    expect(s.get(1)).toBeUndefined();
    expect(s.get(2)).toBeDefined();
  });

  it('keeps vessels still covered by another tile when one is evicted', () => {
    const s = new VesselStore(1);
    s.pin(T1);
    s.applySnapshot(T1, NOW, [v(1, C0, NOW)]);
    s.pin(C0);
    s.unpin(T1); // over capacity: the parent goes, the pinned child stays
    expect(s.cachedTiles).toEqual([C0]);
    expect(s.get(1)).toBeDefined();
  });
});
