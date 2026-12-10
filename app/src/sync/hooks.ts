import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { persistCache, syncController } from './controller';

const PERSIST_INTERVAL_MS = 15_000;

/**
 * Connects while the app is in the foreground. In the background the socket
 * is closed (no radio, no battery) and the cache is persisted; on return the
 * controller resubscribes and catches up with deltas.
 */
export function useSyncLifecycle(): void {
  useEffect(() => {
    syncController.start();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        syncController.start();
      } else {
        persistCache();
        syncController.stop();
      }
    });
    const persistTimer = setInterval(persistCache, PERSIST_INTERVAL_MS);
    return () => {
      appState.remove();
      clearInterval(persistTimer);
      persistCache();
      syncController.stop();
    };
  }, []);
}

/** Re-renders when the controller has something new (coalesced). */
export function useSyncVersion(): number {
  return useSyncExternalStore(syncController.subscribe, syncController.getVersion);
}
