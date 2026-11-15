import {
  createStairEditorState, homeStairs, homeViewAngle, levelFloorReference, stairEditorDirty, stairEditorDuplicatePair, stairEditorReducer, stairEditorRise, stairEditorSavePayload,
  stairEditorOnlySolidConflicts, stairEditorSolidConflictList, nestedPairs,
  stairEditorCanUndo, stairEditorCanUseAutoWall, stairEditorCompliance, stairEditorPlacement, stairEditorReadOnly, stairEditorStepsSum, stairEditorV2View, stairEditorValidation, stairEditorWarnings,
  nudgeFor, stairFootprintCentre, stairSpaceFloorY, stairEditorHasScan, stairScanPreview, stairScanEstimatedTread, stairScanNotes, STAIR_SCAN_RISE_MISMATCH_NOTE,
  type HomePlanInput, type HomeStairsInput, type PlanBounds, type StairEditorAction, type StairEditorState, type StairPresetId, type StairWarning,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { Component, Fragment, lazy, Suspense, type ComponentType, type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, type ScrollView, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../api/queryClient';
import type { PanelHandle } from '../panel/handle';
import type { PanelWebViewProps } from '../panel/PanelWebView';
import { HomeFloorPlan, type StairDragPhase } from '../rooms/HomeFloorPlan';
import { usePinnedPlan } from '../rooms/pinnedPlan';
import { usePlanScrollLock } from '../rooms/planScrollLock';
import { ConfirmDialog } from '../rooms/RoomDialogs';
import { colors, radii, spacing, typography } from '../theme';
import { announce } from '../ui/announce';
import { useScreenReaderEnabled } from '../ui/useScreenReaderEnabled';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button, toast } from '../ui';
import {
  addStair, deleteStair, fetchHome, homeKey, stairWriteError, updateHomeSpace, updateStair, type HomeDetail, type HomeSpaceView,
} from './homeCapture.api';
import { defaultStairSpaces, isEstimatedStair, isStairRoom, stairContext, stairEligible } from './homeStairList';
import { cardOf, Choice, dismissKeyboardOnPressIn, entryOf, EPS, Radio, round3, StairKeyboardDone, Stepper, StairDisabledContext, type StepperUnit } from './stairEditor/controls';
import { HidingBar, HidingRow, useHidingBar } from './stairEditor/scrollBar';
import { editorFitExtent, stairFootprintOn } from './stairEditor/fitExtent';
import { PresetsRow } from './stairEditor/PresetsRow';
import { GozSection } from './stairEditor/GozSection';
import { KorkulukSection } from './stairEditor/KorkulukSection';
import { MerdivenSection } from './stairEditor/MerdivenSection';
import { SpiralSection } from './stairEditor/SpiralSection';
import { YonetmelikSection } from './stairEditor/YonetmelikSection';

const TYPES = ['STRAIGHT', 'L', 'U', 'SPIRAL', 'HELICAL'] as const;
/** P3-6g: the live 3B preview is the web embed in a WebView; loaded only when first asked for. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PanelWebView = lazy(async () => ({ default: (require('../panel/PanelWebView') as { PanelWebView: ComponentType<PanelWebViewProps> }).PanelWebView }));
/** Keeps a failing 3B WebView (lazy require, native crash on render) from taking the editor down: a quiet fallback line instead. */
class PreviewBoundary extends Component<{ fallback: ReactNode; children: ReactNode; onFail: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch() { this.props.onFail(); }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
const DRAFT_DEBOUNCE_MS = 150;
/** E22d: while a stair is dragged the solid verdict is refreshed at most this often (the exact check runs on drag end). */
const SOLID_DRAG_THROTTLE_MS = 120;
const NUDGE_REPEAT_MS = 120;
const NUDGE_HOLD_DELAY_MS = 350;
const EMBED_HOME_ID = /^[A-Za-z0-9_-]{1,64}$/;
const noop = () => {};
/** The id the draft footprint carries in the plan while the stair is not saved yet (the same as the web editor). */
const DRAFT_ID = 'stair-draft';
const planInput = (home: HomeDetail) => home as unknown as HomePlanInput;
const COLLAPSED_ROWS = 4;
const cmText = (m: number) => String(Math.round(m * 1000) / 10);
const fieldOf = (path: string | number | undefined) => (['width', 'riserCount', 'treadDepth', 'flightSplit', 'landingDepth', 'turn', 'steps', 'origin', 'direction'].includes(String(path)) ? String(path) : 'other');

function SpacePicker({ id, title, home, selectedId, otherId, onPick, onMakeHall }: {
  id: 'lower' | 'upper'; title: string; home: HomeDetail; selectedId: string | null; otherId: string | null; onPick: (spaceId: string) => void;
  /** P3-6k (lower picker only): "Merdiven odası yap" on a room without stairs. */
  onMakeHall?: (spaceId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const ctx = stairContext(home);
  const otherY = stairSpaceFloorY(ctx, otherId);
  // The current selection stays listed even when it is no longer eligible, so it can be seen and replaced.
  const groups = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder).map((level) => ({
    level,
    // P3-6k: in the lower picker the rooms a stair can start in come first.
    spaces: home.spaces.filter((s) => s.levelId === level.id && (stairEligible(s) || s.id === selectedId))
      .sort((a, b) => (id === 'lower' ? Number(!isStairRoom(a)) - Number(!isStairRoom(b)) : 0) || a.room.name.localeCompare(b.room.name, i18n.language)),
  })).filter((g) => g.spaces.length > 0);
  return <View testID={`stair-picker-${id}`} accessibilityRole="radiogroup" style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{title}</Text>
    {groups.map(({ level, spaces }) => <View key={level.id} style={{ gap: spacing[2] }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{level.name}</Text>
      {spaces.map((space: HomeSpaceView) => {
        const y = stairSpaceFloorY(ctx, space.id);
        const sameHeight = space.id !== selectedId && otherY !== null && y !== null && Math.abs(y - otherY) < 0.1 - EPS;
        const noStairs = id === 'lower' && !isStairRoom(space);
        return <View key={space.id} style={{ gap: spacing[1] }}>
          <Radio testID={`stair-${id}-space-${space.id}`} label={space.room.name} checked={space.id === selectedId} disabled={sameHeight || noStairs}
            hint={noStairs ? t('homes.stairs.editor.noStairHere') : sameHeight ? t('homes.stairs.editor.sameHeight') : undefined} onPress={() => onPick(space.id)} />
          {noStairs && onMakeHall && <Button testID={`stair-${id}-hall-${space.id}`} size="sm" variant="secondary" onPress={() => onMakeHall(space.id)}>{t('homes.stairs.editor.makeHall')}</Button>}
        </View>;
      })}
    </View>)}
  </View>;
}

/** P3-6n: "N çakışma var, yine de kaydet?" confirm: lists the walls, columns and rails the stair runs into; the save then sends `acknowledgeConflicts`. */
function SolidConfirmDialog({ rows, busy, onCancel, onConfirm }: { rows: { key: string; text: string; note: string | null }[]; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.${k}`, o);
  return <Modal transparent visible animationType="fade" onRequestClose={onCancel}>
    <View testID="stair-solid-dialog" accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
      <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[3] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{L('solidTitle')}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('solidBody')}</Text>
        <View testID="stair-solid-list" style={{ gap: spacing[1] }}>
          {rows.map((r, i) => <View key={r.key} testID={`stair-solid-item-${i}`}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{'\u2022 '}{r.text}</Text>
            {r.note !== null && <Text testID={`stair-solid-nested-${i}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], marginLeft: spacing[3] }}>{r.note}</Text>}
          </View>)}
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}>
          <Button testID="stair-solid-cancel" variant="ghost" disabled={busy} onPress={onCancel}>{L('cancel')}</Button>
          <Button testID="stair-solid-confirm" loading={busy} onPress={onConfirm}>{L('solidConfirm')}</Button>
        </View>
      </View>
    </View>
  </Modal>;
}

function DiscardDialog({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const { t } = useTranslation();
  return <Modal transparent visible animationType="fade" onRequestClose={onKeep}>
    <View testID="stair-discard-dialog" accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
      <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[4] }}>
        <Text accessibilityRole="header" style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t('homes.stairs.editor.discard.title')}</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}>
          <Button testID="stair-discard-keep" variant="ghost" onPress={onKeep}>{t('homes.stairs.editor.discard.keep')}</Button>
          <Button testID="stair-discard-confirm" variant="danger" onPress={onDiscard}>{t('homes.stairs.editor.discard.discard')}</Button>
        </View>
      </View>
    </View>
  </Modal>;
}

/** "Zemine hizala" confirm: the whole room moves, scanning no longer updates it, and the other stairs that use the room are named. */
function AlignDialog({ name, others, busy, onCancel, onConfirm }: { name: string; others: string[]; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.${k}`, o);
  return <Modal transparent visible animationType="fade" onRequestClose={onCancel}>
    <View testID="stair-align-dialog" accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
      <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[3] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{L('alignTitle')}</Text>
        <Text testID="stair-align-body" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('alignBody', { name })}</Text>
        {others.length > 0 && <View testID="stair-align-others" style={{ gap: spacing[1] }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('alignOthers')}</Text>
          {others.map((o, i) => <Text key={`${o}-${i}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{'\u2022 '}{o}</Text>)}
        </View>}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}>
          <Button testID="stair-align-cancel" variant="ghost" disabled={busy} onPress={onCancel}>{L('cancel')}</Button>
          <Button testID="stair-align-confirm" loading={busy} onPress={onConfirm}>{L('alignConfirm')}</Button>
        </View>
      </View>
    </View>
  </Modal>;
}

/** P3-6k: "Merdiven odası yap" confirm: the room becomes a STAIR_HALL (the space PATCH) and scanning stops moving it. */
function HallDialog({ name, busy, onCancel, onConfirm }: { name: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.${k}`, o);
  return <Modal transparent visible animationType="fade" onRequestClose={onCancel}>
    <View testID="stair-hall-dialog" accessibilityViewIsModal style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: spacing[5] }}>
      <View style={{ backgroundColor: colors.white, borderRadius: radii.card, padding: spacing[5], gap: spacing[3] }}>
        <Text testID="stair-hall-title" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{L('hallTitle', { name })}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('hallBody')}</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] }}>
          <Button testID="stair-hall-cancel" variant="ghost" disabled={busy} onPress={onCancel}>{L('cancel')}</Button>
          <Button testID="stair-hall-confirm" loading={busy} onPress={onConfirm}>{L('hallConfirm')}</Button>
        </View>
      </View>
    </View>
  </Modal>;
}

function warningText(t: (k: string, o?: Record<string, unknown>) => string, w: StairWarning) {
  return t(`homes.stairs.editor.warn.${w.code}`, { cm: cmText(w.value), count: Math.round(w.value) });
}

/**
 * P3-6c c2a: the staircase editor sheet (spaces, type, steppers, warnings, save / delete). The draft lives in the shared
 * `stairEditor` state; nothing is saved until Save. A 409 reloads the home and keeps the draft (the state is rebuilt
 * from the new home, then the draft fields are put back). The plan preview and placement controls come with c2b.
 */
export function StairEditor({ home, connectionId, onClose }: { home: HomeDetail; connectionId: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const ctx = stairContext(home);
  const [state, setState] = useState<StairEditorState>(() => {
    const row = connectionId ? home.connections.find((c) => c.id === connectionId && c.kind === 'STAIR') : undefined;
    return createStairEditorState(ctx, row ? { connection: { id: row.id, spaceAId: row.spaceAId, spaceBId: row.spaceBId, params: row.params } } : defaultStairSpaces(home));
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmSolid, setConfirmSolid] = useState(false);
  const [view, setView] = useState<'lower' | 'upper'>('lower');
  /** P3-6h: the 3B level chip, 'all' or a level id (the default is the lower level of the stair, drawn alone). */
  const [chip, setChip] = useState<string>(() => home.spaces.find((sp) => sp.id === state.lowerSpaceId)?.levelId ?? 'all');
  /** The space the "Zemine hizala" confirm is about. */
  const [align, setAlign] = useState<string | null>(null);
  /** P3-6k: the space the "Merdiven odası yap" confirm is about. */
  const [hall, setHall] = useState<string | null>(null);
  /** The stair's centre minus the finger at the moment a plan drag started (the stair does not jump to the finger). */
  const dragOffset = useRef<Vec2>([0, 0]);
  /** The centre the stair was last moved to during a drag. */
  const dragLast = useRef<Vec2>([0, 0]);
  /** E22d: a plan or 3B drag is in progress, and the state the solid check last judged during it (see `judged`). */
  const [dragging, setDragging] = useState(false);
  const [throttled, setThrottled] = useState(state);
  const solidTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // P3-6g: Plan / 3B preview. The WebView mounts on the first 3B tap and stays mounted (R7).
  const [preview, setPreview] = useState<'plan' | '3d'>('plan');
  const [opened3d, setOpened3d] = useState(false);
  const [previewTry, setPreviewTry] = useState(0); // bumps on a switch to 3B after a failure, so a failed preview retries (a healthy one stays mounted)
  const previewFailed = useRef(false);
  const [sentRev, setSentRev] = useState(0);
  const [appliedRev, setAppliedRev] = useState(0);
  const [announceText, setAnnounceText] = useState({ n: 0, text: '' });
  const webRef = useRef<PanelHandle | null>(null);
  const revRef = useRef(0);
  const [allSteps, setAllSteps] = useState(false);
  const [hasLift, setHasLift] = useState(false);
  const [initial] = useState(() => JSON.stringify([state.draft, state.lowerSpaceId, state.upperSpaceId]));
  const planScroll = usePlanScrollLock();
  const { pinned, showPanel, maxWidth: planMaxWidth } = usePinnedPlan();
  const can3d = EMBED_HOME_ID.test(home.id);
  const show3d = pinned && preview === '3d' && can3d;
  const radial = state.draft.type === 'SPIRAL' || state.draft.type === 'HELICAL';
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const removing = useRef(false);
  // P3-6j: the top bar hides on a scroll down and returns on a scroll up; a dialog or a screen reader keeps it shown.
  const screenReader = useScreenReaderEnabled();
  const bar = useHidingBar(screenReader === true || confirmDelete || confirmDiscard || confirmSolid || align !== null || hall !== null);
  /** The notes summary row jumps here: the ScrollView and the y of the `stair-warnings` box inside its content. */
  const scrollRef = useRef<ScrollView | null>(null);
  const notesY = useRef<number | null>(null);

  // Drag bookkeeping (dragStart / dragEnd) bypasses the busy guard: a pending drag snapshot must always be closed, or it leaks into undo.
  const dispatch = (action: StairEditorAction) => { if (busy && action.type !== 'dragStart' && action.type !== 'dragEnd') return; setState((s) => stairEditorReducer(s, action, ctx)); };
  const say = (text: string) => { announce(text); setAnnounceText((a) => ({ n: a.n + 1, text })); };

  const d = state.draft;
  // The plan and the 3B default camera are aligned to the walls: one angle per home, never per draft.
  const viewAngle = useMemo(() => homeViewAngle(planInput(home)), [home.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The plan preview: the home with this stair's STAIR row replaced by the draft (or the draft appended for a new stair).
  const draftHome = useMemo(() => {
    if (!state.lowerSpaceId || !state.upperSpaceId) return home;
    const row = { id: state.connectionId ?? DRAFT_ID, kind: 'STAIR' as const, openingAId: null, openingBId: null, params: state.draft as unknown as Record<string, unknown>,
      source: 'USER' as const, spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId, stale: false };
    return { ...home, connections: state.connectionId ? home.connections.map((c) => (c.id === state.connectionId ? row : c)) : [...home.connections, row] } as HomeDetail;
  }, [home, state.draft, state.lowerSpaceId, state.upperSpaceId, state.connectionId]);
  const draftMessage = useMemo(() => (state.lowerSpaceId && state.upperSpaceId
    ? { connectionId: state.connectionId, params: state.draft as unknown, spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId,
      // The page refetches its cached home when this differs from its own (after "Align to floor" the floor heights changed).
      ...(home.updatedAt ? { homeUpdatedAt: home.updatedAt } : {}) } : null),
  [state.draft, state.lowerSpaceId, state.upperSpaceId, state.connectionId, home.updatedAt]);
  const latestDraft = useRef(draftMessage);
  useEffect(() => { latestDraft.current = draftMessage; }, [draftMessage]);
  const sendDraft = useCallback(() => {
    const m = latestDraft.current;
    if (!m) return;
    revRef.current += 1;
    setSentRev(revRef.current);
    webRef.current?.sendToPage({ type: 'homeStair/draft', rev: revRef.current, ...m });
  }, []);
  // Trailing 150 ms debounce: only the latest draft is posted (the page ignores it before it is ready; onReady resends).
  // Nothing is sent while the Plan tab is active; switching to 3B sends the latest draft once.
  // While the stair is dragged in 3B the draft goes out at most every 150 ms (the leading timer is kept) instead of waiting for the finger to rest.
  const dragging3d = useRef(false);
  const dragTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (dragTimer.current !== null) clearTimeout(dragTimer.current); }, []);
  useEffect(() => {
    if (!opened3d || !show3d) return;
    if (dragging3d.current) {
      if (dragTimer.current === null) dragTimer.current = setTimeout(() => { dragTimer.current = null; sendDraft(); }, DRAFT_DEBOUNCE_MS);
      return;
    }
    const timer = setTimeout(sendDraft, DRAFT_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftMessage, opened3d, show3d, sendDraft]);
  // The tick belongs to one page instance: reset it whenever the page is not ready (first mount, reload, remount).
  // P3-6h: the 3B camera azimuth the page reports; the arrows follow the screen while 3B shows (null until the first report).
  const cameraAzimuth = useRef<number | null>(null);
  const resetApplied = useCallback(() => { setAppliedRev(0); cameraAzimuth.current = null; }, []);
  const onCameraAzimuth = useCallback((azimuth: number) => { cameraAzimuth.current = azimuth; }, []);
  // The arrow buttons: a press nudges once; holding repeats every 120 ms until the finger lifts.
  const nudgeNow = (dir: 'left' | 'right' | 'up' | 'down') => dispatch(nudgeFor(dir, show3d ? '3d' : 'plan', cameraAzimuth.current, undefined, viewAngle));
  const nudgeLatest = useRef(nudgeNow);
  useEffect(() => { nudgeLatest.current = nudgeNow; });
  const holdTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopHold = useCallback(() => { if (holdTimer.current !== null) clearInterval(holdTimer.current); holdTimer.current = null; }, []);
  useEffect(() => stopHold, [stopHold]);
  const startHold = (dir: 'left' | 'right' | 'up' | 'down') => {
    stopHold();
    nudgeLatest.current(dir);
    holdTimer.current = setInterval(() => nudgeLatest.current(dir), NUDGE_REPEAT_MS);
  };
  const choosePreview = (next: 'plan' | '3d') => { setPreview(next); if (next === '3d') { setOpened3d(true); if (previewFailed.current) { previewFailed.current = false; setPreviewTry((n) => n + 1); } } };
  const levelOf = (id: string | null) => home.spaces.find((x) => x.id === id)?.levelId;
  const lowerLevel = levelOf(state.lowerSpaceId);
  const upperLevel = levelOf(state.upperSpaceId);
  const planLevelId = (view === 'lower' ? lowerLevel : upperLevel) ?? undefined;
  const stairId = state.connectionId ?? DRAFT_ID;

  // P3-6h h3.1: the 3B level chips: "Tümü" plus every level from the stair's lower to its upper one.
  const chipLevels = useMemo(() => {
    const sorted = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
    const lo = sorted.findIndex((l) => l.id === lowerLevel);
    const hi = sorted.findIndex((l) => l.id === upperLevel);
    if (lo < 0) return [];
    return hi >= lo ? sorted.slice(lo, hi + 1) : [sorted[lo]!];
  }, [home.levels, lowerLevel, upperLevel]);
  const activeChip = chip === 'all' ? 'all' : chipLevels.some((l) => l.id === chip) ? chip : (chipLevels[0]?.id ?? 'all');
  // The camera frame comes from the spaces only (the page derives it from `focus`): a level chip frames that level's room, "Tümü" the pair.
  const focusKind: 'pair' | 'lower' | 'upper' = activeChip !== 'all' && activeChip === lowerLevel ? 'lower' : activeChip !== 'all' && activeChip === upperLevel ? 'upper' : 'pair';
  const viewMessage = useMemo(() => ({
    type: 'homeStair/view' as const, levelId: activeChip === 'all' ? (upperLevel ?? lowerLevel ?? null) : activeChip,
    mode: activeChip === 'all' ? ('upTo' as const) : ('only' as const), focus: focusKind,
  }), [activeChip, upperLevel, lowerLevel, focusKind]);
  const latestView = useRef(viewMessage);
  useEffect(() => { latestView.current = viewMessage; }, [viewMessage]);
  const sendView = useCallback(() => { webRef.current?.sendToPage(latestView.current); }, []);
  // The view goes out on every change while 3B is showing, on switching to 3B and after every `ready` (the page keeps no view across a reload).
  useEffect(() => { if (opened3d && show3d) sendView(); }, [viewMessage, opened3d, show3d, sendView]);
  const handleReady = useCallback(() => { sendDraft(); sendView(); }, [sendDraft, sendView]);

  // P3-6h h3.2: the plan extent is frozen per (lower level, upper level): moving the stair never rescales the plan.
  // A rebase (409 reload) re-keys it too: the re-placed rooms must not be clipped by an extent computed from the old home.
  const [rebases, setRebases] = useState(0);
  const extentKey = `${lowerLevel ?? ''}|${upperLevel ?? ''}|${rebases}|${home.updatedAt}`;
  const computeExtent = (): PlanBounds | undefined => editorFitExtent(planInput(draftHome), [lowerLevel, upperLevel], stairFootprintOn(planInput(draftHome), lowerLevel, stairId), 1, viewAngle) ?? undefined;
  const [frozen, setFrozen] = useState<{ key: string; extent: PlanBounds | undefined }>(() => ({ key: extentKey, extent: computeExtent() }));
  if (frozen.key !== extentKey) setFrozen({ key: extentKey, extent: computeExtent() });
  const fitExtent = frozen.extent;
  // The stair as the home derives it (railings with their auto-wall report, overlap) for the info rows.
  const derived = useMemo(() => homeStairs(draftHome as unknown as HomeStairsInput).find((st) => st.connectionId === stairId) ?? null, [draftHome, stairId]);
  const placement = stairEditorPlacement(state, ctx);
  const stepsSum = stairEditorStepsSum(state, ctx);
  const changed = JSON.stringify([state.draft, state.lowerSpaceId, state.upperSpaceId]) !== initial;
  const requestClose = () => { if (busy) return; if (changed) setConfirmDiscard(true); else onClose(); };
  const rise = stairEditorRise(state, ctx);
  const latest = useRef({ dispatch, d: state.draft, rise, s: state });
  useEffect(() => { latest.current = { dispatch, d: state.draft, rise, s: state }; });
  // Trailing throttle of the state the solid check judges while dragging; the pending timer never outlives the drag.
  useEffect(() => {
    if (!dragging) { if (solidTimer.current !== null) { clearTimeout(solidTimer.current); solidTimer.current = null; } return; }
    if (solidTimer.current === null) solidTimer.current = setTimeout(() => { solidTimer.current = null; setThrottled(latest.current.s); }, SOLID_DRAG_THROTTLE_MS);
  }, [state, dragging]);
  useEffect(() => () => { if (solidTimer.current !== null) clearTimeout(solidTimer.current); }, []);
  // E22d: while a stair is dragged the full solid check (walls, columns, rails) judges a copy of the state that is refreshed at most every
  // SOLID_DRAG_THROTTLE_MS (the last verdict stays in between); the exact check runs on the live state as soon as the finger lifts.
  const judged = dragging ? throttled : state;
  const validation = useMemo(() => stairEditorValidation(judged, ctx), [judged, ctx]);
  const savePayload = useMemo(() => stairEditorSavePayload(judged, ctx), [judged, ctx]);
  // P3-6n: only wall/column conflicts block: Save turns into "N çakışma var, yine de kaydet" and asks first.
  const onlySolid = useMemo(() => stairEditorOnlySolidConflicts(judged, ctx), [judged, ctx]);
  const ackPayload = useMemo(() => (onlySolid ? stairEditorSavePayload(judged, ctx, { acknowledgeConflicts: true }) : null), [onlySolid, judged, ctx]);
  const solidList = useMemo(() => (onlySolid ? stairEditorSolidConflictList(judged, ctx) : []), [onlySolid, judged, ctx]);
  const warnings = stairEditorWarnings(state, ctx);
  const readOnly = stairEditorReadOnly(state);
  const canDrag = !readOnly && !!state.lowerSpaceId && !!state.upperSpaceId;
  const overlaps = placement.overlapsOther || (derived?.warnings.some((w) => w.code === 'STAIR_OVERLAP') ?? false);
  // P3-6k: both are errors (Save stays off): the lower room has no stairs, or another stair is in the way.
  const notEligible = !readOnly && validation.issues.some((i) => i.code === 'STAIR_ROOM_NOT_ELIGIBLE');
  // Comfort warnings stay warnings; the 'info' ones (floor mismatch) are notes with their own rows.
  const comfort = warnings.filter((w) => w.severity !== 'info' && w.code !== 'STAIR_OVERLAP');
  const infos = warnings.filter((w) => w.severity === 'info');
  // A side railing, baluster or newel in or behind a wall: shown next to NO_FIT in Placement, where its auto-wall button is (once, like Align).
  const railInWall = comfort.some((w) => w.code === 'RAILING_IN_WALL');
  const canAutoWall = !readOnly && stairEditorCanUseAutoWall(state);
  // P3-6l: the lower room's scanned stair boxes suggest a stair; computed for the two rooms only (the style of the draft is kept by the reducer).
  const hasScan = !readOnly && stairEditorHasScan(state, ctx);
  // Read with the draft's riser count (the reading keeps it): the button and the notes then say what the press will do.
  const scanRisers = state.draft.riserCount;
  const scan = useMemo(() => (hasScan ? stairScanPreview(ctx, state.lowerSpaceId, state.upperSpaceId, scanRisers) : null), [hasScan, ctx, state.lowerSpaceId, state.upperSpaceId, scanRisers]);
  const scanNotes = scan
    ? stairScanNotes(scan).filter((r) => r.code !== 'TREAD_ESTIMATED' || !scan.homeParams).map((r) => t(`homes.stairs.editor.scan.reason.${r.code}`, { value: r.value, cm: Math.round(Math.abs(r.value ?? 0) * 100), pct: Math.round((r.value ?? 0) * 100) })).join('; ')
    : '';
  // The suggestion's tread depth was guessed, not measured (a winder turn in a short hall): its own warning line, and the reason list leaves it out.
  const scanTread = scan ? stairScanEstimatedTread(scan) : null;
  const autoWall = derived?.railings?.autoWall;
  const hasAutoWall = !!autoWall && (autoWall.left || autoWall.right || autoWall.inner || autoWall.outer);
  // P3-6m: a wall handrail was chosen on a side that stands against no wall: nothing is drawn there.
  const noWallRail = !!derived?.railings?.paths.some((q) => q.kind === 'wall' && q.wallSupport?.supported === false);
  const metres = (n: number) => Math.abs(n).toFixed(2).replace('.', i18n.language === 'tr' ? ',' : '.');
  const spaceById = (id: string | null) => home.spaces.find((x) => x.id === id);
  const spaceName = (id: string | null) => spaceById(id)?.room.name ?? t('homes.stairs.unknownSpace');
  /** "Zemine hizala" needs a reference floor: another placed room on the space's level (none: the button is hidden). */
  const canAlign = (spaceId: string) => { const sp = spaceById(spaceId); return !!sp && levelFloorReference(planInput(home), sp.levelId, sp.id) !== null; };
  const alignOf = align ? spaceById(align) : undefined;
  const alignOthers = align
    ? home.connections.filter((c) => c.kind === 'STAIR' && !c.stale && c.id !== state.connectionId && (c.spaceAId === align || c.spaceBId === align))
      .map((c) => t('homes.stairs.row', { lower: spaceName(c.spaceAId), upper: spaceName(c.spaceBId) }))
    : [];
  const v2 = stairEditorV2View(state);
  const compliance = stairEditorCompliance(state, ctx, { hasLift });
  // A scan-seeded stair (CAPTURE with measurements) can be saved as it is: the PATCH turns it into the user's own (source USER).
  // The engine's payload is null while nothing changed, so the unedited estimate builds its own (same params, same spaces).
  const storedRow = state.connectionId ? home.connections.find((c) => c.id === state.connectionId && c.kind === 'STAIR') : undefined;
  const estimated = !!storedRow && isEstimatedStair(storedRow) && !readOnly;
  const payload = savePayload ?? ackPayload
    ?? (estimated && state.lowerSpaceId && state.upperSpaceId && validation.ok
      ? { params: state.draft, spaceAId: state.lowerSpaceId, spaceBId: state.upperSpaceId }
      : null);
  const duplicate = stairEditorDuplicatePair(state, ctx);
  const excluded = home.spaces.filter((s) => !stairEligible(s)).length;
  const hasSteps = d.steps !== undefined;
  const isNew = state.connectionId === null;
  const L = (k: string, o?: Record<string, unknown>) => t(`homes.stairs.editor.${k}`, o);
  const overlapId = placement.overlapOtherId ?? derived?.warnings.find((w) => w.code === 'STAIR_OVERLAP')?.otherConnectionId;
  const overlapRow = overlapId ? home.connections.find((c) => c.id === overlapId) : undefined;
  const overlapText = overlapRow ? L('overlapWith', { other: t('homes.stairs.row', { lower: spaceName(overlapRow.spaceAId), upper: spaceName(overlapRow.spaceBId) }) }) : L('warn.STAIR_OVERLAP');
  const hallOf = hall ? spaceById(hall) : undefined;
  /** The home has no stair room at all: a new stair says so and offers the button for the room it starts in. */
  const noStairRoom = !home.spaces.some((s) => stairEligible(s) && isStairRoom(s));
  const field = (path: string | number | undefined) => L(`fields.${fieldOf(path)}`);
  // P3-6n (as on the web): rooms scanned inside each other, by space id -> the other room's id; named next to a solid conflict.
  const nestedWith = useMemo(() => {
    const m = new Map<string, string>();
    for (const pair of nestedPairs(draftHome as unknown as HomePlanInput)) { m.set(pair.aId, pair.bId); m.set(pair.bId, pair.aId); }
    return m;
  }, [draftHome]);
  const nestedLine = (spaceId: string | null | undefined) => {
    const other = spaceId ? nestedWith.get(spaceId) : undefined;
    return other ? L('nestedWith', { other: spaceName(other) }) : null;
  };
  const solidPart = (part: string) => L(part === 'interior-wall' ? 'solidPartInterior' : part === 'column' ? 'solidPartColumn' : part === 'shared-wall' ? 'solidPartShared' : 'solidPartWall');
  // 'wall:2' -> 'duvar 3' (the room's walls are numbered from 1), else what the stair runs into.
  const solidWhere = (c: { wall?: string; part: string }) => (c.wall?.startsWith('wall:') ? L('solidWallN', { n: Number(c.wall.slice(5)) + 1 }) : solidPart(c.part));
  const solidRows = solidList.map((c, n) => {
    const sp = draftHome.spaces.filter((x) => x.room.name === c.room);
    return { key: `${c.room}-${c.wall ?? c.part}-${n}`, text: `${c.room}: ${solidWhere(c)}`, note: nestedLine((sp.find((x) => nestedWith.has(x.id)) ?? sp[0])?.id) };
  });
  const issueText = (issue: (typeof validation.issues)[number]) => (issue.code === 'STAIR_OVERLAP' ? L('issueOverlap')
    : issue.code === 'STAIR_ROOM_NOT_ELIGIBLE' ? L('issueRoomNotEligible')
    : issue.code === 'STAIR_FOOTPRINT_OUTSIDE_ROOM' ? L('issueFootprintOutside')
    : issue.code === 'STAIR_SOLID_CONFLICT' ? L('issueSolid', { part: solidPart(issue.conflict?.obstaclePart ?? ''), room: spaceName(issue.conflict?.spaceId ?? null) })
    : issue.code === 'STAIR_GEOMETRY_UNRESOLVED' ? L('issueSolidUnresolved')
    : L(`issues.${issue.code === 'FLOOR_HEIGHT' || issue.code === 'SPACES_MISSING' || issue.code === 'RISER_LIMIT' ? issue.code : 'SCHEMA'}`, { field: field(issue.path[0]) }));
  // Kaydet is off because of blocking issues: say so next to it (the issue list can be out of view while scrolling).
  const saveBlockedTexts = !readOnly && stairEditorDirty(state) && !payload ? [...new Set(validation.issues.map(issueText))] : [];
  const noFit = placement.fitsLower === false;
  const topOutside = placement.topEdgeInUpper === false;
  const mismatchText = (w: StairWarning) => L(`info.floorMismatch.${w.side ?? 'lower'}${w.value < 0 ? 'Below' : 'Above'}`, { value: metres(w.value) });
  // The notes summary under the plan: how many notes there are and the most important one (does not fit / floor mismatch first).
  const noteCount = (noFit ? 1 : 0) + (topOutside ? 1 : 0) + (overlaps ? 1 : 0) + (notEligible ? 1 : 0) + comfort.length + infos.length;
  const firstNote = (notEligible ? L('notEligibleNote') : overlaps ? overlapText : noFit ? L('placement.noFit') : railInWall ? L('warn.RAILING_IN_WALL') : infos[0] ? mismatchText(infos[0]) : topOutside ? L('placement.topOutside') : comfort[0] ? warningText(t, comfort[0]) : '').replace(/[.\u3002]$/, '');
  const jumpToNotes = () => { if (notesY.current !== null) scrollRef.current?.scrollTo({ y: Math.max(0, notesY.current - spacing[2]), animated: true }); };
  const notesSummary = noteCount > 0 ? <Pressable testID="stair-summary" accessibilityRole="button" accessibilityLabel={L('summaryLabel', { count: noteCount, first: firstNote })} accessibilityHint={L('summaryHint')} onPress={jumpToNotes}
    style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing[3], paddingVertical: spacing[2], borderRadius: radii.md, borderWidth: 1, borderColor: overlaps || notEligible ? colors.danger : colors.warning, backgroundColor: colors.copper[100] }}>
    <Text testID="stair-summary-text" numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('summary', { count: noteCount, first: firstNote })}</Text>
  </Pressable> : null;

  function gone() {
    toast.show(t('homes.stairs.gone'));
    void queryClient.invalidateQueries({ queryKey: homeKey(home.id) });
    onClose();
  }
  async function rebase(): Promise<void> {
    const fresh = await fetchHome(home.id);
    queryClient.setQueryData(homeKey(home.id), fresh);
    const freshCtx = stairContext(fresh);
    const row = state.connectionId ? fresh.connections.find((c) => c.id === state.connectionId && c.kind === 'STAIR') : undefined;
    if (state.connectionId && !row) { toast.show(t('homes.stairs.gone')); onClose(); return; }
    const base = createStairEditorState(freshCtx, row ? { connection: { id: row.id, spaceAId: row.spaceAId, spaceBId: row.spaceBId, params: row.params } } : {});
    if (!mounted.current) return;
    setState((cur) => ({ ...base, draft: cur.draft, lowerSpaceId: cur.lowerSpaceId, upperSpaceId: cur.upperSpaceId }));
    setRebases((n) => n + 1);
    setError(L('errors.conflict'));
  }
  async function save() {
    if (!payload || busy) return;
    setBusy(true); setError('');
    try {
      const body = { params: payload.params as unknown as Record<string, unknown>, spaceAId: payload.spaceAId, spaceBId: payload.spaceBId, baseUpdatedAt: home.updatedAt, ...('acknowledgeConflicts' in payload && payload.acknowledgeConflicts ? { acknowledgeConflicts: true as const } : {}) };
      if (state.connectionId) await updateStair(home.id, state.connectionId, body); else await addStair(home.id, body);
      announce(t('homes.stairs.saved'));
      onClose();
    } catch (reason) {
      const mapped = stairWriteError(reason);
      try {
        if (mapped.kind === 'gone') gone();
        else if (mapped.kind === 'conflict') await rebase();
        else if (mapped.kind === 'downgrade') setError(L('errors.downgrade'));
        else setError(mapped.kind === 'params' ? L('errors.params', { field: field(mapped.path[0]) }) : mapped.kind === 'floorHeight' ? L('errors.floorHeight') : mapped.kind === 'overlap' ? L('errorOverlap') : mapped.kind === 'roomNotEligible' ? L('errorRoomNotEligible') : mapped.kind === 'footprintOutside' ? L('issueFootprintOutside') : mapped.kind === 'solid' ? L('errorSolid') : mapped.kind === 'solidUnresolved' ? L('errorSolidUnresolved') : mapped.kind === 'invalid' ? L('errors.invalid') : t('common.error'));
      } catch { if (mounted.current) setError(t('common.error')); }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function remove() {
    if (!state.connectionId || removing.current) return;
    removing.current = true;
    try { await deleteStair(home.id, state.connectionId); announce(t('homes.stairs.deleted')); onClose(); }
    catch (reason) {
      if (stairWriteError(reason).kind === 'gone') gone(); else toast.show(t('common.error'));
    } finally { removing.current = false; if (mounted.current) setConfirmDelete(false); }
  }

  /** P3-6h h3.2: the plan reports the raw finger point; the stair follows it by the offset it was grabbed at. A cancel keeps the last position. */
  const onStairDrag = useCallback((point: Vec2, phase: StairDragPhase) => {
    const { dispatch: run, d: draft, rise: r } = latest.current;
    if (phase === 'start') { setThrottled(latest.current.s); setDragging(true); }
    else if (phase === 'end' || phase === 'cancel') setDragging(false);
    if (phase === 'start') {
      run({ type: 'dragStart' });
      const c = r ? stairFootprintCentre(draft, r.lowerY, r.upperY) : point;
      dragOffset.current = [c[0] - point[0], c[1] - point[1]];
      dragLast.current = c;
      return;
    }
    if (phase === 'cancel') { run({ type: 'dragEnd' }); return; }
    const target: Vec2 = [point[0] + dragOffset.current[0], point[1] + dragOffset.current[1]];
    // A move to where the stair already is (a click without a drag) is not sent: float noise there would count as a change.
    if (Math.abs(target[0] - dragLast.current[0]) > 1e-9 || Math.abs(target[1] - dragLast.current[1]) > 1e-9) {
      dragLast.current = target;
      run({ type: 'moveCentreTo', point: target });
    }
    // 'end' carries the last point: it is applied first (it may be the first real move), then the pending undo snapshot is dropped.
    if (phase === 'end') run({ type: 'dragEnd' });
  }, []);
  /** P3-6h: the same drag from the 3B page (`homeStair/drag`); the draft goes out throttled while it lasts. */
  const onStair3dDrag = useCallback((point: Vec2, phase: StairDragPhase) => {
    dragging3d.current = phase === 'start' || phase === 'move';
    onStairDrag(point, phase);
  }, [onStairDrag]);
  const pickSpace = (which: 'lower' | 'upper', id: string) => {
    // P3-6h: choosing a room shows its level alone in 3B and frames that room.
    const chosen = spaceById(id);
    if (chosen) setChip(chosen.levelId);
    dispatch(which === 'lower' ? { type: 'setSpaces', lowerSpaceId: id, upperSpaceId: state.upperSpaceId } : { type: 'setSpaces', lowerSpaceId: state.lowerSpaceId, upperSpaceId: id });
  };
  /** "Zemine hizala": the space's floor moves to the level's reference; a stale base answers 409 (reload, keep the draft). */
  async function alignSpace() {
    if (!alignOf || busy) return;
    const reference = levelFloorReference(planInput(home), alignOf.levelId, alignOf.id);
    if (reference === null) { setAlign(null); return; } // no other room on the level: nothing to align to (close the confirm)
    setBusy(true); setError('');
    try {
      await updateHomeSpace(home.id, alignOf.id, { elevation: reference, baseUpdatedAt: home.updatedAt });
      if (mounted.current) setAlign(null);
      say(L('aligned'));
    } catch (reason) {
      if (mounted.current) setAlign(null);
      const mapped = stairWriteError(reason);
      try {
        // A 404 here is the space (or home) PATCH, not the stair: the editor stays open and shows the generic error.
        if (mapped.kind === 'conflict') await rebase();
        else if (mapped.kind === 'gone') toast.show(t('common.error'));
        else setError(t('common.error'));
      } catch { if (mounted.current) setError(t('common.error')); }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  /** "Merdiven odası yap": the space PATCH sets kind STAIR_HALL; a stale base answers 409 (reload, keep the draft). */
  async function makeHall() {
    if (!hallOf || busy) return;
    setBusy(true); setError('');
    try {
      await updateHomeSpace(home.id, hallOf.id, { kind: 'STAIR_HALL', baseUpdatedAt: home.updatedAt });
      if (mounted.current) setHall(null);
      say(L('hallMade'));
    } catch (reason) {
      if (mounted.current) setHall(null);
      const mapped = stairWriteError(reason);
      try {
        if (mapped.kind === 'conflict') await rebase();
        else setError(t('common.error'));
      } catch { if (mounted.current) setError(t('common.error')); }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const widthM = d.width;
  const stepper = (id: string, name: string, valueText: string, min: number, max: number, value: number, step: number, set: (v: number) => StairEditorAction, disabled = false, help?: string, unit: StepperUnit = 'cm') =>
    <Stepper key={id} id={id} name={name} help={help} valueText={valueText} canDec={!disabled && value > min + EPS} canInc={!disabled && value < max - EPS}
      onDec={() => dispatch(set(round3(value - step)))} onInc={() => dispatch(set(round3(value + step)))}
      {...(disabled ? {} : { entry: entryOf(unit, value, min, max, step, (v) => dispatch(set(v))) })} />;
  const cm = (m: number) => L('cm', { value: Math.round(m * 100) });
  const riserCm = rise && rise.rise >= 0.1 && !hasSteps ? Math.round((rise.rise / d.riserCount) * 1000) / 10 : null;

  const tickVisible = show3d && sentRev > 0 && appliedRev >= sentRev;
  // P3-6k: with the plan pinned above the scroll view, the view toggles hide and return with the top bar; in the scroll content they scroll away on their own.
  const hide = (row: ReactElement) => showPanel ? <HidingRow progress={bar.progress}>{row}</HidingRow> : row;
  const planView = <View testID="stair-plan" style={{ gap: spacing[2] }}>
    {pinned && can3d && hide(<View testID="stair-preview-switch" accessibilityRole="radiogroup" accessibilityLabel={L('previewLabel')} style={{ flexDirection: 'row', gap: spacing[2], alignItems: 'center' }}>
      <View style={{ flex: 1 }}><Radio testID="stair-preview-plan" label={L('viewPlan')} checked={preview === 'plan'} onPress={() => choosePreview('plan')} /></View>
      <View style={{ flex: 1 }}><Radio testID="stair-preview-3d" label={L('view3d')} checked={preview === '3d'} onPress={() => choosePreview('3d')} /></View>
      {tickVisible && <Text testID="stair-draft-tick" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{'\u2713 '}{L('draftUpdated')}</Text>}
    </View>)}
    {show3d && chipLevels.length > 0 && <View testID="stair-level-chips" accessibilityRole="radiogroup" accessibilityLabel={L('levelsLabel')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      <View style={{ flexGrow: 1, minWidth: 84 }}><Radio testID="stair-level-chip-all" label={L('levelAll')} checked={activeChip === 'all'} onPress={() => setChip('all')} /></View>
      {chipLevels.map((l) => <View key={l.id} style={{ flexGrow: 1, minWidth: 84 }}>
        <Radio testID={`stair-level-chip-${l.id}`} label={l.name} checked={activeChip === l.id} onPress={() => setChip(l.id)} />
      </View>)}
    </View>}
    {!show3d && <>
      {hide(<View testID="stair-plan-view" accessibilityRole="radiogroup" accessibilityLabel={L('placement.view')} style={{ flexDirection: 'row', gap: spacing[2] }}>
        {(['lower', 'upper'] as const).map((v) => <View key={v} style={{ flex: 1 }}>
          <Radio testID={`stair-plan-view-${v}`} label={L(v === 'lower' ? 'placement.viewLower' : 'placement.viewUpper')} checked={view === v} onPress={() => setView(v)} />
        </View>)}
      </View>)}
      <HomeFloorPlan home={draftHome} levelId={planLevelId} viewAngle={viewAngle} onScrollLock={pinned ? undefined : planScroll.onMultiTouch} {...(fitExtent ? { fitExtent } : {})}
        onPlanPress={(point) => dispatch({ type: 'moveCentreTo', point })} {...(canDrag ? { dragStairId: stairId, onStairDrag } : {})} />
      {canDrag && <Text testID="stair-drag-hint" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{L('placement.dragHint')}</Text>}
    </>}
    {/* Rotating to landscape and back unmounts this branch (landscape has no 3B), so the WebView may remount; accepted, the tick resets via onNotReady. */}
    {pinned && opened3d && can3d && <View testID="stair-3d" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={show3d ? { width: '100%', aspectRatio: 1.25, borderRadius: radii.md, overflow: 'hidden' } : { display: 'none' }}>
      <PreviewBoundary key={previewTry} onFail={() => { previewFailed.current = true; }} fallback={<Text testID="stair-3d-failed" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], padding: spacing[3] }}>{L('previewFailed')}</Text>}>
        <Suspense fallback={null}>
          <PanelWebView bare prefix={`/embed/home/${home.id}`} path={`/embed/home/${home.id}?editor=1`} title={L('view3d')} close={noop}
            handleRef={webRef} onReady={handleReady} onNotReady={resetApplied} onDraftApplied={setAppliedRev} onCameraAzimuth={onCameraAzimuth} {...(canDrag ? { onStairDrag: onStair3dDrag } : {})} />
        </Suspense>
      </PreviewBoundary>
    </View>}
    {show3d && canDrag && <Text testID="stair-drag-hint-3d" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{L('placement.dragHint3d')}</Text>}
  </View>;
  const move = (id: string, glyph: string, label: string, dir: 'left' | 'right' | 'up' | 'down') =>
    <Button key={id} testID={`stair-${id}`} size="sm" variant="secondary" accessibilityLabel={label} delayLongPress={NUDGE_HOLD_DELAY_MS}
      onPress={() => nudgeNow(dir)} onLongPress={() => startHold(dir)} onPressOut={stopHold}>{glyph}</Button>;

  return <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={requestClose}>
    <GestureHandlerRootView style={{ flex: 1 }}>
    <View testID="stair-editor" accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.ink[50] }}>
      <HidingBar style={bar.barStyle} slideStyle={bar.slideStyle} title={L(isNew ? 'titleNew' : 'titleEdit')} onBack={requestClose} />
      {showPanel && <View testID="stair-plan-panel" style={{ alignItems: 'center', paddingHorizontal: spacing.gutter, paddingTop: spacing[2] }}>
        <View style={{ width: '100%', maxWidth: planMaxWidth }}>{planView}</View>
      </View>}
      {showPanel && notesSummary && <View style={{ alignItems: 'center', paddingHorizontal: spacing.gutter, paddingTop: spacing[2] }}>
        <View style={{ width: '100%', maxWidth: planMaxWidth }}>{notesSummary}</View>
      </View>}
      <Animated.ScrollView ref={scrollRef} testID="stair-editor-scroll" onScroll={bar.onScroll} scrollEventThrottle={16} automaticallyAdjustKeyboardInsets scrollEnabled={pinned ? undefined : planScroll.scrollEnabled} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[5], paddingBottom: spacing[12] }}>
        {!showPanel && notesSummary}
        {!showPanel && planView}
        {estimated && <Text testID="stair-estimated-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('estimatedNote')}</Text>}
        {readOnly && <View testID="stair-readonly-banner" accessibilityRole="alert" style={{ gap: spacing[2], padding: spacing[3], borderRadius: radii.md, backgroundColor: colors.copper[100] }}>
          <Text testID="stair-readonly-text" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L(`v2.readOnly.${readOnly.reason}`)}</Text>
          {readOnly.reason === 'INVALID' && <Button testID="stair-replace-defaults" variant="secondary" onPress={() => dispatch({ type: 'replaceWithDefaults' })}>{L('v2.readOnly.replace')}</Button>}
        </View>}
        <StairDisabledContext.Provider value={!!readOnly}>
        <PresetsRow canUndo={stairEditorCanUndo(state)} disabled={!!readOnly || busy}
          onApply={(id: StairPresetId) => { dispatch({ type: 'applyPreset', id }); say(L('presetApplied', { name: L(`preset.${id}.name`) })); }}
          onUndo={() => { dispatch({ type: 'undo' }); say(L('undone')); }} />
        <Text testID="stair-announce" accessibilityLiveRegion="polite" key={announceText.n} style={{ height: 1, opacity: 0 }}>{announceText.text}</Text>
        {noStairRoom && <Text testID="stair-no-stair-room" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L('noStairRoom')}</Text>}
        <SpacePicker id="lower" title={L('lowerSpace')} home={home} selectedId={state.lowerSpaceId} otherId={state.upperSpaceId}
          onPick={(id) => pickSpace('lower', id)} onMakeHall={(id) => setHall(id)} />
        <SpacePicker id="upper" title={L('upperSpace')} home={home} selectedId={state.upperSpaceId} otherId={state.lowerSpaceId}
          onPick={(id) => pickSpace('upper', id)} />
        {excluded > 0 && <Text testID="stair-excluded-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('excluded', { count: excluded })}</Text>}

        <Choice id="type" label={L('type')} value={d.type}
          options={TYPES.map((type) => ({ value: type, ...cardOf(t, type) }))}
          onPick={(type) => dispatch({ type: 'setType', value: type })} />

        <View testID="stair-measurements" style={{ gap: spacing[3] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('measurements')}</Text>
          {!radial && stepper('width', L('width'), cm(widthM), 0.5, 3, widthM, 0.05, (v) => ({ type: 'setWidth', value: v }), false, 'width')}
          {!hasSteps && stepper('riserCount', L('riserCount'), L('count', { count: d.riserCount }), 2, 40, d.riserCount, 1, (v) => ({ type: 'setRiserCount', value: v }), false, 'riserCount', 'count')}
          {!hasSteps && !radial && stepper('treadDepth', L('treadDepth'), cm(d.treadDepth), 0.15, 0.5, d.treadDepth, 0.01, (v) => ({ type: 'setTreadDepth', value: v }), false, 'treadDepth')}
          {hasSteps && <Text testID="stair-steps-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('stepsMode', { count: d.steps!.length })}</Text>}
          {d.type !== 'STRAIGHT' && !radial && <>
            {stepper('flightSplit', L('flightSplit'), L('count', { count: d.flightSplit ?? 1 }), 1, d.riserCount - 1, d.flightSplit ?? 1, 1, (v) => ({ type: 'setFlightSplit', value: v }), false, undefined, 'count')}
            {stepper('landingDepth', L('landingDepth'), cm(d.landingDepth ?? d.width), 0.5, 3, d.landingDepth ?? d.width, 0.05, (v) => ({ type: 'setLandingDepth', value: v }))}
            <View testID="stair-turn" accessibilityRole="radiogroup" style={{ gap: spacing[2] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L('turn')}</Text>
              <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                {(['LEFT', 'RIGHT'] as const).map((turn) => <View key={turn} style={{ flex: 1 }}>
                  <Radio testID={`stair-turn-${turn}`} label={L(turn === 'LEFT' ? 'left' : 'right')} checked={d.turn === turn} onPress={() => dispatch({ type: 'setTurn', value: turn })} />
                </View>)}
              </View>
            </View>
          </>}
          {riserCm !== null && <Text testID="stair-riser-height" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('riseHeight', { cm: riserCm })}</Text>}
        </View>

        <View testID="stair-placement" style={{ gap: spacing[2] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('placement.title')}</Text>
          <Text testID="stair-plan-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('placement.help')}</Text>
          <Button testID="stair-fit" variant="secondary" block disabled={!state.lowerSpaceId} onPress={() => dispatch({ type: 'fit' })}>{L('placement.fit')}</Button>
          {state.fitFailed && <Text testID="stair-fit-failed" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{state.fitBlockedBySolid ? L('fitBlocked') : L('placement.fitFailed')}</Text>}
          {hasScan && <View testID="stair-scan" style={{ gap: spacing[2] }}>
            <Button testID="stair-scan-apply" variant="secondary" block disabled={busy || !scan?.homeParams} onPress={() => { dispatch({ type: 'applyScan' }); say(L('scan.applied')); }}>{L('scan.button')}</Button>
            {scan && !scan.homeParams && <Text testID="stair-scan-none" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('scan.none', { reasons: scanNotes })}</Text>}
            {state.scanApplied && scan?.homeParams && <View testID="stair-scan-applied" style={{ gap: spacing[1] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('scan.applied')}</Text>
              {scanNotes !== '' && <Text testID="stair-scan-reasons" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{scanNotes}</Text>}
              {scanTread !== null && <Text testID="stair-scan-tread-estimated" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.warningText, fontWeight: typography.weights.medium }}>{L('scan.treadEstimated', { cm: Math.round(scanTread * 100) })}</Text>}
              {scan.riseMismatch !== undefined && scan.riseMismatch >= STAIR_SCAN_RISE_MISMATCH_NOTE && <Text testID="stair-scan-mismatch" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('scan.mismatch', { cm: Math.round(scan.riseMismatch * 100) })}</Text>}
            </View>}
          </View>}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            {move('nudge-left', '←', L('placement.left'), 'left')}
            {move('nudge-right', '→', L('placement.right'), 'right')}
            {move('nudge-up', '↑', L('placement.up'), 'up')}
            {move('nudge-down', '↓', L('placement.down'), 'down')}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
            <Button testID="stair-rotate" size="sm" variant="secondary" onPress={() => dispatch({ type: 'rotate', quarterTurns: 1 })}>{L(radial ? 'placement.rotate15' : 'placement.rotate')}</Button>
            {d.type !== 'STRAIGHT' && <Button testID="stair-flip" size="sm" variant="secondary" onPress={() => dispatch({ type: 'flip' })}>{L('placement.flip')}</Button>}
          </View>
          {(noFit || topOutside || railInWall || infos.length > 0 || overlaps || notEligible) && <View testID="stair-placement-notes" style={{ gap: spacing[2] }}>
            {notEligible && <View testID="stair-place-STAIR_ROOM_NOT_ELIGIBLE" style={{ gap: spacing[1] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontWeight: typography.weights.semibold }}>{`\u26A0 ${L('notEligibleNote')}`}</Text>
              {state.lowerSpaceId && <Button testID="stair-make-hall" size="sm" variant="secondary" disabled={busy} onPress={() => setHall(state.lowerSpaceId)}>{L('makeHall')}</Button>}
            </View>}
            {overlaps && <Text testID="stair-place-STAIR_OVERLAP" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontWeight: typography.weights.semibold }}>{`\u26A0 ${overlapText}`}</Text>}
            {noFit && <Text testID="stair-place-NO_FIT" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{`\u26A0 ${L('placement.noFit')}`}</Text>}
            {railInWall && <View testID="stair-place-RAILING_IN_WALL" style={{ gap: spacing[1] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{`\u26A0 ${L('warn.RAILING_IN_WALL')}`}</Text>
              {canAutoWall && <Button testID="stair-use-auto-wall" size="sm" variant="secondary" disabled={busy} onPress={() => { dispatch({ type: 'useAutoWall' }); say(L('useAutoWallDone')); }}>{L('useAutoWallButton')}</Button>}
            </View>}
            {topOutside && <Text testID="stair-place-TOP_OUTSIDE" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{`\u26A0 ${L('placement.topOutside')}`}</Text>}
            {infos.map((w) => <View key={`${w.code}-${w.spaceId ?? w.side ?? ''}`} testID={`stair-place-info-${w.code}`} style={{ gap: spacing[1] }}>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{mismatchText(w)}</Text>
              {w.spaceId && !readOnly && canAlign(w.spaceId) && <Button testID={`stair-align-${w.side ?? 'lower'}`} size="sm" variant="secondary" disabled={busy} onPress={() => setAlign(w.spaceId!)}>{L('alignButton')}</Button>}
            </View>)}
          </View>}
        </View>

        {d.type === 'STRAIGHT' && <View testID="stair-steps" style={{ gap: spacing[3] }}>
          <Button testID="stair-steps-toggle" variant="secondary" block accessibilityState={{ selected: hasSteps }} onPress={() => dispatch({ type: 'toggleSteps', value: !hasSteps })}>{L(hasSteps ? 'steps.toggleOff' : 'steps.toggle')}</Button>
          {hasSteps && <>
            {(allSteps ? d.steps! : d.steps!.slice(0, COLLAPSED_ROWS)).map((step, i) => {
              const n = i + 1;
              const last = i === d.steps!.length - 1;
              const name = (k: string) => `${L('steps.stepN', { n })}: ${L(`steps.${k}`)}`;
              const going = step.going;
              const flat = step.flatAfter ?? 0;
              return <View key={i} testID={`stair-step-${i}`} style={{ gap: spacing[2], padding: spacing[3], borderRadius: radii.md, borderWidth: 1, borderColor: colors.ink[200], backgroundColor: colors.white }}>
                <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('steps.stepN', { n })}</Text>
                <Stepper id={`step-${i}-rise`} name={name('rise')} valueText={L('cm', { value: cmText(step.rise) })} canDec={step.rise > 0.05 + EPS} canInc={step.rise < 0.4 - EPS}
                  onDec={() => dispatch({ type: 'editStep', index: i, patch: { rise: round3(step.rise - 0.005) } })} onInc={() => dispatch({ type: 'editStep', index: i, patch: { rise: round3(step.rise + 0.005) } })}
                  entry={entryOf('cm', step.rise, 0.05, 0.4, 0.005, (v) => dispatch({ type: 'editStep', index: i, patch: { rise: v } }))} />
                {going === undefined
                  ? <Button testID={`stair-step-${i}-going-add`} size="sm" variant="secondary" onPress={() => dispatch({ type: 'editStep', index: i, patch: { going: d.treadDepth } })}>{name('going')}</Button>
                  : <Stepper id={`step-${i}-going`} name={name('going')} valueText={L('cm', { value: cmText(going) })} canDec={going > 0.15 + EPS} canInc={going < 0.6 - EPS}
                    onDec={() => dispatch({ type: 'editStep', index: i, patch: { going: round3(going - 0.01) } })} onInc={() => dispatch({ type: 'editStep', index: i, patch: { going: round3(going + 0.01) } })}
                    entry={entryOf('cm', going, 0.15, 0.6, 0.01, (v) => dispatch({ type: 'editStep', index: i, patch: { going: v } }))} />}
                {last && going !== undefined && <Button testID={`stair-step-${i}-going-clear`} size="sm" variant="ghost" onPress={() => dispatch({ type: 'editStep', index: i, patch: { going: null } })}>{L('steps.noGoing')}</Button>}
                {!last && <Stepper id={`step-${i}-flat`} name={name('flat')} valueText={flat > 0 ? L('cm', { value: cmText(flat) }) : L('steps.none')} canDec={flat > 0} canInc={flat < 10 - EPS}
                  onDec={() => dispatch({ type: 'editStep', index: i, patch: { flatAfter: flat - 0.05 > 0.001 ? round3(flat - 0.05) : null } })} onInc={() => dispatch({ type: 'editStep', index: i, patch: { flatAfter: round3(flat + 0.05) } })}
                  entry={entryOf('cm', flat, 0, 10, 0.05, (v) => dispatch({ type: 'editStep', index: i, patch: { flatAfter: v > 0.001 ? v : null } }))} />}
                <Button testID={`stair-step-${i}-remove`} size="sm" variant="dangerOutline" disabled={d.steps!.length <= 1} accessibilityLabel={L('steps.remove', { n })} onPress={() => dispatch({ type: 'removeStep', index: i })}>{L('steps.remove', { n })}</Button>
              </View>;
            })}
            {d.steps!.length > COLLAPSED_ROWS && <Button testID="stair-steps-expand" variant="ghost" onPress={() => setAllSteps(!allSteps)}>{L(allSteps ? 'steps.collapse' : 'steps.showAll', { count: d.steps!.length })}</Button>}
            <Button testID="stair-step-add" variant="secondary" disabled={d.steps!.length >= 40} onPress={() => { setAllSteps(true); dispatch({ type: 'addStep' }); }}>{L('steps.add')}</Button>
            {stepsSum && <Text testID="stair-steps-sum" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('steps.sum', { sum: cmText(stepsSum.sum), rise: cmText(stepsSum.rise) })}</Text>}
          </>}
        </View>}

        {!readOnly && <>
          <SpiralSection d={d} dispatch={dispatch} />
          <MerdivenSection view={v2} dispatch={dispatch} />
          <GozSection view={v2} dispatch={dispatch} />
          <KorkulukSection view={v2} dispatch={dispatch} />
          <YonetmelikSection items={compliance} hasLift={hasLift} onHasLift={setHasLift} />
        </>}

        <View testID="stair-warnings" accessibilityLiveRegion="polite" onLayout={(event) => { notesY.current = event.nativeEvent.layout.y; }} style={{ gap: spacing[1] }}>
          <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{L('notes')}</Text>
          {placement.fitsLower === false && <Text testID="stair-warning-NO_FIT" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L('placement.noFit')}</Text>}
          {placement.topEdgeInUpper === false && <Text testID="stair-warning-TOP_OUTSIDE" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L('placement.topOutside')}</Text>}
          {comfort.length === 0 && !overlaps && !notEligible && placement.fitsLower !== false && placement.topEdgeInUpper !== false && <Text testID="stair-no-warnings" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('noNotes')}</Text>}
          {notEligible && <Text testID="stair-warning-STAIR_ROOM_NOT_ELIGIBLE" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{L('notEligibleNote')}</Text>}
          {overlaps && <Text testID="stair-warning-STAIR_OVERLAP" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{overlapText}</Text>}
          {comfort.map((w) => <Text key={w.code} testID={`stair-warning-${w.code}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{warningText(t, w)}</Text>)}
        </View>
        {(infos.length > 0 || hasAutoWall) && <View testID="stair-info" style={{ gap: spacing[2] }}>
          {infos.map((w) => <View key={`${w.code}-${w.spaceId ?? w.side ?? ''}`} testID={`stair-info-${w.code}`} style={{ gap: spacing[1] }}>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{mismatchText(w)}</Text>
          </View>)}
          {hasAutoWall && <Text testID="stair-info-autoWall" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('info.autoWall')}</Text>}
          {noWallRail && <Text testID="stair-info-noWall" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{L('info.noWall')}</Text>}
        </View>}
        </StairDisabledContext.Provider>
        {duplicate && <Text testID="stair-duplicate" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{L('duplicate')}</Text>}
        {validation.issues.map((issue, n) => <Fragment key={`${issue.code}-${n}`}>
          <Text testID={`stair-issue-${issue.code}`} accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{issueText(issue)}</Text>
          {issue.code === 'STAIR_SOLID_CONFLICT' && nestedLine(issue.conflict?.spaceId) !== null && <Text testID={`stair-issue-nested-${issue.conflict?.spaceId}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{nestedLine(issue.conflict?.spaceId)}</Text>}
        </Fragment>)}
        {saveBlockedTexts.length > 0 && <Text testID="stair-save-blocked" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger, fontWeight: typography.weights.semibold }}>{L('saveBlockedWhy')} {saveBlockedTexts.join(' · ')}</Text>}
        {!!error && <Text testID="stair-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{error}</Text>}

        {/* The three actions blur a focused number field on press-in: its blur applies the typed value before onPress reads the draft. */}
        <Button testID="stair-save" block loading={busy} disabled={!payload || !(stairEditorDirty(state) || estimated)} onPressIn={dismissKeyboardOnPressIn} onPress={() => { if (onlySolid) setConfirmSolid(true); else void save(); }}>{onlySolid ? L('saveAnyway', { n: Math.max(1, solidList.length) }) : L('save')}</Button>
        <Button testID="stair-cancel" block variant="secondary" disabled={busy} onPressIn={dismissKeyboardOnPressIn} onPress={requestClose}>{L('cancel')}</Button>
        {!isNew && <Button testID="stair-delete" block variant="dangerOutline" disabled={busy} onPressIn={dismissKeyboardOnPressIn} onPress={() => setConfirmDelete(true)}>{L('delete')}</Button>}
      </Animated.ScrollView>
      {confirmDelete && <ConfirmDialog title={t('homes.stairs.deleteConfirm')} onConfirm={remove} onClose={() => setConfirmDelete(false)} />}
      {alignOf && <AlignDialog name={alignOf.room.name} others={alignOthers} busy={busy} onCancel={() => setAlign(null)} onConfirm={() => { void alignSpace(); }} />}
      {hallOf && <HallDialog name={hallOf.room.name} busy={busy} onCancel={() => setHall(null)} onConfirm={() => { void makeHall(); }} />}
      {confirmSolid && <SolidConfirmDialog rows={solidRows} busy={busy} onCancel={() => setConfirmSolid(false)} onConfirm={() => { setConfirmSolid(false); void save(); }} />}
      {confirmDiscard && <DiscardDialog onKeep={() => setConfirmDiscard(false)} onDiscard={onClose} />}
      <StairKeyboardDone />
    </View>
    </GestureHandlerRootView>
  </Modal>;
}
