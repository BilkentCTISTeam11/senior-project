import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { compositionFreeModules, compositionFromChain, compositionToChain, withFreeModules, type CompositionDraft } from '@keyif/scene-engine';
import { encodeComposeDraft } from '@keyif/scene-schema';
import { Button } from '../../components/ui/Button';
import { fetchModularById, fetchModularByProduct, fetchModularBySlug, type ModularPublicView } from '../../configurator/modular.api';
import { buildConfiguratorData, counterIds, restoreDraft, targetOf, type ConfiguratorData } from '../../configurator/modular.logic';
import { modularCopy } from '../../configurator/modularCopy';
import { ModularConfigurator } from '../../configurator/ModularConfigurator';
import type { ConfiguratorInit } from '../../configurator/useModularConfigurator';
import { useFocusTrap } from '../../configurator/useFocusTrap';
import { fetchProductsBatch, type EditorProduct } from '../editor.api';
import { type ModularSheetRequest, useEditorStore } from '../editor.store';
import { groupAccess } from '../modularEditing';

/** System slugs seen in this tab, by system id: a `?compose=` draft names the system by id, the public read by slug. */
const slugById = new Map<string, string>();
export const rememberModularSlug = (system: { id: string; slug: string }) => slugById.set(system.id, system.slug);

/** The system a group's products belong to: the first of its members' products that still reads as a public ACTIVE system. */
async function fetchGroupSystem(productIds: readonly string[], signal: AbortSignal): Promise<ModularPublicView> {
  let last: unknown = new Error('no product');
  for (const id of productIds.slice(0, 3)) {
    try {
      return await fetchModularByProduct(id, signal);
    } catch (error) {
      last = error;
    }
  }
  throw last;
}

/** A small confirmation inside the sheet: focus starts inside, Tab wraps, Escape cancels. */
function SheetConfirm({
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  onCancel,
  testId,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId: string;
}) {
  const ref = useFocusTrap<HTMLDivElement>(onCancel);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/40 p-4">
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid={testId} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="my-3 text-sm text-ink-700">{body}</p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="secondary" data-testid={`${testId}-cancel`} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} data-testid={`${testId}-confirm`} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface Source {
  data: ConfiguratorData;
  init: ConfiguratorInit;
}

/**
 * MOD-3 §3.4: the configurator sheet of the editor. While it is open `EditorShell` does not mount the Viewport, so the
 * configurator canvas holds the only WebGL context. New mode places the draft as a new group (`addComposition`); reconfigure
 * mode applies it to the stored group (`applyReconfigure`, asking first when guests would go). Escape or the close button
 * leaves, after a discard confirmation when the draft was edited. Rendered only while `features.modular` is on.
 */
export function ModularSheet({ request }: { request: ModularSheetRequest }) {
  const { t } = useTranslation();
  const closeSheet = useEditorStore((s) => s.closeModularSheet);
  const [edited, setEdited] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [guests, setGuests] = useState<{ count: number; draft: CompositionDraft; products: EditorProduct[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const scene = useEditorStore((s) => s.scene);
  const catalog = useEditorStore((s) => s.modularCatalog);
  const group = useMemo(() => {
    if (request.mode !== 'reconfigure' || !scene) return null;
    const comp = scene.compositions?.find((c) => c.id === request.compositionId);
    if (!comp) return null;
    const productIds = comp.modules.map((m) => scene.items.find((i) => i.id === m.itemId)?.productId).filter((id): id is string => Boolean(id));
    const access = groupAccess(scene, catalog, comp, { enabled: true });
    return { comp, rev: access.rev, kind: access.entry?.kind, productIds };
  }, [request, scene, catalog]);

  // New mode names its system by slug (known) or by the draft's system id (`?compose=`): the by-slug read, else the by-id read.
  // Fixed at mount: remembering the slug of a by-id read must not switch the query to the slug read.
  const [{ slug, systemId }] = useState(() => {
    const known = request.mode === 'new' ? (request.systemSlug ?? (request.draft ? (slugById.get(request.draft.s) ?? null) : null)) : null;
    return { slug: known, systemId: request.mode === 'new' && known === null ? (request.draft?.s ?? null) : null };
  });
  const productKey = group?.productIds.join(',') ?? '';
  const query = useQuery({
    queryKey: request.mode === 'new' ? (slug !== null ? ['modular-configurator', slug] : ['modular-configurator-id', systemId]) : ['modular-configurator-group', group?.comp.id, productKey],
    queryFn: ({ signal }) => (request.mode === 'new' ? (slug !== null ? fetchModularBySlug(slug, signal) : fetchModularById(systemId!, signal)) : fetchGroupSystem(group!.productIds, signal)),
    enabled: request.mode === 'new' ? slug !== null || systemId !== null : group !== null,
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (query.data) rememberModularSlug(query.data.system);
  }, [query.data]);

  const source = useMemo((): Source | { error: string } | null => {
    if (!query.data) return null;
    const data = buildConfiguratorData(query.data);
    if (!data) return { error: 'editor.modular.sheetUnavailable' };
    const ids = counterIds();
    if (request.mode === 'new') {
      if (!request.draft) return { data, init: request.initialFinish ? { finish: request.initialFinish } : {} };
      const restored = restoreDraft(data, encodeComposeDraft(request.draft), ids);
      if (!restored.ok) return { data, init: { notice: { kind: 'info', code: restored.reason } } };
      return {
        data,
        init: {
          draft: restored.comp,
          ...(restored.dropped || restored.fallbacks.length ? { notice: { kind: 'restored' as const, dropped: restored.dropped, fallbacks: restored.fallbacks } } : {}),
        },
      };
    }
    if (!group?.rev || data.system.id !== group.comp.systemId) return { error: 'editor.modular.sheetUnavailable' };
    const chain = compositionToChain(group.comp, group.rev);
    // MOD-7 7b: the free members (ottomans) are not in the chain; they are added back where they stood relative to the sofa.
    const free = compositionFreeModules(group.comp, group.rev);
    const built = chain && free ? compositionFromChain(data.rev, chain, group.comp.finishKey, data.mapping, ids) : null;
    const withFree = built?.ok ? withFreeModules(built.comp, data.rev, free!, data.mapping, ids) : null;
    if (!built?.ok || !withFree) return { error: 'editor.modular.layoutFailed' };
    const dropped = built.dropped.length + withFree.dropped.length;
    const fallbacks = [...built.fallbacks, ...withFree.fallbacks];
    return {
      data,
      init: {
        draft: withFree.comp,
        ...(dropped || fallbacks.length ? { notice: { kind: 'restored' as const, dropped, fallbacks } } : {}),
      },
    };
  }, [query.data, request, group]);

  // MOD-9c: a storage system's sheet reads "Raf sistemi yapılandırıcı" (the read's kind, else the placed group's).
  const copy = modularCopy(query.data?.system.kind ?? group?.kind);

  const requestClose = useCallback(() => {
    if (edited) setConfirmDiscard(true);
    else closeSheet();
  }, [edited, closeSheet]);
  const trap = useFocusTrap<HTMLDivElement>(requestClose);
  // A click on the canvas leaves focus on the body, outside the trap: Escape must still close the sheet. Escapes handled inside
  // (the trap, a nested dialog) stop propagating, so this only sees the rest; an open nested dialog keeps its own Escape.
  const closeRef = useRef(requestClose);
  useEffect(() => {
    closeRef.current = requestClose;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelectorAll('[role="dialog"][aria-modal="true"]').length > 1) return;
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const failure = (reason: string): string => {
    const store = useEditorStore.getState();
    const key = store.placementNotice ?? (reason.startsWith('editor.') ? reason : null);
    store.clearPlacementNotice();
    if (reason === 'LIMIT_UNKNOWN') return t('editor.modular.planLoading');
    return key ? t(copy(key)) : t(copy('editor.modular.failed'));
  };

  const finish = async (draft: CompositionDraft, data: ConfiguratorData, options: { confirmGuests?: boolean; products?: EditorProduct[] } = {}) => {
    setBusy(true);
    setRefusal(null);
    try {
      const products =
        options.products ??
        (await fetchProductsBatch(draft.modules.map((m) => targetOf(draft, m, data)?.product.id).filter((id): id is string => Boolean(id))));
      if (!alive.current) return;
      const store = useEditorStore.getState();
      const result =
        request.mode === 'new'
          ? store.addComposition(draft, { systemId: data.system.id, rev: data.system.currentRev, entry: data.catalog.get(data.system.id)!, products })
          : store.applyReconfigure(request.compositionId, draft, { products, ...(options.confirmGuests ? { confirmGuests: true } : {}) });
      if (result.ok) closeSheet();
      else if (result.reason === 'CONFIRM_GUESTS') setGuests({ count: result.guests ?? 0, draft, products });
      else setRefusal(failure(result.reason));
    } catch {
      if (alive.current) setRefusal(t('common.error'));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const reconfigure = request.mode === 'reconfigure';
  let body: ReactNode;
  if (source && 'error' in source) body = <Status role="alert" testId="modular-sheet-error">{t(copy(source.error))}</Status>;
  else if (source)
    body = (
      <ModularConfigurator
        data={source.data}
        init={source.init}
        busy={busy}
        placeLabel={reconfigure ? t('editor.modular.apply') : undefined}
        placeNotice={refusal}
        onEditedChange={setEdited}
        onPlace={(_request, draft) => void finish(draft, source.data)}
      />
    );
  else if (query.isError || (request.mode === 'new' && slug === null && systemId === null) || (reconfigure && group === null))
    body = <Status role="alert" testId="modular-sheet-error">{t(request.mode === 'new' && slug === null && systemId === null ? 'editor.modular.composeUnresolved' : copy('editor.modular.sheetUnavailable'))}</Status>;
  else body = <Status role="status" testId="modular-sheet-loading">{t(copy('configurator.loading'))}</Status>;

  return (
    <div ref={trap} role="dialog" aria-modal="true" aria-label={t(copy('editor.modular.sheetTitle'))} tabIndex={-1} data-testid="modular-sheet" data-mode={request.mode} className="fixed inset-0 z-40 bg-[#f2f3ef]">
      <button
        type="button"
        aria-label={t('editor.modular.close')}
        data-testid="modular-sheet-close"
        onClick={requestClose}
        className="absolute left-3 top-3 z-10 grid size-11 place-items-center rounded-full bg-white/90 text-ink-950 shadow-md focus-visible:outline-2 focus-visible:outline-emerald-500"
      >
        <X className="size-5" aria-hidden />
      </button>
      {body}
      {confirmDiscard && (
        <SheetConfirm
          testId="modular-discard"
          danger
          title={t('editor.modular.discardTitle')}
          body={t('editor.modular.discardBody')}
          cancelLabel={t('editor.modular.discardKeep')}
          confirmLabel={t('editor.modular.discard')}
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={closeSheet}
        />
      )}
      {guests && source && !('error' in source) && (
        <SheetConfirm
          testId="modular-guests"
          danger
          title={t('editor.modular.guestsTitle')}
          body={t('editor.modular.guestsBody', { count: guests.count })}
          cancelLabel={t('common.cancel')}
          confirmLabel={t('editor.modular.apply')}
          onCancel={() => setGuests(null)}
          onConfirm={() => {
            const pending = guests;
            setGuests(null);
            void finish(pending.draft, source.data, { confirmGuests: true, products: pending.products });
          }}
        />
      )}
    </div>
  );
}

function Status({ role, testId, children }: { role: 'alert' | 'status'; testId: string; children: ReactNode }) {
  return (
    <p role={role} data-testid={testId} className="grid h-full place-content-center p-6 text-center text-sm">
      {children}
    </p>
  );
}
