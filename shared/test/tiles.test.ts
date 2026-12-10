import { describe, expect, it } from 'vitest';
import { dataTileOf, lonLatToTile, parseTileKey, tileBBox, tileKey, tilesInBBox, wrapLon } from '../src/tiles.ts';

describe('tile math', () => {
  it('maps known coordinates to slippy tiles', () => {
    // Berlin, Brandenburger Tor at z12
    expect(lonLatToTile(13.3777, 52.5163, 12)).toEqual({ z: 12, x: 2200, y: 1343 });
    expect(lonLatToTile(0, 0, 1)).toEqual({ z: 1, x: 1, y: 1 });
    expect(lonLatToTile(-180, 85.05, 2)).toEqual({ z: 2, x: 0, y: 0 });
  });

  it('clamps the poles and the eastern edge', () => {
    expect(lonLatToTile(180, -90, 3)).toEqual({ z: 3, x: 0, y: 7 }); // 180 wraps to -180
    expect(lonLatToTile(179.9999, 89, 3)).toEqual({ z: 3, x: 7, y: 0 });
  });

  it('round-trips a tile through its bbox centre', () => {
    const t = { z: 12, x: 2200, y: 1343 };
    const b = tileBBox(t);
    expect(lonLatToTile((b.west + b.east) / 2, (b.north + b.south) / 2, 12)).toEqual(t);
    expect(dataTileOf((b.west + b.east) / 2, (b.north + b.south) / 2)).toBe('12/2200/1343');
  });

  it('parses and validates keys', () => {
    expect(parseTileKey(tileKey({ z: 12, x: 1, y: 2 }))).toEqual({ z: 12, x: 1, y: 2 });
    expect(parseTileKey('12/4096/0')).toBeNull();
    expect(parseTileKey('12/1.5/0')).toBeNull();
    expect(parseTileKey('nope')).toBeNull();
  });

  it('wraps longitudes', () => {
    expect(wrapLon(190)).toBe(-170);
    expect(wrapLon(-190)).toBe(170);
    expect(wrapLon(180)).toBe(-180);
  });
});

describe('tilesInBBox', () => {
  it('covers a viewport', () => {
    const b = tileBBox({ z: 12, x: 2200, y: 1343 });
    // A viewport slightly larger than one tile touches its 8 neighbours too.
    const pad = 0.001;
    const tiles = tilesInBBox(
      { west: b.west - pad, east: b.east + pad, south: b.south - pad, north: b.north + pad },
      12,
    );
    expect(tiles).toHaveLength(9);
    expect(tiles).toContain('12/2200/1343');
    expect(tiles).toContain('12/2199/1342');
    expect(tiles).toContain('12/2201/1344');
  });

  it('splits across the antimeridian', () => {
    const tiles = tilesInBBox({ west: 179.95, east: -179.95, south: 0.001, north: 0.01 }, 12);
    expect(tiles?.map((k) => k.split('/')[1])).toEqual(['4095', '0']);
  });

  it('refuses to enumerate too many tiles', () => {
    expect(tilesInBBox({ west: -10, east: 10, south: -10, north: 10 }, 12, 64)).toBeNull();
  });
});
