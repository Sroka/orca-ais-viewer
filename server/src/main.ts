import { connectAisStream } from './ais/aisstream.ts';
import { createPostgisRepository } from './db.ts';
import { TileHub } from './hub.ts';
import { IngestPipeline } from './pipeline.ts';
import { SnapshotService } from './snapshots.ts';
import { createApiServer } from './ws-server.ts';

const env = (name: string, fallback?: string): string => {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

const PORT = Number(env('PORT', '8080'));
const FLUSH_INTERVAL_MS = Number(env('FLUSH_INTERVAL_MS', '1000'));
const RETENTION_MS = 24 * 60 * 60 * 1000;
const AISSTREAM_API_KEY = env('AISSTREAM_API_KEY');

const repo = await createPostgisRepository(env('DATABASE_URL', 'postgres://ais:ais@localhost:5432/ais'));
const hub = new TileHub();
const pipeline = new IngestPipeline(repo, hub);
const snapshots = new SnapshotService(repo);

const stopIngest = connectAisStream({ apiKey: AISSTREAM_API_KEY, onReport: (r) => pipeline.add(r) });
const flushTimer = setInterval(() => void pipeline.flush(), FLUSH_INTERVAL_MS);
const pruneTimer = setInterval(
  () => void repo.pruneOlderThan(Date.now() - RETENTION_MS).catch((e) => console.error('prune failed', e)),
  10 * 60 * 1000,
);
const statsTimer = setInterval(() => {
  console.log(`ingest: received=${pipeline.received} written=${pipeline.written}`, hub.stats);
}, 60_000);

const server = createApiServer({
  hub,
  snapshots,
  stats: () => ({ received: pipeline.received, written: pipeline.written }),
});
server.listen(PORT, () => console.log(`api: listening on :${PORT} (ws path /ws)`));

const shutdown = async () => {
  console.log('shutting down');
  stopIngest();
  clearInterval(flushTimer);
  clearInterval(pruneTimer);
  clearInterval(statsTimer);
  server.close();
  await pipeline.flush();
  await repo.close();
  process.exit(0);
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
