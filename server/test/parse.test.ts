import { describe, expect, it } from 'vitest';
import { parseBoxes } from '../src/ais/openwaters.ts';
import { parseOpenWatersFrame } from '../src/ais/parse.ts';

const NOW = Date.parse('2026-12-13T20:00:00Z');

// Shapes taken from live /v1/stream frames (nmea arrays trimmed).
const position = (message: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'event',
    id: '6798a5ef6cd79757dd51d5e52f3f10f8',
    time: '2026-12-13T19:59:29.876266956Z',
    source: 'aisstream',
    mmsi: 538011354,
    msg_type: 'PositionReport',
    lat: 51.86240333333333,
    lon: 3.0486316666666666,
    message: {
      MessageID: 1, UserID: 538011354, Valid: true, NavigationalStatus: 0,
      Sog: 11.9, Cog: 70.8, TrueHeading: 72, ...message,
    },
    synthesized: true,
    ...extra,
  });

describe('parseOpenWatersFrame', () => {
  it('decodes a class A position report with its report time', () => {
    expect(parseOpenWatersFrame(position(), NOW)).toEqual({
      kind: 'position',
      report: {
        mmsi: 538011354, lat: 51.86240333333333, lon: 3.0486316666666666,
        cog: 70.8, sog: 11.9, heading: 72, navStatus: 0, source: 'aisstream',
        updatedAt: Date.parse('2026-12-13T19:59:29.876Z'),
      },
    });
  });

  it('maps AIS "not available" sentinels to null', () => {
    const e = parseOpenWatersFrame(position({ Cog: 360, Sog: 102.3, TrueHeading: 511 }), NOW);
    expect(e?.kind === 'position' && e.report).toMatchObject({ cog: null, sog: null, heading: null });
  });

  it('clamps report times from the future', () => {
    const e = parseOpenWatersFrame(position({}, { time: '2027-01-01T00:00:00Z' }), NOW);
    expect(e?.kind === 'position' && e.report.updatedAt).toBe(NOW);
  });

  it('extracts ship names from static data', () => {
    const frame = JSON.stringify({
      type: 'event', time: '2026-12-13T19:40:12Z', mmsi: 538011354, msg_type: 'ShipStaticData',
      message: { MessageID: 5, Valid: true, Name: 'MH HIGHLANDER@@@' },
    });
    expect(parseOpenWatersFrame(frame, NOW)).toEqual({ kind: 'static', mmsi: 538011354, name: 'MH HIGHLANDER' });
  });

  it('rejects unusable frames', () => {
    expect(parseOpenWatersFrame(position({}, { lat: undefined }), NOW)).toBeNull();
    expect(parseOpenWatersFrame(position({ Valid: false }), NOW)).toBeNull();
    expect(parseOpenWatersFrame(position({}, { time: 'nope' }), NOW)).toBeNull();
    expect(parseOpenWatersFrame(position({}, { msg_type: 'StandardClassBPositionReport' }), NOW)).toBeNull();
    expect(parseOpenWatersFrame(JSON.stringify({ type: 'welcome', limits: {} }), NOW)).toBeNull();
    expect(parseOpenWatersFrame('{not json', NOW)).toBeNull();
  });
});

describe('parseBoxes', () => {
  it('accepts [minLat, minLon, maxLat, maxLon] boxes', () => {
    expect(parseBoxes('[[51, 2.5, 52.5, 5]]')).toEqual([[51, 2.5, 52.5, 5]]);
  });
  it('rejects swapped or out-of-range boxes', () => {
    expect(() => parseBoxes('[[52.5, 2.5, 51, 5]]')).toThrow();
    expect(() => parseBoxes('[[0, 0, 95, 1]]')).toThrow();
    expect(() => parseBoxes('[]')).toThrow();
  });
});
