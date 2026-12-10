/**
 * WebSocket protocol between the app and the server.
 *
 * The app subscribes to data tiles (see DATA_TILE_ZOOM). For each new
 * subscription the server answers with a `snapshot` of that tile, then streams
 * `update`s for it until the app unsubscribes.
 */
import type { TileKey } from './tiles.ts';

export interface Vessel {
  mmsi: number;
  name?: string;
  lat: number;
  lon: number;
  /** Course over ground, degrees true. null = not available. */
  cog: number | null;
  /** Speed over ground, knots. null = not available. */
  sog: number | null;
  /** True heading, degrees. null = not available. */
  heading: number | null;
  navStatus: number | null;
  /** When the backend received the report (server clock, epoch ms). */
  updatedAt: number;
}

export interface TileSubscription {
  tile: TileKey;
  /**
   * Server time of the newest data the client already holds for this tile.
   * When set, the snapshot only carries vessels changed after it, plus the
   * full list of MMSIs currently in the tile so the client can drop leavers.
   */
  since?: number;
}

export type ClientMessage =
  | { type: 'subscribe'; tiles: TileSubscription[] }
  | { type: 'unsubscribe'; tiles: TileKey[] };

export type ServerMessage =
  | {
      type: 'snapshot';
      tile: TileKey;
      serverTime: number;
      vessels: Vessel[];
      /** Every fresh MMSI in the tile; only present for delta (`since`) snapshots. */
      present?: number[];
    }
  | { type: 'update'; tile: TileKey; serverTime: number; vessels: Vessel[] }
  | { type: 'error'; message: string };
