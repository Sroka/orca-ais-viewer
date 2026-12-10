import type { Vessel } from '@ais/shared';
import type { PositionReport } from './ais/parse.ts';
import type { VesselRepository } from './db.ts';
import type { TileHub } from './hub.ts';

/**
 * Buffers incoming reports (last write wins per MMSI) and, on each flush,
 * persists them in one batch and only then fans them out. Publishing after
 * the write means a viewer never sees live data that a snapshot could not
 * also return.
 */
export class IngestPipeline {
  private pending = new Map<number, PositionReport>();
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

  add(report: PositionReport): void {
    this.received++;
    this.pending.set(report.mmsi, report);
  }

  async flush(): Promise<void> {
    if (this.flushing || this.pending.size === 0) return;
    this.flushing = true;
    const batch = this.pending;
    this.pending = new Map();
    const serverTime = this.now();
    const vessels: Vessel[] = [...batch.values()].map((r) => ({ ...r, updatedAt: serverTime }));
    try {
      await this.repo.upsert(vessels);
      this.written += vessels.length;
      this.hub.publish(vessels, serverTime);
    } catch (err) {
      this.log(`ingest: flush of ${vessels.length} vessels failed: ${String(err)}`);
      // Retry next tick, unless a newer report for the vessel arrived meanwhile.
      for (const [mmsi, r] of batch) if (!this.pending.has(mmsi)) this.pending.set(mmsi, r);
    } finally {
      this.flushing = false;
    }
  }
}
