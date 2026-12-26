import { useLocation, useNavigate } from 'react-router';
import { AlertCircle, Check, DoorOpen, LayoutGrid, PaintRoller, Sofa } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useCategoryNameBySlug } from '../catalog/categories.api';
import { useEditorStore } from '../editor/editor.store';
import { cardKey, needsProposalView, useAiPanelStore, type ChatPlacementIntent } from '../editor/ai-panel/ai-panel.store';
import { useAuthStore } from '../auth/auth.store';
import { materialByKey } from '../editor/materials';
import { itemNamer, requestedPlanView, planProposalSchema } from '../editor/ai/planView';
import { clauseLabel } from '../editor/ai/intentOutcome';
import { roomDesignFields, roomDesignInsufficient } from '../editor/ai/roomDesignIntent';
import { useAiAllowance } from '../editor/sheets/AiUpsell';
import { useMe, usePlanCatalogue } from '../auth/auth.api';
import { formatPrice } from '../catalog/catalog.api';
import { ApplyFooter } from './ApplyFooter';
import { PlanSummary } from './PlanSummary';
import { RemoveCard } from './RemoveCard';
import { ReplaceCard } from './ReplaceCard';
import { cardChip, cardShell, safeImage } from './styles';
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
const replaceCurrent = z.object({ price: z.number().finite().nonnegative().optional(), currency: z.string().max(10).optional(),
  dimsCm: z.object({ width: z.number().finite().positive(), depth: z.number().finite().positive(), height: z.number().finite().positive() }).optional() });
const removeItemCard = z.object({ itemId: z.string().min(1).max(128), name: z.string().max(160), image: z.string().nullable(), price: z.number().finite().nonnegative().optional() });
const destinationHint = z.object({ kind: z.string().min(1).max(64), referenceId: z.string().min(1).max(128).optional(), direction: z.string().min(1).max(64).optional(), frame: z.string().min(1).max(32).optional(), amount: z.string().min(1).max(64).optional(), distanceM: z.number().finite().positive().max(100).optional() });
const canonicalClause = z.object({ kind: z.string().min(1).max(64), referenceId: z.string().min(1).max(128).optional(), otherReferenceId: z.string().min(1).max(128).optional(), direction: z.string().min(1).max(64).optional(), frame: z.string().min(1).max(32).optional(), amount: z.string().min(1).max(64).optional(), distanceM: z.number().finite().min(0).max(100).optional(), /* FIX-01 Part 6: the resolved members of beside / against_wall / rotate (strict values: the server resolved them) */ side: z.enum(['left', 'right', 'both']).optional(), gapM: z.number().finite().min(0).max(2).optional(), openingId: z.string().min(1).max(128).optional(), wallIndex: z.number().int().min(0).max(39).optional(), cornerIndex: z.number().int().min(0).max(199).optional(), deg: z.number().finite().min(-360).max(360).optional() });
const canonicalDestination = z.array(canonicalClause).min(1).max(2);
const userRequest = z.string().min(1).max(2000);
const extraConstraints = z.array(z.string().min(1).max(60)).min(1).max(4);
const keepItemIds = z.array(z.string().min(1).max(128)).min(1).max(8);
const placementSchema = z.union([
  z.object({ designId: uuid, kind: z.literal('place').optional(), note: z.string().max(200).optional(), products: z.array(product.extend({ quantity: z.number().int().min(2).max(12).optional() })).min(1).max(6) }),
  z.object({ designId: uuid, kind: z.literal('rearrange'), designVersion: z.number().int().min(0).optional(), arrangeVariant: z.literal('different').optional(), products: z.array(product.extend({ quantity: z.number().int().min(2).max(12).optional() })).max(6), note: z.string().max(200).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional(), moveReferenceItemIds: z.tuple([z.string().min(1).max(128), z.string().min(1).max(128)]).optional(), seatingIntent: z.enum(['auto', 'tv', 'conversation']).optional(), destinationHint: destinationHint.optional(), canonicalDestination: canonicalDestination.optional(), userRequest: userRequest.optional(), extraConstraints: extraConstraints.optional(), keepItemIds: keepItemIds.optional(), planProposal: planProposalSchema.optional() }),
  z.object({ designId: uuid, kind: z.literal('replace'), itemId: z.string().min(1).max(128), product, itemName: z.string().max(160).optional(), current: replaceCurrent.optional() }),
  z.object({ designId: uuid, kind: z.literal('remove'), items: z.array(removeItemCard).min(1).max(8), alsoRemoved: z.array(removeItemCard).max(40).optional(), saving: z.number().finite().positive().optional(), currency: z.string().max(10).optional() }),
  z.object({ designId: uuid, kind: z.literal('opening_product'), opening: z.object({ id: z.string().min(1).max(64), type: z.enum(['DOOR', 'WINDOW']), wallNumber: z.number().int().min(1).max(40).nullable(), widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive(), sillCm: z.number().finite().nonnegative() }),
    product, fit: z.enum(['fits', 'resize']), resizeTo: z.object({ widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive() }).optional(), sillKeptCm: z.number().finite().nonnegative().optional(), sillSetCm: z.number().finite().nonnegative().optional(), replaces: z.string().max(160).optional() }),
  z.object({ designId: uuid, kind: z.literal('room_design'), ...roomDesignFields, designVersion: z.number().int().min(0) }),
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
  'ROOM_SHAPE_UNCERTAIN',
  'ONLY_AT_AN_ANGLE',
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
        <PlacementCard placement={message.placement} cardId={message.id} userId={userId} onConfirm={onPlacementConfirmed} navigate={navigate} />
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
function handOff(intent: ChatPlacementIntent, designId: string, location: ReturnType<typeof useLocation>, navigate: ReturnType<typeof useNavigate>, onConfirm?: () => void): boolean {
  const editor = useEditorStore.getState();
  const inEditor = location.pathname === `/editor/${designId}` && editor.designId === designId && Boolean(editor.scene) && !editor.readOnly;
  if (inEditor) {
    // Only the proposal form needs the AI sheet brought up (openSheet('ai') also selects the proposal view); a direct apply stays in the chat.
    if (needsProposalView(intent)) editor.openSheet('ai');
    useAiPanelStore.getState().requestPlacement(intent);
  } else navigate(`/editor/${encodeURIComponent(designId)}`, { state: { chatPlacement: intent } });
  onConfirm?.();
  return inEditor;
}

/** Name of the paint on a wall-finish card: a vendor product keeps its own name; a library paint uses the editor's translated name. */
function usePaintName(paint: WallFinishPaint): string {
  const { t } = useTranslation();
  return paint.source === 'product' ? paint.name : t(`editor.materials.${materialByKey(paint.key).nameKey}`);
}

function WallFinishCard({ placement, cardId, userId, onConfirm, navigate }: {
  placement: Extract<Placement, { kind: 'wall_finish' }>; cardId: string; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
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
      <ApplyFooter outcomeKey={cardKey(cardId)} designId={placement.designId}
        cta={t('assistant.design.wallFinishApply')} hint={t('assistant.design.wallFinishHint')} applyingKey="assistant.design.wallFinishing" doneKey="assistant.design.wallFinishDone" testId="wall-finish" undo
        confirm={() => handOff({ designId: placement.designId, userId, cardId, kind: 'wall_finish', walls: placement.walls, allWalls: placement.allWalls,
          paint: placement.paint.source === 'product' ? { source: 'product', productId: placement.paint.productId, key: placement.paint.key } : { source: 'library', key: placement.paint.key } },
          placement.designId, location, navigate, onConfirm)} />
    </section>
  );
}

const cm = (n: number, locale: string) => n.toLocaleString(locale, { maximumFractionDigits: 1 });

/** Door/window card: names the opening, says plainly whether the opening is resized and what happens to the sill, then hands the product to the editor's own opening-product path. */
function OpeningProductCard({ placement, cardId, userId, onConfirm, navigate }: {
  placement: Extract<Placement, { kind: 'opening_product' }>; cardId: string; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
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
      <ApplyFooter outcomeKey={cardKey(cardId)} designId={placement.designId}
        cta={t('assistant.design.openingApply')} hint={t('assistant.design.openingHint')} applyingKey="assistant.design.openingApplying" doneKey="assistant.design.openingDone" testId="opening" undo
        confirm={() => handOff({ designId: placement.designId, userId, cardId, kind: 'opening_product', openingId: opening.id, productId: product.id }, placement.designId, location, navigate, onConfirm)} />
    </section>
  );
}

/** RD-1: whole-room design card. It states what the review can change and what it costs, then hands the server-built brief to the editor's "Odayı tasarla" review (never auto-applied). */
function RoomDesignCard({ placement, cardId, userId, onConfirm, navigate }: {
  placement: Extract<Placement, { kind: 'room_design' }>; cardId: string; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const allowance = useAiAllowance();
  // Only once the profile and the plan catalogue are loaded (no false warning while loading).
  const me = useMe().data;
  const catalogue = usePlanCatalogue().data;
  const insufficient = roomDesignInsufficient(me, catalogue);
  return (
    <section className={cardShell} aria-label={t('assistant.design.roomDesign.title')} data-testid="room-design-card" data-chat-card>
      <div className="flex items-start gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><Sofa aria-hidden className="size-4" /></span>
        <p className="pt-1.5 font-semibold text-ink-950">{t('assistant.design.roomDesign.pending')}</p>
      </div>
      <p data-testid="room-design-brief" className="mt-2 line-clamp-3 text-sm text-ink-900">{placement.brief}</p>
      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-ink-700">
        <li>{t('assistant.design.roomDesign.changes')}</li>
        <li>{t('assistant.design.roomDesign.openings')}</li>
        {placement.style && <li data-testid="room-design-style">{t('assistant.design.roomDesign.style', { style: placement.style })}</li>}
        {placement.budgetMaxTry !== undefined && <li data-testid="room-design-budget">{t('assistant.design.roomDesign.budget', { amount: formatPrice(placement.budgetMaxTry) })}</li>}
        {allowance.roomDesignCost !== null && <li data-testid="room-design-cost">{t('assistant.design.roomDesign.cost', { n: allowance.roomDesignCost })}</li>}
      </ul>
      {insufficient && <p role="alert" data-testid="room-design-insufficient" className="mt-2 text-xs font-medium text-warning-800">{t('assistant.design.roomDesign.insufficient')}</p>}
      <ApplyFooter outcomeKey={cardKey(cardId)} designId={placement.designId}
        cta={t('assistant.design.roomDesign.apply')} hint={t('assistant.design.roomDesign.hint')} applyingKey="assistant.design.roomDesign.opening" doneKey="assistant.design.roomDesign.opened" testId="room-design" undo={false} disabled={insufficient}
        confirm={() => handOff({ designId: placement.designId, userId, cardId, kind: 'room_design', designVersion: placement.designVersion, brief: placement.brief,
          ...(placement.style ? { style: placement.style } : {}), ...(placement.budgetMaxTry !== undefined ? { budgetMaxTry: placement.budgetMaxTry } : {}) }, placement.designId, location, navigate, onConfirm)} />
    </section>
  );
}

function PlacementCard({ placement, cardId, userId, onConfirm, navigate }: {
  placement: Placement; cardId: string; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  if (placement.kind === 'wall_finish') return <WallFinishCard placement={placement} cardId={cardId} userId={userId} onConfirm={onConfirm} navigate={navigate} />;
  if (placement.kind === 'room_design') return <RoomDesignCard placement={placement} cardId={cardId} userId={userId} onConfirm={onConfirm} navigate={navigate} />;
  if (placement.kind === 'opening_product') return <OpeningProductCard placement={placement} cardId={cardId} userId={userId} onConfirm={onConfirm} navigate={navigate} />;
  const label = placement.kind === 'rearrange' ? t('assistant.design.rearrange')
    : placement.kind === 'replace' ? t('assistant.design.replace', { from: placement.itemName ?? t('assistant.design.item'), to: placement.product.name })
    : placement.kind === 'remove' ? t('assistant.design.remove', { names: placement.items.map((item) => item.name).join(', ') })
    : t('assistant.design.placement');
  /** True when the intent was queued in the open editor (applied there); false when it navigates to the editor instead. */
  const confirm = (): boolean => {
        const productIds = 'products' in placement ? placement.products.flatMap((item) => Array.from({ length: item.quantity ?? 1 }, () => item.id)).slice(0, 12) : [];
        const intent: ChatPlacementIntent = { designId: placement.designId, userId, ...(placement.kind === 'replace'
          ? { kind: 'replace', itemId: placement.itemId, productId: placement.product.id }
          : placement.kind === 'remove' ? { kind: 'remove', itemIds: placement.items.map((item) => item.itemId) }
          : placement.kind === 'rearrange' ? { kind: 'rearrange', cardId, ...(placement.designVersion !== undefined ? { designVersion: placement.designVersion } : {}), ...(placement.arrangeVariant ? { arrangeVariant: placement.arrangeVariant } : {}), ...(productIds.length ? { productIds } : {}), ...(placement.note ? { note: placement.note } : {}), ...(placement.planProposal ? { planProposal: placement.planProposal } : {}), ...(placement.moveItemIds?.length ? { moveItemIds: placement.moveItemIds, ...(placement.moveReferenceItemIds ? { moveReferenceItemIds: placement.moveReferenceItemIds } : placement.moveReferenceItemId ? { moveReferenceItemId: placement.moveReferenceItemId } : {}), ...(placement.destinationHint ? { destinationHint: placement.destinationHint } : {}), ...(placement.canonicalDestination?.length ? { canonicalDestination: placement.canonicalDestination } : {}), ...(placement.extraConstraints?.length ? { extraConstraints: placement.extraConstraints } : {}), ...(placement.userRequest ? { userRequest: placement.userRequest } : {}), ...(placement.keepItemIds?.length ? { keepItemIds: placement.keepItemIds } : {}) } : {}), ...(placement.seatingIntent && placement.seatingIntent !== 'auto' ? { seatingIntent: placement.seatingIntent } : {}) }
          : { kind: 'place', cardId, ...(placement.note ? { note: placement.note } : {}), productIds }) };
        const editor = useEditorStore.getState();
        const inEditor = location.pathname === `/editor/${placement.designId}` && editor.designId === placement.designId && Boolean(editor.scene) && !editor.readOnly;
        if (inEditor) {
          useAiPanelStore.getState().requestPlacement(intent);
        } else navigate(`/editor/${encodeURIComponent(placement.designId)}`, { state: { chatPlacement: intent } });
        onConfirm?.();
        return inEditor;
      };
  if (placement.kind === 'replace') return <ReplaceCard placement={placement} label={label} confirm={confirm} />;
  if (placement.kind === 'remove') return <RemoveCard placement={placement} label={label} confirm={confirm} />;
  return (
    <section className={cardShell} aria-label={label} data-testid={placement.kind === 'rearrange' && placement.planProposal ? 'plan-card' : undefined}>
      <div className="flex items-start gap-3">
        <span className={`${cardChip} bg-emerald-100 text-emerald-600`}><LayoutGrid aria-hidden className="size-4" /></span>
        <p className="pt-1.5 font-semibold text-ink-950">{t('assistant.design.pending')}</p>
      </div>
      <ul className="mt-2 space-y-1 text-ink-900">
        {placement.products.map((item) => <li key={item.id} className="flex items-center gap-2">
          {safeImage(item.image) && <img alt="" src={item.image} loading="lazy" className="size-8 shrink-0 rounded-md bg-ink-100 object-cover" />}
          <span className="min-w-0">{item.name}</span>
          {(item.quantity ?? 1) > 1 && <span data-testid="place-quantity" className="shrink-0 font-semibold text-ink-950">×{item.quantity}</span>}
        </li>)}
      </ul>
      {(placement.kind === 'rearrange' || placement.kind === 'place' || placement.kind === undefined) && placement.note && <p className="mt-2 text-sm text-ink-900">{placement.note}</p>}
      {placement.kind === 'rearrange' && !placement.planProposal && placement.canonicalDestination?.some((clause) => clauseLabel(t, clause)) && (
        <ul className="mt-1 text-xs text-ink-700" data-testid="clause-labels">{placement.canonicalDestination.flatMap((clause, index) => { const text = clauseLabel(t, clause); return text ? [<li key={index}>{text}</li>] : []; })}</ul>)}
      {placement.kind === 'rearrange' && placement.planProposal && <RequestedPlan plan={placement.planProposal} designId={placement.designId} cardId={cardId} />}
      <ApplyFooter outcomeKey={cardKey(cardId)} designId={placement.designId}
        cta={label} hint={t('assistant.design.placeHint')} applyingKey="assistant.design.proposalOpening" doneKey="assistant.design.proposalPlaced" testId="proposal" undo skeleton confirm={confirm} />
    </section>
  );
}

/** S2.3: the actions a plan card asks for (names from the open editor when it holds this design; before the result is known). */
function RequestedPlan({ plan, designId, cardId }: { cardId: string; plan: NonNullable<Extract<Placement, { kind: 'rearrange' }>['planProposal']>; designId: string }) {
  const { t } = useTranslation();
  const scene = useEditorStore((state) => state.designId === designId ? state.scene : null);
  const products = useEditorStore((state) => state.products);
  const outcome = useAiPanelStore((state) => state.replaceOutcomes[cardKey(cardId)]);
  // Once a result (applied / preview / failed with a report) exists it carries the same actions with what each one did.
  if (outcome?.status === 'applied' || outcome?.status === 'preview' || (outcome?.status === 'failed' && outcome.plan)) return null;
  return <PlanSummary view={requestedPlanView(plan, itemNamer(scene, products, t('assistant.design.intent.itemFallback')))} />;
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
