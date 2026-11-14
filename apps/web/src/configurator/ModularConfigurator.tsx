import { addFreeModule, effectiveFinish, isFreeMember, modularMappingKey, type CompositionDraft } from '@keyif/scene-engine';
import { Redo2, Undo2, X } from 'lucide-react';
import { type KeyboardEvent as ReactKeyboardEvent, lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';
import {
  candidatesAt,
  chainEnds,
  composeParamOf,
  dimensionsOf,
  draftIssues,
  freeModuleDefs,
  labelOf,
  memberViews,
  orderedChain,
  placeProductId,
  priceOf,
  type ConfiguratorData,
  type EndSide,
  type FreeDirection,
} from './modular.logic';
import { modularCopy, showsHeight } from './modularCopy';
import { type ConfiguratorInit, useModularConfigurator } from './useModularConfigurator';
import { useFocusTrap } from './useFocusTrap';

const ModularPreviewCanvas = lazy(() => import('./ModularPreviewCanvas'));

export interface PlaceRequest {
  /** The `?compose=` value of the draft. */
  compose: string;
  /** The first module's product: the room chooser's `?place=`. */
  productId: string;
}

interface Props {
  data: ConfiguratorData;
  init?: ConfiguratorInit;
  /** The primary button. The draft is the configurator's own (throwaway ids): the editor places or applies it (MOD-3b). */
  onPlace: (request: PlaceRequest, draft: CompositionDraft) => void;
  /** The 3D canvas was created (the host's `ready`). */
  onReady?: () => void;
  /** The primary button's label, default "Odaya yerleştir" (the editor's reconfigure says "Uygula"). */
  placeLabel?: string;
  /** The primary action is running: the button is disabled. */
  busy?: boolean;
  /** A line under the primary button (the editor's refusal text). */
  placeNotice?: ReactNode;
  /** Whether the draft was edited since opening (the editor asks before discarding it). */
  onEditedChange?: (edited: boolean) => void;
}

const cm = (m: number) => Math.round(m * 100);
const TILE_PX_PER_M = 44;
/** MOD-7 7b: one arrow-key nudge of an ottoman, metres. */
export const FREE_NUDGE = 0.05;
const NUDGE_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [-FREE_NUDGE, 0],
  ArrowRight: [FREE_NUDGE, 0],
  ArrowUp: [0, -FREE_NUDGE],
  ArrowDown: [0, FREE_NUDGE],
};
const FREE_DIRECTIONS: FreeDirection[] = ['left', 'front', 'right'];

/** A confirmation or picker panel: a modal dialog with a focus trap. */
function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useFocusTrap<HTMLDivElement>(onClose);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-4 md:items-center">
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-xl">
        {children}
      </div>
    </div>
  );
}

const chip = (active: boolean) =>
  cn(
    'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
    active ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-ink-200 bg-white text-ink-900',
  );

/**
 * MOD-3 §2.2: the modular sofa configurator (phone first). A 3D view above (left on desktop), then preset chips, finish
 * swatches, the module strip, the issues and the total with the primary button. Every edit is an engine helper through
 * the local store; this component never computes a transform.
 */
export function ModularConfigurator({ data, init, onPlace, onReady, placeLabel, busy = false, placeNotice, onEditedChange }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language ?? 'tr';
  const store = useModularConfigurator(data, init);
  const { draft, selectedModuleItemId: selectedId, notice, pendingPreset } = store;
  const [picker, setPicker] = useState<EndSide | null>(null);
  const [lost, setLost] = useState(0);
  const [canvasLost, setCanvasLost] = useState(false);

  const defs = useMemo(() => new Map(data.rev.modules.map((m) => [m.key, m])), [data.rev]);
  const finishes = useMemo(() => new Map(data.rev.finishes.map((f) => [f.key, f])), [data.rev]);
  const order = useMemo(() => orderedChain(draft, data.rev), [draft, data.rev]);
  const view = useMemo(() => memberViews(draft, data), [draft, data]);
  const dims = useMemo(() => dimensionsOf(draft, data), [draft, data]);
  const issues = useMemo(() => draftIssues(draft, data), [draft, data]);
  const price = useMemo(() => priceOf(draft, data), [draft, data]);
  const ends = useMemo(() => chainEnds(draft, data.rev), [draft, data.rev]);
  const selected = draft.modules.find((m) => m.itemId === selectedId) ?? null;
  const compose = useMemo(() => composeParamOf(draft, data), [draft, data]);
  const blocked = issues.some((i) => i.severity === 'BLOCK') || price.unpriced > 0 || view.members.length === 0 || compose === null;
  const moduleName = (key: string) => labelOf(defs.get(key) ?? { labelTr: key }, language);
  const finishName = (key: string) => labelOf(finishes.get(key) ?? { labelTr: key }, language);
  // MOD-9c: storage systems read their own wording ("Renk (tüm raf sistemi)", …) and show W × D × H.
  const copy = modularCopy(data.system.kind);
  const withHeight = showsHeight(data.system.kind);
  const sizeText = (d: NonNullable<typeof dims>) =>
    withHeight
      ? t('configurator.summary.dimensionsHeight', { width: cm(d.width), depth: cm(d.depth), height: cm(d.height) })
      : t('configurator.summary.dimensions', { width: cm(d.width), depth: cm(d.depth) });

  // Cmd/Ctrl+Z / Shift+Z / Y: the configurator's own history.
  const { undo, redo } = store;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || (event.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if (key === 'y') {
        event.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const noticeLines: string[] = (() => {
    if (!notice) return [];
    if (notice.kind === 'partial') return [t('configurator.notice.partial', { count: notice.count })];
    if (notice.kind === 'dropped') return [t('configurator.notice.dropped', { count: notice.count })];
    if (notice.kind === 'restored')
      return [
        ...(notice.dropped ? [t('configurator.notice.dropped', { count: notice.dropped })] : []),
        ...notice.fallbacks.map((f) =>
          t('configurator.notice.fallback', { module: moduleName(f.moduleKey), requested: finishName(f.requested), used: finishName(f.used) }),
        ),
      ];
    return [t(`configurator.reasons.${notice.kind === 'refused' ? notice.reason : notice.code}`, { defaultValue: t('configurator.reasons.fallback') })];
  })();
  const edited = store.past.length > 0;
  useEffect(() => {
    onEditedChange?.(edited);
  }, [edited, onEditedChange]);
  const keysNow = order.map((m) => m.moduleKey).join('|');
  const presetActive = (chain: readonly string[]) => chain.join('|') === keysNow || [...chain].reverse().join('|') === keysNow;

  // Focus never drops to the body: after an add the new tile gets it (when the "+" that opened the picker is gone), after a
  // remove the strip does.
  const refocus = useRef<{ before: Set<string>; force?: boolean } | 'strip' | null>(null);
  const stripRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const pending = refocus.current;
    if (!pending) return;
    refocus.current = null;
    const active = document.activeElement;
    // After "Puf ekle" the button stays, but focus moves to the new ottoman's tile (its placement buttons follow it).
    const force = pending !== 'strip' && pending.force === true;
    if (!force && active && active !== document.body && active.isConnected) return;
    const added = pending === 'strip' ? undefined : draft.modules.find((m) => !pending.before.has(m.itemId));
    const tile = added ? document.querySelector<HTMLElement>(`[data-testid="tile-${added.itemId}"] button`) : null;
    (tile ?? stripRef.current)?.focus();
  }, [draft]);

  const moduleList = [...order, ...draft.modules.filter(isFreeMember)].map((m) => moduleName(m.moduleKey)).join(', ');
  const alt = dims ? t(copy('configurator.canvas.alt'), { dimensions: sizeText(dims), modules: moduleList }) : t(copy('configurator.canvas.altNoSize'), { modules: moduleList });
  const candidateLists = useMemo(
    () => ({
      start: ends.start === null ? [] : candidatesAt(draft, data, ends.start),
      end: candidatesAt(draft, data, ends.end),
    }),
    [draft, data, ends],
  );
  const candidates = picker ? candidateLists[picker] : [];
  const hasCandidates = (side: EndSide) => candidateLists[side].length > 0;

  const place = () => {
    const productId = placeProductId(draft, data);
    if (blocked || !productId || compose === null) return;
    onPlace({ compose, productId }, draft);
  };

  const addButton = (side: EndSide) =>
    hasCandidates(side) && (
      <button
        type="button"
        data-testid={`add-${side}`}
        aria-label={t(side === 'start' ? 'configurator.strip.addStart' : 'configurator.strip.addEnd')}
        onClick={() => setPicker(side)}
        className="grid size-11 shrink-0 place-items-center rounded-xl border border-dashed border-ink-300 text-lg font-semibold text-ink-700 focus-visible:outline-2 focus-visible:outline-emerald-500"
      >
        +
      </button>
    );

  // MOD-7 7b: free modules (ottomans): "Puf ekle" per free module type (disabled with the engine's reason), their own tiles.
  // MOD-9c: a revision without a free module (every STORAGE system) shows no ottoman controls at all.
  const freeDefs = useMemo(() => freeModuleDefs(data.rev), [data.rev]);
  const freeMembers = draft.modules.filter(isFreeMember);
  const freeAdds = useMemo(
    () =>
      freeDefs.map((def) => {
        const result = addFreeModule(draft, data.rev, def.key, data.mapping, () => 'dry');
        return { key: def.key, disabled: result.ok ? undefined : result.reason };
      }),
    [freeDefs, draft, data],
  );
  const selectedFree = selected && isFreeMember(selected) ? selected : null;
  const nudge = (itemId: string) => (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = NUDGE_KEYS[event.key];
    if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    store.nudgeFree(itemId, step[0], step[1]);
  };

  const renderTile = (m: CompositionDraft['modules'][number], free: boolean) => {
    const def = defs.get(m.moduleKey);
    const lastSeatHeld = !free && order.length === 1 && freeMembers.length > 0;
    const override = m.finishKey !== undefined;
    const active = m.itemId === selectedId;
    return (
      <li key={m.itemId} className={cn('flex shrink-0 items-stretch', free && 'ml-2')} data-testid={`tile-${m.itemId}`} data-free={free || undefined}>
        <button
          type="button"
          aria-pressed={active}
          aria-label={t('configurator.strip.tile', { name: moduleName(m.moduleKey), finish: finishName(effectiveFinish(draft, m)) })}
          aria-describedby={free && active ? 'free-nudge-hint' : undefined}
          onClick={() => store.select(active ? null : m.itemId)}
          onKeyDown={free ? nudge(m.itemId) : undefined}
          style={{ width: Math.max(72, Math.round((def?.footprint.w ?? 1) * TILE_PX_PER_M)), minHeight: 44 }}
          className={cn(
            'flex flex-col items-start justify-center rounded-l-xl border px-2 text-left text-xs font-semibold',
            free && 'border-dashed',
            active ? 'border-emerald-500 bg-emerald-50' : 'border-ink-200 bg-ink-50',
          )}
        >
          <span className="line-clamp-2">{moduleName(m.moduleKey)}</span>
          {override && (
            <span className="mt-1 flex items-center gap-1 font-normal text-ink-500">
              <span aria-hidden className="size-2.5 rounded-full border border-ink-300" style={{ background: finishes.get(m.finishKey!)?.colourHex ?? '#d4d4d8' }} />
              <span className="sr-only">{t('configurator.strip.overridden')}</span>
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label={t('configurator.strip.remove', { name: moduleName(m.moduleKey) })}
          disabled={!free && order.length === 1}
          // MOD-7 7b: the last seat stays while an ottoman does: say why its × is off.
          title={lastSeatHeld ? t('configurator.reasons.last-module-free') : undefined}
          aria-describedby={lastSeatHeld ? 'last-seat-reason' : undefined}
          onClick={() => {
            refocus.current = 'strip';
            store.remove(m.itemId);
          }}
          className="grid w-11 place-items-center rounded-r-xl border border-l-0 border-ink-200 bg-white disabled:text-ink-300"
        >
          <X className="size-4" aria-hidden />
        </button>
      </li>
    );
  };

  const swatchActive = (key: string) => (selected ? effectiveFinish(draft, selected) === key : draft.finishKey === key);
  const swatchEnabled = (key: string) =>
    selected
      ? data.mapping.has(modularMappingKey(selected.moduleKey, key))
      : draft.modules.some((m) => data.mapping.has(modularMappingKey(m.moduleKey, key)));

  return (
    <div data-testid="modular-configurator" className="flex h-full flex-col bg-[#f2f3ef] text-ink-950 md:flex-row">
      <section className="relative h-[55%] shrink-0 md:h-full md:w-3/5" style={{ touchAction: 'none' }}>
        <div role="img" aria-label={alt} className="size-full">
          {canvasLost ? (
            <div role="alert" data-testid="canvas-lost" className="grid size-full place-content-center justify-items-center gap-3 p-6 text-center">
              <p>{t('configurator.canvas.lost')}</p>
              <Button
                variant="secondary"
                onClick={() => {
                  setCanvasLost(false);
                  setLost((n) => n + 1);
                }}
              >
                {t('configurator.canvas.retry')}
              </Button>
            </div>
          ) : (
            <Suspense fallback={<p role="status" className="p-6 text-center">{t(copy('configurator.loading'))}</p>}>
              <ModularPreviewCanvas
                key={lost}
                members={view.members}
                rect={view.rect}
                selectedItemId={selectedId}
                onSelect={store.select}
                dimensions={dims}
                showHeight={withHeight}
                {...(onReady ? { onReady } : {})}
                onContextLost={() => setCanvasLost(true)}
              />
            </Suspense>
          )}
        </div>
      </section>

      <section className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-t-3xl bg-white p-4 pb-[calc(env(safe-area-inset-bottom)+16px)] md:rounded-none">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">{data.system.name}</h1>
          <div className="flex gap-1">
            <button type="button" aria-label={t('configurator.history.undo')} disabled={store.past.length === 0} onClick={store.undo} className="grid size-11 place-items-center rounded-xl border border-ink-200 disabled:text-ink-300">
              <Undo2 className="size-4" aria-hidden />
            </button>
            <button type="button" aria-label={t('configurator.history.redo')} disabled={store.future.length === 0} onClick={store.redo} className="grid size-11 place-items-center rounded-xl border border-ink-200 disabled:text-ink-300">
              <Redo2 className="size-4" aria-hidden />
            </button>
          </div>
        </div>

        <div role="group" aria-label={t('configurator.presets.label')} className="flex flex-wrap gap-2">
          {data.rev.presets.map((p) => (
            <button key={p.key} type="button" aria-pressed={presetActive(p.chain)} className={chip(presetActive(p.chain))} data-testid={`preset-${p.key}`} onClick={() => store.requestPreset(p.key)}>
              {labelOf(p, language)}
            </button>
          ))}
        </div>

        <div>
          <p className="mb-2 text-xs font-semibold text-ink-500">
            {selected ? t('configurator.finish.module', { name: moduleName(selected.moduleKey) }) : t(copy('configurator.finish.group'))}
          </p>
          <div role="group" aria-label={selected ? t('configurator.finish.module', { name: moduleName(selected.moduleKey) }) : t(copy('configurator.finish.group'))} className="flex flex-wrap gap-2">
            {data.rev.finishes.map((f) => (
              <button
                key={f.key}
                type="button"
                data-testid={`finish-${f.key}`}
                aria-pressed={swatchActive(f.key)}
                disabled={!swatchEnabled(f.key)}
                onClick={() => (selected ? store.setModuleFinish(selected.itemId, f.key) : store.setGroupFinish(f.key))}
                className={cn(chip(swatchActive(f.key)), 'gap-2 disabled:opacity-40')}
              >
                <span aria-hidden className="size-5 rounded-full border border-ink-200" style={{ background: f.colourHex ?? '#d4d4d8' }} />
                {labelOf(f, language)}
              </button>
            ))}
            {selected?.finishKey !== undefined && (
              <button type="button" data-testid="finish-same" className={chip(false)} onClick={() => store.setModuleFinish(selected.itemId, null)}>
                {t('configurator.finish.same')}
              </button>
            )}
          </div>
        </div>

        <div>
          <ul ref={stripRef} tabIndex={-1} aria-label={t('configurator.strip.label')} className="flex items-center gap-2 overflow-x-auto pb-1">
            <li className="contents">{addButton('start')}</li>
            {order.map((m) => renderTile(m, false))}
            <li className="contents">{addButton('end')}</li>
            {freeMembers.map((m) => renderTile(m, true))}
          </ul>
          {order.length === 1 && freeMembers.length > 0 && (
            <p id="last-seat-reason" data-testid="last-seat-reason" className="mt-1 text-xs text-ink-500">
              {t('configurator.reasons.last-module-free')}
            </p>
          )}
          {freeAdds.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {freeAdds.map((add) => {
                const name = moduleName(add.key);
                const reasonId = `free-add-reason-${add.key}`;
                return (
                  <div key={add.key} className="flex flex-col gap-1">
                    <button
                      type="button"
                      data-testid={`free-add-${add.key}`}
                      aria-label={t('configurator.free.addNamed', { name })}
                      aria-describedby={add.disabled !== undefined ? reasonId : undefined}
                      disabled={add.disabled !== undefined}
                      onClick={() => {
                        refocus.current = { before: new Set(draft.modules.map((m) => m.itemId)), force: true };
                        store.addFree(add.key);
                      }}
                      className={cn(chip(false), 'border-dashed disabled:opacity-40')}
                    >
                      {freeAdds.length > 1 ? t('configurator.free.addNamed', { name }) : t('configurator.free.add')}
                    </button>
                    {add.disabled !== undefined && (
                      <span id={reasonId} data-testid={`free-add-reason-${add.key}`} className="text-xs text-ink-500">
                        {t(`configurator.reasons.${add.disabled}`, { defaultValue: t('configurator.reasons.fallback') })}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {selectedFree && (
            <div role="group" aria-label={t('configurator.free.placement')} data-testid="free-placement" className="mt-2 flex flex-wrap items-center gap-2">
              {FREE_DIRECTIONS.map((direction) => (
                <button
                  key={direction}
                  type="button"
                  data-testid={`free-${direction}`}
                  onClick={() => store.moveFree(selectedFree.itemId, direction)}
                  className={chip(false)}
                >
                  {t(`configurator.free.${direction}`)}
                </button>
              ))}
              <span id="free-nudge-hint" className="text-xs text-ink-500">
                {t('configurator.free.nudgeHint')}
              </span>
            </div>
          )}
        </div>

        <div aria-live="polite" className="space-y-1 text-sm" data-testid="messages">
          {noticeLines.length > 0 && (
            <div data-testid="notice" className="space-y-1 rounded-lg bg-amber-50 px-3 py-2 text-amber-800">
              {noticeLines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          )}
          {compose === null && <p data-testid="compose-unavailable" className="text-danger-600">{t('configurator.reasons.compose-unavailable')}</p>}
          {issues.map((issue) => (
            <p key={`${issue.code}-${issue.itemIds.join(',')}`} data-severity={issue.severity} className={issue.severity === 'BLOCK' ? 'text-danger-600' : 'text-amber-700'}>
              {t(`editor.issues.${issue.code}`, { defaultValue: issue.message })}
            </p>
          ))}
        </div>

        <div className="space-y-3 border-t border-ink-100 pt-3">
          <div aria-live="polite" className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="text-xl font-semibold" data-testid="total">
              <span className="sr-only">{t('configurator.summary.total')}: </span>
              {formatPrice(price.total)}
            </p>
            <p className="text-xs text-ink-500">
              <span data-testid="module-count">{t('configurator.summary.modules', { count: draft.modules.length })}</span>
              {dims && (
                <>
                  {' · '}
                  <span data-testid="dimensions">{sizeText(dims)}</span>
                  {dims.legs.length > 1 && (
                    <>
                      {' · '}
                      <span data-testid="legs">{t('configurator.summary.legs', { legs: dims.legs.map(cm).join(' + ') })}</span>
                    </>
                  )}
                </>
              )}
            </p>
            {price.unpriced > 0 && <p className="w-full text-xs text-danger-600">{t('configurator.summary.unpriced', { count: price.unpriced })}</p>}
          </div>
          <Button block data-testid="place" disabled={blocked || busy} aria-describedby={blocked ? 'place-hint' : undefined} onClick={place}>
            {placeLabel ?? t('configurator.place.button')}
          </Button>
          {placeNotice && (
            <p role="alert" data-testid="place-notice" className="text-sm text-danger-600">
              {placeNotice}
            </p>
          )}
          {blocked && (
            <p id="place-hint" className="text-xs text-ink-500">
              {t('configurator.place.blocked')}
            </p>
          )}
        </div>
      </section>

      {picker && (
        <Dialog label={t('configurator.strip.pickerTitle')} onClose={() => setPicker(null)}>
          <h2 className="mb-2 text-base font-semibold">{t('configurator.strip.pickerTitle')}</h2>
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
            {candidates.map((c) => (
              <li key={c.moduleKey}>
                <button
                  type="button"
                  disabled={c.disabled !== undefined}
                  data-testid={`candidate-${c.moduleKey}`}
                  onClick={() => {
                    refocus.current = { before: new Set(draft.modules.map((m) => m.itemId)) };
                    store.append(picker === 'start' ? ends.start! : ends.end, c.moduleKey);
                    setPicker(null);
                  }}
                  className="min-h-11 w-full rounded-xl border border-ink-200 px-3 text-left text-sm font-semibold disabled:text-ink-400"
                >
                  {moduleName(c.moduleKey)}
                  {c.disabled !== undefined && (
                    <span className="block text-xs font-normal">{t(`configurator.reasons.${c.disabled}`, { defaultValue: t('configurator.reasons.fallback') })}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" block className="mt-2" onClick={() => setPicker(null)}>
            {t('configurator.strip.close')}
          </Button>
        </Dialog>
      )}

      {pendingPreset && (
        <Dialog label={t('configurator.presets.confirmTitle')} onClose={store.cancelPreset}>
          <h2 className="text-base font-semibold">{t('configurator.presets.confirmTitle')}</h2>
          <p className="mt-1 text-sm text-ink-700">{t('configurator.presets.confirmBody')}</p>
          <div className="mt-4 flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={store.cancelPreset}>
              {t('configurator.presets.cancel')}
            </Button>
            <Button className="flex-1" data-testid="preset-confirm" onClick={store.confirmPreset}>
              {t('configurator.presets.confirm')}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
