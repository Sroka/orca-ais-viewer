import type { ClientMessage, ServerMessage } from '@ais/shared';

export type ConnectionStatus = 'connecting' | 'open' | 'closed';

/** The subset of the WebSocket API we use, so tests can inject a fake. */
export interface SocketLike {
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
  readonly readyState: number;
}

export interface AisConnectionOptions {
  url: string;
  onOpen: () => void;
  onMessage: (msg: ServerMessage) => void;
  onStatus?: (status: ConnectionStatus) => void;
  createSocket?: (url: string) => SocketLike;
}

const OPEN = 1;

/**
 * A WebSocket that reconnects with jittered exponential backoff. It holds no
 * subscription state: `onOpen` fires on every (re)connect and the owner
 * resubscribes, so the server never needs session state.
 */
export class AisConnection {
  private socket: SocketLike | undefined;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private readonly opts: AisConnectionOptions;

  constructor(opts: AisConnectionOptions) {
    this.opts = opts;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.retry);
    const s = this.socket;
    this.socket = undefined;
    if (s) {
      s.onclose = s.onerror = s.onmessage = s.onopen = null;
      s.close();
    }
    this.opts.onStatus?.('closed');
  }

  /** Sends if connected; otherwise drops, since `onOpen` resubscribes from state. */
  send(msg: ClientMessage): void {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(msg));
  }

  private connect(): void {
    this.opts.onStatus?.('connecting');
    const create = this.opts.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
    const s = create(this.opts.url);
    this.socket = s;

    s.onopen = () => {
      this.attempt = 0;
      this.opts.onStatus?.('open');
      this.opts.onOpen();
    };
    s.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        this.opts.onMessage(JSON.parse(event.data) as ServerMessage);
      } catch {
        // Ignore malformed frames.
      }
    };
    s.onerror = () => {};
    s.onclose = () => {
      if (!this.running || this.socket !== s) return;
      this.opts.onStatus?.('closed');
      const delay = Math.min(15_000, 500 * 2 ** this.attempt++) * (0.75 + Math.random() * 0.5);
      this.retry = setTimeout(() => this.connect(), delay);
    };
  }
}
