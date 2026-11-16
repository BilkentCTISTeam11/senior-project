import { useQueryClient } from '@tanstack/react-query';
import { DoorOpen, LocateFixed, Pin, RotateCcw, RotateCw, Undo2, WandSparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import {
  blockCentre,
  blockCrossings,
  blockDoorResidual,
  blockDoorSnap,
  blockDraft,
  blockOverlapPairs,
  createPlacementHistory,
  DOOR_MATCH,
  homePlan,
  nestedPairs,
  nudgeFor,
  placementCanUndo,
  placementCommit,
  placementMoved,
  placementPivot,
  placementPoseChanged,
  placementSnap,
  placementSnapRadius,
  placementStairRewrites,
  PLACEMENT_ALIGN_BAND_MIN,
  placementToHome,
  placementUndo,
  proposeAlignment,
  proposeBlockAlignment,
  rotateAbout,
  rotateBlockAbout,
  translateBlock,
  translatePose,
  type BlockDoorCandidate,
  type BlockDoorSnapInput,
  type BlockPose,
  type PlacementAlignResult,
  type PlacementDraft,
  type PlacementHistory,
  type PlacementPose,
  type PlacementSnapLine,
  type PlacementSnapState,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { toErrorText } from '../lib/errorText';
import { cn } from '../lib/cn';
import { HomePlanSvg, type PlacementDoorChip, type PlacementGesture } from './HomePlanSvg';
import {
  addDoorConnection,
  blockPlacementErrorKind,
  homeKey,
  homesListKey,
  placeCaptureBlock,
  placementErrorKind,
  refetchHome,
  savePlacements,
  type HomeDetail,
  type HomeSpaceView,
} from './homes.api';
import {
  ALIGN_RESIDUAL_KEY,
  alignMoveView,
  alignResidualLines,
  analysePlacement,
  blockCrossingParts,
  blockMembersOf,
  blockPoseOfDraft,
  blockStartDraft,
  bodiesOf,
  chipsFromStatuses,
  crossingParts,
  displayPose,
  doorChips,
  FAR_MOVE_M,
  frozenStripPlan,
  ghostLevelId,
  movedDistance,
  normaliseRotation,
  notesOf,
  otherOf,
  placementFitExtent,
  poseOfSpace,
  sameBlockMembers,
  shiftParts,
  shiftView,
  THICKNESS_CHIPS,
  thicknessMove,
} from './placementView';

/**
 * P3-3d web layout mode: the user places separately scanned rooms by hand on the home plan (spec docs/tasks/mobile/P3-3d-manual-placement.md
 * section 6). The draft and its undo history live here, above the plan, so a level change never loses them. The live `home` prop is
 * the base: whenever its `updatedAt` changes (a 409 refetch, a refetch after a rename) the draft is reconciled against it (only the
 * poses whose base transform is unchanged are kept) and the user is told.
 */

const ROTATE_STEP = (1 * Math.PI) / 180;
const QUARTER = Math.PI / 2;
/** One arrow key press moves the room this many metres (1 cm); with Shift, 5 cm. */
const NUDGE_M = 0.01;
const NUDGE_SHIFT_M = 0.05;
const THROTTLE_MS = 120;

/**
 * P3-5 5b S6 BLOCK MODE (`blockKey`): the unplaced rooms of one scan session (`sessionBlocks`) are shown beside the plan and placed as ONE
 * rigid block. The history draft stays the single source of truth (one entry per member); the block pose is derived from it
 * (`blockPoseOfDraft`), and every drag, turn, nudge or door snap commits `blockDraft` of a new pose as one step. Kaydet is one
 * `PUT /homes/:id/capture-blocks/:key/placement`. Without `blockKey` nothing here changes: the single-room mode runs as before.
 */
type Dialog =
  | { kind: 'discard' }
  | { kind: 'turn'; dir: 1 | -1 }
  | { kind: 'save'; crossings: number; far: { id: string; name: string; metres: number }[]; /** Block mode: old rooms the block overlaps (a skewed block has no crossing walls but still overlaps). */ overlaps?: number };

/** What the summary card shows of an alignment: the normal-mode result, or the block-wide summary of the block mode (same fields). */
type AlignCard = Pick<PlacementAlignResult, 'moves' | 'fixedSpaceIds' | 'before' | 'after' | 'residual' | 'blocked'>;

/** Block mode: why nothing was proposed, as a plain sentence key (`homes.placement.align.*`). */
/** Widened to string: `OVERLAPS` (the block overlaps or crosses an old room) comes with the engine change and is compared as a string. */
const BLOCK_NONE_KEY: Record<string, string | undefined> = {
  ALREADY_ALIGNED: 'blockAligned',
  NOTHING_TO_ALIGN: 'blockNothing',
  LIMIT: 'blockFar',
  OVERLAPS: 'blockOverlaps',
};

/** The last "Kaymalari duzelt" answer; it is shown only while the draft is still the one it produced (`at`), any later edit or undo hides it. */
interface AlignShown {
  at: PlacementDraft;
  scope: 'level' | 'home' | 'block';
  result: AlignCard;
  /** Block mode, nothing proposed: the sentence key that replaces the card's body. */
  noneKey?: string;
}

/** A pair of doors the user matched with the door tool: the old room's and the block room's. */
interface DoorLink {
  oldSpaceId: string;
  oldDoorId: string;
  newSpaceId: string;
  newDoorId: string;
}
/** What the door tool answered; `candidates` only for AMBIGUOUS. */
interface SnapShown {
  reason: 'OK' | 'AMBIGUOUS' | 'NO_MATCH' | 'LEVEL' | 'WIDTH';
  widthCm: number;
  deltaCm: number;
  gapCm: number;
  candidates: BlockDoorCandidate[];
}

interface LiveState {
  spaceId: string;
  /** Block mode: every member moves with `spaceId` (the room under the pointer). */
  blockIds?: ReadonlySet<string>;
  /** The pose the room is drawn with in the plan (where the gesture started) and the pose it is shown at. */
  from: PlacementPose;
  pose: PlacementPose;
  moved: boolean;
  snaps: PlacementSnapLine[];
  chips: PlacementDoorChip[];
}

/** The draft entries whose base transform did not change between two versions of the home; `dropped` counts the others. */
export function pruneDraft(oldBase: HomeDetail, newBase: HomeDetail, draft: PlacementDraft): { kept: PlacementDraft; dropped: number } {
  const kept: Record<string, PlacementPose> = {};
  let dropped = 0;
  for (const [id, pose] of Object.entries(draft)) {
    const before = oldBase.spaces.find((s) => s.id === id);
    const after = newBase.spaces.find((s) => s.id === id);
    if (before && after && before.placed === after.placed && !placementPoseChanged(poseOfSpace(before), poseOfSpace(after))) kept[id] = pose;
    else dropped++;
  }
  return { kept, dropped };
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A small modal in the page's dialog style; focus starts on the safe (cancel) button, Tab stays inside, Escape cancels, and closing
 * puts the focus back where it was when the dialog opened.
 */
export function PlacementConfirm({ title, children, confirm, cancel, onConfirm, onCancel, tone = 'primary' }: {
  title: string;
  children?: ReactNode;
  confirm: string;
  cancel: string;
  onConfirm: () => void;
  onCancel: () => void;
  tone?: 'primary' | 'danger';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  useEffect(() => { onCancelRef.current = onCancel; });
  // Read while rendering, before `autoFocus` moves the focus into the dialog.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  useEffect(() => () => {
    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus();
  }, [opener]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancelRef.current();
        return;
      }
      if (event.key !== 'Tab' || !ref.current) return;
      const nodes = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (!ref.current.contains(active)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div
      ref={ref}
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="placement-dialog-title"
      data-testid="placement-dialog"
    >
      <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="placement-dialog-title" className="text-[17px] font-semibold">{title}</h2>
        {children && <div className="mt-2 space-y-1 text-sm text-ink-700">{children}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" autoFocus data-testid="placement-dialog-cancel" onClick={onCancel}>{cancel}</Button>
          <Button size="sm" variant={tone} data-testid="placement-dialog-confirm" onClick={onConfirm}>{confirm}</Button>
        </div>
      </Card>
    </div>
  );
}

/**
 * Leaving the page with unsaved work asks in the page, once: ONE router blocker and ONE `beforeunload` for whatever is unsaved. The home page mounts
 * it for the layout mode AND the exterior draft together (a router keeps one active blocker, so two guards would fight), with the text of the case:
 * the placement's own, the exterior's own, or one that names both. The layout panel mounts it itself only when it runs without the page's guard.
 * A stage change (a search-param change) never asks.
 */
export function PageLeaveGuard({ placementDirty, exteriorDirty, onOpenChange }: { placementDirty: boolean; exteriorDirty: boolean; onOpenChange?: (open: boolean) => void }) {
  const { t } = useTranslation();
  const dirty = placementDirty || exteriorDirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    onOpenChange?.(blocked);
    return () => onOpenChange?.(false);
  }, [blocked]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!blocked) return null;
  const both = placementDirty && exteriorDirty;
  const text = both
    ? { title: t('homes.leave.bothTitle'), body: t('homes.leave.bothBody'), confirm: t('homes.leave.bothConfirm'), cancel: t('homes.placement.keepEditing') }
    : exteriorDirty
      ? { title: t('homes.exterior.discardTitle'), body: t('homes.exterior.discardBody'), confirm: t('homes.exterior.discardConfirm'), cancel: t('homes.exterior.keepEditing') }
      : { title: t('homes.placement.discardTitle'), body: t('homes.placement.discardBody'), confirm: t('homes.placement.discardConfirm'), cancel: t('homes.placement.keepEditing') };
  return (
    <PlacementConfirm title={text.title} confirm={text.confirm} cancel={text.cancel} tone="danger" onCancel={() => blocker.reset()} onConfirm={() => blocker.proceed()}>
      <p>{text.body}</p>
    </PlacementConfirm>
  );
}

export function HomePlacementPanel({ home, levelId, viewAngle, selectedSpaceId, onSelect, onClose, onDirtyChange, blockKey, pageGuard }: {
  home: HomeDetail;
  levelId: string;
  viewAngle: number;
  selectedSpaceId: string | null;
  onSelect: (spaceId: string | null) => void;
  /** Leave the mode (after a save, or a confirmed cancel). */
  onClose: () => void;
  /** Tells the page when the draft has changes (it then guards the view tabs). */
  onDirtyChange?: (dirty: boolean) => void;
  /** P3-5 5b: the session key of the pending block to place; absent or null = the single-room mode. */
  blockKey?: string | null;
  /** The page owns the leave guard (it covers this panel's unsaved layout and its own drafts): the panel mounts none; `open` = the page's prompt is showing. */
  pageGuard?: { open: boolean };
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const blockMode = typeof blockKey === 'string' && blockKey !== '';
  const [history, setHistory] = useState<PlacementHistory>(() => createPlacementHistory(blockMode ? blockStartDraft(home, blockKey!) : {}, home.spaces));
  const draft = history.present;
  const [seen, setSeen] = useState(home);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [snapOn, setSnapOn] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [activeBodyId, setActiveBodyId] = useState<string | null>(null);
  const [live, setLive] = useState<LiveState | null>(null);
  /** Rooms the user pinned for the alignment proposal: it never moves them. */
  const [pinned, setPinned] = useState<string[]>([]);
  const [alignShown, setAlignShown] = useState<AlignShown | null>(null);
  /** "Hesaplanıyor…": the proposal runs after the press, outside the click's synchronous path; everything that edits the draft waits. */
  const [computing, setComputing] = useState(false);
  const alignTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ---- block mode state (unused without `blockKey`) ----
  /** The door tool: step 'new' waits for a door of a block room, step 'old' for a door of an old room. */
  const [doorTool, setDoorTool] = useState<{ step: 'new' | 'old'; newDoor: { spaceId: string; openingId: string } | null } | null>(null);
  const [snapShown, setSnapShown] = useState<SnapShown | null>(null);
  /** The door pair of the last snap; it becomes a USER door connection on Kaydet while the block still sits on it. */
  const [doorLink, setDoorLink] = useState<DoorLink | null>(null);
  /** The block was placed; `link` is a door link that still has to be created (its first try failed). */
  const [saved, setSaved] = useState<{ link: DoorLink | null; failed: boolean } | null>(null);
  /** The user moved the block, and a reload laid the history out again at that pose (undo cannot reach the start any more): still unsaved. */
  const [blockMoved, setBlockMoved] = useState(false);
  /** A save or link request is in flight: `busy` is stale for two clicks in one tick, this is not. */
  const sending = useRef(false);
  /** What the pending proposal must still find unchanged when it runs. */
  const latest = useRef({ home, history, pinned, levelId, blockKey });
  useEffect(() => { latest.current = { home, history, pinned, levelId, blockKey }; });
  const locked = busy || computing;
  const [throttled, setThrottled] = useState<PlacementDraft | null>(null);
  const gesture = useRef<{ spaceId: string; startPose: PlacementPose; startPoint: Vec2; state: PlacementSnapState | null; moved: boolean; startBlock?: BlockPose } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraft = useRef<PlacementDraft | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const blockMembers = useMemo(() => (blockMode ? blockMembersOf(home, blockKey!) : []), [home, blockMode, blockKey]);
  const memberIds = useMemo(() => new Set(blockMembers.map((m) => m.id)), [blockMembers]);
  const blockGone = blockMode && blockMembers.length === 0 && saved === null;

  // The base changed under the draft (a 409 refetch, a rename): keep the poses whose base transform is unchanged and say so.
  if (seen !== home) {
    setSeen(home);
    if (blockMode) {
      // The block mode keeps the user's block pose over a reload: the same members keep the whole history; changed members are laid out
      // again at the pose the block had (a new member gets the current block pose); a block that is gone changes nothing (see `blockGone`).
      const before = blockMembersOf(seen, blockKey!);
      const after = blockMembersOf(home, blockKey!);
      if (after.length > 0) {
        if (sameBlockMembers(before, after)) setHistory({ ...history, base: home.spaces });
        else {
          const current = blockPoseOfDraft(before, history.present);
          if (placementCanUndo(history)) setBlockMoved(true);
          setHistory(createPlacementHistory(current ? blockDraft(after, current) : blockStartDraft(home, blockKey!), home.spaces));
          setDoorLink(null);
          setSnapShown(null);
        }
      }
    } else if (seen.updatedAt !== home.updatedAt) {
      const { kept, dropped } = pruneDraft(seen, home, history.present);
      // The history base is always the new home (it decides which poses count as unchanged), draft or not.
      setHistory(createPlacementHistory(kept, home.spaces));
      if (Object.keys(history.present).length > 0) {
        setNotice(dropped > 0 ? t('homes.placement.reloadedDropped', { count: dropped }) : t('homes.placement.reloaded'));
        setError(null);
      }
    }
  }

  const basePlan = useMemo(() => homePlan(home, levelId), [home, levelId]);
  const drawn = useMemo(() => analysePlacement(home, draft), [home, draft]);
  const drawnPlan = useMemo(() => frozenStripPlan(basePlan, homePlan(drawn.home, levelId)), [basePlan, drawn.home, levelId]);
  const analysis = useMemo(() => (throttled ? analysePlacement(home, throttled) : drawn), [home, throttled, drawn]);
  // The frozen base extent plus the draft poses: it only grows, so a dragged room cannot leave the view for good.
  const fitExtent = useMemo(() => placementFitExtent(basePlan, viewAngle, 0.5, drawnPlan) ?? undefined, [basePlan, drawnPlan, viewAngle]);
  const moved = useMemo(() => placementMoved(home.spaces, draft), [home.spaces, draft]);
  // Block mode: the block starts beside the plan and can be saved as it is, so only a change by the user is "unsaved".
  const dirty = blockMode ? saved === null && (placementCanUndo(history) || blockMoved) : moved.length > 0;
  // In-app navigation away from the page with an unsaved layout asks first (a reload or tab close too): by the page's guard when it has one
  // (`pageGuard`), else by the `PageLeaveGuard` this panel mounts itself (`leaveOpen` = its prompt is showing).
  const [leaveOpen, setLeaveOpen] = useState(false);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { onDirtyChange?.(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
    if (alignTimer.current !== null) clearTimeout(alignTimer.current);
  }, []);

  const lang = i18n.resolvedLanguage ?? 'tr';
  const fmtDeg = (n: number) => new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(n);
  const roomName = (id: string) => {
    const s = home.spaces.find((x) => x.id === id);
    if (!s) return '';
    return s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`));
  };

  /** "Tüm ev" only makes sense with rooms on two floors. */
  const levelsWithRooms = home.levels.filter((l) => home.spaces.some((s) => s.levelId === l.id && !s.room.invalid && s.room.floorPolygon.length >= 3)).length;

  const poseOf = (id: string, d: PlacementDraft): PlacementPose | null => {
    const s = home.spaces.find((x) => x.id === id);
    return s ? displayPose(s, d, basePlan) : null;
  };
  /** Commits `fn(current pose)` for one room as one history step (`nudge`: coalesced with the nudges just before it). */
  const applyTo = (id: string, fn: (pose: PlacementPose, space: HomeSpaceView) => PlacementPose, nudge: boolean) => {
    const space = home.spaces.find((x) => x.id === id);
    if (!space) return;
    setHistory((h) => {
      const current = poseOf(id, h.present);
      if (!current) return h;
      return placementCommit(h, { ...h.present, [id]: fn(current, space) }, { at: Date.now(), nudge });
    });
    setNotice(null);
  };
  const pivotOf = (space: HomeSpaceView, pose: PlacementPose): Vec2 => placementToHome(pose, placementPivot(space.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2)));
  /** Block mode: commits `fn(current block pose)` as the draft of the whole block, ONE history step (`nudge`: coalesced like a room's). */
  const commitBlock = (fn: (block: BlockPose) => BlockPose, nudge: boolean) => {
    setHistory((h) => {
      const current = blockPoseOfDraft(blockMembers, h.present);
      if (!current) return h;
      return placementCommit(h, { ...h.present, ...blockDraft(blockMembers, fn(current)) }, { at: Date.now(), nudge });
    });
    setNotice(null);
  };
  const rotateSelected = (delta: number, nudge: boolean) => {
    // The block turns about the centre of its bounds, the room about its own centroid.
    if (blockMode) commitBlock((b) => rotateBlockAbout(b, blockCentre(blockMembers, b) ?? [b.dx, b.dz], delta), nudge);
    else if (selectedSpaceId) applyTo(selectedSpaceId, (pose, space) => rotateAbout(pose, pivotOf(space, pose), delta), nudge);
  };
  const nudgeSelected = (dir: 'left' | 'right' | 'up' | 'down', step: number) => {
    if (!blockMode && !selectedSpaceId) return;
    const n = nudgeFor(dir, 'plan', null, step, viewAngle);
    if (blockMode) commitBlock((b) => translateBlock(b, n.dx, n.dz), true);
    else applyTo(selectedSpaceId!, (pose) => translatePose(pose, n.dx, n.dz), true);
  };
  const undo = () => { if (!locked && !gesture.current) setHistory((h) => placementUndo(h)); };
  const togglePin = (id: string) => { if (!locked) setPinned((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); };
  /**
   * "Kaymalari duzelt": the proposal becomes the draft in ONE history step; nothing is saved until Kaydet. It runs in a timer (not in
   * the click) so "Hesaplanıyor…" paints first. If the plan changed under it (a refetch, another level) it is cancelled and says so.
   */
  const runAlign = (scope: 'level' | 'home') => {
    if (locked || live !== null || gesture.current || alignTimer.current !== null) return;
    setNotice(null);
    setError(null);
    const started = { home, history, pinned, levelId };
    setComputing(true);
    alignTimer.current = setTimeout(() => {
      alignTimer.current = null;
      try {
        const now = latest.current;
        if (gesture.current || now.home !== started.home || now.history !== started.history || now.pinned !== started.pinned || now.levelId !== started.levelId) {
          setNotice((n) => n ?? t('homes.placement.align.cancelled'));
          return;
        }
        const known = new Set(started.home.spaces.map((s) => s.id));
        const result = proposeAlignment(started.home, started.history.present, { pinned: started.pinned.filter((id) => known.has(id)), ...(scope === 'level' ? { levelIds: [started.levelId] } : {}) });
        if (result.moves.length === 0) {
          setAlignShown({ at: started.history.present, scope, result });
          return;
        }
        const next = placementCommit(started.history, result.draft, { at: Date.now() });
        setHistory(next);
        setAlignShown({ at: next.present, scope, result });
      } catch (e) {
        setError(e);
      } finally {
        setComputing(false);
      }
    }, 0);
  };

  /**
   * Block mode "Kaymalari duzelt": the whole block is aligned to the rest of the home as ONE rigid body (`proposeBlockAlignment`); the
   * new block pose becomes the draft in ONE history step (undo restores the previous pose), nothing is saved until Kaydet. Same timer
   * and cancel rule as the normal mode. Nothing proposed: the draft stays as it is and the card says why in one plain sentence.
   */
  const runBlockAlign = () => {
    if (locked || live !== null || gesture.current || alignTimer.current !== null) return;
    setNotice(null);
    setError(null);
    const started = { home, history, pinned, levelId, blockKey, members: blockMembers };
    setComputing(true);
    alignTimer.current = setTimeout(() => {
      alignTimer.current = null;
      try {
        const now = latest.current;
        if (gesture.current || now.home !== started.home || now.history !== started.history || now.blockKey !== started.blockKey) {
          setNotice((n) => n ?? t('homes.placement.align.cancelled'));
          return;
        }
        const pose = blockPoseOfDraft(started.members, started.history.present);
        const result = pose ? proposeBlockAlignment(started.home, started.history.present, pose, started.members) : null;
        if (!result || result.kind === 'NONE') {
          const noneKey = (result && BLOCK_NONE_KEY[result.reason]) ?? 'blockGeneric';
          // The engine may attach what it found it could not fix (a thick wall, a nested room, a door offset...): the card lists it under the sentence.
          const found = result?.summary;
          setAlignShown({ at: started.history.present, scope: 'block', noneKey, result: { moves: [], fixedSpaceIds: [], before: { crossings: 0, flagged: 0, overlaps: 0 }, after: { crossings: 0, flagged: 0, overlaps: 0 }, residual: found?.residual ?? [], blocked: [] } });
          return;
        }
        const next = placementCommit(started.history, { ...started.history.present, ...blockDraft(started.members, result.block) }, { at: Date.now() });
        setHistory(next);
        const { summary } = result;
        setAlignShown({ at: next.present, scope: 'block', result: { moves: summary.moves, fixedSpaceIds: summary.fixedSpaceIds, before: summary.before, after: summary.after, residual: summary.residual, blocked: summary.blocked } });
      } catch (e) {
        setError(e);
      } finally {
        setComputing(false);
      }
    }, 0);
  };

  // ---- gestures ----------------------------------------------------------------------------------------------------
  const scheduleAnalysis = (d: PlacementDraft) => {
    if (timer.current === null) {
      setThrottled(d);
      const fire = () => {
        timer.current = null;
        const next = pendingDraft.current;
        if (next) {
          pendingDraft.current = null;
          setThrottled(next);
          timer.current = setTimeout(fire, THROTTLE_MS);
        }
      };
      timer.current = setTimeout(fire, THROTTLE_MS);
    } else pendingDraft.current = d;
  };
  const stopAnalysis = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pendingDraft.current = null;
    setThrottled(null);
  };
  const poseFor = (g: NonNullable<typeof gesture.current>, e: PlacementGesture) => {
    const space = home.spaces.find((s) => s.id === g.spaceId)!;
    const raw = translatePose(g.startPose, e.point[0] - g.startPoint[0], e.point[1] - g.startPoint[1]);
    const others = drawn.home.spaces.filter((s) => s.levelId === space.levelId && s.id !== space.id);
    const result = placementSnap(
      { space, start: g.startPose, pose: raw, others, connections: home.connections },
      { radius: placementSnapRadius(e.pxPerMetre), enabled: snapOn && !e.alt, previous: g.state },
    );
    g.state = result.state;
    return { space, result };
  };
  const onGesture = (e: PlacementGesture) => {
    if (e.phase === 'cancel') {
      // Escape or a cancelled pointer: the room stays where the gesture found it, nothing is committed.
      if (gesture.current?.spaceId === e.spaceId) {
        gesture.current = null;
        stopAnalysis();
        setLive(null);
      }
      return;
    }
    if (locked) return;
    if (e.phase === 'start') {
      const space = home.spaces.find((s) => s.id === e.spaceId);
      const startPose = poseOf(e.spaceId, draft);
      if (!space || !startPose) return;
      if (blockMode) {
        // Only a member starts a block gesture (a press on an old room moves nothing); any member drags the whole block.
        const startBlock = blockPoseOfDraft(blockMembers, draft);
        if (!memberIds.has(e.spaceId) || !startBlock) return;
        gesture.current = { spaceId: e.spaceId, startPose, startPoint: e.point, state: null, moved: false, startBlock };
        onSelect(e.spaceId);
        setNotice(null);
        return;
      }
      gesture.current = { spaceId: e.spaceId, startPose, startPoint: e.point, state: null, moved: false };
      onSelect(e.spaceId);
      setActiveBodyId(null);
      setNotice(null);
      return;
    }
    const g = gesture.current;
    if (!g || g.spaceId !== e.spaceId) return;
    if (e.phase === 'end' && !e.moved) {
      gesture.current = null;
      return;
    }
    if (g.startBlock) {
      // The pointer carries the whole block by the same delta (no snapping: the door tool is the block's snap); one step per gesture.
      const poses = blockDraft(blockMembers, translateBlock(g.startBlock, e.point[0] - g.startPoint[0], e.point[1] - g.startPoint[1]));
      g.moved = true;
      if (e.phase === 'move') {
        setLive({ spaceId: g.spaceId, blockIds: memberIds, from: g.startPose, pose: poses[g.spaceId]!, moved: true, snaps: [], chips: [] });
        scheduleAnalysis({ ...draft, ...poses });
        return;
      }
      gesture.current = null;
      stopAnalysis();
      setLive(null);
      setHistory((h) => placementCommit(h, { ...h.present, ...poses }, { at: Date.now() }));
      return;
    }
    const { space, result } = poseFor(g, e);
    g.moved = true;
    if (e.phase === 'move') {
      setLive({
        spaceId: g.spaceId,
        from: g.startPose,
        pose: result.pose,
        moved: true,
        snaps: result.snaps,
        chips: chipsFromStatuses(space, result.pose, result.doors).map((c) => ({ ...c, text: doorText(c.matched, c.offsetMm) })),
      });
      scheduleAnalysis({ ...draft, [g.spaceId]: result.pose });
      return;
    }
    // end: the room lands on the last snapped pose; one history step per gesture.
    gesture.current = null;
    stopAnalysis();
    setLive(null);
    setHistory((h) => placementCommit(h, { ...h.present, [g.spaceId]: result.pose }, { at: Date.now() }));
  };

  // ---- texts -------------------------------------------------------------------------------------------------------
  const doorText = (matched: boolean, offsetMm: number) => (matched ? t('homes.placement.doorMatched') : t('homes.placement.doorOffset', { cm: Math.max(1, Math.round(offsetMm / 10)) }));
  const readout = live
    ? live.snaps
        .map((s) => (s.kind === 'door' ? t('homes.placement.readoutDoor') : s.kind === 'parallel' ? t('homes.placement.readoutParallel') : t(s.kind === 'hold' ? 'homes.placement.readoutHold' : 'homes.placement.readoutGap', { cm: Math.round((s.distance ?? 0) * 100) })))
        .join(' · ') || null
    : null;

  // Block mode has no single selected room: the block is the selection.
  const selectedSpace = selectedSpaceId && !blockMode ? home.spaces.find((s) => s.id === selectedSpaceId && s.levelId === levelId) : undefined;
  const levelSpaces = (id: string) => drawn.home.spaces.filter((s) => s.levelId === levelId && s.id !== id);
  const selectedPose = selectedSpace ? (live && live.spaceId === selectedSpace.id ? live.pose : (poseOf(selectedSpace.id, draft) ?? poseOfSpace(selectedSpace))) : null;
  const selectedChips: PlacementDoorChip[] = !selectedSpace || !selectedPose
    ? []
    : live && live.spaceId === selectedSpace.id
      ? live.chips
      : doorChips(drawn.home, selectedSpace.id, selectedPose, levelSpaces(selectedSpace.id)).map((c) => ({ ...c, text: doorText(c.matched, c.offsetMm) }));

  const manualIds = useMemo(
    () => (blockMode ? new Set<string>() : new Set([...moved.map((m) => m.spaceId), ...home.spaces.filter((s) => s.placed && s.scanPose).map((s) => s.id)])),
    [moved, home.spaces, blockMode],
  );
  const ghostId = ghostLevelId(home.levels, levelId);
  const ghost = useMemo(
    () => (ghostId ? homePlan(drawn.home, ghostId).rooms.filter((r) => r.placed && r.polygon.length >= 3).map((r) => r.polygon) : []),
    [drawn.home, ghostId],
  );
  const movingId = live ? live.spaceId : null;
  const crossingSet = useMemo(
    () => (blockMode ? blockCrossingParts(analysis.home, analysis.shared, levelId, memberIds, movingId) : crossingParts(analysis.home, analysis.shared, levelId, movingId)),
    [analysis, levelId, movingId, blockMode, memberIds],
  );
  /** Block mode: the "N bindirme, M kesişme" marks, counted only for pairs with exactly one member in the block (the live, throttled analysis). */
  const blockMarks = useMemo(
    () => (blockMode ? { overlaps: blockOverlapPairs(nestedPairs(analysis.home), memberIds).length, crossings: blockCrossings(analysis.shared ?? null, memberIds) ?? 0 } : null),
    [analysis, blockMode, memberIds],
  );
  // The (throttled) analysis is a few frames behind the pointer: the walls of the dragged room ride its transform.
  const movingCrossings = crossingSet.movingPose ? { segments: crossingSet.moving, from: crossingSet.movingPose } : null;
  const movingLayer = live && live.moved
    ? {
        spaceId: live.spaceId,
        ...(live.blockIds ? { spaceIds: live.blockIds } : {}),
        from: live.from,
        to: live.pose,
        stairIds: home.connections.filter((c) => c.kind === 'STAIR' && (live.blockIds ? live.blockIds.has(c.spaceAId) : c.spaceAId === live.spaceId)).map((c) => c.id),
      }
    : null;

  /** "6 cm sağa, 9 cm yukarı · 0,1° döndü" from rounded parts (a part that rounds to zero is left out). */
  const shiftSentence = (p: { right: number; down: number; deg: number }) => {
    const parts: string[] = [];
    if (p.right) parts.push(t(p.right > 0 ? 'homes.placement.moveRight' : 'homes.placement.moveLeft', { cm: Math.abs(p.right) }));
    if (p.down) parts.push(t(p.down > 0 ? 'homes.placement.moveDown' : 'homes.placement.moveUp', { cm: Math.abs(p.down) }));
    let text = parts.join(', ');
    if (p.deg) text += `${text ? ' · ' : ''}${t('homes.placement.turned', { deg: fmtDeg(Math.abs(p.deg)) })}`;
    return text || t('homes.placement.shiftNone');
  };
  const shiftText = (() => {
    if (!selectedSpace || !selectedPose || !selectedSpace.placed) return null;
    const p = shiftParts(shiftView(poseOfSpace(selectedSpace), selectedPose, selectedSpace.room.floorPolygon, viewAngle));
    return t('homes.placement.shiftLine', { text: shiftSentence(p) });
  })();
  const align = alignShown && alignShown.at === draft ? alignShown : null;
  const alignSummary = align ? (() => {
    const { result } = align;
    const nameOf = roomName;
    const counts = ([['crossings', 'alignCrossings'], ['flagged', 'alignFlagged'], ['overlaps', 'alignOverlaps']] as const)
      .filter(([k]) => result.before[k] > 0 || result.after[k] > 0)
      .map(([k, key]) => ({ key: k, text: t(`homes.placement.align.${key}`, { before: result.before[k], after: result.after[k] }) }));
    const lines = alignResidualLines(result.residual).map((r) => {
      const a = nameOf(r.spaceIds[0]), b = nameOf(r.spaceIds[1]);
      return { key: `${r.reason}|${r.spaceIds.join('|')}`, reason: r.reason, text: t(`homes.placement.align.${ALIGN_RESIDUAL_KEY[r.reason]}`, { a, b, ...(r.cm !== null ? { cm: r.cm } : {}) }) };
    });
    return {
      moves: result.moves.map((m) => {
        const v = alignMoveView(m, viewAngle);
        return { id: m.spaceId, text: t('homes.placement.align.moveLine', { name: nameOf(m.spaceId), text: shiftSentence(v.parts) }), big: v.big };
      }),
      fixed: result.fixedSpaceIds.map(nameOf).filter(Boolean),
      counts,
      lines,
      blocked: result.blocked.map((b) => ({ id: b.spaceId, text: t('homes.placement.align.blocked', { name: nameOf(b.spaceId) }) })),
    };
  })() : null;
  const selectedNotes = selectedSpace ? notesOf(analysis.shared, selectedSpace.id) : [];
  const selectedBodies = selectedSpace ? bodiesOf(analysis.shared, selectedSpace.id) : [];
  const canRestore = !!selectedSpace?.scanPose && !!selectedPose && placementPoseChanged(selectedSpace.scanPose, selectedPose);
  const showManual = !!selectedSpace && manualIds.has(selectedSpace.id);

  // ---- save and leave ----------------------------------------------------------------------------------------------
  const crossingsInvolvingMoved = () => {
    const ids = new Set(moved.map((m) => m.spaceId));
    return (drawn.shared?.notes ?? []).filter((n) => n.kind === 'CROSSING' && (ids.has(n.a.spaceId) || ids.has(n.b.spaceId))).length;
  };
  const farMoves = () =>
    moved
      .filter((m) => m.wasPlaced)
      .map((m) => ({ m, space: home.spaces.find((s) => s.id === m.spaceId)! }))
      .map(({ m, space }) => ({ id: m.spaceId, name: roomName(m.spaceId), metres: movedDistance(m.from, m.to, space.room.floorPolygon) }))
      .filter((f) => f.metres > FAR_MOVE_M);
  const doSaveRooms = async () => {
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      const response = await savePlacements(home.id, {
        baseUpdatedAt: home.updatedAt,
        spaces: moved.map((m) => ({ id: m.spaceId, x: m.to.x, z: m.to.z, rotationY: normaliseRotation(m.to.rotationY) })),
      });
      queryClient.setQueryData(homeKey(home.id), response);
      void queryClient.invalidateQueries({ queryKey: homesListKey });
      // A saved layout starts the next one clean: the pins and the summary of the proposal belonged to this draft.
      setPinned([]);
      setAlignShown(null);
      onClose();
    } catch (e) {
      const kind = placementErrorKind(e);
      if (kind === 'changed') {
        // The panel reconciles the draft when the fresh home arrives as the `home` prop.
        try { await refetchHome(queryClient, home.id); } catch (refetchError) { setError(refetchError); }
      } else setError(kind === 'other' || kind === 'gone' ? e : kind);
    } finally {
      setBusy(false);
    }
  };
  // ---- block mode: door tool, save -------------------------------------------------------------------------------------------
  const snapInputOf = (link: DoorLink): BlockDoorSnapInput => ({
    levels: home.levels,
    // The BASE placed rooms: the members (placed in the draft home) must not count as old rooms in the overlap ranking.
    placed: home.spaces.filter((s) => s.placed && !memberIds.has(s.id)),
    oldSpaceId: link.oldSpaceId,
    oldDoorId: link.oldDoorId,
    members: blockMembers,
    newSpaceId: link.newSpaceId,
    newDoorId: link.newDoorId,
  });
  const openingWidth = (spaceId: string, openingId: string) => {
    const room = home.spaces.find((s) => s.id === spaceId)?.room;
    return room?.openings.find((o) => o.id === openingId)?.width ?? room?.structureOpenings.find((o) => o.id === openingId)?.width ?? 0;
  };
  const toggleDoorTool = () => {
    if (locked) return;
    setSnapShown(null);
    setDoorTool(doorTool ? null : { step: 'new', newDoor: null });
  };
  const pickDoor = (spaceId: string, openingId: string) => {
    if (!doorTool || locked) return;
    if (doorTool.step === 'new') {
      setDoorTool({ step: 'old', newDoor: { spaceId, openingId } });
      return;
    }
    const n = doorTool.newDoor!;
    const link: DoorLink = { oldSpaceId: spaceId, oldDoorId: openingId, newSpaceId: n.spaceId, newDoorId: n.openingId };
    const result = blockDoorSnap(snapInputOf(link));
    const base = { widthCm: Math.round(openingWidth(spaceId, openingId) * 100), deltaCm: Math.round(Math.abs(result.widthDelta) * 100), gapCm: Math.round(result.gapAcross * 100) };
    setDoorTool(null);
    setNotice(null);
    if (result.reason === 'OK' && result.block) {
      const block = result.block;
      commitBlock(() => block, false);
      setDoorLink(link);
      setSnapShown({ ...base, reason: 'OK', candidates: [] });
    } else if (result.reason === 'AMBIGUOUS') {
      // Nothing moves until the user chooses one of the two.
      setDoorLink(link);
      setSnapShown({ ...base, reason: 'AMBIGUOUS', candidates: result.candidates });
    } else {
      setDoorLink(null);
      setSnapShown({ ...base, reason: result.reason, candidates: [] });
    }
  };
  const chooseCandidate = (candidate: BlockDoorCandidate) => {
    if (locked || !snapShown) return;
    commitBlock(() => candidate.block, false);
    setSnapShown({ ...snapShown, reason: 'OK', deltaCm: Math.round(Math.abs(candidate.widthDelta) * 100), gapCm: Math.round(candidate.gapAcross * 100), candidates: [] });
  };
  /** The door pair to link on save: only while the block still sits on it (the snap's residual and angle, not the history, decide). */
  const linkForSave = (): DoorLink | null => {
    const block = doorLink ? blockPoseOfDraft(blockMembers, draft) : null;
    const res = doorLink && block ? blockDoorResidual(snapInputOf(doorLink), block) : null;
    if (!doorLink || !res) return null;
    const meets = Math.hypot(res.along, res.across - PLACEMENT_ALIGN_BAND_MIN) <= DOOR_MATCH.tangential && Math.cos((res.angleDeg * Math.PI) / 180) >= DOOR_MATCH.parallel;
    return meets ? doorLink : null;
  };
  /** The USER door connection of a matched pair; false when the call failed (the panel then keeps "Kapıyı bağla"). */
  const createDoorLink = async (link: DoorLink): Promise<boolean> => {
    try {
      const response = await addDoorConnection(home.id, { spaceAId: link.oldSpaceId, openingAId: link.oldDoorId, spaceBId: link.newSpaceId, openingBId: link.newDoorId });
      queryClient.setQueryData(homeKey(home.id), response);
      void queryClient.invalidateQueries({ queryKey: homesListKey });
      return true;
    } catch {
      return false;
    }
  };
  const doSaveBlock = async () => {
    if (sending.current || blockGone || saved) return;
    sending.current = true;
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      const link = linkForSave();
      let response: HomeDetail;
      try {
        response = await placeCaptureBlock(home.id, blockKey!, {
          baseUpdatedAt: home.updatedAt,
          spaces: blockMembers.map((m) => {
            const pose = draft[m.id]!;
            return { id: m.id, x: pose.x, z: pose.z, rotationY: normaliseRotation(pose.rotationY) };
          }),
        });
      } catch (e) {
        const kind = blockPlacementErrorKind(e);
        if (kind === 'changed') {
          // The home or the block changed under us: reload it and say so (the notice is set here, not by the reconcile, because
          // BLOCK_CHANGED need not change `updatedAt`).
          try { await refetchHome(queryClient, home.id); } catch (refetchError) { setError(refetchError); }
          setNotice(t('homes.placement.block.changed'));
        } else setError(kind === 'other' || kind === 'gone' ? e : kind);
        return;
      }
      // The block is placed. `saved` first, so the panel never shows "block gone" for the answer it just got.
      setSaved({ link, failed: false });
      queryClient.setQueryData(homeKey(home.id), response);
      void queryClient.invalidateQueries({ queryKey: homesListKey });
      if (!link || (await createDoorLink(link))) onClose();
      else setSaved({ link, failed: true });
    } finally {
      setBusy(false);
      sending.current = false;
    }
  };
  const retryLink = async () => {
    const link = saved?.link;
    if (sending.current || !link) return;
    sending.current = true;
    setBusy(true);
    try {
      if (await createDoorLink(link)) onClose();
    } finally {
      setBusy(false);
      sending.current = false;
    }
  };
  const doSave = () => (blockMode ? doSaveBlock() : doSaveRooms());
  const saveBlock = () => {
    if (locked || blockGone || saved) return;
    if (placementStairRewrites(home.spaces, draft, home.connections).invalid.length > 0) {
      setError('stairParams');
      return;
    }
    const crossing = blockCrossings(drawn.shared ?? null, memberIds) ?? 0;
    // The overlap pairs are what "no overlap with the old rooms on save" is about: walls of a skewed block are not parallel, so
    // `sharedWalls` finds no crossing there although the rooms lie on each other.
    const overlaps = blockOverlapPairs(nestedPairs(drawn.home), memberIds).length;
    if (crossing > 0 || overlaps > 0) setDialog({ kind: 'save', crossings: crossing, overlaps, far: [] });
    else void doSave();
  };
  const save = () => {
    if (blockMode) {
      saveBlock();
      return;
    }
    if (locked || moved.length === 0) return;
    if (placementStairRewrites(home.spaces, draft, home.connections).invalid.length > 0) {
      setError('stairParams');
      return;
    }
    const crossing = crossingsInvolvingMoved();
    const far = farMoves();
    if (crossing > 0 || far.length > 0) setDialog({ kind: 'save', crossings: crossing, far });
    else void doSave();
  };
  const cancel = () => {
    if (locked) return;
    if (dirty) setDialog({ kind: 'discard' });
    else onClose();
  };

  // ---- keys --------------------------------------------------------------------------------------------------------
  const dialogOpen = dialog !== null || leaveOpen || pageGuard?.open === true;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      // Not while a dialog is open or a room is being dragged (the history must not move under the gesture).
      if (dialogOpen || gesture.current || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'z') return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      event.preventDefault();
      if (!locked) setHistory((h) => placementUndo(h));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dialogOpen, locked]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (dialogOpen || locked || gesture.current || (!selectedSpaceId && !blockMode)) return;
    const target = event.target as HTMLElement;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    // The brackets are checked before the modifier guard: on a Turkish keyboard they are typed with AltGr (Ctrl+Alt). Cmd+[ is "back".
    if ((event.key === '[' || event.key === ']') && !event.metaKey) {
      event.preventDefault();
      rotateSelected(event.key === '[' ? ROTATE_STEP : -ROTATE_STEP, true);
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === 'r') {
      event.preventDefault();
      rotateSelected(event.shiftKey ? -ROTATE_STEP : ROTATE_STEP, true);
      return;
    }
    const dir = event.key === 'ArrowLeft' ? 'left' : event.key === 'ArrowRight' ? 'right' : event.key === 'ArrowUp' ? 'up' : event.key === 'ArrowDown' ? 'down' : null;
    // The arrows nudge only from the plan (or a room on it): on the toolbar, the chips and the buttons they keep their own meaning.
    if (!dir || !target.closest('[data-plan-surface]')) return;
    event.preventDefault();
    nudgeSelected(dir, event.shiftKey ? NUDGE_SHIFT_M : NUDGE_M);
  };

  const tool = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:text-ink-300';
  const stairErrors = ['stairOverlap', 'stairParams', 'stairSolid', 'stairSolidUnresolved'];
  const errorText = typeof error === 'string' && stairErrors.includes(error) ? t(`homes.placement.errors.${error}`) : error ? toErrorText(t, error) : null;

  // Block mode: the block was placed (a door link may still be open), or it is no longer pending (placed or changed elsewhere).
  if (saved) {
    return (
      <div className="space-y-3" data-testid="home-placement">
        <section data-testid="placement-block-saved" role="status" aria-live="polite" className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm">
          <h3 className="font-semibold">{t('homes.placement.block.savedTitle')}</h3>
          {saved.failed && <Alert tone="warning"><span data-testid="placement-block-link-failed">{t('homes.placement.block.linkFailed')}</span></Alert>}
          {saved.failed && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="secondary" data-testid="placement-block-saved-close" disabled={busy} onClick={onClose}>{t('homes.placement.block.close')}</Button>
              <Button size="sm" data-testid="placement-block-link-retry" loading={busy} onClick={() => void retryLink()}>{t('homes.placement.block.linkRetry')}</Button>
            </div>
          )}
        </section>
      </div>
    );
  }
  if (blockGone) {
    return (
      <div className="space-y-3" data-testid="home-placement">
        {notice && <Alert tone="warning"><span data-testid="placement-notice">{notice}</span></Alert>}
        <section data-testid="placement-block-gone" className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm">
          <p>{t('homes.placement.block.gone')}</p>
          <div className="flex justify-end">
            <Button size="sm" variant="secondary" data-testid="placement-block-gone-close" onClick={onClose}>{t('homes.placement.block.close')}</Button>
          </div>
        </section>
      </div>
    );
  }

  const memberNames = blockMembers.map((m) => roomName(m.id)).filter(Boolean).join(', ');
  const marks = blockMarks;
  const marksText = marks && (marks.overlaps > 0 || marks.crossings > 0) ? t('homes.placement.block.marks', { overlaps: marks.overlaps, crossings: marks.crossings }) : t('homes.placement.block.marksNone');
  const snapText = snapShown
    ? snapShown.reason === 'OK'
      ? t('homes.placement.block.snap.ok', { width: snapShown.widthCm, delta: snapShown.deltaCm, gap: snapShown.gapCm })
      : snapShown.reason === 'WIDTH'
        ? t('homes.placement.block.snap.WIDTH', { delta: snapShown.deltaCm })
        : t(`homes.placement.block.snap.${snapShown.reason}`)
    : null;

  return (
    <div ref={rootRef} className="space-y-3" data-testid="home-placement" onKeyDown={onKeyDown}>
      <div className="space-y-1 rounded-xl border border-ink-200 bg-ink-50 p-3 text-sm text-ink-700">
        <p data-testid="placement-banner">{t(blockMode ? 'homes.placement.block.banner' : 'homes.placement.banner')}</p>
        <p data-testid="placement-after-note" className="text-xs text-ink-500">{t(blockMode ? 'homes.placement.block.afterNote' : 'homes.placement.afterNote')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('homes.placement.toolbar')}>
        {!blockMode && (
          <label className="inline-flex min-h-9 items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" role="switch" data-testid="placement-snap" checked={snapOn} className="size-4" onChange={(e) => setSnapOn(e.target.checked)} />
            {t('homes.placement.snap')}
          </label>
        )}
        <button type="button" className={tool} data-testid="placement-undo" disabled={!placementCanUndo(history) || locked || live !== null} onClick={undo}><Undo2 className="size-4" aria-hidden />{t('homes.placement.undo')}</button>
        <button type="button" className={tool} data-testid="placement-rotate-left" disabled={(!selectedSpace && !blockMode) || locked} aria-label={t('homes.placement.rotateLeft')} title="[" onClick={() => rotateSelected(ROTATE_STEP, true)}><RotateCcw className="size-4" aria-hidden />1°</button>
        <button type="button" className={tool} data-testid="placement-rotate-right" disabled={(!selectedSpace && !blockMode) || locked} aria-label={t('homes.placement.rotateRight')} title="]" onClick={() => rotateSelected(-ROTATE_STEP, true)}><RotateCw className="size-4" aria-hidden />1°</button>
        <button type="button" className={tool} data-testid="placement-align" disabled={locked || live !== null} title={t(blockMode ? 'homes.placement.align.blockButtonTitle' : 'homes.placement.align.buttonTitle')} onClick={() => (blockMode ? runBlockAlign() : runAlign('level'))}><WandSparkles className="size-4" aria-hidden />{t('homes.placement.align.button')}</button>
        {blockMode && <button type="button" className={cn(tool, doorTool && 'border-emerald-600 bg-emerald-50')} data-testid="placement-block-door" aria-pressed={doorTool !== null} disabled={locked || live !== null} onClick={toggleDoorTool}><DoorOpen className="size-4" aria-hidden />{t('homes.placement.block.doorTool')}</button>}
        {!blockMode && levelsWithRooms >= 2 && <button type="button" className={tool} data-testid="placement-align-all" disabled={locked || live !== null} aria-label={t('homes.placement.align.buttonAllLabel')} title={t('homes.placement.align.buttonAllLabel')} onClick={() => runAlign('home')}>{t('homes.placement.align.buttonAll')}</button>}
        <button type="button" className={tool} data-testid="placement-advanced" aria-expanded={advanced} disabled={!selectedSpace && !blockMode} onClick={() => setAdvanced((v) => !v)}>{t('homes.placement.advanced')}</button>
        {canRestore && <button type="button" className={tool} data-testid="placement-restore-scan" disabled={locked} onClick={() => selectedSpace?.scanPose && applyTo(selectedSpace.id, () => ({ ...selectedSpace.scanPose! }), false)}><LocateFixed className="size-4" aria-hidden />{t('homes.placement.restoreScan')}</button>}
      </div>
      {advanced && (selectedSpace || blockMode) && (
        <div className="flex flex-wrap items-center gap-2" data-testid="placement-advanced-panel">
          <button type="button" className={tool} data-testid="placement-turn-left90" disabled={locked} onClick={() => setDialog({ kind: 'turn', dir: 1 })}><RotateCcw className="size-4" aria-hidden />{t('homes.placement.turnLeft90')}</button>
          <button type="button" className={tool} data-testid="placement-turn-right90" disabled={locked} onClick={() => setDialog({ kind: 'turn', dir: -1 })}><RotateCw className="size-4" aria-hidden />{t('homes.placement.turnRight90')}</button>
        </div>
      )}

      {computing && <p data-testid="placement-align-computing" role="status" aria-live="polite" className="text-sm text-ink-700">{t('homes.placement.align.computing')}</p>}
      {notice && <Alert tone="warning"><span data-testid="placement-notice">{notice}</span></Alert>}
      {errorText && <Alert tone="danger"><span data-testid="placement-error">{errorText}</span></Alert>}

      {align && alignSummary && (
        <section data-testid="placement-align-summary" role="status" aria-live="polite" className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm">
          {align.result.moves.length === 0 ? (
            <p data-testid="placement-align-none" className="font-medium text-ink-950">{t(`homes.placement.align.${align.noneKey ?? 'none'}`)}</p>
          ) : (
            <>
              <h3 className="font-semibold">{t('homes.placement.align.title', { scope: t(align.scope === 'home' ? 'homes.placement.align.scopeHome' : align.scope === 'block' ? 'homes.placement.align.scopeBlock' : 'homes.placement.align.scopeLevel') })}</h3>
              <p className="text-xs text-ink-500">{t('homes.placement.align.notSaved')}</p>
              <ul className="space-y-1" data-testid="placement-align-moves">
                {alignSummary.moves.map((m) => (
                  <li key={m.id} data-testid={`placement-align-move-${m.id}`} className="text-ink-700">
                    {m.text}
                    {m.big && <span data-testid={`placement-align-big-${m.id}`} className="ml-2 font-medium text-warning-700">{t('homes.placement.align.big')}</span>}
                  </li>
                ))}
              </ul>
              {alignSummary.fixed.length > 0 && <p data-testid="placement-align-fixed" className="text-ink-700">{t('homes.placement.align.fixed', { names: alignSummary.fixed.join(', ') })}</p>}
              {alignSummary.counts.length > 0 && (
                <ul data-testid="placement-align-counts" className="space-y-0.5 text-ink-700">
                  {alignSummary.counts.map((c) => <li key={c.key} data-testid={`placement-align-count-${c.key}`}>{c.text}</li>)}
                </ul>
              )}
            </>
          )}
          {(alignSummary.lines.length > 0 || alignSummary.blocked.length > 0) && (
            <ul data-testid="placement-align-residual" className="space-y-0.5 text-warning-700">
              {alignSummary.lines.map((l) => <li key={l.key} data-testid={`placement-align-residual-${l.reason}`}>{l.text}</li>)}
              {alignSummary.blocked.map((b) => <li key={b.id} data-testid="placement-align-blocked">{b.text}</li>)}
            </ul>
          )}
        </section>
      )}

      <HomePlanSvg
        home={drawn.home}
        levelId={levelId}
        selectedSpaceId={blockMode ? null : selectedSpaceId}
        key={levelId}
        onSelect={(id) => {
          // Block mode: only the block's own rooms can be pressed; an old room is no selection.
          if (blockMode && !memberIds.has(id)) return;
          onSelect(id);
          setActiveBodyId(null);
        }}
        viewAngle={viewAngle}
        {...(fitExtent ? { fitExtent } : {})}
        placement={{
          plan: drawnPlan,
          shared: drawn.shared,
          onGesture,
          moving: movingLayer,
          snapLines: live?.snaps ?? [],
          crossings: crossingSet.fixed,
          movingCrossings,
          doorChips: selectedChips,
          ghost,
          activeBodyId,
          manualIds,
          manualText: t('homes.placement.manual'),
          readout,
          ...(blockMode
            ? {
                highlightIds: memberIds,
                ...(doorTool
                  ? {
                      doorPick: {
                        picked: doorTool.newDoor,
                        // A door of a block room first; then a door of an old room: a PLACED room that is not a member (the rooms of
                        // another pending block are no anchors).
                        eligible: (d: { spaceId: string; type: string }) =>
                          d.type !== 'WINDOW' && (doorTool.step === 'new' ? memberIds.has(d.spaceId) : !memberIds.has(d.spaceId) && home.spaces.some((s) => s.id === d.spaceId && s.placed)),
                        onPick: pickDoor,
                      },
                    }
                  : {}),
              }
            : {}),
        }}
      />
      <p className="text-xs text-ink-500">{t(blockMode ? 'homes.placement.block.hint' : 'homes.placement.hint')}</p>

      {blockMode && (
        <section data-testid="placement-block" aria-live="polite" aria-busy={live !== null} aria-label={t('homes.placement.block.label')} className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm">
          <h3 className="font-semibold">{t('homes.placement.block.title', { count: blockMembers.length })}</h3>
          {memberNames && <p data-testid="placement-block-names" className="text-ink-700">{memberNames}</p>}
          <p data-testid="placement-block-marks" className={cn(marks && (marks.overlaps > 0 || marks.crossings > 0) ? 'text-danger-700' : 'text-ink-700')}>{marksText}</p>
          {doorTool && <p data-testid="placement-block-door-hint" role="status" className="text-ink-700">{t(doorTool.step === 'new' ? 'homes.placement.block.doorHintNew' : 'homes.placement.block.doorHintOld')}</p>}
          {snapText && <p data-testid="placement-block-snap-result" role="status" className={snapShown?.reason === 'OK' ? 'text-ink-700' : 'text-warning-700'}>{snapText}</p>}
          {snapShown && snapShown.candidates.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('homes.placement.block.candidates')}>
              {snapShown.candidates.map((c, i) => (
                <button key={i} type="button" className={tool} data-testid={`placement-block-candidate-${i}`} disabled={locked} onClick={() => chooseCandidate(c)}>
                  {t('homes.placement.block.candidate', { n: i + 1, area: fmtDeg(Math.round(c.overlap * 10) / 10) })}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {selectedSpace && selectedPose && (
        <section data-testid="placement-selected" aria-live="polite" aria-busy={live !== null} aria-label={t('homes.placement.selectedLabel', { name: roomName(selectedSpace.id) })} className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm">
          <h3 className="font-semibold">{roomName(selectedSpace.id)}</h3>
          {shiftText && <p data-testid="placement-shift" className="text-ink-700">{shiftText}</p>}
          {selectedChips.length > 0 && <p data-testid="placement-doors" className="text-ink-700">{selectedChips.map((c) => c.text).join(' · ')}</p>}
          <button type="button" className={cn(tool, pinned.includes(selectedSpace.id) && 'border-emerald-600 bg-emerald-50')} data-testid="placement-pin" aria-pressed={pinned.includes(selectedSpace.id)} disabled={locked} onClick={() => togglePin(selectedSpace.id)}><Pin className="size-4" aria-hidden />{t('homes.placement.align.pin')}</button>
          {pinned.includes(selectedSpace.id) && <p data-testid="placement-pinned-note" className="text-ink-700">{t('homes.placement.align.pinNote')}</p>}
          {showManual && <p data-testid="placement-manual" className="text-ink-700">{t('homes.placement.manual')}. {t('homes.placement.rescanNote')}</p>}
          {selectedNotes.map((n, i) => {
            const other = roomName(otherOf(n, selectedSpace.id));
            const text = n.kind === 'CROSSING'
              ? (n.distance < 0 ? t('homes.placement.crossing', { cm: Math.max(1, Math.round(-n.distance * 100)) }) : t('homes.placement.touching', { cm: Math.round(n.distance * 100) }))
              : t('homes.placement.thickGap', { cm: Math.round(n.distance * 100) });
            return <p key={`${n.kind}${i}`} data-testid={n.kind === 'CROSSING' ? 'placement-crossing' : 'placement-thick'} className={n.kind === 'CROSSING' ? 'text-danger-700' : 'text-warning-700'}>{other ? `${other}: ` : ''}{text}</p>;
          })}
          {selectedBodies.length > 0 && (
            <ul className="space-y-2" data-testid="placement-walls">
              {selectedBodies.map((b) => {
                const active = b.id === activeBodyId;
                const cm = Math.round(b.thickness * 100);
                return (
                  <li key={b.id} data-testid={`placement-wall-${b.id}`} className="space-y-1">
                    <button type="button" aria-pressed={active} className={cn(tool, 'h-auto min-h-9 py-1 text-left', active && 'border-copper-600 bg-copper-100')} onClick={() => setActiveBodyId(active ? null : b.id)}>
                      {t('homes.placement.wallRow', { name: roomName(otherOf(b, selectedSpace.id)) })}
                    </button>
                    <p className="text-ink-700">{t('homes.placement.sharedWall', { cm })}</p>
                    {b.loadBearingNote && <p className="text-warning-700">{t('homes.placement.loadBearing')}</p>}
                    {active && (
                      <div role="group" aria-label={t('homes.placement.thicknessLabel')} className="flex flex-wrap gap-2" data-testid="placement-thickness">
                        {THICKNESS_CHIPS.map((chip) => {
                          const value = Math.round(chip * 100);
                          return (
                            <button key={value} type="button" aria-pressed={cm === value} data-testid={`placement-thickness-${value}`} disabled={locked} className={cn(tool, cm === value && 'border-emerald-600 bg-emerald-50')}
                              onClick={() => {
                                const move = thicknessMove(b, selectedSpace.id, chip);
                                if (move) applyTo(selectedSpace.id, (pose) => translatePose(pose, move[0], move[1]), false);
                              }}>
                              {t('homes.placement.thicknessChip', { cm: value })}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      <p data-testid="placement-footer" className="text-xs text-ink-500">{t('homes.placement.footer')}</p>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="secondary" data-testid="placement-cancel" disabled={locked} onClick={cancel}>{t('homes.placement.cancel')}</Button>
        <Button size="sm" data-testid="placement-save" loading={busy} disabled={blockMode ? locked : !dirty || locked} onClick={save}>{t('homes.placement.save')}</Button>
      </div>

      {!pageGuard && <PageLeaveGuard placementDirty={dirty} exteriorDirty={false} onOpenChange={setLeaveOpen} />}
      {dialog?.kind === 'discard' && (
        <PlacementConfirm title={t('homes.placement.discardTitle')} confirm={t('homes.placement.discardConfirm')} cancel={t('homes.placement.keepEditing')} tone="danger" onCancel={() => setDialog(null)} onConfirm={() => { setDialog(null); onClose(); }}>
          <p>{t('homes.placement.discardBody')}</p>
        </PlacementConfirm>
      )}
      {dialog?.kind === 'turn' && (
        <PlacementConfirm title={t('homes.placement.turnTitle')} confirm={t('homes.placement.turnConfirm')} cancel={t('homes.placement.keepEditing')} onCancel={() => setDialog(null)}
          onConfirm={() => { const dir = dialog.dir; setDialog(null); rotateSelected(dir * QUARTER, false); }}>
          <p>{t('homes.placement.turnBody')}</p>
        </PlacementConfirm>
      )}
      {dialog?.kind === 'save' && (
        <PlacementConfirm
          title={dialog.crossings + (dialog.overlaps ?? 0) > 0 ? t('homes.placement.saveWarnTitle', { count: dialog.crossings + (dialog.overlaps ?? 0) }) : t('homes.placement.farTitle')}
          confirm={t('homes.placement.saveAnyway')}
          cancel={t('homes.placement.keepEditing')}
          onCancel={() => setDialog(null)}
          onConfirm={() => void doSave()}
        >
          {dialog.crossings > 0 && <p>{t('homes.placement.saveWarnBody')}</p>}
          {(dialog.overlaps ?? 0) > 0 && <p data-testid="placement-block-save-overlap">{t('homes.placement.block.saveOverlap', { count: dialog.overlaps })}</p>}
          {dialog.far.map((f) => <p key={f.id} data-testid="placement-far">{t('homes.placement.farMove', { name: f.name, m: fmtDeg(Math.round(f.metres * 10) / 10) })}</p>)}
        </PlacementConfirm>
      )}
    </div>
  );
}
