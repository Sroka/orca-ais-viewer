import {
  Camera,
  CircleLayer,
  FillLayer,
  Images,
  LineLayer,
  MapView,
  ShapeSource,
  SymbolLayer,
  type MapState,
} from '@rnmapbox/maps';
import type { Feature } from 'geojson';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MIN_VESSEL_ZOOM } from '@ais/shared';
import { syncController } from '../sync/controller';
import { useSyncLifecycle, useSyncVersion } from '../sync/hooks';
import { tileGridFeatures } from './tileGridFeatures';
import { VesselCard } from './VesselCard';
import { toFeatureCollection } from './vesselFeatures';
import { colors } from './theme';

const vesselIcon = require('../../assets/vessel.png');

/** Port of Rotterdam: busy enough to show plenty of traffic at z12. */
const INITIAL_CENTER: [number, number] = [4.05, 51.95];

export function VesselMapScreen() {
  useSyncLifecycle();
  const version = useSyncVersion();
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState<number | null>(null);
  const [showTiles, setShowTiles] = useState(false);

  const { subscriptions, store } = syncController;
  // `version` changes whenever the controller has news; the rest is derived.
  const vessels = useMemo(() => toFeatureCollection(syncController.visibleVessels()), [version]);
  const tileGrid = useMemo(
    () => (showTiles ? tileGridFeatures(store.cachedTiles, subscriptions.visibleTiles, subscriptions.subscribedTiles) : null),
    [version, showTiles, store, subscriptions],
  );
  const selectedVessel = selected === null ? undefined : store.get(selected);

  const onCameraChanged = useCallback((state: MapState) => {
    const { bounds, zoom } = state.properties;
    syncController.setViewport({ west: bounds.sw[0]!, south: bounds.sw[1]!, east: bounds.ne[0]!, north: bounds.ne[1]! }, zoom);
  }, []);

  const onVesselPress = useCallback((e: { features: Feature[] }) => {
    const mmsi = e.features[0]?.properties?.mmsi;
    if (typeof mmsi === 'number') setSelected(mmsi);
  }, []);

  return (
    <View style={styles.root}>
      <MapView
        style={StyleSheet.absoluteFill}
        styleURL="mapbox://styles/mapbox/light-v11"
        onCameraChanged={onCameraChanged}
        onMapIdle={onCameraChanged}
        onPress={() => setSelected(null)}
        pitchEnabled={false}
        scaleBarEnabled={false}
        logoPosition={{ bottom: insets.bottom + 4, left: 8 }}
        attributionPosition={{ bottom: insets.bottom + 4, right: 8 }}
      >
        <Camera defaultSettings={{ centerCoordinate: INITIAL_CENTER, zoomLevel: 12.5 }} />
        <Images images={{ vessel: { image: vesselIcon, sdf: true } }} />

        {tileGrid && (
          <ShapeSource id="tile-grid" shape={tileGrid}>
            <FillLayer
              id="tile-grid-fill"
              style={{
                fillColor: ['match', ['get', 'state'], 'visible', colors.tileVisible, 'grace', colors.tileGrace, colors.tileCached],
                fillOpacity: 0.08,
              }}
            />
            <LineLayer
              id="tile-grid-line"
              style={{
                lineColor: ['match', ['get', 'state'], 'visible', colors.tileVisible, 'grace', colors.tileGrace, colors.tileCached],
                lineWidth: 1.5,
                lineDasharray: [2, 2],
              }}
            />
            <SymbolLayer
              id="tile-grid-label"
              style={{ textField: ['get', 'tile'], textSize: 11, textColor: colors.ink, textHaloColor: '#fff', textHaloWidth: 1 }}
            />
          </ShapeSource>
        )}

        <ShapeSource id="vessels" shape={vessels} onPress={onVesselPress} hitbox={{ width: 24, height: 24 }}>
          <CircleLayer
            id="vessel-selected"
            filter={['==', ['get', 'mmsi'], selected ?? -1]}
            style={{ circleRadius: 16, circleColor: colors.accent, circleOpacity: 0.2 }}
          />
          <SymbolLayer
            id="vessel-arrows"
            filter={['==', ['get', 'hasCourse'], true]}
            style={{
              iconImage: 'vessel',
              iconSize: ['interpolate', ['linear'], ['zoom'], 12, 0.35, 16, 0.6],
              iconRotate: ['get', 'rotation'],
              iconRotationAlignment: 'map',
              iconAllowOverlap: true,
              iconIgnorePlacement: true,
              iconColor: ['case', ['get', 'moving'], colors.accent, colors.moored],
              iconHaloColor: '#fff',
              iconHaloWidth: 1,
            }}
          />
          <CircleLayer
            id="vessel-dots"
            filter={['==', ['get', 'hasCourse'], false]}
            style={{ circleRadius: 4, circleColor: colors.moored, circleStrokeColor: '#fff', circleStrokeWidth: 1 }}
          />
          <SymbolLayer
            id="vessel-names"
            minZoomLevel={14}
            style={{
              textField: ['get', 'name'],
              textSize: 11,
              textOffset: [0, 1.4],
              textColor: colors.ink,
              textHaloColor: '#fff',
              textHaloWidth: 1,
              textOptional: true,
            }}
          />
        </ShapeSource>
      </MapView>

      <View style={[styles.topBar, { top: insets.top + 8 }]} pointerEvents="box-none">
        <StatusPill vesselCount={vessels.features.length} />
        <Pressable
          onPress={() => setShowTiles((s) => !s)}
          style={[styles.chip, showTiles && styles.chipActive]}
          accessibilityRole="switch"
          accessibilityState={{ checked: showTiles }}
        >
          <Text style={[styles.chipText, showTiles && styles.chipTextActive]}>Tiles</Text>
        </Pressable>
      </View>

      {syncController.viewport !== 'ok' && (
        <View style={styles.hint} pointerEvents="none">
          <Text style={styles.hintText}>
            {syncController.viewport === 'zoomed-out'
              ? `Zoom in to level ${MIN_VESSEL_ZOOM} to see vessels`
              : 'Area too large, zoom in'}
          </Text>
        </View>
      )}

      {selectedVessel && <VesselCard vessel={selectedVessel} onClose={() => setSelected(null)} bottomInset={insets.bottom} />}
    </View>
  );
}

function StatusPill({ vesselCount }: { vesselCount: number }) {
  const { status, subscriptions } = syncController;
  const dot = status === 'open' ? colors.ok : status === 'connecting' ? colors.warn : colors.error;
  return (
    <View style={styles.chip}>
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <Text style={styles.chipText}>
        {status === 'open'
          ? `${vesselCount} vessels · ${subscriptions.visibleTiles.size} × z${syncController.tileZoom} tiles`
          : status}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.water },
  topBar: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', justifyContent: 'space-between' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: colors.surface,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  chipActive: { backgroundColor: colors.ink },
  chipText: { color: colors.ink, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  chipTextActive: { color: '#fff' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  hint: {
    position: 'absolute',
    alignSelf: 'center',
    top: '45%',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(11, 31, 51, 0.85)',
  },
  hintText: { color: '#fff', fontSize: 14, fontWeight: '600' },
});
