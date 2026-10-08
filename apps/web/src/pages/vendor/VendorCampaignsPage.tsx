import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field, Select } from '../../components/ui/Field';
import { StatCard } from '../../components/ui/StatCard';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  type CampaignItem,
  type CampaignPhase,
  type CampaignType,
  useCampaigns,
  useCancelCampaign,
  useDeleteCampaign,
  usePublishCampaign,
  useSaveCampaign,
} from '../../vendor/account.api';
import { Panel } from '../../vendor/components/ReviewParts';
import { useVendorProducts } from '../../vendor/products.api';

const TYPES: CampaignType[] = ['COLLECTION', 'STORE_PROMO', 'EDITORS_PICK'];
const phaseTone: Record<CampaignPhase, string> = {
  ACTIVE: 'bg-emerald-100 text-emerald-600',
  PLANNED: 'bg-copper-100 text-copper-600',
  PENDING_REVIEW: 'bg-copper-100 text-copper-600',
  DRAFT: 'bg-ink-100 text-ink-700',
  ENDED: 'bg-ink-100 text-ink-500',
  CANCELLED: 'bg-ink-100 text-ink-500',
  REJECTED: 'bg-danger-600/10 text-danger-600',
};
/** What matters now comes first: running, planned, waiting for review, drafts, then the finished ones. */
const PHASE_RANK: Record<CampaignPhase, number> = {
  ACTIVE: 0,
  PLANNED: 1,
  PENDING_REVIEW: 2,
  REJECTED: 3,
  DRAFT: 4,
  ENDED: 5,
  CANCELLED: 6,
};
const dateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/**
 * V17 Kampanyalar & Görünürlük [FR-SUB-06]: promote published products (or the store) for a period. Visibility is
 * the share of a campaign's products that can actually be shown; Editor's Pick campaigns are reviewed by the team.
 */
export function VendorCampaignsPage() {
  const { t, i18n } = useTranslation();
  const { canPublish } = useVendorAccess();
  const query = useCampaigns();
  const [editing, setEditing] = useState<CampaignItem | 'new' | null>(null);
  const data = query.data;
  const locale = i18n.language;
  const num = (value: number) => value.toLocaleString(locale);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorCampaigns.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorCampaigns.subtitle')}</p>
        </div>
        <Button size="sm" disabled={!canPublish} onClick={() => setEditing('new')}>
          {t('vendorCampaigns.new')}
        </Button>
      </div>

      {query.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          label={t('vendorCampaigns.stats.active')}
          value={data ? num(data.stats.active) : '–'}
          hint={
            data
              ? t('vendorCampaigns.stats.thisWeek', { count: data.stats.startedThisWeek })
              : undefined
          }
        />
        <StatCard
          label={t('vendorCampaigns.stats.leads')}
          value={data ? num(data.stats.leads) : '–'}
          hint={t('vendorCampaigns.stats.last30')}
        />
        <StatCard
          label={t('vendorCampaigns.stats.views')}
          value={data ? num(data.stats.views) : '–'}
          hint={t('vendorCampaigns.stats.last30')}
        />
        <StatCard
          label={t('vendorCampaigns.stats.growth')}
          value={
            data?.stats.viewsDelta == null
              ? '–'
              : `${data.stats.viewsDelta > 0 ? '+' : ''}${data.stats.viewsDelta}%`
          }
          hint={t('vendorCampaigns.stats.growthHint')}
        />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_480px]">
        <Panel
          title={t('vendorCampaigns.list')}
          action={
            <span className="text-xs font-medium text-emerald-600">
              {t('vendorCampaigns.legend')}
            </span>
          }
        >
          {editing && (
            <CampaignForm
              key={editing === 'new' ? 'new' : editing.id}
              campaign={editing === 'new' ? null : editing}
              onDone={() => setEditing(null)}
            />
          )}
          {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {data && data.items.length === 0 && !editing && (
            <div className="py-10 text-center">
              <p className="text-sm text-ink-500">{t('vendorCampaigns.empty')}</p>
              {canPublish && (
                <Button className="mt-4" size="sm" onClick={() => setEditing('new')}>
                  {t('vendorCampaigns.create')}
                </Button>
              )}
            </div>
          )}
          <ul className="divide-y divide-ink-200">
            {data?.items
              .slice()
              .sort((a, b) => PHASE_RANK[a.phase] - PHASE_RANK[b.phase])
              .map((item) => (
                <CampaignRow key={item.id} item={item} onEdit={() => setEditing(item)} />
              ))}
          </ul>
        </Panel>

        <div className="space-y-4">
          <Panel title={t('vendorCampaigns.interactions')}>
            <ul className="divide-y divide-ink-100 text-sm">
              {(['views', 'favourites', 'placements', 'leads'] as const).map((key) => (
                <li key={key} className="flex items-center justify-between py-2.5">
                  <span className="text-ink-500">{t(`vendorCampaigns.interaction.${key}`)}</span>
                  <span className="font-semibold text-ink-950">
                    {data ? num(data.interactions[key]) : '–'}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-500">{t('vendorCampaigns.interactionsNote')}</p>
          </Panel>
          <Panel title={t('vendorCampaigns.rules')}>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-700">
              <li>{t('vendorCampaigns.rule1')}</li>
              <li>{t('vendorCampaigns.rule2')}</li>
              <li>{t('vendorCampaigns.rule3')}</li>
              <li>{t('vendorCampaigns.rule4')}</li>
            </ul>
          </Panel>
        </div>
      </div>
    </section>
  );
}

function CampaignRow({ item, onEdit }: { item: CampaignItem; onEdit: () => void }) {
  const { t, i18n } = useTranslation();
  const { canPublish } = useVendorAccess();
  const publish = usePublishCampaign();
  const cancel = useCancelCampaign();
  const remove = useDeleteCampaign();
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });
  const period = item.startsAt
    ? `${day(item.startsAt)} – ${item.endsAt ? day(item.endsAt) : t('vendorCampaigns.ongoing')}`
    : item.endsAt
      ? `– ${day(item.endsAt)}`
      : t('vendorCampaigns.ongoing');
  const hidden = item.products.filter((p) => p.hiddenReason);
  const failure = [publish.error, cancel.error, remove.error].find(Boolean);
  const draftLike = item.phase === 'DRAFT' || item.phase === 'REJECTED';

  return (
    <li className="space-y-3 py-5" data-testid="campaign-row">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-[200px] flex-1">
          <p className="text-[15px] font-semibold text-ink-950">{item.name}</p>
          <p className="text-xs text-ink-700">
            {t(`vendorCampaigns.type.${item.type}`)}
            {item.type !== 'STORE_PROMO' &&
              ` · ${t('vendorCampaigns.productCount', { count: item.products.length })}`}
          </p>
          <p className="text-xs text-ink-500">{period}</p>
        </div>
        <div className="w-[240px] max-w-full">
          <div className="mb-1 flex justify-between text-xs font-medium text-ink-700">
            <span>{t('vendorCampaigns.visibility')}</span>
            <span>{item.visibility}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-ink-100">
            <div
              className="h-full rounded-full bg-emerald-500"
              style={{ width: `${item.visibility}%` }}
            />
          </div>
        </div>
        <span
          className={cn(
            'inline-flex h-7 shrink-0 items-center rounded-full px-3 text-xs font-semibold',
            phaseTone[item.phase],
          )}
        >
          {t(`vendorCampaigns.phase.${item.phase}`)}
        </span>
      </div>

      {item.adminNote && item.phase === 'REJECTED' && (
        <p className="text-xs font-medium text-danger-600">
          {t('vendorCampaigns.teamNote')}: {item.adminNote}
        </p>
      )}
      {hidden.length > 0 && item.phase !== 'ENDED' && (
        <p className="text-xs text-warning-600">
          {t('vendorCampaigns.hidden', {
            names: hidden
              .map((p) => `${p.name} (${t(`vendorCampaigns.reason.${p.hiddenReason}`)})`)
              .join(', '),
          })}
        </p>
      )}
      {failure && (
        <p className="text-xs text-danger-600" role="alert">
          {isApiError(failure)
            ? t(`vendorCampaigns.errors.${failure.code}`, { defaultValue: failure.message })
            : t('common.error')}
        </p>
      )}

      {canPublish && (
        <div className="flex flex-wrap gap-2">
          {draftLike && (
            <>
              <Button
                size="sm"
                loading={publish.isPending}
                onClick={() =>
                  publish.mutate(item.id, {
                    onSuccess: () => showToast(t('vendorCampaigns.published')),
                  })
                }
              >
                {item.type === 'EDITORS_PICK'
                  ? t('vendorCampaigns.submitReview')
                  : t('vendorCampaigns.publish')}
              </Button>
              <Button size="sm" variant="secondary" onClick={onEdit}>
                {t('vendorCampaigns.edit')}
              </Button>
            </>
          )}
          {(item.phase === 'ACTIVE' ||
            item.phase === 'PLANNED' ||
            item.phase === 'PENDING_REVIEW') && (
            <Button
              size="sm"
              variant="secondary"
              loading={cancel.isPending}
              onClick={() => cancel.mutate(item.id)}
            >
              {t('vendorCampaigns.cancel')}
            </Button>
          )}
          {(draftLike || item.phase === 'ENDED' || item.phase === 'CANCELLED') && (
            <Button
              size="sm"
              variant="secondary"
              loading={remove.isPending}
              onClick={() => {
                if (window.confirm(t('vendorCampaigns.confirmDelete', { name: item.name })))
                  remove.mutate(item.id);
              }}
            >
              {t('vendorCampaigns.delete')}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function CampaignForm({ campaign, onDone }: { campaign: CampaignItem | null; onDone: () => void }) {
  const { t } = useTranslation();
  const save = useSaveCampaign();
  const products = useVendorProducts({ status: 'ACTIVE', pageSize: 100 });
  const [name, setName] = useState(campaign?.name ?? '');
  const [type, setType] = useState<CampaignType>(campaign?.type ?? 'COLLECTION');
  const [startsAt, setStartsAt] = useState(dateInput(campaign?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(dateInput(campaign?.endsAt ?? null));
  const [selected, setSelected] = useState<string[]>(campaign?.products.map((p) => p.id) ?? []);
  const showProducts = type !== 'STORE_PROMO';

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      {
        id: campaign?.id,
        input: {
          name: name.trim(),
          type,
          startsAt: startsAt || undefined,
          endsAt: endsAt || undefined,
          productIds: showProducts ? selected : [],
        },
      },
      {
        onSuccess: () => {
          showToast(t('vendorCampaigns.saved'));
          onDone();
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      className="mb-5 space-y-4 rounded-xl border border-ink-200 bg-ink-50 p-4"
      data-testid="campaign-form"
    >
      <h3 className="text-sm font-semibold text-ink-950">
        {campaign ? t('vendorCampaigns.editTitle') : t('vendorCampaigns.newTitle')}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('vendorCampaigns.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={80}
        />
        <Select
          label={t('vendorCampaigns.typeLabel')}
          value={type}
          onChange={(e) => setType(e.target.value as CampaignType)}
        >
          {TYPES.map((value) => (
            <option key={value} value={value}>
              {t(`vendorCampaigns.type.${value}`)}
            </option>
          ))}
        </Select>
        <Field
          label={t('vendorCampaigns.startsAt')}
          type="date"
          value={startsAt}
          onChange={(e) => setStartsAt(e.target.value)}
        />
        <Field
          label={t('vendorCampaigns.endsAt')}
          type="date"
          value={endsAt}
          min={startsAt || undefined}
          onChange={(e) => setEndsAt(e.target.value)}
        />
      </div>
      {type === 'EDITORS_PICK' && <Alert tone="info">{t('vendorCampaigns.reviewNote')}</Alert>}
      {showProducts && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-ink-700">
            {t('vendorCampaigns.products', { count: selected.length })}
          </legend>
          {products.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {products.data && products.data.items.length === 0 && (
            <p className="text-sm text-ink-500">{t('vendorCampaigns.noLiveProducts')}</p>
          )}
          <ul className="grid max-h-56 gap-1.5 overflow-y-auto sm:grid-cols-2">
            {products.data?.items.map((product) => (
              <li key={product.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-ink-200 bg-white px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selected.includes(product.id)}
                    onChange={() => toggle(product.id)}
                  />
                  <span className="truncate">{product.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {save.isError && (
        <Alert tone="danger">
          {isApiError(save.error)
            ? t(`vendorCampaigns.errors.${save.error.code}`, { defaultValue: save.error.message })
            : t('common.error')}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={save.isPending}>
          {t('vendorCampaigns.saveDraft')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}
