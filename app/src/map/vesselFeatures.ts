import type { FeatureCollection, Point } from 'geojson';
import type { Vessel } from '@ais/shared';

export interface VesselProperties {
  mmsi: number;
  name: string;
  /** Degrees clockwise from north for the marker. */
  rotation: number;
  /** false when neither COG nor heading is known: drawn as a dot, not an arrow. */
  hasCourse: boolean;
  /** Under way (SOG >= 0.5 kn): drawn in the accent colour. */
  moving: boolean;
}

export type VesselFeatureCollection = FeatureCollection<Point, VesselProperties>;

/**
 * Marker direction: course over ground shows where the vessel is going, so
 * prefer it while under way; fall back to the bow heading when (nearly)
 * stationary, since COG is noise at very low speed.
 */
export function markerRotation(v: Pick<Vessel, 'cog' | 'heading' | 'sog'>): number | null {
  const moving = (v.sog ?? 0) >= 0.5;
  if (moving && v.cog !== null) return v.cog;
  return v.heading ?? v.cog;
}

export function toFeatureCollection(vessels: readonly Vessel[]): VesselFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: vessels.map((v) => {
      const rotation = markerRotation(v);
      return {
        type: 'Feature',
        id: v.mmsi,
        geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
        properties: {
          mmsi: v.mmsi,
          name: v.name ?? '',
          rotation: rotation ?? 0,
          hasCourse: rotation !== null,
          moving: (v.sog ?? 0) >= 0.5,
        },
      };
    }),
  };
}
