/**
 * CV3-05a5b (spec §3.2) — the option picker: one stacked, modal `Sheet` per kind (Kapak, Kulp, Gövde, Tezgâh) with a
 * scope control (whole kitchen / this run / this module), the scope total ("tahmini", KDV dahil) and a grid of swatch
 * cards with the price difference against the current choice. A tap applies at once through the existing store action
 * (one undo step) and keeps the picker open. The cards are radios of a radiogroup with one Tab stop; the arrows move
 * focus by the column count the grid really has (`ResizeObserver`), Enter / Space choose. Prices come from the frozen
 * scene, so a run drag never re-prices (spec §7).
 */
import { Check } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { RENODA_REFERENCE_CARD_V1 } from '@keyif/scene-schema';
import { formatPrice } from '../catalog/catalog.api';
import { IndicativeBadge } from '../components/catalog/IndicativeBadge';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { kitchenRefusalText, type RunActionResult } from './kitchen';
import { ChipRadios, PRESS, PRESS_DARK } from './KitchenControls';
import { baselineOf, countedPrice, lineOptionsFor, optionDeltas, runScopeOf, scopesOf, type KitchenPickerTarget, type PickerScope } from './kitchenPickerData';
import { DELTA_STEP_TRY, TOTAL_STEP_TRY, displayTry, scopedTotal } from './kitchenPrice';
import { OptionSwatch } from './KitchenSwatch';
import { Sheet } from './sheets/Sheet';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';

/** The grid is `repeat(auto-fill, minmax(CARD_MIN, 1fr))` with `GAP`; the arrows use the same arithmetic. */
export const CARD_MIN_PX = 96;
export const GRID_GAP_PX = 8;
export const ANNOUNCE_DEBOUNCE_MS = 400;

export const columnsFor = (width: number) => Math.max(1, Math.floor((width + GRID_GAP_PX) / (CARD_MIN_PX + GRID_GAP_PX)));

/** "+₺1.200" / "Dahil" / "−₺300" for a delta in kuruş excluding KDV (display rounding and KDV only here). */
export function deltaText(t: (k: string, o?: Record<string, string>) => string, kurus: number): string {
  const lira = displayTry(kurus, DELTA_STEP_TRY);
  if (lira === 0) return t('editor.kitchen.picker.delta.included');
  return t(lira > 0 ? 'editor.kitchen.picker.delta.plus' : 'editor.kitchen.picker.delta.minus', { price: formatPrice(Math.abs(lira)) });
}

interface Card {
  /** The option id, or `__run` ("Diziyle aynı"). */
  key: string;
  /** The id applied. */
  id: string;
  label: string;
  colourHex?: string;
  delta: number | null | undefined;
  checked: boolean;
  disabled: boolean;
}

export function KitchenOptionPicker({ target }: { target: KitchenPickerTarget }) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const customFurnitureBaseline = useEditorStore((s) => s.customFurnitureBaseline);
  const lineId = useEditorStore((s) => s.kitchenCatalog.lineId);
  const draft = useEditorStore((s) => s.kitchenDraft);
  const moduleGone = useEditorStore((s) => !!target.moduleId && !s.scene?.items.some((i) => i.id === target.moduleId));
  const close = () => useEditorStore.getState().openKitchenPicker(null);
  useEffect(() => {
    if (moduleGone) useEditorStore.getState().openKitchenPicker(null);
  }, [moduleGone]);

  const scopes = useMemo(() => scopesOf(target), [target]);
  const [chosenScope, setChosenScope] = useState<PickerScope>(target.scope);
  const scope = useMemo<PickerScope>(() => (scopes.includes(chosenScope) ? chosenScope : (scopes[0] ?? 'kitchen')), [scopes, chosenScope]);
  const priced = !target.draft && !!scene;
  const kind = target.kind;
  const kindName = t(`editor.kitchen.picker.title.${kind}`);
  const options = useMemo(() => lineOptionsFor(templates, scene, target, lineId), [templates, scene, target, lineId]);
  const visible = useMemo(() => (options?.[kind] ?? []).filter((o) => !o.hidden), [options, kind]);
  const label = (o: { labelTr: string; labelEn: string }) => (i18n.language.startsWith('tr') ? o.labelTr : o.labelEn);

  const priceState = useMemo(() => ({ room, products, templates, customFurnitureBaseline }), [room, products, templates, customFurnitureBaseline]);
  const baseline = useMemo(
    () => (target.draft || !scene ? { value: draft?.look?.[kind], mixed: false } : baselineOf(scene, templates, target, scope)),
    [target, scene, templates, scope, draft, kind],
  );
  const same = useMemo(
    () => (scope === 'module' && scene && target.runId ? baselineOf(scene, templates, target, 'run').value : undefined),
    [scope, scene, templates, target],
  );
  const deltas = useMemo(
    () => (priced && options ? optionDeltas(priceState, scene!, target, scope, options, [...visible.map((o) => o.id), ...(same ? [same] : [])], RENODA_REFERENCE_CARD_V1) : null),
    [priced, options, priceState, scene, target, scope, visible, same],
  );
  const total = useMemo(() => {
    if (!priced) return null;
    const price = countedPrice(priceState, scene!, RENODA_REFERENCE_CARD_V1);
    return scopedTotal(price, scene!, scope === 'module' ? { moduleId: target.moduleId } : scope === 'run' ? { runId: target.runId } : {}, RENODA_REFERENCE_CARD_V1.spreadBp);
  }, [priced, priceState, scene, scope, target]);

  const cards: Card[] = useMemo(() => {
    const out: Card[] = visible.map((o) => ({
      key: o.id,
      id: o.id,
      label: label(o),
      colourHex: o.colourHex,
      delta: deltas?.get(o.id),
      checked: !baseline.mixed && baseline.value === o.id,
      disabled: deltas?.get(o.id) === null,
    }));
    const sameOption = same ? visible.find((o) => o.id === same) : undefined;
    if (sameOption && same !== baseline.value)
      out.unshift({
        key: '__run',
        id: sameOption.id,
        label: t('editor.kitchen.picker.sameAsRun', { name: label(sameOption) }),
        colourHex: sameOption.colourHex,
        delta: deltas?.get(sameOption.id),
        checked: false,
        disabled: deltas?.get(sameOption.id) === null,
      });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, deltas, baseline, same, t, i18n.language]);

  // Roving tab stop and the grid arrows, by the column count the grid really has.
  const grid = useRef<HTMLDivElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [columns, setColumns] = useState(2);
  useEffect(() => {
    const el = grid.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      if (width > 0) setColumns(columnsFor(width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const checkedAt = cards.findIndex((c) => c.checked);
  const [active, setActive] = useState<number | null>(null);
  const stop = Math.min(active ?? (checkedAt >= 0 ? checkedAt : 0), Math.max(0, cards.length - 1));
  const onKey = (event: KeyboardEvent, index: number) => {
    const last = cards.length - 1;
    const to =
      event.key === 'ArrowRight' ? Math.min(last, index + 1)
      : event.key === 'ArrowLeft' ? Math.max(0, index - 1)
      : event.key === 'ArrowDown' ? Math.min(last, index + columns)
      : event.key === 'ArrowUp' ? Math.max(0, index - columns)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    setActive(to);
    buttons.current[to]?.focus();
  };

  // Spoken result: debounced, and the same text twice in a row is not spoken again (spec §3.5).
  const [pending, setPending] = useState('');
  const [spoken, setSpoken] = useState('');
  const lastSpoken = useRef('');
  useEffect(() => {
    if (!pending || pending === lastSpoken.current) return;
    const timer = window.setTimeout(() => {
      lastSpoken.current = pending;
      setSpoken(pending);
    }, ANNOUNCE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  const choose = (card: Card) => {
    if (card.disabled) return;
    const st = useEditorStore.getState();
    let r: RunActionResult = { ok: true, changed: false };
    if (target.draft) {
      const current = st.kitchenDraft;
      if (current) st.setKitchenDraft({ ...current, look: { ...current.look, [kind]: card.id } as NonNullable<typeof current.look> });
    } else if (kind === 'worktop') r = st.setRunParts(runScopeOf(scope, target.runId), { worktop: card.id });
    else if (scope === 'module') r = st.setModuleConfig(target.moduleId!, { [kind]: card.id });
    else r = st.setLook(runScopeOf(scope, target.runId), { [kind]: card.id });
    if (!r.ok) {
      setPending(kitchenRefusalText(t, r.refusal));
      return;
    }
    const name = visible.find((o) => o.id === card.id);
    const params = { kind: kindName, name: name ? label(name) : card.id };
    const text = card.delta === undefined || card.delta === null || target.draft
      ? t('editor.kitchen.picker.applied', params)
      : t('editor.kitchen.picker.appliedDelta', { ...params, delta: deltaText(t, card.delta) });
    const skipped = r.lookSkipped ? ` ${t('editor.kitchen.picker.skipped', { count: r.lookSkipped })}` : '';
    setPending(text + skipped);
  };

  const currentName = baseline.mixed
    ? t('editor.kitchen.picker.mixed')
    : (() => {
        const o = visible.find((x) => x.id === baseline.value);
        return o ? label(o) : '';
      })();
  const single = cards.length === 1;
  return (
    <div
      className="contents"
      data-kitchen-picker
      onKeyDown={(e) => {
        // Esc order: the picker closes before the module sheet and the kitchen sheet.
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close();
      }}
    >
      <Sheet title={kindName} onClose={close} testId="kitchen-picker-sheet" stacked>
        <div className="space-y-3">
          {scopes.length > 1 && (
            <div>
              <p id={`${ids}-scope`} className="sr-only">{t('editor.kitchen.picker.scope.label')}</p>
              <ChipRadios<PickerScope>
                labelledBy={`${ids}-scope`}
                value={scope}
                onChange={setChosenScope}
                options={scopes.map((x) => ({ value: x, label: t(`editor.kitchen.picker.scope.${x}`) }))}
              />
            </div>
          )}
          <div className="text-[13px]" data-testid="kitchen-picker-header">
            {currentName && (
              <p className="text-ink-700" data-testid="kitchen-picker-current">
                {t('editor.kitchen.picker.current', { name: currentName })}
              </p>
            )}
            {total && (
              <p className="mt-0.5 font-medium text-ink-950" data-testid="kitchen-picker-total">
                {t(`editor.kitchen.picker.total.${scope}`)}{' '}
                {t('editor.kitchen.picker.range', { low: formatPrice(displayTry(total.low, TOTAL_STEP_TRY)), high: formatPrice(displayTry(total.high, TOTAL_STEP_TRY)) })}
                <IndicativeBadge />
                <span className="ml-1.5 text-xs font-normal text-ink-700">{t('editor.kitchen.picker.vat')}</span>
              </p>
            )}
          </div>
          {cards.length === 0 ? (
            <p className="text-[13px] text-ink-700">{t('editor.kitchen.unavailable')}</p>
          ) : (
            <div
              ref={grid}
              role="radiogroup"
              aria-label={t('editor.kitchen.picker.options', { kind: kindName })}
              data-testid="kitchen-picker-grid"
              className="grid gap-2"
              style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_MIN_PX}px, 1fr))` }}
            >
              {cards.map((c, index) => {
                const nameId = `${ids}-n-${c.key}`;
                const deltaId = `${ids}-d-${c.key}`;
                const reasonId = `${ids}-r-${c.key}`;
                const showDelta = priced && c.delta !== undefined && c.delta !== null;
                return (
                  <button
                    key={c.key}
                    ref={(el) => {
                      buttons.current[index] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={c.checked}
                    aria-disabled={c.disabled || undefined}
                    aria-labelledby={[nameId, c.checked || showDelta ? deltaId : null].filter(Boolean).join(' ')}
                    aria-describedby={c.disabled ? reasonId : undefined}
                    tabIndex={index === stop ? 0 : -1}
                    data-option={c.id}
                    data-card={c.key}
                    onClick={() => choose(c)}
                    onFocus={() => setActive(index)}
                    onKeyDown={(e) => onKey(e, index)}
                    className={cn(
                      'flex min-h-11 select-none flex-col items-center gap-1 rounded-xl border p-2 text-center [-webkit-touch-callout:none] [touch-action:pan-y]',
                      c.checked ? 'border-emerald-500 bg-emerald-50 ring-1 ring-emerald-500' : 'border-ink-200 bg-white',
                      c.disabled && 'cursor-not-allowed opacity-50',
                      PRESS,
                    )}
                  >
                    <OptionSwatch kind={kind} id={c.id} colourHex={c.colourHex} />
                    <span id={nameId} className="text-[13px] font-medium leading-tight text-ink-950">
                      {c.label}
                    </span>
                    {(c.checked || showDelta) && (
                      <span id={deltaId} className={cn('inline-flex items-center gap-1 text-xs tabular-nums', c.checked ? 'font-semibold text-emerald-700' : 'text-ink-700')}>
                        {c.checked ? (
                          <>
                            <Check className="size-3.5" aria-hidden />
                            {t('editor.kitchen.picker.selected')}
                          </>
                        ) : (
                          deltaText(t, c.delta!)
                        )}
                      </span>
                    )}
                    {c.disabled && (
                      <span id={reasonId} className="text-xs text-ink-700">
                        {t('editor.kitchen.picker.unavailable')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {single && <p className="text-xs text-ink-700">{t('editor.kitchen.picker.single')}</p>}
          {priced && <p className="text-xs text-ink-700">{t('editor.kitchen.picker.disclaimer')}</p>}
          <button
            type="button"
            onClick={close}
            data-testid="kitchen-picker-done"
            className={cn('h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50', PRESS_DARK)}
          >
            {t('editor.kitchen.picker.done')}
          </button>
          <p role="status" aria-live="polite" className="sr-only" data-testid="kitchen-picker-live">
            {spoken}
          </p>
        </div>
      </Sheet>
    </div>
  );
}
