import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { tileKeyAt, type ClientMessage, type ServerMessage } from '@ais/shared';
import { TileHub } from '../src/hub.ts';
import { SnapshotService } from '../src/snapshots.ts';
import { createApiServer, parseClientMessage } from '../src/ws-server.ts';
import { FakeRepo, vessel } from './fixtures.ts';

const TILE = tileKeyAt(4.40, 51.90, 12);
const now = Date.now();

async function setup() {
  const repo = new FakeRepo();
  const hub = new TileHub();
  const server = createApiServer({ hub, snapshots: new SnapshotService(repo, 0), stats: () => ({}), log: () => {} });
  await new Promise<void>((r) => server.listen(0, r));
  const { port } = server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  ws.on('message', (d) => {
    inbox.push(JSON.parse(d.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  await new Promise((r) => ws.once('open', r));
  const next = async (): Promise<ServerMessage> => {
    while (inbox.length === 0) await new Promise<void>((r) => waiters.push(r));
    return inbox.shift()!;
  };
  const send = (m: ClientMessage) => ws.send(JSON.stringify(m));
  cleanup = () => {
    ws.close();
    server.close();
  };
  return { repo, hub, send, next };
}

let cleanup = () => {};
afterEach(() => cleanup());

describe('API server', () => {
  it('sends a snapshot on subscribe, then live updates for that tile', async () => {
    const { repo, hub, send, next } = await setup();
    await repo.upsert([vessel(1, 4.40, 51.90, now)]);

    send({ type: 'subscribe', tiles: [{ tile: TILE }] });
    const snap = await next();
    expect(snap).toMatchObject({ type: 'snapshot', tile: TILE, vessels: [{ mmsi: 1 }] });
    expect(snap).not.toHaveProperty('present');

    hub.publish([vessel(2, 4.401, 51.901, now + 1)], now + 1);
    expect(await next()).toMatchObject({ type: 'update', tile: TILE, vessels: [{ mmsi: 2 }] });
  });

  it('answers a `since` subscription with a delta plus the full membership', async () => {
    const { repo, send, next } = await setup();
    await repo.upsert([vessel(1, 4.40, 51.90, now - 60_000), vessel(2, 4.401, 51.90, now)]);

    send({ type: 'subscribe', tiles: [{ tile: TILE, since: now - 30_000 }] });
    const snap = await next();
    expect(snap.type === 'snapshot' && snap.vessels.map((v) => v.mmsi)).toEqual([2]);
    expect(snap.type === 'snapshot' && snap.present?.sort()).toEqual([1, 2]);
  });

  it('stops streaming after unsubscribe', async () => {
    const { hub, send, next } = await setup();
    send({ type: 'subscribe', tiles: [{ tile: TILE }] });
    await next();
    send({ type: 'unsubscribe', tiles: [TILE] });
    send({ type: 'subscribe', tiles: [{ tile: 'bad' }] }); // round-trip marker
    expect(await next()).toMatchObject({ type: 'error' });
    hub.publish([vessel(3, 4.40, 51.90, now)], now);
    expect(hub.stats.subscriptions).toBe(0);
  });

  it('serves tiles at any zoom in the supported range', async () => {
    const { repo, send, next } = await setup();
    await repo.upsert([vessel(1, 4.40, 51.90, now), vessel(2, 4.43, 51.90, now)]);
    const fine = tileKeyAt(4.40, 51.90, 15);
    send({ type: 'subscribe', tiles: [{ tile: fine }] });
    expect(await next()).toMatchObject({ type: 'snapshot', tile: fine, vessels: [{ mmsi: 1 }] });
  });

  it('rejects tiles outside the zoom range', async () => {
    const { send, next } = await setup();
    send({ type: 'subscribe', tiles: [{ tile: '11/1/1' }] });
    expect(await next()).toEqual({ type: 'error', message: 'bad tile 11/1/1' });
    send({ type: 'subscribe', tiles: [{ tile: '17/1/1' }] });
    expect(await next()).toEqual({ type: 'error', message: 'bad tile 17/1/1' });
  });
});

describe('parseClientMessage', () => {
  it('validates shape', () => {
    expect(parseClientMessage('{"type":"subscribe","tiles":[{"tile":"12/1/1","since":5}]}')).toEqual({
      type: 'subscribe',
      tiles: [{ tile: '12/1/1', since: 5 }],
    });
    expect(parseClientMessage('{"type":"subscribe","tiles":[{"tile":1}]}')).toBeNull();
    expect(parseClientMessage('{"type":"unsubscribe","tiles":["12/1/1"]}')).toEqual({ type: 'unsubscribe', tiles: ['12/1/1'] });
    expect(parseClientMessage('{"type":"nope","tiles":[]}')).toBeNull();
    expect(parseClientMessage('nope')).toBeNull();
  });
});
