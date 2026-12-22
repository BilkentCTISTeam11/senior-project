import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { ANSWERS_MAX, type AnswerInput, CORRECTION_COUNT_MAX, CORRECTION_TEXT_MAX, type PhotoModelQuestion } from '../../../vendor/photoModel.api';
import { cannotPay, CreditNote, type CreditPrice, describedBy as describedByIds } from './PhotoModelCredits';
import { photoModelErrorText, type PhotoModelText, usePhotoModelText } from './photoModelText';
import { cleanSentence, sentenceLength } from './roundDraft';

/** A question as read-only text: a check's from its code, the model's own as the plain text it is. */
export function questionSentence(text: PhotoModelText, question: Pick<PhotoModelQuestion, 'source' | 'code' | 'text'>): string | null {
  if (question.source === 'MODEL') return question.text;
  return (question.code ? text(`version.questions.CHECK.${question.code}`) : null) ?? text('version.questions.unknown');
}

/** The options of a CHOICE question the vendor can read: the model's words, or a check's codes that have a text. */
export function choiceLabels(text: PhotoModelText, question: PhotoModelQuestion): { value: string; label: string }[] {
  return question.choices.flatMap((choice) => {
    const label = choice.label ?? (question.code ? text(`answers.option.${question.code}.${choice.value}`) : null);
    return label ? [{ value: choice.value, label }] : [];
  });
}

type Entry = { yes?: boolean; count?: string; choice?: string; text?: string };

const shownIds = (questions: readonly PhotoModelQuestion[]) => questions.map((question) => question.id);

/** One answer as the route takes it, or `'invalid'` for a field that holds something that is not an answer; null when empty. */
export function answerOf(question: PhotoModelQuestion, entry: Entry | undefined): AnswerInput['answer'] | 'invalid' | null {
  if (!entry) return null;
  switch (question.kind) {
    case 'YES_NO':
      return entry.yes === undefined ? null : { yes: entry.yes };
    case 'COUNT': {
      const raw = (entry.count ?? '').trim();
      if (raw === '') return null;
      return /^\d{1,2}$/.test(raw) && Number(raw) <= CORRECTION_COUNT_MAX ? { count: Number(raw) } : 'invalid';
    }
    case 'CHOICE':
      return entry.choice === undefined ? null : { choice: entry.choice };
    case 'TEXT': {
      const length = sentenceLength(entry.text ?? '');
      if (length === 0) return null;
      return length <= CORRECTION_TEXT_MAX ? { text: cleanSentence(entry.text!) } : 'invalid';
    }
    default:
      return null;
  }
}

/**
 * OC-10a part 12 (spec D7): the open questions of the newest version, answered in one sitting and sent together as one
 * round. Closed kinds are buttons (yes or no, an option) or a number field; a TEXT answer has a sentence's limits. A
 * question that cannot be answered here (a kind or the options this build does not know) is listed read-only. A refusal
 * that names a question (`details.questionId`) is shown at that question.
 */
export function PhotoModelAnswers({
  questions,
  versionId,
  roundsLeft,
  disabledReason,
  onSend,
  credit = null,
}: {
  questions: readonly PhotoModelQuestion[];
  versionId: string;
  roundsLeft: number | null;
  /** Why no round can be sent now; the fields stay readable and the send is disabled. Null when it can. */
  disabledReason: string | null;
  onSend: (input: { answers: AnswerInput[]; versionId: string }) => Promise<unknown>;
  /** OC-36: what sending the answers costs (the correction's price, one shared count); null when the server did not say. */
  credit?: CreditPrice | null;
}) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const ids = useId();
  const sending = useRef(false);
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  const [checked, setChecked] = useState(false);
  const set = (id: string, entry: Entry) => {
    setSent(false);
    setEntries((current) => ({ ...current, [id]: entry }));
  };

  const shown = questions.flatMap((question) => {
    const sentence = questionSentence(text, question);
    return sentence ? [{ question, sentence }] : [];
  });
  const answers = shown.flatMap(({ question }) => {
    const answer = answerOf(question, entries[question.id]);
    return answer && answer !== 'invalid' ? [{ questionId: question.id, answer }] : [];
  });
  const invalid = new Set(shown.flatMap(({ question }) => (answerOf(question, entries[question.id]) === 'invalid' ? [question.id] : [])));
  const details = isApiError(error) && error.details !== null && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : {};
  // A refusal of one answer names its question (`details.questionId`) and the field (`details.field`, `answers`); a
  // refusal of the whole sitting names only the field (`answers`, or `versionId` when the questions are not the newest's).
  const failedQuestion = typeof details.questionId === 'string' && shownIds(questions).includes(details.questionId) ? details.questionId : null;
  const failedField = typeof details.field === 'string' && /^[A-Za-z]{1,32}$/.test(details.field) ? details.field : null;
  const errorSentence = error ? photoModelErrorText(text, i18n.language, error, 'answers') : null;
  const errorId = `${ids}-error`;
  const disabled = disabledReason !== null || pending;
  const title = text('answers.title');

  const send = async () => {
    setChecked(true);    if (sending.current || invalid.size > 0 || answers.length === 0 || disabledReason || cannotPay(credit)) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSend({ answers: answers.slice(0, ANSWERS_MAX), versionId });
      setSent(true);
      setEntries({});
      setChecked(false);
    } catch (failure) {
      setError(failure);
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  if (shown.length === 0) return null;
  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-questions" data-answerable="true" className="space-y-3">
      {title && <h3 className="text-sm font-semibold text-ink-950">{title}</h3>}
      <p className="text-sm text-ink-700">{text('answers.intro')}</p>
      <ol className="space-y-3">
        {shown.map(({ question, sentence }) => {
          const entry = entries[question.id] ?? {};
          const labelId = `${ids}-${question.id}-q`;
          const own = failedQuestion === question.id || (checked && invalid.has(question.id));
          const ownNote = checked && invalid.has(question.id) ? text(question.kind === 'COUNT' ? 'answers.countInvalid' : 'round.tooLong', { max: CORRECTION_TEXT_MAX, over: Math.max(0, sentenceLength(entry.text ?? '') - CORRECTION_TEXT_MAX) }) : null;
          const describedBy = [failedQuestion === question.id ? errorId : null, ownNote ? `${labelId}-note` : null].filter(Boolean).join(' ') || undefined;
          const choices = question.kind === 'CHOICE' ? choiceLabels(text, question) : [];
          // Review minor: a check's question this build has no sentence for is shown with the neutral line, read-only: an
          // answer to a question the vendor cannot read would be a guess. (The only CHECK CHOICE today, SIZE_MISMATCH,
          // has its own card; a CHECK CHOICE without option texts is read-only by the line below.)
          const known = question.source === 'MODEL' || (question.code !== null && text(`version.questions.CHECK.${question.code}`) !== null);
          const answerable = known && (question.kind === 'YES_NO' || question.kind === 'COUNT' || question.kind === 'TEXT' || (question.kind === 'CHOICE' && choices.length > 0));
          const pill = (pressed: boolean) =>
            cn(
              'min-h-11 rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:cursor-not-allowed disabled:opacity-60',
              pressed ? 'border-ink-950 bg-ink-950 text-white' : 'border-ink-200 bg-white text-ink-900 hover:bg-ink-100',
            );
          return (
            <li key={question.id} data-question={question.id} data-question-source={question.source} data-invalid={own || undefined} className={cn('space-y-2 rounded-[9px] border p-3', own ? 'border-red-600' : 'border-ink-200')}>
              <p id={labelId} className="text-sm text-ink-950">
                {/* A MODEL question is the model's own sentence: text content only, in its own language. */}
                <span lang={question.source === 'MODEL' ? 'tr' : undefined} className="[overflow-wrap:anywhere]">{sentence}</span>
                {question.photoIndex !== null && <span className="ml-1.5 whitespace-nowrap text-xs text-ink-500">{text('version.questions.photo', { n: question.photoIndex + 1 })}</span>}
              </p>
              {!answerable ? (
                <p className="text-xs text-ink-500">{text('answers.unanswerable')}</p>
              ) : question.kind === 'YES_NO' ? (
                <div role="group" aria-labelledby={labelId} aria-describedby={describedBy} className="flex flex-wrap gap-2">
                  {([true, false] as const).map((yes) => (
                    <button key={String(yes)} type="button" disabled={disabled} aria-pressed={entry.yes === yes} onClick={() => set(question.id, { yes: entry.yes === yes ? undefined : yes })} className={pill(entry.yes === yes)}>
                      {text(yes ? 'answers.yes' : 'answers.no')}
                    </button>
                  ))}
                </div>
              ) : question.kind === 'CHOICE' ? (
                <div role="group" aria-labelledby={labelId} aria-describedby={describedBy} className="flex flex-wrap gap-2">
                  {choices.map((choice) => (
                    <button
                      key={choice.value}
                      type="button"
                      disabled={disabled}
                      aria-pressed={entry.choice === choice.value}
                      onClick={() => set(question.id, { choice: entry.choice === choice.value ? undefined : choice.value })}
                      className={cn(pill(entry.choice === choice.value), '[overflow-wrap:anywhere]')}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
              ) : question.kind === 'COUNT' ? (
                <div className="space-y-1">
                  <label htmlFor={`${labelId}-count`} className="block text-xs text-ink-700">{text('answers.count')}</label>
                  <input
                    id={`${labelId}-count`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={99}
                    step={1}
                    disabled={disabled}
                    value={entry.count ?? ''}
                    aria-describedby={[`${labelId}-hint`, describedBy].filter(Boolean).join(' ')}
                    aria-invalid={own || undefined}
                    onChange={(event) => set(question.id, { count: event.target.value })}
                    className="min-h-11 w-28 rounded-[9px] border border-ink-200 px-3 text-sm text-ink-950"
                  />
                  <p id={`${labelId}-hint`} className="text-xs text-ink-500">{text('answers.countHint')}</p>
                </div>
              ) : (
                <div className="space-y-1">
                  <label htmlFor={`${labelId}-text`} className="block text-xs text-ink-700">{text('answers.textLabel')}</label>
                  <textarea
                    id={`${labelId}-text`}
                    rows={2}
                    disabled={disabled}
                    value={entry.text ?? ''}
                    aria-describedby={[`${labelId}-counter`, describedBy].filter(Boolean).join(' ')}
                    aria-invalid={own || undefined}
                    onChange={(event) => set(question.id, { text: event.target.value })}
                    className="block w-full rounded-[9px] border border-ink-200 p-3 text-sm text-ink-950"
                  />
                  <p id={`${labelId}-counter`} className="text-xs text-ink-500">{text('round.counter', { count: sentenceLength(entry.text ?? ''), max: CORRECTION_TEXT_MAX })}</p>
                </div>
              )}
              {ownNote && <p id={`${labelId}-note`} className="text-sm font-semibold text-red-700">{ownNote}</p>}
            </li>
          );
        })}
      </ol>
      {errorSentence && (
        <div id={errorId} data-testid="answers-error" data-error-code={isApiError(error) ? error.code : undefined} data-error-field={failedField ?? undefined} data-error-question={failedQuestion ?? undefined}>
          <Alert tone="danger">{errorSentence}</Alert>
        </div>
      )}
      {sent && <Alert tone="success">{text('answers.sent')}</Alert>}
      {disabledReason && <p className="text-sm text-ink-700">{disabledReason}</p>}
      <p className="text-xs text-ink-500">{roundsLeft !== null ? text('round.sendNote', { count: roundsLeft }) : text('round.sendNoteUnknown')}</p>
      <CreditNote id={`${ids}-credits`} credit={credit} kind="answers" />
      {answers.length === 0 && invalid.size === 0 && !disabledReason && <p id={`${ids}-need`} className="text-sm text-ink-700">{text('answers.need')}</p>}
      {/* A field that holds something that is not an answer keeps the button: pressing it says what is wrong there. */}
      <Button
        className="min-h-11"
        disabled={disabled || cannotPay(credit) || (answers.length === 0 && invalid.size === 0)}
        loading={pending}
        aria-describedby={describedByIds(answers.length === 0 && invalid.size === 0 && `${ids}-need`, credit && `${ids}-credits`)}
        onClick={() => void send()}
      >
        {text('answers.send')}
      </Button>
    </section>
  );
}
