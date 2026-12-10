import type { FeatureCollection, Polygon } from 'geojson';
import { parseTileKey, tileBBox, type TileKey } from '@ais/shared';

export type TileState = 'visible' | 'grace' | 'cached';

/**
 * Debug overlay of the data-tile grid: what is on screen, what is still
 * subscribed in its grace period, and what is only cached.
 */
export function tileGridFeatures(
  cached: readonly TileKey[],
  visible: ReadonlySet<TileKey>,
  subscribed: ReadonlySet<TileKey>,
): FeatureCollection<Polygon, { tile: TileKey; state: TileState }> {
  const all = new Set([...cached, ...subscribed]);
  return {
    type: 'FeatureCollection',
    features: [...all].flatMap((tile) => {
      const t = parseTileKey(tile);
      if (!t) return [];
      const { west, south, east, north } = tileBBox(t);
      const state: TileState = visible.has(tile) ? 'visible' : subscribed.has(tile) ? 'grace' : 'cached';
      return [
        {
          type: 'Feature' as const,
          id: tile,
          properties: { tile, state },
          geometry: {
            type: 'Polygon' as const,
            coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
          },
        },
      ];
    }),
  };
}
