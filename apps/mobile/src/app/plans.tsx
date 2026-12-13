import { quotaUsage, isPlanCatalogue, groupPlans, planCreditCost, planJobs, planModes } from '@keyif/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Text, View } from 'react-native';
import { usePlanCatalogue, switchPlan } from '../account/account.api';
import { planFeatureLines } from '../account/model';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Screen, toast } from '../ui';

export default function Plans() {
  const { t, i18n } = useTranslation();
  const params = useLocalSearchParams<{ reason?: string; used?: string; limit?: string }>();
  const { reason } = params;
  const usage = quotaUsage(params);
  const status = useSession((s) => s.status);
  const plans = usePlanCatalogue();
  const me = useMe();
  const [period, setPeriod] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [busy, setBusy] = useState(false);
  const catalogue = isPlanCatalogue(plans.data) ? plans.data : undefined;
  const cards = groupPlans(catalogue?.plans ?? []);
  const currentCode = me.data?.entitlements.plan.code;
  const money = (amount: number, currency: string) => amount.toLocaleString(i18n.language, { style: 'currency', currency });

  async function downgrade(code: string) {
    setBusy(true);
    try {
      await switchPlan(code);
      toast.show(t('plans.switched'));
    } catch {
      toast.show(t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen scroll padded={false}>
      <AppBar title={reason === 'quota' ? t('plans.limitTitle') : t('plans.title')} back safeArea={false} />
      <View style={{ paddingHorizontal: spacing.gutter, paddingBottom: spacing[8], gap: spacing[4] }}>
        {usage && <Text>{t('plans.limitUsage', usage)}</Text>}
        <Text style={{ color: colors.ink[700] }}>{t('plans.noPayment')}</Text>
        {plans.isPending && <Text>{t('common.loading')}</Text>}
        {(plans.isError || (!plans.isPending && !catalogue)) && <Button variant="secondary" onPress={() => { void plans.refetch(); }}>{t('common.retry')}</Button>}
        {cards.length > 0 && (
          <View style={{ flexDirection: 'row', gap: spacing[2] }} accessibilityLabel={t('plans.billingPeriod')}>
            {(['MONTHLY', 'ANNUAL'] as const).map((value) => (
              <Button key={value} variant={period === value ? 'primary' : 'secondary'} accessibilityState={{ selected: period === value }}
                onPress={() => setPeriod(value)}>{t(`plans.period.${value}`)}</Button>
            ))}
          </View>
        )}
        {cards.map(({ key, tier, periods }) => {
          const plan = periods[period] ?? periods.NONE ?? periods.MONTHLY ?? periods.ANNUAL;
          if (!plan) return null;
          const current = Object.values(periods).find((row) => row.code === currentCode);
          const isFree = plan.code === 'user_free' && plan.isDefault && plan.price === 0 && !plan.priceUsdCents;
          const canDowngrade = status === 'authenticated' && me.data?.role === 'END_USER' && currentCode && !current;
          return (
            <Card key={key} style={{ gap: spacing[2] }}>
              <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>
                {tier ? t(`plans.tiers.${tier}`) : t(`planNames.${plan.code}`, { defaultValue: plan.name })}
              </Text>
              {Object.values(periods).map((row) => (
                <Text key={row.code} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>
                  {money(row.price, row.currency)}
                  {row.priceUsdCents != null && ` · ${money(row.priceUsdCents / 100, 'USD')}`}
                  {row.period !== 'NONE' && t(row.period === 'MONTHLY' ? 'plans.perMonth' : 'plans.perYear')}
                </Text>
              ))}
              {current && <Text style={{ color: colors.ink[700] }}>{t('plans.current')}{current.period !== 'NONE' && ` · ${t(`plans.period.${current.period}`)}`}</Text>}
              {plan.period !== 'NONE' && plan.period !== period && (
                <Text style={{ color: colors.ink[700] }}>{t('plans.limitsForPeriod', { period: t(`plans.period.${plan.period}`) })}</Text>
              )}
              {planFeatureLines(plan, t, i18n.language).filter((line) => line.ok).map((line) => (
                <Text key={line.text} style={{ color: colors.ink[700] }}>{line.text}</Text>
              ))}
              {!isFree ? <Text style={{ color: colors.ink[700] }}>{t('common.comingSoon')}</Text> : status === 'guest' ? (
                <Button block onPress={() => router.push({ pathname: '/auth/login', params: { returnTo: '/plans' } })}>{t('plans.stayFree')}</Button>
              ) : canDowngrade ? (
                <Button block variant="secondary" loading={busy} onPress={() => Alert.alert(t('plans.confirmDowngrade'), undefined, [
                  { text: t('common.cancel'), style: 'cancel' },
                  { text: t('plans.downgrade'), onPress: () => { void downgrade(plan.code); } },
                ])}>{t('plans.downgrade')}</Button>
              ) : null}
            </Card>
          );
        })}
        {catalogue && (
          <View style={{ gap: spacing[3] }}>
            <Text accessibilityRole="header" style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('plans.creditCosts')}</Text>
            {planJobs.map((job) => (
              <Card key={job} style={{ gap: spacing[2] }}>
                <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t(`plans.job.${job}`)}</Text>
                {planModes.map((mode) => (
                  <View key={mode} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ color: colors.ink[700] }}>{t(`plans.mode.${mode}`)}</Text>
                    <Text style={{ color: colors.ink[700] }}>{planCreditCost(catalogue, job, mode) ?? t('plans.unavailable')}</Text>
                  </View>
                ))}
              </Card>
            ))}
          </View>
        )}
        <Text style={{ color: colors.ink[500] }}>{t('plans.capabilityNote')}</Text>
      </View>
    </Screen>
  );
}
