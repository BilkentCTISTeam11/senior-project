import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HomeExteriorSchema, type ExteriorDoorAnswer, type ExteriorRoofType, type HomeExterior } from '@keyif/scene-schema';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { cn } from '../lib/cn';
import { toErrorText } from '../lib/errorText';
import {
  FLOOR_RANGE, layerOwnEdits, OVERHANG_RANGE, parseDecimal, PITCH_RANGE, pruneDoors, rebaseExterior, ROOF_TYPES, sameExterior, setDoorAnswer, setFloorAboveGround, setRoofNumber, setRoofType,
  type ExteriorRebase,
} from './exteriorDraft';
import { analyseExterior } from './exteriorFacts';
import { PlacementConfirm } from './HomePlacementPanel';
import { exteriorErrorKind, exteriorSupported, handleHomeChanged, homeKey, refetchHome, updateHomeExterior, type ExteriorErrorKind, type HomeDetail } from './homes.api';

/**
 * P3-9 web slice: the "Dış görünüm" card of the home page (docs/tasks/mobile/P3-9-exterior-envelope.md, owner answers 2026-11-15): the roof (type,
 * pitch, eave), the height above the ground, and the doors that open to an unscanned side (asked per door: balcony / unscanned room / exterior
 * door; plain wall until answered). Edits are a DRAFT that the page previews live in the overview; Save sends ONE PATCH with the whole object.
 * Left out on purpose: facade finishes (the web has no stone or render material to pick, spec S6 plans new procedural kinds), the north
 * control, the plot, the ridge axis, the shed fall and the parapet. They are kept untouched in whatever object is saved.
 */

export interface ExteriorDraft {
  /** The API sent `exterior` (capability `home-exterior@1`) and has not refused it: the card shows. */
  supported: boolean;
  /** The saved settings (`null` = nothing chosen). */
  saved: HomeExterior | null;
  /** The unsaved edit as it stands over the saved settings (laid over a newer saved value when other fields moved); `undefined` = no edit in progress. */
  draft: HomeExterior | null | undefined;
  /** What the overview shows: the draft, else the saved settings; `undefined` when unsupported (the overview then reads the home itself). */
  value: HomeExterior | null | undefined;
  dirty: boolean;
  /**
   * What a Save sends: the draft and the `baseUpdatedAt` that goes with it. The draft keeps the version it was started on: when the saved
   * settings moved underneath it in a field it also changed, the ORIGINAL version is sent so the API answers 409 HOME_CHANGED (never an
   * overwrite of the other device's change); when they moved in other fields the draft is already laid over them and the current version is sent.
   */
  base: () => string;
  /** The draft clashes with settings saved elsewhere (a Save will answer 409). */
  conflicting: boolean;
  /**
   * After a 409 HOME_CHANGED, with the home as reloaded: the draft becomes the user's own edits laid over that home (the user wins a field both
   * changed, the other device's other fields are kept) and stands on its version, so the next Save goes through.
   */
  acknowledgeChange: (fresh: Pick<HomeDetail, 'exterior' | 'updatedAt'>) => void;
  edit: (next: HomeExterior | null) => void;
  discard: () => void;
  /** The API refused the field as unknown: hide the card and forget the draft. */
  markUnsupported: () => void;
}

/**
 * The draft of one home, kept by the page so it survives a change of view (the card is shown under the overview only). `wanted` is the page's
 * reading of the `?exterior=1` flag (`exteriorSkinWanted`, the skin's own): off, the card is hidden like on an old API, nothing saved is touched.
 */
export function useExteriorDraft(home: HomeDetail | undefined, wanted = true): ExteriorDraft {
  // The draft and what it was started on (W3): the saved settings and the home's `updatedAt` at that time.
  const [started, setStarted] = useState<{ draft: HomeExterior | null; base: HomeExterior | null; updatedAt: string } | undefined>(undefined);
  const [legacy, setLegacy] = useState(false);
  const [seenId, setSeenId] = useState(home?.id);
  if (seenId !== home?.id) {
    setSeenId(home?.id);
    setStarted(undefined);
    setLegacy(false);
  }
  const supported = wanted && !!home && exteriorSupported(home) && !legacy;
  const saved = home?.exterior ?? null;
  const updatedAt = home?.updatedAt ?? '';
  const rebase: ExteriorRebase | undefined = started ? rebaseExterior(started.base, started.draft, saved) : undefined;
  const draft = rebase?.value;
  const dirty = supported && rebase !== undefined && !sameExterior(rebase.value, saved);
  return {
    supported,
    saved,
    draft: supported ? draft : undefined,
    value: !supported ? undefined : rebase ? rebase.value : saved,
    dirty,
    base: () => (started && rebase?.kind === 'conflict' ? started.updatedAt : updatedAt),
    conflicting: supported && rebase?.kind === 'conflict',
    acknowledgeChange: (fresh) => setStarted((cur) => (cur ? { draft: layerOwnEdits(cur.base, cur.draft, fresh.exterior ?? null), base: fresh.exterior ?? null, updatedAt: fresh.updatedAt } : cur)),
    // An edit stands on what is on screen: while the draft is laid over a newer saved value (or nothing moved) it now starts from that value;
    // in a conflict the draft keeps its first base, so the clash is not forgotten.
    edit: (next) => setStarted((cur) => (cur && rebaseExterior(cur.base, cur.draft, saved).kind === 'conflict' ? { ...cur, draft: next } : { draft: next, base: saved, updatedAt })),
    discard: () => setStarted(undefined),
    markUnsupported: () => { setLegacy(true); setStarted(undefined); },
  };
}

type NumberKey = 'pitch' | 'overhang' | 'floor';
const RANGES = { pitch: PITCH_RANGE, overhang: OVERHANG_RANGE, floor: FLOOR_RANGE } as const;
/** The schema paths the API names in `details.path`, as the card's own words (any other path is shown as the API sent it). */
const PATH_LABEL: Record<string, string> = {
  'roof.type': 'pathRoofType', 'roof.pitchDeg': 'pathPitch', 'roof.overhang': 'pathOverhang', 'ground.floorAboveGround': 'pathFloor', doors: 'pathDoors',
};
const DOOR_ANSWERS: readonly ExteriorDoorAnswer[] = ['BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR'];

const choice = 'inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-emerald-600';
const choiceState = (on: boolean) => (on ? 'border-emerald-600 bg-emerald-50 text-ink-950' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100');

type Message = { tone: 'danger' | 'success'; text: string; testid?: string };

export function ExteriorCard({ home, ext }: { home: HomeDetail; ext: ExteriorDraft }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = i18n.resolvedLanguage ?? 'tr';
  const num = (n: number, digits = 2) => new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(n);
  const metres = (n: number) => new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const value = ext.value ?? null;
  // What the user has typed in a numeric field while it is being edited (shown as typed, even when it is not a valid number yet).
  const [typed, setTyped] = useState<Partial<Record<NumberKey, string>>>({});
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  const factsKey = JSON.stringify([value?.ground?.floorAboveGround ?? 0, value?.doors ?? null, value?.roof ?? null]);
  // One envelope build per (home, height, door answers, roof): the draft's other fields never change what the engine says.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const facts = useMemo(() => (ext.supported ? analyseExterior(home, value) : null), [ext.supported, home, factsKey]);

  if (!ext.supported) return null;

  const roofType: ExteriorRoofType = value?.roof?.type ?? 'GABLE';
  const pitched = roofType !== 'FLAT';
  const shown: NumberKey[] = pitched ? ['pitch', 'overhang', 'floor'] : ['floor'];
  const current = (key: NumberKey): number | undefined => (key === 'pitch' ? value?.roof?.pitchDeg : key === 'overhang' ? value?.roof?.overhang : value?.ground?.floorAboveGround);
  const textOf = (key: NumberKey) => typed[key] ?? (current(key) === undefined ? '' : num(current(key)!));
  const errorOf = (key: NumberKey): string | undefined => {
    const parsed = parseDecimal(textOf(key));
    const [lo, hi] = RANGES[key];
    return parsed === 'invalid' || (parsed !== null && (parsed < lo || parsed > hi)) ? t('homes.exterior.range', { min: num(lo), max: num(hi) }) : undefined;
  };
  const hasError = shown.some((key) => errorOf(key) !== undefined);

  const edit = (next: HomeExterior) => { setMessage(null); ext.edit(next); };
  const onNumber = (key: NumberKey, text: string) => {
    setTyped((cur) => ({ ...cur, [key]: text }));
    const parsed = parseDecimal(text);
    const [lo, hi] = RANGES[key];
    if (parsed === 'invalid' || (parsed !== null && (parsed < lo || parsed > hi))) return; // shown as an error; the last valid value stays in the draft
    const n = parsed ?? undefined;
    edit(key === 'floor' ? setFloorAboveGround(value, n) : setRoofNumber(value, key === 'pitch' ? 'pitchDeg' : 'overhang', n));
  };
  const onType = (type: ExteriorRoofType) => {
    if (type === 'FLAT') setTyped(({ pitch: _p, overhang: _o, ...rest }) => rest);
    edit(setRoofType(value, type));
  };
  const nameOf = (spaceId: string) => {
    const s = home.spaces.find((x) => x.id === spaceId);
    return s ? s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)) : '';
  };

  /** One PATCH; a success puts the answered home in the cache, forgets the draft and says so; a failure keeps the draft. */
  const send = async (body: HomeExterior | null, done: string, baseUpdatedAt: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const detail = await updateHomeExterior(home.id, body, baseUpdatedAt);
      queryClient.setQueryData(homeKey(home.id), detail);
      setTyped({});
      ext.discard();
      setMessage({ tone: 'success', text: t(done), testid: 'exterior-saved' });
    } catch (error) {
      const kind: ExteriorErrorKind = exteriorErrorKind(error);
      if (kind.kind === 'oldApi') ext.markUnsupported();
      else if (kind.kind === 'changed') {
        handleHomeChanged(queryClient, home.id, error);
        // The reload is awaited: this 409 may be how the tab first learns of the change, so the draft must stand on what the server now holds
        // (a failed reload keeps the draft as it is; the next Save then answers 409 again, never an overwrite).
        try { ext.acknowledgeChange(await refetchHome(queryClient, home.id)); } catch { /* the draft stays on its old base */ }
        setMessage({ tone: 'danger', text: t('homes.exterior.changed') });
      } else if (kind.kind === 'invalid') setMessage({ tone: 'danger', text: invalidText(kind.path, kind.reason) });
      else setMessage({ tone: 'danger', text: toErrorText(t, error) });
    } finally {
      setBusy(false);
      setConfirmReset(false);
    }
  };
  const invalidText = (path: string, reason: string) => {
    if (reason === 'EXTERIOR_TOO_LARGE') return t('homes.exterior.tooLarge');
    if (path === '') return t('homes.exterior.invalidWhole');
    const key = PATH_LABEL[path] ?? (path.startsWith('doors.') ? PATH_LABEL.doors : undefined);
    return t('homes.exterior.invalidAt', { field: key ? t(`homes.exterior.${key}`) : path });
  };
  const onSave = () => {
    if (ext.draft === undefined || hasError) return;
    // Answers that no longer apply are dropped, and the object is checked against the schema before it leaves the page.
    const body = ext.draft === null ? null : pruneDoors(ext.draft, facts?.stale ?? []);
    const parsed = body === null ? null : HomeExteriorSchema.safeParse(body);
    if (parsed && !parsed.success) {
      const issue = parsed.error.issues[0]!;
      setMessage({ tone: 'danger', text: invalidText(issue.path.map(String).join('.'), issue.message) });
      return;
    }
    void send(parsed ? parsed.data : null, 'homes.exterior.saved', ext.base());
  };

  const pitchDefault = roofType === 'SHED' ? 12 : 30;
  const hints: Record<NumberKey, { label: string; placeholder: string; hint: string }> = {
    pitch: { label: t('homes.exterior.pitch'), placeholder: num(pitchDefault), hint: t('homes.exterior.pitchHint', { value: num(pitchDefault) }) },
    overhang: { label: t('homes.exterior.overhang'), placeholder: num(0.5), hint: t('homes.exterior.overhangHint', { value: num(0.5) }) },
    floor: { label: t('homes.exterior.floorAbove'), placeholder: num(0), hint: t('homes.exterior.floorAboveHint') },
  };
  const field = (key: NumberKey) => (
    <Field
      key={key}
      label={hints[key].label}
      inputMode="decimal"
      autoComplete="off"
      value={textOf(key)}
      placeholder={hints[key].placeholder}
      hint={hints[key].hint}
      {...(errorOf(key) ? { error: errorOf(key)! } : {})}
      onChange={(event) => onNumber(key, event.target.value)}
    />
  );

  return (
    <section data-testid="exterior-card" aria-labelledby="exterior-card-title" className="mt-4 space-y-4 rounded-xl border border-ink-200 bg-white p-4">
      <div>
        <h2 id="exterior-card-title" className="text-base font-semibold">{t('homes.exterior.title')}</h2>
        <p className="mt-1 text-sm text-ink-700">{t('homes.exterior.intro')}</p>
      </div>

      <div className="space-y-2">
        <p id="exterior-roof-type" className="text-sm font-medium text-ink-700">{t('homes.exterior.roofType')}</p>
        <div role="radiogroup" aria-label={t('homes.exterior.roofType')} className="flex flex-wrap gap-2">
          {ROOF_TYPES.map((type) => (
            <button key={type} type="button" role="radio" aria-checked={roofType === type} className={cn(choice, choiceState(roofType === type))} onClick={() => onType(type)}>
              {t(`homes.exterior.roofTypes.${type}`)}
            </button>
          ))}
        </div>
        {facts?.refusal && (
          <p data-testid="exterior-roof-refused" role="status" className="rounded-lg bg-warning-600/10 px-3 py-2 text-sm text-ink-900">
            {t('homes.exterior.roofRefused', { reason: t(`homes.exterior.roofRefusal.${facts.refusal}`) })}
          </p>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">{shown.map(field)}</div>

      {facts && (
        <p data-testid="exterior-wall" className="text-sm text-ink-700">
          {t(facts.thickness.source === 'DEFAULT' ? 'homes.exterior.wallDefault' : 'homes.exterior.wallSet', { thickness: metres(facts.thickness.value) })}
        </p>
      )}

      {facts && facts.doors.length > 0 && (
        <div data-testid="exterior-doors" className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold">{t('homes.exterior.doorsTitle')}</h3>
            <p className="mt-0.5 text-sm text-ink-700">{t('homes.exterior.doorsHelp')}</p>
          </div>
          {facts.doors.map((row) => (
            <div key={row.openingId} data-testid={`exterior-door-${row.openingId}`} className="space-y-1.5">
              <p id={`exterior-door-label-${row.openingId}`} data-testid="exterior-door-label" className="text-sm text-ink-900">
                {t('homes.exterior.doorRow', { room: nameOf(row.spaceId), width: metres(row.width) })}
              </p>
              <div role="radiogroup" aria-labelledby={`exterior-door-label-${row.openingId}`} className="flex flex-wrap gap-2">
                {DOOR_ANSWERS.map((answer) => (
                  <button key={answer} type="button" role="radio" aria-checked={row.answer === answer} className={cn(choice, choiceState(row.answer === answer))} onClick={() => edit(setDoorAnswer(value, row.openingId, answer))}>
                    {t(`homes.exterior.doorAnswer.${answer}`)}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {message?.tone === 'danger' && <Alert tone="danger">{message.text}</Alert>}
      {message?.tone === 'success' && <p data-testid={message.testid} role="status" className="text-sm text-emerald-700">{message.text}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={busy} disabled={!ext.dirty || hasError} onClick={onSave}>{t('common.save')}</Button>
        <Button size="sm" variant="secondary" disabled={!ext.dirty || busy} onClick={() => { setTyped({}); setMessage(null); ext.discard(); }}>{t('homes.exterior.undo')}</Button>
        <Button size="sm" variant="ghost" disabled={ext.saved === null || busy} onClick={() => setConfirmReset(true)}>{t('homes.exterior.reset')}</Button>
      </div>

      {confirmReset && (
        <PlacementConfirm title={t('homes.exterior.resetTitle')} confirm={t('homes.exterior.resetConfirm')} cancel={t('common.cancel')} tone="danger" onCancel={() => setConfirmReset(false)} onConfirm={() => void send(null, 'homes.exterior.resetDone', home.updatedAt)}>
          <p>{t('homes.exterior.resetBody')}</p>
        </PlacementConfirm>
      )}
    </section>
  );
}
