import { router } from 'expo-router';
import { useSession } from '../../auth/session';
import { settingsDestination } from '../../auth/roles';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { updateMe } from '../../account/account.api';
import { useMe } from '../../api/client';
import { colors, spacing } from '../../theme';
import { AppBar, Button, Field, Screen, toast } from '../../ui';

export default function AccountSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const [draftName, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = draftName ?? me.data?.name ?? '';
  async function save() {
    if (name.trim().length < 2 || busy) return;
    setBusy(true);
    try { await updateMe({ name: name.trim() }); toast.show(t('account.saved')); const role = useSession.getState().principal?.role; router.dismissTo(settingsDestination(role)); }
    catch { toast.show(t('common.error')); }
    finally { setBusy(false); }
  }
  return <Screen padded={false}><AppBar title={t('account.accountInfo')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, gap: spacing[5] }}>
      <Field label={t('fields.name')} value={name} onChangeText={setName} autoComplete="name" />
      <Field label={t('fields.email')} value={me.data?.email ?? ''} editable={false} />
      <Text style={{ color: colors.ink[500] }}>{t('account.emailReadOnly')}</Text>
      <Button block loading={busy} disabled={name.trim().length < 2 || name.trim() === me.data?.name} onPress={() => { void save(); }}>{t('common.save')}</Button>
    </View>
  </Screen>;
}
