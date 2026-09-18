import { Check, Minus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { type PlanDefinition, useMe, usePlans, useSwitchPlan } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { cn } from '../lib/cn';

function featureLines(p: PlanDefinition, t: (k: string, o?: Record<string, unknown>) => string) {
  const q = (n: number | null) => (n === null ? t('plans.unlimited') : String(n));
  return [
    { ok: true, text: t('plans.f.rooms', { rooms: q(p.roomQuota), designs: q(p.designQuota) }) },
    { ok: true, text: t('plans.f.configurator') },
    { ok: p.captureEnabled, text: t('plans.f.capture') },
    { ok: p.aiEnabled, text: t('plans.f.ai') },
    { ok: true, text: t('plans.f.placements', { n: q(p.placementQuota) }) },
  ];
}

/** Screen 15 — Plan comparison [FR-SUB-10/11/12/13/15]: no payment step, selection changes entitlements directly. */
export function PlansPage() {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const plans = usePlans('END_USER');
  const me = useMe();
  const switchPlan = useSwitchPlan();
  const navigate = useNavigate();
  const location = useLocation();
  const hitLimit = (location.state as { reason?: string } | null)?.reason === 'quota';
  const currentCode = me.data?.entitlements.plan.code;

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title={t('plans.title')} back />
      <h2 className="text-xl font-semibold tracking-tight">{hitLimit ? t('plans.limitTitle') : t('plans.chooseTitle')}</h2>
      <p className="mt-1 text-sm text-ink-500">{t('plans.noPayment')}</p>
      {switchPlan.isSuccess && <Alert tone="success" className="mt-4">{t('plans.switched')}</Alert>}
      <div className="mt-5 space-y-4">
        {plans.data?.map((p) => {
          const current = p.code === currentCode;
          const paid = p.price > 0;
          return (
            <div key={p.id} className={cn('rounded-card border bg-white p-5', paid ? 'border-2 border-ink-950' : 'border-ink-200')}>
              <div className="flex items-baseline justify-between">
                <h3 className="text-lg font-semibold">{p.name}</h3>
                <p className="font-semibold">
                  {p.price === 0
                    ? t('plans.free')
                    : `${p.price.toLocaleString('tr-TR')} TL${p.period === 'MONTHLY' ? t('plans.perMonth') : p.period === 'ANNUAL' ? t('plans.perYear') : ''}`}
                </p>
              </div>
              <ul className="mt-3 space-y-1.5 text-sm">
                {featureLines(p, t).map((f) => (
                  <li key={f.text} className={cn('flex items-center gap-2', !f.ok && 'text-ink-300')}>
                    {f.ok ? <Check className="size-4 text-success-600" aria-hidden /> : <Minus className="size-4" aria-hidden />}
                    {f.text}
                  </li>
                ))}
              </ul>
              {principal ? (
                <Button
                  block
                  className="mt-4"
                  variant={paid ? 'primary' : 'secondary'}
                  disabled={current}
                  loading={switchPlan.isPending && switchPlan.variables === p.code}
                  onClick={() => switchPlan.mutate(p.code)}
                >
                  {current ? t('plans.current') : paid ? t('plans.choose', { name: p.name }) : t('plans.stayFree')}
                </Button>
              ) : (
                <Button block className="mt-4" variant={paid ? 'primary' : 'secondary'} onClick={() => navigate('/login', { state: { returnTo: '/plans' } })}>
                  {t('auth.signIn')}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-ink-500">{t('plans.capabilityNote')}</p>
    </div>
  );
}
