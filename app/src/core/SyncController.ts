import {
  MIN_VESSEL_ZOOM,
  VESSEL_FRESHNESS_MS,
  tileZoomFor,
  tilesInBBox,
  type BBox,
  type ServerMessage,
  type TileKey,
  type Vessel,
} from '@ais/shared';
import { AisConnection, type ConnectionStatus, type SocketLike } from './AisConnection';
import { ServerClock } from './ServerClock';
import { TileSubscriptionManager } from './TileSubscriptionManager';
import { VesselStore } from './VesselStore';

/** Upper bound on tiles for one viewport (a pitched camera can see far). */
const MAX_VISIBLE_TILES = 48;

export interface SyncControllerOptions {
  url: string;
  store?: VesselStore;
  graceMs?: number;
  sweepIntervalMs?: number;
  /** Coalesces bursts of tile messages into one UI notification. */
  notifyDelayMs?: number;
  createSocket?: (url: string) => SocketLike;
  clock?: ServerClock;
}

export type ViewportState = 'zoomed-out' | 'too-wide' | 'ok';

/**
 * Wires the map viewport to the data:
 *
 *   viewport -> tiles at tileZoomFor(camera zoom) -> TileSubscriptionManager (ref-count + grace)
 *            -> subscribe/unsubscribe over AisConnection (with `since` from the cache)
 *            -> snapshots/updates -> VesselStore -> UI
 */
export class SyncController {
  readonly store: VesselStore;
  readonly subscriptions: TileSubscriptionManager;
  readonly clock: ServerClock;
  private readonly connection: AisConnection;
  private readonly listeners = new Set<() => void>();
  private readonly sweepIntervalMs: number;
  private readonly notifyDelayMs: number;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  private _version = 0;
  private _status: ConnectionStatus = 'closed';
  private _viewport: ViewportState = 'zoomed-out';
  private _tileZoom = tileZoomFor(MIN_VESSEL_ZOOM);

  constructor(opts: SyncControllerOptions) {
    this.store = opts.store ?? new VesselStore();
    this.clock = opts.clock ?? new ServerClock();
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 1000;
    this.notifyDelayMs = opts.notifyDelayMs ?? 100;

    this.subscriptions = new TileSubscriptionManager({
      graceMs: opts.graceMs,
      onSubscribe: (tiles) => this.subscribeTiles(tiles),
      onUnsubscribe: (tiles) => {
        for (const t of tiles) this.store.unpin(t);
        this.connection.send({ type: 'unsubscribe', tiles });
        this.notify();
      },
    });

    this.connection = new AisConnection({
      url: opts.url,
      createSocket: opts.createSocket,
      onOpen: () => this.subscribeTiles([...this.subscriptions.subscribedTiles]),
      onMessage: (msg) => this.handle(msg),
      onStatus: (status) => {
        if (status !== 'open') this.store.connectionLost();
        this._status = status;
        this.notify();
      },
    });

    this.store.subscribe(() => this.notify());
  }

  start(): void {
    this.connection.start();
    this.sweepTimer ??= setInterval(() => this.store.sweep(this.clock.now()), this.sweepIntervalMs);
  }

  /** Closes the socket (e.g. app in background). Subscriptions are restored on `start`. */
  stop(): void {
    this.connection.stop();
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  dispose(): void {
    this.stop();
    this.subscriptions.dispose();
    clearTimeout(this.notifyTimer);
    this.listeners.clear();
  }

  /**
   * Feed the visible map bounds. The tile zoom follows the camera, so the
   * screen is always covered by a handful of tiles: big ones zoomed out,
   * small ones zoomed in. Below MIN_VESSEL_ZOOM nothing is subscribed.
   */
  setViewport(bounds: BBox, zoom: number): void {
    let tiles: TileKey[] = [];
    let state: ViewportState = 'zoomed-out';
    const tileZoom = tileZoomFor(zoom);
    if (zoom >= MIN_VESSEL_ZOOM) {
      const found = tilesInBBox(bounds, tileZoom, MAX_VISIBLE_TILES);
      state = found ? 'ok' : 'too-wide';
      tiles = found ?? [];
    }
    const before = this.subscriptions.visibleTiles;
    const changed = state !== this._viewport || tiles.length !== before.size || tiles.some((t) => !before.has(t));
    this._viewport = state;
    this._tileZoom = tileZoom;
    if (!changed) return;
    this.subscriptions.setVisible(tiles);
    this.store.touch(tiles);
    this.notify();
  }

  /** Fresh vessels in the tiles on screen. */
  visibleVessels(): Vessel[] {
    const cutoff = this.clock.now() - VESSEL_FRESHNESS_MS;
    return this.store.vesselsIn(this._tileZoom, this.subscriptions.visibleTiles).filter((v) => v.updatedAt > cutoff);
  }

  /** Zoom of the tiles currently on screen. */
  get tileZoom(): number {
    return this._tileZoom;
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  get viewport(): ViewportState {
    return this._viewport;
  }

  // useSyncExternalStore-compatible
  get version(): number {
    return this._version;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this._version;

  private subscribeTiles(tiles: TileKey[]): void {
    if (tiles.length === 0) return;
    const subs = tiles.map((tile) => {
      const since = this.store.pin(tile);
      return since === undefined ? { tile } : { tile, since };
    });
    this.connection.send({ type: 'subscribe', tiles: subs });
  }

  private handle(msg: ServerMessage): void {
    switch (msg.type) {
      case 'snapshot':
        this.store.applySnapshot(msg.tile, msg.serverTime, msg.vessels, msg.present);
        break;
      case 'update':
        this.clock.observe(msg.serverTime);
        this.store.applyUpdate(msg.tile, msg.serverTime, msg.vessels);
        break;
      case 'tick':
        this.clock.observe(msg.serverTime);
        this.store.tick(msg.serverTime);
        break;
      case 'error':
        console.warn(`ais server: ${msg.message}`);
        break;
    }
  }

  private notify(): void {
    if (this.notifyTimer !== undefined) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      this._version++;
      for (const l of this.listeners) l();
    }, this.notifyDelayMs);
  }
}
