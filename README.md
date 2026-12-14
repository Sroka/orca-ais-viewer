# AIS Viewer

My solution to [Orca's AIS viewer challenge](https://github.com/orca-io/orca-challenges/tree/master/challenge-ais-viewer).
A Node server ingests live AIS positions from [Open Waters](https://openwaters.io/ais) into PostGIS and
streams them over a WebSocket to a React Native map (Expo SDK 58, RN 0.88 new architecture, @rnmapbox/maps).
The app only ever loads the map tiles that are on screen.

```
Open Waters ──ws──▶ server ──▶ PostGIS
                      │ per-tile pub/sub
                      ▼
                 WebSocket /ws ◀── app
```

## Tiles

Everything is keyed by slippy-map tile: the client's subscriptions, the server's queries and pub/sub topics,
and the client cache. Tile math lives in `shared/src/tiles.ts`, so both sides derive the same keys.

The tile zoom follows the camera: `tileZoom = clamp(floor(cameraZoom), 12, 16)`. A tile is roughly
screen-sized at any zoom, so the app holds 2–6 subscriptions whether it shows a whole port (z12 tiles,
~6 km) or a single quay (z16, ~380 m). Below z12 vessels are hidden, as the challenge requires, and nothing
is subscribed.

**Subscribing.** The map reports its visible tiles on every camera change. `TileSubscriptionManager`
ref-counts them, and a tile that leaves the screen stays subscribed for a 5 s grace period, so panning back
and forth or hovering on a zoom boundary doesn't churn subscriptions.

**Snapshot, then live.** On `subscribe`, the server registers the subscription first and then sends a
snapshot of the tile, so no update can fall into the gap. After every ingest batch is committed, each vessel
is published to its tile at every zoom level someone is watching. A vessel that changes tile is also sent to
its old tile, so viewers there see it leave.

**Deltas.** A subscribe can carry `since`. The server then sends only vessels received after that time, plus
the tile's current MMSI list so the client can drop ones that left. Every 5 s the server sends a `tick` so
quiet tiles still know they are in sync.

## Caching on the device

`VesselStore` is the cache. Vessels are stored once by MMSI; tiles hold only sync metadata. A vessel counts as
belonging to every cached tile that contains its position, at any zoom, so a z12 tile and its z14 children
share the same vessels.

- Unsubscribed tiles stay cached. Panning back, or zooming into a cached parent, draws immediately.
- A newly subscribed tile asks for `since` = the latest time its area is known complete: from itself, a cached
  ancestor, or all four cached children. Changing zoom costs a delta, not a full reload.
- A report never overwrites a newer one, so a late snapshot can't roll back a live update.
- Vessels and unsubscribed tiles expire after 2 minutes (the challenge's freshness rule), judged on server
  time. Beyond 64 tiles, the least recently used unsubscribed tile is evicted.
- The cache is saved to MMKV every 15 s and when the app goes to the background, so a relaunch shows the last
  view at once and catches up with deltas.

Tap **Tiles** in the app to see the grid: visible tiles, tiles in their grace period, and cached-only tiles.

## Server

- Open Waters reports are batched for 1 s and written in one upsert. Reports no newer than the stored one are
  ignored, and only rows actually written are published, so replays and duplicates never reach clients.
- Each vessel has two timestamps: the AIS report time (freshness, newer-wins) and the ingest time (deltas).
- Snapshot queries are cached per tile for 1 s, so many viewers of the same area cost one query. A client that
  falls 4 MB behind is disconnected rather than slowing everyone else down.

## Data source

aisstream.io is shutting down, so ingest uses Open Waters. Free access is limited per stream (anonymous:
100 sq° at 20 msg/s; free token: 400 sq° at 50 msg/s), so ingest covers a region. `INGEST_BBOXES` defaults
to Rotterdam and Antwerp, where the app opens. A paid World token with a global box covers the challenge's
30k vessels with no code changes. Open Waters asks for a `User-Agent` with a contact
(`OPENWATERS_USER_AGENT`).

## Trade-offs

- One process does ingest and fan-out. Scaling out means separate ingest and API nodes linked by Redis or
  Postgres pub/sub; the protocol stays the same.
- Snapshots come from PostGIS rather than an in-memory index, which keeps API nodes stateless.
- JSON over the wire: a busy tile is a few KB.
- No custom native module: Mapbox already renders natively, and MMKV covers persistence.
- After a server restart, the first move of each vessel isn't sent to its old tile, so viewers there keep a
  stale position until it expires.

## Running it

Needs Docker, Node ≥ 24, a public [Mapbox token](https://account.mapbox.com/), and Android Studio or Xcode.
Expo Go won't work because of Mapbox's native code.

```bash
npm install
cp .env.example .env            # set OPENWATERS_USER_AGENT
cp app/.env.example app/.env    # set EXPO_PUBLIC_MAPBOX_TOKEN
docker compose up --build       # PostGIS + server on :8080
```

```bash
cd app && npx expo run:android
```

The default server URL, `ws://10.0.2.2:8080/ws`, works in the Android emulator. For a phone on USB, run
`adb reverse tcp:8080 tcp:8080` and set `EXPO_PUBLIC_AIS_SERVER_URL=ws://localhost:8080/ws`, then restart
Metro with `npx expo start --dev-client -c`. On Android 17, allow the Nearby devices prompt, or the app can't
reach a server on your network. If Gradle can't find Java, set `JAVA_HOME` to Android Studio's `jbr` folder.

## Tests

```bash
npm test
TEST_DATABASE_URL=postgres://ais:ais@localhost:5432/ais npm test   # adds PostGIS tests
npm run typecheck
```

They cover tile math, subscription ref counting and grace, the cache (dedup, ordering, cross-zoom coverage,
deltas, LRU, expiry, persistence), the controller against a fake socket, server fan-out and batching, and the
WebSocket protocol end to end.
