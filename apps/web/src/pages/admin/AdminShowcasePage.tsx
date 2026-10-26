import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { type Paged } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import {
  HOME_MODULE_TYPES,
  type HomeModule,
  type HomeModuleConfig,
  type HomeModuleStatus,
  type HomeModuleType,
  type HomeOverview,
  type ModuleState,
  useCreateHomeModule,
  useHomeModules,
  useHomePreview,
  useReorderHomeModules,
  useUpdateHomeModule,
} from '../../admin/content.api';
import { formatDayTime } from '../../admin/format';
import { adminButton, adminControl } from '../../admin/styles';
import { type ProductPage } from '../../catalog/catalog.api';
import { HomeModules } from '../../components/catalog/HomeModules';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const STATE_TONE: Record<ModuleState, ChipTone> = { LIVE: 'success', SCHEDULED: 'warning', EXPIRED: 'danger', DRAFT: 'neutral', ARCHIVED: 'neutral' };
const linkAction = 'text-xs font-semibold text-copper-600 hover:underline';

/** `<input type="datetime-local">` speaks local time without a zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : null);

/**
 * A13 Ana Sayfa Kürasyonu [FR-ADM-03]: the Discover page's sections — order, draft / live / archived, a
 * publication window, the preview (same component customers see) and the pre-publication checks.
 */
export function AdminShowcasePage() {
  const { t } = useTranslation();
  const data = useHomeModules();
  const [editing, setEditing] = useState<HomeModule | 'new' | null>(null);
  const [fullPreview, setFullPreview] = useState(false);
  const modules = data.data?.modules ?? [];
  const lastSaved = modules.reduce<string | null>((max, m) => (!max || m.updatedAt > max ? m.updatedAt : max), null);
  const nextStart = modules
    .filter((m) => m.state === 'SCHEDULED' && m.startsAt)
    .map((m) => m.startsAt!)
    .sort()[0];

  return (
    <AdminPage
      title={t('admin.showcase.title')}
      description={t('admin.showcase.subtitle')}
      actions={
        <>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => setFullPreview(true)}>
            {t('admin.showcase.preview')}
          </Button>
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} onClick={() => setEditing('new')}>
              {t('admin.showcase.add')}
            </Button>
          </AdminWrite>
        </>
      }
    >
      {data.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : data.isError ? (
        <AdminCard>
          <ErrorState error={data.error} onRetry={() => void data.refetch()} />
        </AdminCard>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-white px-3 py-2.5 text-[13px] text-ink-700">
            <span className="flex-1">{lastSaved ? t('admin.showcase.lastSaved', { time: formatDayTime(lastSaved) }) : t('admin.showcase.nothingSaved')}</span>
            {nextStart && <StatusChip tone="info">{t('admin.showcase.nextStart', { time: formatDayTime(nextStart) })}</StatusChip>}
          </div>
          <div className="grid items-start gap-6 lg:grid-cols-[1.8fr_1fr]">
            <ModuleList overview={data.data} onEdit={setEditing} />
            <div className="space-y-6">
              <PreviewCard onFull={() => setFullPreview(true)} />
              <ChecksCard checks={data.data.checks} />
            </div>
          </div>
        </>
      )}
      {editing && data.data && <ModuleEditor module={editing === 'new' ? undefined : editing} lookup={data.data.lookup} onClose={() => setEditing(null)} />}
      {fullPreview && <FullPreview onClose={() => setFullPreview(false)} />}
    </AdminPage>
  );
}

function summary(t: (k: string, o?: Record<string, unknown>) => string, m: HomeModule, lookup: HomeOverview['lookup']): string {
  const c = m.config;
  switch (m.type) {
    case 'HERO':
      return m.subtitle ?? c.linkUrl ?? '';
    case 'FEATURED_VENDORS':
      return (c.vendorIds ?? []).map((id) => lookup.vendors.find((v) => v.id === id)?.companyName ?? '—').join(' · ');
    case 'EDITORS_PICK':
      return c.productIds?.length ? t('admin.showcase.summary.products', { count: c.productIds.length }) : t('admin.showcase.summary.fromCampaigns');
    case 'NEW_ARRIVALS':
      return t('admin.showcase.summary.newArrivals', { days: c.days ?? 14, limit: c.limit ?? 12 });
    case 'BY_ROOM':
      return (c.rooms ?? []).map((r) => r.label).join(' · ');
  }
}

function ModuleList({ overview, onEdit }: { overview: HomeOverview; onEdit: (m: HomeModule) => void }) {
  const { t } = useTranslation();
  const reorder = useReorderHomeModules();
  const [showArchived, setShowArchived] = useState(false);
  const active = overview.modules.filter((m) => m.status !== 'ARCHIVED');
  const archived = overview.modules.filter((m) => m.status === 'ARCHIVED');
  const move = (index: number, delta: number) => {
    const ids = active.map((m) => m.id);
    [ids[index], ids[index + delta]] = [ids[index + delta]!, ids[index]!];
    reorder.mutate(ids);
  };
  const row = (m: HomeModule, index: number | null) => (
    <li key={m.id} className="flex flex-wrap items-center gap-3 py-4">
      <span className="flex h-6 w-8 items-center justify-center rounded-full bg-ink-100 text-[11px] text-ink-700">{index === null ? '—' : String(index + 1).padStart(2, '0')}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-ink-950">{m.title}</p>
        <p className="truncate text-xs text-ink-500">
          {[t(`admin.showcase.types.${m.type}`), summary(t, m, overview.lookup)].filter((part, i) => part && (i > 0 || part !== m.title)).join(' · ')}
        </p>
        {(m.startsAt || m.endsAt) && (
          <p className="text-xs text-ink-500">
            {m.startsAt && t('admin.showcase.from', { time: formatDayTime(m.startsAt) })} {m.endsAt && t('admin.showcase.until', { time: formatDayTime(m.endsAt) })}
          </p>
        )}
      </div>
      <StatusChip tone={STATE_TONE[m.state]}>{t(`admin.showcase.states.${m.state}`)}</StatusChip>
      {index !== null && (
        <span className="flex gap-1">
          <AdminWrite>
            <Button variant="ghost" size="sm" className="rounded-[10px] px-2" disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)} aria-label={t('admin.showcase.moveUp', { name: m.title })}>
              <ArrowUp className="size-4" aria-hidden />
            </Button>
          </AdminWrite>
          <AdminWrite>
            <Button
              variant="ghost"
              size="sm"
              className="rounded-[10px] px-2"
              disabled={index === active.length - 1 || reorder.isPending}
              onClick={() => move(index, 1)}
              aria-label={t('admin.showcase.moveDown', { name: m.title })}
            >
              <ArrowDown className="size-4" aria-hidden />
            </Button>
          </AdminWrite>
        </span>
      )}
      <AdminWrite>
        <Button variant="secondary" size="sm" className="rounded-[10px]" onClick={() => onEdit(m)}>
          {t('admin.showcase.edit')}
        </Button>
      </AdminWrite>
    </li>
  );
  return (
    <AdminCard title={t('admin.showcase.modules')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.showcase.orderHint')}</span>}>
      {active.length === 0 ? (
        <EmptyState title={t('admin.showcase.empty')} hint={t('admin.showcase.emptyHint')} />
      ) : (
        <ol className="divide-y divide-ink-100">{active.map((m, i) => row(m, i))}</ol>
      )}
      {reorder.isError && (
        <p role="alert" className="mt-2 text-sm text-danger-600">
          {apiErrorMessage(t, reorder.error)}
        </p>
      )}
      {archived.length > 0 && (
        <div className="mt-3 border-t border-ink-100 pt-3">
          <button type="button" className={linkAction} aria-expanded={showArchived} onClick={() => setShowArchived((s) => !s)}>
            {t('admin.showcase.archived', { count: archived.length })}
          </button>
          {showArchived && <ul className="divide-y divide-ink-100">{archived.map((m) => row(m, null))}</ul>}
        </div>
      )}
    </AdminCard>
  );
}

function PreviewCard({ onFull }: { onFull: () => void }) {
  const { t } = useTranslation();
  const preview = useHomePreview();
  return (
    <AdminCard
      title={t('admin.showcase.previewTitle')}
      actions={
        <button type="button" className={linkAction} onClick={onFull}>
          {t('admin.showcase.fullScreen')}
        </button>
      }
    >
      <div className="relative h-[260px] overflow-hidden rounded-[10px] bg-ink-50 p-3">
        {preview.isPending ? (
          <p className="text-sm text-ink-500" role="status">
            {t('common.loading')}
          </p>
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
        ) : preview.data.length === 0 ? (
          <p className="p-4 text-center text-sm text-ink-500">{t('admin.showcase.previewEmpty')}</p>
        ) : (
          // A scaled-down copy of the page; it is a picture, not something to click.
          <div aria-hidden className="pointer-events-none w-[300%] origin-top-left scale-[0.3333]">
            <HomeModules modules={preview.data} preview />
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-ink-500">{t('admin.showcase.previewHint')}</p>
    </AdminCard>
  );
}

function FullPreview({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const preview = useHomePreview();
  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-ink-950/40 p-4" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="home-preview-title" className="mx-auto max-w-[1200px] space-y-4 rounded-[14px] bg-white p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <h2 id="home-preview-title" className="flex-1 text-[17px] font-semibold text-ink-950">
            {t('admin.showcase.previewTitle')}
            <span className="ml-2 text-xs font-normal text-ink-500">{t('admin.showcase.previewHint')}</span>
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label={t('common.close')} autoFocus>
            <X className="size-5" aria-hidden />
          </Button>
        </div>
        {preview.isPending ? (
          <p className="text-ink-500">{t('common.loading')}</p>
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => void preview.refetch()} />
        ) : preview.data.length === 0 ? (
          <p className="text-ink-500">{t('admin.showcase.previewEmpty')}</p>
        ) : (
          <HomeModules modules={preview.data} preview />
        )}
      </div>
    </div>
  );
}

function ChecksCard({ checks }: { checks: HomeOverview['checks'] }) {
  const { t } = useTranslation();
  const warnings = checks.missingImages + checks.offlineProducts + checks.expiredModules;
  const rows: [string, number][] = [
    [t('admin.showcase.checks.missingImages'), checks.missingImages],
    [t('admin.showcase.checks.offlineProducts'), checks.offlineProducts],
    [t('admin.showcase.checks.expiredModules'), checks.expiredModules],
  ];
  return (
    <AdminCard title={t('admin.showcase.checks.title')}>
      <dl className="divide-y divide-ink-100 text-[13px]">
        {rows.map(([label, n]) => (
          <div key={label} className="grid grid-cols-[1fr_auto] py-3">
            <dt className="font-semibold text-ink-950">{label}</dt>
            <dd className={cn(n > 0 ? 'font-semibold text-danger-600' : 'text-ink-700')}>{n}</dd>
          </div>
        ))}
      </dl>
      <StatusChip tone={warnings > 0 ? 'warning' : 'success'} className="mt-3">
        {warnings > 0 ? t('admin.showcase.checks.warnings', { count: warnings }) : t('admin.showcase.checks.clear')}
      </StatusChip>
      <p className="mt-2 text-xs text-ink-500">{t('admin.showcase.checks.hint')}</p>
    </AdminCard>
  );
}

interface Picked {
  id: string;
  name: string;
}

function ModuleEditor({ module, lookup, onClose }: { module?: HomeModule; lookup: HomeOverview['lookup']; onClose: () => void }) {
  const { t } = useTranslation();
  const create = useCreateHomeModule();
  const update = useUpdateHomeModule();
  const [type, setType] = useState<HomeModuleType>(module?.type ?? 'HERO');
  const [title, setTitle] = useState(module?.title ?? '');
  const [subtitle, setSubtitle] = useState(module?.subtitle ?? '');
  const [status, setStatus] = useState<HomeModuleStatus>(module?.status ?? 'DRAFT');
  const [startsAt, setStartsAt] = useState(toLocalInput(module?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(toLocalInput(module?.endsAt ?? null));
  const c = module?.config ?? {};
  const [linkUrl, setLinkUrl] = useState(c.linkUrl ?? '');
  const [linkLabel, setLinkLabel] = useState(c.linkLabel ?? '');
  const [vendors, setVendors] = useState<Picked[]>((c.vendorIds ?? []).map((id) => ({ id, name: lookup.vendors.find((v) => v.id === id)?.companyName ?? id.slice(0, 8) })));
  const [products, setProducts] = useState<Picked[]>((c.productIds ?? []).map((id) => ({ id, name: lookup.products.find((p) => p.id === id)?.name ?? id.slice(0, 8) })));
  const [days, setDays] = useState(c.days ?? 14);
  const [limit, setLimit] = useState(c.limit ?? 12);
  const [rooms, setRooms] = useState(c.rooms?.length ? c.rooms : [{ label: '', query: '' }]);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const config = (): HomeModuleConfig => {
    switch (type) {
      case 'HERO':
        return { linkUrl: linkUrl.trim(), linkLabel: linkLabel.trim() };
      case 'FEATURED_VENDORS':
        return { vendorIds: vendors.map((v) => v.id) };
      case 'EDITORS_PICK':
        return { productIds: products.map((p) => p.id) };
      case 'NEW_ARRIVALS':
        return { days, limit };
      case 'BY_ROOM':
        return { rooms: rooms.filter((r) => r.label.trim() && r.query.trim()) };
    }
  };
  const windowOk = !startsAt || !endsAt || new Date(startsAt) < new Date(endsAt);
  const valid =
    title.trim().length >= 2 &&
    windowOk &&
    (type !== 'HERO' || !linkUrl.trim() || /^\/\S*$/.test(linkUrl.trim())) &&
    (type !== 'FEATURED_VENDORS' || vendors.length > 0) &&
    (type !== 'BY_ROOM' || rooms.some((r) => r.label.trim() && r.query.trim()));
  const pending = create.isPending || update.isPending;
  const error = create.error ?? update.error;

  const save = (nextStatus = status) => {
    if (!module) {
      create.mutate({ type, title: title.trim(), subtitle: subtitle.trim() || undefined, config: config() }, { onSuccess: onClose });
      return;
    }
    update.mutate(
      {
        id: module.id,
        title: title.trim(),
        subtitle: subtitle.trim() || null,
        config: config(),
        status: nextStatus,
        startsAt: fromLocalInput(startsAt),
        endsAt: fromLocalInput(endsAt),
      },
      { onSuccess: onClose },
    );
  };

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="module-editor-title"
        className="mx-auto w-full max-w-[640px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && !pending && onClose()}
      >
        <h2 id="module-editor-title" className="text-[17px] font-semibold text-ink-950">
          {module ? t('admin.showcase.editTitle', { name: module.title }) : t('admin.showcase.add')}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('admin.showcase.type')} htmlFor="hm-type">
            <select id="hm-type" value={type} disabled={Boolean(module)} onChange={(e) => setType(e.target.value as HomeModuleType)} className={adminControl}>
              {HOME_MODULE_TYPES.map((ty) => (
                <option key={ty} value={ty}>
                  {t(`admin.showcase.types.${ty}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('admin.showcase.moduleTitle')} htmlFor="hm-title">
            <input id="hm-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} className={adminControl} />
          </Field>
        </div>
        <Field label={t('admin.showcase.moduleSubtitle')} htmlFor="hm-sub">
          <input id="hm-sub" value={subtitle} maxLength={160} onChange={(e) => setSubtitle(e.target.value)} className={adminControl} />
        </Field>
        <p className="text-xs text-ink-500">{t(`admin.showcase.typeHints.${type}`)}</p>

        {type === 'HERO' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.showcase.linkUrl')} htmlFor="hm-link">
              <input id="hm-link" value={linkUrl} maxLength={200} placeholder="/search?q=koltuk" onChange={(e) => setLinkUrl(e.target.value)} className={adminControl} />
            </Field>
            <Field label={t('admin.showcase.linkLabel')} htmlFor="hm-link-label">
              <input id="hm-link-label" value={linkLabel} maxLength={40} onChange={(e) => setLinkLabel(e.target.value)} className={adminControl} />
            </Field>
          </div>
        )}
        {type === 'FEATURED_VENDORS' && <VendorPicker picked={vendors} onChange={setVendors} />}
        {type === 'EDITORS_PICK' && <ProductPicker picked={products} onChange={setProducts} />}
        {type === 'NEW_ARRIVALS' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.showcase.days')} htmlFor="hm-days">
              <input id="hm-days" type="number" min={1} max={90} value={days} onChange={(e) => setDays(Number(e.target.value))} className={adminControl} />
            </Field>
            <Field label={t('admin.showcase.limit')} htmlFor="hm-limit">
              <input id="hm-limit" type="number" min={4} max={24} value={limit} onChange={(e) => setLimit(Number(e.target.value))} className={adminControl} />
            </Field>
          </div>
        )}
        {type === 'BY_ROOM' && (
          <div className="space-y-2">
            {rooms.map((r, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <Field label={i === 0 ? t('admin.showcase.roomLabel') : ''} htmlFor={`hm-room-${i}`}>
                  <input
                    id={`hm-room-${i}`}
                    value={r.label}
                    maxLength={40}
                    aria-label={t('admin.showcase.roomLabel')}
                    onChange={(e) => setRooms(rooms.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                    className={adminControl}
                  />
                </Field>
                <Field label={i === 0 ? t('admin.showcase.roomQuery') : ''} htmlFor={`hm-room-q-${i}`}>
                  <input
                    id={`hm-room-q-${i}`}
                    value={r.query}
                    maxLength={80}
                    aria-label={t('admin.showcase.roomQuery')}
                    onChange={(e) => setRooms(rooms.map((x, j) => (j === i ? { ...x, query: e.target.value } : x)))}
                    className={adminControl}
                  />
                </Field>
                <Button variant="ghost" size="sm" className="mb-1" onClick={() => setRooms(rooms.filter((_, j) => j !== i))} disabled={rooms.length === 1} aria-label={t('admin.showcase.removeRoom')}>
                  <X className="size-4" aria-hidden />
                </Button>
              </div>
            ))}
            {rooms.length < 8 && (
              <button type="button" className={linkAction} onClick={() => setRooms([...rooms, { label: '', query: '' }])}>
                {t('admin.showcase.addRoom')}
              </button>
            )}
          </div>
        )}

        {module && (
          <fieldset className="space-y-3 rounded-[10px] bg-ink-50 p-3.5">
            <legend className="sr-only">{t('admin.showcase.publishing')}</legend>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={t('admin.showcase.status')} htmlFor="hm-status">
                <select id="hm-status" value={status} onChange={(e) => setStatus(e.target.value as HomeModuleStatus)} className={adminControl}>
                  {(['DRAFT', 'ACTIVE'] as const).map((s) => (
                    <option key={s} value={s}>
                      {t(`admin.showcase.statuses.${s}`)}
                    </option>
                  ))}
                  {module.status === 'ARCHIVED' && <option value="ARCHIVED">{t('admin.showcase.statuses.ARCHIVED')}</option>}
                </select>
              </Field>
              <Field label={t('admin.showcase.startsAt')} htmlFor="hm-start">
                <input id="hm-start" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={adminControl} />
              </Field>
              <Field label={t('admin.showcase.endsAt')} htmlFor="hm-end">
                <input id="hm-end" type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={adminControl} />
              </Field>
            </div>
            {!windowOk && <p className="text-xs text-danger-600">{t('admin.errors.HOME_WINDOW')}</p>}
            <p className="text-xs text-ink-500">{t('admin.showcase.scheduleHint')}</p>
          </fieldset>
        )}
        {!module && <p className="text-xs text-ink-500">{t('admin.showcase.createsDraft')}</p>}

        {error && (
          <p role="alert" className="text-sm text-danger-600">
            {apiErrorMessage(t, error)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2.5">
          {module && module.status !== 'ARCHIVED' && (
            <AdminWrite>
              <Button variant="secondary" className={cn(adminButton.secondary, 'mr-auto')} onClick={() => setConfirmArchive(true)} disabled={pending}>
                {t('admin.showcase.archive')}
              </Button>
            </AdminWrite>
          )}
          <Button variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={pending}>
            {t('common.cancel')}
          </Button>
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} disabled={!valid} loading={pending} onClick={() => save()}>
              {t('common.save')}
            </Button>
          </AdminWrite>
        </div>
      </div>
      {confirmArchive && module && (
        <ConfirmModal
          title={t('admin.showcase.archiveTitle', { name: module.title })}
          description={t('admin.showcase.archiveBody')}
          confirmLabel={t('admin.showcase.archive')}
          pending={update.isPending}
          error={update.error}
          onClose={() => setConfirmArchive(false)}
          onConfirm={() => update.mutate({ id: module.id, status: 'ARCHIVED' }, { onSuccess: onClose })}
        />
      )}
    </div>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-[7px]">
      {label && (
        <label htmlFor={htmlFor} className="block text-xs font-semibold text-ink-700">
          {label}
        </label>
      )}
      {children}
    </div>
  );
}

function PickedList({ picked, onChange, label }: { picked: Picked[]; onChange: (p: Picked[]) => void; label: string }) {
  const { t } = useTranslation();
  if (picked.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {picked.map((p) => (
        <li key={p.id} className="inline-flex items-center gap-1 rounded-full bg-copper-100 py-1 pl-3 pr-1 text-xs font-semibold text-ink-900">
          {p.name}
          <button type="button" onClick={() => onChange(picked.filter((x) => x.id !== p.id))} className="rounded-full p-1 hover:bg-white" aria-label={t('admin.showcase.unpick', { name: p.name })}>
            <X className="size-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Approved vendors only: a pending or suspended store would never show on Discover. */
function VendorPicker({ picked, onChange }: { picked: Picked[]; onChange: (p: Picked[]) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const term = q.trim();
  const results = useQuery({
    queryKey: ['admin', 'content', 'vendor-picker', term],
    queryFn: () => api<Paged<{ id: string; companyName: string }>>(`/admin/vendors?status=APPROVED&limit=8${term.length >= 2 ? `&q=${encodeURIComponent(term)}` : ''}`),
  });
  return (
    <div className="space-y-2">
      <Field label={t('admin.showcase.pickVendors')} htmlFor="hm-vendor-q">
        <input id="hm-vendor-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('admin.showcase.searchVendors')} className={adminControl} />
      </Field>
      <PickedList picked={picked} onChange={onChange} label={t('admin.showcase.pickVendors')} />
      <Results
        items={(results.data?.items ?? []).map((v) => ({ id: v.id, name: v.companyName }))}
        picked={picked}
        max={12}
        loading={results.isPending}
        onPick={(p) => onChange([...picked, p])}
      />
    </div>
  );
}

/** Live products from the public search: what can be picked is what customers can see. Empty = running Editor's Pick campaigns. */
function ProductPicker({ picked, onChange }: { picked: Picked[]; onChange: (p: Picked[]) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const term = q.trim();
  const results = useQuery({
    queryKey: ['admin', 'content', 'product-picker', term],
    queryFn: () => api<ProductPage>(`/products?pageSize=8${term.length >= 2 ? `&q=${encodeURIComponent(term)}` : '&sort=newest'}`),
  });
  return (
    <div className="space-y-2">
      <Field label={t('admin.showcase.pickProducts')} htmlFor="hm-product-q">
        <input id="hm-product-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('admin.showcase.searchProducts')} className={adminControl} />
      </Field>
      <PickedList picked={picked} onChange={onChange} label={t('admin.showcase.pickProducts')} />
      <Results
        items={(results.data?.items ?? []).map((p) => ({ id: p.id, name: p.name, meta: p.vendor.companyName }))}
        picked={picked}
        max={24}
        loading={results.isPending}
        onPick={(p) => onChange([...picked, p])}
      />
      {picked.length === 0 && <p className="text-xs text-ink-500">{t('admin.showcase.picksFromCampaigns')}</p>}
    </div>
  );
}

function Results({ items, picked, max, loading, onPick }: { items: (Picked & { meta?: string })[]; picked: Picked[]; max: number; loading: boolean; onPick: (p: Picked) => void }) {
  const { t } = useTranslation();
  if (loading) return <p className="text-xs text-ink-500">{t('common.loading')}</p>;
  const free = items.filter((i) => !picked.some((p) => p.id === i.id));
  if (free.length === 0) return <p className="text-xs text-ink-500">{t('admin.showcase.noResults')}</p>;
  return (
    <ul className="max-h-[180px] divide-y divide-ink-100 overflow-y-auto rounded-[10px] border border-ink-200">
      {free.map((i) => (
        <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate">
            {i.name}
            {i.meta && <span className="text-ink-500"> · {i.meta}</span>}
          </span>
          <button type="button" className={linkAction} disabled={picked.length >= max} onClick={() => onPick({ id: i.id, name: i.name })}>
            {t('admin.showcase.pick')}
          </button>
        </li>
      ))}
    </ul>
  );
}
