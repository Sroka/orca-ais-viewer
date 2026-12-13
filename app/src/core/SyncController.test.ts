import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { childrenOf, parseTileKey, tileBBox, tileKey, type ClientMessage, type ServerMessage } from '@ais/shared';
import type { SocketLike } from './AisConnection';
import { ServerClock } from './ServerClock';
import { SyncController } from './SyncController';
import { T1, T2, v } from './testUtils';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readyState = 0;
  sent: ClientMessage[] = [];
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(msg: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

const NOW = 50_000_000;
/** A viewport strictly inside one tile. */
const viewOf = (tile: string) => {
  const b = tileBBox(parseTileKey(tile)!);
  const dx = (b.east - b.west) / 4;
  const dy = (b.north - b.south) / 4;
  return { west: b.west + dx, east: b.east - dx, south: b.south + dy, north: b.north - dy };
};

function setup() {
  const sockets: FakeSocket[] = [];
  const c = new SyncController({
    url: 'ws://test',
    graceMs: 1000,
    clock: new ServerClock(() => NOW),
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
  });
  c.start();
  sockets[0]!.open();
  return { c, sockets, socket: () => sockets.at(-1)! };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('SyncController', () => {
  it('subscribes to nothing below zoom 12', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 11.9);
    expect(socket().sent).toEqual([]);
    expect(c.viewport).toBe('zoomed-out');
  });

  it('subscribes to visible tiles and renders what arrives', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    expect(socket().sent).toEqual([{ type: 'subscribe', tiles: [{ tile: T1 }] }]);

    socket().receive({ type: 'snapshot', tile: T1, serverTime: NOW, vessels: [v(1, T1, NOW - 1000)] });
    socket().receive({ type: 'update', tile: T1, serverTime: NOW, vessels: [v(2, T1, NOW)] });
    expect(c.visibleVessels().map((x) => x.mmsi).sort()).toEqual([1, 2]);
  });

  it('does not resend on camera moves within the same tiles', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    c.setViewport(viewOf(T1), 12.9);
    expect(socket().sent).toHaveLength(1);
  });

  it('pans away and back: renders from cache instantly, resubscribes with since', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    socket().receive({ type: 'snapshot', tile: T1, serverTime: NOW, vessels: [v(1, T1, NOW - 1000)] });

    c.setViewport(viewOf(T2), 12.5);
    expect(c.visibleVessels()).toEqual([]);
    vi.advanceTimersByTime(1000); // grace period over
    expect(socket().sent.at(-1)).toEqual({ type: 'unsubscribe', tiles: [T1] });

    c.setViewport(viewOf(T1), 12.5);
    expect(c.visibleVessels().map((x) => x.mmsi)).toEqual([1]); // before any network reply
    expect(socket().sent.at(-1)).toEqual({ type: 'subscribe', tiles: [{ tile: T1, since: NOW }] });
  });

  it('resubscribes everything after a reconnect', () => {
    const { c, socket, sockets } = setup();
    c.setViewport(viewOf(T1), 12.5);
    socket().receive({ type: 'snapshot', tile: T1, serverTime: NOW, vessels: [] });
    socket().drop();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    socket().open();
    expect(socket().sent).toEqual([{ type: 'subscribe', tiles: [{ tile: T1, since: NOW }] }]);
  });

  it('hides vessels older than two minutes', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    socket().receive({
      type: 'snapshot',
      tile: T1,
      serverTime: NOW,
      vessels: [v(1, T1, NOW - 119_000), v(2, T1, NOW - 121_000)],
    });
    expect(c.visibleVessels().map((x) => x.mmsi)).toEqual([1]);
  });

  it('coalesces bursts into one UI notification', () => {
    const { c, socket } = setup();
    const listener = vi.fn();
    c.subscribe(listener);
    c.setViewport(viewOf(T1), 12.5);
    for (let i = 0; i < 5; i++) socket().receive({ type: 'update', tile: T1, serverTime: NOW, vessels: [v(i, T1, NOW)] });
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('switches to smaller tiles when zooming in, served from the parent cache', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    socket().receive({ type: 'snapshot', tile: T1, serverTime: NOW, vessels: [v(1, T1, NOW)] });

    // Zoom in on T1's north-west quarter: z13 tiles now.
    const child = tileKey(childrenOf(parseTileKey(T1)!)[0]!);
    c.setViewport(viewOf(child), 13.4);
    expect(c.tileZoom).toBe(13);
    const sub = socket().sent.at(-1);
    expect(sub).toEqual({ type: 'subscribe', tiles: [{ tile: child, since: NOW }] });
    // T1 is kept during its grace period, then released.
    vi.advanceTimersByTime(1000);
    expect(socket().sent.at(-1)).toEqual({ type: 'unsubscribe', tiles: [T1] });
  });

  it('advances quiet tiles with server ticks', () => {
    const { c, socket } = setup();
    c.setViewport(viewOf(T1), 12.5);
    socket().receive({ type: 'snapshot', tile: T1, serverTime: NOW, vessels: [] });
    socket().receive({ type: 'tick', serverTime: NOW + 5000 });
    c.setViewport(viewOf(T2), 12.5);
    vi.advanceTimersByTime(1000);
    c.setViewport(viewOf(T1), 12.5);
    expect(socket().sent.at(-1)).toEqual({ type: 'subscribe', tiles: [{ tile: T1, since: NOW + 5000 }] });
  });
});
