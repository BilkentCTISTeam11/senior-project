import { forwardRef, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { CORRECTION_TEXT_MAX, type CorrectionRoundInput, type PhotoModelVersion } from '../../../vendor/photoModel.api';
import { cannotPay, CreditNote, type CreditPrice } from './PhotoModelCredits';
import { photoModelErrorText, usePhotoModelText } from './photoModelText';
import { cleanSentence, sentenceLength } from './roundDraft';

/**
 * OC-17 part A6 (spec §9, §17 item 78): what a DETAILED revision sends. The route takes exactly one text point of layer
 * PARTS (no mark, no count, no other layer: 400 CORRECTION_DETAILED_TEXT_ONLY), with the version on screen as its base.
 */
export function revisionInput(text: string, baseVersionId: string): CorrectionRoundInput {
  return { layer: 'PARTS', baseVersionId, points: [{ text: cleanSentence(text), photo: null, render: null, counts: null }] };
}

/**
 * OC-17 part A6: the revision box of a DETAILED version, in place of the FAST correction form. One sentence (the owner's
 * label, example and button), counted as the API counts it, at most `CORRECTION_TEXT_MAX` characters. OC-36: the price of
 * this correction stands above the button, which is disabled when it cannot be paid.
 * The text is held by the page, so a failed revision of the history can be put back into it.
 */
export const PhotoModelReviseForm = forwardRef<HTMLElement, {
  base: PhotoModelVersion;
  value: string;
  onChange: (value: string) => void;
  onSend: (input: CorrectionRoundInput) => Promise<unknown>;
  credit?: CreditPrice | null;
}>(function PhotoModelReviseForm({ base, value, onChange, onSend, credit = null }, ref) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const ids = useId();
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // "Write a sentence" is said only once the vendor tried to send an empty box, not before anything was typed.
  const [tried, setTried] = useState(false);
  const length = sentenceLength(value);
  const empty = length === 0;
  const tooLong = length > CORRECTION_TEXT_MAX;
  const label = text('revise.label');
  const send = async () => {
    if (sending.current) return;
    setTried(true);
    if (empty || tooLong || cannotPay(credit)) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSend(revisionInput(value, base.id));
      onChange('');
      setTried(false);
    } catch (failure) {
      setError(failure);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };
  const counterId = `${ids}-counter`;
  const problemId = `${ids}-problem`;
  const showEmpty = tried && empty;
  return (
    <section ref={ref} aria-label={label ?? undefined} data-testid="photo-model-revise" className="space-y-2 rounded-[10px] border border-ink-200 p-3 sm:p-4">
      <label htmlFor={`${ids}-text`} className="block text-sm font-semibold text-ink-950">{label}</label>
      <p className="text-xs text-ink-500">{text('round.base', { n: base.n })}</p>
      <textarea
        id={`${ids}-text`}
        value={value}
        rows={3}
        // Kept enabled while sending (read-only), so the focus stays in the box.
        readOnly={pending}
        aria-busy={pending || undefined}
        aria-describedby={`${counterId}${showEmpty ? ` ${problemId}` : ''}`}
        aria-invalid={showEmpty || tooLong || undefined}
        placeholder={text('revise.placeholder') ?? undefined}
        onChange={(event) => {
          setError(null);
          onChange(event.target.value);
        }}
        className="block w-full rounded-[9px] border border-ink-200 p-3 text-sm text-ink-950"
      />
      <p id={counterId} data-testid="revise-counter" className={'text-xs ' + (tooLong ? 'font-semibold text-red-700' : 'text-ink-500')}>
        {text('round.counter', { count: length, max: CORRECTION_TEXT_MAX })}
        {/* Only the "too long" part is announced, not every keystroke's count. */}
        <span aria-live="polite">{tooLong && ` ${text('round.tooLong', { max: CORRECTION_TEXT_MAX, over: length - CORRECTION_TEXT_MAX }) ?? ''}`}</span>
      </p>
      {showEmpty && <p id={problemId} data-testid="revise-empty" className="text-xs font-semibold text-red-700">{text('round.empty')}</p>}
      {error !== null && <Alert tone="danger">{photoModelErrorText(text, i18n.language, error, 'round')}</Alert>}
      <CreditNote id={`${ids}-credits`} credit={credit} kind="correction" />
      <Button className="min-h-11" disabled={tooLong || pending || cannotPay(credit)} loading={pending} aria-describedby={credit ? `${ids}-credits` : undefined} onClick={() => void send()}>
        {text('revise.send')}
      </Button>
    </section>
  );
});
