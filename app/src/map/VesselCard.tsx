import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Vessel } from '@ais/shared';
import { syncController } from '../sync/controller';
import { colors } from './theme';

const NAV_STATUS: Record<number, string> = {
  0: 'Under way using engine',
  1: 'At anchor',
  2: 'Not under command',
  3: 'Restricted manoeuvrability',
  4: 'Constrained by draught',
  5: 'Moored',
  6: 'Aground',
  7: 'Engaged in fishing',
  8: 'Under way sailing',
};

const fmt = (value: number | null, unit: string, digits = 0) => (value === null ? '—' : `${value.toFixed(digits)}${unit}`);

/** Seconds since the backend received the vessel's last report, ticking. */
function useAgeSeconds(updatedAt: number): number {
  const [now, setNow] = useState(() => syncController.clock.now());
  useEffect(() => {
    const id = setInterval(() => setNow(syncController.clock.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, Math.round((now - updatedAt) / 1000));
}

export function VesselCard({ vessel, onClose, bottomInset }: { vessel: Vessel; onClose: () => void; bottomInset: number }) {
  const age = useAgeSeconds(vessel.updatedAt);
  return (
    <View style={[styles.card, { bottom: bottomInset + 32 }]}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>
            {vessel.name ?? 'Unknown vessel'}
          </Text>
          <Text style={styles.subtitle}>
            MMSI {vessel.mmsi}
            {vessel.navStatus !== null && NAV_STATUS[vessel.navStatus] ? ` · ${NAV_STATUS[vessel.navStatus]}` : ''}
          </Text>
        </View>
        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close">
          <Text style={styles.close}>✕</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Stat label="SOG" value={fmt(vessel.sog, ' kn', 1)} />
        <Stat label="COG" value={fmt(vessel.cog, '°')} />
        <Stat label="HDG" value={fmt(vessel.heading, '°')} />
        <Stat label="Updated" value={`${age}s ago`} />
      </View>
      <Text style={styles.attribution}>
        AIS data: Open Waters AIS{vessel.source ? ` · ${vessel.source}` : ''}
      </Text>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={styles.statValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    left: 12,
    right: 12,
    padding: 16,
    borderRadius: 16,
    backgroundColor: colors.surface,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  title: { fontSize: 18, fontWeight: '700', color: colors.ink },
  subtitle: { fontSize: 13, color: colors.muted, marginTop: 2 },
  close: { fontSize: 18, color: colors.muted },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  stat: { alignItems: 'flex-start' },
  statLabel: { fontSize: 11, fontWeight: '600', color: colors.muted, letterSpacing: 0.5 },
  attribution: { fontSize: 11, color: colors.muted },
  statValue: { fontSize: 16, fontWeight: '600', color: colors.ink, fontVariant: ['tabular-nums'], marginTop: 2 },
});
