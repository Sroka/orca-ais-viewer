import WebSocket from 'ws';
import { parseOpenWatersFrame, type AisEvent } from './parse.ts';

const URL = 'wss://ais.openwaters.io/v1/stream';

/** `[minLat, minLon, maxLat, maxLon]`, as Open Waters expects. */
export type IngestBox = [number, number, number, number];

export interface OpenWatersOptions {
  boxes: IngestBox[];
  /** Optional personal/partner token; anonymous access works with tighter limits. */
  token?: string;
  /** Open Waters requires a User-Agent naming the app and a contact URL or email. */
  userAgent: string;
  onEvent: (event: AisEvent) => void;
  log?: (msg: string) => void;
}

/**
 * Keeps an Open Waters `/v1/stream` subscription open for the configured
 * regions. Every (re)connect asks for a snapshot, so a restart or outage
 * backfills the last known positions (they keep their original report time).
 * Reconnects back off exponentially, and much longer after a policy close
 * (1008: limits or bad token), so we never hammer the per-address connect
 * limit. Returns a stop function.
 */
export function connectOpenWaters({ boxes, token, userAgent, onEvent, log = console.log }: OpenWatersOptions): () => void {
  let ws: WebSocket | undefined;
  let attempt = 0;
  let stopped = false;
  let retryTimer: NodeJS.Timeout | undefined;
  let pingTimer: NodeJS.Timeout | undefined;

  const connect = () => {
    const headers: Record<string, string> = { 'User-Agent': userAgent };
    if (token) headers.Authorization = `Bearer ${token}`;
    ws = new WebSocket(URL, { headers });
    let alive = true;

    ws.on('open', () => {
      ws?.send(JSON.stringify({ type: 'subscribe', bbox: boxes, snapshot: true }));
      ws?.on('pong', () => (alive = true));
      pingTimer = setInterval(() => {
        if (!alive) return ws?.terminate();
        alive = false;
        ws?.ping();
      }, 30_000);
    });

    ws.on('message', (data) => {
      const raw = data.toString();
      const event = parseOpenWatersFrame(raw);
      if (event) {
        attempt = 0;
        onEvent(event);
        return;
      }
      if (raw.includes('"welcome"') || raw.includes('"error"')) log(`openwaters: ${raw.slice(0, 300)}`);
    });

    ws.on('close', (code, reason) => {
      clearInterval(pingTimer);
      if (stopped) return;
      const base = code === 1008 ? 60_000 : 1000 * 2 ** attempt++;
      const delay = Math.min(5 * 60_000, base) * (0.75 + Math.random() * 0.5);
      log(`openwaters: closed (${code} ${reason.toString()}), reconnecting in ${Math.round(delay)} ms`);
      retryTimer = setTimeout(connect, delay);
    });

    ws.on('error', (err) => log(`openwaters: ${err.message}`));
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearInterval(pingTimer);
    ws?.close();
  };
}

/** Parses `INGEST_BBOXES`: a JSON array of `[minLat, minLon, maxLat, maxLon]`. */
export function parseBoxes(json: string): IngestBox[] {
  const value: unknown = JSON.parse(json);
  const isBox = (b: unknown): b is IngestBox => {
    if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === 'number')) return false;
    const [minLat, minLon, maxLat, maxLon] = b as IngestBox;
    return minLat < maxLat && minLon < maxLon && minLat >= -90 && maxLat <= 90 && minLon >= -180 && maxLon <= 180;
  };
  const ok = Array.isArray(value) && value.length > 0 && value.every(isBox);
  if (!ok) throw new Error(`INGEST_BBOXES must be a JSON array of [minLat, minLon, maxLat, maxLon], got ${json}`);
  return value as IngestBox[];
}
