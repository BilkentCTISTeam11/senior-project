import { type KeyboardEvent, lazy, type ReactNode, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { CaptureBandChip } from '../../../components/capture/CaptureBandChip';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { useHeldBlob } from '../../../lib/heldBlob';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import { type PhotoModelCheck, type PhotoModelQuestion, type PhotoModelVersion, type PhotoModelView } from '../../../vendor/photoModel.api';
import {
  checkRowSentence, correctionCheckLayer, fileGone, photoModelErrorText, type PhotoModelText, usePhotoModelText, useRetryWait, versionOriginLine, versionRanAsLine,
} from './photoModelText';

const ModelCanvas = lazy(() => import('../../../components/catalog/ModelCanvas'));

/**
 * A version's check table as a vendor reads it (OC-00 rules 12 and 19; spec D5). The API sends a code, a layer and a
 * level per row, never a number or a part's name. Here:
 *   - `OK` rows say nothing;
 *   - a `FAIL` or a `FLAG` row is one sentence the vendor can act on, when this build has one for the code;
 *   - a `NOT_CHECKED` row is one sentence where the vendor can do something about it (a look at the photos; plan rule 32(f): never a scan);
 *     the layers nothing checked are named separately, so "not checked" never reads as "passed";
 *   - a finding the API marks `TEAM` (our own code's fault: nothing the vendor does changes it) says that our team
 *     looks at it; one marked `ANSWER` points to its question, when that question is listed below; one marked `CORRECT`
 *     carries its row, so the card leads into the correction form with the row's layer (part 12); `RESHOOT`
 *     sentences ask for the photo;
 *   - a code without a sentence is left out. When such a row is a finding, one neutral line says that more needs a
 *     look (or, for a `TEAM` row, that our team looks at more), so the band never stands without a reason.
 * A row without `action` (a server older than part 11) is read as before: a sentence and no note.
 */
export interface CheckFinding {
  sentence: string;
  /** What happens next, when the row says: our team looks at it, or a question below asks about it. */
  note: string | null;
  /**
   * The row's code, level, layer and action (part 12: a CORRECT row leads into the correction form with its layer; part 8
   * review: a PARTS_REMOVED row about the frame's bars only leads to the frame, `correctionCheckLayer`).
   */
  code: string;
  level: PhotoModelCheck['level'];
  layer: string;
  action: PhotoModelCheck['action'];
  /** Part 8 review: the row found a part gone (or did not say what it found): the "a part was taken away" explanation is true. */
  partGone: boolean;
}

/**
 * Rows that explain themselves and offer "the product is like this" (part 10): only a FAIL (the accept step lists FAILs only),
 * and a PARTS_REMOVED only when a part is gone (its explanation says so; a row about the frame's bars alone does not).
 */
export function explainsItself(finding: Pick<CheckFinding, 'code' | 'level' | 'partGone'>): boolean {
  if (finding.level !== 'FAIL') return false;
  return finding.code === 'CHANGED_OUTSIDE_LAYER' || (finding.code === 'PARTS_REMOVED' && finding.partGone);
}
/** Part 10: a FAIL of these codes can be confirmed "the product is like this" from the card (the accept step lists it). */
const CONFIRMABLE = ['PARTS_REMOVED', 'CHANGED_OUTSIDE_LAYER'];
export function checkSentences(
  text: PhotoModelText,
  checks: readonly PhotoModelCheck[],
  askedCodes: readonly string[] = [],
): { findings: CheckFinding[]; unchecked: string[]; other: boolean; team: boolean } {
  const findings: CheckFinding[] = [];
  const unchecked: string[] = [];
  let other = false;
  let team = false;
  for (const row of checks) {
    if (row.level === 'OK') continue;
    const sentence = checkRowSentence(text, row);
    if (row.level === 'NOT_CHECKED') {
      if (sentence && !unchecked.includes(sentence)) unchecked.push(sentence);
      else if (!sentence && (row.question || row.reshoot)) other = true;
      continue;
    }
    if (!sentence) {
      if (row.action === 'TEAM') team = true;
      // Item 8 of the part 8 review: a FLAG without a sentence that still asks something of the vendor is not dropped silently.
      else if (row.level === 'FAIL' || row.question || row.reshoot || row.action === 'CORRECT' || row.action === 'ANSWER' || row.action === 'RESHOOT') other = true;
      continue;
    }
    // ANSWER points to a question only when one of its code is listed (it may be answered already, or past the five shown).
    const note =
      row.action === 'TEAM'
        ? text('version.checks.action.TEAM')
        : row.action === 'ANSWER' && askedCodes.includes(row.code)
          ? text('version.checks.action.ANSWER')
          : null;
    if (!findings.some((known) => known.sentence === sentence && known.note === note && known.action === row.action)) {
      const partGone = row.code !== 'PARTS_REMOVED' || !row.sources || row.sources.includes('PARTS');
      findings.push({ sentence, note, code: row.code, level: row.level, layer: correctionCheckLayer(row), action: row.action, partGone });
    }
  }
  return { findings, unchecked, other, team };
}

/** A question as read-only text: a check's from its code, the model's own as the plain text it is. */
function questionText(text: PhotoModelText, question: PhotoModelQuestion): string | null {
  if (question.source === 'MODEL') return question.text;
  return (question.code ? text(`version.questions.CHECK.${question.code}`) : null) ?? text('version.questions.unknown');
}

function RenderImage({ identity, apiPath, alt, hidden }: { identity: string; apiPath: string; alt: string; hidden: boolean }) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const held = useHeldBlob(identity, apiPath);
  const waiting = useRetryWait(held.state === 'failed' ? held.error : null);
  if (held.state === 'ready' && held.url) {
    return <img src={held.url} alt={alt} hidden={hidden} decoding="async" draggable={false} className="h-auto w-full max-w-[512px] rounded-[10px] bg-ink-100" />;
  }
  const gone = held.state === 'failed' && fileGone(held.error);
  return (
    <div hidden={hidden} data-render-state={gone ? 'gone' : held.state} className="flex aspect-square w-full max-w-[512px] flex-col items-center justify-center gap-2 rounded-[10px] bg-ink-100 p-4 text-center text-sm text-ink-700">
      {gone ? (
        // Not a fault to retry: storage no longer has the file.
        <p role="status">{text('version.fileGone')}</p>
      ) : held.state === 'failed' ? (
        <>
          <p role="alert">{isApiError(held.error) && held.error.statusCode === 429 ? photoModelErrorText(text, i18n.language, held.error) : text('version.loadFailed')}</p>
          <button
            type="button"
            disabled={waiting}
            onClick={held.retry}
            className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:cursor-not-allowed disabled:text-ink-300"
          >
            {text('version.retry')}
          </button>
        </>
      ) : (
        <p role="status">{text('version.loading')}</p>
      )}
    </div>
  );
}

/**
 * The six renders of a version, one shown at a time. They are private files of the API (bearer token), so each is
 * fetched as a blob and held by `version + view` (`lib/heldBlob.ts`): a poll that brings the same version again loads
 * nothing, and the object URLs are revoked when the card goes. A view is fetched when it is first chosen and then
 * stays, so a phone does not download six images to show one.
 */
function Renders({ version }: { version: PhotoModelVersion }) {
  const text = usePhotoModelText();
  const views = version.renders.flatMap((render) => {
    const label = text(`version.view.${render.view}`);
    return label ? [{ ...render, label }] : [];
  });
  const [selected, setSelected] = useState<PhotoModelView | null>(null);
  const [visited, setVisited] = useState<readonly PhotoModelView[]>([]);
  const buttons = useRef(new Map<PhotoModelView, HTMLButtonElement>());
  if (views.length === 0) return <p className="text-sm text-ink-700">{text('version.noRenders')}</p>;
  const shown = views.find((entry) => entry.view === selected)?.view ?? views[0]!.view;
  // The first view is the one shown before anything is chosen; it and every view chosen since stay mounted.
  const mounted = [views[0]!.view, ...visited, shown];
  const choose = (view: PhotoModelView) => {
    setSelected(view);
    setVisited((seen) => (seen.includes(view) ? seen : [...seen, view]));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = views.findIndex((entry) => entry.view === shown);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : step !== 0 ? (index + step + views.length) % views.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = views[target]!.view;
    choose(next);
    buttons.current.get(next)?.focus();
  };
  return (
    <div className="space-y-3" data-testid="photo-model-renders">
      <div role="radiogroup" aria-label={text('version.viewsLabel') ?? undefined} onKeyDown={onKeyDown} className="flex flex-wrap gap-2">
        {views.map(({ view, label }) => {
          const checked = view === shown;
          return (
            <button
              key={view}
              ref={(element) => {
                if (element) buttons.current.set(view, element);
                else buttons.current.delete(view);
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => choose(view)}
              className={cn(
                'min-h-11 min-w-11 rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                checked ? 'border-ink-950 bg-ink-950 text-white' : 'border-ink-200 bg-white text-ink-900 hover:bg-ink-100',
              )}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="w-full max-w-[512px]">
        {views
          .filter((entry) => mounted.includes(entry.view))
          .map((entry) => (
            <RenderImage key={entry.view} identity={`${version.id}:${entry.view}`} apiPath={entry.apiPath} alt={text('version.alt', { view: entry.label }) ?? entry.label} hidden={entry.view !== shown} />
          ))}
      </div>
    </div>
  );
}

/**
 * The 3D preview from the version's GLB, with the model page's own viewer (`ModelCanvas`). The file (up to 6 MB) is
 * fetched only when the vendor opens the preview (GLB-first: the newest DETAILED version opens it at once on a wide screen,
 * see `previewOpensItself`), as a blob held by the version; without a file the card says so and
 * the renders stay.
 */
/**
 * OC-17 (spec §9; owner, 2026-12-14): whether the 3D view of a DETAILED version loads by itself. Only the newest version, on a
 * wide screen, outside the phone's WebView (`window.ReactNativeWebView`, which react-native-webview injects into every page
 * it shows) and without the browser's data saver; otherwise (a phone, an earlier version) it waits for "Show 3D".
 */
export function previewOpensItself(version: Pick<PhotoModelVersion, 'engine'>, newest: boolean, narrow: boolean): boolean {
  if (version.engine !== 'DETAILED' || !newest || narrow || typeof window === 'undefined') return false;
  const host = window as { ReactNativeWebView?: unknown };
  const connection = (navigator as { connection?: { saveData?: boolean } }).connection;
  return !host.ReactNativeWebView && connection?.saveData !== true;
}

function Preview({ version, newest }: { version: PhotoModelVersion; newest: boolean }) {
  const text = usePhotoModelText();
  const narrow = useMediaQuery('(max-width: 767px)');
  const [opened, setOpen] = useState(false);
  const open = opened || previewOpensItself(version, newest, narrow);
  const [broken, setBroken] = useState(false);
  const { i18n } = useTranslation();
  const held = useHeldBlob(`${version.id}:glb`, version.glbApiPath, { enabled: open });
  const waiting = useRetryWait(held.state === 'failed' ? held.error : null);
  const title = text('version.preview.title');
  if (!version.glbApiPath) return <p className="text-sm text-ink-700">{text('version.preview.none')}</p>;
  const failed = held.state === 'failed' || broken;
  const gone = held.state === 'failed' && fileGone(held.error);
  const limited = held.state === 'failed' && isApiError(held.error) && held.error.statusCode === 429;
  return (
    <div className="space-y-2" data-testid="photo-model-preview">
      {title && <h4 className="text-sm font-semibold text-ink-950">{title}</h4>}
      {!open ? (
        <Button variant="secondary" className="min-h-11" onClick={() => setOpen(true)}>
          {text(version.engine === 'DETAILED' ? 'version.preview.show3d' : 'version.preview.open')}
        </Button>
      ) : gone ? (
        <p role="status" className="text-sm text-ink-700">{text('version.fileGone')}</p>
      ) : failed ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-ink-700">{limited ? photoModelErrorText(text, i18n.language, held.error) : text('version.preview.failed')}</p>
          <Button
            variant="secondary"
            className="min-h-11"
            disabled={waiting}
            onClick={() => {
              setBroken(false);
              held.retry();
            }}
          >
            {text('version.retry')}
          </Button>
        </div>
      ) : held.state === 'ready' && held.url ? (
        <>
          <div className="flex h-[300px] items-center justify-center overflow-hidden rounded-xl bg-ink-100">
            <Suspense fallback={<p role="status" className="text-sm text-ink-500">{text('version.preview.loading')}</p>}>
              <ModelCanvas key={held.url} url={held.url} onError={() => setBroken(true)} />
            </Suspense>
          </div>
          <p className="text-xs text-ink-500">{text('version.preview.hint')}</p>
        </>
      ) : (
        <p role="status" className="text-sm text-ink-700">{text('version.preview.loading')}</p>
      )}
    </div>
  );
}

/**
 * OC-10a part 11: one rendered version as its vendor sees it: the six renders, the 3D preview, the three-step band,
 * the checks as sentences, what nothing checked, and the open questions, read-only. Never a score, a number of a
 * check, a part's name or anything else of how the model was made (OC-00 rule 12): the version was rebuilt from the
 * permitted fields in `photoModel.api.ts`, and every sentence here comes from a code this build knows.
 *
 * Parts 12 and 13 fill its slots: `compare` (the photo beside the render, with the correction form) takes the place of
 * the renders, `answering` the place of the read-only questions, `onCorrect` turns a CORRECT row into a way into the
 * form, and `actions` (the accept step, part 10) renders last. `onConfirm` gives the rows that explain themselves
 * (PARTS_REMOVED, CHANGED_OUTSIDE_LAYER) their second way out: confirming "the product is like this" in the accept step.
 */
export function PhotoModelVersionCard({
  version,
  questions,
  actions,
  compare,
  answering,
  onCorrect,
  onConfirm,
  excludeQuestionIds = [],
  note,
  newest = false,
}: {
  version: PhotoModelVersion;
  /** The run's open questions; the ones of this version and of the run itself are listed. */
  questions: readonly PhotoModelQuestion[];
  /** Part 10: the accept step (or why this version cannot be accepted now). */
  actions?: ReactNode;
  /** Part 10: a FAIL row that explains itself offers "the product is like this"; called with the row's code. */
  onConfirm?: (code: string) => void;
  /** Part 12: replaces the renders (the compare view and the correction form). */
  compare?: ReactNode;
  /** Part 12: replaces the read-only list of questions (the answers form). */
  answering?: ReactNode;
  /** Part 12: a CORRECT row offers to ask for a correction; called with the row's check layer. */
  onCorrect?: (checkLayer: string) => void;
  /** Questions shown elsewhere on the page (the size question has its own card). */
  excludeQuestionIds?: readonly string[];
  /** A line under the title (an earlier version is shown). */
  note?: ReactNode;
  /** OC-17: the version is the run's newest (only that one's 3D view may load by itself). */
  newest?: boolean;
}) {
  const text = usePhotoModelText();
  const title = text('version.title', { n: version.n });
  const origin = versionOriginLine(text, version);
  const ranAs = versionRanAsLine(text, version);
  const layers = version.uncheckedLayers.flatMap((layer) => text(`version.layer.${layer}`) ?? []);
  const open = questions.filter((question) => (question.versionId === null || question.versionId === version.id) && !excludeQuestionIds.includes(question.id)).flatMap((question) => {
    const sentence = questionText(text, question);
    return sentence ? [{ question, sentence }] : [];
  });
  const asked = open.flatMap(({ question }) => (question.source === 'CHECK' && question.code ? [question.code] : []));
  const { findings, unchecked, other, team } = checkSentences(text, version.checks, asked);
  return (
    <section aria-label={title ?? undefined} data-testid="photo-model-version" data-version={version.n} className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
        <CaptureBandChip band={version.band} />
        {version.accepted && <span className="rounded-full border border-ink-200 px-3 py-1.5 text-xs font-semibold text-ink-900">{text('version.accepted')}</span>}
      </div>
      {/* Part 8 review: which round made it and in which layer, and a frame correction that ran as a parts correction. */}
      {origin && <p data-testid="photo-model-version-origin" className="text-sm text-ink-700">{origin}</p>}
      {ranAs && <p data-testid="photo-model-version-ran-as" className="text-sm text-ink-900">{ranAs}</p>}
      {note}

      {/* OC-17 (spec §9): GLB-first for a DETAILED version (the 3D view above the renders); a FAST version as before. */}
      {version.engine === 'DETAILED' && <Preview version={version} newest={newest} />}
      {compare ?? <Renders version={version} />}
      {version.engine !== 'DETAILED' && <Preview version={version} newest={newest} />}

      <div className="space-y-2" data-testid="photo-model-checks">
        <h3 className="text-sm font-semibold text-ink-950">{text('version.checks.title')}</h3>
        {findings.length > 0 ? (
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-900">
            {findings.map((finding) => {
              const { sentence, note: rowNote, code, level, layer, action } = finding;
              // PARTS_REMOVED and CHANGED_OUTSIDE_LAYER (FAIL): what happened, and both ways out (correct it, or confirm it in the
              // accept step). Part 8 review: a PARTS_REMOVED FLAG (the frame measured from the scan) is not confirmed there, and a
              // FAIL about the frame's bars alone keeps "confirm" without the "a part was taken away" explanation.
              const explain = explainsItself(finding) ? text(`version.checks.explain.${code}`) : null;
              const correct = onCorrect && action === 'CORRECT' ? text('version.checks.correct') : null;
              const confirm = onConfirm && level === 'FAIL' && CONFIRMABLE.includes(code) ? text('version.checks.confirm') : null;
              return (
                <li key={`${sentence}|${rowNote ?? ''}|${action ?? ''}`} data-check-code={code}>
                  {sentence}
                  {rowNote && <span data-check-note className="block text-xs text-ink-500">{rowNote}</span>}
                  {explain && <span data-check-explain className="block text-xs text-ink-700">{explain}</span>}
                  {(correct || confirm) && (
                    <span className="mt-1 flex flex-wrap items-center gap-2">
                      {correct && (
                        <button
                          type="button"
                          onClick={() => onCorrect!(layer)}
                          className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
                        >
                          {correct}
                        </button>
                      )}
                      {/* "The product is like this" is said in the accept step: this ticks it there and goes to it. */}
                      {confirm && (
                        <button
                          type="button"
                          data-check-confirm
                          onClick={() => onConfirm!(code)}
                          className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
                        >
                          {confirm}
                        </button>
                      )}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          !other && !team && <p className="text-sm text-ink-700">{text('version.checks.none')}</p>
        )}
        {other && <p className="text-sm text-ink-900">{text('version.checks.other')}</p>}
        {team && <p className="text-sm text-ink-900">{text('version.checks.teamOther')}</p>}
      </div>

      {(layers.length > 0 || unchecked.length > 0) && (
        <div className="space-y-2" data-testid="photo-model-unchecked">
          <h3 className="text-sm font-semibold text-ink-950">{text('version.unchecked.title')}</h3>
          <p className="text-sm text-ink-700">{text('version.unchecked.intro')}</p>
          {layers.length > 0 && <p className="text-sm text-ink-900">{layers.join(', ')}</p>}
          {unchecked.length > 0 && (
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-900">
              {unchecked.map((sentence) => (
                <li key={sentence}>{sentence}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {answering ?? (open.length > 0 && (
        <div className="space-y-2" data-testid="photo-model-questions">
          <h3 className="text-sm font-semibold text-ink-950">{text('version.questions.title')}</h3>
          <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-900">
            {open.map(({ question, sentence }) => (
              <li key={question.id} data-question-source={question.source}>
                {/* A MODEL question is the model's own sentence: text content only, in its own language. */}
                <span lang={question.source === 'MODEL' ? 'tr' : undefined} className="[overflow-wrap:anywhere]">{sentence}</span>
                {question.photoIndex !== null && <span className="ml-1.5 whitespace-nowrap text-xs text-ink-500">{text('version.questions.photo', { n: question.photoIndex + 1 })}</span>}
                {question.options.length > 0 && <span className="block text-xs text-ink-500 [overflow-wrap:anywhere]">{question.options.join(' · ')}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {actions}
    </section>
  );
}
