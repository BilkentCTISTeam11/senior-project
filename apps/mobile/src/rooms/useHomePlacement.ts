import {
  applyPlacementDraft,
  createPlacementHistory,
  defaultPlanLevel,
  homePlan,
  placementCanUndo,
  placementCommit,
  placementMoved,
  placementPoseChanged,
  placementPoseOf,
  placementSnap,
  placementSnapRadius,
  placementStairRewrites,
  placementUndo,
  proposeAlignment,
  sharedWalls,
  translatePose,
  viewBoundsOf,
  type DollhouseInput,
  type HomePlanConnection,
  type HomePlanInput,
  type HomePlanSpace,
  type PlacementAlignResult,
  type PlacementDoorStatus,
  type PlacementDraft,
  type PlacementPose,
  type PlacementSnapLine,
  type PlacementSnapResult,
  type PlacementSnapState,
  type SharedWalls,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import { fetchHome, homeKey, placementsWriteError, putHomePlacements, type HomeDetail, type HomeSpaceView } from '../capture/homeCapture.api';
import { toast } from '../ui';
import {
  ALIGN_RESIDUAL_KEY,
  bigMoves,
  clampPose,
  crossingWarnings,
  currentPose,
  EMPTY_FEEDBACK,
  ghostLevelOf,
  IDLE_TRANSFORM,
  layoutFeedback,
  isBigAlignMove,
  layoutWalls,
  LIVE_THROTTLE_MS,
  moveWords,
  NUDGE_CM,
  NUDGE_LONG_CM,
  nudgedPose,
  placementAlignInput,
  placementPayload,
  reconcileDraft,
  rotatedPose,
  shiftWords,
  thicknessMove,
  type LayoutFeedback,
  type PlacementLayoutView,
  type ShiftWords,
} from './placementLayout';

/**
 * P3-3d commit 4: the state of the phone's "Yerlesimi duzenle" mode. It owns the draft (with its undo history), the selection, the
 * drag session and the save; `HomeFloorPlan` draws it (`view`) and `HomePlacementPanel` shows it (`panel`).
 *
 * The base is a snapshot of the home taken when the mode opens: `useHome` may refetch under the draft, and the diff, the
 * `baseUpdatedAt` and the unplaced strip all come from the snapshot. While a room is dragged no React state changes per frame: the
 * snap runs per move on the JS side and writes the `transform` shared value; the drag session itself is a ref. State is touched
 * only at the start and the end of the gesture and by a trailing throttle (`LIVE_THROTTLE_MS`) that refreshes the crossings, the door
 * status and the snap lines from the draft laid over the home.
 */

const planInput = (home: HomeDetail) => home as unknown as HomePlanInput;

function safeShared(home: HomeDetail): SharedWalls | null {
  try {
    return sharedWalls(home as unknown as DollhouseInput);
  } catch {
    return null;
  }
}

/** A state value that callbacks can also read synchronously (the gesture callbacks outlive renders). */
function useStateRef<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => {
    ref.current = next;
    setValue(next);
  }, []);
  return [value, set, ref] as const;
}

interface DragSession {
  id: string;
  start: PlacementPose;
  down: Vec2;
  pose: PlacementPose;
  moved: boolean;
  space: HomePlanSpace;
  others: HomePlanSpace[];
  connections: HomePlanConnection[];
  snap: PlacementSnapState | null;
  result: PlacementSnapResult | null;
  timer: ReturnType<typeof setTimeout> | null;
}
interface LiveInfo {
  feedback: LayoutFeedback;
  snaps: PlacementSnapLine[];
  doors: PlacementDoorStatus[];
  pose: PlacementPose;
}

export type NudgeDirection = 'left' | 'right' | 'up' | 'down';
export interface PanelLine { key: string; text: string; tone: 'danger' | 'warn' | 'info' }
export interface PanelWall { id: string; room: string; thicknessCm: number; loadBearing: boolean }
export type AlignScope = 'level' | 'home';
/** The card under "Kaymalari duzelt": every text is final (names, directions through the view angle, numbers in the language). */
export interface AlignSummaryModel {
  /** Nothing to move: the card says so, and still lists what the proposal found it could not fix. */
  empty: boolean;
  moves: { id: string; text: string; big: boolean }[];
  fixedText: string | null;
  counts: { key: string; text: string }[];
  residual: PanelLine[];
}
export interface PlacementAlignModel {
  /** "Hesaplaniyor..." while the proposal runs (after the press, never during a drag). */
  computing: boolean;
  /** The buttons do nothing while a room is dragged, a save runs or a prompt is open. */
  disabled: boolean;
  /** The "Tum ev" choice: only a home with two floors that have rooms. */
  showHome: boolean;
  onRun: (scope: AlignScope) => void;
  summary: AlignSummaryModel | null;
}
export interface PlacementPanelModel {
  levels: { id: string; name: string }[];
  levelId: string | null;
  onLevel: (id: string) => void;
  selected: null | {
    id: string;
    name: string;
    placed: boolean;
    handPlaced: boolean;
    shiftText: string | null;
    lines: PanelLine[];
    canRestore: boolean;
    walls: PanelWall[];
    /** Held in place by "Sabitle": "Kaymalari duzelt" never moves it. */
    pinned: boolean;
    onPin: (pinned: boolean) => void;
  };
  bodyId: string | null;
  onBody: (id: string | null) => void;
  onThickness: (bodyId: string, cm: number) => void;
  align: PlacementAlignModel;
  snapOn: boolean;
  onSnap: (on: boolean) => void;
  canUndo: boolean;
  onUndo: () => void;
  hasChanges: boolean;
  saving: boolean;
  onRotate: (deltaDeg: number) => void;
  onNudge: (direction: NudgeDirection, long: boolean) => void;
  onRestore: () => void;
  onCancel: () => void;
  onSave: () => void;
}

const DEG = Math.PI / 180;
/** Lets the "Hesaplaniyor..." state paint before the proposal blocks the JS thread. */
export const ALIGN_DELAY_MS = 40;

/** An `Alert` as a promise: true = the confirm button. */
function ask(title: string, message: string | undefined, confirm: string, cancel: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirm, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

const validRoom = (s: HomeSpaceView) => !s.room.invalid && s.room.floorPolygon.length >= 3;

export function useHomePlacement(home: HomeDetail | undefined, viewAngle: number) {
  const { t, i18n } = useTranslation();
  const angle = Number.isFinite(viewAngle) ? viewAngle : 0;
  const [base, setBase, baseRef] = useStateRef<HomeDetail | null>(null);
  const [history, setHistory, historyRef] = useStateRef(createPlacementHistory());
  const [levelId, setLevelId, levelRef] = useStateRef<string | null>(null);
  const [selectedId, setSelectedId, selectedRef] = useStateRef<string | null>(null);
  const [bodyId, setBodyId] = useState<string | null>(null);
  const [snapOn, setSnapOn, snapRef] = useStateRef(true);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [live, setLive] = useState<LiveInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [pinned, setPinned, pinnedRef] = useStateRef<readonly string[]>([]);
  // The last "Kaymalari duzelt" result and the draft it left (the card shows only while that draft is the present one).
  const [proposal, setProposal] = useState<{ draft: PlacementDraft; result: PlacementAlignResult } | null>(null);
  const [computing, setComputing] = useState(false);
  const computingRef = useRef(false);
  const alignTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // `savingRef`: the PUT is in flight (edits are ignored); `askingRef`: a save or other confirmation is open (a second tap must not stack alerts or PUTs).
  const savingRef = useRef(false);
  const askingRef = useRef(false);
  const dragRef = useRef<DragSession | null>(null);
  const transform = useSharedValue<number[]>([...IDLE_TRANSFORM]);

  const draft = history.present;
  const applied = useMemo(() => (base ? applyPlacementDraft(base, draft) : null), [base, draft]);
  const basePlan = useMemo(() => (base && levelId ? homePlan(planInput(base), levelId) : null), [base, levelId]);
  const shared = useMemo(() => (applied ? safeShared(applied) : null), [applied]);
  const moved = useMemo(() => (base ? placementMoved(base.spaces, draft) : []), [base, draft]);
  const levels = useMemo(() => [...(base?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [base]);
  const fitExtent = useMemo(() => {
    if (!basePlan) return undefined;
    if (angle === 0) return basePlan.extent ?? undefined;
    return viewBoundsOf([...basePlan.rooms.flatMap((r) => r.polygon), ...basePlan.stairs.flatMap((s) => s.footprint)], angle) ?? undefined;
  }, [basePlan, angle]);

  const selectedSpace = base && selectedId ? base.spaces.find((s) => s.id === selectedId) ?? null : null;
  const baseFocus = draggingId ?? selectedId;
  const idleFeedback = useMemo(() => layoutFeedback(shared, selectedId), [shared, selectedId]);
  const feedback = draggingId && live ? live.feedback : draggingId ? EMPTY_FEEDBACK : idleFeedback;
  // The door status of the resting room: the snap with snapping off reports where the matched doors are.
  const idleDoors = useMemo<PlacementDoorStatus[]>(() => {
    if (!applied || !selectedId) return [];
    const space = (applied.spaces as unknown as HomePlanSpace[]).find((s) => s.id === selectedId);
    if (!space || !space.placed || space.room.invalid) return [];
    const others = (applied.spaces as unknown as HomePlanSpace[]).filter((s) => s.levelId === space.levelId && s.id !== selectedId && s.placed && !s.room.invalid);
    const pose = placementPoseOf(space);
    try {
      return placementSnap({ space, start: pose, pose, others, connections: applied.connections as unknown as HomePlanConnection[] }, { radius: 0, enabled: false }).doors;
    } catch {
      return [];
    }
  }, [applied, selectedId]);
  const doors = draggingId && live ? live.doors : idleDoors;

  // The dragged room is drawn from its geometry at the start pose, moved by `transform`; when the draft that holds the new pose has
  // rendered (or the drag was cancelled) the transform goes back to identity, one frame later: the shared value reaches the UI thread
  // before the committed geometry does, so resetting it in the same frame showed the room at its start pose for one frame.
  useLayoutEffect(() => {
    if (dragRef.current) return;
    const frame = requestAnimationFrame(() => { if (!dragRef.current) transform.set([...IDLE_TRANSFORM]); });
    return () => cancelAnimationFrame(frame);
  }, [draggingId, applied, selectedId, transform]);
  // Leaving the screen mid-drag drops the session and its timer.
  useEffect(() => () => {
    const d = dragRef.current;
    if (d?.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (alignTimer.current) clearTimeout(alignTimer.current);
  }, []);

  const nameOf = useCallback((id: string) => base?.spaces.find((s) => s.id === id)?.room.name ?? '', [base]);
  const poseOfSpace = useCallback((b: HomeDetail, space: HomeSpaceView, d: PlacementDraft) => currentPose(space, d, space.placed ? null : homePlan(planInput(b), space.levelId)), []);

  const commit = useCallback((next: PlacementDraft, nudge = false) => {
    const h = placementCommit(historyRef.current, next, { at: Date.now(), nudge });
    if (h !== historyRef.current) setHistory(h);
  }, [historyRef, setHistory]);

  const reset = useCallback(() => {
    const d = dragRef.current;
    if (d?.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (alignTimer.current) clearTimeout(alignTimer.current);
    alignTimer.current = null;
    computingRef.current = false;
    setComputing(false);
    setProposal(null);
    setPinned([]);
    setBase(null);
    setHistory(createPlacementHistory());
    setLevelId(null);
    setSelectedId(null);
    setBodyId(null);
    setDraggingId(null);
    setLive(null);
  }, [setBase, setHistory, setLevelId, setPinned, setSelectedId]);

  /** Opens the mode on `startLevelId` (the level tab the plan showed) when that floor has a drawable room, else on the default one. */
  const enter = useCallback((startLevelId?: string | null) => {
    if (!home) return;
    setBase(home);
    setHistory(createPlacementHistory({}, home.spaces));
    setLevelId(startLevelId && home.spaces.some((s) => s.levelId === startLevelId && validRoom(s)) ? startLevelId : defaultPlanLevel(planInput(home)));
    setSelectedId(null);
    setBodyId(null);
  }, [home, setBase, setHistory, setLevelId, setSelectedId]);

  const select = useCallback((spaceId: string | null, body: string | null) => {
    setSelectedId(spaceId);
    setBodyId(spaceId ? body : null);
  }, [setSelectedId]);

  const setLevel = useCallback((id: string) => {
    setLevelId(id);
    setProposal(null);
    select(null, null);
  }, [select, setLevelId]);

  // ── drag ──
  const flush = useCallback(() => {
    const d = dragRef.current, b = baseRef.current;
    if (!d || !b) return;
    d.timer = null;
    const lifted = applyPlacementDraft(b, { ...historyRef.current.present, [d.id]: d.pose });
    setLive({ feedback: layoutFeedback(safeShared(lifted), d.id), snaps: d.result?.snaps ?? [], doors: d.result?.doors ?? [], pose: d.pose });
  }, [baseRef, historyRef]);

  const applyMove = useCallback((d: DragSession, point: Vec2, pixelsPerMetre: number) => {
    const raw = clampPose(translatePose(d.start, point[0] - d.down[0], point[1] - d.down[1]));
    let result: PlacementSnapResult | null;
    try {
      result = placementSnap(
        { space: d.space, start: d.start, pose: raw, others: d.others, connections: d.connections },
        { radius: placementSnapRadius(pixelsPerMetre), enabled: snapRef.current, previous: d.snap },
      );
    } catch {
      result = null;
    }
    d.result = result;
    d.snap = result?.state ?? null;
    d.pose = clampPose(result?.pose ?? raw);
    d.moved = true;
    transform.set([1, d.start.x, d.start.z, d.start.rotationY, d.pose.x, d.pose.z, d.pose.rotationY]);
  }, [snapRef, transform]);

  const onDrag = useCallback((point: Vec2, phase: 'start' | 'move' | 'end' | 'cancel', pixelsPerMetre: number) => {
    const b = baseRef.current;
    if (phase === 'start') {
      const id = selectedRef.current;
      if (!b || !id || dragRef.current || savingRef.current || computingRef.current) return;
      const space = b.spaces.find((s) => s.id === id);
      const draftNow = historyRef.current.present;
      const pose = space ? poseOfSpace(b, space, draftNow) : null;
      if (!space || !pose) return;
      const lifted = applyPlacementDraft(b, draftNow);
      const planSpaces = lifted.spaces as unknown as HomePlanSpace[];
      const self = planSpaces.find((s) => s.id === id);
      if (!self) return;
      dragRef.current = {
        id, start: pose, down: point, pose, moved: false, space: self, snap: null, result: null, timer: null,
        others: planSpaces.filter((s) => s.levelId === space.levelId && s.id !== id && s.placed && !s.room.invalid),
        connections: lifted.connections as unknown as HomePlanConnection[],
      };
      transform.set([1, pose.x, pose.z, pose.rotationY, pose.x, pose.z, pose.rotationY]);
      setLive(null);
      setDraggingId(id);
      return;
    }
    const d = dragRef.current;
    if (!d) return;
    if (phase === 'move') {
      applyMove(d, point, pixelsPerMetre);
      if (!d.timer) d.timer = setTimeout(flush, LIVE_THROTTLE_MS);
      return;
    }
    // end: the last point counts; cancel (a second finger, a system cancel): the last position is kept.
    if (phase === 'end' && (point[0] !== d.down[0] || point[1] !== d.down[1] || d.moved)) applyMove(d, point, pixelsPerMetre);
    if (d.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (d.moved && placementPoseChanged(d.start, d.pose)) commit({ ...historyRef.current.present, [d.id]: d.pose });
    setDraggingId(null);
    setLive(null);
  }, [applyMove, baseRef, commit, flush, historyRef, poseOfSpace, selectedRef, transform]);

  // ── buttons ──
  const applyToSelected = useCallback((change: (space: HomeSpaceView, pose: PlacementPose) => PlacementPose | null, nudge: boolean) => {
    const b = baseRef.current, id = selectedRef.current;
    if (!b || !id || dragRef.current || savingRef.current || computingRef.current) return;
    const space = b.spaces.find((s) => s.id === id);
    const draftNow = historyRef.current.present;
    const pose = space ? poseOfSpace(b, space, draftNow) : null;
    if (!space || !pose) return;
    const next = change(space, pose);
    if (next) commit({ ...draftNow, [id]: next }, nudge);
  }, [baseRef, commit, historyRef, poseOfSpace, selectedRef]);

  const onRotate = useCallback((deltaDeg: number) => {
    const turn = () => applyToSelected((space, pose) => rotatedPose(space, pose, deltaDeg * DEG), Math.abs(deltaDeg) < 45);
    if (Math.abs(deltaDeg) < 45) { turn(); return; }
    const space = baseRef.current?.spaces.find((s) => s.id === selectedRef.current);
    if (!space || savingRef.current || askingRef.current || computingRef.current) return;
    askingRef.current = true;
    void ask(t('homes.placement.confirm.layoutTitle'), t('homes.placement.confirm.turnBody', { room: space.room.name }), t('homes.placement.confirm.turn'), t('common.cancel'))
      .then((yes) => { askingRef.current = false; if (yes) turn(); });
  }, [applyToSelected, baseRef, selectedRef, t]);

  const onNudge = useCallback((direction: NudgeDirection, long: boolean) => {
    const step = (long ? NUDGE_LONG_CM : NUDGE_CM) / 100;
    const right = direction === 'right' ? step : direction === 'left' ? -step : 0;
    const down = direction === 'down' ? step : direction === 'up' ? -step : 0;
    applyToSelected((_space, pose) => nudgedPose(pose, right, down, angle), true);
  }, [angle, applyToSelected]);

  const onRestore = useCallback(() => {
    applyToSelected((space) => (space.scanPose ? { x: space.scanPose.x, z: space.scanPose.z, rotationY: space.scanPose.rotationY } : null), false);
  }, [applyToSelected]);

  const onThickness = useCallback((bodyKey: string, cm: number) => {
    const id = selectedRef.current;
    const body = shared?.bodies.find((x) => x.id === bodyKey);
    if (!id || !body) return;
    const step = thicknessMove(body, id, cm);
    if (!step) return;
    applyToSelected((_space, pose) => clampPose(translatePose(pose, step[0], step[1])), false);
  }, [applyToSelected, selectedRef, shared]);

  const onUndo = useCallback(() => {
    if (dragRef.current || savingRef.current || computingRef.current) return;
    setHistory(placementUndo(historyRef.current));
  }, [historyRef, setHistory]);

  // ── Kaymalari duzelt ──
  const onPin = useCallback((pin: boolean) => {
    const id = selectedRef.current;
    if (!id || savingRef.current || computingRef.current) return;
    const rest = pinnedRef.current.filter((x) => x !== id);
    setPinned(pin ? [...rest, id] : rest);
  }, [pinnedRef, selectedRef, setPinned]);

  /**
   * The proposal runs after the press (a short "Hesaplaniyor..." first), never in a gesture: it takes ~30 ms on a desktop. If the
   * plan, the draft, the floor or the pins changed under it, or a drag or save started, it is cancelled and the user is told.
   */
  const runAlign = useCallback((scope: AlignScope) => {
    const b = baseRef.current;
    if (!b || dragRef.current || savingRef.current || askingRef.current || computingRef.current) return;
    const level = levelRef.current;
    if (scope === 'level' && !level) return;
    const started = { base: b, history: historyRef.current, level, pinned: pinnedRef.current };
    computingRef.current = true;
    setComputing(true);
    alignTimer.current = setTimeout(() => {
      alignTimer.current = null;
      try {
        const bNow = baseRef.current;
        if (!bNow || dragRef.current || savingRef.current || bNow !== started.base || historyRef.current !== started.history || levelRef.current !== started.level || pinnedRef.current !== started.pinned) {
          toast.show(t('homes.placement.align.cancelled'));
          return;
        }
        const result = proposeAlignment(placementAlignInput(bNow), started.history.present, { pinned: started.pinned, ...(scope === 'level' && level ? { levelIds: [level] } : {}) });
        // One undo step for the whole proposal; nothing is committed when no room moves.
        const next = result.moves.length > 0 ? placementCommit(started.history, result.draft, { at: Date.now(), nudge: false }) : started.history;
        if (next !== historyRef.current) setHistory(next);
        setProposal({ draft: next.present, result });
      } catch {
        toast.show(t('common.error'));
      } finally {
        computingRef.current = false;
        setComputing(false);
      }
    }, ALIGN_DELAY_MS);
  }, [baseRef, historyRef, levelRef, pinnedRef, setHistory, t]);

  // ── cancel and save ──
  const onCancel = useCallback(() => {
    const b = baseRef.current;
    if (!b || savingRef.current || askingRef.current || computingRef.current) return;
    if (placementMoved(b.spaces, historyRef.current.present).length === 0) { reset(); return; }
    askingRef.current = true;
    void ask(t('homes.placement.confirm.discardTitle'), undefined, t('homes.placement.confirm.discard'), t('homes.placement.confirm.keep'))
      .then((yes) => { askingRef.current = false; if (yes) reset(); });
  }, [baseRef, historyRef, reset, t]);

  const handleChanged = useCallback(async (b: HomeDetail, draftNow: PlacementDraft) => {
    try {
      const fresh = await fetchHome(b.id);
      queryClient.setQueryData(homeKey(b.id), fresh);
      // A retry where every moved room already holds the draft's pose is a success; a moved room that is gone from the fresh home is not.
      const gone = placementMoved(b.spaces, draftNow).some((m) => !fresh.spaces.some((s) => s.id === m.spaceId));
      if (!gone && placementMoved(fresh.spaces, draftNow).length === 0) {
        toast.show(t('homes.placement.saved'));
        reset();
        return;
      }
      if (!fresh.spaces.some(validRoom)) {
        toast.show(t('homes.placement.gone'));
        reset();
        return;
      }
      const { draft: kept, dropped } = reconcileDraft(b, fresh, draftNow);
      setBase(fresh);
      setHistory(createPlacementHistory(kept, fresh.spaces));
      setBodyId(null);
      // The selection and the floor may be gone from the fresh home: repoint both together, so the plan never shows a floor that has no
      // rooms or a selected room from another floor.
      const level = levelRef.current;
      const nextLevel = level && fresh.spaces.some((s) => s.levelId === level && validRoom(s)) ? level : defaultPlanLevel(planInput(fresh));
      if (nextLevel !== level) setLevelId(nextLevel);
      const selected = fresh.spaces.find((s) => s.id === selectedRef.current);
      if (!selected || !validRoom(selected) || selected.levelId !== nextLevel) select(null, null);
      const names = dropped.map((id) => b.spaces.find((s) => s.id === id)?.room.name ?? '').filter(Boolean).join(', ');
      const key = dropped.length === 0 ? (Object.keys(kept).length > 0 ? 'changedKept' : 'changedDropped') : Object.keys(kept).length > 0 ? 'changedPartial' : 'changedDroppedNamed';
      toast.show(t(`homes.placement.${key}`, { rooms: names }));
    } catch {
      toast.show(t('common.error'));
    }
  }, [levelRef, reset, select, selectedRef, setBase, setHistory, setLevelId, t]);

  const onSave = useCallback(async () => {
    const b = baseRef.current;
    if (!b || savingRef.current || askingRef.current || computingRef.current || dragRef.current) return;
    // Held from the tap to the end, so a second tap during a prompt or the request neither stacks an alert nor sends a second PUT.
    askingRef.current = true;
    try {
      const draftNow = historyRef.current.present;
      const { body, moved: movedNow } = placementPayload(b, draftNow);
      if (movedNow.length === 0) { reset(); return; }
      if (placementStairRewrites(b.spaces, draftNow, b.connections).invalid.length > 0) { toast.show(t('homes.placement.stairParams')); return; }
      const cancel = t('common.cancel'), anyway = t('homes.placement.confirm.saveAnyway');
      const big = bigMoves(b, movedNow);
      if (big.length > 0 && !(await ask(t('homes.placement.confirm.layoutTitle'), t('homes.placement.confirm.bigBody', { rooms: big.map((x) => x.name).join(', ') }), anyway, cancel))) return;
      const warnings = crossingWarnings(safeShared(applyPlacementDraft(b, draftNow)), new Set(movedNow.map((m) => m.spaceId)));
      // `null`: the overlap check itself failed, which is not "no warnings".
      if (warnings === null && !(await ask(t('homes.placement.confirm.checkFailed'), undefined, anyway, cancel))) return;
      if (warnings !== null && warnings > 0 && !(await ask(t('homes.placement.confirm.warn', { count: warnings }), undefined, anyway, cancel))) return;
      savingRef.current = true;
      setSaving(true);
      try {
        await putHomePlacements(b.id, { baseUpdatedAt: b.updatedAt, spaces: body.spaces });
        toast.show(t('homes.placement.saved'));
        reset();
      } catch (error) {
        const kind = placementsWriteError(error);
        if (kind === 'changed') await handleChanged(b, draftNow);
        else if (kind === 'stairOverlap') toast.show(t('homes.placement.stairOverlap'));
        else if (kind === 'stairParams') toast.show(t('homes.placement.stairParams'));
        else if (kind === 'stairSolid') toast.show(t('homes.placement.stairSolid'));
        else if (kind === 'stairSolidUnresolved') toast.show(t('homes.placement.stairSolidUnresolved'));
        else if (kind === 'gone') {
          await queryClient.invalidateQueries({ queryKey: homeKey(b.id) });
          toast.show(t('homes.placement.gone'));
          reset();
        } else toast.show(t('common.error'));
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    } finally {
      askingRef.current = false;
    }
  }, [baseRef, handleChanged, historyRef, reset, t]);

  // ── what the views show ──
  const num = useCallback((n: number, digits = 0) => {
    const text = String(Number(Math.abs(n).toFixed(digits)));
    return i18n.language.startsWith('tr') ? text.replace('.', ',') : text;
  }, [i18n.language]);
  /** "6 cm sağa, 9 cm yukarı · 0,1° döndü"; null when the shift rounds to nothing. */
  const shiftParts = useCallback((w: ShiftWords): string | null => {
    const parts: string[] = [];
    if (w.rightCm !== 0) parts.push(t(w.rightCm > 0 ? 'homes.placement.right' : 'homes.placement.left', { cm: num(w.rightCm) }));
    if (w.upCm !== 0) parts.push(t(w.upCm > 0 ? 'homes.placement.up' : 'homes.placement.down', { cm: num(w.upCm) }));
    const turn = Math.abs(w.deg) >= 0.1 ? t('homes.placement.turned', { deg: num(w.deg, 1) }) : null;
    if (parts.length === 0 && !turn) return null;
    return [parts.join(', '), turn].filter(Boolean).join(' · ');
  }, [num, t]);
  const shiftText = useCallback((w: ShiftWords): string => {
    const parts = shiftParts(w);
    return parts ? t('homes.placement.shiftLead', { parts }) : t('homes.placement.shiftNone');
  }, [shiftParts, t]);
  const doorText = useCallback((list: readonly PlacementDoorStatus[]) => {
    const eligible = list.filter((d) => d.eligible);
    return eligible.map((d) => {
      const group = eligible.filter((o) => o.otherSpaceId === d.otherSpaceId);
      const nearest = group.reduce((m, o) => (Math.abs(o.along) < Math.abs(m.along) ? o : m));
      const status = d.matched ? t('homes.placement.doorMatched')
        : group.length > 1 && d !== nearest ? t('homes.placement.doorOffMm', { mm: d.offsetMm })
          : t('homes.placement.doorOff', { cm: num(d.offsetMm / 10) });
      return { key: d.connectionId, otherId: d.otherSpaceId, status };
    });
  }, [num, t]);

  const handPlacedIds = useMemo(() => new Set([...moved.map((m) => m.spaceId), ...(base?.spaces ?? []).filter((s) => s.scanPose).map((s) => s.id)]), [base, moved]);
  const crossingIds = useMemo(() => new Set<string>(baseFocus && feedback.crossings.length > 0 ? [baseFocus, ...feedback.crossings.map((c) => c.otherId)] : []), [baseFocus, feedback]);

  const readout = useMemo(() => {
    if (!draggingId || !live || !base) return null;
    const space = base.spaces.find((s) => s.id === draggingId);
    if (!space) return null;
    const parts = [space.placed ? shiftText(shiftWords(placementPoseOf(space), live.pose, space, angle)) : null, ...doorText(live.doors).map((d) => d.status)];
    return parts.filter(Boolean).join(' · ') || null;
  }, [angle, base, doorText, draggingId, live, shiftText]);

  const view = useMemo<PlacementLayoutView | null>(() => (base ? {
    baseHome: base, shared, selectedId, selectedBodyId: bodyId, draggingId, handPlacedIds, crossingIds,
    ghostLevelId: ghostLevelOf(levels, levelId), snapLines: draggingId && live ? live.snaps : [], readout, transform,
    onSelect: select, onDrag,
  } : null), [base, shared, selectedId, bodyId, draggingId, handPlacedIds, crossingIds, levels, levelId, live, readout, transform, select, onDrag]);

  const alignSummary = useMemo<AlignSummaryModel | null>(() => {
    if (!proposal || proposal.draft !== draft) return null;
    const { result } = proposal;
    const a = (key: string, options?: Record<string, unknown>) => t(`homes.placement.align.${key}`, options);
    const moves = result.moves.map((m) => {
      const parts = shiftParts(moveWords(m, angle));
      return { id: m.spaceId, text: parts ? a('moveLine', { room: nameOf(m.spaceId), parts }) : a('moveTiny', { room: nameOf(m.spaceId) }), big: isBigAlignMove(m) };
    });
    const counts: { key: string; text: string }[] = [];
    if (moves.length > 0) {
      if (result.before.crossings > 0 || result.after.crossings > 0) counts.push({ key: 'crossings', text: a('crossings', { before: result.before.crossings, after: result.after.crossings }) });
      if (result.before.flagged > 0 || result.after.flagged > 0) counts.push({ key: 'flagged', text: a('flagged', { before: result.before.flagged, after: result.after.flagged }) });
    }
    const residual: PanelLine[] = result.residual.map((r) => {
      const rooms = { a: nameOf(r.spaceIds[0]), b: nameOf(r.spaceIds[1]) };
      // THICK: the gap; DOOR_OFFSET: how far the doors are off (at least 1 cm); the other texts have no number.
      const cm = r.reason === 'DOOR_OFFSET' ? num(Math.max(1, Math.abs(r.d ?? 0) * 100)) : num(Math.abs(r.d ?? 0) * 100);
      return { key: `r-${r.pairKey}-${r.reason}`, tone: 'warn', text: a(ALIGN_RESIDUAL_KEY[r.reason], { ...rooms, cm }) };
    });
    for (const blocked of result.blocked) residual.push({ key: `b-${blocked.spaceId}`, tone: 'warn', text: a('blocked', { room: nameOf(blocked.spaceId) }) });
    const fixed = result.fixedSpaceIds.map(nameOf).filter(Boolean);
    return { empty: moves.length === 0, moves, fixedText: moves.length > 0 && fixed.length > 0 ? a('fixed', { rooms: fixed.join(', ') }) : null, counts, residual };
  }, [angle, draft, nameOf, num, proposal, shiftParts, t]);

  const panel = useMemo<PlacementPanelModel | null>(() => {
    if (!base) return null;
    let selected: PlacementPanelModel['selected'] = null;
    if (selectedSpace) {
      const pose = draggingId && live ? live.pose : poseOfSpace(base, selectedSpace, draft);
      const lines: PanelLine[] = [];
      for (const c of feedback.crossings) lines.push({ key: `x-${c.otherId}`, tone: 'danger', text: t('homes.placement.withRoom', { room: nameOf(c.otherId), text: c.overlapCm > 0 ? t('homes.placement.crossing', { cm: num(c.overlapCm) }) : t('homes.placement.touching') }) });
      for (const g of feedback.gaps) lines.push({ key: `g-${g.otherId}`, tone: 'info', text: t('homes.placement.withRoom', { room: nameOf(g.otherId), text: t('homes.placement.gap', { cm: num(g.cm) }) }) });
      for (const f of feedback.flags) lines.push({ key: `f-${f.otherId}`, tone: 'warn', text: t('homes.placement.withRoom', { room: nameOf(f.otherId), text: t('homes.placement.flag', { cm: num(f.cm) }) }) });
      for (const d of doorText(doors)) lines.push({ key: `d-${d.key}`, tone: 'info', text: t('homes.placement.doorLine', { room: nameOf(d.otherId), status: d.status }) });
      selected = {
        id: selectedSpace.id, name: selectedSpace.room.name, placed: selectedSpace.placed,
        handPlaced: handPlacedIds.has(selectedSpace.id),
        shiftText: selectedSpace.placed && pose ? shiftText(shiftWords(placementPoseOf(selectedSpace), pose, selectedSpace, angle)) : null,
        lines,
        canRestore: !!selectedSpace.scanPose && !!pose && placementPoseChanged(selectedSpace.scanPose, pose),
        walls: layoutWalls(shared, selectedSpace.id, levelId).map((w) => ({ id: w.id, room: nameOf(w.otherId), thicknessCm: w.thicknessCm, loadBearing: w.loadBearing })),
        pinned: pinned.includes(selectedSpace.id), onPin,
      };
    }
    const panelLevels = levels.filter((l) => base.spaces.some((s) => s.levelId === l.id && validRoom(s))).map((l) => ({ id: l.id, name: l.name }));
    return {
      levels: panelLevels,
      levelId, onLevel: setLevel, selected, bodyId, onBody: (id) => setBodyId(id), onThickness,
      align: { computing, disabled: saving || computing || !!draggingId, showHome: panelLevels.length >= 2, onRun: runAlign, summary: alignSummary },
      snapOn, onSnap: setSnapOn, canUndo: placementCanUndo(history) && !draggingId && !saving, onUndo, hasChanges: moved.length > 0, saving,
      onRotate, onNudge, onRestore, onCancel, onSave: () => { void onSave(); },
    };
  }, [alignSummary, angle, base, bodyId, computing, doorText, doors, draft, draggingId, feedback, handPlacedIds, history, levelId, levels, live, moved.length, nameOf, num, onCancel, onNudge, onPin, onRestore,
    onRotate, onSave, onThickness, onUndo, pinned, poseOfSpace, runAlign, saving, selectedSpace, setLevel, setSnapOn, shiftText, shared, snapOn, t]);

  const canEnter = !!home && home.spaces.filter(validRoom).length >= 2;
  return { active: base !== null, dirty: moved.length > 0, canEnter, enter, discard: reset, displayHome: applied, levelId, fitExtent, view, panel };
}
