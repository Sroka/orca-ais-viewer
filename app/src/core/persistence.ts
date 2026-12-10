import type { VesselStore, VesselStoreSnapshot } from './VesselStore';

/** Minimal key-value API (MMKV in the app, a Map in tests). */
export interface KeyValueStorage {
  getString(key: string): string | undefined;
  set(key: string, value: string): void;
}

const KEY = 'vessel-cache/v1';

/**
 * Persists the tile cache so a relaunch within the freshness window paints
 * the last view immediately and resyncs with deltas. Anything older than
 * two minutes is dropped on load, as the challenge requires.
 */
export function loadVesselCache(store: VesselStore, storage: KeyValueStorage, serverNow: number): boolean {
  const raw = storage.getString(KEY);
  if (!raw) return false;
  try {
    store.hydrate(JSON.parse(raw) as VesselStoreSnapshot, serverNow);
    return true;
  } catch {
    return false;
  }
}

export function saveVesselCache(store: VesselStore, storage: KeyValueStorage): void {
  storage.set(KEY, JSON.stringify(store.toSnapshot()));
}
