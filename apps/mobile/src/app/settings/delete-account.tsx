import { ApiError } from '@keyif/api-client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { deleteAccount } from '../../account/account.api';
import { clearPendingWipe, markPendingWipe, wipeLocalData } from '../../account/pendingWipe';
import { useSession } from '../../auth/session';
import { colors, spacing } from '../../theme';
import { AppBar, Button, Card, Field, Screen, toast } from '../../ui';

/**
 * M9-3D: account deletion. The password is the re-authentication; a confirmation sheet makes the irreversible step deliberate.
 * Only after the server accepted the request does this phone wipe its own copies (scans, object-crop sidecars, detector model)
 * and sign out, so a wrong password never costs the person any data. The owner is written down before the request
 * (`pendingWipe`), so a kill between the server's answer and the wipe is finished on the next launch.
 */
export default function DeleteAccountSettings() {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (busy || !password) return;
    setBusy(true);
    setError('');
    const ownerKey = useSession.getState().principal?.id;
    if (ownerKey) await markPendingWipe(ownerKey);
    try {
      await deleteAccount(password);
    } catch (reason) {
      setConfirm(false);
      // A definite answer from the server (4xx) means nothing was deleted: the mark goes. A network or 5xx failure keeps it,
      // because the account may have been deleted although the answer never arrived.
      const refused = reason instanceof ApiError && reason.statusCode >= 400 && reason.statusCode < 500;
      if (refused && ownerKey) await clearPendingWipe(ownerKey);
      if (reason instanceof ApiError && reason.code === 'PASSWORD_INCORRECT') setError(t('settings.delete.wrongPassword'));
      else if (reason instanceof ApiError && reason.code === 'ACCOUNT_DELETE_UNSUPPORTED') setError(t('settings.delete.unsupported'));
      else setError(t('common.error'));
      setBusy(false);
      return;
    }
    // The account is gone on the server. Everything below is best effort and never undoes that.
    if (ownerKey) {
      await wipeLocalData(ownerKey);
      await clearPendingWipe(ownerKey);
    }
    await useSession.getState().logout().catch(() => {});
    setConfirm(false);
    setBusy(false);
    toast.show(t('settings.delete.done'));
    router.replace('/');
  }

  return (
    <Screen scroll padded={false}>
      <AppBar title={t('settings.delete.title')} back safeArea={false} />
      <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[4] }}>
        <Text style={{ color: colors.ink[950] }}>{t('settings.delete.intro')}</Text>
        <Text style={{ color: colors.ink[700] }}>{t('settings.delete.evidenceNote')}</Text>
        <Field
          testID="delete-password"
          label={t('settings.delete.password')}
          value={password}
          onChangeText={(value) => { setPassword(value); setError(''); }}
          secureTextEntry
          autoComplete="current-password"
          maxLength={128}
          error={error || undefined}
        />
        <Button testID="delete-submit" variant="danger" block disabled={!password} onPress={() => setConfirm(true)}>
          {t('settings.delete.submit')}
        </Button>
      </View>
      <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => { if (!busy) setConfirm(false); }}>
        <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}>
          <Card style={{ gap: spacing[4] }}>
            <Text>{t('settings.delete.confirm')}</Text>
            <Button testID="delete-confirm" variant="danger" loading={busy} onPress={() => { void remove(); }}>
              {t('settings.delete.confirmSubmit')}
            </Button>
            <Button variant="secondary" disabled={busy} onPress={() => setConfirm(false)}>
              {t('common.cancel')}
            </Button>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}
