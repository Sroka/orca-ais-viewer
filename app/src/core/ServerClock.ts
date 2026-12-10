/**
 * Estimates the server clock from live updates (stamped at send time), so
 * freshness is judged on server time even when the phone's clock is off.
 */
export class ServerClock {
  private offset = 0;
  private readonly localNow: () => number;

  constructor(localNow: () => number = Date.now) {
    this.localNow = localNow;
  }

  observe(serverTime: number): void {
    this.offset = serverTime - this.localNow();
  }

  now(): number {
    return this.localNow() + this.offset;
  }
}
