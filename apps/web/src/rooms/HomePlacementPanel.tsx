import { useQueryClient } from '@tanstack/react-query';
import { LocateFixed, Pin, RotateCcw, RotateCw, Undo2, WandSparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import {
  createPlacementHistory,
  homePlan,
  nudgeFor,
  placementCanUndo,
  placementCommit,
  placementMoved,
  placementPivot,
  placementPoseChanged,
  placementSnap,
  placementSnapRadius,
  placementStairRewrites,
  placementToHome,
  placementUndo,
  proposeAlignment,
  rotateAbout,
  translatePose,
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
import { homeKey, homesListKey, placementErrorKind, refetchHome, savePlacements, type HomeDetail, type HomeSpaceView } from './homes.api';
import {
  ALIGN_RESIDUAL_KEY,
  alignMoveView,
  alignResidualLines,
  analysePlacement,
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

type Dialog =
  | { kind: 'discard' }
  | { kind: 'turn'; dir: 1 | -1 }
  | { kind: 'save'; crossings: number; far: { id: string; name: string; metres: number }[] };

/** The last "Kaymalari duzelt" answer; it is shown only while the draft is still the one it produced (`at`), any later edit or undo hides it. */
interface AlignShown {
  at: PlacementDraft;
  scope: 'level' | 'home';
  result: PlacementAlignResult;
}

interface LiveState {
  spaceId: string;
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

export function HomePlacementPanel({ home, levelId, viewAngle, selectedSpaceId, onSelect, onClose, onDirtyChange }: {
  home: HomeDetail;
  levelId: string;
  viewAngle: number;
  selectedSpaceId: string | null;
  onSelect: (spaceId: string | null) => void;
  /** Leave the mode (after a save, or a confirmed cancel). */
  onClose: () => void;
  /** Tells the page when the draft has changes (it then guards the view tabs). */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [history, setHistory] = useState<PlacementHistory>(() => createPlacementHistory({}, home.spaces));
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
  /** What the pending proposal must still find unchanged when it runs. */
  const latest = useRef({ home, history, pinned, levelId });
  useEffect(() => { latest.current = { home, history, pinned, levelId }; });
  const locked = busy || computing;
  const [throttled, setThrottled] = useState<PlacementDraft | null>(null);
  const gesture = useRef<{ spaceId: string; startPose: PlacementPose; startPoint: Vec2; state: PlacementSnapState | null; moved: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraft = useRef<PlacementDraft | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // The base changed under the draft (a 409 refetch, a rename): keep the poses whose base transform is unchanged and say so.
  if (seen !== home) {
    setSeen(home);
    if (seen.updatedAt !== home.updatedAt) {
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
  const dirty = moved.length > 0;
  // In-app navigation away from the page with an unsaved layout asks first (a reload or tab close is guarded below).
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { onDirtyChange?.(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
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
  const rotateSelected = (delta: number, nudge: boolean) => {
    if (selectedSpaceId) applyTo(selectedSpaceId, (pose, space) => rotateAbout(pose, pivotOf(space, pose), delta), nudge);
  };
  const nudgeSelected = (dir: 'left' | 'right' | 'up' | 'down', step: number) => {
    if (!selectedSpaceId) return;
    const n = nudgeFor(dir, 'plan', null, step, viewAngle);
    applyTo(selectedSpaceId, (pose) => translatePose(pose, n.dx, n.dz), true);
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

  const selectedSpace = selectedSpaceId ? home.spaces.find((s) => s.id === selectedSpaceId && s.levelId === levelId) : undefined;
  const levelSpaces = (id: string) => drawn.home.spaces.filter((s) => s.levelId === levelId && s.id !== id);
  const selectedPose = selectedSpace ? (live && live.spaceId === selectedSpace.id ? live.pose : (poseOf(selectedSpace.id, draft) ?? poseOfSpace(selectedSpace))) : null;
  const selectedChips: PlacementDoorChip[] = !selectedSpace || !selectedPose
    ? []
    : live && live.spaceId === selectedSpace.id
      ? live.chips
      : doorChips(drawn.home, selectedSpace.id, selectedPose, levelSpaces(selectedSpace.id)).map((c) => ({ ...c, text: doorText(c.matched, c.offsetMm) }));

  const manualIds = useMemo(() => new Set([...moved.map((m) => m.spaceId), ...home.spaces.filter((s) => s.placed && s.scanPose).map((s) => s.id)]), [moved, home.spaces]);
  const ghostId = ghostLevelId(home.levels, levelId);
  const ghost = useMemo(
    () => (ghostId ? homePlan(drawn.home, ghostId).rooms.filter((r) => r.placed && r.polygon.length >= 3).map((r) => r.polygon) : []),
    [drawn.home, ghostId],
  );
  const movingId = live ? live.spaceId : null;
  const crossingSet = useMemo(() => crossingParts(analysis.home, analysis.shared, levelId, movingId), [analysis, levelId, movingId]);
  // The (throttled) analysis is a few frames behind the pointer: the walls of the dragged room ride its transform.
  const movingCrossings = crossingSet.movingPose ? { segments: crossingSet.moving, from: crossingSet.movingPose } : null;
  const movingLayer = live && live.moved
    ? {
        spaceId: live.spaceId,
        from: live.from,
        to: live.pose,
        stairIds: home.connections.filter((c) => c.kind === 'STAIR' && c.spaceAId === live.spaceId).map((c) => c.id),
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
  const doSave = async () => {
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
  const save = () => {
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
  const dialogOpen = dialog !== null || blocker.state === 'blocked';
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
    if (dialogOpen || locked || gesture.current || !selectedSpaceId) return;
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

  return (
    <div ref={rootRef} className="space-y-3" data-testid="home-placement" onKeyDown={onKeyDown}>
      <div className="space-y-1 rounded-xl border border-ink-200 bg-ink-50 p-3 text-sm text-ink-700">
        <p data-testid="placement-banner">{t('homes.placement.banner')}</p>
        <p data-testid="placement-after-note" className="text-xs text-ink-500">{t('homes.placement.afterNote')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('homes.placement.toolbar')}>
        <label className="inline-flex min-h-9 items-center gap-2 text-sm text-ink-700">
          <input type="checkbox" role="switch" data-testid="placement-snap" checked={snapOn} className="size-4" onChange={(e) => setSnapOn(e.target.checked)} />
          {t('homes.placement.snap')}
        </label>
        <button type="button" className={tool} data-testid="placement-undo" disabled={!placementCanUndo(history) || locked || live !== null} onClick={undo}><Undo2 className="size-4" aria-hidden />{t('homes.placement.undo')}</button>
        <button type="button" className={tool} data-testid="placement-rotate-left" disabled={!selectedSpace || locked} aria-label={t('homes.placement.rotateLeft')} title="[" onClick={() => rotateSelected(ROTATE_STEP, true)}><RotateCcw className="size-4" aria-hidden />1°</button>
        <button type="button" className={tool} data-testid="placement-rotate-right" disabled={!selectedSpace || locked} aria-label={t('homes.placement.rotateRight')} title="]" onClick={() => rotateSelected(-ROTATE_STEP, true)}><RotateCw className="size-4" aria-hidden />1°</button>
        <button type="button" className={tool} data-testid="placement-align" disabled={locked || live !== null} title={t('homes.placement.align.buttonTitle')} onClick={() => runAlign('level')}><WandSparkles className="size-4" aria-hidden />{t('homes.placement.align.button')}</button>
        {levelsWithRooms >= 2 && <button type="button" className={tool} data-testid="placement-align-all" disabled={locked || live !== null} aria-label={t('homes.placement.align.buttonAllLabel')} title={t('homes.placement.align.buttonAllLabel')} onClick={() => runAlign('home')}>{t('homes.placement.align.buttonAll')}</button>}
        <button type="button" className={tool} data-testid="placement-advanced" aria-expanded={advanced} disabled={!selectedSpace} onClick={() => setAdvanced((v) => !v)}>{t('homes.placement.advanced')}</button>
        {canRestore && <button type="button" className={tool} data-testid="placement-restore-scan" disabled={locked} onClick={() => selectedSpace?.scanPose && applyTo(selectedSpace.id, () => ({ ...selectedSpace.scanPose! }), false)}><LocateFixed className="size-4" aria-hidden />{t('homes.placement.restoreScan')}</button>}
      </div>
      {advanced && selectedSpace && (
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
            <p data-testid="placement-align-none" className="font-medium text-ink-950">{t('homes.placement.align.none')}</p>
          ) : (
            <>
              <h3 className="font-semibold">{t('homes.placement.align.title', { scope: t(align.scope === 'home' ? 'homes.placement.align.scopeHome' : 'homes.placement.align.scopeLevel') })}</h3>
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
        selectedSpaceId={selectedSpaceId}
        key={levelId}
        onSelect={(id) => { onSelect(id); setActiveBodyId(null); }}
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
        }}
      />
      <p className="text-xs text-ink-500">{t('homes.placement.hint')}</p>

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
        <Button size="sm" data-testid="placement-save" loading={busy} disabled={!dirty || locked} onClick={save}>{t('homes.placement.save')}</Button>
      </div>

      {blocker.state === 'blocked' && (
        <PlacementConfirm title={t('homes.placement.discardTitle')} confirm={t('homes.placement.discardConfirm')} cancel={t('homes.placement.keepEditing')} tone="danger" onCancel={() => blocker.reset()} onConfirm={() => blocker.proceed()}>
          <p>{t('homes.placement.discardBody')}</p>
        </PlacementConfirm>
      )}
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
          title={dialog.crossings > 0 ? t('homes.placement.saveWarnTitle', { count: dialog.crossings }) : t('homes.placement.farTitle')}
          confirm={t('homes.placement.saveAnyway')}
          cancel={t('homes.placement.keepEditing')}
          onCancel={() => setDialog(null)}
          onConfirm={() => void doSave()}
        >
          {dialog.crossings > 0 && <p>{t('homes.placement.saveWarnBody')}</p>}
          {dialog.far.map((f) => <p key={f.id} data-testid="placement-far">{t('homes.placement.farMove', { name: f.name, m: fmtDeg(Math.round(f.metres * 10) / 10) })}</p>)}
        </PlacementConfirm>
      )}
    </div>
  );
}
