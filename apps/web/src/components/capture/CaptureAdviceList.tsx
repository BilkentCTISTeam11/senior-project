import { captureAdviceListOf, captureAdviceParts, type CaptureAdviceCode } from '@keyif/scene-schema';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { captureText } from './captureText';

export interface CaptureAdviceEntry {
  code: CaptureAdviceCode;
  sentence: string;
  /** The part's label, when the entry names a part and the label has a text. */
  part: string | null;
}

/**
 * The entries of an `advice` array (as it came over the wire) that can be shown: a known code with a sentence in some
 * language, in the order sent. A card uses it to know whether there is anything to say.
 */
export function useCaptureAdvice(advice: unknown): CaptureAdviceEntry[] {
  const { t, i18n } = useTranslation();
  return captureAdviceListOf(advice).flatMap((entry) => {
    const texts = captureAdviceParts(entry, (key) => t(key), (key) => i18n.exists(key));
    return texts ? [{ code: entry.code, ...texts }] : [];
  });
}

/**
 * Advice sentences as a vendor reads them (OC-09, shared with OC-10a parts 11 and 12): the vendor's advice card, the
 * pre-check card and the admin's "as the vendor reads it".
 *
 * `advice` is the array as it came over the wire and is parsed here, so nothing but a known code and part can be
 * shown (OC-00 rule 12): an entry with an unknown code, without a code or without a text in any language is left out,
 * never replaced by another sentence and never printed as a key. A part is a small label after the sentence.
 */
export function CaptureAdviceList({
  advice,
  action,
  emptyText,
  className,
}: {
  advice: unknown;
  /** A control beside one entry (OC-10a part 11: "add this photo"); return null for none. */
  action?: (code: CaptureAdviceCode) => ReactNode;
  /** Shown when no entry is left; without it nothing is rendered. */
  emptyText?: string;
  className?: string;
}) {
  const { i18n } = useTranslation();
  const entries = useCaptureAdvice(advice);
  if (entries.length === 0) return emptyText ? <p className={className}>{emptyText}</p> : null;
  return (
    <ul className={cn('list-disc space-y-1.5 pl-5', className)}>
      {entries.map((entry, index) => {
        const part = entry.part ? captureText(i18n, 'captureReview.part', { part: entry.part }) : null;
        const control = action?.(entry.code);
        return (
          <li key={`${entry.code}:${index}`}>
            <span>{entry.sentence}</span>
            {part && <span className="ml-1.5 whitespace-nowrap text-xs text-ink-500">{part}</span>}
            {control ? <span className="ml-2 inline-flex">{control}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
