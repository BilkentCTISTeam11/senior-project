import { planCreditCost } from '@keyif/api-client';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { usePlanCatalogue, useMe } from '../../auth/auth.api';
import { isEmbedded } from '../../embed/host';

export interface AiAllowance {
  /** `aiEnabled` of the plan; true while the profile is still loading. */
  enabled: boolean;
  remaining: number;
  exhausted: boolean;
  roomDesignCost: number | null;
  productSuggestionCost: number | null;
  /** The user is already on a paid plan (so no upsell CTA at 0). */
  paid: boolean;
  userId: string | undefined;
}

export function useAiAllowance(): AiAllowance {
  const me = useMe();
  const catalogue = usePlanCatalogue().data;
  const entitlements = me.data?.entitlements;
  const list = catalogue?.plans ?? [];
  const current = entitlements ? list.find((p) => p.code === entitlements.plan.code) : undefined;
  return {
    enabled: entitlements ? entitlements.aiEnabled : true,
    remaining: entitlements?.credits?.total ?? 0,
    exhausted: entitlements ? (entitlements.credits?.total ?? 0) <= 0 : false,
    roomDesignCost: catalogue ? planCreditCost(catalogue, 'room_design', 'auto') : null,
    productSuggestionCost: catalogue ? planCreditCost(catalogue, 'product_suggestion', 'auto') : null,
    paid: (current?.price ?? 0) > 0 || (current?.priceUsdCents ?? 0) > 0,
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
  const paidAtZero = kind === 'empty' && allowance.paid;
  return (
    <div data-testid="ai-upsell" className="space-y-3">
      <Alert tone="info">
        {kind === 'noPlan'
          ? t('editor.ai.upsell.noPlan')
          : paidAtZero
            ? t('editor.ai.upsell.renew')
            : t('editor.ai.upsell.empty')}
      </Alert>
      {!paidAtZero && (
        <Button type="button" block className="min-h-12" onClick={openPlans}>
          {t('editor.ai.upsell.cta')}
        </Button>
      )}
    </div>
  );
}
