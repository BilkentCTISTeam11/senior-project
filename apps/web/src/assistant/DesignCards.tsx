import { useLocation, useNavigate } from 'react-router';
import { AlertCircle, ArrowDown, Check, DoorOpen, LayoutGrid, PaintRoller, Repeat2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useCategoryNameBySlug } from '../catalog/categories.api';
import { useEditorStore } from '../editor/editor.store';
import { useAiPanelStore, type ChatPlacementIntent } from '../editor/ai-panel/ai-panel.store';
import { useAuthStore } from '../auth/auth.store';
import { materialByKey } from '../editor/materials';
import { cardChip, cardShell, ctaPrimary, safeImage } from './styles';
import type { BudgetSplit, ChatMessage, Fit, Placement, WallFinishPaint } from './chat.api';

const uuid = z.string().uuid();
const product = z.object({
  id: uuid,
  slug: z.string().max(200),
  name: z.string().max(160),
  price: z.number().finite(),
  currency: z.string().max(10),
  vendor: z.string().max(160),
  category: z.string().max(160),
  dimsCm: z.unknown(),
  colours: z.array(z.string()).max(10),
  styleTags: z.array(z.string()).max(10),
  image: z.string().nullable(),
});
const hex = z.string().regex(/^#[0-9a-f]{6}$/);
const wallFinishPaint = z.discriminatedUnion('source', [
  z.object({ source: z.literal('product'), productId: uuid, slug: z.string().max(200), name: z.string().max(160), vendor: z.string().max(160), image: z.string().nullable(), hex, key: z.string().min(1).max(80), deltaE: z.number().finite().nonnegative() }),
  z.object({ source: z.literal('library'), key: z.string().min(1).max(80), hex, deltaE: z.number().finite().nonnegative() }),
]);
const placementSchema = z.union([
  z.object({ designId: uuid, kind: z.literal('place').optional(), products: z.array(product).min(1).max(6) }),
  z.object({ designId: uuid, kind: z.literal('rearrange'), products: z.tuple([]), note: z.string().max(200).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional() }),
  z.object({ designId: uuid, kind: z.literal('replace'), itemId: z.string().min(1).max(128), product, itemName: z.string().max(160).optional() }),
  z.object({ designId: uuid, kind: z.literal('opening_product'), opening: z.object({ id: z.string().min(1).max(64), type: z.enum(['DOOR', 'WINDOW']), wallNumber: z.number().int().min(1).max(40).nullable(), widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive(), sillCm: z.number().finite().nonnegative() }),
    product, fit: z.enum(['fits', 'resize']), resizeTo: z.object({ widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive() }).optional(), sillKeptCm: z.number().finite().nonnegative().optional(), sillSetCm: z.number().finite().nonnegative().optional(), replaces: z.string().max(160).optional() }),
  z.object({ designId: uuid, kind: z.literal('wall_finish'), walls: z.array(z.number().int().min(1).max(40)).min(1).max(40), allWalls: z.boolean(), requestedHex: hex.nullable(), paint: wallFinishPaint }),
]);
const fitSchema = z.object({
  designId: uuid,
  productId: uuid,
  fits: z.boolean(),
  reasons: z.array(z.string().max(200)).max(10),
});
const budgetSchema = z.object({
  budgetTry: z.number().finite().nonnegative(),
  rows: z
    .array(z.object({ category: z.string().max(120), shareTry: z.number().finite().nonnegative() }))
    .min(1)
    .max(20),
});
export const parsePlacement = (value: unknown): Placement | undefined =>
  placementSchema.safeParse(value).data;
export const parseFit = (value: unknown): Fit | undefined => fitSchema.safeParse(value).data;
export const parseBudget = (value: unknown): BudgetSplit | undefined =>
  budgetSchema.safeParse(value).data;
const reasons = [
  'UNKNOWN_DIMENSIONS',
  'ROOM_TOO_SMALL',
  'INSUFFICIENT_FREE_FLOOR',
  'WALKWAY_TIGHT',
  'DOOR_TOO_NARROW',
  'ROUGH_CHECK_ONLY',
];

/** A pending card is inert until its button is clicked. The editor owns proposal, review and apply. */
export function DesignCards({
  message,
  onPlacementConfirmed,
}: {
  message: ChatMessage;
  onPlacementConfirmed?: () => void;
}) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const userId = useAuthStore((state) => state.principal?.id);
  return (
    <div className="mt-3 space-y-3 empty:hidden">
      {message.placement && userId && (
        <PlacementCard placement={message.placement} userId={userId} onConfirm={onPlacementConfirmed} navigate={navigate} />
      )}
      {message.fit && (
        <section className={cardShell} aria-label={t('assistant.design.fit')}>
          <div className="flex items-start gap-3">
            <span
              className={`${cardChip} ${message.fit.fits ? 'bg-success-600/10 text-success-600' : 'bg-warning-600/10 text-warning-700'}`}
            >
              {message.fit.fits ? (
                <Check aria-hidden className="size-4" />
              ) : (
                <AlertCircle aria-hidden className="size-4" />
              )}
            </span>
            <div className="min-w-0 pt-1.5">
              <p className="font-semibold text-ink-950">
                {t(message.fit.fits ? 'assistant.design.fits' : 'assistant.design.doesNotFit')}
              </p>
              <ul className="mt-1 list-disc pl-4 text-xs text-ink-700">
                {message.fit.reasons
                  .filter((reason) => reasons.includes(reason))
                  .map((reason) => (
                    <li key={reason}>{t(`assistant.design.reasons.${reason}`)}</li>
                  ))}
              </ul>
            </div>
          </div>
        </section>
      )}
      {message.budget && <BudgetTable budget={message.budget} />}
    </div>
  );
}

/** Same navigation as the placement card: straight to the open editor, or into it with the confirmed intent. */
function handOff(intent: ChatPlacementIntent, designId: string, location: ReturnType<typeof useLocation>, navigate: ReturnType<typeof useNavigate>) {
  const editor = useEditorStore.getState();
  if (location.pathname === `/editor/${designId}` && editor.designId === designId && editor.scene && !editor.readOnly) {
    editor.openSheet('ai');
    useAiPanelStore.getState().requestPlacement(intent);
  } else navigate(`/editor/${encodeURIComponent(designId)}`, { state: { chatPlacement: intent } });
}

/** Name of the paint on a wall-finish card: a vendor product keeps its own name; a library paint uses the editor's translated name. */
function usePaintName(paint: WallFinishPaint): string {
  const { t } = useTranslation();
  return paint.source === 'product' ? paint.name : t(`editor.materials.${materialByKey(paint.key).nameKey}`);
}

function WallFinishCard({ placement, userId, onConfirm, navigate }: {
  placement: Extract<Placement, { kind: 'wall_finish' }>; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const name = usePaintName(placement.paint);
  const close = placement.requestedHex !== null && placement.paint.deltaE > 2.5;
  const where = placement.allWalls ? t('assistant.design.wallFinishAll') : t('assistant.design.wallFinishWalls', { walls: placement.walls.join(', '), count: placement.walls.length });
  return (
    <section className={cardShell} aria-label={t('assistant.design.wallFinish')}>
      <div className="flex items-start gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><PaintRoller aria-hidden className="size-4" /></span>
        <p className="pt-1.5 font-semibold text-ink-950">{t('assistant.design.wallFinishPending')}</p>
      </div>
      <div className="mt-2 flex items-center gap-3 text-ink-900">
        {placement.requestedHex && close && <>
          <span data-testid="wall-finish-requested" aria-hidden className="size-8 shrink-0 rounded-full border border-ink-200" style={{ backgroundColor: placement.requestedHex }} />
          <span aria-hidden className="text-ink-500">→</span>
        </>}
        <span data-testid="wall-finish-swatch" aria-hidden className="size-8 shrink-0 rounded-full border border-ink-200" style={{ backgroundColor: placement.paint.hex }} />
        <span className="min-w-0">
          <span className="block font-medium">{name}</span>
          <span className="block text-xs text-ink-700">{where}{placement.paint.source === 'product' ? ` · ${placement.paint.vendor}` : ''}</span>
        </span>
      </div>
      {close && <p className="mt-2 text-xs text-ink-700">{t('assistant.design.wallFinishClose')}</p>}
      <p className="my-3 text-xs text-ink-700">{t('assistant.design.wallFinishHint')}</p>
      <button className={`${ctaPrimary} w-full sm:w-auto`} onClick={() => {
        const intent: ChatPlacementIntent = { designId: placement.designId, userId, kind: 'wall_finish', walls: placement.walls, allWalls: placement.allWalls,
          paint: placement.paint.source === 'product' ? { source: 'product', productId: placement.paint.productId, key: placement.paint.key } : { source: 'library', key: placement.paint.key } };
        handOff(intent, placement.designId, location, navigate);
        onConfirm?.();
      }}>{t('assistant.design.wallFinishApply')}</button>
    </section>
  );
}

const cm = (n: number, locale: string) => n.toLocaleString(locale, { maximumFractionDigits: 1 });

/** Door/window card: names the opening, says plainly whether the opening is resized and what happens to the sill, then hands the product to the editor's own opening-product path. */
function OpeningProductCard({ placement, userId, onConfirm, navigate }: {
  placement: Extract<Placement, { kind: 'opening_product' }>; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const { opening, product } = placement;
  const kind = t(`assistant.design.opening.${opening.type}`);
  const where = opening.wallNumber ? t('assistant.design.openingOnWall', { kind, wall: opening.wallNumber }) : t('assistant.design.openingInterior', { kind });
  const size = (w: number, h: number) => `${cm(w, i18n.language)} × ${cm(h, i18n.language)} cm`;
  return (
    <section className={cardShell} aria-label={t('assistant.design.openingProduct')}>
      <div className="flex items-start gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><DoorOpen aria-hidden className="size-4" /></span>
        <p className="pt-1.5 font-semibold text-ink-950">{t('assistant.design.openingProductPending')}</p>
      </div>
      <div className="mt-2 flex items-center gap-2 text-ink-900">
        {safeImage(product.image) && <img alt="" src={product.image} loading="lazy" className="size-10 shrink-0 rounded-md bg-ink-100 object-cover" />}
        <span className="min-w-0">
          <span className="block font-medium">{product.name}</span>
          <span className="block text-xs text-ink-700">{where} · {size(opening.widthCm, opening.heightCm)}{placement.replaces ? ` · ${t('assistant.design.openingReplaces', { name: placement.replaces })}` : ''}</span>
        </span>
      </div>
      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-ink-700">
        <li data-testid="opening-fit">{placement.resizeTo
          ? t('assistant.design.openingResize', { size: size(placement.resizeTo.widthCm, placement.resizeTo.heightCm) })
          : t('assistant.design.openingFits')}</li>
        {placement.sillKeptCm !== undefined && <li>{t('assistant.design.openingSillKept', { cm: cm(placement.sillKeptCm, i18n.language) })}</li>}
        {placement.sillSetCm !== undefined && <li>{t('assistant.design.openingSillSet', { cm: cm(placement.sillSetCm, i18n.language) })}</li>}
      </ul>
      <p className="my-3 text-xs text-ink-700">{t('assistant.design.openingHint')}</p>
      <button className={`${ctaPrimary} w-full sm:w-auto`} onClick={() => {
        handOff({ designId: placement.designId, userId, kind: 'opening_product', openingId: opening.id, productId: product.id }, placement.designId, location, navigate);
        onConfirm?.();
      }}>{t('assistant.design.openingApply')}</button>
    </section>
  );
}

function PlacementCard({ placement, userId, onConfirm, navigate }: {
  placement: Placement; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  if (placement.kind === 'wall_finish') return <WallFinishCard placement={placement} userId={userId} onConfirm={onConfirm} navigate={navigate} />;
  if (placement.kind === 'opening_product') return <OpeningProductCard placement={placement} userId={userId} onConfirm={onConfirm} navigate={navigate} />;
  const label = placement.kind === 'rearrange' ? t('assistant.design.rearrange')
    : placement.kind === 'replace' ? t('assistant.design.replace', { from: placement.itemName ?? t('assistant.design.item'), to: placement.product.name })
    : t('assistant.design.placement');
  const products = placement.kind === 'replace' ? [placement.product] : placement.products;
  const confirm = () => {
        const intent: ChatPlacementIntent = { designId: placement.designId, userId, ...(placement.kind === 'replace'
          ? { kind: 'replace', itemId: placement.itemId, productId: placement.product.id }
          : placement.kind === 'rearrange' ? { kind: 'rearrange', ...(placement.note ? { note: placement.note } : {}), ...(placement.moveItemIds?.length ? { moveItemIds: placement.moveItemIds, ...(placement.moveReferenceItemId ? { moveReferenceItemId: placement.moveReferenceItemId } : {}) } : {}) }
          : { kind: 'place', productIds: placement.products.map((item) => item.id) }) };
        const editor = useEditorStore.getState();
        if (location.pathname === `/editor/${placement.designId}` && editor.designId === placement.designId && editor.scene && !editor.readOnly) {
          editor.openSheet('ai');
          useAiPanelStore.getState().requestPlacement(intent);
        } else navigate(`/editor/${encodeURIComponent(placement.designId)}`, { state: { chatPlacement: intent } });
        onConfirm?.();
      };
  // Replace: a compact "now -> new" comparison and a short action; long catalogue names stay in their rows (clamped), never in the button.
  if (placement.kind === 'replace') return (
    <section className={cardShell} aria-label={label}>
      <div className="flex items-center gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><Repeat2 aria-hidden className="size-4" /></span>
        <p className="font-semibold text-ink-950">{t('assistant.design.replaceTitle')}</p>
      </div>
      <div className="mt-3 overflow-hidden rounded-xl border border-ink-200 bg-white">
        <div className="flex items-start gap-3 px-3 py-2.5">
          <span className="mt-0.5 w-12 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-ink-600">{t('assistant.design.replaceCurrent')}</span>
          <span className="line-clamp-2 min-w-0 text-sm text-ink-700" title={placement.itemName}>{placement.itemName ?? t('assistant.design.item')}</span>
        </div>
        <div className="relative border-t border-ink-100">
          <span aria-hidden className="absolute -top-3 left-1/2 flex size-6 -translate-x-1/2 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-600"><ArrowDown className="size-3.5" /></span>
        </div>
        <div className="flex items-start gap-3 bg-emerald-100/40 px-3 py-2.5">
          <span className="mt-0.5 w-12 shrink-0 text-[11px] font-semibold uppercase tracking-wide text-emerald-600">{t('assistant.design.replaceNew')}</span>
          {safeImage(placement.product.image) && <img alt="" src={placement.product.image} loading="lazy" className="size-10 shrink-0 rounded-lg bg-ink-100 object-cover" />}
          <span className="line-clamp-2 min-w-0 text-sm font-medium text-ink-950" title={placement.product.name}>{placement.product.name}</span>
        </div>
      </div>
      <p className="my-3 text-xs text-ink-700">{t('assistant.design.replaceHint')}</p>
      <button type="button" aria-label={label} className={`${ctaPrimary} w-full sm:w-auto`} onClick={confirm}>{t('assistant.design.replaceCta')}</button>
    </section>
  );
  return (
    <section className={cardShell} aria-label={label}>
      <div className="flex items-start gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><LayoutGrid aria-hidden className="size-4" /></span>
        <p className="pt-1.5 font-semibold text-ink-950">{placement.kind === 'replace' ? label : t('assistant.design.pending')}</p>
      </div>
      <ul className="mt-2 space-y-1 text-ink-900">
        {products.map((item) => <li key={item.id} className="flex items-center gap-2">
          {safeImage(item.image) && <img alt="" src={item.image} loading="lazy" className="size-8 shrink-0 rounded-md bg-ink-100 object-cover" />}
          <span className="min-w-0">{item.name}</span>
        </li>)}
      </ul>
      {placement.kind === 'rearrange' && placement.note && <p className="mt-2 text-sm text-ink-900">{placement.note}</p>}
      <p className="my-3 text-xs text-ink-700">{t(placement.kind === 'replace' ? 'assistant.design.replaceHint' : 'assistant.design.reviewHint')}</p>
      <button className={`${ctaPrimary} w-full sm:w-auto`} onClick={confirm}>{label}</button>
    </section>
  );
}

function BudgetTable({ budget }: { budget: BudgetSplit }) {
  const { t, i18n } = useTranslation();
  const categoryName = useCategoryNameBySlug();
  return (
    <div className={cardShell}>
      <table className="w-full text-left text-sm tabular-nums">
        <caption className="pb-2 text-left font-semibold text-ink-950">
          {t('assistant.design.budget')}
        </caption>
        <thead>
          <tr>
            <th scope="col" className="border-b border-ink-200 py-2 text-xs font-medium text-ink-700">
              {t('assistant.design.category')}
            </th>
            <th
              scope="col"
              className="border-b border-ink-200 py-2 text-right text-xs font-medium text-ink-700"
            >
              {t('assistant.design.share')}
            </th>
          </tr>
        </thead>
        <tbody>
          {budget.rows.map((row) => (
            <tr key={row.category}>
              <th scope="row" className="py-1.5 pr-3 font-normal text-ink-900">
                {categoryName(row.category)}
                <div aria-hidden className="mt-1 h-1 rounded-full bg-ink-100">
                  <div
                    className="h-1 rounded-full bg-emerald-500"
                    style={{
                      width: `${budget.budgetTry > 0 ? Math.min(100, (row.shareTry / budget.budgetTry) * 100) : 0}%`,
                    }}
                  />
                </div>
              </th>
              <td className="py-1.5 text-right align-top text-ink-900">
                {row.shareTry.toLocaleString(i18n.language, { style: 'currency', currency: 'TRY' })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
