import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TileSubscriptionManager } from './TileSubscriptionManager';

function setup(graceMs = 1000) {
  const log: string[] = [];
  const m = new TileSubscriptionManager({
    graceMs,
    onSubscribe: (t) => log.push(`+${t.join(',')}`),
    onUnsubscribe: (t) => log.push(`-${t.join(',')}`),
  });
  return { m, log };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('TileSubscriptionManager', () => {
  it('subscribes new visible tiles in one batch', () => {
    const { m, log } = setup();
    m.setVisible(['a', 'b']);
    expect(log).toEqual(['+a,b']);
    expect([...m.subscribedTiles]).toEqual(['a', 'b']);
  });

  it('releases tiles that left the view only after the grace period', () => {
    const { m, log } = setup(1000);
    m.setVisible(['a', 'b']);
    m.setVisible(['b', 'c']);
    expect(log).toEqual(['+a,b', '+c']);
    expect(m.isInGrace('a')).toBe(true);
    vi.advanceTimersByTime(999);
    expect(log).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(log).toEqual(['+a,b', '+c', '-a']);
    expect(m.subscribedTiles.has('a')).toBe(false);
  });

  it('does not thrash when panning back within the grace period', () => {
    const { m, log } = setup(1000);
    m.setVisible(['a']);
    m.setVisible(['b']);
    vi.advanceTimersByTime(500);
    m.setVisible(['a']);
    vi.advanceTimersByTime(5000);
    expect(log).toEqual(['+a', '+b', '-b']);
  });

  it('keeps a tile while any holder references it', () => {
    const { m, log } = setup(0);
    m.setVisible(['a']);
    m.acquire(['a']); // e.g. a followed vessel
    m.setVisible([]);
    vi.runAllTimers();
    expect(log).toEqual(['+a']);
    m.release(['a']);
    vi.runAllTimers();
    expect(log).toEqual(['+a', '-a']);
  });

  it('dispose releases everything immediately', () => {
    const { m, log } = setup();
    m.setVisible(['a', 'b']);
    m.setVisible(['b']);
    m.dispose();
    expect(log).toEqual(['+a,b', '-a,b']);
    vi.runAllTimers();
    expect(log).toHaveLength(2);
  });
});
