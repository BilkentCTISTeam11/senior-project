import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BeforeAfterViewer, type ReviewPane } from '../../../components/capture/BeforeAfterViewer';
import { Button } from '../../../components/ui/Button';
import {
  CORRECTION_COUNT_KEYS, type PhotoModelCheck, type PhotoModelRound, type PhotoModelRoundAnswer, type PhotoModelRoundPoint, type PhotoModelRun,
  type PhotoModelVersion, PHOTO_MODEL_VIEWS, type PhotoModelView,
} from '../../../vendor/photoModel.api';
import { runReasonText } from './PhotoModelRunCard';
import { checkRowSentence, dateTimeText, type PhotoModelText, usePhotoModelText, versionOriginLine, versionRanAsLine } from './photoModelText';

/**
 * The check rows that changed from `before` to `after`, as sentences: a finding (FAIL or FLAG) that is new, and one that
 * is gone. A row is its level and code; a pass and an unchecked layer say nothing here. A change of a code this build has no sentence for is one neutral line.
 */
export function changedChecks(text: PhotoModelText, before: readonly PhotoModelCheck[], after: readonly PhotoModelCheck[]): { added: string[]; resolved: string[]; other: boolean } {
  // Part 8 review: what a row found is part of it (COUNT_DIFFERS from the stated count, then from the scan, is a change).
  const key = (row: PhotoModelCheck) => `${row.level}:${row.code}:${(row.sources ?? []).join(',')}`;
  // Findings only: a layer nothing checked is not "fixed" when it is checked, nor "new" when it is not.
  const findings = (rows: readonly PhotoModelCheck[]) => rows.filter((row) => row.level === 'FAIL' || row.level === 'FLAG');
  const was = new Set(findings(before).map(key));
  const is = new Set(findings(after).map(key));
  let other = false;
  const sentences = (rows: PhotoModelCheck[]) => [
    ...new Set(
      rows.flatMap((row) => {
        const sentence = checkRowSentence(text, row);
        if (!sentence) other = true;
        return sentence ? [sentence] : [];
      }),
    ),
  ];
  const added = sentences(findings(after).filter((row) => !was.has(key(row))));
  const resolved = sentences(findings(before).filter((row) => !is.has(key(row))));
  return { added, resolved, other };
}

const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** What a point marked and stated, in words. */
export function pointLines(text: PhotoModelText, point: PhotoModelRoundPoint): string[] {
  const lines: string[] = [];
  if (point.photo) {
    const line = text('round.markPhoto', { photo: text('compare.photoOptionBare', { n: point.photo.index + 1 }) ?? '' });
    if (line) lines.push(line);
  }
  if (point.render) {
    const view = text(`version.view.${point.render.view}`);
    const line = view ? text('round.markRender', { view }) : null;
    if (line) lines.push(line);
  }
  for (const key of CORRECTION_COUNT_KEYS) {
    const name = text(`round.count.${key}`);
    const count = point.counts?.[key];
    const line = name && count !== undefined ? text('round.countLine', { name, value: count }) : null;
    if (line) lines.push(line);
  }
  return lines;
}

/**
 * An answer of the history as one line: the question (a model's own sentence as it was shown, plain text; a check's by its
 * code; "the model's question" when neither is there) and the answer.
 */
export function answerLine(text: PhotoModelText, entry: PhotoModelRoundAnswer): string | null {
  const question = entry.text ?? (entry.code ? text(`version.questions.CHECK.${entry.code}`) : null) ?? text('history.modelQuestion');
  const value = entry.answer;
  const answer =
    'yes' in value
      ? text(value.yes ? 'history.answerYes' : 'history.answerNo')
      : 'count' in value
        ? String(value.count)
        : 'choice' in value
          ? // Review minor: a model-written string never becomes part of a key. A check's option (no question text of the
            // model, a code and a choice that are both words) is looked up; a MODEL choice is its own plain text.
            (entry.text === null && entry.code && WORD.test(entry.code) && WORD.test(value.choice) ? text(`answers.option.${entry.code}.${value.choice}`) : null) ?? value.choice
          : value.text;
  return question && answer ? text('history.answerLine', { question, answer }) : null;
}

function OldBesideNew({ before, after }: { before: PhotoModelVersion; after: PhotoModelVersion }) {
  const text = usePhotoModelText();
  const views = PHOTO_MODEL_VIEWS.flatMap((view) => {
    const label = text(`version.view.${view}`);
    return label ? [{ view, label }] : [];
  });
  const [selected, setSelected] = useState<PhotoModelView>('front');
  const pane = (id: string, version: PhotoModelVersion, label: string | null): ReviewPane<PhotoModelView> | null =>
    label ? { id, label, images: version.renders.map((render) => ({ view: render.view, source: { apiPath: render.apiPath } })) } : null;
  const panes = [pane('before', before, text('history.old', { n: before.n })), pane('after', after, text('history.new', { n: after.n }))].flatMap((entry) => entry ?? []);
  const purged = before.renders.length === 0 || after.renders.length === 0;
  const { added, resolved, other } = changedChecks(text, before.checks, after.checks);
  // Part 8 review: which round and layer made each side (the history's own words), and a frame correction run as parts.
  const origins = ([[before, 'history.old'], [after, 'history.new']] as const).flatMap(([version, label]) => {
    const name = text(label, { n: version.n });
    const line = versionOriginLine(text, version);
    return name && line ? [{ id: version.id, line: `${name} · ${line}`, ranAs: versionRanAsLine(text, version) }] : [];
  });
  return (
    <div className="space-y-3 rounded-[10px] border border-ink-200 p-3" data-testid="old-beside-new" data-before={before.n} data-after={after.n}>
      {origins.length > 0 && (
        <ul className="space-y-0.5 text-sm text-ink-700" data-testid="old-beside-new-origins">
          {origins.map(({ id, line, ranAs }) => (
            <li key={id}>
              {line}
              {ranAs && <span className="block text-ink-900">{ranAs}</span>}
            </li>
          ))}
        </ul>
      )}
      {purged ? (
        <p className="text-sm text-ink-700">{text('history.purged')}</p>
      ) : (
        <BeforeAfterViewer<PhotoModelView> identity={`${before.id}>${after.id}`} panes={panes} views={views} selectedView={selected} onSelectView={setSelected} axesNote={false} lazy />
      )}
      <div className="space-y-1" data-testid="changed-checks">
        <h4 className="text-sm font-semibold text-ink-950">{text('history.changed.title')}</h4>
        {added.length + resolved.length === 0 && !other ? (
          <p className="text-sm text-ink-700">{text('history.changed.none')}</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink-900">
            {added.map((sentence) => (
              <li key={`a:${sentence}`} data-change="added">{text('history.changed.added', { sentence })}</li>
            ))}
            {resolved.map((sentence) => (
              <li key={`r:${sentence}`} data-change="resolved">{text('history.changed.resolved', { sentence })}</li>
            ))}
            {other && <li data-change="other">{text('history.changed.other')}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * OC-10a part 13: the rounds, oldest first, from the first model on: what the vendor wrote or answered, when, and which
 * version each made. A version can be shown (it becomes the one the compare view, the checks and a new correction use)
 * and set beside its parent with the check rows that changed. A failed correction round says so, with its own reason
 * when one is stored, and "send again" puts its points back into the form (a failed answer round is not listed:
 * its questions are open again). A version whose files are purged keeps its record, without images.
 */
export function PhotoModelHistory({
  run,
  shownVersionId,
  onShow,
  canResend,
  onResend,
}: {
  run: PhotoModelRun;
  shownVersionId: string | null;
  onShow: (versionId: string) => void;
  canResend: boolean;
  onResend: (round: PhotoModelRound) => void;
}) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const [comparing, setComparing] = useState<string | null>(null);
  const byId = new Map(run.versions.map((version) => [version.id, version]));
  const first = [...run.versions].sort((a, b) => a.n - b.n).find((version) => version.parentVersionId === null && (version.origin === null || version.origin === 'FIRST')) ?? null;
  const title = text('history.title');
  if (run.versions.length === 0 && run.rounds.length === 0) return null;

  const versionButtons = (version: PhotoModelVersion) => {
    const parent = version.parentVersionId ? byId.get(version.parentVersionId) ?? null : null;
    const shown = version.id === shownVersionId;
    return (
      <>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="min-h-11" aria-pressed={shown} disabled={shown} onClick={() => onShow(version.id)}>
            {shown ? text('history.shown') : text('history.showNamed', { n: version.n })}
          </Button>
          {parent && (
            <Button variant="secondary" className="min-h-11" aria-expanded={comparing === version.id} onClick={() => setComparing(comparing === version.id ? null : version.id)}>
              {comparing === version.id ? text('history.closeCompare') : text('history.compareNamed', { n: version.n })}
            </Button>
          )}
        </div>
        {version.parentVersionId && !parent && <p className="text-xs text-ink-500">{text('history.parentGone')}</p>}
        {version.renders.length === 0 && <p className="text-xs text-ink-500">{text('history.purged')}</p>}
        {parent && comparing === version.id && <OldBesideNew before={parent} after={version} />}
      </>
    );
  };

  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-history" className="space-y-3 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      <ol className="space-y-3">
        {first && (
          <li data-history-entry="FIRST" className="space-y-2 rounded-[10px] border border-ink-200 p-3">
            <p className="text-sm font-semibold text-ink-950">
              {text('history.first')} · {text('history.version', { n: first.n })}
            </p>
            {dateTimeText(i18n.language, first.createdAt) && <p className="text-xs text-ink-500">{dateTimeText(i18n.language, first.createdAt)}</p>}
            {versionButtons(first)}
          </li>
        )}
        {run.rounds.map((round) => {
          const version = round.versionId ? byId.get(round.versionId) ?? null : null;
          const layer = round.layer ? text(`round.layer.${round.layer}.title`) : null;
          const when = dateTimeText(i18n.language, round.createdAt);
          const state =
            round.state === 'DONE'
              ? round.versionN !== null
                ? text('history.state.DONE', { n: round.versionN })
                : text('history.state.DONE_bare')
              : text(`history.state.${round.state}`);
          // Each failed round its own reason (part 10: the API keeps it on the round's version, or the run's for the newest
          // round). Null says nothing more than "could not be completed": the run's reason may be another round's.
          const reason = round.state === 'FAILED' ? runReasonText(text, round.reason) : null;
          return (
            <li key={round.id} data-history-entry={round.origin} data-round-state={round.state} className="space-y-2 rounded-[10px] border border-ink-200 p-3">
              <p className="text-sm font-semibold text-ink-950">
                {[text(`history.origin.${round.origin}`), layer].filter(Boolean).join(' · ')}
              </p>
              <p className="text-xs text-ink-500">{[when, state].filter(Boolean).join(' · ')}</p>
              {version && versionRanAsLine(text, version) && <p data-history-ran-as className="text-sm text-ink-900">{versionRanAsLine(text, version)}</p>}
              {round.points.length > 0 && (
                <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-900">
                  {round.points.map((point, index) => (
                    <li key={index}>
                      <span className="[overflow-wrap:anywhere]">{point.text}</span>
                      {pointLines(text, point).map((line) => (
                        <span key={line} className="block text-xs text-ink-500">{line}</span>
                      ))}
                    </li>
                  ))}
                </ol>
              )}
              {round.answers.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-sm text-ink-900">
                  {round.answers.flatMap((entry) => {
                    const line = answerLine(text, entry);
                    return line ? [<li key={entry.questionId} className="[overflow-wrap:anywhere]">{line}</li>] : [];
                  })}
                </ul>
              )}
              {round.origin === 'PHOTOS_ADDED' && round.state === 'DONE' && <p className="text-sm text-ink-900">{text('history.photosAdded')}</p>}
              {round.state === 'FAILED' && (
                <div className="space-y-2">
                  {reason && <p className="text-sm text-ink-900">{reason}</p>}
                  {round.origin === 'CORRECTION' && round.points.length > 0 && (
                    <>
                      <p className="text-sm text-ink-700">{text('history.failedNote')}</p>
                      <Button variant="secondary" className="min-h-11" disabled={!canResend} onClick={() => onResend(round)}>
                        {text('history.resend')}
                      </Button>
                    </>
                  )}
                </div>
              )}
              {version && versionButtons(version)}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
