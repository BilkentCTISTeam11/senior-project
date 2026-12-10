import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FlipHorizontal2, Plus, RotateCw, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  createStairEditorState,
  defaultPlanLevel,
  defaultStairSpaces,
  homeStairs,
  homeViewAngle,
  levelFloorReference,
  spaceFocus,
  stairEditorCanUndo,
  stairEditorCompliance,
  stairEditorDirty,
  stairEditorDuplicatePair,
  stairEditorPlacement,
  stairEditorReadOnly,
  stairEditorReducer,
  stairEditorRise,
  stairEditorSavePayload,
  stairEditorOnlySolidConflicts,
  stairEditorSolidConflictList,
  nestedPairs,
  stairEditorStepsSum,
  nudgeFor, stairEditorV2View,
  stairEditorValidation,
  stairEditorCanUseAutoWall,
  stairEditorWarnings,
  stairFocus,
  stairFootprintCentre,
  stairRoomEligible,
  stairSpaceFloorY,
  stairEditorHasScan,
  stairScanPreview,
  stairScanEstimatedTread,
  stairScanNotes,
  STAIR_SCAN_RISE_MISMATCH_NOTE,
  type StairEditorAction,
  type PlanBounds,
  type StairEditorState,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { TabPanel, Tabs } from '../components/ui/Tabs';
import { cn } from '../lib/cn';
import { useHoldRepeat } from '../lib/useHoldRepeat';
import { DollhouseBoundary } from './DollhouseBoundary';
import { HomePlanSvg } from './HomePlanSvg';
import { adj, cardOf, cm, entryOf, Radios, Stepper } from './stairEditor/controls';
import { GozSection } from './stairEditor/GozSection';
import { useEditorStore } from '../editor/editor.store';
import { KorkulukSection } from './stairEditor/KorkulukSection';
import { MerdivenSection } from './stairEditor/MerdivenSection';
import { SpiralSection } from './stairEditor/SpiralSection';
import { isEstimatedStair } from './StairsCard';
import { PresetsRow } from './stairEditor/PresetsRow';
import { YonetmelikSection } from './stairEditor/YonetmelikSection';
import { editorFitExtent, stairFootprintOn } from './stairEditor/fitExtent';
import { addStair, deleteStair, mapStairError, updateSpace, updateStair, type HomeDetail, type HomeSpaceView, type StairErrorKind } from './homes.api';

const HomeDollhouse = lazy(() => import('./HomeDollhouse'));

/**
 * P3-6c c3: the web stair editor — a modal panel over the home page. All state and rules live in the shared
 * `stairEditorReducer`; this file is the form, the placement plan and the save / delete / discard flow.
 */
export type StairEditorCloseReason = 'saved' | 'deleted' | 'gone' | 'homeGone' | 'cancelled';

const STEP = { width: 0.05, riser: 1, tread: 0.01, split: 1, landing: 0.05 };
const NUDGE = 0.1;
const COLLAPSED_ROWS = 6;
const DRAFT_DEBOUNCE_MS = 150;
const noop = () => {};
const VIEWS = 'stair-view';
const DRAFT_ID = 'stair-draft';

const usable = (s: HomeSpaceView) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3;

/** A number input in centimetres that commits on blur or Enter (typing "1" on the way to "17" must not clamp). */
function CmInput({ label, value, optional, testId, onCommit }: { label: string; value: number | undefined; optional?: boolean; testId: string; onCommit: (metres: number | null) => void }) {
  const shown = value === undefined ? '' : String(cm(value));
  const commit = (el: HTMLInputElement) => {
    const raw = el.value.trim();
    if (raw === shown) { el.value = shown; return; } // unchanged: nothing to commit
    if (raw === '') { if (optional) onCommit(null); el.value = shown; return; }
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) onCommit(n / 100);
    el.value = shown; // a clamp back to the old value keeps the key, so the text is reset here; a new value remounts via the key
  };
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs text-ink-700">
      {label}
      <input
        key={shown}
        data-testid={testId}
        type="text"
        inputMode="decimal"
        defaultValue={shown}
        className="h-10 w-full rounded-lg border border-ink-200 bg-white px-2 text-sm text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        onBlur={(e) => commit(e.currentTarget)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget); } }}
      />
    </label>
  );
}

export function StairEditorPanel({ home, connectionId, onClose }: {
  home: HomeDetail;
  /** The STAIR connection to edit; null for a new stair. */
  connectionId: string | null;
  onClose: (reason: StairEditorCloseReason) => void;
}) {
  // CV3-11 §4.7: step lights are set in the design editor; the pointer shows once a design of this session has them switched on.
  const lightLines = useEditorStore((s) => s.lightLinesEnabled);
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const connection = connectionId ? home.connections.find((c) => c.id === connectionId) : undefined;
  const [state, dispatch] = useReducer(
    (s: StairEditorState, a: StairEditorAction) => stairEditorReducer(s, a, home),
    undefined,
    () => {
      if (connection) return createStairEditorState(home, { connection });
      return createStairEditorState(home, defaultStairSpaces(home));
    },
  );
  const [initial] = useState(() => JSON.stringify([state.draft, state.lowerSpaceId, state.upperSpaceId]));
  const touched = JSON.stringify([state.draft, state.lowerSpaceId, state.upperSpaceId]) !== initial;
  const [showUpper, setShowUpper] = useState(false);
  const [view, setView] = useState<'plan' | '3d'>('plan');
  const [rev, setRev] = useState(0);
  const [announce, setAnnounceText] = useState({ n: 0, text: '' });
  const setAnnounce = (text: string) => setAnnounceText((a) => ({ n: a.n + 1, text }));
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<'discard' | 'delete' | 'align' | 'hall' | 'solid' | null>(null);
  /** The space the "Zemine hizala" confirm is about. */
  const [align, setAlign] = useState<string | null>(null);
  /** P3-6k: the space the "Merdiven odası yap" confirm is about. */
  const [hall, setHall] = useState<string | null>(null);
  /** The 3B level chip: 'all' or a level id (the default is the lower level, drawn alone). */
  const [chip, setChip] = useState<string>(() => home.spaces.find((sp) => sp.id === state.lowerSpaceId)?.levelId ?? 'all');
  /** The stair's centre minus the pointer at the moment a plan drag started (the stair does not jump to the finger). */
  const grabOffset = useRef<Vec2>([0, 0]);
  const [error, setError] = useState<StairErrorKind | null>(null);
  const [busy, setBusy] = useState(false);
  /** The compliance context's lift toggle (P3-6e R6): editor-only, never stored. */
  const [hasLift, setHasLift] = useState(false);
  /** `home.updatedAt` at the moment of a 409: Save stays off until the refetch brings a newer one. */
  const [conflictBase, setConflictBase] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const confirmBoxRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  // Focus moves into the dialog and returns to the opener when it closes.
  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleRef.current?.focus();
    return () => { if (opener.current?.isConnected) opener.current.focus(); };
  }, []);
  useEffect(() => { if (confirm) confirmRef.current?.focus(); }, [confirm]);

  const d = state.draft;
  const rise = stairEditorRise(state, home);
  const validation = useMemo(() => stairEditorValidation(state, home), [state, home]);
  const warnings = useMemo(() => stairEditorWarnings(state, home), [state, home]);
  const placement = useMemo(() => stairEditorPlacement(state, home), [state, home]);
  // P3-6l: the lower room's scanned stair boxes suggest a stair; computed for the two rooms only (the reducer keeps the draft's style).
  const hasScan = !stairEditorReadOnly(state) && stairEditorHasScan(state, home);
  // Read with the draft's riser count (the reading keeps it): the button and the notes then say what the press will do.
  const scanRisers = state.draft.riserCount;
  const scan = useMemo(() => (hasScan ? stairScanPreview(home, state.lowerSpaceId, state.upperSpaceId, scanRisers) : null), [hasScan, home, state.lowerSpaceId, state.upperSpaceId, scanRisers]);
  const scanNotes = scan
    ? stairScanNotes(scan).filter((r) => r.code !== 'TREAD_ESTIMATED' || !scan.homeParams).map((r) => t(`homes.stairs.editor.scan.reason.${r.code}`, { value: r.value, cm: Math.round(Math.abs(r.value ?? 0) * 100), pct: Math.round((r.value ?? 0) * 100) })).join('; ')
    : '';
  // The suggestion's tread depth was guessed, not measured (a winder turn in a short hall): its own warning line, and the reason list leaves it out.
  const scanTread = scan ? stairScanEstimatedTread(scan) : null;
  const duplicate = stairEditorDuplicatePair(state, home);
  const stepsSum = stairEditorStepsSum(state, home);
  const readOnly = stairEditorReadOnly(state);
  // A scan-seeded stair (CAPTURE with measurements) can be saved as it is: the PATCH turns it into the user's own (source USER).
  // The engine's payload is null while nothing changed, so the unedited estimate builds its own (same params, same spaces).
  const estimated = !!connection && isEstimatedStair(connection) && !readOnly;
  const dirty = stairEditorDirty(state) || estimated;
  const payload = stairEditorSavePayload(state, home)
    ?? (estimated && state.lowerSpaceId && state.upperSpaceId && stairEditorValidation(state, home).ok
      ? { params: state.draft, spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId }
      : null);
  // P3-6n: when the ONLY blocking issues are solid conflicts, Kaydet turns into "N çakışma var, yine de kaydet" (a confirm, then the flag).
  const solidOnly = !readOnly && stairEditorOnlySolidConflicts(state, home);
  const ackPayload = solidOnly ? stairEditorSavePayload(state, home, { acknowledgeConflicts: true }) : null;
  const solidList = useMemo(() => (solidOnly ? stairEditorSolidConflictList(state, home) : []), [solidOnly, state, home]);
  const v2 = useMemo(() => stairEditorV2View(state), [state]);
  const compliance = useMemo(() => stairEditorCompliance(state, home, { hasLift }), [state, home, hasLift]);
  const conflicted = conflictBase !== null && conflictBase === home.updatedAt;

  // The page's home with this stair replaced by the draft, so the plan draws what the form says.
  const draftHome = useMemo<HomeDetail>(() => {
    // A cleared space means no stair to preview (an edited stair's stored drawing is hidden too).
    if (!state.lowerSpaceId || !state.upperSpaceId) return connectionId ? { ...home, connections: home.connections.filter((c) => c.id !== connectionId) } : home;
    const row = {
      id: connectionId ?? DRAFT_ID, kind: 'STAIR', openingAId: null, openingBId: null,
      params: d as unknown as Record<string, unknown>, source: 'USER', spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId, stale: false,
    };
    const connections = connectionId && connection ? home.connections.map((c) => (c.id === connectionId ? row : c)) : [...home.connections, row];
    return { ...home, connections };
  }, [home, d, state.lowerSpaceId, state.upperSpaceId, connectionId, connection]);

  // P3-6n: rooms scanned inside each other, by space id -> the other room's id (the stair editor names it next to a solid conflict).
  const nestedWith = useMemo(() => {
    const m = new Map<string, string>();
    for (const pair of nestedPairs(draftHome)) { m.set(pair.aId, pair.bId); m.set(pair.bId, pair.aId); }
    return m;
  }, [draftHome]);
  const nestedLine = (spaceId: string | null | undefined) => {
    const other = spaceId ? nestedWith.get(spaceId) : undefined;
    return other ? t('homes.stairs.editor.nestedWith', { other: spaceName(other) }) : null;
  };

  // P3-6g G1: the 3B preview follows the draft; the revision bumps 150 ms after the last change (trailing), only while 3B is open.
  const seenDraft = useRef(draftHome);
  const latestHome = useRef(draftHome);
  useEffect(() => { latestHome.current = draftHome; });
  // While the stair is dragged in 3B the preview follows at most every 150 ms (leading timer kept) instead of waiting for the pointer to rest.
  const dragging3d = useRef(false);
  const dragTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (dragTimer.current !== null) clearTimeout(dragTimer.current); }, []);
  useEffect(() => {
    if (view !== '3d' || seenDraft.current === draftHome) { if (view !== '3d') seenDraft.current = draftHome; return; }
    if (dragging3d.current) {
      if (dragTimer.current === null) dragTimer.current = setTimeout(() => { dragTimer.current = null; seenDraft.current = latestHome.current; setRev((r) => r + 1); }, DRAFT_DEBOUNCE_MS);
      return;
    }
    const timer = setTimeout(() => { seenDraft.current = draftHome; setRev((r) => r + 1); }, DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftHome, view]);
  const spaceById = (id: string | null) => home.spaces.find((sp) => sp.id === id);
  const lowerLevel = spaceById(state.lowerSpaceId)?.levelId;
  const upperLevel = spaceById(state.upperSpaceId)?.levelId;
  const fallbackLevel = defaultPlanLevel(home);
  const planLevel = (showUpper ? upperLevel : lowerLevel) ?? lowerLevel ?? upperLevel ?? fallbackLevel;
  const levels = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);

  // P3-6h h2.1: the 3B level chips — "Tümü" plus every level from the stair's lower to its upper one.
  const chipLevels = useMemo(() => {
    const sorted = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
    const lo = sorted.findIndex((l) => l.id === lowerLevel);
    const hi = sorted.findIndex((l) => l.id === upperLevel);
    if (lo < 0) return [];
    return hi >= lo ? sorted.slice(lo, hi + 1) : [sorted[lo]!];
  }, [home.levels, lowerLevel, upperLevel]);
  const activeChip = chip === 'all' ? 'all' : chipLevels.some((l) => l.id === chip) ? chip : (chipLevels[0]?.id ?? 'all');
  const dollLevel = activeChip === 'all' ? (upperLevel ?? lowerLevel ?? fallbackLevel) : activeChip;
  const dollMode = activeChip === 'all' ? 'upTo' : 'only';
  // The camera frame comes from the spaces only, so editing the stair never moves it (R2): a level chip frames that
  // level's room, "Tümü" the pair.
  const focus = useMemo(() => {
    if (activeChip !== 'all' && activeChip === lowerLevel) return spaceFocus(home, state.lowerSpaceId);
    if (activeChip !== 'all' && activeChip === upperLevel) return spaceFocus(home, state.upperSpaceId);
    return stairFocus(home, { spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId });
  }, [home, activeChip, lowerLevel, upperLevel, state.lowerSpaceId, state.upperSpaceId]);
  // P3-6o: the stair footprint box at mid-rise: walls between the camera and it fade in the 3B preview.
  const fadeFocus = useMemo(() => {
    const fp = stairFootprintOn(draftHome, lowerLevel, connectionId ?? DRAFT_ID);
    if (!fp || !rise) return undefined;
    const xs = fp.map((p) => p[0]), zs = fp.map((p) => p[1]), y = (rise.lowerY + rise.upperY) / 2;
    return { min: [Math.min(...xs), y, Math.min(...zs)] as [number, number, number], max: [Math.max(...xs), y, Math.max(...zs)] as [number, number, number] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftHome, lowerLevel, connectionId, rise?.lowerY, rise?.upperY]);
  const highlight = useMemo(() => ({ ...(state.lowerSpaceId ? { lower: state.lowerSpaceId } : {}), ...(state.upperSpaceId ? { upper: state.upperSpaceId } : {}) }), [state.lowerSpaceId, state.upperSpaceId]);

  // The plan and the 3B default camera are aligned to the walls ("the way I look at it"): one angle per home, never per draft.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const viewAngle = useMemo(() => homeViewAngle(home), [home.id]);

  // P3-6h h2.2: the plan extent is frozen per (lower level, upper level): moving the stair never rescales the plan.
  const extentKey = `${lowerLevel ?? ''}|${upperLevel ?? ''}`;
  const computeExtent = (): PlanBounds | undefined => editorFitExtent(draftHome, [lowerLevel, upperLevel], stairFootprintOn(draftHome, lowerLevel, connectionId ?? DRAFT_ID), 1, viewAngle) ?? undefined;
  const [frozen, setFrozen] = useState<{ key: string; extent: PlanBounds | undefined }>(() => ({ key: extentKey, extent: computeExtent() }));
  if (frozen.key !== extentKey) setFrozen({ key: extentKey, extent: computeExtent() });
  const fitExtent = frozen.extent;

  // The stair as the home derives it (railings with their auto-wall report, overlap) for the info rows.
  const derived = useMemo(() => homeStairs(draftHome).find((st) => st.connectionId === (connectionId ?? DRAFT_ID)) ?? null, [draftHome, connectionId]);
  const choices = home.spaces.filter(usable);
  const lowerY = stairSpaceFloorY(home, state.lowerSpaceId);
  const upperY = stairSpaceFloorY(home, state.upperSpaceId);
  const sameHeight = (id: string, otherY: number | null) => {
    const y = stairSpaceFloorY(home, id);
    return y !== null && otherY !== null && Math.abs(y - otherY) < 0.1;
  };
  const picker = (which: 'lower' | 'upper') => {
    const value = which === 'lower' ? state.lowerSpaceId : state.upperSpaceId;
    const otherY = which === 'lower' ? upperY : lowerY;
    const label = t(`homes.stairs.editor.${which}`);
    return (
      <label className="flex flex-col gap-1 text-sm font-medium text-ink-700">
        {label}
        <select
          data-testid={`stair-space-${which}`}
          value={value ?? ''}
          className="h-11 rounded-xl border border-ink-200 bg-white px-3 text-[15px] font-normal text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          onChange={(e) => {
            const next = e.target.value || null;
            // P3-6h: choosing a room shows its level alone in 3B and frames that room.
            const chosen = next ? spaceById(next) : undefined;
            if (chosen) setChip(chosen.levelId);
            dispatch(which === 'lower' ? { type: 'setSpaces', lowerSpaceId: next, upperSpaceId: state.upperSpaceId } : { type: 'setSpaces', lowerSpaceId: state.lowerSpaceId, upperSpaceId: next });
          }}
        >
          <option value="">{t('homes.stairs.editor.choose')}</option>
          {levels.map((l) => {
            // P3-6k: in the lower picker the rooms a stair can start in come first; the others say "Bu odada merdiven yok".
            const rooms = choices.filter((s) => s.levelId === l.id)
              .sort((a, b) => (which === 'lower' ? Number(!stairRoomEligible(a)) - Number(!stairRoomEligible(b)) : 0));
            return rooms.length === 0 ? null : (
              <optgroup key={l.id} label={l.name}>
                {rooms.map((s) => <option key={s.id} value={s.id} disabled={s.id !== value && sameHeight(s.id, otherY)}>{which === 'lower' && !stairRoomEligible(s) ? `${s.room.name} \u2014 ${t('homes.stairs.editor.noStairHere')}` : s.room.name}</option>)}
              </optgroup>
            );
          })}
        </select>
      </label>
    );
  };

  const request = (action: StairEditorAction) => dispatch(action);
  // P3-6h: in 3B the arrows move the stair the way they point on screen (the camera azimuth snapped to a home axis); on the plan they keep their plan meaning.
  const azimuth = useRef<number | null>(null);
  const onCameraAzimuth = useCallback((a: number) => { azimuth.current = a; }, []);
  useEffect(() => { if (view !== '3d') azimuth.current = null; }, [view]);
  const nudge = (dir: 'left' | 'right' | 'up' | 'down') => request(nudgeFor(dir, view, azimuth.current, NUDGE, viewAngle));
  const holdLeft = useHoldRepeat(() => nudge('left'));
  const holdRight = useHoldRepeat(() => nudge('right'));
  const holdUp = useHoldRepeat(() => nudge('up'));
  const holdDown = useHoldRepeat(() => nudge('down'));
  /** P3-6h h2.6: the plan reports the raw pointer; the stair follows it by the offset it was grabbed at. */
  const onStairDrag = (point: Vec2, phase: 'start' | 'move' | 'end' | 'cancel') => {
    // A cancelled 3B drag (a second finger) keeps the stair where it is and closes the undo step.
    if (phase === 'cancel') { request({ type: 'dragEnd' }); return; }
    if (phase === 'start') {
      request({ type: 'dragStart' });
      const c = rise ? stairFootprintCentre(d, rise.lowerY, rise.upperY) : point;
      grabOffset.current = [c[0] - point[0], c[1] - point[1]];
      return;
    }
    request({ type: 'moveCentreTo', point: [point[0] + grabOffset.current[0], point[1] + grabOffset.current[1]] });
    // 'end' carries the last point: it is applied first (it may be the first real move), then the pending undo snapshot is dropped.
    if (phase === 'end') request({ type: 'dragEnd' });
  };
  /** P3-6h: the same drag from the 3B pointer; the preview follows throttled while it lasts. */
  const onStairDrag3d = (point: Vec2, phase: 'start' | 'move' | 'end' | 'cancel') => {
    dragging3d.current = phase === 'start' || phase === 'move';
    onStairDrag(point, phase);
  };
  const turnOf = d.turn ?? 'LEFT';

  const requestClose = () => {
    if (busy) return;
    if (confirm) { setConfirm(null); return; }
    if (touched) setConfirm('discard');
    else onClose('cancelled');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      requestClose();
      return;
    }
    const scope = confirm ? confirmBoxRef.current : rootRef.current;
    if (event.key !== 'Tab' || !scope) return;
    const focusable = [...scope.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-hidden') !== 'true');
    if (focusable.length === 0) return;
    const first = focusable[0]!, last = focusable[focusable.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === titleRef.current || !scope.contains(active))) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (active === last || !scope.contains(active))) { event.preventDefault(); first.focus(); }
  };

  const fail = (e: unknown) => {
    const mapped = mapStairError(queryClient, home.id, e);
    if (mapped.kind === 'gone') { onClose(connectionId ? 'gone' : 'homeGone'); return; }
    if (mapped.kind === 'changed') setConflictBase(home.updatedAt);
    setError(mapped.kind === 'other' ? { kind: 'other' } : mapped);
  };
  const save = async (acknowledge = false) => {
    const body = acknowledge ? ackPayload : payload;
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (connectionId) await updateStair(queryClient, home.id, connectionId, body, home.updatedAt);
      else await addStair(queryClient, home.id, body, home.updatedAt);
      onClose('saved');
    } catch (e) {
      setConfirm(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!connectionId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteStair(queryClient, home.id, connectionId);
      onClose('deleted');
    } catch (e) {
      setConfirm(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const alignOf = align ? spaceById(align) : undefined;
  /** "Zemine hizala" needs a reference floor: another placed room on the space's level (null reference: the button is hidden). */
  const canAlign = (spaceId: string) => {
    const sp = spaceById(spaceId);
    return !!sp && levelFloorReference(home, sp.levelId, sp.id) !== null;
  };
  const alignUsers = align
    ? home.connections.filter((c) => c.kind === 'STAIR' && !c.stale && c.id !== connectionId && (c.spaceAId === align || c.spaceBId === align))
    : [];
  const spaceName = (id: string | null) => spaceById(id)?.room.name ?? t('homes.stairs.unknownSpace');
  /** "Zemine hizala": the space's floor moves to the level's reference; a stale base answers 409 (reload, keep the draft). */
  const alignSpace = async () => {
    if (!alignOf || busy) return;
    const reference = levelFloorReference(home, alignOf.levelId, alignOf.id);
    if (reference === null) return; // no other room on the level: nothing to align to
    setBusy(true);
    setError(null);
    try {
      await updateSpace(queryClient, home.id, alignOf.id, { elevation: reference, baseUpdatedAt: home.updatedAt });
      setConfirm(null);
      setAlign(null);
      setAnnounce(t('homes.stairs.editor.aligned'));
    } catch (e) {
      setConfirm(null);
      setAlign(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const hallOf = hall ? spaceById(hall) : undefined;
  /** "Merdiven odası yap": the space PATCH sets kind STAIR_HALL; a stale base answers 409 (reload, keep the draft). */
  const makeHall = async () => {
    if (!hallOf || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateSpace(queryClient, home.id, hallOf.id, { kind: 'STAIR_HALL', baseUpdatedAt: home.updatedAt });
      setConfirm(null);
      setHall(null);
      setAnnounce(t('homes.stairs.editor.hallMade'));
    } catch (e) {
      setConfirm(null);
      setHall(null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const issueCodes = [...new Set(validation.issues.map((i) => i.code))];
  // P3-6k: both are errors (Save stays off): the lower room has no stairs, or another stair is in the way.
  const notEligible = !readOnly && issueCodes.includes('STAIR_ROOM_NOT_ELIGIBLE');
  const solidPart = (part: string) => t(part === 'interior-wall' ? 'homes.stairs.editor.solidPartInterior' : part === 'column' ? 'homes.stairs.editor.solidPartColumn' : part === 'shared-wall' ? 'homes.stairs.editor.solidPartShared' : 'homes.stairs.editor.solidPartWall');
  // 'wall:2' -> 'duvar 3' (the room's walls are numbered from 1), 'shared:<id>' -> the shared wall, else what the stair runs into.
  const solidWhere = (c: { wall?: string; part: string }) => (c.wall?.startsWith('wall:') ? t('homes.stairs.editor.solidWallN', { n: Number(c.wall.slice(5)) + 1 }) : solidPart(c.part));
  const issueText = (issue: (typeof validation.issues)[number]) => (issue.code === 'STAIR_OVERLAP' ? t('homes.stairs.editor.issueOverlap')
    : issue.code === 'STAIR_ROOM_NOT_ELIGIBLE' ? t('homes.stairs.editor.issueRoomNotEligible')
    : issue.code === 'STAIR_FOOTPRINT_OUTSIDE_ROOM' ? t('homes.stairs.editor.issueFootprintOutside')
    : issue.code === 'STAIR_SOLID_CONFLICT' ? t('homes.stairs.editor.issueSolid', { part: solidPart(issue.conflict?.obstaclePart ?? ''), room: spaceName(issue.conflict?.spaceId ?? null) })
    : issue.code === 'STAIR_GEOMETRY_UNRESOLVED' ? t('homes.stairs.editor.issueSolidUnresolved')
    : t(`homes.stairs.issues.${issue.code}`));
  const saveBlockedTexts = !readOnly && dirty && !payload && !(solidOnly && ackPayload) && !conflicted
    ? [...new Set(validation.issues.map(issueText))]
    : [];
  const noStairRoom = !home.spaces.some((s) => usable(s) && stairRoomEligible(s));
  const paramsField = error?.kind === 'params' ? String(error.path[0] ?? '') : '';
  const invalidField = (key: string) => paramsField === key;
  const radial = d.type === 'SPIRAL' || d.type === 'HELICAL';
  const showSteps = d.steps !== undefined;
  const rows = d.steps ?? [];
  const visibleRows = expanded ? rows : rows.slice(0, COLLAPSED_ROWS);
  const icon = 'size-4';
  const tool = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';
  const canDrag = !readOnly && !!state.lowerSpaceId && !!state.upperSpaceId;
  const placementWarnings: string[] = [];
  if (placement.fitsLower === false) placementWarnings.push(t('homes.stairs.notFit'));
  if (placement.topEdgeInUpper === false) placementWarnings.push(t('homes.stairs.topEdgeOutside'));
  if (duplicate) placementWarnings.push(t('homes.stairs.duplicate'));
  const overlaps = placement.overlapsOther || (derived?.warnings.some((w) => w.code === 'STAIR_OVERLAP') ?? false);
  const overlapId = placement.overlapOtherId ?? derived?.warnings.find((w) => w.code === 'STAIR_OVERLAP')?.otherConnectionId;
  const overlapRow = overlapId ? home.connections.find((c) => c.id === overlapId) : undefined;
  const overlapText = overlapRow ? t('homes.stairs.editor.overlapWith', { other: t('homes.stairs.rowTitle', { from: spaceName(overlapRow.spaceAId), to: spaceName(overlapRow.spaceBId) }) }) : t('homes.stairs.warnings.STAIR_OVERLAP');
  // Comfort warnings stay warnings; the 'info' ones (floor mismatch) are notes with their own rows.
  const comfort = warnings.filter((w) => w.severity !== 'info' && w.code !== 'STAIR_OVERLAP');
  const infos = warnings.filter((w) => w.severity === 'info');
  const canAutoWall = !readOnly && stairEditorCanUseAutoWall(state);
  const autoWall = derived?.railings?.autoWall;
  const hasAutoWall = !!autoWall && (autoWall.left || autoWall.right || autoWall.inner || autoWall.outer);
  // P3-6m: a wall handrail was chosen on a side that stands against no wall: nothing is drawn there.
  const noWallRail = !!derived?.railings?.paths.some((q) => q.kind === 'wall' && q.wallSupport?.supported === false);
  const metres = (n: number) => Math.abs(n).toLocaleString(i18n.resolvedLanguage ?? 'tr', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const confirmKey = confirm === 'delete' ? 'delete' : confirm === 'align' ? 'align' : confirm === 'hall' ? 'hall' : confirm === 'solid' ? 'solid' : 'discard';

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-ink-950/40 p-4" role="dialog" aria-modal="true" aria-labelledby="stair-editor-title" data-testid="stair-editor" onKeyDown={onKeyDown}>
      <div ref={rootRef}>
        <Card className="mx-auto w-full max-w-5xl rounded-[20px] bg-ink-50 p-5 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <h2 id="stair-editor-title" ref={titleRef} tabIndex={-1} className="text-[17px] font-semibold outline-none">
              {t(connectionId ? 'homes.stairs.editor.title' : 'homes.stairs.editor.titleNew')}
            </h2>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t('homes.stairs.editor.close')} onClick={requestClose}><X className="size-4" aria-hidden /></Button>
          </div>

          {confirm && (
            <div ref={confirmBoxRef} role="alertdialog" aria-modal="true" aria-labelledby="stair-confirm-title" data-testid="stair-confirm" className="mt-3 rounded-xl border border-ink-200 bg-white p-4">
              <h3 id="stair-confirm-title" className="text-sm font-semibold">{t(`homes.stairs.editor.${confirmKey}Title`, { name: hallOf ? spaceName(hallOf.id) : '' })}</h3>
              <p className="mt-1 text-sm text-ink-700">{t(`homes.stairs.editor.${confirmKey}Body`, { name: alignOf ? spaceName(alignOf.id) : hallOf ? spaceName(hallOf.id) : '' })}</p>
              {confirm === 'solid' && (
                <ul data-testid="stair-solid-list" className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-700">
                  {solidList.map((c, n) => {
                    const sp = home.spaces.filter((x) => x.room?.name === c.room);
                    const note = nestedLine((sp.find((x) => nestedWith.has(x.id)) ?? sp[0])?.id);
                    return (
                      <li key={`${c.room}-${c.wall ?? c.part}-${n}`} data-testid={`stair-solid-item-${n}`}>
                        {`${c.room}: ${solidWhere(c)}`}
                        {note && <span className="block" data-testid={`stair-solid-nested-${n}`}>{note}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
              {confirm === 'align' && alignUsers.length > 0 && (
                <div className="mt-2 text-sm text-ink-700">
                  <p>{t('homes.stairs.editor.alignOthers')}</p>
                  <ul data-testid="stair-align-others" className="mt-1 list-disc pl-5">
                    {alignUsers.map((c) => <li key={c.id}>{t('homes.stairs.rowTitle', { from: spaceName(c.spaceAId), to: spaceName(c.spaceBId) })}</li>)}
                  </ul>
                </div>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => setConfirm(null)}>{t(confirm === 'discard' ? 'homes.stairs.editor.keepEditing' : 'homes.stairs.editor.cancel')}</Button>
                <Button ref={confirmRef} size="sm" data-testid="stair-confirm-yes" loading={busy} onClick={() => (confirm === 'delete' ? void remove() : confirm === 'align' ? void alignSpace() : confirm === 'hall' ? void makeHall() : confirm === 'solid' ? void save(true) : onClose('cancelled'))}>
                  {t(`homes.stairs.editor.${confirmKey}Confirm`)}
                </Button>
              </div>
            </div>
          )}

          {estimated && (
            <Alert tone="info" className="mt-3">
              <span data-testid="stair-estimated">{t('homes.stairs.editor.estimatedNote')}</span>
            </Alert>
          )}

          {error && error.kind !== 'gone' && (
            <Alert tone="danger" className="mt-3">
              <span data-testid="stair-error">
                {error.kind === 'changed' ? t('homes.stairs.changed')
                  : error.kind === 'downgrade' ? t('homes.stairs.changedNewer')
                  : error.kind === 'params' ? t('homes.stairs.errors.STAIR_PARAMS', { field: t(`homes.stairs.field.${paramsField}`, { defaultValue: error.path.join('.') }) })
                  : error.kind === 'floorHeight' ? t('homes.stairs.errors.STAIR_FLOOR_HEIGHT')
                  : error.kind === 'overlap' ? t('homes.stairs.editor.errorOverlap')
                  : error.kind === 'roomNotEligible' ? t('homes.stairs.editor.errorRoomNotEligible')
                  : error.kind === 'footprintOutside' ? t('homes.stairs.editor.issueFootprintOutside')
                  : error.kind === 'solid' ? t('homes.stairs.editor.errorSolid')
                  : error.kind === 'solidUnresolved' ? t('homes.stairs.editor.errorSolidUnresolved')
                  : error.kind === 'invalid' ? t('homes.stairs.errors.CONNECTION_INVALID')
                  : t('common.error')}
              </span>
            </Alert>
          )}

          {readOnly && (
            <Alert tone="warning" className="mt-3">
              <div data-testid="stair-readonly" data-reason={readOnly.reason} className="flex flex-wrap items-center justify-between gap-2">
                <span>{t(readOnly.reason === 'NEWER_VERSION' ? 'homes.stairs.editor.readOnlyNewer' : 'homes.stairs.editor.readOnlyInvalid')}</span>
                {readOnly.reason === 'INVALID' && (
                  <Button size="sm" variant="secondary" data-testid="stair-replace-defaults" onClick={() => request({ type: 'replaceWithDefaults' })}>{t('homes.stairs.editor.replaceDefaults')}</Button>
                )}
              </div>
            </Alert>
          )}

          {/* Read-only params open on a placeholder draft: nothing of it is shown (only the banner above). */}
          {!readOnly && (
          <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <fieldset disabled={!!readOnly} className="min-w-0 space-y-4 border-0 p-0">
              <PresetsRow canUndo={stairEditorCanUndo(state)} disabled={!!readOnly}
                onApply={(id) => { request({ type: 'applyPreset', id }); setAnnounce(t('homes.stairs.editor.presetApplied', { name: t(`homes.stairs.editor.preset.${id}.name`) })); }}
                onUndo={() => { request({ type: 'undo' }); setAnnounce(t('homes.stairs.editor.undone')); }} />
              <p role="status" aria-live="polite" data-testid="stair-announce" className="sr-only"><span key={announce.n}>{announce.text}</span></p>
              <div className="grid gap-3 sm:grid-cols-2">
                {picker('lower')}
                {picker('upper')}
              </div>
              {noStairRoom && <p data-testid="stair-no-stair-room" className="text-sm text-ink-950">{t('homes.stairs.editor.noStairRoom')}</p>}
              <p className="text-xs text-ink-500">{t('homes.stairs.editor.unplacedNote')}{' '}{state.lowerSpaceId && state.upperSpaceId && lowerY !== null && upperY !== null && Math.abs(lowerY - upperY) < 0.1 ? t('homes.stairs.editor.sameHeight') : ''}</p>

              <Radios name="type" label={t('homes.stairs.editor.typeLabel')} value={d.type}
                options={[
                  { value: 'STRAIGHT', ...cardOf(t, 'STRAIGHT') },
                  { value: 'L', ...cardOf(t, 'L') },
                  { value: 'U', ...cardOf(t, 'U') },
                  { value: 'SPIRAL', ...cardOf(t, 'SPIRAL') },
                  { value: 'HELICAL', ...cardOf(t, 'HELICAL') },
                ]}
                onChange={(type) => request({ type: 'setType', value: type })} />

              <div className="space-y-2" aria-label={t('homes.stairs.editor.measurements')} role="group">
                {!radial && <Stepper id="width" label={t('homes.stairs.editor.width')} value={d.width} display={t('homes.stairs.editor.cm', { value: cm(d.width) })} invalid={invalidField('width')} help="width"
                  onDec={() => request({ type: 'setWidth', value: adj(d.width, STEP.width, -1) })} onInc={() => request({ type: 'setWidth', value: adj(d.width, STEP.width, 1) })}
                  entry={entryOf('cm', 0.5, 3, STEP.width, (value) => request({ type: 'setWidth', value }))} />}
                <Stepper id="riserCount" label={t('homes.stairs.editor.riserCount')} value={showSteps ? rows.length : d.riserCount} display={String(showSteps ? rows.length : d.riserCount)} disabled={showSteps} invalid={invalidField('riserCount')} help="riserCount"
                  onDec={() => request({ type: 'setRiserCount', value: d.riserCount - STEP.riser })} onInc={() => request({ type: 'setRiserCount', value: d.riserCount + STEP.riser })}
                  entry={entryOf('count', 2, 40, STEP.riser, (value) => request({ type: 'setRiserCount', value }))} />
                {!showSteps && !radial && (
                  <Stepper id="treadDepth" label={t('homes.stairs.editor.treadDepth')} value={d.treadDepth} display={t('homes.stairs.editor.cm', { value: cm(d.treadDepth) })} invalid={invalidField('treadDepth')} help="treadDepth"
                    onDec={() => request({ type: 'setTreadDepth', value: adj(d.treadDepth, STEP.tread, -1) })} onInc={() => request({ type: 'setTreadDepth', value: adj(d.treadDepth, STEP.tread, 1) })}
                    entry={entryOf('cm', 0.15, 0.5, STEP.tread, (value) => request({ type: 'setTreadDepth', value }))} />
                )}
                {d.type !== 'STRAIGHT' && !radial && (
                  <>
                    <div role="group" aria-label={t('homes.stairs.editor.turn')} className="flex items-center justify-between gap-2">
                      <span className="text-sm text-ink-700">{t('homes.stairs.editor.turn')}</span>
                      <span className="flex gap-2">
                        {(['LEFT', 'RIGHT'] as const).map((v) => (
                          <button key={v} type="button" aria-pressed={turnOf === v} data-testid={`stair-turn-${v}`} className={cn(tool, turnOf === v && 'border-emerald-600 bg-emerald-50')} onClick={() => request({ type: 'setTurn', value: v })}>{t(`homes.stairs.editor.${v}`)}</button>
                        ))}
                      </span>
                    </div>
                    <Stepper id="flightSplit" label={t('homes.stairs.editor.flightSplit')} value={d.flightSplit ?? 1} display={String(d.flightSplit ?? 1)} invalid={invalidField('flightSplit')}
                      onDec={() => request({ type: 'setFlightSplit', value: (d.flightSplit ?? 1) - STEP.split })} onInc={() => request({ type: 'setFlightSplit', value: (d.flightSplit ?? 1) + STEP.split })}
                      entry={entryOf('count', 1, d.riserCount - 1, STEP.split, (value) => request({ type: 'setFlightSplit', value }))} />
                    <Stepper id="landingDepth" label={t('homes.stairs.editor.landingDepth')} value={d.landingDepth ?? d.width} display={t('homes.stairs.editor.cm', { value: cm(d.landingDepth ?? d.width) })} invalid={invalidField('landingDepth')}
                      onDec={() => request({ type: 'setLandingDepth', value: adj(d.landingDepth ?? d.width, STEP.landing, -1) })} onInc={() => request({ type: 'setLandingDepth', value: adj(d.landingDepth ?? d.width, STEP.landing, 1) })}
                      entry={entryOf('cm', 0.5, 3, STEP.landing, (value) => request({ type: 'setLandingDepth', value }))} />
                  </>
                )}
                {rise && rise.rise > 0 && (
                  <p data-testid="stair-riser-height" className="text-sm text-ink-700">
                    {t('homes.stairs.editor.riserHeight', { value: (Math.round((rise.rise / (showSteps ? rows.length : d.riserCount)) * 1000) / 10).toLocaleString() })}
                  </p>
                )}
              </div>

              {d.type === 'STRAIGHT' && (
                <div>
                  <label className="flex min-h-11 items-center gap-2 text-sm font-medium text-ink-700">
                    <input type="checkbox" data-testid="stair-steps-toggle" checked={showSteps} className="size-4" onChange={(e) => request({ type: 'toggleSteps', value: e.target.checked })} />
                    {t('homes.stairs.editor.stepsMode')}
                  </label>
                  {showSteps && (
                    <div data-testid="stair-steps" className="mt-2 space-y-2" role="group" aria-label={t('homes.stairs.editor.stepsList')}>
                      <ol className="space-y-2">
                        {visibleRows.map((s, i) => {
                          const last = i === rows.length - 1;
                          return (
                            <li key={i} data-testid={`stair-step-${i}`} className="flex items-end gap-2">
                              <span className="w-14 shrink-0 pb-2 text-xs text-ink-500">{t('homes.stairs.editor.stepRow', { n: i + 1 })}</span>
                              <CmInput label={t('homes.stairs.editor.stepRise')} value={s.rise} testId={`stair-step-rise-${i}`} onCommit={(v) => v !== null && request({ type: 'editStep', index: i, patch: { rise: v } })} />
                              <CmInput label={t('homes.stairs.editor.stepGoing')} value={s.going} optional={last} testId={`stair-step-going-${i}`} onCommit={(v) => request({ type: 'editStep', index: i, patch: { going: v } })} />
                              {!last && <CmInput label={t('homes.stairs.editor.stepFlat')} value={s.flatAfter} optional testId={`stair-step-flat-${i}`} onCommit={(v) => request({ type: 'editStep', index: i, patch: { flatAfter: v } })} />}
                              <button type="button" className={cn(tool, 'px-2')} disabled={rows.length <= 1} aria-label={t('homes.stairs.editor.stepRemove', { n: i + 1 })} data-testid={`stair-step-remove-${i}`} onClick={() => request({ type: 'removeStep', index: i })}><X className={icon} aria-hidden /></button>
                            </li>
                          );
                        })}
                      </ol>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className={tool} disabled={rows.length >= 40} data-testid="stair-step-add" onClick={() => request({ type: 'addStep' })}><Plus className={icon} aria-hidden />{t('homes.stairs.editor.stepAdd')}</button>
                        {rows.length > COLLAPSED_ROWS && (
                          <button type="button" className={tool} aria-expanded={expanded} data-testid="stair-steps-more" onClick={() => setExpanded((v) => !v)}>{t(expanded ? 'homes.stairs.editor.stepsShowLess' : 'homes.stairs.editor.stepsShowMore')}</button>
                        )}
                        {rows.length >= 40 && <span className="text-xs text-ink-500">{t('homes.stairs.editor.stepsMax')}</span>}
                      </div>
                      {stepsSum && (
                        <p data-testid="stair-steps-sum" className={cn('text-sm', Math.abs(stepsSum.sum - stepsSum.rise) > 0.05 ? 'text-warning-700' : 'text-ink-700')}>
                          {t('homes.stairs.editor.stepsSum', { sum: (Math.round(stepsSum.sum * 1000) / 10).toLocaleString(), rise: (Math.round(stepsSum.rise * 1000) / 10).toLocaleString() })}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
              <SpiralSection d={d} v={v2} request={request} disabled={!!readOnly} />
              <MerdivenSection d={d} v={v2} request={request} disabled={!!readOnly} />
              <GozSection d={d} v={v2} request={request} disabled={!!readOnly} />
              <KorkulukSection d={d} v={v2} request={request} disabled={!!readOnly} />
              {lightLines && (
                <p data-testid="stair-light-note" className="text-sm text-ink-500">
                  {t('editor.stairLight.designNote')}
                </p>
              )}
              <YonetmelikSection items={compliance} hasLift={hasLift} onHasLift={setHasLift} />
            </fieldset>

            <div data-testid="stair-right-column" className="sticky top-0 z-10 order-first max-h-[45dvh] space-y-3 overflow-y-auto rounded-xl bg-ink-50 pb-2 lg:top-4 lg:z-auto lg:order-none lg:max-h-[calc(100dvh-2rem)] lg:self-start lg:pb-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t('homes.stairs.editor.placement')}</h3>
                {view === 'plan' && (
                  <button type="button" aria-pressed={showUpper} disabled={!upperLevel} data-testid="stair-view-upper" className={cn(tool, showUpper && 'border-emerald-600 bg-emerald-50')} onClick={() => setShowUpper((v) => !v)}>
                    {t(showUpper ? 'homes.stairs.editor.viewLower' : 'homes.stairs.editor.viewUpper')}
                  </button>
                )}
              </div>
              <Tabs idPrefix={VIEWS} label={t('homes.stairs.editor.previewLabel')} value={view} onChange={(id) => setView(id as 'plan' | '3d')}
                tabs={[{ id: 'plan', label: t('homes.stairs.editor.viewPlan') }, { id: '3d', label: t('homes.stairs.editor.view3d') }]} />
              <TabPanel idPrefix={VIEWS} id={view}>
                {view === 'plan' ? (
                  planLevel && (
                    <HomePlanSvg key={planLevel} home={draftHome} levelId={planLevel}
                      {...(fitExtent ? { fitExtent } : {})} viewAngle={viewAngle} {...(canDrag ? { dragStairId: connectionId ?? DRAFT_ID, onStairDrag, onStairRotate: (dir: 1 | -1) => request({ type: 'rotate', quarterTurns: dir }) } : {})} />
                  )
                ) : (
                  <div className="space-y-2">
                    <div role="group" aria-label={t('homes.stairs.editor.levelsLabel')} data-testid="stair-level-chips" className="flex flex-wrap gap-2">
                      <button type="button" aria-pressed={activeChip === 'all'} data-testid="stair-level-chip-all" className={cn(tool, activeChip === 'all' && 'border-emerald-600 bg-emerald-50')} onClick={() => setChip('all')}>{t('homes.stairs.editor.levelAll')}</button>
                      {chipLevels.map((l) => (
                        <button key={l.id} type="button" aria-pressed={activeChip === l.id} data-testid={`stair-level-chip-${l.id}`} className={cn(tool, activeChip === l.id && 'border-emerald-600 bg-emerald-50')} onClick={() => setChip(l.id)}>{l.name}</button>
                      ))}
                    </div>
                    <div data-testid="stair-3d" className="h-80 overflow-hidden rounded-xl border border-ink-200 bg-ink-50 lg:h-72">
                      <DollhouseBoundary>
                        <Suspense fallback={<p className="p-4 text-sm text-ink-500">{t('common.loading')}</p>}>
                          {dollLevel && <HomeDollhouse home={draftHome} levelId={dollLevel} levelMode={dollMode} highlightSpaceIds={highlight} {...(fadeFocus ? { fadeFocus } : {})} selectedSpaceId={null} onSelect={noop} fill draft={{ rev }} focus={focus ?? undefined} onCameraAzimuth={onCameraAzimuth} viewAngle={viewAngle} {...(canDrag ? { dragStairId: connectionId ?? DRAFT_ID, onStairDrag: onStairDrag3d } : {})} />}
                        </Suspense>
                      </DollhouseBoundary>
                    </div>
                  </div>
                )}
              </TabPanel>
              <p className="text-xs text-ink-500">{t('homes.stairs.editor.planHint')}</p>
              {view === 'plan' && canDrag && <p data-testid="stair-drag-hint" className="text-xs text-ink-500">{t('homes.stairs.editor.dragHint')}</p>}
              {view === '3d' && canDrag && <p data-testid="stair-drag-hint-3d" className="text-xs text-ink-500">{t('homes.stairs.editor.dragHint3d')}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={tool} data-testid="stair-fit" onClick={() => request({ type: 'fit' })}>{t('homes.stairs.editor.fit')}</button>
                {state.fitFailed && <p role="alert" data-testid="stair-fit-failed">{t(state.fitBlockedBySolid ? 'homes.stairs.editor.fitBlocked' : 'homes.stairs.editor.fitFailed')}</p>}
                {hasScan && (
                  <button type="button" className={tool} data-testid="stair-scan-apply" disabled={busy || !scan?.homeParams} onClick={() => { request({ type: 'applyScan' }); setAnnounce(t('homes.stairs.editor.scan.applied')); }}>{t('homes.stairs.editor.scan.button')}</button>
                )}
                <button type="button" className={tool} data-testid="stair-left" aria-label={t('homes.stairs.editor.left')} {...holdLeft}><ArrowLeft className={icon} aria-hidden /></button>
                <button type="button" className={tool} data-testid="stair-right" aria-label={t('homes.stairs.editor.right')} {...holdRight}><ArrowRight className={icon} aria-hidden /></button>
                <button type="button" className={tool} data-testid="stair-up" aria-label={t('homes.stairs.editor.up')} {...holdUp}><ArrowUp className={icon} aria-hidden /></button>
                <button type="button" className={tool} data-testid="stair-down" aria-label={t('homes.stairs.editor.down')} {...holdDown}><ArrowDown className={icon} aria-hidden /></button>
                <button type="button" className={tool} data-testid="stair-rotate" onClick={() => request({ type: 'rotate', quarterTurns: 1 })}><RotateCw className={icon} aria-hidden />{t(radial ? 'homes.stairs.editor.rotate15' : 'homes.stairs.editor.rotate')}</button>
                {d.type !== 'STRAIGHT' && (
                  <button type="button" className={tool} data-testid="stair-flip" onClick={() => request({ type: 'flip' })}><FlipHorizontal2 className={icon} aria-hidden />{t('homes.stairs.editor.flip')}</button>
                )}
              </div>
              {hasScan && scan && !scan.homeParams && <p data-testid="stair-scan-none" className="text-sm text-ink-700">{t('homes.stairs.editor.scan.none', { reasons: scanNotes })}</p>}
              {state.scanApplied && scan?.homeParams && (
                <div data-testid="stair-scan-applied" className="space-y-1 text-sm text-ink-700">
                  <p className="font-semibold text-ink-900">{t('homes.stairs.editor.scan.applied')}</p>
                  {scanNotes !== '' && <p data-testid="stair-scan-reasons">{scanNotes}</p>}
                  {scanTread !== null && <p data-testid="stair-scan-tread-estimated" role="status" className="font-medium text-warning-700">{t('homes.stairs.editor.scan.treadEstimated', { cm: Math.round(scanTread * 100) })}</p>}
                  {scan.riseMismatch !== undefined && scan.riseMismatch >= STAIR_SCAN_RISE_MISMATCH_NOTE && <p data-testid="stair-scan-mismatch">{t('homes.stairs.editor.scan.mismatch', { cm: Math.round(scan.riseMismatch * 100) })}</p>}
                </div>
              )}
              <div>
                <h3 className="text-sm font-semibold">{t('homes.stairs.editor.warningsHeading')}</h3>
                {issueCodes.length > 0 && (
                  <ul role="alert" data-testid="stair-issues" className="mt-1 space-y-1 text-sm text-danger-700">
                    {validation.issues.filter((i, n, all) => all.findIndex((o) => o.code === i.code && o.conflict?.obstacleId === i.conflict?.obstacleId && o.conflict?.spaceId === i.conflict?.spaceId) === n).map((issue, n) => <li key={`${issue.code}-${n}`} data-testid={`stair-issue-${issue.code}`}>{issueText(issue)}{issue.code === 'STAIR_SOLID_CONFLICT' && nestedLine(issue.conflict?.spaceId) && <span className="block text-ink-700" data-testid={`stair-issue-nested-${issue.conflict?.spaceId}`}>{nestedLine(issue.conflict?.spaceId)}</span>}</li>)}
                  </ul>
                )}
                <ul role="status" aria-live="polite" data-testid="stair-warnings" className="mt-1 space-y-1 text-sm text-warning-700">
                  {notEligible && (
                    <li data-testid="stair-warning-STAIR_ROOM_NOT_ELIGIBLE" className="flex flex-wrap items-center gap-2 font-medium text-danger-700">
                      <span>{t('homes.stairs.editor.notEligibleNote')}</span>
                      {state.lowerSpaceId && <button type="button" className={cn(tool, 'min-h-9')} data-testid="stair-make-hall" disabled={busy} onClick={() => { setHall(state.lowerSpaceId); setConfirm('hall'); }}>{t('homes.stairs.editor.makeHall')}</button>}
                    </li>
                  )}
                  {overlaps && <li data-testid="stair-warning-STAIR_OVERLAP" className="font-medium text-danger-700">{overlapText}</li>}
                  {placementWarnings.map((w) => <li key={w}>{w}</li>)}
                  {comfort.map((w) => (
                    <li key={w.code} data-testid={`stair-warning-${w.code}`} className={w.code === 'RAILING_IN_WALL' ? 'flex flex-wrap items-center gap-2' : undefined}>
                      <span>{t(`homes.stairs.warnings.${w.code}`, w.code === 'WINDERS_UNFIT' ? { value: Math.round(w.value) } : { value: Math.round(w.value * 100), cm: Math.round(w.value * 100) })}</span>
                      {w.code === 'RAILING_IN_WALL' && canAutoWall && (
                        <button type="button" className={cn(tool, 'min-h-9')} data-testid="stair-use-auto-wall" disabled={busy} onClick={() => request({ type: 'useAutoWall' })}>{t('homes.stairs.editor.useAutoWallButton')}</button>
                      )}
                    </li>
                  ))}
                </ul>
                {(infos.length > 0 || hasAutoWall) && (
                  <ul data-testid="stair-info" className="mt-2 space-y-1.5 text-sm text-ink-700">
                    {infos.map((w) => (
                      <li key={`${w.code}-${w.spaceId ?? w.side ?? ''}`} data-testid={`stair-info-${w.code}`} className="flex flex-wrap items-center gap-2">
                        <span>{t(`homes.stairs.info.floorMismatch.${w.side ?? 'lower'}${w.value < 0 ? 'Below' : 'Above'}`, { value: metres(w.value) })}</span>
                        {w.spaceId && !readOnly && canAlign(w.spaceId) && (
                          <button type="button" className={cn(tool, 'min-h-9')} data-testid={`stair-align-${w.side ?? 'lower'}`} disabled={busy} onClick={() => { setAlign(w.spaceId!); setConfirm('align'); }}>{t('homes.stairs.editor.alignButton')}</button>
                        )}
                      </li>
                    ))}
                    {hasAutoWall && <li data-testid="stair-info-autoWall">{t('homes.stairs.info.autoWall')}</li>}
                    {noWallRail && <li data-testid="stair-info-noWall">{t('homes.stairs.info.noWall')}</li>}
                  </ul>
                )}
              </div>
            </div>
          </div>
          )}

          {/* Kaydet is off because of blocking issues: say so next to it (the issue list can be out of view in the scrolling side column). */}
          {saveBlockedTexts.length > 0 && (
            <p data-testid="stair-save-blocked" id="stair-save-blocked" className="mt-4 text-sm font-medium text-danger-700">
              {t('homes.stairs.editor.saveBlockedWhy')} {saveBlockedTexts.join(' · ')}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              {connectionId && <Button size="sm" variant="danger" disabled={busy} data-testid="stair-delete" onClick={() => setConfirm('delete')}>{t('homes.stairs.editor.delete')}</Button>}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={busy} data-testid="stair-cancel" onClick={requestClose}>{t('homes.stairs.editor.cancel')}</Button>
              {solidOnly && !payload ? (
                <Button size="sm" data-testid="stair-save" data-solid-ack="true" loading={busy} disabled={!ackPayload || !dirty || conflicted || busy} onClick={() => setConfirm('solid')}>{t('homes.stairs.editor.saveAnyway', { n: solidList.length })}</Button>
              ) : (
                <Button size="sm" data-testid="stair-save" loading={busy} {...(saveBlockedTexts.length > 0 ? { 'aria-describedby': 'stair-save-blocked' } : {})} disabled={!payload || !dirty || conflicted || busy} onClick={() => void save()}>{t('homes.stairs.editor.save')}</Button>
              )}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
