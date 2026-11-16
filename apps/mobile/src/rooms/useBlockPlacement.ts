import {
  applyPlacementDraft,
  blockCentre,
  blockDraft,
  blockPoseFromMember,
  createPlacementHistory,
  defaultPlanLevel,
  homePlan,
  PLACEMENT_ALIGN_BAND_MIN,
  placementCanUndo,
  placementCommit,
  placementPoseChanged,
  placementUndo,
  proposeBlockAlignment,
  rotateBlockAbout,
  translateBlock,
  viewBoundsOf,
  type BlockAlignResult,
  type BlockDoorSnapResult,
  type BlockMember,
  type BlockPose,
  type HomePlanInput,
  type PlacementDraft,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import {
  addDoorConnection,
  blockWriteError,
  doorLinkError,
  fetchHome,
  homeKey,
  placeCaptureBlock,
  type AddDoorBody,
  type HomeDetail,
} from '../capture/homeCapture.api';
import { toast } from '../ui';
import { forgetBlockLink, rememberBlockLink, useBlockLinkStore } from './blockLinkStore';
import {
  blockMarks,
  blockPayload,
  blockStart,
  doorLinkKind,
  doorPairHolds,
  freeDoors,
  pendingBlocks,
  safeShared,
  snapPick,
  type BlockDoorPick,
  type BlockMarks,
  type DoorKind,
  type DoorRow,
} from './blockPlacement';
import { ALIGN_RESIDUAL_KEY, ghostLevelOf, IDLE_TRANSFORM, LIVE_THROTTLE_MS, moveWords, NUDGE_CM, NUDGE_LONG_CM, placementAlignInput, viewToHome, type PlacementLayoutView, type ShiftWords } from './placementLayout';
import { ALIGN_DELAY_MS, type AlignSummaryModel, type NudgeDirection, type PanelLine } from './useHomePlacement';

/**
 * P3-5b (5b) and P3-5c (5c) on the phone: the "Yerleştir" mode of a pending scan. The rooms one scan session added to a home are a BLOCK
 * (`sessionBlocks`): drawn at `blockStartPose` beside the plan, dragged, turned and nudged as ONE rigid piece (every operation rewrites all member
 * entries of the P3-3d draft with `blockDraft`, one `placementCommit`, one undo step) and saved with one call of the block placement endpoint.
 * The door snap (5c) puts the block against an old room's door.
 * "Kaymaları düzelt" (P3-5 Rev 3, owner decision 2026-11-16) aligns the block to the rest of the home as ONE rigid body with `proposeBlockAlignment`
 * (every old room stays, D10): the new block pose is committed through the same `commit` as a drag, a turn or a door snap (one undo step), off the
 * gesture path, and answered with the summary card of the normal mode, or with one plain sentence when nothing can be proposed.
 *
 * The mode has its own hook next to `useHomePlacement` (which it leaves untouched, apart from the shared `ALIGN_DELAY_MS`) and drives the same
 * `HomeFloorPlan` through `PlacementLayoutView.groupIds`. Not built here: the wall snap while dragging (the door snap is the snap).
 */

const DEG = Math.PI / 180;
const NO_IDS: ReadonlySet<string> = new Set();
const EMPTY_MARKS: BlockMarks = { crossings: 0, overlaps: 0, ids: new Set() };
const planInput = (home: HomeDetail) => home as unknown as HomePlanInput;
/** `homes.block.align.*` key of a NONE answer: one sentence per group of reasons (the rest is "Düzeltme bulunamadı"). */
/** Typed by string: `OVERLAPS` (the block overlaps or crosses an old room) comes with the engine change; unknown reasons fall back to `none`. */
const NONE_KEY: Record<string, string> = {
  ALREADY_ALIGNED: 'alreadyAligned',
  NOTHING_TO_ALIGN: 'noWall',
  LIMIT: 'tooFar',
  OVERLAPS: 'overlaps',
  NO_MEMBERS: 'none',
  GROUP_FIXED: 'none',
  UNCARRIED_MEMBERS: 'none',
  UNSOLVABLE: 'none',
  NOT_RIGID: 'none',
};
const validRoom = (s: HomeDetail['spaces'][number]) => !s.room.invalid && s.room.floorPolygon.length >= 3;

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

function ask(title: string, message: string | undefined, confirm: string, cancel: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: cancel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirm, onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

export interface PendingBlockView { key: string; count: number }
export interface BlockDoorRowModel { id: string; text: string }
export interface BlockDoorResultModel {
  reason: BlockDoorSnapResult['reason'];
  /** The final Turkish/English sentence (the reason, or the numbers of an applied snap). */
  text: string;
  /** `AMBIGUOUS`: the two candidates to choose from. */
  candidates: { key: string; text: string }[];
  onCandidate: (index: number) => void;
}
export interface BlockDoorModel {
  open: boolean;
  onToggle: () => void;
  oldRooms: { id: string; name: string }[];
  oldRoomId: string | null;
  onOldRoom: (id: string) => void;
  oldDoors: BlockDoorRowModel[];
  oldDoorId: string | null;
  onOldDoor: (id: string) => void;
  newRooms: { id: string; name: string }[];
  newRoomId: string | null;
  onNewRoom: (id: string) => void;
  newDoors: BlockDoorRowModel[];
  newDoorId: string | null;
  onNewDoor: (id: string) => void;
  result: BlockDoorResultModel | null;
  /** A pair is remembered: its link is created after "Kaydet" (when it still holds). */
  linkNote: string | null;
  onClear: () => void;
}
/** "Kaymaları düzelt" of the block: the button, "Hesaplanıyor…", the one sentence when nothing can be proposed, and the card of the committed result. */
export interface BlockAlignModel {
  computing: boolean;
  /** The button does nothing while a save runs, a block is dragged, a prompt is open or a proposal is computed. */
  disabled: boolean;
  onRun: () => void;
  /** Plain-language sentence for a NONE answer (it changes nothing); null otherwise. */
  note: string | null;
  /** What a NONE answer found it could not fix (same lines as the summary card's); empty otherwise. */
  noteLines: PanelLine[];
  summary: AlignSummaryModel | null;
}
export interface BlockPanelModel {
  count: number;
  levels: { id: string; name: string }[];
  levelId: string | null;
  onLevel: (id: string) => void;
  marks: { crossings: number | null; overlaps: number; lines: PanelLine[] };
  canUndo: boolean;
  onUndo: () => void;
  saving: boolean;
  onRotate: (deltaDeg: number) => void;
  onNudge: (direction: NudgeDirection, long: boolean) => void;
  onCancel: () => void;
  onSave: () => void;
  align: BlockAlignModel;
  door: BlockDoorModel;
}
/** The door link of a saved block that could not be created: "Kapıyı bağla" tries again. */
export interface BlockLinkModel {
  text: string;
  busy: boolean;
  onRetry: () => void;
  onClose: () => void;
}

interface DragSession {
  start: BlockPose;
  down: Vec2;
  block: BlockPose;
  moved: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}
type DoorPick = Partial<BlockDoorPick>;
type PickWithKind = BlockDoorPick & { kind: DoorKind };

export function useBlockPlacement(home: HomeDetail | undefined, viewAngle: number) {
  const { t, i18n } = useTranslation();
  const angle = Number.isFinite(viewAngle) ? viewAngle : 0;
  const [base, setBase, baseRef] = useStateRef<HomeDetail | null>(null);
  const [blockKey, setBlockKey, keyRef] = useStateRef<string | null>(null);
  const [startDraft, setStartDraft] = useState<PlacementDraft | null>(null);
  const [history, setHistory, historyRef] = useStateRef(createPlacementHistory());
  const [levelId, setLevelId] = useStateRef<string | null>(null);
  const [draggingIds, setDraggingIds] = useState<ReadonlySet<string> | null>(null);
  const [live, setLive] = useState<BlockMarks | null>(null);
  const [saving, setSaving] = useState(false);
  // Kaymaları düzelt: the answer is tied to the draft it was made for (`draft`), so it disappears with the next change, undo included.
  const [proposal, setProposal] = useState<{ draft: PlacementDraft; result: BlockAlignResult } | null>(null);
  const [computing, setComputing] = useState(false);
  const computingRef = useRef(false);
  const alignTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const askingRef = useRef(false);
  const dragRef = useRef<DragSession | null>(null);
  const transform = useSharedValue<number[]>([...IDLE_TRANSFORM]);
  // 5c
  const [doorOpen, setDoorOpen] = useState(false);
  const [pick, setPick, pickRef] = useStateRef<DoorPick>({});
  const [doorResult, setDoorResult] = useState<{ snap: BlockDoorSnapResult; pick: BlockDoorPick } | null>(null);
  const [pair, setPair, pairRef] = useStateRef<PickWithKind | null>(null);
  // Review 2 minor 8: held outside the hook (the link call outlives the screen), per home.
  const pendingLink = useBlockLinkStore((state) => (home ? state.links[home.id] ?? null : null));
  const [linkBusy, setLinkBusy] = useState(false);

  const draft = history.present;
  const members = useMemo<BlockMember[]>(() => (base && blockKey ? pendingBlocks(base).find((b) => b.key === blockKey)?.members ?? [] : []), [base, blockKey]);
  const membersRef = useRef(members);
  useEffect(() => { membersRef.current = members; }, [members]);
  const memberIds = useMemo(() => new Set(members.map((m) => m.id)), [members]);
  const applied = useMemo(() => (base ? applyPlacementDraft(base, draft) : null), [base, draft]);
  const shared = useMemo(() => (applied ? safeShared(applied) : null), [applied]);
  const restMarks = useMemo(() => (applied ? blockMarks(applied, memberIds, shared) : EMPTY_MARKS), [applied, memberIds, shared]);
  const levels = useMemo(() => [...(base?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [base]);
  const dirty = !!startDraft && draft !== startDraft;

  // The camera fits the plan with the block at its start pose and does not follow the block while it moves.
  const startApplied = useMemo(() => (base && startDraft ? applyPlacementDraft(base, startDraft) : null), [base, startDraft]);
  const fitExtent = useMemo(() => {
    if (!startApplied || !levelId) return undefined;
    const plan = homePlan(planInput(startApplied), levelId);
    if (angle === 0) return plan.extent ?? undefined;
    return viewBoundsOf([...plan.rooms.flatMap((r) => r.polygon), ...plan.stairs.flatMap((s) => s.footprint)], angle) ?? undefined;
  }, [startApplied, levelId, angle]);

  useEffect(() => () => {
    const d = dragRef.current;
    if (d?.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (alignTimer.current) clearTimeout(alignTimer.current);
  }, []);

  const commit = useCallback((next: PlacementDraft, nudge = false) => {
    const h = placementCommit(historyRef.current, next, { at: Date.now(), nudge });
    if (h !== historyRef.current) { setProposal(null); setHistory(h); }
  }, [historyRef, setHistory]);

  /** The block pose the present draft stands for (the session frame's pose in the home frame). */
  const currentBlock = useCallback((): BlockPose | null => {
    const m = membersRef.current[0];
    const pose = m ? historyRef.current.present[m.id] : undefined;
    return m && pose ? blockPoseFromMember(m.pose, pose) : null;
  }, [historyRef]);

  const reset = useCallback(() => {
    const d = dragRef.current;
    if (d?.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (alignTimer.current) clearTimeout(alignTimer.current);
    alignTimer.current = null;
    computingRef.current = false;
    setComputing(false);
    setProposal(null);
    setPair(null);
    setDoorOpen(false);
    setPick({});
    setDoorResult(null);
    setBase(null);
    setBlockKey(null);
    setStartDraft(null);
    setHistory(createPlacementHistory());
    setLevelId(null);
    setDraggingIds(null);
    setLive(null);
  }, [setBase, setBlockKey, setHistory, setLevelId, setPair, setPick]);

  /** Opens the mode on the block `key`; the level the plan showed is kept when the block has a room on it. */
  const enter = useCallback((key: string, startLevelId?: string | null) => {
    if (!home) return;
    const block = pendingBlocks(home).find((b) => b.key === key);
    if (!block) return;
    const start = blockDraft(block.members, blockStart(home, block));
    setBase(home);
    setBlockKey(key);
    setStartDraft(start);
    setHistory(createPlacementHistory(start, home.spaces));
    const own = block.members.filter((m) => validRoom(home.spaces.find((s) => s.id === m.id)!));
    const sorted = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
    const firstOwn = sorted.find((l) => own.some((m) => m.levelId === l.id));
    setLevelId(startLevelId && own.some((m) => m.levelId === startLevelId) ? startLevelId : firstOwn?.id ?? defaultPlanLevel(planInput(home)));
    setPair(null);
    setDoorOpen(false);
    setPick({});
    setDoorResult(null);
  }, [home, setBase, setBlockKey, setHistory, setLevelId, setPair, setPick]);

  const setLevel = useCallback((id: string) => setLevelId(id), [setLevelId]);

  // ── drag ──
  const flush = useCallback(() => {
    const d = dragRef.current, b = baseRef.current;
    if (!d || !b) return;
    d.timer = null;
    const lifted = applyPlacementDraft(b, { ...historyRef.current.present, ...blockDraft(membersRef.current, d.block) });
    setLive(blockMarks(lifted, new Set(membersRef.current.map((m) => m.id))));
  }, [baseRef, historyRef]);

  const onDrag = useCallback((point: Vec2, phase: 'start' | 'move' | 'end' | 'cancel') => {
    if (phase === 'start') {
      if (!baseRef.current || dragRef.current || savingRef.current || askingRef.current || computingRef.current) return;
      const start = currentBlock();
      if (!start) return;
      dragRef.current = { start, down: point, block: start, moved: false, timer: null };
      transform.set([1, start.dx, start.dz, start.yaw, start.dx, start.dz, start.yaw]);
      setLive(null);
      setDraggingIds(new Set(membersRef.current.map((m) => m.id)));
      return;
    }
    const d = dragRef.current;
    if (!d) return;
    const moveTo = (p: Vec2) => {
      d.block = translateBlock(d.start, p[0] - d.down[0], p[1] - d.down[1]);
      d.moved = true;
      transform.set([1, d.start.dx, d.start.dz, d.start.yaw, d.block.dx, d.block.dz, d.block.yaw]);
    };
    if (phase === 'move') {
      moveTo(point);
      if (!d.timer) d.timer = setTimeout(flush, LIVE_THROTTLE_MS);
      return;
    }
    // end: the last point counts; cancel (a second finger, a system cancel): the last position is kept.
    if (phase === 'end' && (point[0] !== d.down[0] || point[1] !== d.down[1] || d.moved)) moveTo(point);
    if (d.timer) clearTimeout(d.timer);
    dragRef.current = null;
    if (d.moved && (d.block.dx !== d.start.dx || d.block.dz !== d.start.dz)) commit(blockDraft(membersRef.current, d.block));
    setDraggingIds(null);
    setLive(null);
  }, [baseRef, commit, currentBlock, flush, transform]);

  // The block is drawn from its geometry at the start pose, carried to the live pose by `transform`; when the draft that holds the new pose has
  // rendered (or the drag was cancelled) the transform goes back to identity one frame later (the shared value reaches the UI thread before the
  // committed geometry does, so resetting it in the same frame showed the block at its start pose for one frame).
  useLayoutEffect(() => {
    if (dragRef.current) return;
    const frame = requestAnimationFrame(() => { if (!dragRef.current) transform.set([...IDLE_TRANSFORM]); });
    return () => cancelAnimationFrame(frame);
  }, [draggingIds, applied, transform]);

  // ── buttons ──
  const idle = () => !!baseRef.current && !dragRef.current && !savingRef.current && !askingRef.current && !computingRef.current;
  const onRotate = useCallback((deltaDeg: number) => {
    if (!idle()) return;
    const block = currentBlock();
    const centre = block ? blockCentre(membersRef.current, block) : null;
    if (!block || !centre) return;
    commit(blockDraft(membersRef.current, rotateBlockAbout(block, centre, deltaDeg * DEG)), Math.abs(deltaDeg) < 45);
  }, [commit, currentBlock]); // eslint-disable-line react-hooks/exhaustive-deps

  const onNudge = useCallback((direction: NudgeDirection, long: boolean) => {
    if (!idle()) return;
    const block = currentBlock();
    if (!block) return;
    const step = (long ? NUDGE_LONG_CM : NUDGE_CM) / 100;
    const right = direction === 'right' ? step : direction === 'left' ? -step : 0;
    const down = direction === 'down' ? step : direction === 'up' ? -step : 0;
    const [dx, dz] = viewToHome(right, down, angle);
    commit(blockDraft(membersRef.current, translateBlock(block, dx, dz)), true);
  }, [angle, commit, currentBlock]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * "Kaymaları düzelt": the block is aligned to the home as one rigid body (the engine pins every old room). The proposal runs after the press (a short
   * "Hesaplanıyor…" first), never in a gesture. If the home, the draft or the block changed under it, or a drag or save started, it is cancelled and the
   * user is told. A MOVED answer is committed through `commit` like every other pose change: one undo step.
   */
  const runAlign = useCallback(() => {
    const b = baseRef.current, ms = membersRef.current;
    if (!b || ms.length === 0 || dragRef.current || savingRef.current || askingRef.current || computingRef.current) return;
    const block = currentBlock();
    if (!block) return;
    const started = { base: b, history: historyRef.current, key: keyRef.current };
    computingRef.current = true;
    setComputing(true);
    alignTimer.current = setTimeout(() => {
      alignTimer.current = null;
      try {
        const bNow = baseRef.current;
        if (!bNow || dragRef.current || savingRef.current || bNow !== started.base || historyRef.current !== started.history || keyRef.current !== started.key) {
          toast.show(t('homes.placement.align.cancelled'));
          return;
        }
        const result = proposeBlockAlignment(placementAlignInput(bNow), started.history.present, block, ms);
        if (result.kind === 'MOVED') {
          const next = placementCommit(started.history, blockDraft(ms, result.block), { at: Date.now(), nudge: false });
          if (next !== historyRef.current) setHistory(next);
          setProposal({ draft: next.present, result });
        } else setProposal({ draft: started.history.present, result });
      } catch {
        toast.show(t('common.error'));
      } finally {
        computingRef.current = false;
        setComputing(false);
      }
    }, ALIGN_DELAY_MS);
  }, [baseRef, currentBlock, historyRef, keyRef, setHistory, t]);

  const onUndo = useCallback(() => {
    if (dragRef.current || savingRef.current || computingRef.current) return;
    setProposal(null);
    setHistory(placementUndo(historyRef.current));
  }, [historyRef, setHistory]);

  // ── 5c: the door snap ──
  const applyBlockPose = useCallback((block: BlockPose, picked: BlockDoorPick, kind: DoorKind) => {
    commit(blockDraft(membersRef.current, block));
    setPair({ ...picked, kind });
  }, [commit, setPair]);

  const rowsOf = useCallback((spaceId: string | null, b: HomeDetail | null): DoorRow[] => {
    const space = b && spaceId ? b.spaces.find((s) => s.id === spaceId) : undefined;
    return b && space ? freeDoors(space, b.connections) : [];
  }, []);

  const runSnap = useCallback((next: DoorPick) => {
    const b = baseRef.current;
    if (!b || !next.oldSpaceId || !next.oldDoorId || !next.newSpaceId || !next.newDoorId) return;
    const picked = next as BlockDoorPick;
    const snap = snapPick(b, membersRef.current, picked);
    setDoorResult({ snap, pick: picked });
    if (snap.reason === 'OK' && snap.block) {
      const kind = doorLinkKind(rowsOf(picked.oldSpaceId, b).find((r) => r.id === picked.oldDoorId)?.type ?? 'DOOR', rowsOf(picked.newSpaceId, b).find((r) => r.id === picked.newDoorId)?.type ?? 'DOOR');
      applyBlockPose(snap.block, picked, kind);
    }
  }, [applyBlockPose, baseRef, rowsOf]);

  const setPickPart = useCallback((patch: DoorPick) => {
    if (!idle()) return;
    const next = { ...pickRef.current, ...patch };
    setPick(next);
    setDoorResult(null);
    // A new pick invalidates the earlier pair: only a snap that succeeds now makes a (new) pair, so a failed or incomplete pick cannot leave the old pair to be linked.
    setPair(null);
    runSnap(next);
  }, [pickRef, runSnap, setPair, setPick]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearPick = useCallback(() => {
    setPair(null);
    setPick({});
    setDoorResult(null);
  }, [setPair, setPick]);

  // Closing the picker only hides it: the pair a snap made stays (the link is created on save and the note says so); "Kapıyı değiştir" (`clearPick`) drops it.
  const toggleDoor = useCallback(() => setDoorOpen(!doorOpen), [doorOpen]);

  // ── cancel and save ──
  const onCancel = useCallback(() => {
    if (!baseRef.current || savingRef.current || askingRef.current || computingRef.current) return;
    if (!placementCanUndo(historyRef.current) && historyRef.current.present === startDraft) { reset(); return; }
    askingRef.current = true;
    void ask(t('homes.placement.confirm.discardTitle'), undefined, t('homes.placement.confirm.discard'), t('homes.placement.confirm.keep'))
      .then((yes) => { askingRef.current = false; if (yes) reset(); });
  }, [baseRef, historyRef, reset, startDraft, t]);

  /** The link of the matched pair, after the placement: tried once with the block answer's version, kept for a retry when it fails. */
  const link = useCallback(async (homeId: string, body: AddDoorBody): Promise<boolean> => {
    try {
      await addDoorConnection(homeId, body);
      forgetBlockLink(homeId);
      return true;
    } catch (error) {
      const { baseUpdatedAt: _stale, ...retry } = body;
      rememberBlockLink({ homeId, body: retry, reason: doorLinkError(error) });
      return false;
    }
  }, []);

  const handleChanged = useCallback(async (b: HomeDetail, key: string, draftNow: PlacementDraft, block: BlockPose | null, ms: readonly BlockMember[], doorLink: ((updatedAt: string) => AddDoorBody) | null) => {
    try {
      const fresh = await fetchHome(b.id);
      queryClient.setQueryData(homeKey(b.id), fresh);
      // The earlier write may have gone through (the server has no no-op shortcut): every member already sits at the draft pose = saved.
      const done = ms.every((m) => {
        const s = fresh.spaces.find((x) => x.id === m.id), p = draftNow[m.id];
        return !!s && !!p && s.placed && !placementPoseChanged({ x: s.x, z: s.z, rotationY: s.rotationY }, p);
      });
      if (done) {
        reset();
        // The write that "failed" went through, so its door link was never tried: do it now, with the fresh version (unless the home already holds the pair).
        const body = doorLink?.(fresh.updatedAt);
        const held = !!body && fresh.connections.some((c) => c.spaceAId === body.spaceAId && c.openingAId === body.openingAId && c.spaceBId === body.spaceBId && c.openingBId === body.openingBId);
        if (body && !held) {
          toast.show(t('homes.block.saved'));
          const linked = await link(b.id, body);
          toast.show(t(linked ? 'homes.block.savedLinked' : 'homes.block.linkFailed'));
        } else toast.show(t('homes.block.saved'));
        return;
      }
      const freshBlock = pendingBlocks(fresh).find((x) => x.key === key);
      const same = !!freshBlock && freshBlock.members.length === ms.length && freshBlock.members.every((m) => ms.some((o) => o.id === m.id));
      if (same && block && freshBlock) {
        // The draft is rebuilt from the FRESH members: a room edit elsewhere shifts the stored session poses (D4), and the old entries were made from the old ones.
        setBase(fresh);
        setHistory(createPlacementHistory(blockDraft(freshBlock.members, block), fresh.spaces));
        toast.show(t('homes.block.changedKept'));
        return;
      }
      toast.show(t('homes.block.changed'));
      reset();
    } catch {
      toast.show(t('common.error'));
    }
  }, [link, reset, setBase, setHistory, t]);

  const onSave = useCallback(async () => {
    const b = baseRef.current, key = keyRef.current, ms = membersRef.current;
    if (!b || !key || ms.length === 0 || savingRef.current || askingRef.current || dragRef.current || computingRef.current) return;
    askingRef.current = true;
    try {
      const draftNow = historyRef.current.present;
      const body = blockPayload(ms, draftNow);
      const cancel = t('common.cancel'), anyway = t('homes.placement.confirm.saveAnyway');
      const marks = blockMarks(applyPlacementDraft(b, draftNow), new Set(ms.map((m) => m.id)));
      // `null`: the overlap check itself failed, which is not "no warnings".
      if (marks.crossings === null && !(await ask(t('homes.placement.confirm.checkFailed'), undefined, anyway, cancel))) return;
      const warnings = Math.max(marks.crossings ?? 0, marks.overlaps);
      if (warnings > 0 && !(await ask(t('homes.placement.confirm.warn', { count: warnings }), undefined, anyway, cancel))) return;
      const block = currentBlock();
      // The pair as it stands at the tap (reset clears it), and the link it asks for, built before the write so every path that ends in "saved" can use it.
      const picked = pairRef.current;
      const holds = !!picked && !!block && doorPairHolds(b, ms, picked, block);
      const doorLink = picked && holds
        ? (baseUpdatedAt: string): AddDoorBody => ({ kind: picked.kind, spaceAId: picked.oldSpaceId, openingAId: picked.oldDoorId, spaceBId: picked.newSpaceId, openingBId: picked.newDoorId, baseUpdatedAt })
        : null;
      savingRef.current = true;
      setSaving(true);
      try {
        const placed = await placeCaptureBlock(b.id, key, { baseUpdatedAt: b.updatedAt, spaces: body.spaces });
        toast.show(t(picked && !holds ? 'homes.block.savedLinkDropped' : 'homes.block.saved'));
        reset();
        if (doorLink) {
          const linked = await link(b.id, doorLink(placed.updatedAt));
          toast.show(t(linked ? 'homes.block.savedLinked' : 'homes.block.linkFailed'));
        }
      } catch (error) {
        const kind = blockWriteError(error);
        if (kind === 'blockChanged' || kind === 'changed') await handleChanged(b, key, draftNow, block, ms, doorLink);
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
  }, [baseRef, currentBlock, handleChanged, historyRef, keyRef, link, pairRef, reset, t]);

  const retryLink = useCallback(async () => {
    const pending = pendingLink;
    if (!pending || linkBusy) return;
    setLinkBusy(true);
    try {
      const ok = await link(pending.homeId, pending.body);
      toast.show(t(ok ? 'homes.block.linked' : 'homes.block.linkFailed'));
    } finally {
      setLinkBusy(false);
    }
  }, [link, linkBusy, pendingLink, t]);

  // ── what the views show ──
  const marks = live ?? restMarks;
  const num = useCallback((n: number, digits = 0) => {
    const text = String(Number(Math.abs(n).toFixed(digits)));
    return i18n.language.startsWith('tr') ? text.replace('.', ',') : text;
  }, [i18n.language]);

  const view = useMemo<PlacementLayoutView | null>(() => (base ? {
    baseHome: base, shared, selectedId: null, selectedBodyId: null, draggingId: draggingIds ? [...draggingIds][0] ?? null : null, draggingIds, groupIds: memberIds,
    handPlacedIds: NO_IDS, crossingIds: marks.ids, ghostLevelId: ghostLevelOf(levels, levelId), snapLines: [], readout: null, transform,
    onSelect: () => undefined, onDrag,
  } : null), [base, shared, draggingIds, memberIds, marks.ids, levels, levelId, transform, onDrag]);

  // The note "these two doors will be linked" is true only while the pair still holds under the present draft (a drag, a turn or an undo can break it).
  const pairHolds = useMemo(() => {
    const m = members[0], p = m ? draft[m.id] : undefined;
    return !!base && !!pair && !!m && !!p && doorPairHolds(base, members, pair, blockPoseFromMember(m.pose, p));
  }, [base, draft, members, pair]);

  const door = useMemo<BlockDoorModel>(() => {
    const b = base;
    const nameOf = (id: string | undefined) => b?.spaces.find((s) => s.id === id)?.room.name ?? '';
    const withDoors = (ids: string[]) => ids.filter((id) => rowsOf(id, b).length > 0).map((id) => ({ id, name: nameOf(id) }));
    const rowText = (row: DoorRow): string => (row.wall === null
      ? t('homes.block.door.rowInner', { kind: t(`homes.block.door.kind.${row.type}`), cm: num(row.widthCm) })
      : t('homes.block.door.row', { kind: t(`homes.block.door.kind.${row.type}`), cm: num(row.widthCm), wall: row.wall }));
    const rows = (id: string | undefined) => rowsOf(id ?? null, b).map((row) => ({ id: row.id, text: rowText(row) }));
    let result: BlockDoorResultModel | null = null;
    if (doorResult) {
      const { snap, pick: picked } = doorResult;
      const newRow = rowsOf(picked.newSpaceId, b).find((r) => r.id === picked.newDoorId);
      const candidate = (c: BlockDoorSnapResult['candidates'][number], i: number) => ({ key: `c${i}`, text: t('homes.block.door.candidate', { n: i + 1, area: num(c.overlap, 1) }) });
      const reasonText = snap.reason === 'OK'
        ? t('homes.block.door.ok', { cm: num(newRow?.widthCm ?? 0), shift: num(Math.hypot(snap.offsetAlong, snap.gapAcross - PLACEMENT_ALIGN_BAND_MIN) * 100), gap: num(snap.gapAcross * 100) })
        : snap.reason === 'AMBIGUOUS' ? t('homes.block.door.ambiguous')
          : snap.reason === 'WIDTH' ? t('homes.block.door.width', { cm: num(Math.abs(snap.widthDelta) * 100) })
            : t(`homes.block.door.${snap.reason === 'LEVEL' ? 'level' : 'noMatch'}`);
      result = {
        reason: snap.reason, text: reasonText,
        candidates: snap.reason === 'AMBIGUOUS' ? snap.candidates.map(candidate) : [],
        onCandidate: (index) => {
          const c = snap.candidates[index];
          if (!c || !idle()) return;
          applyBlockPose(c.block, picked, doorLinkKind(rowsOf(picked.oldSpaceId, b).find((r) => r.id === picked.oldDoorId)?.type ?? 'DOOR', newRow?.type ?? 'DOOR'));
          setDoorResult({ snap: { ...snap, reason: 'OK', block: c.block, candidates: [c], widthDelta: c.widthDelta, offsetAlong: c.offsetAlong, gapAcross: c.gapAcross }, pick: picked });
        },
      };
    }
    const placedRooms = (b?.spaces ?? []).filter((s) => s.placed && validRoom(s)).map((s) => s.id);
    return {
      open: doorOpen, onToggle: toggleDoor,
      oldRooms: withDoors(placedRooms), oldRoomId: pick.oldSpaceId ?? null, onOldRoom: (id) => setPickPart({ oldSpaceId: id, oldDoorId: undefined }),
      oldDoors: rows(pick.oldSpaceId), oldDoorId: pick.oldDoorId ?? null, onOldDoor: (id) => setPickPart({ oldDoorId: id }),
      newRooms: withDoors([...memberIds]), newRoomId: pick.newSpaceId ?? null, onNewRoom: (id) => setPickPart({ newSpaceId: id, newDoorId: undefined }),
      newDoors: rows(pick.newSpaceId), newDoorId: pick.newDoorId ?? null, onNewDoor: (id) => setPickPart({ newDoorId: id }),
      result, linkNote: pair && pairHolds ? t('homes.block.door.linkNote') : null, onClear: clearPick,
    };
  }, [applyBlockPose, base, clearPick, doorOpen, doorResult, memberIds, num, pair, pairHolds, pick, rowsOf, setPickPart, t, toggleDoor]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = useCallback((id: string) => base?.spaces.find((s) => s.id === id)?.room.name ?? '', [base]);
  const shiftParts = useCallback((w: ShiftWords): string | null => {
    const parts: string[] = [];
    if (w.rightCm !== 0) parts.push(t(w.rightCm > 0 ? 'homes.placement.right' : 'homes.placement.left', { cm: num(w.rightCm) }));
    if (w.upCm !== 0) parts.push(t(w.upCm > 0 ? 'homes.placement.up' : 'homes.placement.down', { cm: num(w.upCm) }));
    const turn = Math.abs(w.deg) >= 0.1 ? t('homes.placement.turned', { deg: num(w.deg, 1) }) : null;
    if (parts.length === 0 && !turn) return null;
    return [parts.join(', '), turn].filter(Boolean).join(' · ');
  }, [num, t]);

  // The answer of "Kaymaları düzelt" is shown while it is the latest step (the draft it was made for is still the present one).
  const answer = proposal && proposal.draft === draft ? proposal.result : null;
  const alignNote = answer && answer.kind === 'NONE' ? t(`homes.block.align.${NONE_KEY[answer.reason as string] ?? 'none'}`) : null;
  // A NONE answer may still say what it found it could not fix (thick wall, nested room, door offset...): the same lines as a MOVED card, under the sentence.
  const residualLines = useCallback((list: Extract<BlockAlignResult, { kind: 'MOVED' }>['summary']['residual']): PanelLine[] => list.map((r) => {
    const cm = r.reason === 'DOOR_OFFSET' ? num(Math.max(1, Math.abs(r.d ?? 0) * 100)) : num(Math.abs(r.d ?? 0) * 100);
    return { key: `r-${r.pairKey}-${r.reason}`, tone: 'warn', text: t(`homes.placement.align.${ALIGN_RESIDUAL_KEY[r.reason]}`, { a: nameOf(r.spaceIds[0]), b: nameOf(r.spaceIds[1]), cm }) };
  }), [nameOf, num, t]);
  const alignNoteLines = useMemo<PanelLine[]>(() => (answer && answer.kind === 'NONE' && answer.summary ? residualLines(answer.summary.residual) : []), [answer, residualLines]);
  const alignSummary = useMemo<AlignSummaryModel | null>(() => {
    if (!answer || answer.kind !== 'MOVED') return null;
    const a = (key: string, options?: Record<string, unknown>) => t(`homes.placement.align.${key}`, options);
    const { summary } = answer;
    // The block moves as one piece: one line for it, not one per room.
    const parts = shiftParts(moveWords(summary.move, angle));
    const block = t('homes.block.align.blockName');
    const moves = [{ id: 'block', text: parts ? a('moveLine', { room: block, parts }) : a('moveTiny', { room: block }), big: summary.big }];
    const counts: { key: string; text: string }[] = [];
    if (summary.before.crossings > 0 || summary.after.crossings > 0) counts.push({ key: 'crossings', text: a('crossings', { before: summary.before.crossings, after: summary.after.crossings }) });
    if (summary.before.flagged > 0 || summary.after.flagged > 0) counts.push({ key: 'flagged', text: a('flagged', { before: summary.before.flagged, after: summary.after.flagged }) });
    const residual: PanelLine[] = residualLines(summary.residual);
    for (const blocked of summary.blocked) residual.push({ key: `b-${blocked.spaceId}`, tone: 'warn', text: a('blocked', { room: nameOf(blocked.spaceId) }) });
    const fixed = summary.fixedSpaceIds.map(nameOf).filter(Boolean);
    return { empty: false, moves, fixedText: fixed.length > 0 ? a('fixed', { rooms: fixed.join(', ') }) : null, counts, residual };
  }, [angle, answer, nameOf, residualLines, shiftParts, t]);

  const panel = useMemo<BlockPanelModel | null>(() => {
    if (!base) return null;
    const lines: PanelLine[] = [];
    if (marks.crossings === null) lines.push({ key: 'check', tone: 'warn', text: t('homes.block.markCheckFailed') });
    else if (marks.crossings > 0) lines.push({ key: 'crossings', tone: 'danger', text: t('homes.block.markCrossings', { count: marks.crossings }) });
    if (marks.overlaps > 0) lines.push({ key: 'overlaps', tone: 'danger', text: t('homes.block.markOverlaps', { count: marks.overlaps }) });
    if (lines.length === 0) lines.push({ key: 'clear', tone: 'info', text: t('homes.block.markClear') });
    return {
      count: members.length,
      levels: levels.filter((l) => base.spaces.some((s) => s.levelId === l.id && validRoom(s))).map((l) => ({ id: l.id, name: l.name })),
      levelId, onLevel: setLevel,
      marks: { crossings: marks.crossings, overlaps: marks.overlaps, lines },
      canUndo: placementCanUndo(history) && !draggingIds && !saving && !computing, onUndo, saving, onRotate, onNudge, onCancel, onSave: () => { void onSave(); },
      align: { computing, disabled: saving || computing || !!draggingIds, onRun: runAlign, note: alignNote, noteLines: alignNoteLines, summary: alignSummary },
      door,
    };
  }, [alignNote, alignNoteLines, alignSummary, base, computing, door, draggingIds, history, levelId, levels, marks, members.length, onCancel, onNudge, onRotate, onSave, onUndo, runAlign, saving, setLevel, t]);

  const pending = useMemo<PendingBlockView[]>(() => (home ? pendingBlocks(home).map((b) => ({ key: b.key, count: b.members.length })) : []), [home]);
  const linkModel: BlockLinkModel | null = pendingLink
    ? { text: t(`homes.block.linkError.${pendingLink.reason}`), busy: linkBusy, onRetry: () => { void retryLink(); }, onClose: () => { if (home) forgetBlockLink(home.id); } }
    : null;

  return { pending, active: base !== null, dirty, enter, discard: reset, displayHome: applied, levelId, fitExtent, view, panel, link: linkModel };
}
