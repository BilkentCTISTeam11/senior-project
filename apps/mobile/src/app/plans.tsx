import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { switchPlan, usePlans } from '../account/account.api';
import { planFeatureLines } from '../account/model';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Screen, toast } from '../ui';

export default function Plans() {
  const { t } = useTranslation();
  const { reason } = useLocalSearchParams<{ reason?: string }>();
  const status = useSession((s) => s.status);
  const plans = usePlans();
  const me = useMe();
  const [busyCode, setBusyCode] = useState('');
  const highlighted = plans.data?.find((plan) => plan.price > 0)?.code;
  async function select(code: string) {
    if (status !== 'authenticated') {
      router.push({ pathname: '/auth/login', params: { returnTo: '/plans' } });
      return;
    }
    if (busyCode) return;
    setBusyCode(code);
    try { await switchPlan(code); toast.show(t('plans.switched')); }
    catch { toast.show(t('common.error')); }
    finally { setBusyCode(''); }
  }
  return <Screen scroll padded={false}><AppBar title={reason === 'quota' ? t('plans.limitTitle') : t('plans.title')} back safeArea={false} />
    <View style={{ paddingHorizontal: spacing.gutter, paddingBottom: spacing[8], gap: spacing[4] }}>
      <Text style={{ color: colors.ink[700] }}>{t('plans.noPayment')}</Text>
      {plans.isPending && <Text>{t('common.loading')}</Text>}
      {plans.isError && <Button variant="secondary" onPress={() => { void plans.refetch(); }}>{t('common.retry')}</Button>}
      {plans.data?.map((plan) => {
        const current = plan.code === me.data?.entitlements.plan.code;
        const paid = plan.price > 0;
        return <Card key={plan.code} style={{ gap: spacing[3], borderColor: plan.code === highlighted ? colors.emerald[500] : colors.ink[200] }}>
          <Text style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{plan.name}</Text>
          <Text style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{paid ? `${plan.price.toLocaleString('tr-TR')} TL${plan.period === 'MONTHLY' ? t('plans.perMonth') : plan.period === 'ANNUAL' ? t('plans.perYear') : ''}` : t('plans.free')}</Text>
          {planFeatureLines(plan, t).map((line) => <Text key={line.text} style={{ color: line.ok ? colors.ink[700] : colors.ink[300], textDecorationLine: line.ok ? 'none' : 'line-through' }}>{line.ok ? '✓' : '–'} {line.text}</Text>)}
          <Button block variant={plan.code === highlighted ? 'primary' : 'secondary'} disabled={current} loading={busyCode === plan.code}
            onPress={() => { void select(plan.code); }}>{current ? t('plans.current') : paid ? t('plans.select') : t('plans.stayFree')}</Button>
        </Card>;
      })}
      <Text style={{ color: colors.ink[500] }}>{t('plans.capabilityNote')}</Text>
    </View>
  </Screen>;
}
