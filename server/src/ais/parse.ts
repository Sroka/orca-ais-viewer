import type { Vessel } from '@ais/shared';

/** A decoded position report before the backend stamps its receive time. */
export type PositionReport = Omit<Vessel, 'receivedAt'>;

export type AisEvent =
  | { kind: 'position'; report: PositionReport }
  | { kind: 'static'; mmsi: number; name: string };

/** Open Waters `/v1/stream` event envelope (fields we use). */
interface OpenWatersFrame {
  type?: string;
  time?: string;
  source?: string;
  mmsi?: number;
  msg_type?: string;
  lat?: number;
  lon?: number;
  message?: {
    Valid?: boolean;
    Cog?: number;
    Sog?: number;
    TrueHeading?: number;
    NavigationalStatus?: number;
    Name?: string;
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isMmsi = (v: unknown): v is number => isNum(v) && v > 0 && v <= 999_999_999;

/**
 * Decodes an Open Waters stream frame into a class A position report or a
 * ship name from static data; anything else is null.
 *
 * `updatedAt` is the report time, not the receive time: snapshot replays
 * carry positions up to 30 minutes old, and must age out like any other.
 * It is clamped to `now` so a bad transmitter clock can't make a vessel
 * immortal. AIS "not available" sentinels (COG 360, SOG 102.3, heading 511)
 * map to null.
 */
export function parseOpenWatersFrame(raw: string, now: number = Date.now()): AisEvent | null {
  let f: OpenWatersFrame;
  try {
    f = JSON.parse(raw) as OpenWatersFrame;
  } catch {
    return null;
  }
  if (f.type !== 'event' || !isMmsi(f.mmsi) || !f.message || f.message.Valid === false) return null;
  const m = f.message;

  if (f.msg_type === 'ShipStaticData') {
    const name = m.Name?.replace(/@+$/, '').trim();
    return name ? { kind: 'static', mmsi: f.mmsi, name } : null;
  }
  if (f.msg_type !== 'PositionReport') return null;

  const { lat, lon } = f;
  if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const time = f.time ? Date.parse(f.time) : NaN;
  if (!Number.isFinite(time)) return null;

  return {
    kind: 'position',
    report: {
      mmsi: f.mmsi,
      lat,
      lon,
      cog: isNum(m.Cog) && m.Cog >= 0 && m.Cog < 360 ? m.Cog : null,
      sog: isNum(m.Sog) && m.Sog >= 0 && m.Sog < 102.2 ? m.Sog : null,
      heading: isNum(m.TrueHeading) && m.TrueHeading >= 0 && m.TrueHeading < 360 ? m.TrueHeading : null,
      navStatus: isNum(m.NavigationalStatus) ? m.NavigationalStatus : null,
      ...(f.source ? { source: f.source } : {}),
      updatedAt: Math.min(time, now),
    },
  };
}
