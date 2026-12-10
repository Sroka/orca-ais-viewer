import { dataTileOf, type ServerMessage, type TileKey, type Vessel } from '@ais/shared';

export interface Subscriber {
  send(data: string): void;
}

/**
 * In-process pub/sub keyed by data tile. Each published batch is grouped by
 * tile and serialised once per tile, however many viewers watch it.
 *
 * A vessel that moves from tile A to tile B is published to both, so viewers
 * of A see it leave instead of keeping a ghost until it goes stale.
 */
export class TileHub {
  private readonly subscribers = new Map<TileKey, Set<Subscriber>>();
  private readonly lastTileOf = new Map<number, TileKey>();

  subscribe(subscriber: Subscriber, tile: TileKey): void {
    let set = this.subscribers.get(tile);
    if (!set) this.subscribers.set(tile, (set = new Set()));
    set.add(subscriber);
  }

  unsubscribe(subscriber: Subscriber, tile: TileKey): void {
    const set = this.subscribers.get(tile);
    if (!set) return;
    set.delete(subscriber);
    if (set.size === 0) this.subscribers.delete(tile);
  }

  publish(vessels: readonly Vessel[], serverTime: number): void {
    const byTile = new Map<TileKey, Vessel[]>();
    const add = (tile: TileKey, v: Vessel) => {
      const list = byTile.get(tile);
      if (list) list.push(v);
      else byTile.set(tile, [v]);
    };

    for (const v of vessels) {
      const tile = dataTileOf(v.lon, v.lat);
      const previous = this.lastTileOf.get(v.mmsi);
      add(tile, v);
      if (previous !== undefined && previous !== tile) add(previous, v);
      this.lastTileOf.set(v.mmsi, tile);
    }

    for (const [tile, list] of byTile) {
      const subs = this.subscribers.get(tile);
      if (!subs) continue;
      const msg: ServerMessage = { type: 'update', tile, serverTime, vessels: list };
      const data = JSON.stringify(msg);
      for (const s of subs) s.send(data);
    }
  }

  get stats() {
    let subscriptions = 0;
    for (const set of this.subscribers.values()) subscriptions += set.size;
    return { tiles: this.subscribers.size, subscriptions, trackedVessels: this.lastTileOf.size };
  }
}
