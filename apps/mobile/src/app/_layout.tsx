import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect } from 'react';
import '../ui/fontScale';
import { Screen, Spinner, ToastViewport, toast } from '../ui';
import { restoreLanguage } from '../i18n';
import i18n from '../i18n';
import { clearSharedImages } from '../editor/shareImage';
import { colors } from '../theme';
import '../capabilities';
import { queryClient } from '../api/queryClient';
import { finishWipes } from '../account/pendingWipe';
import { onSessionExpired, useSession } from '../auth/session';
import { isCustomer } from '../auth/roles';
import { useHomeCaptureUploads } from '../capture/useHomeCaptureUploads';
import { installDetectorModelSessionClear } from '../capture/detectorState';
import { DetectorConsentSweep } from '../capture/DetectorConsentSweep';
import { useEvidenceHousekeeping } from '../objectCapture/useEvidenceHousekeeping';
import { AppLockGate } from '../auth/AppLockGate';

void SplashScreen.preventAutoHideAsync();
// Sign-out and account switches remove the detector model, whether or not the capture screen was opened.
installDetectorModelSessionClear();
// M9-3D: a wipe of a deleted account's local data that was cut short.
void finishWipes();

export default function RootLayout() {
  useEffect(() => { void restoreLanguage(); clearSharedImages(); }, []);
  const status = useSession((state) => state.status);
  const role = useSession((state) => state.principal?.role);
  const customer = isCustomer(role);
  useHomeCaptureUploads();
  // OC-06: scan photos of another user, or older than their limits, go on sign-in and on every return to the foreground.
  useEvidenceHousekeeping();
  useEffect(() => {
    void useSession.getState().bootstrap().catch(() => {});
    return onSessionExpired((reason) => toast.show(i18n.t(reason === 'suspended' ? 'roleShell.accountSuspended' : 'login.sessionExpired')));
  }, []);
  useEffect(() => { if (status !== 'booting') void SplashScreen.hideAsync(); }, [status]);
  return (
    <QueryClientProvider client={queryClient}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {status === 'booting' ? <Screen><Spinner /></Screen> : <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.ink[50] } }}>
          <Stack.Protected guard={customer}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="auth/gate" />
            <Stack.Screen name="plans" />
            <Stack.Screen name="rooms/onboarding" />
            <Stack.Screen name="rooms/new" />
            <Stack.Screen name="rooms/capture" />
            <Stack.Screen name="rooms/capture-review" />
            <Stack.Screen name="rooms/home-review" />
            <Stack.Screen name="homes/[id]" />
            <Stack.Screen name="homes/[id]/3d" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
            <Stack.Screen name="buildings/index" />
            <Stack.Screen name="buildings/[id]" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
            <Stack.Screen name="rooms/capture-similar" />
            <Stack.Screen name="rooms/[id]/scan-summary" />
            <Stack.Screen name="rooms/templates" />
            <Stack.Screen name="rooms/configurator" />
            <Stack.Screen name="notifications" />
            <Stack.Screen name="messages/new" />
            <Stack.Screen name="search/index" />
            <Stack.Screen name="search/results" />
            <Stack.Screen name="search/filters" options={{ presentation: 'modal' }} />
            <Stack.Screen name="search/sort" options={{ presentation: 'modal' }} />
            <Stack.Screen name="product/[slug]" options={({ route }) => ({ animation: (route.params as { swap?: string } | undefined)?.swap ? 'fade' : 'default' })} />
            <Stack.Screen name="product/[slug]/place" options={{ presentation: 'modal' }} />
            <Stack.Screen name="product/[slug]/media" options={{ presentation: 'fullScreenModal' }} />
            <Stack.Screen name="vendor/[slug]" />
            <Stack.Screen name="map" />
            <Stack.Screen name="favorites" />
            <Stack.Screen name="credits" />
            <Stack.Screen name="editor/[designId]" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
          </Stack.Protected>
          <Stack.Protected guard={role === 'VENDOR_USER'}>
            <Stack.Screen name="(vendor)" />
            <Stack.Screen name="vendor-scan/index" options={{ gestureEnabled: false }} />
            <Stack.Screen name="vendor-scan/status" />
            <Stack.Screen name="vendor-models/index" />
            <Stack.Screen name="vendor-models/[productId]" />
            {/* OC-12 S4R-5: the test-stack guided capture (EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=1 only). */}
            <Stack.Screen name="vendor-scan/guided" options={{ gestureEnabled: false }} />
            <Stack.Screen name="vendor-panel" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
          </Stack.Protected>
          <Stack.Protected guard={role === 'ADMIN'}>
            <Stack.Screen name="(admin)" />
            <Stack.Screen name="admin-panel" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
          </Stack.Protected>
          <Stack.Screen name="auth/login" />
          <Stack.Screen name="auth/register/index" />
          <Stack.Screen name="auth/register/user" />
          <Stack.Screen name="auth/register/vendor" />
          <Stack.Screen name="auth/vendor-submitted" />
          <Stack.Screen name="auth/forgot-password/index" />
          <Stack.Screen name="auth/forgot-password/sent" />
          <Stack.Screen name="settings/index" />
          <Stack.Screen name="settings/account" />
          <Stack.Screen name="settings/password" />
          <Stack.Screen name="settings/language" />
          <Stack.Screen name="settings/delete-account" />
          <Stack.Screen name="settings/raw-scans" />
          <Stack.Protected guard={role !== 'ADMIN'}>
            <Stack.Screen name="messages/[id]" />
          </Stack.Protected>
          <Stack.Protected guard={__DEV__ && customer}>
            <Stack.Screen name="dev/ui" options={{ presentation: 'card' }} />
            <Stack.Screen name="dev/multiroom" options={{ presentation: 'card' }} />
          </Stack.Protected>
        </Stack>}
        {customer && status === 'authenticated' && <DetectorConsentSweep />}
        {/* M5: Face ID / passcode lock for admin and vendor accounts (only while DEVICE_BINDING is on). */}
        <AppLockGate />
        <ToastViewport />
        <StatusBar style="dark" />
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </QueryClientProvider>
  );
}
