import { createMMKV } from 'react-native-mmkv';
import { AIS_SERVER_URL } from '../config';
import { loadVesselCache, saveVesselCache } from '../core/persistence';
import { SyncController } from '../core/SyncController';

const storage = createMMKV({ id: 'ais-cache' });

/** One controller for the app's lifetime; screens come and go, the cache stays. */
export const syncController = new SyncController({ url: AIS_SERVER_URL });

loadVesselCache(syncController.store, storage, Date.now());

let savedVersion = -1;
export function persistCache(): void {
  const { store } = syncController;
  if (store.version === savedVersion) return;
  saveVesselCache(store, storage);
  savedVersion = store.version;
}
