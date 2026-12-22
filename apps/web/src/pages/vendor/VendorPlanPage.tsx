import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../../lib/localNames';
import { Link, Navigate, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { VENDOR_CREDIT_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { useVendorAccess } from '../../vendor/access';
import {
  type PlanCard,
  type PlanOverview,
  type QuotaKey,
  useVendorPlan,
} from '../../vendor/account.api';
import { Panel } from '../../vendor/components/ReviewParts';
import { leave } from '../../surface/crossSurface';
import { surfaceUrl } from '../../surface/surface';

const QUOTA_ORDER: QuotaKey[] = ['products', 'ai', 'models', 'visualSearch'];
const WARN_AT = 0.8;

const fmt = (value: number, locale: string) => value.toLocaleString(locale);

const money = (amount: number, currency: string, locale: string) =>
  amount.toLocaleString(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });

/** S6-5: one card per vendor tier; its monthly and annual rows (`vendor_pro_monthly`, `vendor_pro_annual`) share the card. */
interface TierCard {
  key: string;
  monthly?: PlanCard;
  annual?: PlanCard;
  /** A row without a monthly/annual code (the imported / platform plan) gets a card of its own. */
  other?: PlanCard;
  rows: PlanCard[];
}

function tierCards(plans: PlanCard[]): TierCard[] {
  const tiers = new Map<string, TierCard>();
  for (const p of plans) {
    const match = /^(.*)_(monthly|annual)$/.exec(p.code);
    const key = match ? match[1]! : p.code;
    const tier = tiers.get(key) ?? { key, rows: [] };
    if (match?.[2] === 'monthly') tier.monthly = p;
    else if (match?.[2] === 'annual') tier.annual = p;
    else tier.other = p;
    tier.rows.push(p);
    tiers.set(key, tier);
  }
  return [...tiers.values()];
}

/**
 * V27 Plan ve Kota [FR-SUB-01, FR-SUB-02, FR-SUB-03] + S6-5 (§4.7): the vendor plans with their USD prices (shown only here,
 * never on the public plan list), the current plan, this month's usage and the scan-credit balance. No self-switch: paid
 * vendor plans are assigned by the Renoda team while payments are off.
 */
export function VendorPlanPage() {
  const { t, i18n } = useTranslation();
  const { vendor } = useVendorAccess();
  const plan = useVendorPlan();
  const navigate = useNavigate();
  const [now] = useState(() => Date.now());
  const data = plan.data;
  const locale = i18n.language;

  const limitText = (value: number | null) =>
    value === null ? t('vendorPlan.unlimited') : fmt(value, locale);
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });

  // The line closest to its limit drives the "approaching limit" notice.
  const hottest = data?.usage
    .filter((u) => u.limit !== null && u.limit > 0)
    .map((u) => ({ ...u, ratio: u.used / (u.limit as number) }))
    .sort((a, b) => b.ratio - a.ratio)[0];
  const daysLeft = data
    ? Math.max(0, Math.ceil((new Date(data.period.end).getTime() - now) / 86_400_000))
    : 0;

  // S4-01: the panel demo store has no plan page (no plan name, no price); its links are hidden, a typed URL goes home.
  if (vendor.entitlements.planHidden || data?.planHidden) return <Navigate to="/vendor" replace />;

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorPlan.title')}
          </h1>
          <p className="text-sm text-ink-500">
            {t(data?.application ? 'vendorPlan.application.subtitle' : 'vendorPlan.subtitle')}
          </p>
        </div>
      </div>

      {plan.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void plan.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {plan.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {data && !data.application && (
        <Alert tone="info">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('vendorPlan.contact')}</span>
            {/* The same support page the vendor home's "Destek al" opens (consumer surface /support). */}
            <Button
              size="sm"
              variant="secondary"
              data-testid="plan-contact"
              onClick={() => leave(surfaceUrl('consumer', '/support'), navigate)}
            >
              {t('vendorPlan.contactAction')}
            </Button>
          </div>
        </Alert>
      )}

      {data?.application && <ApplicationState status={data.vendorStatus} />}
      {/* OC-36: our team gives credits to an approved vendor on any plan, the application plan included. */}
      {data?.application && data.scanCredits && <ScanCredits scan={data.scanCredits} locale={locale} />}

      {data && !data.application && (
        <>
          <div className="grid gap-4 md:grid-cols-3" data-testid="plan-cards">
            {tierCards(data.plans).map((tier) => (
              <PlanTile key={tier.key} tier={tier} currentPlanId={data.currentPlanId} locale={locale} />
            ))}
          </div>

          {data.scanCredits && <ScanCredits scan={data.scanCredits} locale={locale} />}

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_480px]">
            <Panel
              title={t('vendorPlan.usage')}
              action={
                <span className="text-xs font-medium text-ink-500">
                  {day(data.period.start)} –{' '}
                  {day(new Date(new Date(data.period.end).getTime() - 1).toISOString())}
                </span>
              }
            >
              <ul className="space-y-5">
                {QUOTA_ORDER.map((key) => {
                  const line = data.usage.find((u) => u.key === key);
                  if (!line) return null;
                  const ratio =
                    line.limit === null || line.limit === 0
                      ? 0
                      : Math.min(1, line.used / line.limit);
                  const hot =
                    line.limit !== null && line.limit > 0 && line.used / line.limit >= WARN_AT;
                  return (
                    <li key={key} data-testid={`quota-${key}`}>
                      <div className="mb-1.5 flex items-baseline justify-between text-sm">
                        <span className="font-medium text-ink-700">
                          {t(`vendorPlan.quota.${key}`)}
                        </span>
                        <span
                          className={cn('font-semibold', hot ? 'text-warning-600' : 'text-ink-950')}
                        >
                          {fmt(line.used, locale)} / {limitText(line.limit)}
                        </span>
                      </div>
                      <div
                        className="h-2 overflow-hidden rounded-full bg-ink-100"
                        role="progressbar"
                        aria-label={t(`vendorPlan.quota.${key}`)}
                        aria-valuemin={0}
                        aria-valuemax={line.limit ?? undefined}
                        aria-valuenow={line.used}
                      >
                        <div
                          className={cn(
                            'h-full rounded-full',
                            hot ? 'bg-warning-600' : 'bg-emerald-500',
                          )}
                          style={{ width: `${ratio * 100}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-5 text-xs text-ink-500">{t('vendorPlan.usageNote')}</p>
            </Panel>

            <section
              className={cn(
                'rounded-xl border p-[18px]',
                hottest && hottest.ratio >= WARN_AT
                  ? 'border-warning-600/30 bg-copper-100/40'
                  : 'border-ink-200 bg-emerald-100/40',
              )}
            >
              <h2
                className={cn(
                  'text-xl font-semibold',
                  hottest && hottest.ratio >= WARN_AT ? 'text-warning-600' : 'text-emerald-600',
                )}
              >
                {hottest && hottest.ratio >= WARN_AT
                  ? t('vendorPlan.nearLimit')
                  : t('vendorPlan.comfortable')}
              </h2>
              <p className="mt-2 text-sm text-ink-700">
                {hottest && hottest.ratio >= WARN_AT
                  ? t('vendorPlan.nearLimitBody', {
                      quota: t(`vendorPlan.quota.${hottest.key}`),
                      percent: Math.round(hottest.ratio * 100),
                    })
                  : t('vendorPlan.comfortableBody')}
              </p>
              <div className="mt-4 rounded-lg bg-white/70 px-4 py-3 text-sm text-ink-700">
                <p className="font-semibold text-ink-950">{t('vendorPlan.period')}</p>
                <p>{t('vendorPlan.periodBody', { count: daysLeft, date: day(data.period.end) })}</p>
              </div>
            </section>
          </div>

          <p className="text-xs text-ink-500">
            <Link to="/vendor/settings" className="font-semibold text-emerald-600 hover:underline">
              {t('vendorPlan.toSettings')}
            </Link>
          </p>
        </>
      )}
    </section>
  );
}

/**
 * P7 (D3): an applicant is offered no plan and no price. Listing terms are written separately once the company is
 * incorporated, so the page only says where the application stands.
 */
function ApplicationState({ status }: { status: PlanOverview['vendorStatus'] }) {
  const { t } = useTranslation();
  const key = status === 'PENDING' ? 'pending' : status === 'APPROVED' ? 'approved' : 'closed';
  return (
    <section
      className="rounded-xl border border-ink-200 bg-white p-6"
      data-testid="plan-application"
      aria-labelledby="plan-application-title"
    >
      <h2 id="plan-application-title" className="text-xl font-semibold text-ink-950">
        {t(`vendorPlan.application.title_${key}`)}
      </h2>
      <p className="mt-2 text-sm text-ink-700">{t('vendorPlan.application.terms')}</p>
      <p className="mt-2 text-sm text-ink-500">{t(`vendorPlan.application.body_${key}`)}</p>
      <p className="mt-5 text-xs text-ink-500">
        <Link to="/vendor" className="font-semibold text-emerald-600 hover:underline">
          {t('vendorPlan.application.toHome')}
        </Link>
      </p>
    </section>
  );
}

function ScanCredits({ scan, locale }: { scan: NonNullable<PlanOverview['scanCredits']>; locale: string }) {
  const { t } = useTranslation();
  // `at` is the exclusive expiry instant (the first day of a month): the last usable day is the day before it.
  const lastUsableDay = (iso: string) =>
    new Date(new Date(iso).getTime() - 1).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <section
      className="rounded-xl border border-ink-200 bg-white p-[18px]"
      data-testid="scan-credits"
      aria-labelledby="scan-credits-title"
    >
      <h2 id="scan-credits-title" className="text-xl font-semibold text-ink-950">
        {t('vendorPlan.scan.title')}
      </h2>
      <p className="mt-2 text-[32px] font-bold leading-10 text-ink-950" data-testid="scan-balance">
        {t('vendorPlan.scan.balance', { count: scan.balance, value: fmt(scan.balance, locale) })}
      </p>
      <ul className="mt-3 space-y-1 text-sm text-ink-700">
        {scan.monthly > 0 && <li>{t('vendorPlan.scan.monthly', { value: fmt(scan.monthly, locale) })}</li>}
        {VENDOR_CREDIT_SENTENCES_RELEASED && (scan.granted ?? 0) > 0 && (
          <li data-testid="scan-granted">{t('vendorPlan.scan.granted', { value: fmt(scan.granted ?? 0, locale) })}</li>
        )}
        {/* Only plan credits accumulate and expire: said to a vendor that has or gets some. */}
        {(scan.monthly > 0 || scan.nextExpiry) && <li>{t('vendorPlan.scan.carry')}</li>}
        <li>{t('vendorPlan.scan.cost')}</li>
        {scan.nextExpiry && (
          <li data-testid="scan-next-expiry">
            {t('vendorPlan.scan.nextExpiry', {
              value: fmt(scan.nextExpiry.amount, locale),
              date: lastUsableDay(scan.nextExpiry.at),
            })}
          </li>
        )}
      </ul>
    </section>
  );
}

function PlanTile({ tier, currentPlanId, locale }: { tier: TierCard; currentPlanId: string; locale: string }) {
  const { t } = useTranslation();
  const current = tier.rows.find((p) => p.id === currentPlanId);
  const head = tier.monthly ?? tier.annual ?? tier.other ?? tier.rows[0]!;
  const name = t(`vendorPlan.tierNames.${tier.key}`, { defaultValue: '' }) || planName(t, head);
  const prices = [tier.monthly, tier.annual, tier.other].flatMap((row) => {
    if (!row) return [];
    const price = [
      row.price > 0 ? money(row.price, row.currency, locale) : null,
      row.priceUsdCents ? money(row.priceUsdCents / 100, 'USD', locale) : null,
    ].filter(Boolean).join(' · ');
    if (!price) return [];
    return [row.period === 'NONE' ? price : t(row.period === 'MONTHLY' ? 'vendorPlan.perMonth' : 'vendorPlan.perYear', { price })];
  });
  return (
    <article
      className={cn(
        'flex flex-col rounded-xl border p-6',
        current ? 'border-emerald-500 bg-emerald-100/50' : 'border-ink-200 bg-white',
      )}
      data-testid={`plan-${tier.key}`}
    >
      <span
        className={cn(
          'inline-flex h-7 w-fit items-center rounded-full px-3 text-xs font-semibold',
          current ? 'bg-emerald-500 text-white' : 'bg-ink-100 text-ink-700',
        )}
      >
        {current ? t('vendorPlan.currentPlan') : t('vendorPlan.plan')}
      </span>
      <h2 className="mt-4 text-[26px] font-bold text-ink-950">{name}</h2>
      {current && tier.rows.length > 1 && <p className="mt-1 text-sm text-ink-500">{planName(t, current)}</p>}
      {prices.length > 0 && (
        <p className="mt-1 text-sm font-semibold text-emerald-600" data-testid="plan-price">
          {prices.join(' · ')}
        </p>
      )}
      <ul className="mt-4 divide-y divide-ink-200 border-t border-ink-200 text-sm">
        <li className="py-2.5 font-semibold text-ink-950">
          {head.listingQuota === null
            ? t('vendorPlan.listingsUnlimited')
            : t('vendorPlan.listings', { count: head.listingQuota, value: fmt(head.listingQuota, locale) })}
        </li>
        {head.scanCreditsMonthly > 0 && (
          <>
            <li className="py-2.5 text-ink-700">
              {t('vendorPlan.scan.monthly', { value: fmt(head.scanCreditsMonthly, locale) })}
            </li>
            <li className="py-2.5 text-ink-500">{t('vendorPlan.scan.carryShort')}</li>
          </>
        )}
      </ul>
      {current && (
        <div className="mt-auto pt-5">
          <span className="inline-flex h-10 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950">
            {t('vendorPlan.active')}
          </span>
        </div>
      )}
    </article>
  );
}
