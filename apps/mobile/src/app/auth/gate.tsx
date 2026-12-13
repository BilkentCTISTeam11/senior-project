import { useLocalSearchParams } from 'expo-router';
import { GuestGate } from '../../auth/GuestGate';
import type { GateFeature } from '../../auth/requireAuth';
import { safeReturnTo } from '../../auth/returnTo';

export default function GateScreen() {
  const { feature, returnTo } = useLocalSearchParams<{ feature?: string; returnTo?: string }>();
  const gateFeature: GateFeature = feature === 'rooms' || feature === 'messages' || feature === 'profile' || feature === 'cart' ? feature : 'favorites';
  return <GuestGate feature={gateFeature} returnTo={safeReturnTo(returnTo)} />;
}
