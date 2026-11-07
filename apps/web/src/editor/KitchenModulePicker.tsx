/**
 * CV3-05a5c (spec §3.1) — the module picker: one stacked, modal `Sheet` opened by "+" / "Modül ekle", a catalogue-screen
 * like page of module cards in tabs (Alt, Üst, Boy, Köşe, Dolgu ve panel). A card shows a front-elevation glyph, the name,
 * the size and ONE mid price ("~₺3.400 tahmini", KDV dahil), priced with the look a new module would take (`referencePrice`,
 * one evaluation for all cards, from the frozen scene so a run drag never re-prices). A tap inserts after the selected
 * member, else closes the picker and starts "Hedef seçin" (the target list and the 3D chips). A module no run can take is
 * `aria-disabled` and says why. Cards are buttons of a list with one Tab stop; the arrows move by the column count the grid
 * really has (`ResizeObserver`).
 */
import { Ban } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { IndicativeBadge } from '../components/catalog/IndicativeBadge';
import { cn } from '../lib/cn';
import { useEditorStore } from './editor.store';
import { PRESS, PRESS_DARK } from './KitchenControls';
import { KitchenModuleGlyph } from './KitchenModuleGlyph';
import { MODULE_GROUPS, moduleCards, type ModuleCardData } from './kitchenModuleCards';
import { ANNOUNCE_DEBOUNCE_MS, columnsFor } from './KitchenOptionPicker';
import { TOTAL_STEP_TRY, displayTry, spokenNumber } from './kitchenPrice';
import { chooseModule, selectedInsertPoint } from './kitchenTargetUi';
import { kitchenRefusalText } from './kitchen';
import { Sheet } from './sheets/Sheet';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';

export const MODULE_CARD_MIN_PX = 150;

export function KitchenModulePicker() {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const lineId = useEditorStore((s) => s.kitchenCatalog.lineId);
  const status = useEditorStore((s) => s.kitchenCatalog.status);
  const selectedRun = useEditorStore((s) => s.scene?.items.find((i) => i.id === s.selectedId && i.runId !== undefined)?.runId);
  const selectedId = useEditorStore((s) => s.selectedId);
  const room = useEditorStore((s) => s.room);
  const close = useCallback(() => useEditorStore.getState().openKitchenModulePicker(false), []);
  // The picker belongs to the kitchen sheet: it closes with it (the store resets the flag), and when the catalogue is gone.
  const hasRuns = useEditorStore((s) => !!s.scene?.kitchenRuns?.length);
  useEffect(() => {
    if (!hasRuns && status === 'ready') close();
  }, [hasRuns, status, close]);

  // Cards a tap found no place for stay unavailable until the scene changes.
  const [blocked, setBlocked] = useState<{ scene: unknown; map: ReadonlyMap<string, { reason: 'noPlace' | 'refused'; text?: string }> }>({ scene: null, map: new Map() });
  // A selected member is a known insert point: modules its run takes are priced as inserted there (the neighbour's look and height).
  const point = useMemo(() => selectedInsertPoint({ selectedId, scene, room, products, templates }), [selectedId, scene, room, products, templates]);
  const data = useMemo(() => moduleCards(templates, products, lineId, scene, selectedRun, undefined, point), [templates, products, lineId, scene, selectedRun, point]);
  const cards = useMemo<ModuleCardData[]>(
    () =>
      data.map((c) => {
        const b = blocked.scene === scene ? blocked.map.get(c.id) : undefined;
        return b && c.reason === null ? { ...c, reason: b.reason } : c;
      }),
    [data, blocked, scene],
  );
  const tabs = useMemo(() => MODULE_GROUPS.map((g) => g.key).filter((key) => cards.some((c) => c.group === key)), [cards]);
  // The selected tab lives in the store while the kitchen sheet is open (a new session opens on the first tab).
  const chosenTab = useEditorStore((s) => s.kitchenModuleTab);
  const setChosenTab = (key: string) => useEditorStore.getState().setKitchenModuleTab(key);
  const tab = chosenTab && tabs.includes(chosenTab) ? chosenTab : (tabs[0] ?? 'base');
  const list = useMemo(() => cards.filter((c) => c.group === tab), [cards, tab]);

  // Spoken results (debounced; the same text twice in a row is spoken again only after a new activation).
  const [pending, setPending] = useState<{ text: string; n: number } | null>(null);
  const [spoken, setSpoken] = useState('');
  const seq = useRef(0);
  const say = (text: string) => setPending({ text, n: ++seq.current });
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      setSpoken('');
      window.setTimeout(() => setSpoken(pending.text), 0);
    }, ANNOUNCE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  // Tabs: roving tabindex, ←/→ move and select.
  const tabButtons = useRef<Record<string, HTMLButtonElement | null>>({});
  const onTabKey = (event: KeyboardEvent, index: number) => {
    const to =
      event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1
      : null;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    const key = tabs[to]!;
    setChosenTab(key);
    tabButtons.current[key]?.focus();
    if (key !== tab) say(t('editor.kitchen.modulePicker.tabSpoken', { count: cards.filter((c) => c.group === key).length }));
  };

  // Grid: roving tab stop and arrows by the column count the grid really has.
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [columns, setColumns] = useState(2);
  const [gridEl, setGridEl] = useState<HTMLUListElement | null>(null);
  useEffect(() => {
    const el = gridEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      if (width > 0) setColumns(columnsFor(width, MODULE_CARD_MIN_PX));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [gridEl]);
  const [activeId, setActive] = useState<string | null>(null);
  const activeAt = activeId === null ? -1 : list.findIndex((c) => c.id === activeId);
  const stop = activeAt >= 0 ? activeAt : 0;
  const onKey = (event: KeyboardEvent, index: number) => {
    const last = list.length - 1;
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
    setActive(list[to]!.id);
    buttons.current[to]?.focus();
  };

  const blockedText = (c: ModuleCardData) => (blocked.scene === scene ? blocked.map.get(c.id)?.text : undefined);
  const reasonText = (c: ModuleCardData) => blockedText(c) ?? t(`editor.kitchen.modulePicker.reason.${c.reason}`);
  const choose = (c: ModuleCardData) => {
    if (c.reason) {
      say(`${c.name}. ${reasonText(c)}`);
      return;
    }
    const { result, refusal } = chooseModule(c.id);
    if (result === 'inserted') {
      // The picker closes first, then the region of the shell speaks (this one unmounts).
      close();
      useEditorStore.getState().announceRun('editor.kitchen.modulePicker.added', { name: c.name });
    } else if (result === 'target') close();
    else {
      // No place (or a refusal with no place elsewhere): the card stays, unavailable, with the reason, spoken in this region
      // (the shell's announcer sits outside the modal).
      const text = result === 'refused' && refusal ? kitchenRefusalText(t, refusal) : undefined;
      const reason = result === 'refused' ? 'refused' : 'noPlace';
      setBlocked((b) => ({ scene, map: new Map([...(b.scene === scene ? b.map : []), [c.id, { reason, ...(text ? { text } : {}) }]]) }));
      say(`${c.name}. ${text ?? t('editor.kitchen.modulePicker.reason.noPlace')}`);
    }
  };

  const loading = (status === 'loading' || status === 'idle') && cards.length === 0;
  const price = (c: ModuleCardData) => (c.priceKurus === null ? null : displayTry(c.priceKurus, TOTAL_STEP_TRY));
  return (
    <div
      className="contents"
      data-kitchen-picker
      onKeyDown={(e) => {
        // Esc order: the module picker closes before "Hedef seçin", the module sheet and the kitchen sheet.
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close();
      }}
    >
      <Sheet
        title={t('editor.kitchen.modulePicker.title')}
        onClose={close}
        testId="kitchen-module-picker-sheet"
        stacked
        tabs={
          tabs.length > 0 ? (
            <div role="tablist" aria-label={t('editor.kitchen.modulePicker.tabs')} className="flex gap-1.5 overflow-x-auto px-4 pb-2 pt-1" data-testid="kitchen-module-tabs">
              {tabs.map((key, index) => (
                <button
                  key={key}
                  ref={(el) => {
                    tabButtons.current[key] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`${ids}-tab-${key}`}
                  aria-selected={tab === key}
                  aria-controls={`${ids}-panel`}
                  tabIndex={tab === key ? 0 : -1}
                  data-tab={key}
                  onClick={() => {
                    setChosenTab(key);
                    if (key !== tab) say(t('editor.kitchen.modulePicker.tabSpoken', { count: cards.filter((c) => c.group === key).length }));
                  }}
                  onKeyDown={(e) => onTabKey(e, index)}
                  className={cn(
                    'min-h-11 shrink-0 whitespace-nowrap rounded-full border px-4 text-[13px] font-medium',
                    tab === key ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100',
                    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600',
                    PRESS,
                  )}
                >
                  {t(`editor.kitchen.palette.group.${key}`)}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        <div className="space-y-3">
          {loading && (
            <div aria-busy="true" data-testid="kitchen-module-loading">
              <p className="text-[13px] text-ink-700">{t('common.loading')}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {[0, 1, 2, 3].map((k) => (
                  <div key={k} className="h-36 animate-pulse motion-reduce:animate-none rounded-xl bg-ink-100" aria-hidden="true" />
                ))}
              </div>
            </div>
          )}
          {!loading && status === 'unavailable' && <p className="text-[13px] text-ink-700">{t('editor.kitchen.unavailable')}</p>}
          {!loading && status === 'ready' && cards.length === 0 && <p className="text-[13px] text-ink-700" data-testid="kitchen-module-empty">{t('editor.kitchen.modulePicker.empty')}</p>}
          {list.length > 0 && (
            <>
              <p id={`${ids}-hint`} className="text-xs text-ink-700">
                {t('editor.kitchen.modulePicker.hint')}
              </p>
              <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-tab-${tab}`}>
              <ul
                ref={setGridEl}
                aria-label={t('editor.kitchen.modulePicker.tabSpoken', { count: list.length })}
                aria-describedby={`${ids}-hint`}
                role="list"
                data-testid="kitchen-module-grid"
                className="grid gap-2"
                style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${MODULE_CARD_MIN_PX}px, 1fr))` }}
              >
                {list.map((c, index) => {
                  const nameId = `${ids}-n-${c.id}`;
                  const sizeId = `${ids}-s-${c.id}`;
                  const priceId = `${ids}-p-${c.id}`;
                  const reasonId = `${ids}-r-${c.id}`;
                  const lira = price(c);
                  const disabled = c.reason !== null;
                  return (
                    <li key={c.id} role="listitem" className="flex">
                      <button
                        ref={(el) => {
                          buttons.current[index] = el;
                        }}
                        type="button"
                        aria-disabled={disabled || undefined}
                        aria-labelledby={[nameId, sizeId, lira !== null ? priceId : null].filter(Boolean).join(' ')}
                        aria-describedby={disabled ? reasonId : undefined}
                        tabIndex={index === stop ? 0 : -1}
                        data-testid={`kitchen-module-card-${c.id}`}
                        data-card={c.id}
                        onClick={() => choose(c)}
                        onFocus={() => setActive(c.id)}
                        onKeyDown={(e) => onKey(e, index)}
                        className={cn(
                          'flex min-h-11 w-full select-none flex-col items-center gap-1 rounded-xl border border-ink-200 bg-white p-2 text-center [-webkit-touch-callout:none] [touch-action:pan-y]',
                          disabled && 'cursor-not-allowed',
                          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600',
                          PRESS,
                        )}
                      >
                        <span aria-hidden="true" className={cn('flex h-20 w-full items-center justify-center rounded-lg bg-ink-100 p-1.5', disabled && 'opacity-60')}>
                          <KitchenModuleGlyph model={c.glyph} colourHex={c.colourHex} className="h-full max-w-full" />
                        </span>
                        <span id={nameId} className={cn('text-[13px] font-medium leading-tight text-ink-950', disabled && 'opacity-60')}>
                          {c.name}
                        </span>
                        <span id={sizeId} className="text-xs tabular-nums text-ink-700">
                          <span aria-hidden="true">{t('editor.kitchen.modulePicker.size', c.cm)}</span>
                          <span className="sr-only">{t('editor.kitchen.modulePicker.sizeSr', c.cm)}</span>
                        </span>
                        {lira !== null && (
                          <>
                            <span id={priceId} className="text-xs tabular-nums text-ink-950">
                              <span aria-hidden="true" data-price="visible" className="font-semibold">
                                {t('editor.kitchen.modulePicker.price', { price: formatPrice(lira) })}
                              </span>
                              <span className="sr-only" data-price="spoken">
                                {t('editor.kitchen.modulePicker.priceSr', { amount: spokenNumber(i18n.language, lira) })}
                              </span>
                            </span>
                            <span aria-hidden="true" className="text-[11px] leading-none text-ink-700">
                              <IndicativeBadge className="ml-0" /> {t('editor.kitchen.picker.vat')}
                            </span>
                          </>
                        )}
                        {disabled && (
                          <span id={reasonId} className="flex items-center gap-1 text-xs text-ink-700">
                            <Ban className="size-3.5 shrink-0" aria-hidden />
                            {reasonText(c)}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              </div>
            </>
          )}
          {cards.length > 0 && <p className="text-xs text-ink-700">{t('editor.kitchen.picker.disclaimer')}</p>}
          <button type="button" onClick={close} data-testid="kitchen-module-done" className={cn('h-11 w-full rounded-full bg-ink-950 text-sm font-semibold text-ink-50', PRESS_DARK)}>
            {t('editor.kitchen.picker.done')}
          </button>
          <p role="status" aria-live="polite" className="sr-only" data-testid="kitchen-module-live">
            {spoken}
          </p>
        </div>
      </Sheet>
    </div>
  );
}
