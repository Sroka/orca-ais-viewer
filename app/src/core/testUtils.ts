import { tileBBox, parseTileKey, type Vessel } from '@ais/shared';

/** A position inside `tile`, offset by fractions of its size. */
export function inTile(tile: string, fx = 0.5, fy = 0.5): { lon: number; lat: number } {
  const b = tileBBox(parseTileKey(tile)!);
  return { lon: b.west + (b.east - b.west) * fx, lat: b.south + (b.north - b.south) * fy };
}

export const T1 = '12/2100/1350';
export const T2 = '12/2101/1350';
export const T3 = '12/2102/1350';

export function v(mmsi: number, tile: string, updatedAt: number, extra: Partial<Vessel> = {}): Vessel {
  return { mmsi, ...inTile(tile), cog: 45, sog: 8, heading: null, navStatus: 0, updatedAt, receivedAt: updatedAt, ...extra };
}
