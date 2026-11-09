import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useCategoryNameBySlug } from '../catalog/categories.api';
import { useAuthStore } from '../auth/auth.store';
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
const placementSchema = z.object({ designId: uuid, products: z.array(product).min(1).max(6) });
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
    <div className="space-y-3">
      {message.placement && userId && (
        <section
          className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3"
          aria-label={t('assistant.design.placement')}
        >
          <p className="text-sm font-semibold">{t('assistant.design.pending')}</p>
          <ul className="my-2 list-inside list-disc text-sm">
            {message.placement.products.map((item) => (
              <li key={item.id}>{item.name}</li>
            ))}
          </ul>
          <p className="mb-3 text-xs text-ink-600">{t('assistant.design.reviewHint')}</p>
          <button
            className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
            onClick={() => {
              const placement = message.placement!;
              navigate(`/editor/${encodeURIComponent(placement.designId)}`, {
                state: {
                  chatPlacement: {
                    designId: placement.designId,
                    productIds: placement.products.map((item) => item.id),
                    userId,
                  },
                },
              });
              onPlacementConfirmed?.();
            }}
          >
            {t('assistant.design.placement')}
          </button>
        </section>
      )}
      {message.fit && (
        <section
          className="mt-3 rounded-xl border border-ink-200 p-3 text-sm"
          aria-label={t('assistant.design.fit')}
        >
          <p className="font-semibold">
            {t(message.fit.fits ? 'assistant.design.fits' : 'assistant.design.doesNotFit')}
          </p>
          <ul className="mt-1 text-xs text-ink-600">
            {message.fit.reasons
              .filter((reason) => reasons.includes(reason))
              .map((reason) => (
                <li key={reason}>{t(`assistant.design.reasons.${reason}`)}</li>
              ))}
          </ul>
        </section>
      )}
      {message.budget && <BudgetTable budget={message.budget} />}
    </div>
  );
}

function BudgetTable({ budget }: { budget: BudgetSplit }) {
  const { t, i18n } = useTranslation();
  const categoryName = useCategoryNameBySlug();
  return (
    <table className="mt-3 w-full text-left text-sm">
      <caption className="pb-2 text-left font-semibold">{t('assistant.design.budget')}</caption>
      <thead>
        <tr>
          <th scope="col" className="border-b border-ink-200 py-2">
            {t('assistant.design.category')}
          </th>
          <th scope="col" className="border-b border-ink-200 py-2 text-right">
            {t('assistant.design.share')}
          </th>
        </tr>
      </thead>
      <tbody>
        {budget.rows.map((row) => (
          <tr key={row.category}>
            <th scope="row" className="py-1 font-normal">
              {categoryName(row.category)}
            </th>
            <td className="py-1 text-right">
              {row.shareTry.toLocaleString(i18n.language, { style: 'currency', currency: 'TRY' })}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
