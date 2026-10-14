import { CAPTURE_REGISTRY, captureKeyLabel } from '@keyif/scene-schema';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCategoryName } from '../../catalog/categories.api';
import { isApiError } from '../../api/client';
import { type Paged, useAdminList } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { productsNav } from '../../admin/nav';
import {
  ANCHORS,
  type Anchor,
  fetchProxyLink,
  type Fixture,
  FIXTURES,
  formatMb,
  type ProxyFields,
  type ProxyMesh,
  useCreateProxyMesh,
  usePlacement,
  useReplaceProxyFile,
  useUpdateProxyMesh,
} from '../../admin/products.api';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const ModelCanvas = lazy(() => import('../../components/catalog/ModelCanvas'));

type StatusFilter = 'all' | ProxyMesh['status'];
const STATUS_TONE: Record<ProxyMesh['status'], ChipTone> = {
  ACTIVE: 'success',
  INVALID: 'warning',
  ARCHIVED: 'neutral',
};
const CHECKS = ['normals', 'pivot', 'bounds', 'mobile'] as const;
const LIVE_PROXY_KEYS = CAPTURE_REGISTRY.filter(
  (def) => !def.deprecated && def.key !== 'unknown' && ['item', 'fixture'].includes(def.role),
);
const RANGE_KEYS = [
  'widthMinCm',
  'widthMaxCm',
  'depthMinCm',
  'depthMaxCm',
  'heightMinCm',
  'heightMaxCm',
] as const;

/** A23 Proxy Mesh Kütüphanesi [FR-ADM-06]: list, upload and manage templates; no automatic generation (K7). */
export function AdminProxyMeshesPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const q = search.trim().length >= 2 ? search.trim() : '';
  const {
    query: list,
    items,
    total,
  } = useAdminList<ProxyMesh>(['catalog', 'proxy'], '/admin/proxy-meshes', {
    status: status === 'all' ? undefined : status,
    q: q || undefined,
  });
  const selected = items.find((m) => m.id === selectedId) ?? items[0];
  // Every page carries the status counters; the first one is enough.
  const counts = (
    list.data?.pages[0] as (Paged<ProxyMesh> & { counts: Record<StatusFilter, number> }) | undefined
  )?.counts;

  return (
    <AdminPage
      title={t('admin.proxy.title')}
      description={t('admin.proxy.subtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
      actions={
        <AdminWrite>
          <Button
            variant="primary"
            className={adminButton.primary}
            onClick={() => setCreating(true)}
          >
            {t('admin.proxy.add')}
          </Button>
        </AdminWrite>
      }
    >
      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-white p-2.5">
        <input
          type="search"
          aria-label={t('admin.proxy.search')}
          placeholder={t('admin.proxy.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={cn(adminControl, 'max-w-[520px]')}
        />
        <div
          className="ml-auto flex flex-wrap gap-2"
          role="group"
          aria-label={t('admin.proxy.statusFilter')}
        >
          {(['all', 'ACTIVE', 'INVALID', 'ARCHIVED'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={status === s}
              onClick={() => setStatus(s)}
              className={cn(
                'rounded-full px-3 py-[7px] text-xs font-semibold',
                status === s
                  ? s === 'INVALID'
                    ? 'bg-[#fde6e3] text-danger-600'
                    : 'bg-copper-100 text-copper-600'
                  : 'bg-white text-ink-700 hover:bg-ink-100',
              )}
            >
              {t(`admin.proxy.status.${s}`)} {counts ? counts[s] : ''}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <AdminCard title={t('admin.proxy.catalog')}>
          {list.isPending ? (
            <p className="text-ink-500" role="status">
              {t('common.loading')}
            </p>
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState title={t('admin.proxy.empty')} hint={t('admin.proxy.emptyHint')} />
          ) : (
            <>
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {items.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      aria-pressed={selected?.id === m.id}
                      onClick={() => setSelectedId(m.id)}
                      className={cn(
                        'w-full rounded-[14px] border p-2 text-left transition-colors',
                        selected?.id === m.id
                          ? 'border-copper-100 bg-copper-100'
                          : 'border-ink-200 bg-white hover:bg-ink-50',
                      )}
                    >
                      <div className="flex h-24 items-center justify-center rounded-[10px] bg-ink-100 text-xs font-semibold text-ink-500">
                        {m.boundsWidth.toFixed(2)} × {m.boundsDepth.toFixed(2)} ×{' '}
                        {m.boundsHeight.toFixed(2)} m
                      </div>
                      <p className="mt-3 truncate px-1 text-[13px] font-semibold text-ink-950">
                        {m.name}
                      </p>
                      <div className="mt-1 flex items-center justify-between gap-2 px-1 pb-1">
                        <span className="text-xs text-ink-500">
                          {t('admin.proxy.usage', { count: m.usage })}
                        </span>
                        <StatusChip tone={STATUS_TONE[m.status]}>
                          {t(`admin.proxy.status.${m.status}`)}
                        </StatusChip>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              {list.hasNextPage && (
                <div className="mt-4 flex justify-center">
                  <Button
                    variant="secondary"
                    className={adminButton.secondary}
                    loading={list.isFetchingNextPage}
                    onClick={() => void list.fetchNextPage()}
                  >
                    {t('admin.table.loadMore', { shown: items.length, total })}
                  </Button>
                </div>
              )}
            </>
          )}
        </AdminCard>
        {selected ? <MeshPanel key={selected.id} mesh={selected} /> : <div />}
      </div>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
    </AdminPage>
  );
}

function MeshPanel({ mesh }: { mesh: ProxyMesh }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language.startsWith('tr') ? 'tr' : 'en';
  const categoryName = useCategoryName();
  const update = useUpdateProxyMesh();
  const replace = useReplaceProxyFile();
  const picker = useRef<HTMLInputElement>(null);
  const [captureKeys, setCaptureKeys] = useState(mesh.captureKeys);
  const [editing, setEditing] = useState(false);
  const [ranges, setRanges] = useState(
    () =>
      Object.fromEntries(RANGE_KEYS.map((k) => [k, mesh[k]])) as Record<
        (typeof RANGE_KEYS)[number],
        number
      >,
  );
  const preview = useQuery({
    queryKey: ['admin', 'catalog', 'proxy-link', mesh.id, mesh.fileSize],
    queryFn: () => fetchProxyLink(mesh.id),
    staleTime: 4 * 60_000,
  });
  const error = update.error ?? replace.error;
  const errorText = error
    ? isApiError(error) && error.code === 'PROXY_INVALID'
      ? t('admin.proxy.cannotActivate')
      : isApiError(error) && error.code === 'PROXY_CAPTURE_KEYS'
        ? t('admin.proxy.errors.PROXY_CAPTURE_KEYS')
        : t('admin.decision.failed')
    : null;

  return (
    <AdminCard
      title={mesh.name}
      subtitle={`${mesh.code}${mesh.category ? ` · ${categoryName(mesh.category)}` : ''}`}
    >
      <div className="h-48 overflow-hidden rounded-[10px] bg-ink-100">
        {preview.data ? (
          <Suspense fallback={null}>
            <ModelCanvas url={preview.data.url} />
          </Suspense>
        ) : (
          <p className="flex h-full items-center justify-center text-xs text-ink-500">
            {t('common.loading')}
          </p>
        )}
      </div>
      {editing ? (
        <div className="mt-4 grid grid-cols-2 gap-3">
          <label className="col-span-2 space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.proxy.captureKeys')}
            <CaptureKeysSelect value={captureKeys} onChange={setCaptureKeys} />
          </label>
          {RANGE_KEYS.map((k) => (
            <label key={k} className="space-y-1 text-xs font-semibold text-ink-700">
              {t(`admin.proxy.ranges.${k}`)}
              <input
                type="number"
                min={1}
                max={2000}
                value={ranges[k]}
                onChange={(e) => setRanges((r) => ({ ...r, [k]: Number(e.target.value) }))}
                className={adminControl}
              />
            </label>
          ))}
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-ink-200 text-[13px] text-ink-700">
          <li className="pb-3">
            {t('admin.proxy.captureKeys')}:{' '}
            {mesh.captureKeys.length
              ? mesh.captureKeys.map((key) => captureKeyLabel(key, locale)).join(', ')
              : t('admin.proxy.anyCategoryKey')}
          </li>
          <li className="pb-3 font-semibold text-ink-950">
            {t('admin.proxy.width', { min: mesh.widthMinCm, max: mesh.widthMaxCm })}
          </li>
          <li className="py-3">
            {t('admin.proxy.depth', { min: mesh.depthMinCm, max: mesh.depthMaxCm })}
          </li>
          <li className="py-3">
            {t('admin.proxy.height', { min: mesh.heightMinCm, max: mesh.heightMaxCm })}
          </li>
          <li className="py-3">
            {t('admin.proxy.anchor', { value: t(`admin.placement.anchors.${mesh.anchorType}`) })}
          </li>
          <li className="py-3">
            {t('admin.proxy.fixture', { value: t(`admin.placement.fixtures.${mesh.fixtureType}`) })}
          </li>
          <li className="pt-3">
            {formatMb(mesh.fileSize)} · {mesh.triangleCount.toLocaleString('tr-TR')}{' '}
            {t('admin.models.triangles')}
          </li>
        </ul>
      )}
      <h3 className="mb-2 mt-5 text-sm font-semibold text-ink-700">{t('admin.proxy.checks')}</h3>
      <ul className="divide-y divide-ink-200 text-[13px]">
        {CHECKS.map((c) => (
          <li
            key={c}
            className={cn(
              'py-2',
              mesh.checks[c] ? 'text-ink-950' : 'font-semibold text-danger-600',
            )}
          >
            {t(`admin.proxy.check.${c}`)} {mesh.checks[c] ? '✓' : '✗'}
          </li>
        ))}
      </ul>
      {errorText && (
        <p role="alert" className="mt-3 text-sm text-danger-600">
          {errorText}
        </p>
      )}
      <input
        ref={picker}
        type="file"
        hidden
        accept=".glb,model/gltf-binary"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) replace.mutate({ id: mesh.id, file });
          e.target.value = '';
        }}
      />
      <div className="mt-4 flex flex-wrap gap-2.5">
        {editing ? (
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              loading={update.isPending}
              onClick={() =>
                update.mutate(
                  { id: mesh.id, ...ranges, captureKeys },
                  { onSuccess: () => setEditing(false) },
                )
              }
            >
              {t('common.save')}
            </Button>
          </AdminWrite>
        ) : (
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              onClick={() => {
                setCaptureKeys(mesh.captureKeys);
                setEditing(true);
              }}
            >
              {t('admin.proxy.edit')}
            </Button>
          </AdminWrite>
        )}
        <AdminWrite>
          <Button
            variant="secondary"
            className={adminButton.secondary}
            loading={replace.isPending}
            onClick={() => picker.current?.click()}
          >
            {t('admin.proxy.replace')}
          </Button>
        </AdminWrite>
        {mesh.status === 'ARCHIVED' ? (
          <AdminWrite>
            <Button
              variant="secondary"
              className={adminButton.secondary}
              loading={update.isPending}
              onClick={() => update.mutate({ id: mesh.id, status: 'ACTIVE' })}
            >
              {t('admin.proxy.activate')}
            </Button>
          </AdminWrite>
        ) : (
          <AdminWrite>
            <Button
              variant="secondary"
              className={adminButton.secondary}
              loading={update.isPending}
              onClick={() => update.mutate({ id: mesh.id, status: 'ARCHIVED' })}
            >
              {t('admin.proxy.archive')}
            </Button>
          </AdminWrite>
        )}
      </div>
      <p className="mt-3 text-xs text-ink-500">{t('admin.proxy.noGeneration')}</p>
    </AdminCard>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const create = useCreateProxyMesh();
  const placement = usePlacement();
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState<ProxyFields>({
    captureKeys: [],
    code: '',
    name: '',
    categoryId: null,
    widthMinCm: 40,
    widthMaxCm: 400,
    depthMinCm: 30,
    depthMaxCm: 180,
    heightMinCm: 30,
    heightMaxCm: 160,
    anchorType: 'FLOOR',
    fixtureType: 'NONE',
  });
  const set = (patch: Partial<ProxyFields>) => setFields((f) => ({ ...f, ...patch }));
  const valid =
    /^[a-z0-9-]{3,40}$/.test(fields.code) && fields.name.trim().length >= 2 && file !== null;
  const errorText =
    create.error && isApiError(create.error)
      ? [
          'PROXY_CAPTURE_KEYS',
          'PROXY_CODE_TAKEN',
          'GLB_FORMAT',
          'GLB_VERSION',
          'GLB_JSON',
          'GLB_EMPTY',
          'PROXY_RANGES',
        ].includes(create.error.code)
        ? t(`admin.proxy.errors.${create.error.code}`)
        : t('admin.decision.failed')
      : null;

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="proxy-create-title"
        className="max-h-[90vh] w-full max-w-[640px] space-y-4 overflow-y-auto rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
      >
        <h2 id="proxy-create-title" className="text-[17px] font-semibold text-ink-950">
          {t('admin.proxy.add')}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.proxy.code')}
            <input
              value={fields.code}
              onChange={(e) => set({ code: e.target.value.toLowerCase() })}
              placeholder="koltuk-box-soft"
              className={adminControl}
            />
          </label>
          <label className="space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.proxy.name')}
            <input
              value={fields.name}
              onChange={(e) => set({ name: e.target.value })}
              placeholder="Koltuk / Box-soft"
              className={adminControl}
            />
          </label>
          <label className="space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.placement.columns.category')}
            <select
              value={fields.categoryId ?? ''}
              onChange={(e) => set({ categoryId: e.target.value || null })}
              className={adminControl}
            >
              <option value="">{t('admin.proxy.noCategory')}</option>
              {(placement.data?.categories ?? [])
                .filter((c) => !placement.data?.categories.some((child) => child.parentId === c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.placement.tabs.anchor')}
            <select
              value={fields.anchorType}
              onChange={(e) => set({ anchorType: e.target.value as Anchor })}
              className={adminControl}
            >
              {ANCHORS.map((a) => (
                <option key={a} value={a}>
                  {t(`admin.placement.anchors.${a}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-semibold text-ink-700">
            {t('admin.placement.tabs.fixture')}
            <select
              value={fields.fixtureType}
              onChange={(e) => set({ fixtureType: e.target.value as Fixture })}
              className={adminControl}
            >
              {FIXTURES.map((f) => (
                <option key={f} value={f}>
                  {t(`admin.placement.fixtures.${f}`)}
                </option>
              ))}
            </select>
          </label>
          {RANGE_KEYS.map((k) => (
            <label key={k} className="space-y-1 text-xs font-semibold text-ink-700">
              {t(`admin.proxy.ranges.${k}`)}
              <input
                type="number"
                min={1}
                max={2000}
                value={fields[k]}
                onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<ProxyFields>)}
                className={adminControl}
              />
            </label>
          ))}
          <label className="space-y-1 text-xs font-semibold text-ink-700 sm:col-span-2">
            {t('admin.proxy.captureKeys')}
            <CaptureKeysSelect
              value={fields.captureKeys}
              onChange={(captureKeys) => set({ captureKeys })}
            />
          </label>
          <label className="space-y-1 text-xs font-semibold text-ink-700 sm:col-span-2">
            {t('admin.proxy.file')}
            <input
              type="file"
              accept=".glb,model/gltf-binary"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block w-full text-sm"
            />
          </label>
        </div>
        <p className="text-xs text-ink-500">{t('admin.proxy.checksHint')}</p>
        {errorText && (
          <p role="alert" className="text-sm text-danger-600">
            {errorText}
          </p>
        )}
        <div className="flex justify-end gap-2.5">
          <Button
            variant="secondary"
            className={adminButton.secondary}
            onClick={onClose}
            disabled={create.isPending}
          >
            {t('common.cancel')}
          </Button>
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              disabled={!valid}
              loading={create.isPending}
              onClick={() => file && create.mutate({ fields, file }, { onSuccess: onClose })}
            >
              {t('admin.proxy.upload')}
            </Button>
          </AdminWrite>
        </div>
      </div>
    </div>
  );
}

function CaptureKeysSelect({
  value,
  onChange,
}: {
  value: string[];
  onChange: (keys: string[]) => void;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language.startsWith('tr') ? 'tr' : 'en';
  return (
    <select
      multiple
      size={6}
      value={value}
      onChange={(event) =>
        onChange(Array.from(event.target.selectedOptions, (option) => option.value))
      }
      className={adminControl}
    >
      {LIVE_PROXY_KEYS.map((def) => (
        <option key={def.key} value={def.key}>
          {captureKeyLabel(def.key, locale)}
        </option>
      ))}
    </select>
  );
}
