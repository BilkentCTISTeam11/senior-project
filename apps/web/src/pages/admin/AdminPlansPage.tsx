import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planName } from '../../lib/localNames';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { ErrorState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { SubNav } from '../../admin/components/SubNav';
import { type LimitKey, type Limits, type PlanRow, usePlanPreview, usePlans, useUpdatePlan } from '../../admin/insights.api';
import { settingsNav } from '../../admin/nav';
import { adminButton, adminControl } from '../../admin/styles';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Audience = 'VENDOR' | 'END_USER';
type Tab = 'matrix' | 'ai' | 'visual';

const ROWS: Record<Audience, Record<Tab, LimitKey[]>> = {
  VENDOR: { matrix: ['listingQuota', 'modelQuota', 'visualSearchQuota', 'scanCreditsMonthly', 'aiEnabled', 'aiAllowance'], ai: ['aiEnabled', 'aiAllowance'], visual: ['visualSearchQuota'] },
  // S6: the END_USER credit pool and modes replace the proposal allowance and the separate chat credits.
  END_USER: {
    matrix: ['roomQuota', 'designQuota', 'placementQuota', 'placementTotalQuota', 'captureEnabled', 'monthlyCredits', 'modes', 'aiEnabled', 'aiDailyAttempts', 'aiMonthlyCostCapCents', 'chatEnabled', 'chatTiers', 'chatDailyMessages'],
    ai: ['monthlyCredits', 'modes', 'aiEnabled', 'aiDailyAttempts', 'aiMonthlyCostCapCents', 'chatEnabled', 'chatTiers', 'chatDailyMessages'],
    visual: [],
  },
};
/** Array limits edited as a set of checkboxes: the options and their label keys. */
const ARRAY_OPTIONS: Partial<Record<LimitKey, { options: readonly string[]; label: string }>> = {
  chatTiers: { options: ['fast', 'balanced', 'strong'], label: 'admin.plans.tiers' },
  modes: { options: ['fast', 'auto', 'balanced', 'strong'], label: 'admin.plans.modes' },
};
const BOOLEAN_KEYS: LimitKey[] = ['aiEnabled', 'captureEnabled', 'chatEnabled'];
/** Limits stored as "null = unlimited". */
const NULLABLE_KEYS: LimitKey[] = ['listingQuota', 'modelQuota', 'visualSearchQuota', 'roomQuota', 'designQuota', 'placementQuota', 'placementTotalQuota'];
/** AI-12 F5: NOT NULL plan columns with a minimum of 1; an empty field is invalid, never "unlimited". */
const MIN_ONE_KEYS: LimitKey[] = ['aiDailyAttempts', 'aiMonthlyCostCapCents'];
const invalidMinOne = (key: LimitKey, value: unknown) =>
  (MIN_ONE_KEYS.includes(key) && !(typeof value === 'number' && Number.isInteger(value) && value >= 1)) ||
  // S6: a plan's modes must contain the default mode (auto): requests without a mode run it.
  (key === 'modes' && !(Array.isArray(value) && value.includes('auto')));
const invalidText = (key: LimitKey) => (key === 'modes' ? 'admin.plans.modesNeedAuto' : 'admin.plans.minOne');
const equalLimit = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const USAGE_OF: Partial<Record<LimitKey, 'products' | 'models' | 'visual' | 'ai'>> = { listingQuota: 'products', modelQuota: 'models', visualSearchQuota: 'visual', aiAllowance: 'ai' };

/**
 * A19 Plan, Kota ve AI Limitleri [FR-ADM-04, FR-SUB-13]: the plan matrix with this month's use, and editing one
 * plan's limits. The effect is shown before saving (members, who would be over the new limit); saving needs a
 * note, is checked against the values it started from and is logged. There is no draft step and no sponsorship
 * weight (K7); AI usage is the real count.
 */
export function AdminPlansPage() {
  const { t } = useTranslation();
  const plans = usePlans();
  const [audience, setAudience] = useState<Audience>('VENDOR');
  const [tab, setTab] = useState<Tab>('matrix');
  const [selectedId, setSelectedId] = useState<string>();
  const [draft, setDraft] = useState<Partial<Limits>>({});
  // A click on another plan's value selects that plan and puts the cursor in the clicked field.
  const [focusId, setFocusId] = useState<string>();
  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId, selectedId]);
  const columns = (plans.data?.plans ?? []).filter((p) => p.audience === audience);
  const selected = columns.find((p) => p.id === selectedId) ?? columns.find((p) => p.code.includes('pro_monthly') || p.code.includes('premium_monthly')) ?? columns[0];
  const rows = ROWS[audience][tab];

  const select = (p: PlanRow) => {
    setSelectedId(p.id);
    setDraft({});
  };

  return (
    <AdminPage title={t('admin.plans.title')} description={t('admin.plans.subtitle')} subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}>
      <div className="flex flex-wrap gap-3">
        <FilterChips
          label={t('admin.plans.audienceLabel')}
          value={audience}
          onChange={(a) => {
            setAudience(a);
            setSelectedId(undefined);
            setDraft({});
            if (a === 'END_USER' && tab === 'visual') setTab('matrix');
          }}
          options={(['VENDOR', 'END_USER'] as const).map((value) => ({ value, label: t(`admin.plans.audience.${value}`) }))}
        />
        <FilterChips
          label={t('admin.plans.tabsLabel')}
          value={tab}
          onChange={setTab}
          options={(audience === 'VENDOR' ? (['matrix', 'ai', 'visual'] as const) : (['matrix', 'ai'] as const)).map((value) => ({ value, label: t(`admin.plans.tabs.${value}`) }))}
        />
      </div>
      {plans.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : plans.isError ? (
        <AdminCard>
          <ErrorState error={plans.error} onRetry={() => void plans.refetch()} />
        </AdminCard>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
          <AdminCard title={t(`admin.plans.tabs.${tab}`)} subtitle={tab === 'ai' ? t('admin.plans.aiNote', { vendor: columns.reduce((n, p) => n + (p.usage?.ai ?? 0), 0), user: plans.data.endUserAiThisMonth }) : t('admin.plans.matrixHint')}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[13px]">
                <thead>
                  <tr className="text-[11px] font-semibold uppercase text-ink-500">
                    <th className="pb-3">{t('admin.plans.feature')}</th>
                    {columns.map((p) => (
                      <th key={p.id} className="pb-3">
                        <button type="button" onClick={() => select(p)} aria-pressed={p.id === selected?.id} className={cn('text-left uppercase', p.id === selected?.id ? 'text-copper-600' : 'hover:text-ink-950')}>
                          {planName(t, p)}
                          <span className="block text-[11px] font-normal normal-case text-ink-500">
                            {p.price > 0 ? formatPrice(p.price, p.currency) : t('admin.plans.free')}
                            {p.priceUsdCents ? ` · ${t('admin.plans.usd', { price: (p.priceUsdCents / 100).toFixed(2) })}` : ''} · {t('admin.plans.members', { count: p.members })}
                          </span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((key) => (
                    <tr key={key} className="border-t border-ink-200">
                      <th scope="row" className="py-3 pr-3 font-semibold text-ink-950">
                        {t(`admin.plans.keys.${key}`)}
                      </th>
                      {columns.map((p) => (
                        <td key={p.id} className="py-3 pr-3 align-top">
                          <LimitCell
                            plan={p}
                            limitKey={key}
                            editable={p.id === selected?.id}
                            draft={draft}
                            onChange={(v) => setDraft((d) => ({ ...d, [key]: v }))}
                            onSelect={() => {
                              select(p);
                              setFocusId(`limit-${p.id}-${key}`);
                            }}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={columns.length + 1} className="py-4 text-ink-500">
                        {t('admin.plans.noRows')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </AdminCard>
          {selected && <SelectedPlan key={selected.id} plan={selected} draft={draft} onReset={() => setDraft({})} />}
        </div>
      )}
    </AdminPage>
  );
}

function LimitCell({
  plan,
  limitKey,
  editable,
  draft,
  onChange,
  onSelect,
}: {
  plan: PlanRow;
  limitKey: LimitKey;
  editable: boolean;
  draft: Partial<Limits>;
  onChange: (v: number | boolean | string[] | null) => void;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const current = plan.limits[limitKey];
  const value = editable && limitKey in draft ? draft[limitKey]! : current;
  const changed = editable && limitKey in draft && !equalLimit(draft[limitKey], current);
  const minOne = MIN_ONE_KEYS.includes(limitKey);
  const invalid = editable && limitKey in draft && invalidMinOne(limitKey, draft[limitKey]);
  const usageKey = USAGE_OF[limitKey];
  const used = usageKey && plan.usage ? plan.usage[usageKey] : null;
  const id = `limit-${plan.id}-${limitKey}`;
  const label = `${planName(t, plan)} · ${t(`admin.plans.keys.${limitKey}`)}`;

  let control;
  const arrayOptions = ARRAY_OPTIONS[limitKey];
  if (arrayOptions) {
    const tiers: string[] = Array.isArray(value) ? value : [];
    control = editable ? (
      <fieldset id={id} aria-label={label} className="space-y-1">
        {arrayOptions.options.map((tier) => (
          <label key={tier} className="flex items-center gap-2">
            <input type="checkbox" checked={tiers.includes(tier)} aria-label={`${label} · ${t(`${arrayOptions.label}.${tier}`)}`}
              onChange={(e) => onChange(arrayOptions.options.filter((item) => item === tier ? e.target.checked : tiers.includes(item)))} className="size-4 accent-copper-500" />
            {t(`${arrayOptions.label}.${tier}`)}
          </label>
        ))}
      </fieldset>
    ) : (
      <button type="button" onClick={onSelect} className="rounded-md px-1 py-0.5 hover:bg-ink-100">
        {tiers.length ? tiers.map((tier) => t(`${arrayOptions.label}.${tier}`)).join(', ') : t('admin.plans.off')}
      </button>
    );
  } else if (BOOLEAN_KEYS.includes(limitKey)) {
    control = editable ? (
      <label className="inline-flex items-center gap-2">
        <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} aria-label={label} className="size-4 accent-copper-500" />
        {value ? t('admin.plans.on') : t('admin.plans.off')}
      </label>
    ) : (
      <button type="button" onClick={onSelect} title={t('admin.plans.editThis', { name: planName(t, plan) })} className="rounded-md px-1 py-0.5 hover:bg-ink-100">
        {value ? t('admin.plans.on') : t('admin.plans.off')}
      </button>
    );
  } else if (editable) {
    control = (
      <input
        id={id}
        type="number"
        min={minOne ? 1 : 0}
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={value === null ? '' : String(value)}
        placeholder={NULLABLE_KEYS.includes(limitKey) ? t('admin.plans.unlimited') : minOne ? '1' : '0'}
        // An empty min-one field stays empty (null in the draft) and blocks publishing; it is never sent as 0 or "unlimited".
        onChange={(e) => onChange(e.target.value === '' ? (NULLABLE_KEYS.includes(limitKey) || minOne ? null : 0) : Math.max(0, Math.floor(Number(e.target.value))))}
        className={cn(adminControl, 'max-w-[140px]', invalid ? 'border-danger-600' : changed ? 'border-copper-500 bg-copper-100' : 'bg-copper-100/40')}
      />
    );
  } else {
    control = (
      <button
        type="button"
        onClick={onSelect}
        title={t('admin.plans.editThis', { name: planName(t, plan) })}
        className="inline-block min-w-[80px] rounded-[9px] border border-ink-200 px-3 py-2.5 text-left hover:border-copper-500 hover:bg-copper-100/40"
      >
        {value === null ? t('admin.plans.unlimited') : Number(value).toLocaleString('tr-TR')}
      </button>
    );
  }
  return (
    <div>
      {control}
      {invalid && <p className="mt-1 text-[11px] text-danger-600">{t(invalidText(limitKey))}</p>}
      {used !== null && <p className="mt-1 text-[11px] text-ink-500">{t('admin.plans.usedThisMonth', { count: used })}</p>}
    </div>
  );
}

function SelectedPlan({ plan, draft, onReset }: { plan: PlanRow; draft: Partial<Limits>; onReset: () => void }) {
  const { t } = useTranslation();
  const update = useUpdatePlan();
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const changes = useMemo(() => Object.fromEntries(Object.entries(draft).filter(([k, v]) => !equalLimit(plan.limits[k as LimitKey], v))) as Partial<Limits>, [draft, plan.limits]);
  const keys = Object.keys(changes) as LimitKey[];
  const invalid = keys.some((k) => invalidMinOne(k, changes[k]));
  const preview = usePlanPreview(keys.length && !invalid ? plan.id : undefined, changes);
  const expected = Object.fromEntries(keys.map((k) => [k, plan.limits[k]])) as Partial<Limits>;
  const over = preview.data?.overLimit ?? {};
  const overEntries = Object.entries(over).filter(([, n]) => (n ?? 0) > 0);

  return (
    <div className="space-y-6">
      <AdminCard title={t('admin.plans.selected', { name: planName(t, plan) })}>
        <h3 className="text-xs font-semibold text-ink-500">{t('admin.plans.behaviour')}</h3>
        <ul className="mt-1 divide-y divide-ink-100 text-[13px]">
          <li className="py-2.5 font-semibold text-ink-950">{t(`admin.plans.behaviourText.${plan.audience}.stop`)}</li>
          <li className="py-2.5 text-ink-700">{t(`admin.plans.behaviourText.${plan.audience}.keep`)}</li>
          <li className="py-2.5 text-ink-700">{t(`admin.plans.behaviourText.${plan.audience}.note`)}</li>
        </ul>

        <h3 className="mt-4 text-xs font-semibold text-ink-500">{t('admin.plans.impact')}</h3>
        <div className="mt-2 rounded-[10px] bg-ink-100 p-4 text-[13px] text-ink-700">
          {keys.length === 0 ? (
            <p>{t('admin.plans.impactIdle', { count: plan.members })}</p>
          ) : invalid ? (
            <p className="text-danger-600">{t(invalidText(keys.find((k) => invalidMinOne(k, changes[k])) ?? 'aiDailyAttempts'))}</p>
          ) : preview.isPending ? (
            <p role="status">{t('common.loading')}</p>
          ) : preview.isError ? (
            <p className="text-danger-600">{apiErrorMessage(t, preview.error)}</p>
          ) : (
            <>
              <p className="font-semibold text-ink-950">{t('admin.plans.affected', { count: preview.data.members })}</p>
              {overEntries.length === 0 ? (
                <p className="mt-1">{t('admin.plans.nobodyOver')}</p>
              ) : (
                overEntries.map(([k, n]) => (
                  <p key={k} className="mt-1 text-[#b86e14]">
                    {t(`admin.plans.over.${k}`, { count: n })}
                  </p>
                ))
              )}
            </>
          )}
        </div>

        <div className="mt-4 space-y-[7px]">
          <label htmlFor="plan-note" className="block text-xs font-semibold text-ink-700">
            {t('admin.plans.note')}
          </label>
          <textarea id="plan-note" value={note} maxLength={500} rows={3} onChange={(e) => setNote(e.target.value)} placeholder={t('admin.plans.notePlaceholder')} className={cn(adminControl, 'h-auto py-2.5')} />
        </div>
        {update.isError && !confirm && (
          <p role="alert" className="mt-2 text-sm text-danger-600">
            {apiErrorMessage(t, update.error)}
          </p>
        )}
        {update.isSuccess && keys.length === 0 && (
          <p role="status" className="mt-2 text-sm text-[#1a8552]">
            {t('admin.plans.saved')}
          </p>
        )}
        <div className="mt-4 flex gap-2.5">
          <Button variant="secondary" className={adminButton.secondary} disabled={keys.length === 0} onClick={onReset}>
            {t('admin.plans.reset')}
          </Button>
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} disabled={keys.length === 0 || invalid || note.trim().length < 3} onClick={() => setConfirm(true)}>
              {t('admin.plans.publish')}
            </Button>
          </AdminWrite>
        </div>
        {keys.length > 0 && note.trim().length < 3 && <p className="mt-2 text-xs text-ink-500">{t('admin.plans.noteRequired')}</p>}
      </AdminCard>
      {confirm && (
        <ConfirmModal
          title={t('admin.plans.confirmTitle', { name: planName(t, plan) })}
          description={t('admin.plans.confirmBody', { count: preview.data?.members ?? plan.members, changes: keys.map((k) => t(`admin.plans.keys.${k}`)).join(', ') })}
          confirmLabel={t('admin.plans.publish')}
          pending={update.isPending}
          error={update.error}
          onClose={() => setConfirm(false)}
          onConfirm={() =>
            update.mutate(
              { id: plan.id, limits: changes, expected, note: note.trim() },
              {
                onSuccess: () => {
                  setConfirm(false);
                  setNote('');
                  onReset();
                },
              },
            )
          }
        />
      )}
    </div>
  );
}
