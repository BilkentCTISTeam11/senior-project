import { useTranslation } from 'react-i18next';
import { planName } from '../lib/localNames';
import { useLocation, useNavigate } from 'react-router';
import { type PlanDefinition, useMe, usePlans, useSwitchPlan } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';

function featureLines(p: PlanDefinition, t: (k: string, o?: Record<string, unknown>) => string) {
  const q = (n: number | null) => (n === null ? t('plans.unlimited') : String(n));
  return [
    // S6: the design quota is a hidden limit equal to the room quota (one design per room); AI comes with the credits.
    { ok: true, text: t('plans.f.rooms', { rooms: q(p.roomQuota), designs: q(p.roomQuota) }) },
    { ok: true, text: t('plans.f.configurator') },
    { ok: p.captureEnabled, text: t('plans.f.capture') },
    { ok: p.monthlyCredits > 0, text: t('plans.f.ai') },
    { ok: true, text: t('plans.f.placements', { n: q(p.placementQuota) }) },
  ];
}

/** Screen 15 — Plan comparison [FR-SUB-10/11/12/13/15]: three cards side by side, no payment step. */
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
  const list = plans.data ?? [];
  // The middle paid plan is the one the design highlights; fall back to the current plan.
  const highlighted = list.find((p) => p.price > 0)?.code ?? currentCode;

  return (
    <div className="mx-auto max-w-[1000px] md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">
        {hitLimit ? t('plans.limitTitle') : t('plans.title')}
      </h1>
      <p className="mt-1 text-sm text-ink-500">{t('plans.noPayment')}</p>
      {switchPlan.isSuccess && (
        <Alert tone="success" className="mt-4">
          {t('plans.switched')}
        </Alert>
      )}
      {plans.isPending && <p className="mt-5 text-ink-500">{t('common.loading')}</p>}
      <div className="mt-5 grid gap-4 md:grid-cols-3">
        {list.map((p) => {
          const current = p.code === currentCode;
          const paid = p.price > 0;
          const hero = p.code === highlighted;
          return (
            <div
              key={p.code}
              className={cn(
                'flex flex-col rounded-xl border bg-ink-50 p-4',
                hero ? 'border-emerald-500' : 'border-ink-200',
              )}
            >
              <h2 className="text-sm font-semibold">{planName(t, p)}</h2>
              <p className="mt-1 text-lg font-semibold">
                {p.price === 0
                  ? t('plans.free')
                  : `${p.price.toLocaleString('tr-TR')} TL${
                      p.period === 'MONTHLY'
                        ? t('plans.perMonth')
                        : p.period === 'ANNUAL'
                          ? t('plans.perYear')
                          : ''
                    }`}
              </p>
              <ul className="mt-3 flex-1 space-y-1 text-xs text-ink-500">
                {featureLines(p, t).map((f) => (
                  <li key={f.text} className={cn(!f.ok && 'line-through opacity-60')}>
                    - {f.text}
                  </li>
                ))}
              </ul>
              {principal ? (
                <Button
                  block
                  size="sm"
                  className="mt-4 h-10 rounded-lg"
                  variant={hero ? 'primary' : 'secondary'}
                  disabled={current}
                  loading={switchPlan.isPending && switchPlan.variables === p.code}
                  onClick={() => switchPlan.mutate(p.code)}
                >
                  {current ? t('plans.current') : paid ? t('plans.select') : t('plans.stayFree')}
                </Button>
              ) : (
                <Button
                  block
                  size="sm"
                  className="mt-4 h-10 rounded-lg"
                  variant={hero ? 'primary' : 'secondary'}
                  onClick={() => navigate('/login', { state: { returnTo: '/plans' } })}
                >
                  {paid ? t('plans.select') : t('plans.stayFree')}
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
