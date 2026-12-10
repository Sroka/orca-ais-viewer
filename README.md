# AIS Viewer

My solution to [Orca's AIS viewer challenge](https://github.com/orca-io/orca-challenges/tree/master/challenge-ais-viewer).
It ingests live AIS position reports from aisstream.io, stores them in PostGIS, and streams them
to a React Native map, where only the map tiles currently on screen are fetched.

```
aisstream.io ──ws──▶ server (Node 26, TypeScript) ──▶ PostGIS
                         │  per-z12-tile pub/sub
                         ▼
                     WebSocket /ws ◀──── app (Expo SDK 58 · RN 0.88 new arch · @rnmapbox/maps)
```

| Requirement | How it is met |
|---|---|
| Ingest PositionReport from aisstream | `server/src/ais/` world-wide subscription, sentinel-aware parser, reconnect with backoff |
| ~30k vessels, geospatial DB, survives restarts | PostGIS `vessels` table (one row per MMSI, GiST index), batched upserts, Docker volume |
| Fresh data instantly available | Reports flushed every 1 s, then fanned out to subscribed viewers |
| Don't fetch the full set | Clients subscribe per **z12 tile**; the server only queries and pushes those tiles |
| Many simultaneous viewers | Fan-out serialises once per tile; snapshot queries are coalesced per tile |
| Mapbox RN SDK, course visible | SDF hull icon rotated to COG (heading when stationary), map rotation aligned |
| Only at zoom ≥ 12 | Below z12 the app holds no subscriptions and shows a hint |
| ≤ 10 s latency | ~1 s flush interval + WebSocket push (typically 1–2 s end to end) |
| Hide vessels older than 2 min | Server queries only fresh rows; the client sweeps every second on server time |

## Architecture

### The data tile is the unit of everything

Vessels are only shown at z ≥ 12, so the app always partitions data on a **fixed z12 slippy-tile grid**
(about 6 × 6 km at 52°N), whatever the camera zoom. A phone screen at z12+ covers about 2–9 such tiles.
`shared/src/tiles.ts` is used by both server and app, so both sides derive the same tile key from a
position. The tile key is the cache key, the database query window and the pub/sub topic.

### Server (`server/`)

- **Ingest** (`ais/aisstream.ts`, `pipeline.ts`): reports go into a map keyed by MMSI (last write wins).
  Every second the batch is stamped with the server time and written in **one `INSERT … SELECT FROM unnest(…)
  ON CONFLICT` round trip**. Older reports never overwrite newer ones. If a write fails, the batch is
  retried on the next tick without clobbering newer reports.
- **Storage** (`db.ts`): one row per vessel (`geometry(Point,4326)` + GiST index, plus an index on
  `updated_at`). Snapshot queries are `position && ST_MakeEnvelope(tile) AND updated_at > now − 2 min`.
  Rows older than 24 h are pruned.
- **Fan-out** (`hub.ts`): **after** the batch is committed, it is grouped by tile and each tile's update is
  serialised **once** for all of its subscribers. Publishing after the write means a viewer never sees live
  data that a snapshot could not also return. If a vessel crosses from tile A into tile B, the update goes
  to both, so viewers of A see it leave instead of keeping a ghost.
- **API** (`ws-server.ts`): a single WebSocket per client.
  `subscribe {tile, since?}` registers the subscription **first**, then answers with a snapshot, so nothing
  published in between is lost. If `since` is given, the snapshot is a **delta** (vessels changed since then)
  plus the tile's full MMSI membership, so the client can drop vessels that left.
- **Many viewers** (`snapshots.ts`): snapshots go through a 1 s single-flight cache per tile, so 500 people
  opening Rotterdam cost one query. A slow client whose send buffer passes 4 MB is disconnected. It
  reconnects and resyncs, so one slow phone never holds up the fan-out loop.

### App (`app/src/core/` is plain TypeScript, unit tested; `app/src/map/` is the UI)

```
Mapbox onCameraChanged ─▶ SyncController.setViewport(bounds, zoom)
                              │ z ≥ 12 → z12 tiles in view (capped)
                              ▼
                    TileSubscriptionManager  (ref-counted, 5 s release grace)
                      │ +tiles              │ −tiles (after grace)
                      ▼                     ▼
          VesselStore.pin → since?   VesselStore.unpin (tile stays cached)
                      │
                      ▼
            AisConnection (reconnect + jittered backoff; resubscribes on every open)
                      │ snapshot / update
                      ▼
            VesselStore ──(coalesced 100 ms)──▶ useSyncExternalStore ──▶ ShapeSource
```

- **`TileSubscriptionManager`** keeps a ref count per tile. The viewport is one holder; other features (for
  example following a vessel) could acquire tiles too. A tile whose count drops to zero stays subscribed for a
  **grace period**, so panning back and forth never unsubscribes and resubscribes.
- **`VesselStore`** is the cache:
  - **No duplicates:** each vessel is stored once by MMSI and belongs to exactly one tile, the one its
    position falls in. Vessels on tile edges or moving between tiles are moved, not copied. A vessel that
    moves into a tile we hold nothing for is dropped.
  - **Instant re-render:** tiles stay cached after they are unsubscribed. Panning back renders them
    immediately, then resubscribes with `since` and reconciles with the delta.
  - **Bounded:** unpinned tiles are evicted LRU beyond 64 tiles. Any unpinned tile older than the 2-minute
    freshness window is dropped, because all its data would be stale anyway (a natural TTL).
  - **Order-independent:** a report never overwrites a newer one, so a late snapshot cannot roll back a live
    update. A vessel missing from a snapshot is only removed if it is older than the snapshot (with a 5 s
    margin for an update committed just after the query started).
- **Freshness** is judged on **server time**, estimated from live updates, so a phone with a wrong clock
  still hides the right vessels.
- **Persistence:** the cache is saved to MMKV (a Nitro/JSI module) every 15 s and when the app goes to the
  background, then loaded at start-up with anything stale dropped. A relaunch within the freshness window
  paints immediately and resyncs with deltas. In the background the socket is closed to save the radio and
  battery.
- **Rendering:** a single `ShapeSource` with a `SymbolLayer` (`icon-rotation-alignment: map`, so arrows
  stay true to north when the map rotates). Burst updates are coalesced into one React render every 100 ms.

The **Tiles** toggle in the app overlays the data-tile grid: blue tiles are visible, amber ones are in their
grace period, grey ones are cached only. It is the clearest way to watch the subscription model work.

## Trade-offs and decisions

- **One WebSocket instead of REST + push.** Snapshot and live stream share one ordered channel, which makes
  the subscribe-then-snapshot handshake race-free. A CDN-cacheable `GET /tiles/12/x/y` would be the next step
  for very large audiences.
- **Single server process.** Ingest and fan-out share memory, which is simple and easily handles one
  aisstream feed and thousands of sockets. To scale out, split the ingest worker from N stateless API nodes
  and relay the per-tile updates through Postgres `LISTEN/NOTIFY` or Redis pub/sub. The protocol doesn't
  change.
- **PostGIS for snapshots, not an in-memory index.** 30k rows would fit in memory, but querying PostGIS keeps
  the API nodes stateless and uses the database as intended. The 1 s snapshot cache absorbs the load.
- **JSON wire format.** A busy z12 tile is a few KB. A binary format would be premature here.
- **No custom native module.** The hot path (GeoJSON → native layer) is already handled by Mapbox. MMKV, a
  Nitro module, covers persistence. A custom TurboModule or Nitro module would add scope without a
  measurable win.
- **Known limitations:**
  - After a server restart, the hub doesn't yet know each vessel's previous tile. For the first move of a
    vessel, viewers of its old tile keep the old position until it ages out.
  - AIS static data (ship type, dimensions) is out of scope, as the challenge asks.

## Running it

Prerequisites: Docker, Node ≥ 24, an [aisstream.io](https://aisstream.io) API key, a public
[Mapbox token](https://account.mapbox.com/), and Android Studio or Xcode to build the dev client.
@rnmapbox/maps has native code, so Expo Go won't work.

```bash
npm install
cp .env.example .env            # set AISSTREAM_API_KEY
cp app/.env.example app/.env    # set EXPO_PUBLIC_MAPBOX_TOKEN (and server URL for a physical device)
```

Backend (PostGIS + server):

```bash
docker compose up --build
```

Or run the server on the host with live reload:

```bash
docker compose up -d db && npm run dev -w @ais/server
```

`http://localhost:8080/health` shows ingest counters, connections and subscriptions.

App:

```bash
cd app && npx expo run:android   # or: npx expo run:ios
```

The Android emulator reaches the host at `ws://10.0.2.2:8080/ws` (the default). On a physical device, set
`EXPO_PUBLIC_AIS_SERVER_URL=ws://<your-LAN-IP>:8080/ws`.

## Tests

```bash
npm test                                                              # unit + protocol tests
docker compose up -d db
TEST_DATABASE_URL=postgres://ais:ais@localhost:5432/ais npm test      # + PostGIS integration
npm run typecheck
```

- `shared/test` covers tile math: known coordinates, poles and edges, the antimeridian, and tile-count caps.
- `server/test` covers:
  - parser sentinels
  - hub fan-out, including moves between tiles
  - ingest batching and retry
  - snapshot single-flight
  - the WebSocket protocol end to end (snapshot, delta, unsubscribe, validation)
  - the PostGIS repository
- `app/src/core/*.test.ts` covers:
  - subscription ref counting and the grace period
  - the store's dedup, ordering, delta reconciliation, LRU, TTL sweep and persistence round trip
  - the controller against a fake socket: zoom gating, cache-first pan-back, `since` resubscribe,
    reconnect, freshness, coalesced notifications
