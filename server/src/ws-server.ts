import { createServer, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  MAX_TILE_ZOOM,
  MIN_TILE_ZOOM,
  parseTileKey,
  type ClientMessage,
  type ServerMessage,
  type TileKey,
  type TileSubscription,
} from '@ais/shared';
import type { TileHub, Subscriber } from './hub.ts';
import type { SnapshotService } from './snapshots.ts';

/** A phone at z>=12 needs a handful of tiles; this only guards against abuse. */
const MAX_TILES_PER_CONNECTION = 64;
/** A client this far behind is dropped; it reconnects and resyncs from snapshots. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** Slack for reports stamped just before a delta's `since` but committed after it. */
const SINCE_MARGIN_MS = 5000;
const TICK_INTERVAL_MS = 5000;

export interface ApiServerDeps {
  hub: TileHub;
  snapshots: SnapshotService;
  stats: () => Record<string, unknown>;
  log?: (msg: string) => void;
}

export function createApiServer({ hub, snapshots, stats, log = console.log }: ApiServerDeps): Server {
  const http = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, connections: wss.clients.size, ...hub.stats, ...stats() }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 64 * 1024 });

  // Lets clients advance the sync point of quiet tiles (see VesselStore).
  const ticker = setInterval(() => {
    const data = JSON.stringify({ type: 'tick', serverTime: Date.now() } satisfies ServerMessage);
    for (const ws of wss.clients) if (ws.bufferedAmount < MAX_BUFFERED_BYTES) ws.send(data);
  }, TICK_INTERVAL_MS);
  http.on('close', () => clearInterval(ticker));

  wss.on('connection', (ws) => {
    const tiles = new Set<TileKey>();
    const subscriber: Subscriber = {
      send(data) {
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
          log('ws: dropping slow client');
          ws.terminate();
          return;
        }
        ws.send(data);
      },
    };
    const reply = (msg: ServerMessage) => subscriber.send(JSON.stringify(msg));

    const subscribe = async ({ tile, since }: TileSubscription) => {
      if (tiles.has(tile)) return;
      const parsed = parseTileKey(tile);
      if (!parsed || parsed.z < MIN_TILE_ZOOM || parsed.z > MAX_TILE_ZOOM) return reply({ type: 'error', message: `bad tile ${tile}` });
      if (tiles.size >= MAX_TILES_PER_CONNECTION) return reply({ type: 'error', message: 'too many tiles' });

      // Register before querying so no update published meanwhile is lost.
      tiles.add(tile);
      hub.subscribe(subscriber, tile);
      try {
        const snap = await snapshots.get(tile);
        if (!tiles.has(tile)) return; // unsubscribed while querying
        if (since === undefined) {
          reply({ type: 'snapshot', tile, serverTime: snap.serverTime, vessels: snap.vessels });
        } else {
          reply({
            type: 'snapshot',
            tile,
            serverTime: snap.serverTime,
            vessels: snap.vessels.filter((v) => v.receivedAt > since - SINCE_MARGIN_MS),
            present: snap.vessels.map((v) => v.mmsi),
          });
        }
      } catch (err) {
        log(`ws: snapshot ${tile} failed: ${String(err)}`);
        tiles.delete(tile);
        hub.unsubscribe(subscriber, tile);
        reply({ type: 'error', message: `snapshot failed for ${tile}` });
      }
    };

    ws.on('message', (raw) => {
      const msg = parseClientMessage(raw.toString());
      if (!msg) return reply({ type: 'error', message: 'bad message' });
      if (msg.type === 'subscribe') {
        for (const sub of msg.tiles) void subscribe(sub);
      } else {
        for (const tile of msg.tiles) {
          tiles.delete(tile);
          hub.unsubscribe(subscriber, tile);
        }
      }
    });

    ws.on('close', () => {
      for (const tile of tiles) hub.unsubscribe(subscriber, tile);
      tiles.clear();
    });

    keepAlive(ws);
  });

  return http;
}

/** Pings idle sockets so dead mobile connections are reaped. */
function keepAlive(ws: WebSocket) {
  let alive = true;
  ws.on('pong', () => (alive = true));
  const timer = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 30_000);
  ws.on('close', () => clearInterval(timer));
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null || !('type' in msg) || !('tiles' in msg)) return null;
  const { type, tiles } = msg as { type: unknown; tiles: unknown };
  if (!Array.isArray(tiles) || tiles.length > MAX_TILES_PER_CONNECTION) return null;

  if (type === 'unsubscribe') {
    return tiles.every((t) => typeof t === 'string') ? { type, tiles: tiles as string[] } : null;
  }
  if (type === 'subscribe') {
    const subs: TileSubscription[] = [];
    for (const t of tiles) {
      if (typeof t !== 'object' || t === null || typeof t.tile !== 'string') return null;
      if (t.since !== undefined && typeof t.since !== 'number') return null;
      subs.push(t.since === undefined ? { tile: t.tile } : { tile: t.tile, since: t.since });
    }
    return { type, tiles: subs };
  }
  return null;
}
