import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useEffect } from 'react';
import { ToastViewport } from '../ui';
import { restoreLanguage } from '../i18n';
import { colors } from '../theme';

export default function RootLayout() {
  useEffect(() => { void restoreLanguage(); }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.ink[50] } }}>
          <Stack.Screen name="(tabs)" />
          <Stack.Protected guard={__DEV__}>
            <Stack.Screen name="dev/ui" options={{ presentation: 'card' }} />
          </Stack.Protected>
        </Stack>
        <ToastViewport />
        <StatusBar style="dark" />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
