import { useTranslation } from 'react-i18next';
import { SECONDARY } from '../sheets/matchSheetStyles';
import { categoryColour, type RetrievalChoice, type RetrievalOffer } from './retrievalOffer';

export interface OfferProduct { name: string; thumbnailUrl?: string | null }

const pct = (v: number) => Math.round(v * 100);

/**
 * RS-03 (PR-2): "Is it one of these?" for one scanned object. Never pre-selects or auto-accepts: every candidate is a button, and
 * "none of these" keeps the generated model. Candidates whose product is not loaded are not shown (their row would have no name).
 */
export function RetrievalOfferList({ offer, products, onChoose, disabled }: {
  offer: RetrievalOffer;
  products: Readonly<Record<string, OfferProduct>>;
  onChoose: (choice: RetrievalChoice) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const rows = offer.candidates.filter((c) => products[c.productId]);
  const part = (label: string, v: number | null) => t('editor.match.offer.part', { label, value: v === null ? t('editor.match.offer.noValue') : t('editor.match.offer.percent', { n: pct(v) }) });
  return (
    <section data-testid="retrieval-offer" aria-label={t('editor.match.offer.title')} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold text-ink-950">{t('editor.match.offer.title')}</h3>
      <p className="text-xs text-ink-700">{rows.length ? t('editor.match.offer.intro') : t('editor.match.offer.empty')}</p>
      {rows.length > 0 && (
        <ol className="flex flex-col gap-2">
          {rows.map((c) => {
            const p = products[c.productId]!;
            return (
              <li key={c.productId} data-testid="retrieval-candidate" className="flex items-center gap-3">
                {p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span className="h-12 w-12 shrink-0 rounded-lg bg-ink-100" aria-hidden="true" />}
                <span className="min-w-0 flex-1 text-sm">
                  <span className="line-clamp-2 font-medium">{t('editor.match.offer.rank', { n: c.rank })} {p.name}</span>
                  <span className="block text-xs text-ink-700" data-testid="retrieval-breakdown">
                    {t('editor.match.offer.score', { n: pct(c.score) })} · {part(t('editor.match.offer.image'), c.breakdown.image)} · {part(t('editor.match.offer.dimensions'), c.breakdown.dimensions)} · {part(t('editor.match.offer.categoryColour'), categoryColour(c.breakdown))}
                  </span>
                </span>
                <button type="button" disabled={disabled} className={SECONDARY} aria-label={`${t('editor.match.offer.choose')}: ${p.name}`} onClick={() => onChoose({ kind: 'product', productId: c.productId })}>
                  {t('editor.match.offer.choose')}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <button type="button" data-testid="retrieval-none" disabled={disabled} className={SECONDARY} onClick={() => onChoose({ kind: 'none' })}>
        {t('editor.match.offer.none')}
      </button>
    </section>
  );
}
