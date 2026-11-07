import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCategoryName } from '../../catalog/categories.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { SubNav } from '../../admin/components/SubNav';
import { productsNav } from '../../admin/nav';
import {
  type Anchor,
  ANCHORS,
  type Fixture,
  FIXTURES,
  type PlacementOverview,
  type PlacementType,
  useDeletePlacementRule,
  usePlacement,
  useSetPlacementRule,
  useUpdatePlacementType,
} from '../../admin/products.api';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { isRecessDepthInRange, parseMetres } from '../../lib/parseMetres';
import { toErrorText } from '../../lib/errorText';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Tab = 'anchor' | 'fixture' | 'rules';

const chip = (on: boolean) =>
  cn('rounded-full px-3 py-[7px] text-xs font-semibold transition-colors', on ? 'bg-copper-100 text-copper-600' : 'bg-ink-100 text-ink-700 hover:bg-ink-200');

/**
 * A22 Anchor ve Fixture Sözlüğü [FR-ADM-02]: types are code (editor + scene engine), so they are not added or
 * archived here (?E); names, the anchors a fixture fits and the per-category placement are managed.
 */
export function AdminPlacementPage() {
  const { t } = useTranslation();
  const data = usePlacement();
  const [tab, setTab] = useState<Tab>('anchor');
  return (
    <AdminPage title={t('admin.placement.title')} description={t('admin.placement.subtitle')} subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}>
      <FilterChips
        label={t('admin.placement.tabsLabel')}
        value={tab}
        onChange={setTab}
        options={(['anchor', 'fixture', 'rules'] as const).map((value) => ({ value, label: t(`admin.placement.tabs.${value}`) }))}
      />
      {data.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : data.isError ? (
        <AdminCard>
          <ErrorState error={data.error} onRetry={() => void data.refetch()} />
        </AdminCard>
      ) : tab === 'rules' ? (
        <Rules data={data.data} />
      ) : (
        <Types key={tab} types={tab === 'anchor' ? data.data.anchors : data.data.fixtures} kind={tab} />
      )}
    </AdminPage>
  );
}

function Types({ types, kind }: { types: PlacementType[]; kind: 'anchor' | 'fixture' }) {
  const { t } = useTranslation();
  const [code, setCode] = useState(types[0]?.code ?? '');
  const selected = types.find((x) => x.code === code);
  return (
    <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
      <AdminCard title={t(`admin.placement.tabs.${kind}`)}>
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] font-semibold uppercase text-ink-500">
            <tr>
              <th className="pb-3">{t('admin.placement.columns.name')}</th>
              <th className="pb-3">{t('admin.placement.columns.code')}</th>
              <th className="pb-3">{t('admin.placement.columns.products')}</th>
              <th className="pb-3">{t('admin.placement.columns.meshes')}</th>
            </tr>
          </thead>
          <tbody>
            {types.map((x) => (
              <tr key={x.code} className={cn('cursor-pointer border-t border-ink-200 hover:bg-ink-50', x.code === code && 'bg-copper-100/50')} onClick={() => setCode(x.code)}>
                <td className="py-3">
                  <button type="button" className="text-left font-semibold text-ink-950" onClick={() => setCode(x.code)} aria-pressed={x.code === code}>
                    {x.label}
                  </button>
                </td>
                <td className="py-3 font-mono text-xs text-ink-500">{x.code.toLowerCase()}</td>
                <td className="py-3">{x.products.toLocaleString('tr-TR')}</td>
                <td className="py-3">{x.proxyMeshes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </AdminCard>
      {selected && <TypeEditor key={selected.code} type={selected} />}
    </div>
  );
}

function TypeEditor({ type }: { type: PlacementType }) {
  const { t } = useTranslation();
  const update = useUpdatePlacementType();
  const [label, setLabel] = useState(type.label);
  const [anchors, setAnchors] = useState<Anchor[]>(type.compatibleAnchors);
  const toggle = (a: Anchor) => setAnchors((s) => (s.includes(a) ? s.filter((x) => x !== a) : [...s, a]));
  const valid = label.trim().length > 0 && (type.kind === 'anchor' || anchors.length > 0);
  return (
    <AdminCard title={t('admin.placement.edit', { name: type.label })}>
      <div className="space-y-4">
        <div className="space-y-[7px]">
          <label htmlFor="pl-label" className="block text-xs font-semibold text-ink-700">
            {t('admin.placement.label')}
          </label>
          <input id="pl-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <span className="block text-xs font-semibold text-ink-700">{t('admin.placement.columns.code')}</span>
          <p className="rounded-[9px] bg-ink-100 px-3 py-2.5 font-mono text-sm text-ink-700">{type.code.toLowerCase()}</p>
        </div>
        {type.kind === 'fixture' && (
          <div className="space-y-[7px]" role="group" aria-label={t('admin.placement.compatible')}>
            <span className="block text-xs font-semibold text-ink-700">{t('admin.placement.compatible')}</span>
            <div className="flex flex-wrap gap-2">
              {ANCHORS.map((a) => (
                <button key={a} type="button" aria-pressed={anchors.includes(a)} onClick={() => toggle(a)} className={chip(anchors.includes(a))}>
                  {t(`admin.placement.anchors.${a}`)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="rounded-[14px] bg-ink-100 p-4">
          <p className="text-xs font-semibold text-ink-700">{t('admin.placement.impact')}</p>
          <p className="mt-1 text-sm font-semibold text-ink-700">{t('admin.placement.impactValue', { products: type.products.toLocaleString('tr-TR'), meshes: type.proxyMeshes })}</p>
        </div>
        <p className="text-xs text-ink-500">{t('admin.placement.codeNote')}</p>
        {update.isError && <p role="alert" className="text-sm text-danger-600">{t('admin.decision.failed')}</p>}
        {update.isSuccess && <p role="status" className="text-sm text-[#1a8552]">{t('admin.placement.saved')}</p>}
        <div className="flex justify-end">
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              disabled={!valid}
              loading={update.isPending}
              onClick={() => update.mutate({ kind: type.kind, code: type.code, label: label.trim(), compatibleAnchors: type.kind === 'fixture' ? anchors : undefined })}
            >
              {t('common.save')}
            </Button>
          </AdminWrite>
        </div>
      </div>
    </AdminCard>
  );
}

function Rules({ data }: { data: PlacementOverview }) {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const setRule = useSetPlacementRule();
  const removeRule = useDeletePlacementRule();
  const leaves = data.categories.filter((c) => c.isLeaf);
  const [categoryId, setCategoryId] = useState(data.rules[0]?.categoryId ?? leaves[0]?.id ?? '');
  const rule = data.rules.find((r) => r.categoryId === categoryId);
  const [draft, setDraft] = useState<{ key: string; defaultAnchor: Anchor; defaultFixture: Fixture; allowed: Anchor[]; carriesItems: boolean; acceptsRecessed: boolean; recessDefault: string; softGuests: string; softFraction: string }>();
  // The form follows the chosen category until it is edited.
  const form =
    draft && draft.key === categoryId
      ? draft
      : { key: categoryId, defaultAnchor: rule?.defaultAnchor ?? 'FLOOR', defaultFixture: rule?.defaultFixture ?? 'NONE', allowed: rule?.allowedAnchors ?? ['FLOOR'], carriesItems: rule?.carriesItems ?? false, acceptsRecessed: rule?.acceptsRecessed ?? false, recessDefault: rule?.defaultRecessDepth == null ? '' : String(rule.defaultRecessDepth), softGuests: (rule?.softHostGuests ?? []).join(', '), softFraction: rule?.softHostSeatFraction == null ? '' : String(rule.softHostSeatFraction) };
  const edit = (patch: Partial<typeof form>) => setDraft({ ...form, ...patch });
  // Empty clears the fallback; a value must be 0.005..1.5 m (decimal comma accepted).
  const recessDefault = form.recessDefault.trim() === '' ? null : parseMetres(form.recessDefault);
  const recessDefaultValid = recessDefault === null || isRecessDepthInRange(recessDefault);
  // Task 63: plain comma-separated slugs, and a seat fraction 0.05..0.95 (empty clears).
  const softGuests = form.softGuests.split(',').map((x) => x.trim()).filter(Boolean);
  const softFraction = form.softFraction.trim() === '' ? null : parseMetres(form.softFraction);
  const softValid = softGuests.length <= 8 && softGuests.every((x) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(x)) &&
    (softFraction === null || (softFraction >= 0.05 && softFraction <= 0.95));
  const valid = form.allowed.includes(form.defaultAnchor) && recessDefaultValid && softValid;
  const pending = setRule.isPending || removeRule.isPending;

  return (
    <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
      <AdminCard title={t('admin.placement.tabs.rules')} subtitle={t('admin.placement.rulesHint')}>
        {data.rules.length === 0 ? (
          <EmptyState title={t('admin.placement.noRules')} />
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="text-[11px] font-semibold uppercase text-ink-500">
              <tr>
                <th className="pb-3">{t('admin.placement.columns.category')}</th>
                <th className="pb-3">{t('admin.placement.columns.default')}</th>
                <th className="pb-3">{t('admin.placement.columns.allowed')}</th>
                <th className="pb-3">{t('admin.placement.columns.products')}</th>
                <th className="pb-3">{t('admin.placement.columns.mismatched')}</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((r) => (
                <tr key={r.categoryId} className={cn('cursor-pointer border-t border-ink-200 hover:bg-ink-50', r.categoryId === categoryId && 'bg-copper-100/50')} onClick={() => setCategoryId(r.categoryId)}>
                  <td className="py-3 font-semibold text-ink-950">{categoryName(r.category)}</td>
                  <td className="py-3">{t(`admin.placement.anchors.${r.defaultAnchor}`)}</td>
                  <td className="py-3">{r.allowedAnchors.map((a) => t(`admin.placement.anchors.${a}`)).join(', ')}</td>
                  <td className="py-3">{r.products}</td>
                  <td className={cn('py-3', r.mismatched > 0 && 'font-semibold text-danger-600')}>{r.mismatched}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </AdminCard>

      <AdminCard title={t('admin.placement.ruleEditor')}>
        <div className="space-y-4">
          <div className="space-y-[7px]">
            <label htmlFor="pl-cat" className="block text-xs font-semibold text-ink-700">
              {t('admin.placement.columns.category')}
            </label>
            <select id="pl-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={adminControl}>
              {leaves.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-[7px]" role="group" aria-label={t('admin.placement.columns.allowed')}>
            <span className="block text-xs font-semibold text-ink-700">{t('admin.placement.columns.allowed')}</span>
            <div className="flex flex-wrap gap-2">
              {ANCHORS.map((a) => (
                <button
                  key={a}
                  type="button"
                  aria-pressed={form.allowed.includes(a)}
                  onClick={() => edit({ allowed: form.allowed.includes(a) ? form.allowed.filter((x) => x !== a) : [...form.allowed, a] })}
                  className={chip(form.allowed.includes(a))}
                >
                  {t(`admin.placement.anchors.${a}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-[7px]">
              <label htmlFor="pl-def" className="block text-xs font-semibold text-ink-700">
                {t('admin.placement.columns.default')}
              </label>
              <select id="pl-def" value={form.defaultAnchor} onChange={(e) => edit({ defaultAnchor: e.target.value as Anchor })} className={adminControl}>
                {ANCHORS.map((a) => (
                  <option key={a} value={a}>
                    {t(`admin.placement.anchors.${a}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-[7px]">
              <label htmlFor="pl-fix" className="block text-xs font-semibold text-ink-700">
                {t('admin.placement.defaultFixture')}
              </label>
              <select id="pl-fix" value={form.defaultFixture} onChange={(e) => edit({ defaultFixture: e.target.value as Fixture })} className={adminControl}>
                {FIXTURES.map((f) => (
                  <option key={f} value={f}>
                    {t(`admin.placement.fixtures.${f}`)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <AdminWrite>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input type="checkbox" checked={form.carriesItems} disabled={pending}
                onChange={(e) => edit({ carriesItems: e.target.checked })} className="mt-1" />
              <span>{t('admin.placement.carriesItems')}</span>
            </label>
          </AdminWrite>
          <AdminWrite>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input type="checkbox" checked={form.acceptsRecessed} disabled={pending}
                onChange={(e) => edit({ acceptsRecessed: e.target.checked })} className="mt-1" />
              <span>{t('admin.placement.acceptsRecessed')}</span>
            </label>
            <div className="space-y-[7px]">
              <label htmlFor="pl-recess" className="block text-xs font-semibold text-ink-700">
                {t('admin.placement.defaultRecessDepth')}
              </label>
              <input id="pl-recess" inputMode="decimal" value={form.recessDefault} disabled={pending} aria-invalid={recessDefaultValid ? undefined : true}
                aria-describedby={recessDefaultValid ? 'pl-recess-hint' : 'pl-recess-hint pl-recess-error'}
                onChange={(e) => edit({ recessDefault: e.target.value })} className={adminControl} />
              <p id="pl-recess-hint" className="text-xs text-ink-500">{t('admin.placement.defaultRecessDepthHint')}</p>
              <div aria-live="polite">{!recessDefaultValid && <p id="pl-recess-error" className="text-xs text-danger-600">{t('admin.placement.defaultRecessInvalid')}</p>}</div>
            </div>
          </AdminWrite>
          <AdminWrite>
            <div className="space-y-[7px]">
              <label htmlFor="pl-soft-guests" className="block text-xs font-semibold text-ink-700">{t('admin.placement.softHostGuests')}</label>
              <input id="pl-soft-guests" value={form.softGuests} disabled={pending} aria-invalid={softValid ? undefined : true}
                onChange={(e) => edit({ softGuests: e.target.value })} className={adminControl} />
              <label htmlFor="pl-soft-fraction" className="block text-xs font-semibold text-ink-700">{t('admin.placement.softHostSeatFraction')}</label>
              <input id="pl-soft-fraction" inputMode="decimal" value={form.softFraction} disabled={pending} aria-invalid={softValid ? undefined : true}
                onChange={(e) => edit({ softFraction: e.target.value })} className={adminControl} />
              <p className="text-xs text-ink-500">{t('admin.placement.softHostHint')}</p>
              <div aria-live="polite">{!softValid && <p className="text-xs text-danger-600">{t('admin.placement.softHostInvalid')}</p>}</div>
            </div>
          </AdminWrite>
          {form.allowed.includes(form.defaultAnchor) ? null : <p className="text-xs text-danger-600">{t('admin.placement.defaultMustBeAllowed')}</p>}
          {(setRule.isError || removeRule.isError) && <p role="alert" className="text-sm text-danger-600">{setRule.isError ? toErrorText(t, setRule.error) : t('admin.decision.failed')}</p>}
          <div className="flex justify-end gap-2.5">
            {rule && (
              <AdminWrite>
                <Button variant="secondary" className={adminButton.secondary} loading={removeRule.isPending} disabled={pending} onClick={() => removeRule.mutate(categoryId, {
                  onSuccess: (_data, submittedCategoryId) => setDraft((current) => current?.key === submittedCategoryId ? undefined : current),
                })}>
                  {t('admin.placement.removeRule')}
                </Button>
              </AdminWrite>
            )}
            <AdminWrite>
              <Button
                variant="primary"
                className={adminButton.primary}
                disabled={!valid || !categoryId || pending}
                loading={setRule.isPending}
                onClick={() => setRule.mutate({
                  categoryId, defaultAnchor: form.defaultAnchor, defaultFixture: form.defaultFixture, allowedAnchors: form.allowed, carriesItems: form.carriesItems,
                  // F-04: only the recess fields the admin changed are sent, so a stale form cannot overwrite another admin's value;
                  // the loaded revision turns a concurrent rule edit into a 409.
                  ...(form.acceptsRecessed !== (rule?.acceptsRecessed ?? false) ? { acceptsRecessed: form.acceptsRecessed } : {}),
                  ...(recessDefault !== (rule?.defaultRecessDepth ?? null) ? { defaultRecessDepth: recessDefault } : {}),
                  ...(softGuests.join(',') !== (rule?.softHostGuests ?? []).join(',') ? { softHostGuests: softGuests } : {}),
                  ...(softFraction !== (rule?.softHostSeatFraction ?? null) ? { softHostSeatFraction: softFraction } : {}),
                  ...(rule ? { expectedUpdatedAt: rule.updatedAt } : {}),
                })}
              >
                {t('common.save')}
              </Button>
            </AdminWrite>
          </div>
        </div>
      </AdminCard>
    </div>
  );
}
