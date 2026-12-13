/** Vessels are only rendered at or above this map zoom (challenge requirement). */
export const MIN_VESSEL_ZOOM = 12;

/**
 * Data tiles follow the camera: the tile zoom is the camera zoom rounded
 * down, so a phone screen always covers a handful of tiles. Zoomed out they
 * are big (z12, ~6 km at 52°N), zoomed in they are small. Past MAX_TILE_ZOOM
 * (~600 m) smaller tiles buy nothing but more subscriptions.
 */
export const MIN_TILE_ZOOM = MIN_VESSEL_ZOOM;
export const MAX_TILE_ZOOM = 16;

/** Vessels not updated within this window are considered stale and hidden. */
export const VESSEL_FRESHNESS_MS = 2 * 60 * 1000;
