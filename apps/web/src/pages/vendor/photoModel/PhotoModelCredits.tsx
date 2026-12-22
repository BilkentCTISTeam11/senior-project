import { VENDOR_CREDIT_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import type { PhotoModelCredits, PhotoModelEngine } from '../../../vendor/photoModel.api';
import { usePhotoModelText } from './photoModelText';

/** What one send costs and what the vendor has now, in scan credits. */
export interface CreditPrice {
  price: number;
  balance: number;
}

/** OC-36: the price of a start with `engine`, or null when the server sent no credits (then nothing is shown or stopped). */
export function startPriceOf(credits: PhotoModelCredits | undefined, engine: PhotoModelEngine): CreditPrice | null {
  return credits && VENDOR_CREDIT_SENTENCES_RELEASED ? { price: credits.start[engine], balance: credits.balance } : null;
}

/** OC-36: the price of the run's next correction or answers round (one shared count on the server); null as above. */
export function correctionPriceOf(credits: PhotoModelCredits | undefined): CreditPrice | null {
  return credits && VENDOR_CREDIT_SENTENCES_RELEASED ? { price: credits.correction, balance: credits.balance } : null;
}

export const cannotPay = (credit: CreditPrice | null): boolean => credit !== null && credit.price > credit.balance;

/**
 * OC-36: the line beside a send button: free, or the price and the balance; with too few credits also what to do. `id` ties
 * it to the button (`aria-describedby`). Nothing without a price.
 */
export function CreditNote({ id, credit, kind }: { id: string; credit: CreditPrice | null; kind: 'start' | 'correction' | 'answers' }) {
  const text = usePhotoModelText();
  if (!credit) return null;
  const low = cannotPay(credit);
  const line = credit.price === 0 && kind !== 'start' ? text(`credits.${kind}Free`) : text(`credits.${kind}`, { price: credit.price, balance: credit.balance });
  return (
    <div id={id} role="status" data-testid="photo-model-credits" data-credit-kind={kind} data-low={low || undefined} className="space-y-1">
      <p className="text-sm text-ink-700">{line}</p>
      {low && <p className="text-sm font-semibold text-ink-950">{text('credits.low')}</p>}
    </div>
  );
}

/** The `aria-describedby` of a button with several notes; undefined when there is none. */
export const describedBy = (...ids: (string | false | null | undefined)[]): string | undefined => ids.filter(Boolean).join(' ') || undefined;
