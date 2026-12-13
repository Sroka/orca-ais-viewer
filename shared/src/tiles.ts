/**
 * Slippy-map (Web Mercator, XYZ) tile math shared by the server and the app,
 * so both sides derive identical tile keys from a vessel position.
 */
import { MAX_TILE_ZOOM, MIN_TILE_ZOOM } from './constants.ts';

/** "z/x/y" */
export type TileKey = string;

export interface Tile {
  z: number;
  x: number;
  y: number;
}

export interface BBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

const MAX_LAT = 85.0511287798066;

export function tileKey({ z, x, y }: Tile): TileKey {
  return `${z}/${x}/${y}`;
}

export function parseTileKey(key: string): Tile | null {
  const parts = key.split('/');
  if (parts.length !== 3) return null;
  const [z, x, y] = parts.map(Number) as [number, number, number];
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22) return null;
  const n = 2 ** z;
  if (x < 0 || x >= n || y < 0 || y >= n) return null;
  return { z, x, y };
}

/** Normalises any longitude into [-180, 180). */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function lonToX(lon: number, n: number): number {
  return clamp(Math.floor(((wrapLon(lon) + 180) / 360) * n), 0, n - 1);
}

function latToY(lat: number, n: number): number {
  const rad = (clamp(lat, -MAX_LAT, MAX_LAT) * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  return clamp(Math.floor(y), 0, n - 1);
}

export function lonLatToTile(lon: number, lat: number, z: number): Tile {
  const n = 2 ** z;
  return { z, x: lonToX(lon, n), y: latToY(lat, n) };
}

/** Key of the zoom-`z` tile containing a position. */
export function tileKeyAt(lon: number, lat: number, z: number): TileKey {
  return tileKey(lonLatToTile(lon, lat, z));
}

/** Data-tile zoom for a camera zoom: one tile level per camera level, clamped. */
export function tileZoomFor(cameraZoom: number): number {
  return clamp(Math.floor(cameraZoom), MIN_TILE_ZOOM, MAX_TILE_ZOOM);
}

/** The ancestor of `tile` at zoom `z` (z <= tile.z). */
export function ancestorAt({ z, x, y }: Tile, az: number): Tile {
  const shift = z - az;
  return { z: az, x: x >> shift, y: y >> shift };
}

export function childrenOf({ z, x, y }: Tile): Tile[] {
  const cz = z + 1;
  return [
    { z: cz, x: 2 * x, y: 2 * y },
    { z: cz, x: 2 * x + 1, y: 2 * y },
    { z: cz, x: 2 * x, y: 2 * y + 1 },
    { z: cz, x: 2 * x + 1, y: 2 * y + 1 },
  ];
}

export function tileBBox({ z, x, y }: Tile): BBox {
  const n = 2 ** z;
  const lat = (ty: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  return {
    west: (x / n) * 360 - 180,
    east: ((x + 1) / n) * 360 - 180,
    north: lat(y),
    south: lat(y + 1),
  };
}

/**
 * All tiles at zoom `z` intersecting `bbox`. Handles boxes that cross the
 * antimeridian (west > east after wrapping). Returns `null` when the result
 * would exceed `maxTiles`, so callers can't accidentally subscribe to half the
 * planet (e.g. a heavily pitched camera).
 */
export function tilesInBBox(bbox: BBox, z: number, maxTiles = 256): TileKey[] | null {
  const n = 2 ** z;
  const y0 = latToY(bbox.north, n);
  const y1 = latToY(bbox.south, n);

  let xs: number[];
  if (bbox.east - bbox.west >= 360) {
    xs = range(0, n - 1);
  } else {
    const x0 = lonToX(bbox.west, n);
    const x1 = lonToX(bbox.east, n);
    xs = x0 <= x1 ? range(x0, x1) : [...range(x0, n - 1), ...range(0, x1)];
  }

  if (xs.length * (y1 - y0 + 1) > maxTiles) return null;
  const keys: TileKey[] = [];
  for (const x of xs) for (let y = y0; y <= y1; y++) keys.push(tileKey({ z, x, y }));
  return keys;
}

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}
