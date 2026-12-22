import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button } from '../ui';
import { clearLock, lockNow, onAppStateForLock, unlock, useAppLock } from './appLock';
import { getLastAdoptedAt, useSession } from './session';

/** Tokens adopted this recently came from a sign-in the person just typed. */
const FRESH_SIGN_IN_MS = 30_000;

/**
 * M5 (O9): the lock screen over everything (including the admin and vendor WebView panels) while `useAppLock().locked`.
 * It asks once on its own; "Unlock" asks again, "Sign out" ends the session.
 */
export function AppLockGate() {
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.principal?.role);
  const locked = useAppLock((s) => s.locked);
  const failed = useAppLock((s) => s.failed);
  const previous = useRef(status);

  // A session restored from storage (at start, or after an offline start) is locked; a fresh sign-in is not.
  useEffect(() => {
    const was = previous.current;
    previous.current = status;
    if (status !== 'authenticated') clearLock();
    else if (was !== 'authenticated' && Date.now() - getLastAdoptedAt() > FRESH_SIGN_IN_MS) void lockNow(role);
  }, [status, role]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const session = useSession.getState();
      if (session.status === 'authenticated') void onAppStateForLock(next, session.principal?.role);
    });
    return () => sub.remove();
  }, []);

  const ask = () => unlock({ promptMessage: t('appLock.prompt'), cancelLabel: t('appLock.cancel') });
  useEffect(() => {
    if (locked && !failed) void ask();
    // Only when the lock appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked]);

  if (!locked || status !== 'authenticated') return null;
  return (
    <View style={styles.cover} accessibilityViewIsModal testID="app-lock">
      <Text style={styles.title} accessibilityRole="header">{t('appLock.title')}</Text>
      <Text style={styles.body}>{t('appLock.body')}</Text>
      <View style={styles.actions}>
        <Button block onPress={() => void ask()}>{t('appLock.unlock')}</Button>
        <Button block variant="ghost" onPress={() => void useSession.getState().logout().catch(() => {}).finally(clearLock)}>
          {t('appLock.signOut')}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    backgroundColor: colors.ink[50],
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing[6],
    zIndex: 1000,
    elevation: 1000,
  },
  title: {
    fontSize: typography.sizes[20], lineHeight: typography.lineHeights[20], fontWeight: typography.weights.semibold,
    color: colors.ink[950], textAlign: 'center',
  },
  body: { fontSize: typography.sizes[15], lineHeight: typography.lineHeights[15], color: colors.ink[700], textAlign: 'center', marginTop: spacing[2] },
  actions: { alignSelf: 'stretch', gap: spacing[3], marginTop: spacing[6] },
});
