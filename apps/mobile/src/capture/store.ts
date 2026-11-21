import { create } from 'zustand';
import { useSession } from '../auth/session';
import { normalizeCapture } from './normalizeCapture';
import { scanHints, type ScanHint } from './scanHints';
import type { CaptureMeta, CaptureResult, CaptureRoomInput, CaptureWarning } from './types';
import { MAX_OPENINGS, validateCapturedOpenings } from '../rooms/configurator';
import { editedOpening, mergeReviewOpenings, splitCapturedOpening, substituteEditedOpening, type OpeningPatch, type OpeningSplit } from './openingEdits';
import type { CapturedOpening } from './openingEdits';
import { rawScanHasColors } from './colors';
import { deriveLevelCandidate, isLevelObject, type LevelState } from './levels';
import { floorStepCandidate, floorStepUndoable, type FloorStepState } from './floorStep';
import { rebaseInput } from './rebase';
import { isStructureTrusted } from './structures';
import { isPlacedCaptureObject } from './objectSource';
import { effectiveOpeningKind, getCaptureKeyDef } from '@keyif/scene-schema';
import { SURFACE_PICK_MAX, surfaceRows, type SurfacePick } from './surfaceLane';

type CapturedObject = CaptureRoomInput['capturedObjects'][number];
export interface ObjectCorrection { category: string; visible: boolean; confirm?: true; width?: number; depth?: number; height?: number }

interface CaptureState {
  level: LevelState | null;
  /** LV-3 part 2: the answer to the measured floor step (null: not answered, nothing added). Memory only. */
  floorStep: FloorStepState | null;
  rawScanId: string | null;
  input: CaptureRoomInput | null;
  // meta.objects[].sourceId keeps raw RoomPlan ids in memory only, until discard or save.
  meta: CaptureMeta | null;
  openingEdited: boolean[];
  objectEdited: boolean[];
  structureOptOut: boolean[];
  typeConfirmed: boolean[];
  warnings: CaptureWarning[];
  hints: ScanHint[];
  rawHasColors: boolean;
  colorStripError: boolean;
  colorStripPending: boolean;
  saveColors: boolean;
  consent: boolean;
  name: string;
  roomId: string | null;
  saving: boolean;
  /** M9-1f: one catalogue product per surface-lane class ("Masa/raf üstü"), keyed by `cls`. Memory only; part 2 hands them to the editor. */
  surfacePicks: Record<string, SurfacePick>;
  /** M9-1f: classes the user removed from the card. */
  surfaceDismissed: string[];
  /** M9-1f B1: the classes the card showed (slug and catalogue checks passed); only these rows may go into the `detectionSummary`. Recorded by the card, memory only. */
  surfaceShown: string[];
  /** M9-1f B1: the room was saved with a `detectionSummary` (an older API refuses it and the save retries without): only then are hand-off chips keyed. */
  detectionSent: boolean;
  /** M9-1f rev 3: the class whose items the review plan shows as numbered dots (one at a time). Memory only. */
  surfaceFocus: string | null;
}
const empty: CaptureState = {
  level: null,
  floorStep: null,
  rawScanId: null,
  input: null,
  meta: null,
  openingEdited: [],
  objectEdited: [],
  structureOptOut: [],
  typeConfirmed: [],
  warnings: [],
  hints: [],
  rawHasColors: false,
  colorStripError: false,
  colorStripPending: false,
  saveColors: true,
  consent: false,
  name: '',
  roomId: null,
  saving: false,
  surfacePicks: {},
  surfaceDismissed: [],
  surfaceShown: [],
  detectionSent: false,
  surfaceFocus: null,
};
/** Every meta rebuild below keeps the memory-only surface-lane rows (M9-1f): they are not part of an object or opening edit. */
/** Memory-only meta that every rebuild keeps: the surface lane's rows and (LV-3) the measured floor candidates with their veto. */
const keepSurface = (meta: CaptureMeta | null | undefined) => ({
  ...(meta?.surfaceSuggestions ? { surfaceSuggestions: meta.surfaceSuggestions } : {}),
  ...(meta?.floor ? { floor: meta.floor } : {}),
});
/** Memory-only review geometry and a reference to the account's native scan file. */
export const useCaptureStore = create<CaptureState>(() => ({ ...empty }));
export function discardCapture() {
  useCaptureStore.setState({ ...empty });
}
export function reviewCapture(
  raw: CaptureResult,
  consent: boolean,
  name: string,
  rawScanId: string | null = null,
) {
  const normalized = normalizeCapture(raw);
  useCaptureStore.setState({
    ...empty,
    ...normalized,
    level: deriveLevelCandidate(normalized.input, normalized.meta)?.level ?? null,
    rawHasColors: rawScanHasColors(raw),
    openingEdited: normalized.input.openings.map(() => false),
    objectEdited: normalized.input.capturedObjects.map(() => false),
    structureOptOut: normalized.input.capturedObjects.map(() => false),
    typeConfirmed: normalized.input.capturedObjects.map(() => false),
    hints: scanHints(raw, normalized),
    rawScanId,
    consent,
    name,
  });
}
export function setObjectVisible(index: number, visible: boolean) {
  const { input, roomId, saving, objectEdited } = useCaptureStore.getState();
  const original = input?.capturedObjects[index];
  if (!input || roomId || saving || !Number.isInteger(index) || !original || original.visible === visible) return;
  useCaptureStore.setState({
    input: {
      ...input,
      capturedObjects: input.capturedObjects.map((o, i) =>
        i === index ? { ...o, visible, userCorrected: true } : o,
      ),
    },
    objectEdited: input.capturedObjects.map((_, i) => i === index || !!objectEdited[i]),
  });
}

/** Validate a live canonical key and clear only an incompatible explicit anchor. */
function retypeObject(object: CapturedObject, key: string): CapturedObject | null {
  const canonical = key.trim().toLowerCase();
  const definition = getCaptureKeyDef(canonical);
  if (!definition || definition.key !== canonical || definition.role === 'opening' || definition.role === 'surface') return null;
  if (object.category === definition.key) return object;
  const next = { ...object, category: definition.key, source: object.source ?? 'ROOMPLAN', userCorrected: true };
  if (next.anchor && !definition.allowedAnchors.includes(next.anchor)) {
    if (isPlacedCaptureObject(object)) return null;
    delete next.anchor;
  }
  return next;
}

/** Done commits type and visibility together; unchanged drafts preserve the state reference. */
export function applyObjectCorrection(index: number, draft: ObjectCorrection): 'changed' | 'unchanged' | false {
  const { input, roomId, saving, objectEdited, typeConfirmed, level } = useCaptureStore.getState();
  const original = input?.capturedObjects[index];
  if (!input || roomId || saving || !Number.isInteger(index) || !original) return false;
  const retyped = draft.category === original.category ? original : retypeObject(original, draft.category);
  if (!retyped) return false;
  const size = isPlacedCaptureObject(original) ? { width: draft.width ?? original.width, depth: draft.depth ?? original.depth, height: draft.height ?? original.height } : {};
  if (Object.entries(size).some(([key, n]) => !Number.isFinite(n) || n < (key === 'height' ? 0.01 : 0.05) || n > 10 || (key === 'height' && n > input.ceilingHeight))) return false;
  const resized = Object.entries(size).some(([key, value]) => original[key as 'width' | 'depth' | 'height'] !== value);
  if (retyped === original && !resized && original.visible === draft.visible && !draft.confirm) return 'unchanged';
  const height = size.height ?? original.height;
  const depthDelta = ((size.depth ?? original.depth) - original.depth) / 2;
  const position = { ...retyped.position };
  if (isPlacedCaptureObject(original) && resized) {
    if (original.anchor === 'CEILING') position.y = input.ceilingHeight - height;
    if (original.anchor === 'WALL') {
      position.x += Math.sin(original.rotationY) * depthDelta;
      position.z += Math.cos(original.rotationY) * depthDelta;
      position.y = Math.max(0, Math.min(input.ceilingHeight - height, position.y + (original.height - height) / 2));
    }
  }
  const object = { ...retyped, ...size, position, visible: draft.visible, userCorrected: true };
  useCaptureStore.setState({
    input: { ...input, capturedObjects: input.capturedObjects.map((value, i) => i === index ? object : value) },
    level: level?.sourceIndex === index && !isLevelObject(object) ? { ...level, sourceIndex: undefined, enabled: false } : level,
    typeConfirmed: input.capturedObjects.map((_, i) => i === index ? !!draft.confirm || retyped !== original || !!typeConfirmed[i] : !!typeConfirmed[i]),
    objectEdited: input.capturedObjects.map((_, i) => i === index || !!objectEdited[i]),
  });
  return 'changed';
}

/** An object index after `removed` left the list: its own index drops, later ones move up. */
const shiftIndex = (value: number, removed: number) => (value > removed ? value - 1 : value);
const shiftList = (list: readonly number[], removed: number) => list.filter((value) => value !== removed).map((value) => shiftIndex(value, removed));
function renumberLevel(level: NonNullable<CaptureState['level']>, removed: number) {
  const { convertedIndices, ...rest } = level;
  const next = convertedIndices ? shiftList(convertedIndices, removed) : undefined;
  const source = rest.sourceIndex === undefined ? rest
    : rest.sourceIndex === removed ? { ...rest, sourceIndex: undefined, enabled: false } : { ...rest, sourceIndex: shiftIndex(rest.sourceIndex, removed) };
  return next?.length ? { ...source, convertedIndices: next } : source;
}
function renumberFloor(floor: NonNullable<CaptureMeta['floor']>, removed: number): NonNullable<CaptureMeta['floor']> {
  return { ...floor, vetoed: shiftList(floor.vetoed, removed), converted: shiftList(floor.converted, removed), unobserved: shiftList(floor.unobserved, removed) };
}

export function removeObject(index: number): boolean {
  const { input, roomId, saving, meta, objectEdited, structureOptOut, typeConfirmed, level } = useCaptureStore.getState();
  if (!input || roomId || saving || !Number.isInteger(index) || !input.capturedObjects[index] || !isPlacedCaptureObject(input.capturedObjects[index])) return false;
  useCaptureStore.setState({
    input: { ...input, capturedObjects: input.capturedObjects.filter((_, i) => i !== index) },
    meta: { ...(meta?.frame ? { frame: meta.frame } : {}), ...keepSurface(meta), ...(meta?.floor ? { floor: renumberFloor(meta.floor, index) } : {}), openings: meta?.openings ?? [], objects: input.capturedObjects.flatMap((_, i) => i === index ? [] : [meta?.objects[i] ?? {}]) },
    objectEdited: input.capturedObjects.flatMap((_, i) => i === index ? [] : [!!objectEdited[i]]),
    level: level && renumberLevel(level, index),
    structureOptOut: input.capturedObjects.flatMap((_, i) => i === index ? [] : [!!structureOptOut[i]]),
    typeConfirmed: input.capturedObjects.flatMap((_, i) => i === index ? [] : [!!typeConfirmed[i]]),
  });
  return true;
}

/** Suggestions are memory-only `meta.objects[i].suggested` flags on DETECTOR boxes. */
export function isSuggestedObject(meta: CaptureMeta | null | undefined, index: number): boolean {
  return !!meta?.objects[index]?.suggested;
}
export function suggestedObjectIndices(meta: CaptureMeta | null | undefined, count: number): number[] {
  return Array.from({ length: count }, (_, index) => index).filter((index) => isSuggestedObject(meta, index));
}
/** "Ekle": the box becomes an ordinary editable DETECTOR object. "Kaldır" is `removeObject`. */
export function acceptSuggestions(indices: readonly number[]): boolean {
  const { input, roomId, saving, meta } = useCaptureStore.getState();
  if (!input || !meta || roomId || saving) return false;
  const accepted = indices.filter((index) => Number.isInteger(index) && input.capturedObjects[index]?.source === 'DETECTOR' && isSuggestedObject(meta, index));
  if (!accepted.length) return false;
  useCaptureStore.setState({
    meta: { ...meta, objects: meta.objects.map((entry, index) => {
      if (!accepted.includes(index)) return entry;
      const { suggested: _suggested, ...rest } = entry;
      return rest;
    }) },
  });
  return true;
}

export function updateOpening(index: number, patch: OpeningPatch): boolean {
  const { input, roomId, saving, openingEdited } = useCaptureStore.getState();
  const original = input?.openings[index];
  if (!input || roomId || saving || !Number.isInteger(index) || !original) return false;
  const opening = editedOpening(input.floorPolygon, original, patch);
  if (Object.keys(opening).every((key) => Object.is(opening[key as keyof typeof opening], original[key as keyof typeof original]))) return true;
  useCaptureStore.setState({
    input: { ...input, openings: input.openings.map((value, i) => i === index ? opening : value) },
    openingEdited: input.openings.map((_, i) => i === index || !!openingEdited[i]),
  });
  return true;
}

export function removeOpening(index: number): boolean {
  const { input, roomId, saving, meta, openingEdited } = useCaptureStore.getState();
  if (!input || roomId || saving || !Number.isInteger(index) || !input.openings[index]) return false;
  useCaptureStore.setState({
    input: { ...input, openings: input.openings.filter((_, i) => i !== index) },
    meta: { ...(meta?.frame ? { frame: meta.frame } : {}), ...keepSurface(meta), objects: meta?.objects ?? [], openings: input.openings.flatMap((_, i) => i === index ? [] : [meta?.openings[i] ?? {}]) },
    openingEdited: input.openings.flatMap((_, i) => i === index ? [] : [!!openingEdited[i]]),
  });
  return true;
}

export function splitOpening(index: number, split: OpeningSplit): boolean {
  const { input, roomId, saving, meta, openingEdited } = useCaptureStore.getState();
  const original = input?.openings[index];
  if (!input || roomId || saving || !Number.isInteger(index) || !original || input.openings.length >= MAX_OPENINGS) return false;
  const parts = splitCapturedOpening(input, original, split);
  if (!parts) return false;
  useCaptureStore.setState({
    // Source remainder stays at its index; the new door follows it. Never re-sort.
    input: { ...input, openings: input.openings.flatMap((value, i) => i === index ? parts : [value]) },
    meta: { ...(meta?.frame ? { frame: meta.frame } : {}), ...keepSurface(meta), objects: meta?.objects ?? [], openings: input.openings.flatMap((_, i) =>
      i === index ? [{ ...meta?.openings[i] }, { ...meta?.openings[i] }] : [meta?.openings[i] ?? {}]) },
    openingEdited: input.openings.flatMap((_, i) => i === index ? [true, true] : [!!openingEdited[i]]),
  });
  return true;
}

/** Atomically commit a normalized sheet draft, preserving its explicit offset. */
export function applyOpeningCorrection(index: number, draft: CapturedOpening, split?: OpeningSplit): boolean {
  const { input } = useCaptureStore.getState();
  if (!input) return false;
  const parts = split ? splitCapturedOpening(input, draft, split) : [draft];
  return !!parts && applyOpeningParts(index, parts);
}

/**
 * The `OpeningEditor` `onApply` binding: replace opening `index` with one part (an edit) or two (a split). Confirming
 * the shown kind marks it checked but not "edited"; a geometry or kind change marks it edited.
 */
export function applyOpeningParts(index: number, parts: readonly CapturedOpening[]): boolean {
  const { input, roomId, saving, meta, openingEdited } = useCaptureStore.getState();
  if (!input || roomId || saving || !Number.isInteger(index) || !input.openings[index]) return false;
  if (parts.length < 1 || parts.length > 2 || (parts.length === 2 && input.openings.length >= MAX_OPENINGS)) return false;
  // The new parts are checked against every other opening too (P3-2f0: an overlap blocks), but only their own
  // issues refuse the commit, as in the editor; an unrelated opening's problem is fixed on that opening.
  const candidate = input.openings.flatMap((value, i) => i === index ? parts : [value]);
  if (validateCapturedOpenings(input.floorPolygon, candidate, input.ceilingHeight)
    .some((issue) => issue.blocking && issue.index >= index && issue.index < index + parts.length)) return false;
  const original = input.openings[index]!, draft = parts[0]!;
  const changed = parts.length > 1 || effectiveOpeningKind(draft) !== effectiveOpeningKind(original)
    || [...new Set([...Object.keys(draft), ...Object.keys(original)])].some((key) => key !== 'kind'
      && !Object.is(draft[key as keyof CapturedOpening], original[key as keyof CapturedOpening]));
  useCaptureStore.setState({
    input: { ...input, openings: input.openings.flatMap((value, i) => i === index ? parts.map((part) => ({ ...part })) : [value]) },
    meta: { ...(meta?.frame ? { frame: meta.frame } : {}), ...keepSurface(meta), objects: meta?.objects ?? [], openings: input.openings.flatMap((_, i) =>
      i === index ? parts.map(() => ({ ...meta?.openings[i] })) : [meta?.openings[i] ?? {}]) },
    openingEdited: input.openings.flatMap((_, i) => i === index ? parts.map(() => changed || !!openingEdited[i]) : [!!openingEdited[i]]),
  });
  return true;
}
/**
 * The `OpeningEditor` `onAdd` binding (P3-2f §5.3): appends an opening drawn in review. It has no RoomPlan meta or
 * confidence, counts as edited, and its kind is written explicitly (checked). Refused at 20 openings or when it would
 * not fit, be out of range or overlap another opening.
 */
export function addOpening(opening: CapturedOpening): boolean {
  const { input, roomId, saving, meta, openingEdited } = useCaptureStore.getState();
  if (!input || roomId || saving || input.openings.length >= MAX_OPENINGS) return false;
  const { captureConfidence: _confidence, ...rest } = opening;
  const added: CapturedOpening = { ...rest, kind: effectiveOpeningKind(opening) };
  const candidate = [...input.openings, added];
  if (validateCapturedOpenings(input.floorPolygon, candidate, input.ceilingHeight)
    .some((issue) => issue.blocking && issue.index === input.openings.length)) return false;
  useCaptureStore.setState({
    input: { ...input, openings: candidate },
    meta: { ...keepSurface(meta), objects: meta?.objects ?? [], openings: [...input.openings.map((_, i) => meta?.openings[i] ?? {}), {}] },
    openingEdited: [...input.openings.map((_, i) => !!openingEdited[i]), true],
  });
  return true;
}

/**
 * The `OpeningEditor` `onMerge` binding (P3-2f §5.3): neighbours `a` and `b` become one opening at the lower index.
 * `meta.openings` and `openingEdited` are rebuilt in the same update (R7). The merged opening has no RoomPlan confidence
 * (§3.2); it keeps the manual mark meta when either part is a manual opening, as the 2f0 merge does.
 */
export function mergeOpenings(a: number, b: number, edited?: CapturedOpening & { id?: string }, original?: CapturedOpening & { id?: string }): boolean {
  const { input, roomId, saving, meta, openingEdited } = useCaptureStore.getState();
  if (!input || roomId || saving || !Number.isInteger(a) || !Number.isInteger(b)) return false;
  let openings = input.openings;
  if (edited) {
    // P3-2f6c: the editor's draft replaces opening `a` first, in this same update. Only an overlap with `b` (which the
    // merge resolves) may block it. With `original` (the opening the editor opened on), only while it is still at `a`.
    const { id: _id, ...opening } = edited;
    const substituted = substituteEditedOpening(input, openings, a, b, opening, original);
    if (!substituted) return false;
    openings = substituted.openings;
  }
  const result = mergeReviewOpenings(input, openings, a, b);
  if (!result.ok) return false;
  const lower = meta?.openings[result.index], higher = meta?.openings[result.removed];
  const kept = { ...(!lower?.manual && higher?.manual ? higher : lower) };
  delete kept.confidence;
  useCaptureStore.setState({
    input: { ...input, openings: result.openings },
    meta: { ...keepSurface(meta), objects: meta?.objects ?? [], openings: input.openings.flatMap((_, i) =>
      i === result.index ? [kept] : i === result.removed ? [] : [meta?.openings[i] ?? {}]) },
    openingEdited: input.openings.flatMap((_, i) => i === result.index ? [true] : i === result.removed ? [] : [!!openingEdited[i]]),
  });
  return true;
}
// An account switch must not hand another account an unsaved room / granted consent.
useSession.subscribe((state, previous) => {
  if (state.principal?.id !== previous.principal?.id) discardCapture();
});

/** An explicit ON also confirms the type; subsequent geometry edits can qualify it live. */
export function setSaveAsStructure(index: number, enabled: boolean): boolean {
  const state = useCaptureStore.getState();
  const object = state.input?.capturedObjects[index];
  if (!object || state.roomId || state.saving || !Number.isInteger(index)) return false;
  if (enabled && !isStructureTrusted(object, state.meta?.objects[index], !!state.typeConfirmed[index]) && applyObjectCorrection(index, { category: object.category, visible: object.visible, confirm: true }) === false) return false;
  useCaptureStore.setState({ structureOptOut: state.input!.capturedObjects.map((_, i) => i === index ? !enabled : !!state.structureOptOut[i]) });
  return true;
}

/** Commit one live platform edit; retries after room creation keep geometry locked. */
export function updateLevel(patch: Partial<LevelState>): boolean {
  const { input, meta, level, roomId, saving } = useCaptureStore.getState();
  if (!input || roomId || saving) return false;
  const proposal = deriveLevelCandidate(input, meta);
  const current = level ?? (proposal ? { ...proposal.level, enabled: false } : null);
  if (!current) return false;
  useCaptureStore.setState({ level: { ...current, ...patch } });
  return true;
}

/**
 * M9-1f "Ekle" on a surface-lane row: one product per class, replacing the class's earlier pick. Refused (false) for a class that is not a
 * visible row, after Save started, or when a ninth class would get a pick (the hand-off carries at most 8).
 */
export function setSurfacePick(cls: string, pick: SurfacePick): boolean {
  const state = useCaptureStore.getState();
  if (state.roomId || state.saving || !pick.productId || !surfaceRows(state).some((row) => row.cls === cls)) return false;
  if (!(cls in state.surfacePicks) && Object.keys(state.surfacePicks).length >= SURFACE_PICK_MAX) return false;
  useCaptureStore.setState({ surfacePicks: { ...state.surfacePicks, [cls]: { productId: pick.productId, name: pick.name } } });
  return true;
}
/** "Kaldır" on a picked row's product: the row stays, the pick goes. */
export function clearSurfacePick(cls: string): boolean {
  const state = useCaptureStore.getState();
  if (state.roomId || state.saving || !(cls in state.surfacePicks)) return false;
  const { [cls]: _removed, ...rest } = state.surfacePicks;
  useCaptureStore.setState({ surfacePicks: rest });
  return true;
}
/** "Kaldır" on a row: the class leaves the card and its pick with it. */
export function dismissSurfaceRow(cls: string): boolean {
  const state = useCaptureStore.getState();
  if (state.roomId || state.saving || state.surfaceDismissed.includes(cls) || !state.meta?.surfaceSuggestions?.some((row) => row.cls === cls)) return false;
  const { [cls]: _removed, ...rest } = state.surfacePicks;
  useCaptureStore.setState({ surfaceDismissed: [...state.surfaceDismissed, cls], surfacePicks: rest, ...(state.surfaceFocus === cls ? { surfaceFocus: null } : {}) });
  return true;
}

/** M9-1f B1: the card reports the classes it shows (after its slug and catalogue checks); an unchanged list is not written. */
export function setSurfaceShown(classes: readonly string[]): void {
  const state = useCaptureStore.getState();
  if (state.roomId || state.saving) return;
  if (classes.length === state.surfaceShown.length && classes.every((cls, i) => cls === state.surfaceShown[i])) return;
  useCaptureStore.setState({ surfaceShown: [...classes] });
}

/** M9-1f rev 3: show (or, with the same class again, hide) a row's items on the review plan. */
export function setSurfaceFocus(cls: string | null): void {
  const state = useCaptureStore.getState();
  const next = cls && state.meta?.surfaceSuggestions?.some((row) => row.cls === cls && !state.surfaceDismissed.includes(cls)) && state.surfaceFocus !== cls ? cls : null;
  if (next !== state.surfaceFocus) useCaptureStore.setState({ surfaceFocus: next });
}

/**
 * LV-3 part 2 "Doğru" / "Düzelt": the measured step goes into the room exactly like the M8-11 path (a wall rectangle through `level`,
 * a split through `floorStep`), and the floor is re-based first when the scan's base lies below RoomPlan's floor. Idempotent.
 */
export function confirmFloorStep(): boolean {
  const { input, meta, level, floorStep, roomId, saving } = useCaptureStore.getState();
  const candidate = floorStepCandidate(meta);
  if (!input || !meta || !candidate || roomId || saving) return false;
  if (floorStep?.status === 'added') return true;
  const delta = candidate.rebase;
  const nextInput = delta > 0 ? rebaseInput(input, meta, delta) : input;
  let nextLevel = level;
  if (candidate.shape === 'wall') {
    const base = level ?? (candidate.level ? { ...candidate.level } : null);
    if (!base) return false;
    // The ceiling is already re-based: the headroom check must not add the shift twice.
    const { rebase: _rebase, ...rest } = base;
    nextLevel = { ...rest, enabled: true };
  }
  useCaptureStore.setState({
    input: nextInput, level: nextLevel,
    floorStep: { status: 'added', ...(delta > 0 ? { before: { input, level }, after: {
      ceilingHeight: nextInput.ceilingHeight, capturedObjects: nextInput.capturedObjects, openings: nextInput.openings, structureOpenings: nextInput.structureOpenings, level: nextLevel } } : {}) },
  });
  return true;
}

/**
 * "Geri al": without a re-base it only turns the step off (the current level and converted boxes, whatever was edited since);
 * with one it restores the pre-confirmation room, and only while nothing changed since (never a stale snapshot).
 */
export function undoFloorStep(): boolean {
  const state = useCaptureStore.getState();
  const { input, level, floorStep, roomId, saving } = state;
  if (!input || roomId || saving || !floorStepUndoable(state)) return false;
  const before = floorStep!.before;
  useCaptureStore.setState({
    input: before ? before.input : input,
    level: before ? before.level : level ? { ...level, enabled: false } : level,
    floorStep: null,
  });
  return true;
}

/** "Kaldır": dismissed for this scan; the room keeps RoomPlan's floor and today's numbers. */
export function removeFloorStep(): boolean {
  // After edits a re-base cannot be undone safely: the step is dismissed and the room keeps its re-based floor.
  if (useCaptureStore.getState().floorStep?.status === 'added') undoFloorStep();
  const { input, level, roomId, saving } = useCaptureStore.getState();
  if (!input || roomId || saving) return false;
  useCaptureStore.setState({ floorStep: { status: 'removed' }, level: level ? { ...level, enabled: false } : level });
  return true;
}

/** "Düzelt" on a split step: its height (m) or the raised side. */
export function updateFloorStep(patch: { elevation?: number; flipped?: boolean }): boolean {
  const { floorStep, roomId, saving } = useCaptureStore.getState();
  if (floorStep?.status !== 'added' || roomId || saving) return false;
  useCaptureStore.setState({ floorStep: { ...floorStep, ...patch } });
  return true;
}
