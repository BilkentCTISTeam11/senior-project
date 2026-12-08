import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { usePlans, useMe } from '../../auth/auth.api';
import { isEmbedded } from '../../embed/host';

export interface AiAllowance {
  /** `aiEnabled` of the plan; true while the profile is still loading. */
  enabled: boolean;
  remaining: number;
  exhausted: boolean;
  /** The plan's monthly allowance, when the plans are known. */
  total: number | null;
  /** Allowance of the cheapest paid plan (the upsell number). */
  premiumAllowance: number | null;
  /** The user is already on a paid plan (so no upsell CTA at 0). */
  paid: boolean;
  userId: string | undefined;
}

export function useAiAllowance(): AiAllowance {
  const me = useMe();
  const plans = usePlans('END_USER');
  const entitlements = me.data?.entitlements;
  const list = plans.data ?? [];
  const current = entitlements ? list.find((p) => p.code === entitlements.plan.code) : undefined;
  // S6: the allowance is the credit pool now (the per-mode cost display is S6-6).
  const paidPlans = list.filter((p) => p.price > 0 && p.monthlyCredits > 0).sort((a, b) => a.price - b.price);
  return {
    enabled: entitlements ? entitlements.aiEnabled : true,
    remaining: entitlements?.credits?.total ?? 0,
    exhausted: entitlements ? (entitlements.credits?.total ?? 0) <= 0 : false,
    total: current ? current.monthlyCredits : null,
    premiumAllowance: paidPlans[0]?.monthlyCredits ?? null,
    paid: (current?.price ?? 0) > 0,
    userId: me.data?.id,
  };
}

/** Opens the plans: a new tab on the web (unsaved work stays), a `nav` message to the app when embedded. */
export function usePlansCta(): () => void {
  const navigate = useNavigate();
  return () => {
    if (isEmbedded()) navigate('/plans', { state: { reason: 'quota' } });
    else window.open('/plans?reason=quota', '_blank', 'noopener');
  };
}

/** "Allowance used up" / "not in your plan" with the plans CTA (none for a premium user at 0). */
export function AiUpsell({ kind }: { kind: 'empty' | 'noPlan' }) {
  const { t } = useTranslation();
  const allowance = useAiAllowance();
  const openPlans = usePlansCta();
  const premiumAtZero = kind === 'empty' && allowance.paid;
  return (
    <div data-testid="ai-upsell" className="space-y-3">
      <Alert tone="info">
        {kind === 'noPlan'
          ? t('editor.ai.upsell.noPlan')
          : premiumAtZero
            ? t('editor.ai.upsell.emptyPremium')
            : t('editor.ai.upsell.empty', { n: allowance.premiumAllowance ?? '' })}
      </Alert>
      {!premiumAtZero && (
        <Button type="button" block className="min-h-12" onClick={openPlans}>
          {t('editor.ai.upsell.cta')}
        </Button>
      )}
    </div>
  );
}
