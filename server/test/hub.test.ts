import { describe, expect, it } from 'vitest';
import { tileKeyAt, type ServerMessage } from '@ais/shared';
import { TileHub, type Subscriber } from '../src/hub.ts';
import { vessel } from './fixtures.ts';

const recorder = () => {
  const got: ServerMessage[] = [];
  const sub: Subscriber = { send: (d) => got.push(JSON.parse(d)) };
  return { sub, got };
};

const A = tileKeyAt(4.40, 51.90, 12);
const B = tileKeyAt(4.50, 51.90, 12);

describe('TileHub', () => {
  it('delivers updates only to subscribers of the vessel tile', () => {
    const hub = new TileHub();
    const a = recorder();
    const b = recorder();
    hub.subscribe(a.sub, A);
    hub.subscribe(b.sub, B);
    hub.publish([vessel(1, 4.40, 51.90, 1000)], 1000);
    expect(a.got).toEqual([{ type: 'update', tile: A, serverTime: 1000, vessels: [vessel(1, 4.40, 51.90, 1000)] }]);
    expect(b.got).toEqual([]);
  });

  it('serialises once per tile and batches vessels of the same tile', () => {
    const hub = new TileHub();
    const sends: string[] = [];
    const s1: Subscriber = { send: (d) => sends.push(d) };
    const s2: Subscriber = { send: (d) => sends.push(d) };
    hub.subscribe(s1, A);
    hub.subscribe(s2, A);
    hub.publish([vessel(1, 4.40, 51.90, 1), vessel(2, 4.401, 51.901, 1)], 1);
    expect(sends).toHaveLength(2);
    expect(sends[0]).toBe(sends[1]); // same string instance content
    expect((JSON.parse(sends[0]!) as { vessels: unknown[] }).vessels).toHaveLength(2);
  });

  it('notifies the old tile when a vessel moves out of it', () => {
    const hub = new TileHub();
    const a = recorder();
    hub.publish([vessel(1, 4.40, 51.90, 1)], 1);
    hub.subscribe(a.sub, A);
    hub.publish([vessel(1, 4.50, 51.90, 2)], 2);
    expect(a.got).toHaveLength(1);
    expect(a.got[0]).toMatchObject({ tile: A, vessels: [{ mmsi: 1, lon: 4.5 }] });
  });

  it('cleans up empty tiles on unsubscribe', () => {
    const hub = new TileHub();
    const a = recorder();
    hub.subscribe(a.sub, A);
    hub.unsubscribe(a.sub, A);
    hub.publish([vessel(1, 4.40, 51.90, 1)], 1);
    expect(a.got).toEqual([]);
    expect(hub.stats.tiles).toBe(0);
  });
});

describe('TileHub with mixed zoom levels', () => {
  it('delivers a vessel to subscribed tiles at every zoom that contains it', () => {
    const hub = new TileHub();
    const coarse = recorder();
    const fine = recorder();
    const elsewhere = recorder();
    hub.subscribe(coarse.sub, tileKeyAt(4.40, 51.90, 12));
    hub.subscribe(fine.sub, tileKeyAt(4.40, 51.90, 15));
    hub.subscribe(elsewhere.sub, tileKeyAt(4.43, 51.90, 15)); // same z12 tile, other z15 tile
    hub.publish([vessel(1, 4.40, 51.90, 1)], 1);
    expect(coarse.got).toHaveLength(1);
    expect(fine.got).toHaveLength(1);
    expect(elsewhere.got).toHaveLength(0);
    expect(hub.stats.zooms).toEqual({ 12: 1, 15: 2 });
  });

  it('tells a fine tile when a vessel leaves it within the same coarse tile', () => {
    const hub = new TileHub();
    const fine = recorder();
    hub.subscribe(fine.sub, tileKeyAt(4.40, 51.90, 15));
    hub.publish([vessel(1, 4.40, 51.90, 1)], 1);
    hub.publish([vessel(1, 4.43, 51.90, 2)], 2);
    expect(fine.got.map((m) => m.type === 'update' && m.vessels[0]?.lon)).toEqual([4.40, 4.43]);
  });

  it('forgets a zoom level once its last tile is unsubscribed', () => {
    const hub = new TileHub();
    const a = recorder();
    hub.subscribe(a.sub, tileKeyAt(4.40, 51.90, 14));
    hub.unsubscribe(a.sub, tileKeyAt(4.40, 51.90, 14));
    expect(hub.stats.zooms).toEqual({});
  });
});
