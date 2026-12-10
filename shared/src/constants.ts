/** Vessels are only rendered at or above this map zoom (challenge requirement). */
export const MIN_VESSEL_ZOOM = 12;

/**
 * Data is partitioned, cached and subscribed to on a fixed z12 tile grid,
 * independent of the camera zoom. Since vessels are only shown at z >= 12, a
 * phone viewport always covers a handful of z12 tiles, and every client and
 * the server agree on the same cache/subscription keys.
 */
export const DATA_TILE_ZOOM = 12;

/** Vessels not updated within this window are considered stale and hidden. */
export const VESSEL_FRESHNESS_MS = 2 * 60 * 1000;
