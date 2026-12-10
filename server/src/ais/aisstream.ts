import { parsePositionReport, type PositionReport } from './parse.ts';

const URL = 'wss://stream.aisstream.io/v0/stream';

export interface AisStreamOptions {
  apiKey: string;
  onReport: (report: PositionReport) => void;
  log?: (msg: string) => void;
}

/**
 * Keeps a world-wide PositionReport subscription to aisstream.io open,
 * reconnecting with capped exponential backoff. Returns a stop function.
 */
export function connectAisStream({ apiKey, onReport, log = console.log }: AisStreamOptions): () => void {
  const decoder = new TextDecoder();
  let ws: WebSocket | undefined;
  let attempt = 0;
  let stopped = false;
  let retryTimer: NodeJS.Timeout | undefined;

  const connect = () => {
    ws = new WebSocket(URL);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      log('aisstream: connected');
      // aisstream requires the subscription within 3 s of opening.
      ws?.send(
        JSON.stringify({
          APIKey: apiKey,
          BoundingBoxes: [[[-90, -180], [90, 180]]],
          FilterMessageTypes: ['PositionReport'],
        }),
      );
    };

    ws.onmessage = (event: MessageEvent) => {
      attempt = 0;
      const data = event.data as string | ArrayBuffer;
      const report = parsePositionReport(typeof data === 'string' ? data : decoder.decode(data));
      if (report) onReport(report);
    };

    ws.onclose = (event: CloseEvent) => {
      if (stopped) return;
      const delay = Math.min(30_000, 1000 * 2 ** attempt++);
      log(`aisstream: closed (${event.code} ${event.reason}), reconnecting in ${delay} ms`);
      retryTimer = setTimeout(connect, delay);
    };

    ws.onerror = () => {
      // onclose follows and handles the reconnect.
    };
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer);
    ws?.close();
  };
}
