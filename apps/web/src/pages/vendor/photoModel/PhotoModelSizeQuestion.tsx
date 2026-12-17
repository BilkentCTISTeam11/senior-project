import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import type { PhotoModelQuestion, SizeAnswerInput, SizeChoice } from '../../../vendor/photoModel.api';
import { photoModelErrorText, usePhotoModelText } from './photoModelText';

const CHOICES: readonly SizeChoice[] = ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'];
/** The product form's bounds in centimetres (the API's 0.01 to 20 m). */
const MIN_CM = 1;
const MAX_CM = 2000;

/** A side in centimetres from the question's millimetres, or null when the question does not carry it. */
const cmOf = (mm: unknown): number | null => (typeof mm === 'number' && Number.isFinite(mm) && mm > 0 ? Math.round(mm) / 10 : null);

/** A centimetre field as metres within the bounds, or null. */
export function metresOf(value: string): number | null {
  const cm = Number(value.replace(',', '.'));
  if (value.trim() === '' || !Number.isFinite(cm) || cm < MIN_CM || cm > MAX_CM) return null;
  return Math.round(cm * 10) / 1000;
}

/**
 * OC-10a part 12 (spec D4): the one question that holds a run (status WAITING_ANSWER, before anything is spent). The
 * two sizes side by side in centimetres. The scan's comparison is yaw-free, so both are given as the footprint's long
 * and short side and the height, never as width and depth. Three choices: the entered size is right, use the scan's,
 * or enter a new one (width, depth, height in cm, sent in metres).
 */
export function PhotoModelSizeQuestion({ question, onSend }: { question: PhotoModelQuestion; onSend: (input: SizeAnswerInput) => Promise<unknown> }) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const ids = useId();
  const sending = useRef(false);
  const [choice, setChoice] = useState<SizeChoice | null>(null);
  const [size, setSize] = useState({ width: '', depth: '', height: '' });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [invalid, setInvalid] = useState(false);
  const [sent, setSent] = useState(false);
  const p = question.params;
  const number = (value: number | null) => (value === null ? text('sizeQuestion.unknown') : text('sizeQuestion.cm', { value: value.toLocaleString(i18n.language) }));
  const rows = [
    { key: 'long', entered: cmOf(p.declaredLongMm), scan: cmOf(p.scanLongMm) },
    { key: 'short', entered: cmOf(p.declaredShortMm), scan: cmOf(p.scanShortMm) },
    { key: 'height', entered: cmOf(p.declaredHeightMm), scan: cmOf(p.scanHeightMm) },
  ] as const;
  const title = text('sizeQuestion.title');

  const send = async () => {
    if (sending.current || !choice) return;
    let input: SizeAnswerInput = { choice };
    if (choice === 'NEW_SIZE') {
      const width = metresOf(size.width);
      const depth = metresOf(size.depth);
      const height = metresOf(size.height);
      if (width === null || depth === null || height === null) {
        setInvalid(true);
        return;
      }
      input = { choice, size: { width, depth, height } };
    }
    setInvalid(false);
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSend(input);
      setSent(true);
    } catch (failure) {
      setError(failure);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-size-question" className="space-y-4 rounded-[14px] border border-ink-950 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      <p className="text-sm text-ink-700">{text('sizeQuestion.intro')}</p>
      <table className="w-full table-fixed text-sm" data-testid="size-compare">
        <thead>
          <tr className="text-left text-xs text-ink-500">
            <th scope="col" className="w-1/3 pb-1 font-normal"><span className="sr-only">{text('sizeQuestion.choiceLabel')}</span></th>
            <th scope="col" className="pb-1 font-semibold text-ink-950">{text('sizeQuestion.entered')}</th>
            <th scope="col" className="pb-1 font-semibold text-ink-950">{text('sizeQuestion.scan')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-t border-ink-200">
              <th scope="row" className="py-2 pr-2 text-left font-normal text-ink-700">{text(`sizeQuestion.${row.key}`)}</th>
              <td className="py-2 text-ink-950">{number(row.entered)}</td>
              <td className="py-2 text-ink-950">{number(row.scan)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-ink-500">{text('sizeQuestion.sidesNote')}</p>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-semibold text-ink-950">{text('sizeQuestion.choiceLabel')}</legend>
        {CHOICES.map((option) => (
          <label key={option} className={'flex min-h-11 cursor-pointer items-center gap-3 rounded-[9px] border p-3 text-sm text-ink-950 ' + (choice === option ? 'border-ink-950' : 'border-ink-200')}>
            <input type="radio" name={`${ids}-choice`} value={option} checked={choice === option} disabled={pending || sent} onChange={() => setChoice(option)} className="size-4" />
            {text(`sizeQuestion.choice.${option}`)}
          </label>
        ))}
      </fieldset>
      {choice === 'USE_SCAN' && <p className="text-xs text-ink-500">{text('sizeQuestion.useScanNote')}</p>}
      {choice === 'NEW_SIZE' && (
        <div className="grid gap-2 sm:grid-cols-3">
          {(['width', 'depth', 'height'] as const).map((side) => (
            <div key={side} className="space-y-1">
              <label htmlFor={`${ids}-${side}`} className="block text-sm text-ink-950">{text(`sizeQuestion.${side === 'height' ? 'heightField' : side}`)}</label>
              <input
                id={`${ids}-${side}`}
                inputMode="decimal"
                value={size[side]}
                disabled={pending || sent}
                aria-invalid={(invalid && metresOf(size[side]) === null) || undefined}
                aria-describedby={`${ids}-hint`}
                onChange={(event) => setSize((current) => ({ ...current, [side]: event.target.value }))}
                className="min-h-11 w-full rounded-[9px] border border-ink-200 px-3 text-sm text-ink-950"
              />
            </div>
          ))}
          <p id={`${ids}-hint`} className={'text-xs sm:col-span-3 ' + (invalid ? 'font-semibold text-red-700' : 'text-ink-500')}>
            {text(invalid ? 'sizeQuestion.sizeInvalid' : 'sizeQuestion.sizeHint')}
          </p>
        </div>
      )}
      {error !== null && <Alert tone="danger">{photoModelErrorText(text, i18n.language, error, 'size')}</Alert>}
      {sent && <Alert tone="success">{text('sizeQuestion.sent')}</Alert>}
      <Button className="min-h-11" disabled={!choice || sent} loading={pending} onClick={() => void send()}>
        {text('sizeQuestion.send')}
      </Button>
    </section>
  );
}
