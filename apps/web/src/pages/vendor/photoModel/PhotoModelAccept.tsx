import { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../../api/client';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import {
  acceptIncompleteOf, type AcceptInput, type AcceptMissing, type AcceptRequirements, type PhotoModelCheck, type PhotoModelVersion, withAcceptDetails,
} from '../../../vendor/photoModel.api';
import { checkRowSentence, photoModelErrorText, type PhotoModelText, type SentenceRow, usePhotoModelText, useRetryWait } from './photoModelText';

/** What the vendor has ticked in the accept step of one version (kept by the page, so a check row can tick one). */
export interface AcceptDraft {
  versionId: string;
  open: boolean;
  /** FAIL codes confirmed "the product is like this" (TEAM rows: "accept as it is"). */
  codes: readonly string[];
  /** Unchecked layers ticked "I compared this with my photos". */
  layers: readonly string[];
}
export const emptyAccept = (versionId: string): AcceptDraft => ({ versionId, open: false, codes: [], layers: [] });

/** One line of the step: a FAIL code to confirm or a layer to tick, with the sentence the vendor reads for it. */
export interface AcceptItem {
  kind: 'code' | 'layer';
  key: string;
  sentence: string;
  team: boolean;
}

/**
 * The step's lines as sentences, never as codes (OC-00 rules 12 and 19). A code or layer this build has no text for is
 * still listed (the server would refuse the accept without it), with a numbered neutral sentence.
 */
export function acceptItems(text: PhotoModelText, requirements: AcceptRequirements, checks: readonly PhotoModelCheck[] = []): AcceptItem[] {
  let otherCodes = 0;
  let otherLayers = 0;
  const codes = requirements.confirm.map(({ code, team }): AcceptItem => {
    // The sentence of the version's FAIL rows of the code, as the card shows it (part 8 review: by what each row found); a
    // code with no row in the version (the server named it) reads its base sentence.
    const rows: readonly SentenceRow[] = checks.filter((row) => row.code === code && row.level === 'FAIL');
    const sentences = [...new Set((rows.length > 0 ? rows : [{ code, level: 'FAIL' }]).flatMap((row) => checkRowSentence(text, row) ?? []))];
    const own = sentences.length > 0 ? sentences.join(' ') : null;
    return { kind: 'code', key: code, team, sentence: own ?? text('accept.failOther', { n: ++otherCodes }) ?? '' };
  });
  const layers = requirements.layers.map((layer): AcceptItem => {
    const name = text(`version.layer.${layer}`);
    return { kind: 'layer', key: layer, team: false, sentence: (name ? text('accept.layer', { layer: name }) : null) ?? text('accept.layerOther', { n: ++otherLayers }) ?? '' };
  });
  return [...codes, ...layers];
}

/** Which line a refusal names: a key the server called unknown, or the lines it still misses. */
function refusalKeys(error: unknown): { code: string[]; layer: string[] } {
  const missing = acceptIncompleteOf(error);
  if (missing) return { code: missing.unconfirmed, layer: missing.unticked };
  if (!isApiError(error)) return { code: [], layer: [] };
  const details = error.details !== null && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : {};
  const key = typeof details.key === 'string' ? details.key : null;
  if (!key) return { code: [], layer: [] };
  return error.code === 'ACCEPT_CONFIRMATION_UNKNOWN' ? { code: [key], layer: [] } : error.code === 'ACCEPT_LAYER_UNKNOWN' ? { code: [], layer: [key] } : { code: [], layer: [] };
}

/**
 * OC-10a part 10 (spec D5, D10): accepting a version. Closed, it is one button under the version; open, it lists what the
 * vendor must say first (computed from the run, `acceptRequirementsOf`): every FAIL with its sentence and the confirmation
 * "the product is like this" (a fault of ours: "accept as it is", with the line that our team looks at it), every layer
 * nothing checked with "I compared this with my photos"; then what accepting does. The button sends once (a guard that
 * holds from the first click) and only when every line is ticked.
 *
 * The server decides: a 409 PHOTO_MODEL_ACCEPT_INCOMPLETE names what it still misses, and those lines are added and
 * marked; a key it calls unknown (the page's picture was old) is marked, left out of the next request and the run is read
 * again. Every refusal has its own sentence (context `accept`). After a success the run reads ACCEPTED and in review, and
 * the page closes the step by itself.
 */
export const PhotoModelAccept = forwardRef<HTMLElement, {
  version: PhotoModelVersion;
  requirements: AcceptRequirements;
  draft: AcceptDraft;
  onDraft: (next: AcceptDraft) => void;
  onSend: (input: AcceptInput) => Promise<unknown>;
  /** The step had ticks (or was open) for another version: they were not carried over, and a line says so (review m5). */
  ticksReset?: boolean;
}>(function PhotoModelAccept({ version, requirements: computed, draft, onDraft, onSend, ticksReset = false }, ref) {
  const text = usePhotoModelText();
  const { i18n } = useTranslation();
  const ids = useId();
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // What the server said is still missing (kept until the next send), and keys it called unknown for this version.
  const [missing, setMissing] = useState<AcceptMissing | null>(null);
  const [refused, setRefused] = useState<{ code: string[]; layer: string[] }>({ code: [], layer: [] });
  const waiting = useRetryWait(error);
  // The focus goes into the step when it opens (its title) and back to the button that opened it when it closes; a row's
  // "the product is like this" puts it on that row's tick instead (the page does).
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(draft.open);
  useEffect(() => {
    if (draft.open && !wasOpen.current) heading.current?.focus();
    if (!draft.open && wasOpen.current) opener.current?.focus();
    wasOpen.current = draft.open;
  }, [draft.open]);
  // Review of f25b24c6 (m4): a refusal moves the focus to what it is about: the first line it marks (its tick), else the
  // sentence that says what went wrong. Runs after the render that shows them.
  const step = useRef<HTMLElement | null>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!error) return;
    const first = step.current?.querySelector<HTMLInputElement>('[data-invalid] input[type="checkbox"]');
    (first ?? errorBox.current)?.focus();
  }, [error]);
  const setRefs = (element: HTMLElement | null) => {
    step.current = element;
    if (typeof ref === 'function') ref(element);
    else if (ref) ref.current = element;
  };

  const merged = withAcceptDetails(computed, missing, version.checks);
  const requirements: AcceptRequirements = {
    ...merged,
    confirm: merged.confirm.filter((entry) => !refused.code.includes(entry.code)),
    layers: merged.layers.filter((layer) => !refused.layer.includes(layer)),
  };
  const items = acceptItems(text, requirements, version.checks);
  const ticked = (item: AcceptItem) => (item.kind === 'code' ? draft.codes : draft.layers).includes(item.key);
  const marked = refusalKeys(error);
  const isMarked = (item: AcceptItem) => (item.kind === 'code' ? marked.code : marked.layer).includes(item.key);
  const complete = items.every(ticked);
  const title = text('accept.title');
  const errorId = `${ids}-error`;
  const blockedId = `${ids}-blocked`;

  const toggle = (item: AcceptItem, on: boolean) => {
    const list = item.kind === 'code' ? draft.codes : draft.layers;
    const next = on ? [...new Set([...list, item.key])] : list.filter((key) => key !== item.key);
    onDraft(item.kind === 'code' ? { ...draft, codes: next } : { ...draft, layers: next });
  };

  const send = async () => {
    if (sending.current || !complete) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      await onSend({
        versionId: version.id,
        // Only what this step lists and the vendor ticked: never a key the vendor did not see.
        confirmed: requirements.confirm.map((entry) => entry.code).filter((code) => draft.codes.includes(code)),
        // The word of the tick shown: "accept as it is" for a fault of ours.
        asIs: requirements.confirm.filter((entry) => entry.team && draft.codes.includes(entry.code)).map((entry) => entry.code),
        compared: requirements.layers.filter((layer) => draft.layers.includes(layer)),
      });
      setMissing(null);
    } catch (failure) {
      setError(failure);
      const incomplete = acceptIncompleteOf(failure);
      if (incomplete) setMissing(incomplete);
      if (isApiError(failure) && (failure.code === 'ACCEPT_CONFIRMATION_UNKNOWN' || failure.code === 'ACCEPT_LAYER_UNKNOWN')) {
        const keys = refusalKeys(failure);
        setRefused((current) => ({ code: [...new Set([...current.code, ...keys.code])], layer: [...new Set([...current.layer, ...keys.layer])] }));
      }
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  if (!draft.open) {
    const reset = ticksReset ? text('accept.ticksReset', { n: version.n }) : null;
    return (
      <section ref={setRefs} aria-label={title ?? undefined} data-testid="photo-model-accept" data-accept-open="false" className="space-y-2 border-t border-ink-200 pt-4">
        {title && <h3 className="text-base font-semibold text-ink-950">{title}</h3>}
        {/* Where the focus goes when this step took the place of another version's (the Workbench moves it here). */}
        {reset && (
          <p data-testid="accept-ticks-reset" data-accept-focus tabIndex={-1} role="status" className="text-sm font-semibold text-ink-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500">
            {reset}
          </p>
        )}
        <p className="text-sm text-ink-700">{text('accept.intro', { n: version.n })}</p>
        <Button ref={opener} data-accept-focus={reset ? undefined : true} className="min-h-11" onClick={() => onDraft({ ...draft, open: true })}>
          {text('accept.open', { n: version.n })}
        </Button>
      </section>
    );
  }

  const errorSentence = error ? photoModelErrorText(text, i18n.language, error, 'accept') : null;
  const codes = items.filter((item) => item.kind === 'code');
  const layers = items.filter((item) => item.kind === 'layer');
  const line = (item: AcceptItem) => {
    const id = `${ids}-${item.kind}-${item.key}`;
    const bad = isMarked(item);
    return (
      <li key={`${item.kind}:${item.key}`} data-accept-item={item.kind} data-accept-key={item.key} data-invalid={bad || undefined} aria-describedby={bad ? errorId : undefined} className={cn('space-y-2 rounded-[9px] border p-3', bad ? 'border-red-600' : 'border-ink-200')}>
        <p id={`${id}-sentence`} className="text-sm text-ink-950">{item.sentence}</p>
        {item.team && <p className="text-xs text-ink-500">{text('version.checks.action.TEAM')}</p>}
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-ink-950">
          <input
            type="checkbox"
            checked={ticked(item)}
            disabled={pending}
            aria-describedby={`${id}-sentence`}
            aria-invalid={bad || undefined}
            onChange={(event) => toggle(item, event.target.checked)}
            className="size-5 shrink-0"
          />
          <span>{text(item.kind === 'layer' ? 'accept.compared' : item.team ? 'accept.confirmTeam' : 'accept.confirm')}</span>
        </label>
      </li>
    );
  };

  return (
    <section ref={setRefs} aria-label={title ?? undefined} data-testid="photo-model-accept" data-accept-open="true" className="space-y-4 rounded-[10px] border border-ink-950 p-3 sm:p-4">
      <div className="space-y-1">
        <h3 ref={heading} tabIndex={-1} className="text-base font-semibold text-ink-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500">{title}</h3>
        <p className="text-sm font-semibold text-ink-950">{text('accept.version', { n: version.n })}</p>
        <p className="text-sm text-ink-700">{items.length > 0 ? text('accept.listIntro') : text('accept.nothingToConfirm')}</p>
      </div>

      {codes.length > 0 && (
        <div className="space-y-2" data-testid="accept-fails">
          <h4 className="text-sm font-semibold text-ink-950">{text('accept.failsTitle')}</h4>
          <ul className="space-y-2">{codes.map(line)}</ul>
        </div>
      )}
      {layers.length > 0 && (
        <div className="space-y-2" data-testid="accept-layers">
          <h4 className="text-sm font-semibold text-ink-950">{text('accept.layersTitle')}</h4>
          <ul className="space-y-2">{layers.map(line)}</ul>
        </div>
      )}

      <div className="space-y-1 rounded-[9px] bg-ink-100 p-3" data-testid="accept-what">
        <h4 className="text-sm font-semibold text-ink-950">{text('accept.whatTitle')}</h4>
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-900">
          {(['review', 'stops', 'photos', 'rejected'] as const).flatMap((key) => {
            const sentence = text(`accept.what.${key}`);
            return sentence ? [<li key={key}>{sentence}</li>] : [];
          })}
        </ul>
      </div>

      {errorSentence && (
        <div ref={errorBox} id={errorId} tabIndex={-1} data-testid="accept-error" data-error-code={isApiError(error) ? error.code : undefined} className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500">
          <Alert tone="danger">{errorSentence}</Alert>
        </div>
      )}
      {!complete && <p id={blockedId} className="text-sm text-ink-700">{text('accept.needAll')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={!complete || pending || waiting} loading={pending} aria-describedby={!complete ? blockedId : undefined} onClick={() => void send()}>
          {text('accept.send')}
        </Button>
        <Button variant="secondary" className="min-h-11" disabled={pending} onClick={() => onDraft({ ...draft, open: false })}>
          {text('accept.close')}
        </Button>
      </div>
    </section>
  );
});
