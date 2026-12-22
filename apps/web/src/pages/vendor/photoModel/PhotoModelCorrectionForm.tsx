import { forwardRef, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { PHOTO_FRAME_SENTENCES_RELEASED } from '../../../lib/unreadSentences';
import {
  CORRECTION_COUNT_KEYS, CORRECTION_POINTS_MAX, CORRECTION_TEXT_MAX, type CorrectionRoundInput, type PhotoModelVersion,
} from '../../../vendor/photoModel.api';
import { type ComparePhoto, photoName } from './PhotoModelCompare';
import { cannotPay, CreditNote, type CreditPrice, describedBy } from './PhotoModelCredits';
import { photoModelErrorText, type PhotoModelText, usePhotoModelText } from './photoModelText';
import { type DraftPoint, emptyPoint, pointProblem, roundInput, type RoundDraft, sentenceLength } from './roundDraft';

/**
 * The point a refusal names (`details.point`, 1-based, since the API's additions after part 10), or null when it names none.
 */
export function errorPointOf(error: unknown): number | null {
  if (!isApiError(error) || error.details === null || typeof error.details !== 'object') return null;
  const point = (error.details as Record<string, unknown>).point;
  return typeof point === 'number' && Number.isInteger(point) && point >= 1 && point <= CORRECTION_POINTS_MAX ? point : null;
}

/**
 * Which part of the form a refusal names (OC-00 rule 19: an error is tied to its field). `details.field` names the list
 * (`points`, `layer`, `baseVersionId`); a refusal of one point carries `details.point` and only that point is marked
 * (`errorPointOf`); one without it marks the points that have what it is about (marks or counts).
 */
export function correctionErrorTarget(code: string): { area: 'layer' | 'points' | 'base' | 'form'; kind?: 'text' | 'photo' | 'render' | 'counts' } {
  switch (code) {
    case 'LAYER_INVALID':
    case 'LAYERS_MIXED':
      return { area: 'layer' };
    case 'POINTS_COUNT':
      return { area: 'points' };
    case 'TEXT_INVALID':
      return { area: 'points', kind: 'text' };
    case 'PHOTO_MARK_INVALID':
      return { area: 'points', kind: 'photo' };
    case 'RENDER_MARK_INVALID':
      return { area: 'points', kind: 'render' };
    case 'COUNTS_INVALID':
      return { area: 'points', kind: 'counts' };
    case 'BASE_INVALID':
      return { area: 'base' };
    default:
      return { area: 'form' };
  }
}

function markLines(text: PhotoModelText, point: DraftPoint, photos: readonly ComparePhoto[]): string[] {
  const lines: string[] = [];
  if (point.photo) {
    const index = point.photo.index;
    const name = photoName(text, photos.find((entry) => entry.index === index) ?? { index, slot: null });
    const line = name ? text('round.markPhoto', { photo: name }) : null;
    if (line) lines.push(line);
  }
  if (point.render) {
    const view = text(`version.view.${point.render.view}`);
    const line = view ? text('round.markRender', { view }) : null;
    if (line) lines.push(line);
  }
  for (const key of CORRECTION_COUNT_KEYS) {
    const value = point.counts[key]?.trim();
    const name = text(`round.count.${key}`);
    if (value && name) {
      const line = text('round.countLine', { name, value });
      if (line) lines.push(line);
    }
  }
  return lines;
}

export interface CorrectionFormProps {
  round: RoundDraft;
  onRound: (next: RoundDraft) => void;
  /** The version being corrected (the one on screen). */
  base: PhotoModelVersion;
  /** The version is not the newest: going on from it leaves the later corrections out. */
  olderBase: boolean;
  /** The layers the API offers now that this build has a text for, in its order. */
  layers: readonly string[];
  roundsLeft: number | null;
  photos: readonly ComparePhoto[];
  /** Sends the round; resolves when the server took it, rejects with its refusal. */
  onSend: (input: CorrectionRoundInput) => Promise<unknown>;
  /** OC-36: what this round costs; null when the server did not say. */
  credit?: CreditPrice | null;
}

/**
 * OC-10a part 12: writing a correction round. The layer first (one sentence each), then 1 to 5 points, each a sentence
 * with a live counter to 300 (counted as the API counts: code points of the cleaned sentence), optional marks (drawn on
 * the compare view above while the point is open) and optional counts from the closed list. A point can be edited and
 * removed until the round is sent. The round is sent once: the button is disabled while it is under way and a second
 * click in the same moment is refused by a guard that does not wait for a render.
 */
export const PhotoModelCorrectionForm = forwardRef<HTMLElement, CorrectionFormProps>(function PhotoModelCorrectionForm(
  { round, onRound, base, olderBase, layers, roundsLeft, photos, onSend, credit = null },
  ref,
) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const ids = useId();
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<ReturnType<typeof pointProblem>>(null);
  const update = (next: Partial<RoundDraft>) => {
    setSent(false);
    onRound({ ...round, ...next });
  };

  const title = text('round.title');
  const errorCode = isApiError(error) ? error.code : null;
  const target = errorCode ? correctionErrorTarget(errorCode) : null;
  const errorSentence = error ? photoModelErrorText(text, i18n.language, error, 'round') : null;
  const errorPoint = errorPointOf(error);
  // The point the refusal names (`details.point`, 1-based) is the one marked; without it, the points that have what it is about.
  const invalidPoint = (point: DraftPoint, index: number) =>
    target?.area === 'points' &&
    (errorPoint !== null
      ? index === errorPoint - 1
      : target.kind === undefined || target.kind === 'text' || (target.kind === 'photo' && point.photo !== null) || (target.kind === 'render' && point.render !== null) || (target.kind === 'counts' && Object.values(point.counts).some((value) => value?.trim())));
  const errorId = `${ids}-error`;

  if (!round.open) {
    return (
      <section ref={ref} aria-label={title ?? undefined} data-testid="photo-model-round" data-round-open="false" className="space-y-2">
        {sent && <Alert tone="success">{text('round.sent')}</Alert>}
        <Button className="min-h-11" onClick={() => update({ open: true })}>
          {text('round.open')}
        </Button>
      </section>
    );
  }

  const editing = round.editing;
  const draft = round.draft;
  const length = sentenceLength(draft.text);
  const marked = draft.photo !== null || draft.render !== null;

  const startPoint = () => {
    setProblem(null);
    update({ editing: 'new', draft: emptyPoint() });
  };
  const savePoint = () => {
    const found = pointProblem(draft);
    setProblem(found);
    if (found) return;
    const points = editing === 'new' || editing === null ? [...round.points, draft] : round.points.map((point, index) => (index === editing ? draft : point));
    update({ points, editing: null, draft: emptyPoint() });
  };
  const send = async () => {
    // One send: a guard that holds from the first click, before any render can disable the button.
    if (sending.current) return;
    const input = roundInput(round, base.id);
    if (!input || round.editing !== null || cannotPay(credit)) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSend(input);
      setSent(true);
      onRound({ ...round, open: false, layer: null, points: [], editing: null, draft: emptyPoint(), notes: [] });
    } catch (failure) {
      setError(failure);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  const blocked = !round.layer ? 'needLayer' : editing !== null ? 'unsaved' : round.points.length === 0 ? 'needPoint' : null;
  const counterId = `${ids}-counter`;
  const problemId = `${ids}-problem`;

  return (
    <section ref={ref} aria-label={title ?? undefined} data-testid="photo-model-round" data-round-open="true" className="space-y-4 rounded-[10px] border border-ink-200 p-3 sm:p-4">
      <div className="space-y-1">
        {title && <h3 className="text-base font-semibold text-ink-950">{title}</h3>}
        <p className="text-sm text-ink-700">{text('round.intro', { max: CORRECTION_POINTS_MAX })}</p>
        <p data-testid="round-base" aria-invalid={target?.area === 'base' || undefined} aria-describedby={target?.area === 'base' ? errorId : undefined} className="text-sm font-semibold text-ink-950">
          {text('round.base', { n: base.n })}
        </p>
        {olderBase && <p data-testid="round-older-base" className="text-sm text-ink-900">{text('round.olderBase')}</p>}
      </div>
      {round.notes.map((note) => (
        <Alert key={note} tone="info">{text(`round.${note}`)}</Alert>
      ))}

      <fieldset aria-invalid={target?.area === 'layer' || undefined} aria-describedby={target?.area === 'layer' ? errorId : undefined} className="space-y-2" data-testid="round-layers">
        <legend className="mb-1 text-sm font-semibold text-ink-950">{text('round.layerTitle')}</legend>
        {layers.map((layer) => (
          <label key={layer} className={'flex min-h-11 cursor-pointer items-start gap-3 rounded-[9px] border p-3 ' + (round.layer === layer ? 'border-ink-950' : 'border-ink-200')}>
            <input type="radio" name={`${ids}-layer`} value={layer} checked={round.layer === layer} disabled={pending} onChange={() => update({ layer })} className="mt-1 size-4" />
            <span>
              <span className="block text-sm font-semibold text-ink-950">{text(`round.layer.${layer}.title`)}</span>
              <span className="block text-sm text-ink-700">{text(`round.layer.${layer}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="space-y-2" data-testid="round-points" aria-invalid={target?.area === 'points' || undefined}>
        <h4 className="text-sm font-semibold text-ink-950">{text('round.pointsTitle', { count: round.points.length, max: CORRECTION_POINTS_MAX })}</h4>
        {round.points.length > 0 && (
          <ol className="space-y-2">
            {round.points.map((point, index) => {
              const invalid = invalidPoint(point, index);
              return (
                <li key={index} data-round-point={index} data-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} className={'space-y-1 rounded-[9px] border p-3 ' + (invalid ? 'border-red-600' : 'border-ink-200')}>
                  <p className="text-xs font-semibold text-ink-500">{text('round.point', { n: index + 1 })}</p>
                  <p className="text-sm text-ink-950 [overflow-wrap:anywhere]">{point.text}</p>
                  {markLines(text, point, photos).map((line) => (
                    <p key={line} className="text-xs text-ink-700">{line}</p>
                  ))}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={editing !== null || pending}
                      aria-label={text('round.editNamed', { n: index + 1 }) ?? undefined}
                      onClick={() => {
                        setProblem(null);
                        update({ editing: index, draft: point });
                      }}
                      className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-300"
                    >
                      {text('round.edit')}
                    </button>
                    <button
                      type="button"
                      disabled={editing !== null || pending}
                      aria-label={text('round.removeNamed', { n: index + 1 }) ?? undefined}
                      onClick={() => update({ points: round.points.filter((_, other) => other !== index) })}
                      className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:text-ink-300"
                    >
                      {text('round.remove')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {editing !== null ? (
          <div className="space-y-3 rounded-[9px] border border-ink-950 p-3" data-testid="round-draft">
            <p className="text-xs font-semibold text-ink-500">{text('round.point', { n: editing === 'new' ? round.points.length + 1 : editing + 1 })}</p>
            <div className="space-y-1">
              <label htmlFor={`${ids}-text`} className="block text-sm font-semibold text-ink-950">{text('round.sentence')}</label>
              <textarea
                id={`${ids}-text`}
                value={draft.text}
                rows={3}
                aria-describedby={`${counterId}${problem && (problem.problem === 'empty' || problem.problem === 'tooLong') ? ` ${problemId}` : ''}`}
                aria-invalid={(problem?.problem === 'empty' || problem?.problem === 'tooLong' || length > CORRECTION_TEXT_MAX) || undefined}
                placeholder={text('round.sentenceHint') ?? undefined}
                onChange={(event) => update({ draft: { ...draft, text: event.target.value } })}
                className="block w-full rounded-[9px] border border-ink-200 p-3 text-sm text-ink-950"
              />
              <p id={counterId} data-testid="round-counter" className={'text-xs ' + (length > CORRECTION_TEXT_MAX ? 'font-semibold text-red-700' : 'text-ink-500')}>
                {text('round.counter', { count: length, max: CORRECTION_TEXT_MAX })}
                {/* Only the "too long" part is announced, not every keystroke's count. */}
                <span aria-live="polite">{length > CORRECTION_TEXT_MAX && ` ${text('round.tooLong', { max: CORRECTION_TEXT_MAX, over: length - CORRECTION_TEXT_MAX }) ?? ''}`}</span>
              </p>
            </div>
            {markLines(text, { ...draft, counts: {} }, photos).map((line) => (
              <p key={line} className="text-xs text-ink-700">{line}</p>
            ))}
            <details className="space-y-2" open={Object.values(draft.counts).some((value) => value?.trim()) || undefined}>
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-ink-950">{text('round.counts')}</summary>
              <div className="grid gap-2 sm:grid-cols-2">
                {CORRECTION_COUNT_KEYS.map((key) => {
                  const name = text(`round.count.${key}`);
                  if (!name) return null;
                  const needsMark = key === 'BARS_AT_MARK' && !marked;
                  const keyProblem = problem?.key === key ? problem.problem : null;
                  const noteId = `${ids}-count-${key}`;
                  return (
                    <div key={key} className="space-y-1">
                      <label htmlFor={`${noteId}-input`} className="block text-sm text-ink-950">{name}</label>
                      <input
                        id={`${noteId}-input`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={99}
                        step={1}
                        value={draft.counts[key] ?? ''}
                        disabled={needsMark && !draft.counts[key]}
                        aria-describedby={noteId}
                        aria-invalid={keyProblem !== null || undefined}
                        onChange={(event) => update({ draft: { ...draft, counts: { ...draft.counts, [key]: event.target.value } } })}
                        className="min-h-11 w-28 rounded-[9px] border border-ink-200 px-3 text-sm text-ink-950 disabled:bg-ink-100"
                      />
                      <p id={noteId} className="text-xs text-ink-500">
                        {keyProblem ? text(`round.${keyProblem}`) : needsMark ? text('round.countNeedsMark')
                          // OC-10a part 8b: a FRAME correction's LEGS is counted when the new frame is measured from the photos
                          // (COUNT_DIFFERS); said only once the owner has read the sentence (rule 29).
                          : PHOTO_FRAME_SENTENCES_RELEASED && key === 'LEGS' && round.layer === 'FRAME' ? text('round.countCheckedIfMeasured') : text('round.countNotChecked')}
                      </p>
                    </div>
                  );
                })}
              </div>
            </details>
            {problem && (problem.problem === 'empty' || problem.problem === 'tooLong') && (
              <p id={problemId} role="alert" className="text-sm font-semibold text-red-700">
                {text(`round.${problem.problem}`, { max: CORRECTION_TEXT_MAX, over: Math.max(0, length - CORRECTION_TEXT_MAX) })}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button className="min-h-11" onClick={savePoint}>
                {text(editing === 'new' ? 'round.addPoint' : 'round.savePoint')}
              </Button>
              <Button
                variant="secondary"
                className="min-h-11"
                onClick={() => {
                  setProblem(null);
                  update({ editing: null, draft: emptyPoint() });
                }}
              >
                {text('round.cancelPoint')}
              </Button>
            </div>
          </div>
        ) : round.points.length < CORRECTION_POINTS_MAX ? (
          <Button variant="secondary" className="min-h-11" disabled={pending} onClick={startPoint}>
            {text('round.newPoint')}
          </Button>
        ) : (
          <p className="text-sm text-ink-700">{text('round.full', { max: CORRECTION_POINTS_MAX })}</p>
        )}
      </div>

      {errorSentence && (
        <div id={errorId} data-testid="round-error" data-error-code={errorCode ?? undefined}>
          <Alert tone="danger">{errorSentence}</Alert>
        </div>
      )}
      <div className="space-y-2">
        <p className="text-xs text-ink-500">{roundsLeft !== null ? text('round.sendNote', { count: roundsLeft }) : text('round.sendNoteUnknown')}</p>
        <CreditNote id={`${ids}-credits`} credit={credit} kind="correction" />
        {blocked && <p id={`${ids}-blocked`} className="text-sm text-ink-700">{text(`round.${blocked}`)}</p>}
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-11" disabled={blocked !== null || pending || cannotPay(credit)} loading={pending} aria-describedby={describedBy(blocked && `${ids}-blocked`, credit && `${ids}-credits`)} onClick={() => void send()}>
            {text('round.send')}
          </Button>
          <Button variant="secondary" className="min-h-11" disabled={pending} onClick={() => update({ open: false })}>
            {text('round.close')}
          </Button>
        </div>
      </div>
    </section>
  );
});
