import type { Vessel } from '@ais/shared';

/** A decoded position report before the backend stamps its receive time. */
export type PositionReport = Omit<Vessel, 'updatedAt'>;

interface AisStreamEnvelope {
  MessageType?: string;
  MetaData?: { MMSI?: number; ShipName?: string };
  Message?: {
    PositionReport?: {
      UserID?: number;
      Valid?: boolean;
      Latitude?: number;
      Longitude?: number;
      Cog?: number;
      Sog?: number;
      TrueHeading?: number;
      NavigationalStatus?: number;
    };
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Decodes an aisstream.io `PositionReport` frame. Returns null for anything
 * else and for reports without a usable position. AIS "not available" sentinels
 * (lat 91, lon 181, COG 360, SOG 102.3, heading 511) map to null.
 */
export function parsePositionReport(raw: string): PositionReport | null {
  let msg: AisStreamEnvelope;
  try {
    msg = JSON.parse(raw) as AisStreamEnvelope;
  } catch {
    return null;
  }
  if (msg.MessageType !== 'PositionReport') return null;
  const pr = msg.Message?.PositionReport;
  if (!pr || pr.Valid === false) return null;

  const mmsi = msg.MetaData?.MMSI ?? pr.UserID;
  const { Latitude: lat, Longitude: lon } = pr;
  if (!isNum(mmsi) || mmsi <= 0 || mmsi > 999_999_999) return null;
  if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;

  const name = msg.MetaData?.ShipName?.trim();
  return {
    mmsi,
    ...(name ? { name } : {}),
    lat,
    lon,
    cog: isNum(pr.Cog) && pr.Cog >= 0 && pr.Cog < 360 ? pr.Cog : null,
    sog: isNum(pr.Sog) && pr.Sog >= 0 && pr.Sog < 102.2 ? pr.Sog : null,
    heading: isNum(pr.TrueHeading) && pr.TrueHeading >= 0 && pr.TrueHeading < 360 ? pr.TrueHeading : null,
    navStatus: isNum(pr.NavigationalStatus) ? pr.NavigationalStatus : null,
  };
}
