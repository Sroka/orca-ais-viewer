import { describe, expect, it } from 'vitest';
import { parsePositionReport } from '../src/ais/parse.ts';

const frame = (pr: Record<string, unknown>, meta: Record<string, unknown> = {}) =>
  JSON.stringify({
    MessageType: 'PositionReport',
    MetaData: { MMSI: 244123456, ShipName: 'NORDIC STAR   ', latitude: 0, longitude: 0, ...meta },
    Message: {
      PositionReport: {
        UserID: 244123456, Valid: true, Latitude: 51.9, Longitude: 4.4,
        Cog: 271.3, Sog: 12.4, TrueHeading: 270, NavigationalStatus: 0, ...pr,
      },
    },
  });

describe('parsePositionReport', () => {
  it('decodes a report and trims the name', () => {
    expect(parsePositionReport(frame({}))).toEqual({
      mmsi: 244123456, name: 'NORDIC STAR', lat: 51.9, lon: 4.4, cog: 271.3, sog: 12.4, heading: 270, navStatus: 0,
    });
  });

  it('maps AIS "not available" sentinels to null', () => {
    const r = parsePositionReport(frame({ Cog: 360, Sog: 102.3, TrueHeading: 511 }));
    expect(r).toMatchObject({ cog: null, sog: null, heading: null });
  });

  it('rejects reports without a usable position', () => {
    expect(parsePositionReport(frame({ Latitude: 91 }))).toBeNull();
    expect(parsePositionReport(frame({ Longitude: 181 }))).toBeNull();
    expect(parsePositionReport(frame({ Valid: false }))).toBeNull();
  });

  it('ignores other message types and garbage', () => {
    expect(parsePositionReport(JSON.stringify({ MessageType: 'ShipStaticData' }))).toBeNull();
    expect(parsePositionReport('{not json')).toBeNull();
  });
});
