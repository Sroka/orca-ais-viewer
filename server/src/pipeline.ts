import type { Vessel } from '@ais/shared';
import type { AisEvent, PositionReport } from './ais/parse.ts';
import type { VesselRepository } from './db.ts';
import type { TileHub } from './hub.ts';

/**
 * Buffers incoming reports (newest report per MMSI wins) and, on each flush,
 * persists them in one batch and then publishes only the rows the database
 * accepted as newer, so snapshot replays and duplicates never reach viewers.
 * Publishing after the write means a viewer never sees live data that a
 * snapshot could not also return.
 */
export class IngestPipeline {
  private pending = new Map<number, PositionReport>();
  /** Names from static data, attached to that vessel's next position. */
  private readonly names = new Map<number, string>();
  private flushing = false;
  received = 0;
  written = 0;

  private readonly repo: VesselRepository;
  private readonly hub: TileHub;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(
    repo: VesselRepository,
    hub: TileHub,
    now: () => number = Date.now,
    log: (msg: string) => void = console.error,
  ) {
    this.repo = repo;
    this.hub = hub;
    this.now = now;
    this.log = log;
  }

  add(event: AisEvent): void {
    this.received++;
    if (event.kind === 'static') {
      this.names.set(event.mmsi, event.name);
      return;
    }
    const { report } = event;
    const prev = this.pending.get(report.mmsi);
    if (!prev || prev.updatedAt <= report.updatedAt) this.pending.set(report.mmsi, report);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.pending.size === 0) return;
    this.flushing = true;
    const batch = this.pending;
    this.pending = new Map();
    const receivedAt = this.now();
    const vessels: Vessel[] = [...batch.values()].map((r) => {
      const name = r.name ?? this.names.get(r.mmsi);
      return { ...r, ...(name ? { name } : {}), receivedAt };
    });
    try {
      const written = new Set(await this.repo.upsert(vessels));
      this.written += written.size;
      this.hub.publish(
        vessels.filter((v) => written.has(v.mmsi)),
        receivedAt,
      );
    } catch (err) {
      this.log(`ingest: flush of ${vessels.length} vessels failed: ${String(err)}`);
      // Retry next tick, unless a newer report for the vessel arrived meanwhile.
      for (const [mmsi, r] of batch) {
        const newer = this.pending.get(mmsi);
        if (!newer || newer.updatedAt < r.updatedAt) this.pending.set(mmsi, r);
      }
    } finally {
      this.flushing = false;
    }
  }
}
