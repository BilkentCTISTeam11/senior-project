import { type Dispatch, type SetStateAction, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { isApiError } from '../../api/client';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { cn } from '../../lib/cn';
import { AdminCard } from '../components/AdminCard';
import { AdminWrite } from '../components/AdminWrite';
import { EmptyState } from '../components/StateViews';
import { type ModularCandidate, type ModularSystemDetail, useModularCandidates, usePutModularMapping } from '../modular.api';
import {
  type ChangeSet,
  type MappingChange,
  asFormDraft,
  buildMappingPut,
  changeKey,
  editChange,
  footprintDelta,
  markCells,
  rebaseChanges,
  reasonText,
  serverMappingOf,
} from '../modular.logic';
import { adminButton, adminControl } from '../styles';
import { ModularError } from './ModularError';

const linkAction = 'inline-flex h-11 items-center text-xs font-semibold text-copper-600 hover:underline disabled:text-ink-300 disabled:no-underline';
const key = (moduleKey: string, finishKey: string) => `${moduleKey}|${finishKey}`;

/** What a pending `set` shows in its cell (the picked candidate and variant). */
export interface PickedInfo {
  name: string;
  thumbnailUrl: string | null;
  price: number;
  width: number;
  depth: number;
  variantName: string | null;
}

interface Shown extends PickedInfo {
  pending: boolean;
}

/** MOD-2 §4 Eşleme: module × finish grid, a cell picker and a change set that saves only what changed. */
export interface MappingEditState {
  pending: ChangeSet;
  setPending: Dispatch<SetStateAction<ChangeSet>>;
  info: Map<string, PickedInfo>;
  setInfo: Dispatch<SetStateAction<Map<string, PickedInfo>>>;
}

/** The pending change set lives in the page (it must survive a tab switch); this is its initial value and setters. */
export function MappingTab({ system, edits }: { system: ModularSystemDetail; edits: MappingEditState }) {
  const { t } = useTranslation();
  const save = usePutModularMapping(system.id);
  const payload = useMemo(() => asFormDraft(system.currentRevision?.payload), [system.currentRevision]);
  const server = useMemo(() => serverMappingOf(system.mapping), [system.mapping]);
  const rows = useMemo(() => new Map(system.mapping.map((r) => [key(r.moduleKey, r.finishKey), r])), [system.mapping]);
  const validKeys = useMemo(() => new Set((payload?.modules ?? []).flatMap((m) => (payload?.finishes ?? []).map((f) => key(m.key, f.key)))), [payload]);
  const { pending, setPending, info, setInfo } = edits;
  const [markers, setMarkers] = useState<Map<string, { reason: string; dw?: number; dd?: number }>>(new Map());
  const [banner, setBanner] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [picking, setPicking] = useState<{ moduleKey: string; finishKey: string } | null>(null);

  // After a reload (409 or a save) the pending changes are rebased on the server state: gone keys and no-ops drop out.
  const effective = useMemo(() => rebaseChanges(pending, server, validKeys), [pending, server, validKeys]);

  const edit = (change: MappingChange, picked?: PickedInfo) => {
    const k = changeKey(change);
    setPending((p) => editChange(rebaseChanges(p, server, validKeys), server, change));
    if (picked) setInfo((m) => new Map(m).set(k, picked));
    setMarkers((m) => {
      const next = new Map(m);
      next.delete(k);
      return next;
    });
    setBanner([]);
    setError(null);
  };

  const shownAt = (moduleKey: string, finishKey: string): { shown: Shown | null; removing: boolean } => {
    const k = key(moduleKey, finishKey);
    const change = effective.get(k);
    if (change?.kind === 'remove') return { shown: null, removing: true };
    if (change?.kind === 'set') {
      const picked = info.get(k);
      return { shown: picked ? { ...picked, pending: true } : null, removing: false };
    }
    const row = rows.get(k);
    return {
      shown: row ? { name: row.product.name, thumbnailUrl: row.product.thumbnailUrl, price: row.product.price, width: row.product.width, depth: row.product.depth, variantName: row.variant?.name ?? null, pending: false } : null,
      removing: false,
    };
  };

  const onSave = () => {
    const body = buildMappingPut(effective, system.contentVersion);
    save.mutate(body, {
      onSuccess: () => {
        setPending(new Map());
        setInfo(new Map());
        setMarkers(new Map());
        setBanner([]);
        setError(null);
      },
      onError: (e) => {
        setError(e);
        setMarkers(new Map());
        setBanner([]);
        if (isApiError(e) && e.code === 'MODULAR_MAPPING_INVALID') {
          const entries = typeof e.details === 'object' && e.details !== null ? (e.details as { entries?: unknown }).entries : [];
          const { cells, banner: rest } = markCells(body.set, Array.isArray(entries) ? (entries as { index?: number; reason: string }[]) : []);
          setMarkers(cells);
          setBanner(rest);
        }
      },
    });
  };

  if (!payload || !system.currentRevision) {
    return (
      <AdminCard>
        <EmptyState title={t('admin.modular.mapping.noRevision')} hint={t('admin.modular.mapping.noRevisionHint')} />
      </AdminCard>
    );
  }

  const retired = system.mapping.filter((r) => !validKeys.has(key(r.moduleKey, r.finishKey)));
  const count = effective.size;

  return (
    <div className="space-y-6">
      <AdminCard title={t('admin.modular.mapping.title')} subtitle={t('admin.modular.mapping.hint')}>
        <div className="overflow-x-auto">
          <table className="min-w-full border-separate border-spacing-0 text-left text-[13px]" aria-label={t('admin.modular.mapping.title')}>
            <thead>
              <tr className="text-[11px] font-semibold uppercase text-ink-500">
                <th scope="col" className="sticky left-0 z-10 h-[42px] bg-ink-100 px-3">
                  {t('admin.modular.mapping.module')}
                </th>
                {payload.finishes.map((f, i) => (
                  <th key={f.key} scope="col" className="h-[42px] min-w-[190px] bg-ink-100 px-3">
                    {f.labelTr}
                    {i === 0 && <span className="ml-1.5 normal-case text-copper-600">({t('admin.modular.modules.default')})</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {payload.modules.map((m) => (
                <tr key={m.key} className="[&>td]:border-b [&>td]:border-ink-200">
                  <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-3 align-top">
                    <span className="block font-semibold text-ink-950">{m.labelTr}</span>
                    <span className="block font-mono text-[11px] text-ink-500">
                      {m.key} · {mToCmText(m.footprint.w)}×{mToCmText(m.footprint.d)} cm
                    </span>
                  </th>
                  {payload.finishes.map((f) => {
                    const k = key(m.key, f.key);
                    const { shown, removing } = shownAt(m.key, f.key);
                    const marker = markers.get(k);
                    const delta = shown ? footprintDelta(shown, m.footprint) : null;
                    return (
                      <td key={f.key} data-cell={k} className={cn('min-w-[190px] px-3 py-3 align-top', marker && 'bg-[#fde6e3]')}>
                        {shown ? (
                          <div className="flex gap-2">
                            {shown.thumbnailUrl ? <img src={shown.thumbnailUrl} alt="" className="size-10 shrink-0 rounded-md object-cover" /> : <div className="size-10 shrink-0 rounded-md bg-ink-100" aria-hidden />}
                            <div className="min-w-0 space-y-0.5">
                              <p className="truncate font-semibold text-ink-950" title={shown.name}>
                                {shown.name}
                                {shown.variantName && <span className="font-normal text-ink-500"> · {shown.variantName}</span>}
                              </p>
                              <p className="text-ink-500">{formatPrice(shown.price)}</p>
                              {delta && (
                                <p data-delta className={cn('text-[12px] font-semibold', delta.ok ? 'text-[#1a8552]' : 'text-danger-600')}>
                                  Δ {signed(delta.dw)} / {signed(delta.dd)} cm
                                </p>
                              )}
                              {shown.pending && <p className="text-[11px] font-semibold text-[#b86e14]">{t('admin.modular.mapping.pendingSet')}</p>}
                            </div>
                          </div>
                        ) : (
                          <p className={cn('text-ink-500', removing && 'line-through')}>{removing ? t('admin.modular.mapping.pendingRemove') : '—'}</p>
                        )}
                        {marker && (
                          <p role="alert" className="mt-1 text-xs font-semibold text-danger-600">
                            {reasonText(t, marker.reason, marker.dw === undefined ? {} : { where: ` (Δ ${signed(marker.dw)} / ${signed(marker.dd ?? 0)} cm)` })}
                          </p>
                        )}
                        <AdminWrite>
                          <div className="mt-1.5 flex flex-wrap gap-3">
                            <button type="button" className={linkAction} onClick={() => setPicking({ moduleKey: m.key, finishKey: f.key })}>
                              {shown ? t('admin.modular.mapping.change') : t('admin.modular.mapping.pick')}
                            </button>
                            {(shown || removing) && (
                              <button
                                type="button"
                                className={linkAction}
                                onClick={() => edit(removing ? ({ kind: 'set', moduleKey: m.key, finishKey: f.key, productId: server.get(k)!.productId, variantId: server.get(k)!.variantId } as MappingChange) : { kind: 'remove', moduleKey: m.key, finishKey: f.key })}
                              >
                                {removing ? t('admin.modular.mapping.undo') : t('admin.modular.mapping.remove')}
                              </button>
                            )}
                          </div>
                        </AdminWrite>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </AdminCard>

      {retired.length > 0 && (
        <AdminCard title={t('admin.modular.mapping.retiredTitle')} subtitle={t('admin.modular.mapping.retiredHint')}>
          <ul className="space-y-2">
            {retired.map((r) => {
              const removing = effective.get(key(r.moduleKey, r.finishKey))?.kind === 'remove';
              return (
                <li key={key(r.moduleKey, r.finishKey)} data-retired={key(r.moduleKey, r.finishKey)} className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="rounded-full bg-ink-100 px-2.5 py-1 text-[11px] font-semibold text-ink-700">{t('admin.modular.mapping.retiredBadge')}</span>
                  <span className="font-mono text-xs">
                    {r.moduleKey} × {r.finishKey}
                  </span>
                  <span className={cn('text-ink-700', removing && 'line-through')}>{r.product.name}</span>
                  <AdminWrite>
                    <button
                      type="button"
                      className={linkAction}
                      onClick={() => edit(removing ? { kind: 'set', moduleKey: r.moduleKey, finishKey: r.finishKey, productId: r.productId, variantId: r.variantId } : { kind: 'remove', moduleKey: r.moduleKey, finishKey: r.finishKey })}
                    >
                      {removing ? t('admin.modular.mapping.undo') : t('admin.modular.mapping.remove')}
                    </button>
                  </AdminWrite>
                </li>
              );
            })}
          </ul>
        </AdminCard>
      )}

      {banner.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-danger-600" aria-label={t('admin.modular.mapping.banner')}>
          {banner.map((r, i) => (
            <li key={`${r}-${i}`}>{reasonText(t, r)}</li>
          ))}
        </ul>
      )}
      {error !== null && <ModularError error={error} hideReasons />}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <p className="text-[13px] text-ink-500" data-testid="pending-count">
          {t('admin.modular.mapping.pendingCount', { count })}
        </p>
        <AdminWrite>
          <Button variant="primary" className={adminButton.primary} disabled={count === 0} loading={save.isPending} onClick={onSave}>
            {t('admin.modular.mapping.save')}
          </Button>
        </AdminWrite>
      </div>

      {picking && (
        <CandidatePicker
          system={system}
          target={picking}
          onClose={() => setPicking(null)}
          onPick={(candidate, variantId) => {
            edit(
              { kind: 'set', moduleKey: picking.moduleKey, finishKey: picking.finishKey, productId: candidate.id, variantId },
              { name: candidate.name, thumbnailUrl: candidate.thumbnailUrl, price: candidate.price, width: candidate.width, depth: candidate.depth, variantName: candidate.variants.find((v) => v.id === variantId)?.name ?? null },
            );
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}

const mToCmText = (m: number) => String(Math.round(m * 1e4) / 100);
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function CandidatePicker({
  system,
  target,
  onClose,
  onPick,
}: {
  system: ModularSystemDetail;
  target: { moduleKey: string; finishKey: string };
  onClose: () => void;
  onPick: (candidate: ModularCandidate, variantId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const debounced = useDebouncedValue(q.trim().slice(0, 100), 250);
  const list = useModularCandidates(system.id, debounced, page);
  const [variants, setVariants] = useState<Record<string, string>>({});
  const module = asFormDraft(system.currentRevision?.payload)?.modules.find((m) => m.key === target.moduleKey);
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // Focus starts in the search field, Tab stays inside the dialog, and focus returns to the opener on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    search.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return closeRef.current();
      if (e.key !== 'Tab' || !dialog.current) return;
      const items = [...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const at = document.activeElement;
      if (e.shiftKey && (at === first || !dialog.current.contains(at))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !dialog.current.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus();
    };
  }, []);
  const data = list.data;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={t('admin.modular.mapping.pickerTitle')} className="flex max-h-[90vh] w-full max-w-[720px] flex-col gap-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl">
        <h2 className="text-[17px] font-semibold text-ink-950">{t('admin.modular.mapping.pickerTitle')}</h2>
        <p className="text-[13px] text-ink-500">{t('admin.modular.mapping.pickerFor', { module: target.moduleKey, finish: target.finishKey, w: module ? mToCmText(module.footprint.w) : '?', d: module ? mToCmText(module.footprint.d) : '?' })}</p>
        <input
          ref={search}
          className={adminControl}
          aria-label={t('admin.modular.mapping.search')}
          placeholder={t('admin.modular.mapping.search')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <div className="min-h-[120px] flex-1 overflow-y-auto">
          {list.isPending ? (
            <p className="text-ink-500" role="status">
              {t('common.loading')}
            </p>
          ) : list.isError ? (
            <ModularError error={list.error} />
          ) : data && data.items.length === 0 ? (
            <p className="text-ink-500">{t('admin.modular.mapping.noResults')}</p>
          ) : (
            <ul className="space-y-2">
              {data?.items.map((c) => {
                const delta = module ? footprintDelta(c, module.footprint) : null;
                const variantId = variants[c.id] ?? (c.variants.length > 0 ? c.variants[0]!.id : '');
                return (
                  <li key={c.id} data-candidate={c.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 p-2.5">
                    {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" className="size-12 rounded-md object-cover" /> : <div className="size-12 rounded-md bg-ink-100" aria-hidden />}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="truncate text-sm font-semibold text-ink-950">{c.name}</p>
                      <p className="text-xs text-ink-500">
                        {mToCmText(c.width)} × {mToCmText(c.depth)} cm · {formatPrice(c.price)}
                      </p>
                      {delta && (
                        <p className={cn('text-xs font-semibold', delta.ok ? 'text-[#1a8552]' : 'text-danger-600')}>
                          Δ {signed(delta.dw)} / {signed(delta.dd)} cm {delta.ok ? '' : `· ${t('admin.modular.mapping.wrongFootprint')}`}
                        </p>
                      )}
                      {c.mappedAt && (
                        <p className="text-xs text-[#b86e14]">{t('admin.modular.mapping.mappedAt', { module: c.mappedAt.moduleKey, finish: c.mappedAt.finishKey })}</p>
                      )}
                    </div>
                    {c.variants.length > 0 && (
                      <select className={cn(adminControl, 'h-9 w-[150px] text-[13px]')} aria-label={t('admin.modular.mapping.variant')} value={variantId} onChange={(e) => setVariants((v) => ({ ...v, [c.id]: e.target.value }))}>
                        {c.variants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                            {v.available ? '' : ` (${t('admin.modular.mapping.unavailable')})`}
                          </option>
                        ))}
                      </select>
                    )}
                    <Button variant="secondary" className={cn(adminButton.secondary, 'h-11')} onClick={() => onPick(c, variantId || null)}>
                      {t('admin.modular.mapping.select')}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-ink-500">
            <button type="button" className={linkAction} disabled={page <= 1} onClick={() => setPage(page - 1)}>
              {t('common.previous')}
            </button>
            {data && (
              <span>
                {page} / {Math.max(1, Math.ceil(data.total / data.pageSize))}
              </span>
            )}
            <button type="button" className={linkAction} disabled={!data || page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>
              {t('admin.modular.mapping.next')}
            </button>
          </div>
          <Button variant="secondary" className={adminButton.secondary} onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
