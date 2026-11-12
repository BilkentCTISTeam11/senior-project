import { useLocation, useNavigate } from 'react-router';
import { AlertCircle, Check, LayoutGrid } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useCategoryNameBySlug } from '../catalog/categories.api';
import { useEditorStore } from '../editor/editor.store';
import { useAiPanelStore, type ChatPlacementIntent } from '../editor/ai-panel/ai-panel.store';
import { useAuthStore } from '../auth/auth.store';
import { cardChip, cardShell, ctaPrimary, safeImage } from './styles';
import type { BudgetSplit, ChatMessage, Fit, Placement } from './chat.api';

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
const placementSchema = z.union([
  z.object({ designId: uuid, kind: z.literal('place').optional(), products: z.array(product).min(1).max(6) }),
  z.object({ designId: uuid, kind: z.literal('rearrange'), products: z.tuple([]), note: z.string().max(200).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional() }),
  z.object({ designId: uuid, kind: z.literal('replace'), itemId: z.string().min(1).max(128), product, itemName: z.string().max(160).optional() }),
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

function PlacementCard({ placement, userId, onConfirm, navigate }: {
  placement: Placement; userId: string; onConfirm?: () => void; navigate: ReturnType<typeof useNavigate>;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const label = placement.kind === 'rearrange' ? t('assistant.design.rearrange')
    : placement.kind === 'replace' ? t('assistant.design.replace', { from: placement.itemName ?? t('assistant.design.item'), to: placement.product.name })
    : t('assistant.design.placement');
  const products = placement.kind === 'replace' ? [placement.product] : placement.products;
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
      <button className={`${ctaPrimary} w-full sm:w-auto`} onClick={() => {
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
      }}>{label}</button>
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
