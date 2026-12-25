import { CHAMFER_MAX_ANGLE, CHAMFER_MIN_ANGLE, CHAMFER_MIN_RUN } from '@keyif/scene-engine';
import type { CeilingTransition } from '@keyif/scene-schema';

/**
 * LV-5e-m2: the draft of a dropped ceiling's transition ("Geçiş") in the Ölçüler tab, kept apart from
 * DimensionsTab so that file only carries small hooks.
 *
 * The run is edited in whole centimetres, but the document stores metres. `storedRun` keeps the stored value next to
 * the text: while the text still equals the stored run in centimetres, the stored metres are sent back unchanged
 * (a run of 0.237 m is shown as 24 and saved as 0.237 until the user edits the field).
 */
export type TransitionKind = 'NONE' | 'CHAMFER' | 'FULL';
export interface TransitionDraft {
  kind: TransitionKind;
  runCm: string;
  storedRun: number | null;
}
export type DropMode = 'area' | 'step' | 'frame';

export const NO_TRANSITION: TransitionDraft = { kind: 'NONE', runCm: '', storedRun: null };
export const TRANSITION_CODE = 'CEILING_TRANSITION_INVALID';

const cmText = (metres: number) => String(Math.round(metres * 100));
const RAD = 180 / Math.PI;

export function draftFromTransition(transition: CeilingTransition | null | undefined): TransitionDraft {
  if (!transition) return NO_TRANSITION;
  if (transition.kind === 'FULL') return { kind: 'FULL', runCm: '', storedRun: null };
  return { kind: 'CHAMFER', runCm: cmText(transition.run), storedRun: transition.run };
}

/** The transition a draft stands for: `null` for "Dik", `'invalid'` for a slope run that is not a positive number. */
export function parseTransition(draft: TransitionDraft | undefined): CeilingTransition | null | 'invalid' {
  if (!draft || draft.kind === 'NONE') return null;
  if (draft.kind === 'FULL') return { kind: 'FULL' };
  if (draft.storedRun !== null && draft.runCm === cmText(draft.storedRun)) {
    return { kind: 'CHAMFER', run: draft.storedRun };
  }
  const run = Number(draft.runCm) / 100;
  if (draft.runCm.trim() === '' || !Number.isFinite(run) || run <= 0) return 'invalid';
  return { kind: 'CHAMFER', run };
}

/** `area` with the draft's transition applied (no key for "Dik"), or `null` when the run is not a number. */
export function applyTransition<T extends { transition?: CeilingTransition }>(
  area: T,
  draft: TransitionDraft | undefined,
): T | null {
  const parsed = parseTransition(draft);
  if (parsed === 'invalid') return null;
  if (JSON.stringify(area.transition ?? null) === JSON.stringify(parsed)) return area;
  const next = { ...area };
  delete next.transition;
  if (parsed) next.transition = parsed;
  return next;
}

/** The area / frame as it goes on the wire: the `transition` key is ALWAYS present, the value or `null` for "Dik". */
export function withTransitionKey<T extends { transition?: CeilingTransition }>(
  value: T,
): Omit<T, 'transition'> & { transition: CeilingTransition | null } {
  const { transition, ...rest } = value;
  return { ...rest, transition: transition ?? null };
}

/** FULL is a single plane from the step line, or the frame ring; a rectangle or free outline would be a hip roof. */
export const allowsFull = (mode: DropMode) => mode === 'step' || mode === 'frame';

/** Switching mode keeps CHAMFER with its run and resets a FULL the new mode does not allow. */
export function transitionForMode(draft: TransitionDraft | undefined, mode: DropMode): TransitionDraft {
  if (!draft) return NO_TRANSITION;
  return draft.kind === 'FULL' && !allowsFull(mode) ? { ...draft, kind: 'NONE' } : draft;
}

/** The suggested run when "Eğimli" is chosen: 45° (run = drop), at most half a frame border. */
export function defaultRunCm(dropCm: number | null, widthCm: number | null): string {
  let run = dropCm !== null && Number.isFinite(dropCm) && dropCm > 0 ? dropCm : 10;
  if (widthCm !== null && Number.isFinite(widthCm) && widthCm > 0) run = Math.min(run, Math.floor(widthCm / 2));
  return String(Math.max(2, Math.round(run)));
}

export function selectKind(draft: TransitionDraft | undefined, kind: TransitionKind, defaultRun: string): TransitionDraft {
  const current = draft ?? NO_TRANSITION;
  if (kind === 'CHAMFER') return { ...current, kind, runCm: current.runCm.trim() === '' ? defaultRun : current.runCm };
  return { ...current, kind };
}

/**
 * The allowed run in whole centimetres for a drop (metres), from the engine's angle limits; the frame caps it strictly
 * below the border. `null` when no whole-centimetre run is allowed.
 */
export function chamferRunRangeCm(drop: number, frameWidth?: number): { min: number; max: number } | null {
  const minRun = Math.max(CHAMFER_MIN_RUN, drop / Math.tan(CHAMFER_MAX_ANGLE / RAD));
  const maxRun = drop / Math.tan(CHAMFER_MIN_ANGLE / RAD);
  const min = Math.ceil(minRun * 100 - 1e-6);
  let max = Math.floor(maxRun * 100 + 1e-6);
  if (frameWidth !== undefined) max = Math.min(max, Math.ceil(frameWidth * 100 - 1e-6) - 1);
  return max >= min ? { min, max } : null;
}

/** True when a run (metres) breaks the engine's limits for a drop: shorter than the minimum or outside the angle range. */
export function runBreaksLimits(drop: number, run: number): boolean {
  const angle = Math.atan2(drop, run) * RAD;
  return run < CHAMFER_MIN_RUN - 1e-9 || angle < CHAMFER_MIN_ANGLE - 1e-9 || angle > CHAMFER_MAX_ANGLE + 1e-9;
}

/** The face angle in whole degrees for a drop and a horizontal run (both metres). */
export const faceAngleDeg = (drop: number, run: number) => Math.round(Math.atan2(drop, run) * RAD);

/** An issue without `areaId` and with a frame-ish code belongs to the frame; everything else to the area / step. */
export const isFrameIssue = (issue: { code: string; areaId?: string }) =>
  !issue.areaId && (issue.code === TRANSITION_CODE || issue.code.startsWith('CEILING_FRAME') || issue.code === 'CEILING_SLAB_INVALID');

type WithTransition = { transition?: TransitionDraft };
/** The three drop drafts of DimensionsTab, as far as the transition is concerned. */
export type DropDraftLike =
  | { mode: 'area'; area: WithTransition & { elevation: string } }
  | { mode: 'step'; step: WithTransition & { elevation: string } }
  | { mode: 'frame'; frame: WithTransition & { elevation: string; width: string } };

export function dropTransition(draft: DropDraftLike | null): TransitionDraft | undefined {
  if (!draft) return undefined;
  return draft.mode === 'area' ? draft.area.transition : draft.mode === 'step' ? draft.step.transition : draft.frame.transition;
}

export function withDropTransition<D extends DropDraftLike>(draft: D, transition: TransitionDraft): D {
  if (draft.mode === 'area') return { ...draft, area: { ...draft.area, transition } };
  if (draft.mode === 'step') return { ...draft, step: { ...draft.step, transition } };
  return { ...draft, frame: { ...draft.frame, transition } };
}

const metres = (text: string) => (text.trim() !== '' && Number(text) > 0 && Number.isFinite(Number(text)) ? Number(text) / 100 : null);
/** The drop (and for the frame the border width) typed so far, in metres; `null` while not a number. */
export function dropMetres(draft: DropDraftLike): { drop: number | null; frameWidth: number | null } {
  if (draft.mode === 'area') return { drop: metres(draft.area.elevation), frameWidth: null };
  if (draft.mode === 'step') return { drop: metres(draft.step.elevation), frameWidth: null };
  return { drop: metres(draft.frame.elevation), frameWidth: metres(draft.frame.width) };
}

/** Applies the draft's slope to the parsed area and frame; `null` when a CHAMFER run is not a positive number. */
export function applyDropTransition<A extends { transition?: CeilingTransition }, F extends { transition?: CeilingTransition }>(
  draft: DropDraftLike | null,
  dropped: A | null,
  frame: F | null,
): { dropped: A | null; frame: F | null } | null {
  const transition = dropTransition(draft);
  if (!draft || !transition) return { dropped, frame };
  const nextDropped = dropped && applyTransition(dropped, transition);
  const nextFrame = frame && applyTransition(frame, transition);
  if (parseTransition(transition) === 'invalid') return null;
  return { dropped: nextDropped, frame: nextFrame };
}

/** The slope shown by the Geçiş control is not listed twice among the generic alerts. */
export const withoutTransitionIssues = <I extends { code: string }>(issues: I[]): I[] =>
  issues.filter((i) => i.code !== TRANSITION_CODE);

/** The draft for another mode: its defaults plus the slope the user chose (FULL reset where not allowed). */
export function switchDropMode<A extends WithTransition, F extends WithTransition, S extends WithTransition>(
  current: DropDraftLike | null,
  mode: DropMode,
  defaults: { area: A; frame: F; step: S },
): { mode: 'area'; area: A } | { mode: 'frame'; frame: F } | { mode: 'step'; step: S } {
  const transition = transitionForMode(dropTransition(current), mode);
  return mode === 'area'
    ? { mode, area: { ...defaults.area, transition } }
    : mode === 'frame'
      ? { mode, frame: { ...defaults.frame, transition } }
      : { mode, step: { ...defaults.step, transition } };
}
