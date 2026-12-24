import { ApiError } from '@keyif/api-client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { deleteAccount } from '../../account/account.api';
import { wipeDeletedAccount } from '../../account/pendingWipe';
import { useSession } from '../../auth/session';
import { colors, spacing } from '../../theme';
import { AppBar, Button, Card, Field, Screen, toast } from '../../ui';

/**
 * M9-3D: account deletion. The password is the re-authentication; a confirmation sheet makes the irreversible step deliberate.
 * Only after the server accepted the request does this phone wipe its own copies (scans, object-crop sidecars, detector model)
 * and sign out, so a wrong password never costs the person any data. When the answer never arrives, the next refresh of the
 * session says whether the account is gone, and `account/pendingWipe` wipes then.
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
    try {
      await deleteAccount(password).catch((reason: unknown) => {
        // An earlier try went through, only its answer was lost.
        if (!(reason instanceof ApiError && reason.code === 'ACCOUNT_DELETED')) throw reason;
      });
    } catch (reason) {
      setConfirm(false);
      if (reason instanceof ApiError && reason.code === 'PASSWORD_INCORRECT') setError(t('settings.delete.wrongPassword'));
      else if (reason instanceof ApiError && reason.code === 'ACCOUNT_DELETE_UNSUPPORTED') setError(t('settings.delete.unsupported'));
      else setError(t('common.error'));
      setBusy(false);
      return;
    }
    // The account is gone on the server. Everything below is best effort and never undoes that.
    if (ownerKey) await wipeDeletedAccount(ownerKey);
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
