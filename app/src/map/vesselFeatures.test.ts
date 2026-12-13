import { describe, expect, it } from 'vitest';
import { markerRotation, toFeatureCollection } from './vesselFeatures';

describe('markerRotation', () => {
  it('uses course over ground while under way', () => {
    expect(markerRotation({ cog: 80, heading: 90, sog: 12 })).toBe(80);
  });
  it('uses the heading when (nearly) stationary', () => {
    expect(markerRotation({ cog: 200, heading: 90, sog: 0.1 })).toBe(90);
  });
  it('falls back to whichever is known', () => {
    expect(markerRotation({ cog: 200, heading: null, sog: 0 })).toBe(200);
    expect(markerRotation({ cog: null, heading: 10, sog: 9 })).toBe(10);
    expect(markerRotation({ cog: null, heading: null, sog: 9 })).toBeNull();
  });
});

describe('toFeatureCollection', () => {
  it('builds point features with marker properties', () => {
    const fc = toFeatureCollection([
      { mmsi: 1, lat: 1, lon: 2, cog: 45, sog: 5, heading: null, navStatus: 0, updatedAt: 0, receivedAt: 0 },
      { mmsi: 2, lat: 1, lon: 2, cog: null, sog: null, heading: null, navStatus: 0, updatedAt: 0, receivedAt: 0 },
    ]);
    expect(fc.features[0]).toMatchObject({
      id: 1,
      geometry: { coordinates: [2, 1] },
      properties: { rotation: 45, hasCourse: true, moving: true },
    });
    expect(fc.features[1]?.properties).toMatchObject({ hasCourse: false, moving: false });
  });
});
