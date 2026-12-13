/**
 * WebSocket protocol between the app and the server.
 *
 * The app subscribes to slippy-map tiles at any zoom between MIN_TILE_ZOOM and
 * MAX_TILE_ZOOM (it picks the zoom from the camera). For each new
 * subscription the server answers with a `snapshot` of that tile, then
 * streams `update`s for it until the app unsubscribes. A periodic `tick`
 * tells the client how far its subscriptions are in sync, even for tiles
 * where nothing moved.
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
  /** Upstream AIS source, kept for attribution. */
  source?: string;
  /** When the report was made (epoch ms). Drives freshness and "newer wins". */
  updatedAt: number;
  /** When the backend stored it (server clock, epoch ms). Drives delta sync. */
  receivedAt: number;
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
  /** Everything published before `serverTime` has been sent on this connection. */
  | { type: 'tick'; serverTime: number }
  | { type: 'error'; message: string };
