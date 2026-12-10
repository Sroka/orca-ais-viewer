import Mapbox from '@rnmapbox/maps';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { MAPBOX_TOKEN } from './src/config';
import { VesselMapScreen } from './src/map/VesselMapScreen';

void Mapbox.setAccessToken(MAPBOX_TOKEN);

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <VesselMapScreen />
    </SafeAreaProvider>
  );
}
