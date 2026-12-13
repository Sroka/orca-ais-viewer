# AIS Viewer

My solution to [Orca's AIS viewer challenge](https://github.com/orca-io/orca-challenges/tree/master/challenge-ais-viewer).
It ingests live AIS position reports from [Open Waters AIS](https://openwaters.io/ais), stores them in
PostGIS, and streams them to a React Native map, where only the map tiles currently on screen are fetched.
Tile size follows the camera: big tiles when zoomed out, small tiles when zoomed in.

```
Open Waters /v1/stream ──ws──▶ server (Node 26, TypeScript) ──▶ PostGIS
                                   │  per-tile pub/sub (z12…z16)
                                   ▼
                               WebSocket /ws ◀──── app (Expo SDK 58 · RN 0.88 new arch · @rnmapbox/maps)
```

| Requirement | How it is met |
|---|---|
| Ingest PositionReport | `server/src/ais/`: Open Waters regional subscription, sentinel-aware parser, snapshot backfill on every connect, reconnect with backoff (aisstream.io is shutting down, see [Data source](#data-source)) |
| ~30k vessels, geospatial DB, survives restarts | PostGIS `vessels` table (one row per MMSI, GiST index), batched upserts, Docker volume |
| Fresh data instantly available | Reports flushed every 1 s, then fanned out to subscribed viewers |
| Don't fetch the full set | Clients subscribe per **tile, sized to the camera zoom**; the server only queries and pushes those tiles |
| Many simultaneous viewers | Fan-out serialises once per tile; snapshot queries are coalesced per tile |
| Mapbox RN SDK, course visible | SDF hull icon rotated to COG (heading when stationary), map rotation aligned |
| Only at zoom ≥ 12 | Below z12 the app holds no subscriptions and shows a hint |
| ≤ 10 s latency | ~1 s flush interval + WebSocket push (typically 1–2 s end to end) |
| Hide vessels older than 2 min | Judged on report time. The server queries only fresh rows; the client sweeps every second on server time |

## Architecture

### The data tile is the unit of everything

Data is partitioned on slippy-map tiles whose **zoom follows the camera**: `tileZoom = clamp(floor(cameraZoom),
12, 16)`. A tile is about the size of the screen at any zoom, so a phone always covers a handful of tiles
(typically 2–6):

| Camera zoom | Tile zoom | Tile size at 52°N |
|---|---|---|
| < 12 | none (vessels hidden, as required) | – |
| 12.x | z12 | ~6 km |
| 14.x | z14 | ~1.5 km |
| ≥ 16 | z16 (cap) | ~380 m |

Zoomed out, a few big tiles; zoomed in, a few small ones that carry only the vessels you can see. Past z16
smaller tiles add subscriptions without saving anything. `shared/src/tiles.ts` is shared by server and app,
so both derive the same tile keys from a position. A tile key is the cache key, the database query window
and the pub/sub topic.

### Server (`server/`)

- **Ingest** (`ais/openwaters.ts`, `ais/parse.ts`, `pipeline.ts`):
  - Each (re)connect subscribes to the configured regions with `snapshot: true`, so a restart backfills
    recent positions.
  - Reports go into a buffer keyed by MMSI, where the newest report wins. Names from `ShipStaticData` are
    attached to the vessel's next position.
  - Every second the batch is written in **one `INSERT … SELECT FROM unnest(…) ON CONFLICT … RETURNING`
    round trip**. Reports that aren't newer than the stored one are ignored. Only the rows actually written
    are published, so snapshot replays and duplicates never reach viewers.
  - If a write fails, the batch is retried on the next tick without clobbering newer reports.
- **Two clocks per vessel:**
  - `updatedAt` is the AIS report time, clamped to now. It drives freshness and "newer wins", so a replayed
    30-minute-old position ages out correctly.
  - `receivedAt` is the ingest time. It drives delta sync.
- **Storage** (`db.ts`): one row per vessel (`geometry(Point,4326)` + GiST index, plus an index on
  `updated_at`). Snapshot queries are `position && ST_MakeEnvelope(tile) AND updated_at > now − 2 min`.
  Rows older than 24 h are pruned. The upstream `source` is kept for attribution.
- **Fan-out** (`hub.ts`): **after** the batch is committed, each vessel is sent to the tile containing it at
  every zoom level that currently has subscribers. That is at most five lookups per vessel, and usually one
  or two. Each tile's batch is serialised **once** for all of its subscribers. Publishing after the write
  means a viewer never sees live data that a snapshot could not also return. If a vessel crosses from tile A
  into tile B, the update goes to both at each zoom level, so viewers of A see it leave instead of keeping a
  ghost.
- **API** (`ws-server.ts`): a single WebSocket per client.
  `subscribe {tile, since?}` registers the subscription **first**, then answers with a snapshot, so nothing
  published in between is lost. If `since` is given, the snapshot is a **delta** (vessels changed since then)
  plus the tile's full MMSI membership, so the client can drop vessels that left. Tiles from z12 to z16 are
  accepted. Every 5 s a `tick` tells each client how far it is in sync, even on tiles where nothing moved.
- **Many viewers** (`snapshots.ts`): snapshots go through a 1 s single-flight cache per tile, so 500 people
  opening Rotterdam cost one query. A slow client whose send buffer passes 4 MB is disconnected. It
  reconnects and resyncs, so one slow phone never holds up the fan-out loop.

### App (`app/src/core/` is plain TypeScript, unit tested; `app/src/map/` is the UI)

```
Mapbox onCameraChanged ─▶ SyncController.setViewport(bounds, zoom)
                              │ z ≥ 12 → tiles at tileZoomFor(z) in view (capped)
                              ▼
                    TileSubscriptionManager  (ref-counted, 5 s release grace)
                      │ +tiles              │ −tiles (after grace)
                      ▼                     ▼
          VesselStore.pin → since?   VesselStore.unpin (tile stays cached)
                      │
                      ▼
            AisConnection (reconnect + jittered backoff; resubscribes on every open)
                      │ snapshot / update / tick
                      ▼
            VesselStore ──(coalesced 100 ms)──▶ useSyncExternalStore ──▶ ShapeSource
```

- **`TileSubscriptionManager`** keeps a ref count per tile. The viewport is one holder; other features (for
  example following a vessel) could acquire tiles too. A tile whose count drops to zero stays subscribed for a
  **grace period**, so panning back and forth never unsubscribes and resubscribes. Zooming across a level
  boundary works the same way: the old level's tiles linger briefly while the new level's tiles load.
- **`VesselStore`** is the cache:
  - **No duplicates across tiles and zoom levels:** each vessel is stored once by MMSI. Tile membership is
    not stored: a vessel is in every cached tile that contains its position, at whatever zoom. A z12 tile
    and its z14 descendants therefore share one copy. A vessel that moves outside every cached tile is
    dropped.
  - **Instant re-render, including across zoom:** tiles stay cached after they are unsubscribed. Panning
    back renders them immediately, and so does zooming into a cached parent, because its vessels are
    already in the store.
  - **Delta resync across levels:** a newly subscribed tile asks for `since` = the newest point up to which
    its whole area is known complete. That point can come from the tile itself, any cached ancestor, or all
    four cached children (the oldest of them). Zooming in or out therefore costs a small delta, not a
    refetch. A tile's sync point advances with its updates, and with server ticks while it is subscribed on
    the current connection. After a disconnect, nothing advances until the tile's snapshot arrives again.
  - **Bounded:** unpinned tiles are evicted LRU beyond 64 tiles. Any unpinned tile older than the 2-minute
    freshness window is dropped, because everything it could vouch for is stale (a natural TTL). Eviction
    keeps vessels that another cached tile still covers.
  - **Order-independent:** a report never overwrites a newer one, so a late snapshot cannot roll back a live
    update. A vessel missing from a snapshot is only removed if it was received before the snapshot (with a
    5 s margin for an update committed just after the query started).
- **Freshness** is judged on **server time**, estimated from updates and ticks, so a phone with a wrong
  clock still hides the right vessels.
- **Persistence:** the cache is saved to MMKV (a Nitro/JSI module) every 15 s and when the app goes to the
  background, then loaded at start-up with anything stale dropped. A relaunch within the freshness window
  paints immediately and resyncs with deltas. In the background the socket is closed to save the radio and
  battery.
- **Rendering:** a single `ShapeSource` with a `SymbolLayer` (`icon-rotation-alignment: map`, so arrows
  stay true to north when the map rotates). Burst updates are coalesced into one React render every 100 ms.

The **Tiles** toggle in the app overlays the data-tile grid: blue tiles are visible, amber ones are in their
grace period, grey ones are cached only. Zoom in and out with it on to watch tiles split and merge across
levels. The status pill shows the vessel count and the current tile zoom.

## Data source

aisstream.io is shutting down, so the server ingests from Open Waters AIS
(`wss://ais.openwaters.io/v1/stream`). Open Waters works without an account but limits each stream:

| Access | Area | Rate per stream |
|---|---|---|
| Anonymous | 100 square degrees | 20 msg/s |
| Free personal token | 400 square degrees | 50 msg/s |
| Paid World plan | anywhere | unlimited |

Free access can't cover the world, so ingest is **regional**. `INGEST_BBOXES` defaults to the Rotterdam and
Antwerp approaches, small enough that the anonymous rate limit barely thins it. The same code covers the
world (the challenge's 30k vessels) given a World token and `INGEST_BBOXES=[[-90,-180,90,180]]`.

- Open Waters requires a `User-Agent` naming the app and a contact. Set `OPENWATERS_USER_AGENT`.
- After a policy close (1008), reconnects back off for a minute, to respect the per-address connect limit.
- Each vessel keeps its upstream `source`, and the app credits it, as the provider's terms ask.

## Trade-offs and decisions

- **One WebSocket instead of REST + push.** Snapshot and live stream share one ordered channel, which makes
  the subscribe-then-snapshot handshake race-free. A CDN-cacheable `GET /tiles/12/x/y` would be the next step
  for very large audiences.
- **Single server process.** Ingest and fan-out share memory, which is simple and easily handles one
  upstream feed and thousands of sockets. To scale out, split the ingest worker from N stateless API nodes
  and relay the per-tile updates through Postgres `LISTEN/NOTIFY` or Redis pub/sub. The protocol doesn't
  change.
- **PostGIS for snapshots, not an in-memory index.** 30k rows would fit in memory, but querying PostGIS keeps
  the API nodes stateless and uses the database as intended. The 1 s snapshot cache absorbs the load.
- **Camera-driven tile zoom, not a fixed grid.** Payloads scale with what is visible. The costs: a busy z16
  tile and its z12 parent are separate cache entries on the server, and crossing a zoom level triggers new
  subscriptions. The grace period and cross-level deltas keep that cheap. Hysteresis on the level boundary
  would be the next refinement if zoom gestures hovered there.
- **JSON wire format.** A busy z12 tile is a few KB. A binary format would be premature here.
- **No custom native module.** The hot path (GeoJSON → native layer) is already handled by Mapbox. MMKV, a
  Nitro module, covers persistence. A custom TurboModule or Nitro module would add scope without a
  measurable win.
- **Known limitations:**
  - After a server restart, the hub doesn't yet know each vessel's previous tile. For the first move of a
    vessel, viewers of its old tile keep the old position until it ages out.
  - AIS static data (ship type, dimensions) is out of scope, as the challenge asks.

## Running it

Prerequisites: Docker, Node ≥ 24, a public [Mapbox token](https://account.mapbox.com/), and Android Studio or
Xcode to build the dev client. An [Open Waters token](https://openwaters.io/ais/token/) is optional.
@rnmapbox/maps has native code, so Expo Go won't work.

```bash
npm install
cp .env.example .env            # set OPENWATERS_USER_AGENT; optionally OPENWATERS_TOKEN, INGEST_BBOXES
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

`http://localhost:8080/health` shows ingest counters, connections, and subscriptions per tile zoom.
The app opens on Rotterdam, inside the default ingest region.

App:

```bash
cd app && npx expo run:android   # or: npx expo run:ios
```

The Android emulator reaches the host at `ws://10.0.2.2:8080/ws` (the default). On a physical device, set
`EXPO_PUBLIC_AIS_SERVER_URL=ws://<your-LAN-IP>:8080/ws`.

Gradle needs a JDK and the Android SDK. If they aren't on your path, point to the ones Android Studio installs, e.g.
`JAVA_HOME=<android-studio>/jbr ANDROID_HOME=~/Android/Sdk`. On Android 17 the first launch asks for
**Nearby devices** (local network access); allow it, or the app can't reach a server on your machine or LAN.

## Tests

```bash
npm test                                                              # unit + protocol tests
docker compose up -d db
TEST_DATABASE_URL=postgres://ais:ais@localhost:5432/ais npm test      # + PostGIS integration
npm run typecheck
```

- `shared/test` covers tile math: known coordinates, poles and edges, the antimeridian, tile-count caps,
  camera-to-tile zoom, and parent/child relations.
- `server/test` covers:
  - the Open Waters parser (frames shaped like live ones: sentinels, report time, static names) and box config
  - hub fan-out across zoom levels, including moves between tiles
  - ingest batching, publish-only-what-was-written, and retry
  - snapshot single-flight
  - the WebSocket protocol end to end (snapshot, delta, unsubscribe, validation)
  - the PostGIS repository
- `app/src/core/*.test.ts` covers:
  - subscription ref counting and the grace period
  - the store's dedup, ordering, delta reconciliation, LRU, TTL sweep and persistence round trip
  - cross-zoom coverage: child from parent, parent from four children, partial children, eviction
  - tick-driven sync points
  - the controller against a fake socket: zoom gating, switching tile zoom, cache-first pan-back, `since`
    resubscribe, reconnect, freshness, coalesced notifications
