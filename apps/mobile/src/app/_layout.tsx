import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect } from 'react';
import '../ui/fontScale';
import { ToastViewport, toast } from '../ui';
import { restoreLanguage } from '../i18n';
import i18n from '../i18n';
import { colors } from '../theme';
import '../capabilities';
import { queryClient } from '../api/queryClient';
import { onSessionExpired, useSession } from '../auth/session';

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  useEffect(() => { void restoreLanguage(); }, []);
  const status = useSession((state) => state.status);
  useEffect(() => {
    void useSession.getState().bootstrap().catch(() => {});
    return onSessionExpired(() => toast.show(i18n.t('login.sessionExpired')));
  }, []);
  useEffect(() => { if (status !== 'booting') void SplashScreen.hideAsync(); }, [status]);
  return (
    <QueryClientProvider client={queryClient}>
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.ink[50] } }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="auth/login" />
          <Stack.Screen name="auth/register/index" />
          <Stack.Screen name="auth/register/user" />
          <Stack.Screen name="auth/register/vendor" />
          <Stack.Screen name="auth/vendor-submitted" />
          <Stack.Screen name="auth/forgot-password/index" />
          <Stack.Screen name="auth/forgot-password/sent" />
          <Stack.Screen name="auth/gate" />
          <Stack.Screen name="settings/index" />
          <Stack.Screen name="settings/account" />
          <Stack.Screen name="settings/password" />
          <Stack.Screen name="settings/language" />
          <Stack.Screen name="plans" />
          <Stack.Screen name="rooms/onboarding" />
          <Stack.Screen name="rooms/new" />
          <Stack.Screen name="rooms/templates" />
          <Stack.Screen name="rooms/configurator" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="messages/new" />
          <Stack.Screen name="messages/[id]" />
          <Stack.Screen name="search/index" />
          <Stack.Screen name="search/results" />
          <Stack.Screen name="search/filters" options={{ presentation: 'modal' }} />
          <Stack.Screen name="search/sort" options={{ presentation: 'modal' }} />
          <Stack.Screen name="product/[slug]" />
          <Stack.Screen name="product/[slug]/place" options={{ presentation: 'modal' }} />
          <Stack.Screen name="product/[slug]/media" options={{ presentation: 'fullScreenModal' }} />
          <Stack.Screen name="vendor/[slug]" />
          <Stack.Screen name="map" />
          <Stack.Screen name="favorites" />
          <Stack.Screen name="editor/[designId]" options={{ gestureEnabled: false, fullScreenGestureEnabled: false }} />
          <Stack.Protected guard={__DEV__}>
            <Stack.Screen name="dev/ui" options={{ presentation: 'card' }} />
          </Stack.Protected>
        </Stack>
        <ToastViewport />
        <StatusBar style="dark" />
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </QueryClientProvider>
  );
}
