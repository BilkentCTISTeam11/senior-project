import { Check, ChevronDown, ChevronRight, Loader2, Sparkles, TriangleAlert } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { useCategoryNameBySlug } from '../../catalog/categories.api';
import { useMe } from '../../auth/auth.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { isTouchFirst } from '../../lib/device';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { costOf } from '../costOf';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { issueText } from '../issues';
import { materialByKey } from '../materials';
import { useAiStore } from '../ai/ai.store';
import { useAiPanelStore } from '../ai-panel/ai-panel.store';
import {
  type FinishCost,
  finishCosts,
  type GroupKey,
  isRowOn,
  isSurfaceFinishRow,
  type ReviewRow,
  rowTotal,
  setGroupOn,
  setItemOn,
  setRowOn,
} from '../ai/aiReview';
import { type AiDesignerNote } from '../ai/ai.types';
import { formatDistance, moveFacts } from '../ai/intentOutcome';
import { newBlockIssues, newWarningIssues } from '../ai/mergeProposal';
import { AiAlternatives } from './AiAlternatives';
import { OpeningResizeRow } from './AiOpeningResize';
import { formatSurfaceRate, surfaceUnitLabel } from './SurfaceCostLines';

const NOTE_MAX = 80;

type T = (key: string, options?: Record<string, unknown>) => string;

/** AI-14 F11: area costs of the selected floor / wall / ceiling rows, computed once per render by the review body. */
const FinishCostsContext = createContext<ReadonlyMap<string, FinishCost>>(new Map());

function productOf(row: ReviewRow, products: Record<string, EditorProduct>, swapped: string | undefined) {
  return products[swapped ?? row.productId ?? ''];
}

/** The price of the product a "Başka öner" swap put on the row (undefined without a swap or a loaded product). */
function swappedPriceOf(row: ReviewRow, products: Record<string, EditorProduct>, selection: { swaps: Readonly<Record<string, { productId: string }>> }) {
  const swap = selection.swaps[row.id]?.productId;
  return swap ? products[swap]?.price : undefined;
}

/** Everything the review needs from the stores, computed once per render. */
function useReviewFigures() {
  const proposal = useAiStore((s) => s.proposal)!;
  const review = useAiStore((s) => s.review);
  const selection = useAiStore((s) => s.selection);
  const previewScene = useAiStore((s) => s.previewScene);
  const previewValidation = useAiStore((s) => s.previewValidation);
  const scene = useEditorStore((s) => s.scene)!;
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const validation = useEditorStore((s) => s.validation);
  const suggestionUnsafe = useAiStore((s) => s.suggestionUnsafe);
  const me = usePlacementLimit();
  return useMemo(() => {
    const merged = previewScene ?? scene;
    const current = costOf(scene, products, room);
    const next = previewScene ? costOf(previewScene, products, room) : current;
    const added = Math.round(next.total - current.total);
    const blocks = previewValidation ? newBlockIssues(validation, previewValidation) : [];
    const warnings = previewValidation ? newWarningIssues(validation, previewValidation) : [];
    const overQuota = me !== null && merged.items.length > me ? merged.items.length - me : 0;
    const rows = review?.groups.flatMap((group) => group.rows) ?? [];
    const finishes = finishCosts({ rows, selection, merged, room, current, next, products });
    // AI-14 F8 (D1): a request without a price range has no band: total only, no budget bar.
    const bandMax = proposal.band?.max ?? null;
    // AI-20b (D3): the part of `added` that approved existing-item suggestions make (signed; `added` already includes it).
    const suggestionRows = review?.groups.find((g) => g.key === 'suggestions')?.rows ?? [];
    const suggestionDelta = Math.round(suggestionRows.reduce((sum, row) => sum + (rowTotal(row, selection) ?? 0), 0));
    const suggestionsOn = suggestionRows.some((row) => isRowOn(row, selection));
    // AI-20b (architect review 4, web review 1): computed by the store against the same selection without the suggestions, so a
    // walkway warning (no item ids) counts too and an issue of the new items alone never does.
    const unsafeSuggestion = suggestionUnsafe;
    return { merged, current, next, added, blocks, warnings, overQuota, limit: me, bandMax, selection, finishes, suggestionDelta, suggestionsOn, unsafeSuggestion };
  }, [previewScene, previewValidation, suggestionUnsafe, scene, room, products, validation, me, proposal, review, selection]);
}

function usePlacementLimit(): number | null {
  const me = useMe();
  return me.data?.entitlements.placementsPerDesign.limit ?? null;
}

function rowLabel(
  t: T,
  row: ReviewRow,
  product: EditorProduct | undefined,
  board: { key: string; height: number } | undefined,
  preset: string,
  categoryName: (slug: string | null | undefined) => string = (slug) => slug ?? '',
): string {
  switch (row.kind) {
    case 'baseboard':
      return t('editor.ai.rows.baseboard', {
        color: board ? t(`editor.materials.${materialByKey(board.key).nameKey}`) : '',
        cm: board ? Math.round(board.height * 100) : 0,
      });
    case 'lightPreset':
      return t('editor.ai.rows.lightPreset', { preset: t(`editor.ai.lightPreset.${preset}`, { defaultValue: preset }) });
    case 'finishes':
      return t('editor.ai.groups.finishes');
    default:
      return product?.name ?? categoryName(row.slot?.category);
  }
}

function RowView({ row }: { row: ReviewRow }) {
  const { t } = useTranslation();
  const selection = useAiStore((s) => s.selection);
  const setSelection = useAiStore((s) => s.setSelection);
  const proposal = useAiStore((s) => s.proposal)!;
  const alt = useAiStore((s) => s.alts[row.id]);
  const loadAlternatives = useAiStore((s) => s.loadAlternatives);
  const products = useEditorStore((s) => s.products);
  const finishes = useContext(FinishCostsContext);
  const [open, setOpen] = useState(false);
  const swap = selection.swaps[row.id]?.productId;
  const product = productOf(row, products, swap);
  const on = isRowOn(row, selection);
  const unavailable = row.kind === 'slot' && product?.available === false;
  const categoryName = useCategoryNameBySlug();
  const label = rowLabel(t, row, product, proposal.scene.baseboard, proposal.scene.lighting.preset, categoryName);
  const variant = !swap && row.slot?.variantId ? product?.variants.find((v) => v.id === row.slot!.variantId)?.name : undefined;
  const price = swap && product ? product.price : row.unitPrice;
  const surface = isSurfaceFinishRow(row);
  const finish = surface ? finishes.get(row.id) : undefined;
  const total = rowTotal(row, selection, finishes, swappedPriceOf(row, products, selection));
  const surfaceUnit = product?.surface?.priceUnit;
  const note = row.slot?.rationale?.note?.slice(0, NOTE_MAX);
  const reason = row.slot?.rationale?.reason;
  // AI-07 E6d: after a "başka öner" swap the server's `matched` no longer describes the shown product (alternatives ignore wishes).
  const wish = swap ? undefined : row.slot?.wish;
  const wishColours = wish?.colours.join(', ') ?? '';
  const multi = row.itemIds.length > 1;
  const subtitle = (() => {
    if (row.kind !== 'slot' && row.kind !== 'moved') return null;
    if (row.group === 'walls') return row.wall === 'all' ? t('editor.allWalls') : t('editor.wallN', { n: (row.wall as number) + 1 });
    if (row.group === 'openings')
      return t('editor.ai.rows.opening', {
        wall: row.openingWall !== undefined ? row.openingWall + 1 : '',
        type: t(`editor.openingTypes.${row.openingType ?? 'OPENING'}`),
      });
    return null;
  })();
  return (
    <li data-testid={`ai-review-row-${row.id}`} className="rounded-xl bg-white p-2.5 ring-1 ring-ink-200">
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={label}
          disabled={unavailable}
          data-testid={`ai-switch-${row.id}`}
          onClick={() => setSelection(setRowOn(selection, row, !on))}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center"
        >
          <span className={cn('relative block h-7 w-12 rounded-full transition-colors', on ? 'bg-emerald-500' : 'bg-ink-300')}>
            <span className={cn('absolute top-0.5 size-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
          </span>
        </button>
        <span className="size-10 shrink-0 overflow-hidden rounded-md bg-ink-100">
          {product?.thumbnailUrl && <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />}
        </span>
        <div className={cn('min-w-0 flex-1', !on && 'opacity-50')}>
          <p className={cn('truncate text-sm font-medium text-ink-950', unavailable && 'line-through')}>{label}</p>
          {(subtitle || variant) && (
            <p className="truncate text-xs text-ink-500">{[subtitle, variant].filter(Boolean).join(' · ')}</p>
          )}
          {row.slot && row.group !== 'walls' && row.group !== 'openings' && (
            <p className="truncate text-xs text-ink-500">{categoryName(row.slot.category)}</p>
          )}
        </div>
        <div className="shrink-0 text-right text-xs text-ink-700">
          {surface && finish ? (
            <>
              <span className="block font-medium" data-testid={`ai-row-total-${row.id}`}>{formatPrice(finish.total)}</span>
              <span className="block text-ink-500" data-testid={`ai-row-rate-${row.id}`}>{formatSurfaceRate(finish)}</span>
            </>
          ) : surface && price !== null && surfaceUnit ? (
            <span className="block font-medium" data-testid={`ai-row-rate-${row.id}`}>
              {formatPrice(price)}/{surfaceUnitLabel(surfaceUnit)}
            </span>
          ) : row.kind === 'slot' || row.kind === 'moved' ? (
            price === null ? (
              <span>{t('editor.ai.noPrice')}</span>
            ) : (
              <>
                <span className="block font-medium">{formatPrice(price)}</span>
                {row.itemIds.length > 1 && total !== null && (
                  <span className="block text-ink-500">× {row.itemIds.length}</span>
                )}
              </>
            )
          ) : null}
        </div>
      </div>
      {on && row.replacesWalls ? (
        <p data-testid={`ai-replaces-walls-${row.id}`} className="mt-1.5 pl-14 text-xs text-warning-600">
          {t('editor.ai.rows.replacesWalls', { count: row.replacesWalls })}
        </p>
      ) : null}
      {(reason && reason !== 'OTHER') || note || row.pinned || swap || wish ? (
        <div className="mt-1.5 space-y-1 pl-14">
          <div className="flex flex-wrap items-center gap-1.5">
            {row.pinned && (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600">
                {t('editor.ai.pinned')}
              </span>
            )}
            {reason && reason !== 'OTHER' && (
              <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-700">
                {t(`editor.ai.reason.${reason}`)}
              </span>
            )}
            {wish?.matched && (
              <span
                data-testid={`ai-wish-${row.id}`}
                className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600"
              >
                {t('editor.ai.wish.matched', { colours: wishColours })}
              </span>
            )}
            {swap && (
              <button
                type="button"
                className="min-h-11 text-[11px] font-medium text-emerald-600 underline"
                onClick={() => useAiStore.getState().chooseAlternative(row.id, null)}
              >
                {t('editor.ai.alternatives.swapped')}
              </button>
            )}
          </div>
          {wish && !wish.matched && (
            <p data-testid={`ai-wish-${row.id}`} className="text-xs text-warning-600">
              {t('editor.ai.wish.unmatched', { colours: wishColours })}
            </p>
          )}
          {note && <p className="text-xs text-ink-500">{note}</p>}
        </div>
      ) : null}
      {multi && (
        <div className="pl-14">
          <button
            type="button"
            className="flex min-h-11 items-center gap-1 text-xs font-medium text-ink-700"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
            {t('editor.ai.rows.items', { count: row.itemIds.length })}
          </button>
          {open && (
            <ul className="space-y-1">
              {row.itemIds.map((id, index) => {
                const itemOn = !selection.removedItems.has(id) && !selection.removedSlots.has(row.id);
                return (
                  <li key={id}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={itemOn}
                      aria-label={`${label} ${index + 1}`}
                      onClick={() => setSelection(setItemOn(selection, row, id, !itemOn))}
                      className="flex min-h-11 w-full items-center gap-3 text-left text-sm"
                    >
                      <span className={cn('relative block h-6 w-10 shrink-0 rounded-full', itemOn ? 'bg-emerald-500' : 'bg-ink-300')}>
                        <span className={cn('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', itemOn ? 'left-[18px]' : 'left-0.5')} />
                      </span>
                      {label} · {index + 1}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {row.swappable && on && (
        <div className="pl-14">
          <button
            type="button"
            className="min-h-11 text-sm font-medium text-emerald-600"
            disabled={alt?.status === 'loading'}
            data-testid={`ai-alt-btn-${row.id}`}
            onClick={() => (alt ? useAiStore.getState().closeAlternatives(row.id) : void loadAlternatives(row.id))}
          >
            {t('editor.ai.alternatives.button')}
          </button>
        </div>
      )}
      <AiAlternatives row={row} />
    </li>
  );
}

/** AI-20b: a signed TRY amount ("+₺1.200" / "−₺900"). */
function signedPrice(amount: number): string {
  if (amount === 0) return formatPrice(0);
  return `${amount > 0 ? '+' : '−'}${formatPrice(Math.abs(amount))}`;
}

/**
 * AI-20b: one existing-item suggestion. Off by default; a disabled row (the item changed, the product is gone, the swap no longer
 * fits) shows why and cannot be turned on. Hovering or focusing it highlights the item in the 3D preview. Plain text only.
 */
function SuggestionRowView({ row }: { row: ReviewRow }) {
  const { t } = useTranslation();
  const selection = useAiStore((s) => s.selection);
  const setSelection = useAiStore((s) => s.setSelection);
  const products = useEditorStore((s) => s.products);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const categoryName = useCategoryNameBySlug();
  const s = row.suggestion!;
  const on = isRowOn(row, selection);
  const disabled = row.disabledReason !== undefined;
  const current = products[s.from.productId];
  const swapTo = s.swap ? products[s.swap.productId] : undefined;
  const name = current?.name ?? categoryName(current?.categorySlug) ?? t('editor.ai.suggestions.item');
  const action =
    s.action === 'SWAP'
      ? t('editor.ai.suggestions.action.SWAP', { to: swapTo?.name ?? '' })
      : t(`editor.ai.suggestions.action.${s.action}`);
  const highlight = (value: boolean) => setHoveredItem(value ? s.itemId : null);
  const failed = useAiStore((st) => st.previewErrorSuggestion === row.id);
  const reasonId = useId();
  // Web review 3: a row unmounted by Apply / Discard / Close never leaves its item highlighted in the editor.
  useEffect(() => () => {
    if (useEditorStore.getState().hoveredItemId === s.itemId) useEditorStore.getState().setHoveredItem(null);
  }, [s.itemId]);
  const reason = failed ? 'editor.ai.suggestions.disabled.swap' : row.disabledReason;
  return (
    <li
      data-testid={`ai-review-row-${row.id}`}
      className="rounded-xl bg-white p-2.5 ring-1 ring-ink-200"
      onPointerEnter={() => highlight(true)}
      onPointerLeave={() => highlight(false)}
      onFocus={() => highlight(true)}
      onBlur={() => highlight(false)}
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={`${name}: ${action}`}
          aria-disabled={disabled || undefined}
          aria-describedby={reason ? reasonId : undefined}
          data-testid={`ai-switch-${row.id}`}
          onClick={() => {
            // Web review 5: a disabled row stays focusable (aria-disabled) and its click does nothing.
            if (!disabled) setSelection(setRowOn(selection, row, !on));
          }}
          className={cn('flex min-h-11 min-w-11 shrink-0 items-center justify-center', disabled && 'opacity-40')}
        >
          <span className={cn('relative block h-7 w-12 rounded-full transition-colors', on ? 'bg-emerald-500' : 'bg-ink-300')}>
            <span className={cn('absolute top-0.5 size-6 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
          </span>
        </button>
        <span className="size-10 shrink-0 overflow-hidden rounded-md bg-ink-100">
          {(swapTo ?? current)?.thumbnailUrl && <img src={(swapTo ?? current)!.thumbnailUrl!} alt="" className="size-full object-cover" />}
        </span>
        <div className={cn('min-w-0 flex-1', !on && 'opacity-60')}>
          <p className="truncate text-sm font-medium text-ink-950">{name}</p>
          <p className="truncate text-xs text-ink-700" data-testid={`ai-suggestion-action-${row.id}`}>{action}</p>
        </div>
        <div className="shrink-0 text-right text-xs font-medium text-ink-700" data-testid={`ai-row-total-${row.id}`}>
          {s.action === 'MOVE' ? null : signedPrice(s.priceDeltaTry)}
        </div>
      </div>
      <div className="mt-1.5 space-y-1 pl-14">
        <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-700">
          {t(`editor.ai.suggestions.reason.${s.reason}`, { defaultValue: t('editor.ai.suggestions.reason.OTHER') })}
        </span>
        {s.note && <p className="text-xs text-ink-500">{s.note}</p>}
        {reason && (
          <p id={reasonId} className="text-xs text-warning-600" data-testid={`ai-suggestion-disabled-${row.id}`}>{t(reason)}</p>
        )}
      </div>
    </li>
  );
}

/**
 * AI-15 "Tasarımcı notları": up to 4 short, server-sanitised notes about this room, open by default and collapsible. Plain React text
 * nodes only (never HTML); hidden when the proposal has none. A code-only swap keeps them; "Yeniden öner" brings new ones.
 */
function DesignerNotes({ notes }: { notes: readonly AiDesignerNote[] | undefined }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const listId = useId();
  const shown = (notes ?? []).filter((n) => n.text.trim() !== '').slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <section className="rounded-lg bg-emerald-500/5 px-3 py-2" data-testid="ai-designer-notes" aria-label={t('editor.ai.notes.title')}>
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-1.5 text-left text-sm font-semibold text-ink-950"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}
        <span className="flex-1">{t('editor.ai.notes.title')}</span>
        <span className="text-xs font-normal text-ink-500">{shown.length}</span>
      </button>
      {/* AI-16 F6: the list stays in the DOM (hidden when collapsed), so `aria-controls` always names an element. */}
      <ul id={listId} hidden={!open} className="space-y-1.5 pb-1 pl-1">
        {shown.map((note, index) => (
          <li key={index} className="flex gap-2 text-sm text-ink-700" data-testid="ai-designer-note">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-600" />
            <span>
              <span className="font-medium text-emerald-700">{t(`editor.ai.notes.kind.${note.kind}`)}: </span>
              {note.text}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GroupView({ groupKey, rows }: { groupKey: GroupKey; rows: ReviewRow[] }) {
  const { t } = useTranslation();
  const selection = useAiStore((s) => s.selection);
  const setSelection = useAiStore((s) => s.setSelection);
  const finishes = useContext(FinishCostsContext);
  const products = useEditorStore((s) => s.products);
  // Web review nit: disabled suggestion rows never count, and a group with nothing to toggle shows no button.
  const enabled = rows.filter((row) => row.disabledReason === undefined);
  const allOn = enabled.length > 0 && enabled.every((row) => isRowOn(row, selection));
  const subtotal = rows.reduce(
    (sum, row) => sum + (rowTotal(row, selection, finishes, swappedPriceOf(row, products, selection)) ?? 0),
    0,
  );
  const suggestions = groupKey === 'suggestions';
  return (
    <section aria-label={t(`editor.ai.groups.${groupKey}`)} data-testid={`ai-group-${groupKey}`}>
      <div className="mb-1.5 flex min-h-11 items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold text-ink-950">{t(`editor.ai.groups.${groupKey}`)}</h3>
        {suggestions
          ? subtotal !== 0 && <span className="text-xs text-ink-500" data-testid={`ai-group-total-${groupKey}`}>{signedPrice(subtotal)}</span>
          : subtotal > 0 && <span className="text-xs text-ink-500" data-testid={`ai-group-total-${groupKey}`}>{formatPrice(subtotal)}</span>}
        {enabled.length > 0 && (
          <button
            type="button"
            className="min-h-11 px-1 text-xs font-medium text-emerald-600"
            onClick={() => setSelection(setGroupOn(selection, rows, !allOn))}
          >
            {allOn ? t('editor.ai.groupOff') : t('editor.ai.groupOn')}
          </button>
        )}
      </div>
      {suggestions && <p className="mb-1.5 text-xs text-ink-500">{t('editor.ai.suggestions.hint')}</p>}
      <ul className="space-y-2">
        {rows.map((row) => (row.kind === 'suggestion' ? <SuggestionRowView key={row.id} row={row} /> : <RowView key={row.id} row={row} />))}
      </ul>
    </section>
  );
}

/** The review: layers, totals, warnings and the sticky footer (review is the only state with a sticky footer). */
export function AiReview() {
  const { t } = useTranslation();
  const status = useAiStore((s) => s.productsStatus);
  const review = useAiStore((s) => s.review);
  const proposal = useAiStore((s) => s.proposal);
  if (!proposal) return null;
  if (status === 'loading' || status === 'idle') {
    return (
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-sm text-ink-700" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden /> {t('editor.ai.loadingProducts')}
        </p>
        <ReviewExit />
      </div>
    );
  }
  if (status === 'error' || !review) {
    return (
      <div className="space-y-3">
        <Alert tone="danger">{t('editor.ai.productsFailed')}</Alert>
        <ReviewExit onRetry={() => useAiStore.getState().retryProducts()} />
      </div>
    );
  }
  return <ReviewBody />;
}

/** R35-G4: discarding the proposal drops it and returns to the chat thread it came from (with a "nothing changed" note), never to the form. */
function useDiscardToThread() {
  const discard = useAiStore((s) => s.discard);
  return () => {
    discard();
    useAiPanelStore.getState().afterDiscard();
  };
}

/**
 * The way out while the product batch loads or failed (the editor is locked in the review): "Vazgeç" drops the proposal,
 * "Sonra getir" unlocks and keeps the stored request, so a failing batch can never hold the editor.
 */
function ReviewExit({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation();
  const discard = useDiscardToThread();
  const backToForm = useAiStore((s) => s.backToForm);
  return (
    <div className="flex flex-wrap gap-2" data-testid="ai-review-exit">
      {onRetry && (
        <Button type="button" className="min-h-11" onClick={onRetry} data-testid="ai-products-retry">
          {t('editor.ai.resume.retry')}
        </Button>
      )}
      <Button type="button" variant="secondary" className="min-h-11" onClick={discard} data-testid="ai-discard">
        {t('editor.ai.discard')}
      </Button>
      <Button type="button" variant="ghost" className="min-h-11" onClick={backToForm} data-testid="ai-later">
        {t('editor.ai.resume.later')}
      </Button>
    </div>
  );
}

function ReviewBody() {
  const { t } = useTranslation();
  const categoryName = useCategoryNameBySlug();
  const proposal = useAiStore((s) => s.proposal)!;
  const review = useAiStore((s) => s.review)!;
  const replayed = useAiStore((s) => s.replayedNote);
  const drift = useAiStore((s) => s.drift);
  const previewError = useAiStore((s) => s.previewError);
  const previewScene = useAiStore((s) => s.previewScene);
  const previewValidation = useAiStore((s) => s.previewValidation);
  const applySelected = useAiStore((s) => s.applySelected);
  const discard = useDiscardToThread();
  const again = useAiStore((s) => s.again);
  const selection = useAiStore((s) => s.selection);
  const products = useEditorStore((s) => s.products);
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const figures = useReviewFigures();
  const [confirm, setConfirm] = useState<'discard' | 'again' | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  // R35-G2: the layout-quality warning sits in the footer next to Apply, in full; the first Apply tap only acknowledges it, the second applies.
  const [warningSeen, setWarningSeen] = useState(false);
  const warningId = useId();
  const detailId = useId();
  const wide = useMediaQuery('(min-width: 768px)');
  // S1-UX phase A: the item list and notes sit under one toggle (open on desktop, closed in the half-height phone sheet).
  const [detailOpen, setDetailOpen] = useState(wide);
  // The warning row is one line; "Ayrıntı" shows all of it.
  const [warningOpen, setWarningOpen] = useState(false);
  const { i18n } = useTranslation();
  const currentScene = useEditorStore((s) => s.scene)!;

  const { added, bandMax, blocks, warnings, overQuota, next, finishes, suggestionDelta, suggestionsOn, unsafeSuggestion } = figures;
  const overBudget = bandMax !== null && added > bandMax;
  const noneSelected = previewScene === null;
  const pendingValidation = previewScene !== null && previewValidation === null;
  const canApply = !noneSelected && !previewError && !pendingValidation && blocks.length === 0 && overQuota === 0 && !unsafeSuggestion;
  const progress = bandMax !== null && bandMax > 0 ? Math.min(100, Math.max(0, (added / bandMax) * 100)) : 0;
  const hasUnpriced = proposal.slots.some((s) => s.status !== 'UNPLACED' && s.productId && s.unitPrice === null);
  const repairSkipped = proposal.warnings.some((w) => w.code === 'REPAIR_SKIPPED') && proposal.unplaced.length > 0;
  // AI-07 E10e-b (decision 5b): the room is small for the requested items; neutral, decided before the solve. Unknown codes stay silent.
  const overCapacity = proposal.warnings.some((w) => w.code === 'ROOM_OVER_CAPACITY');
  // AI-16 A: the server moved the TV unit (or the sofa) so the two face each other at a viewing distance.
  const tvRetargeted = proposal.warnings.some((w) => w.code === 'TV_RETARGETED');
  // AI-32 Phase 1: the enforced functional quality gate could not meet a floor (viewing distance, clearances); neutral note.
  const qualityFloor = proposal.warnings.some((w) => w.code === 'LAYOUT_QUALITY_FLOOR');
  // AI-07 E6e: server-sanitised display text, rendered as plain React text nodes only; the client clamps again.
  // AI-07 E6f: an unplaced NO_FIT opening row with a nearest-size suggestion shows the suggestion instead of the plain line.
  const resizeBySlot = new Map((proposal.openingResizes ?? []).map((r) => [r.slotId, r]));
  const unmet = (proposal.unmet ?? []).slice(0, 5).map((text) => text.slice(0, 60)).filter((text) => text.trim() !== '');
  // AI-15 (review item 5): a downgrade whose slot the user swapped since ("Başka öner") no longer describes the design.
  const downgrades = (proposal.band?.downgrades ?? [])
    .filter((d) => !selection.swaps[d.slotId])
    .map((d) => products[d.toProductId]?.name)
    .filter((name): name is string => Boolean(name));

  // The headline block and its card. Only real response figures are shown: a targeted move's asked/achieved distance, or the room total
  // before/after (both sides computed from the saved and the merged scene); a whole-room design gets a summary instead.
  const fullRoom = proposal.mode === 'FULL_ROOM';
  const moved = proposal.intentOutcome && proposal.intentOutcome.unchanged !== true && ['satisfied', 'reduced', 'partial'].includes(proposal.intentOutcome.status)
    ? moveFacts(proposal.intentOutcome, figures.merged, products, '').find((f) => f.achievedM > 0 && f.targetM !== undefined && f.targetM > 0)
    : undefined;
  const costChanged = !fullRoom && Math.abs(figures.next.total - figures.current.total) >= 1;
  const currentIds = new Set(currentScene.items.map((item) => item.id));
  const newItemCount = figures.merged.items.filter((item) => !currentIds.has(item.id)).length;
  const keptCount = currentScene.items.filter((item) => {
    const after = figures.merged.items.find((candidate) => candidate.id === item.id);
    return after !== undefined && after.productId === item.productId && Math.abs(after.position.x - item.position.x) < 1e-6 && Math.abs(after.position.y - item.position.y) < 1e-6
      && Math.abs(after.position.z - item.position.z) < 1e-6 && Math.abs(after.rotationY - item.rotationY) < 1e-6;
  }).length;
  const unplacedCount = review.unplaced.length;
  // Move-only proposals (no new product): the subtitle counts what actually moves instead of claiming everything stays put.
  const movedCount = currentScene.items.length - keptCount;
  const moveOnly = !fullRoom && newItemCount === 0 && movedCount > 0 && figures.merged.items.length === currentScene.items.length;
  // The server returned the layout unchanged (and no finish, light or suggestion differs): there is nothing to apply.
  const noChange = noneSelected && !previewError && review.groups.every((group) => group.rows.length === 0);

  const apply = () => {
    if (qualityFloor && !warningSeen) {
      setWarningSeen(true);
      return;
    }
    const result = applySelected();
    if (!result.ok) {
      setApplyError(result.reason);
      return;
    }
    const applied = useAiStore.getState().applied;
    const main = t('editor.ai.applied', { items: applied?.itemCount ?? 0, finishes: applied?.finishCount ?? 0 });
    // AI-20b (web review 2): approved changes to existing items are named, never hidden behind "0 ürün".
    showToast(applied?.suggestionCount ? `${main} ${t('editor.ai.suggestions.applied', { count: applied.suggestionCount })}` : main);
  };

  const detail = (
    <>
      {/* AI-16 F6: the alerts (resume, drift, budget) come first; the optional notes follow them. */}
      <DesignerNotes notes={proposal.notes} />

      <FinishCostsContext.Provider value={finishes}>
        {review.groups.map((group) => (
          <GroupView key={group.key} groupKey={group.key} rows={group.rows} />
        ))}
      </FinishCostsContext.Provider>
      {proposal.unlitFixtureItemIds.length > 0 && (
        <p className="text-xs text-ink-500">{t('editor.ai.unlit', { count: proposal.unlitFixtureItemIds.length })}</p>
      )}

      {review.picked.length > 0 && (
        <section data-testid="ai-group-picked">
          <h3 className="mb-1.5 text-sm font-semibold text-ink-950">{t('editor.ai.groups.picked')}</h3>
          <ul className="space-y-1.5">
            {review.picked.map((row) => (
              <li key={row.id} className="flex items-center gap-3 rounded-xl bg-white p-2.5 text-sm ring-1 ring-ink-200" data-testid={`ai-review-row-${row.id}`}>
                <span className="min-w-0 flex-1 truncate">{products[row.productId ?? '']?.name ?? categoryName(row.slot?.category)}</span>
                <span className="text-xs text-ink-500">{row.unitPrice === null ? t('editor.ai.noPrice') : formatPrice(row.unitPrice)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unmet.length > 0 && (
        <section data-testid="ai-group-unmet">
          <h3 className="mb-1 text-sm font-semibold text-ink-950">{t('editor.ai.unmet.title')}</h3>
          <p className="mb-1.5 text-xs text-ink-500">{t('editor.ai.unmet.hint')}</p>
          <ul className="flex flex-wrap gap-1.5">
            {unmet.map((wishText, index) => (
              <li key={`${index}-${wishText}`} className="max-w-full break-words rounded-full bg-ink-100 px-2.5 py-1 text-xs text-ink-700">
                {wishText}
              </li>
            ))}
          </ul>
        </section>
      )}

      {review.unplaced.length > 0 && (
        <section data-testid="ai-group-unplaced">
          <h3 className="mb-1.5 text-sm font-semibold text-ink-950">{t('editor.ai.groups.unplaced')}</h3>
          <ul className="space-y-1 text-sm text-ink-700">
            {review.unplaced.map((entry, index) => {
              const resize = entry.reason === 'NO_FIT' && entry.itemId === null ? resizeBySlot.get(entry.slotId) : undefined;
              if (resize) return <OpeningResizeRow key={`${entry.slotId}-resize`} resize={resize} />;
              return (
                <li key={`${entry.slotId}-${entry.itemId ?? index}`}>
                  {categoryName(entry.category)} · {t(`editor.ai.unplaced.${entry.reason}`, { defaultValue: t('editor.ai.unplaced.generic') })}
                  {entry.cause ? ` — ${t(`editor.ai.unplacedCause.${entry.cause}`, { defaultValue: '' })}` : ''}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {repairSkipped && <p className="text-xs text-ink-500">{t('editor.ai.repairSkipped')}</p>}
      {overCapacity && <p className="text-xs text-ink-500" role="note" data-testid="ai-over-capacity">{t('editor.ai.warnings.ROOM_OVER_CAPACITY')}</p>}
      {tvRetargeted && <p className="text-xs text-ink-500" role="note" data-testid="ai-tv-retargeted">{t('editor.ai.warnings.TV_RETARGETED')}</p>}
    </>
  );
  // S1-UX phase A2: the financial basis lives in the summary card (never the sticky footer): the budget bar, the over-budget note, the
  // suggestion delta, and one secondary line with the room total and the remaining credits. Room total is left out when a cost card shows it.
  const basis = (
    <div className="mt-1.5" data-testid="ai-basis">
      <p className="text-xs leading-4 text-ink-700" data-testid="ai-total">
        {costChanged ? '' : `${t('editor.ai.totals.design', { total: formatPrice(next.total, next.currency) })} · `}{t('editor.ai.totals.credit', { n: proposal.allowance.remaining })}
      </p>
      {bandMax !== null && (
        <div className="mt-1.5 space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-ink-200" aria-hidden data-testid="ai-budget-bar">
            <div className={cn('h-full', overBudget ? 'bg-warning-600' : 'bg-emerald-500')} style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-ink-700" data-testid="ai-budget">{t('editor.ai.concept.budget', { budget: formatPrice(bandMax) })}</p>
        </div>
      )}
      {overBudget && bandMax !== null && (
        <p className="mt-1 text-xs font-medium text-warning-600" data-testid="ai-over-budget">
          {t('editor.ai.totals.over', { amount: formatPrice(added - bandMax) })}
        </p>
      )}
      {suggestionsOn && (
        <p className="mt-1 text-xs text-ink-700" data-testid="ai-suggestions-total">
          {t('editor.ai.suggestions.totalLine', { amount: signedPrice(suggestionDelta) })}
        </p>
      )}
    </div>
  );

  const cardShell = '[@media(max-height:520px)]:-order-1 rounded-2xl border border-emerald-600/15 bg-emerald-600/[0.06] p-2.5 md:p-4';

  return (
    <div className="flex flex-col gap-2.5 md:gap-4" data-testid="ai-review">
      <header className="space-y-1" data-testid="ai-review-head">
        <div className="flex min-h-7 items-center gap-1.5 md:min-h-11">
          <Sparkles className="size-4 shrink-0 text-emerald-600" aria-hidden />
          <p className="flex-1 text-[11px] font-bold tracking-[0.12em] text-emerald-600" data-testid="ai-review-eyebrow">
            {t(fullRoom ? 'editor.ai.concept.eyebrowRoom' : 'editor.ai.concept.eyebrowLayout')}
          </p>
          <Button type="button" variant="ghost" className="-my-2 min-h-11 shrink-0 rounded-lg px-2 text-xs md:my-0" onClick={() => setConfirm('again')}>
            {t('editor.ai.again')}
          </Button>
        </div>
        <p className="font-display text-[22px] font-bold leading-[1.1] tracking-[-0.025em] text-ink-950 [text-wrap:balance] md:text-[26px]" data-testid="ai-review-title">
          {proposal.summary.title}
        </p>
        <p className="text-sm leading-5 text-ink-700" data-testid="ai-review-subtitle">
          {moveOnly ? t('editor.ai.concept.moves', { count: movedCount }) : keptCount > 0 ? t('editor.ai.concept.keeps', { count: keptCount }) : t('editor.ai.concept.hintToggle')}
        </p>
      </header>

      {replayed && <Alert tone="info">{t('editor.ai.resume.replayed')}</Alert>}
      {noChange && <Alert tone="info"><span data-testid="ai-review-nochange">{t('editor.ai.concept.noChange')}</span></Alert>}
      {drift && <Alert tone="warning">{t('editor.ai.resume.drift')}</Alert>}
      {previewError && <Alert tone="danger">{t(previewError === 'products' ? 'editor.ai.productsMissing' : 'editor.ai.swapFailed')}</Alert>}
      {proposal.band?.belowMin && <Alert tone="warning">{t('editor.ai.belowMin')}</Alert>}
      {downgrades.length > 0 && (
        <Alert tone="info">{t('editor.ai.downgrades', { count: downgrades.length, names: downgrades.join(', ') })}</Alert>
      )}

      {fullRoom ? (
        <section className={cardShell} data-testid="ai-summary-card" aria-label={t('editor.ai.concept.summaryTitle')}>
          <h3 className="sr-only text-sm font-semibold text-ink-950 md:not-sr-only">{t('editor.ai.concept.summaryTitle')}</h3>
          <div className="flex items-end justify-between gap-3 md:mt-1">
            <p className="font-display text-xl font-bold tracking-[-0.02em] text-emerald-600 md:text-2xl" data-testid="ai-summary-items">
              {t('editor.ai.concept.summaryItems', { count: newItemCount })}
            </p>
            <div className="text-right">
              <p className="text-xs text-ink-700">{t('editor.ai.concept.summaryPurchases')}</p>
              <p className="text-lg font-bold text-ink-950" data-testid="ai-summary-purchases">{formatPrice(added)}</p>
            </div>
          </div>
          {basis}
          {(proposal.summary.roomType || proposal.summary.style.length > 0) && (
            <div className="mt-3 flex flex-wrap gap-1.5" data-testid="ai-summary-chips">
              {proposal.summary.roomType && (
                <span className="rounded-full bg-ink-100 px-2.5 py-1 text-xs text-ink-700">
                  {t(`roomType.${proposal.summary.roomType}`, { defaultValue: proposal.summary.roomType })}
                </span>
              )}
              {proposal.summary.style.map((style) => (
                <span key={style} className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-600">{style}</span>
              ))}
            </div>
          )}
        </section>
      ) : moved ? (
        <section className={cardShell} data-testid="ai-compare-card" aria-label={t('editor.ai.concept.compareTitle')}>
          <h3 className="text-sm font-semibold text-ink-950">{moved.name ? `${moved.name} · ${t('editor.ai.concept.compareTitle')}` : t('editor.ai.concept.compareTitle')}</h3>
          <div className="mt-2 flex items-end justify-between gap-3">
            <div>
              <p className="text-xs text-ink-700">{t('editor.ai.concept.requested')}</p>
              <p className="font-display text-2xl font-bold tracking-[-0.02em] text-ink-700" data-testid="ai-compare-before">{formatDistance(moved.targetM!, i18n.language)}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-ink-700">{t('editor.ai.concept.proposed')}</p>
              <p className="font-display text-2xl font-bold tracking-[-0.02em] text-emerald-600" data-testid="ai-compare-after">{formatDistance(moved.achievedM, i18n.language)}</p>
            </div>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-ink-200" aria-hidden>
            <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, Math.max(0, (moved.achievedM / moved.targetM!) * 100))}%` }} />
          </div>
        </section>
      ) : costChanged ? (
        <section className={cardShell} data-testid="ai-compare-card" aria-label={t('editor.ai.concept.costTitle')}>
          <h3 className="text-sm font-semibold text-ink-950">{t('editor.ai.concept.costTitle')}</h3>
          <div className="mt-2 flex items-end justify-between gap-3">
            <div>
              <p className="text-xs text-ink-700">{t('editor.ai.concept.current')}</p>
              <p className="font-display text-2xl font-bold tracking-[-0.02em] text-ink-700" data-testid="ai-compare-before">{formatPrice(figures.current.total, figures.current.currency)}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-ink-700">{t('editor.ai.concept.proposed')}</p>
              <p className="font-display text-2xl font-bold tracking-[-0.02em] text-emerald-600" data-testid="ai-compare-after">{formatPrice(next.total, next.currency)}</p>
            </div>
          </div>
        </section>
      ) : null}
      {!fullRoom && (
        <section className={cardShell} data-testid="ai-basis-card" aria-label={t('editor.ai.concept.summaryPurchases')}>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-xs text-ink-700">{t('editor.ai.concept.summaryPurchases')}</p>
            <p className="text-lg font-bold text-ink-950" data-testid="ai-summary-purchases">{formatPrice(added)}</p>
          </div>
          {basis}
        </section>
      )}
      {isTouchFirst() && (
        <div>
          <Chip active={mode === 'FLOOR_PLAN'} className="h-11" onClick={() => setCameraMode(mode === 'FLOOR_PLAN' ? 'ORBIT' : 'FLOOR_PLAN')}>
            {t('editor.ai.preview.planChip')}
          </Chip>
        </div>
      )}
      {unplacedCount > 0 && (
        <p className="text-xs text-ink-700" data-testid="ai-unplaced-hint">{t('editor.ai.groups.unplaced')}: {unplacedCount}</p>
      )}

      <section data-testid="ai-detail">
        <button
          type="button"
          className="min-h-11 text-sm font-semibold text-emerald-600 underline underline-offset-2"
          aria-expanded={detailOpen}
          aria-controls={detailId}
          data-testid="ai-detail-toggle"
          onClick={() => setDetailOpen((v) => !v)}
        >
          {t(detailOpen ? 'editor.ai.concept.detailHide' : 'editor.ai.concept.detailShow')}
        </button>
        {/* Stays in the DOM when collapsed, so `aria-controls` names an element and the review's switches keep their state. */}
        <div id={detailId} hidden={!detailOpen} className="space-y-4 pt-2">{detail}</div>
      </section>

      {blocks.slice(0, 2).map((issue, index) => (
        <Alert key={`b${index}`} tone="danger">
          {issueText(t as never, issue)}
        </Alert>
      ))}
      {warnings.slice(0, 3).map((issue, index) => (
        <Alert key={`w${index}`} tone="warning">
          {issueText(t as never, issue)}
        </Alert>
      ))}
      {unsafeSuggestion && (
        <div data-testid="ai-suggestion-unsafe">
          <Alert tone="danger">{t('editor.ai.suggestions.unsafe')}</Alert>
        </div>
      )}
      {overQuota > 0 && (
        <Alert tone="danger">{t('editor.ai.quotaItems', { limit: figures.limit, n: overQuota })}</Alert>
      )}
      {applyError && <Alert tone="danger">{t(applyError)}</Alert>}
      {hasUnpriced && <p className="text-xs text-ink-500">{t('editor.ai.noPriceNote')}</p>}

      <footer className="sticky -bottom-[var(--review-pad,1.25rem)] -mx-[var(--review-pad,1.25rem)] space-y-1.5 border-t border-ink-200 bg-ink-50 px-[var(--review-pad,1.25rem)] pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1.5 [@media(max-height:520px)]:space-y-1 [@media(max-height:520px)]:pb-2 [@media(max-height:520px)]:pt-1" data-testid="ai-footer" data-sheet-footer>
        {qualityFloor && (
          <div className="rounded-xl border border-warning-600/40 bg-warning-600/10 pl-3 text-xs text-ink-950" data-testid="ai-warning-row">
            <div className="flex items-center gap-2">
              <TriangleAlert className="size-4 shrink-0 text-warning-700" aria-hidden />
              <p
                id={warningId}
                role="note"
                aria-live="polite"
                data-testid="ai-quality-floor"
                className={cn('min-w-0 flex-1 py-1.5 font-medium', !warningOpen && 'truncate')}
              >
                {t('editor.ai.warnings.LAYOUT_QUALITY_FLOOR')}
              </p>
              <button
                type="button"
                className="-my-1 min-h-11 shrink-0 px-3 text-xs font-bold text-warning-700 underline underline-offset-2"
                aria-expanded={warningOpen}
                aria-controls={warningId}
                data-testid="ai-warning-detail"
                onClick={() => setWarningOpen((v) => !v)}
              >
                {t(warningOpen ? 'editor.ai.concept.warningLess' : 'editor.ai.concept.warningDetail')}
              </button>
            </div>
            {warningSeen && <p role="status" className="pb-1.5 pr-3 font-semibold" data-testid="ai-warning-ack">{t('editor.ai.decision.ackHint')}</p>}
          </div>
        )}
        {confirm === 'discard' && (
          <Alert tone="warning">
            <p>{t('editor.ai.confirm.discard')}</p>
            <div className="mt-2 flex gap-2">
              <Button type="button" size="sm" variant="danger" className="min-h-11" onClick={discard}>
                {t('editor.ai.discard')}
              </Button>
              <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => setConfirm(null)}>
                {t('editor.ai.consent.no')}
              </Button>
            </div>
          </Alert>
        )}
        {confirm === 'again' && (
          <Alert tone="warning">
            <p>{t('editor.ai.confirm.again')}</p>
            <div className="mt-2 flex gap-2">
              <Button type="button" size="sm" className="min-h-11" onClick={again} data-testid="ai-again-confirm">
                {t('editor.ai.again')}
              </Button>
              <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => setConfirm(null)}>
                {t('editor.ai.consent.no')}
              </Button>
            </div>
          </Alert>
        )}
        <div className="flex gap-2">
          <Button
            type="button"
            variant="secondary"
            className="min-h-11 shrink-0 px-5"
            data-testid="ai-discard"
            onClick={() => (noneSelected ? discard() : setConfirm('discard'))}
          >
            {t('editor.ai.discard')}
          </Button>
          <Button type="button" className="min-h-11 flex-1 bg-emerald-600 text-base hover:bg-emerald-500 disabled:bg-ink-300" disabled={!canApply} onClick={apply} aria-describedby={qualityFloor ? warningId : undefined} data-testid="ai-apply">
            <Check className="size-5 shrink-0" aria-hidden />
            {qualityFloor && warningSeen ? t('editor.ai.decision.applyAnyway') : t('editor.ai.apply')}
          </Button>
        </div>
      </footer>
    </div>
  );
}
