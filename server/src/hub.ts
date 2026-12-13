import { tileKeyAt, type ServerMessage, type TileKey, type Vessel } from '@ais/shared';

export interface Subscriber {
  send(data: string): void;
}

/**
 * In-process pub/sub keyed by tile, where viewers subscribe at whatever tile
 * zoom their camera needs. A published vessel goes to the tile containing it
 * at every zoom level that currently has subscribers (at most a handful), and
 * each tile's batch is serialised once, however many viewers watch it.
 *
 * A vessel that moves from tile A to tile B is published to both, so viewers
 * of A see it leave instead of keeping a ghost until it goes stale.
 */
export class TileHub {
  private readonly subscribers = new Map<TileKey, Set<Subscriber>>();
  /** Number of subscribed tiles per zoom level. */
  private readonly zoomTiles = new Map<number, number>();
  private readonly lastPosition = new Map<number, { lon: number; lat: number }>();

  subscribe(subscriber: Subscriber, tile: TileKey): void {
    let set = this.subscribers.get(tile);
    if (!set) {
      this.subscribers.set(tile, (set = new Set()));
      const z = zoomOf(tile);
      this.zoomTiles.set(z, (this.zoomTiles.get(z) ?? 0) + 1);
    }
    set.add(subscriber);
  }

  unsubscribe(subscriber: Subscriber, tile: TileKey): void {
    const set = this.subscribers.get(tile);
    if (!set) return;
    set.delete(subscriber);
    if (set.size > 0) return;
    this.subscribers.delete(tile);
    const z = zoomOf(tile);
    const left = (this.zoomTiles.get(z) ?? 1) - 1;
    if (left > 0) this.zoomTiles.set(z, left);
    else this.zoomTiles.delete(z);
  }

  publish(vessels: readonly Vessel[], serverTime: number): void {
    const byTile = new Map<TileKey, Vessel[]>();
    const add = (tile: TileKey, v: Vessel) => {
      if (!this.subscribers.has(tile)) return;
      const list = byTile.get(tile);
      if (!list) byTile.set(tile, [v]);
      else if (list.at(-1) !== v) list.push(v);
    };

    for (const v of vessels) {
      const prev = this.lastPosition.get(v.mmsi);
      for (const z of this.zoomTiles.keys()) {
        add(tileKeyAt(v.lon, v.lat, z), v);
        if (prev) add(tileKeyAt(prev.lon, prev.lat, z), v);
      }
      this.lastPosition.set(v.mmsi, { lon: v.lon, lat: v.lat });
    }

    for (const [tile, list] of byTile) {
      const msg: ServerMessage = { type: 'update', tile, serverTime, vessels: list };
      const data = JSON.stringify(msg);
      for (const s of this.subscribers.get(tile)!) s.send(data);
    }
  }

  get stats() {
    let subscriptions = 0;
    for (const set of this.subscribers.values()) subscriptions += set.size;
    return {
      tiles: this.subscribers.size,
      subscriptions,
      zooms: Object.fromEntries(this.zoomTiles),
      trackedVessels: this.lastPosition.size,
    };
  }
}

function zoomOf(tile: TileKey): number {
  return Number(tile.slice(0, tile.indexOf('/')));
}
