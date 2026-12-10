import { Platform } from 'react-native';

export const MAPBOX_TOKEN = process.env.EXPO_PUBLIC_MAPBOX_TOKEN ?? '';

export const AIS_SERVER_URL =
  process.env.EXPO_PUBLIC_AIS_SERVER_URL ??
  (Platform.OS === 'android' ? 'ws://10.0.2.2:8080/ws' : 'ws://localhost:8080/ws');
