import { defaultPlanLevel, homePlan, planHitTest, sharedBodySpans, sharedWalls, viewBoundsOf, type DollhouseInput, type HomePlan, type HomePlanInput, type PlanBounds, type PlanDoor, type PlanRoom, type PlanStair, type SharedWalls } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { RotateCcw } from 'lucide-react-native';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useAnimatedReaction, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Svg, { Circle, G, Line, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { IconButton } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import type { HomeDetail } from '../capture/homeCapture.api';
import { arrowHead, canvasMatrix, hitStair, panOffset, pinchScale, projectPlanPoint, screenToPlan, type PlanProjection } from './canvasTransform';

/** P3-3a A2: the home plan of one level (read-only drawing; a tap on a room reports its space id). */
const AnimatedGroup = Animated.createAnimatedComponent(G);
const web = Platform.OS === 'web';
const PADDING = 0.1;
const FONT = 11;
const DASH = '6 4';
const RESET_CORNER = 48;
/** P3-6h3b: a one-finger touch within this many points of a stair footprint grabs the stair. */
const STAIR_HIT_MARGIN = 12;

/** P3-6h3b: the phases of a stair drag; `cancel` means a second finger arrived (the caller keeps the last position). */
export type StairDragPhase = 'start' | 'move' | 'end' | 'cancel';

/** The API shape has `number[][]` polygons where the plan input wants `Vec2` pairs; the server stores pairs. */
const planInput = (home: HomeDetail) => home as unknown as HomePlanInput;

/**
 * Metres → points so the extent (min 1 m each way) fits the box with 10 % padding on each side, centred.
 * P3-6h: with a view angle (radians, `homeViewAngle`) the drawing is turned about the home origin, so walls of a home captured
 * off axis are horizontal and vertical; `extent` is then in the VIEW frame (`viewBoundsOf(points, angle)`). `screenToPlan` and
 * `hitStair` undo the turn, so taps, drags and hit tests stay in home metres.
 */
export function fitProjection(extent: PlanBounds, width: number, height: number, padding = PADDING, angle = 0): PlanProjection {
  const w = Math.max(1, extent.maxX - extent.minX), h = Math.max(1, extent.maxZ - extent.minZ);
  const pixelsPerMetre = Math.min(width * (1 - 2 * padding) / w, height * (1 - 2 * padding) / h);
  const cx = (extent.minX + extent.maxX) / 2, cz = (extent.minZ + extent.maxZ) / 2;
  const origin: Vec2 = [width / 2 - cx * pixelsPerMetre, height / 2 - cz * pixelsPerMetre];
  return angle === 0 ? { origin, pixelsPerMetre } : { origin, pixelsPerMetre, angle };
}

function tint(room: Pick<PlanRoom, 'kind' | 'roomType'>): string {
  if (room.kind === 'OUTDOOR' || room.roomType === 'OUTDOOR') return colors.emerald[50];
  if (room.kind === 'CORRIDOR' || room.kind === 'STAIR_HALL' || room.roomType === 'HALLWAY') return colors.ink[100];
  if (room.kind === 'OTHER') return colors.ink[50];
  if (['BATHROOM', 'WC', 'LAUNDRY', 'KITCHEN'].includes(room.roomType ?? '')) return colors.copper[100];
  return colors.emerald[100];
}

const pointsOf = (polygon: readonly Vec2[], project: (p: Vec2) => Vec2) => polygon.map((p) => project(p).join(',')).join(' ');

function boundsPx(polygon: readonly Vec2[], project: (p: Vec2) => Vec2) {
  const pts = polygon.map(project);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

function DoorMarks({ door, project }: { door: PlanDoor; project: (p: Vec2) => Vec2 }) {
  const a = project(door.a), b = project(door.b);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const nx = -dy / length, ny = dx / length;
  if (door.type === 'WINDOW') {
    const o = 2.5;
    return <G>
      <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.white} strokeWidth={5} />
      <Line x1={a[0] + nx * o} y1={a[1] + ny * o} x2={b[0] + nx * o} y2={b[1] + ny * o} stroke={colors.ink[700]} strokeWidth={1} />
      <Line x1={a[0] - nx * o} y1={a[1] - ny * o} x2={b[0] - nx * o} y2={b[1] - ny * o} stroke={colors.ink[700]} strokeWidth={1} />
    </G>;
  }
  const tick = 3;
  return <G>
    <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.white} strokeWidth={6} />
    {[a, b].map((p, i) => <Line key={i} x1={p[0] + nx * tick} y1={p[1] + ny * tick} x2={p[0] - nx * tick} y2={p[1] - ny * tick} stroke={colors.ink[700]} strokeWidth={1.5} />)}
  </G>;
}

const STAIR_STROKE = 1.5;

/** P3-6b: one stair of the level (not a tap target). Zig-zag break across the width where the plan cuts the flight. */
function StairMarks({ stair, project, t }: { stair: PlanStair; project: (p: Vec2) => Vec2; t: (key: string) => string }) {
  const up = stair.role === 'up';
  const ink = colors.ink[700];
  const poly = (points: readonly Vec2[]) => points.map((p) => project(p).join(',')).join(' ');
  const arrow = stair.arrow.map(project);
  let head: [Vec2, Vec2, Vec2] | null = null;
  if (arrow.length >= 2) {
    const tip = arrow[arrow.length - 1]!, prev = arrow[arrow.length - 2]!;
    const length = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]);
    if (length > 0) head = arrowHead(tip, [(tip[0] - prev[0]) / length, (tip[1] - prev[1]) / length], 8, 4);
  }
  const [lx, ly] = project(stair.labelPoint);
  const labelText = t(up ? 'homes.plan.stairUp' : 'homes.plan.stairDown');
  let zigzag: string | null = null;
  if (stair.role === 'up' && stair.breakLine) {
    const a = project(stair.breakLine[0]), b = project(stair.breakLine[1]);
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    if (length > 0) {
      const nx = -dy / length, ny = dx / length, steps = 6, amp = 4;
      const pts: Vec2[] = [];
      for (let i = 0; i <= steps; i++) {
        const k = i / steps, o = i === 0 || i === steps ? 0 : (i % 2 === 1 ? amp : -amp);
        pts.push([a[0] + dx * k + nx * o, a[1] + dy * k + ny * o]);
      }
      zigzag = pts.map((p) => p.join(',')).join(' ');
    }
  }
  return <G testID={`home-plan-stair-${stair.connectionId}`}>
    <Polygon testID={`home-plan-stair-outline-${stair.connectionId}`} points={poly(stair.footprint)} fill={colors.white} fillOpacity={0.6} stroke={ink} strokeWidth={STAIR_STROKE} strokeDasharray={up ? undefined : DASH} />
    {stair.role === 'down' && stair.stairwell.map((ring, i) => <Polygon key={`sw${i}`} testID={`home-plan-stairwell-${stair.connectionId}-${i}`} points={poly(ring)} fill={colors.white} fillOpacity={0.8} stroke={ink} strokeWidth={STAIR_STROKE} strokeLinejoin="round" />)}
    {stair.well?.outline.map((ring, i) => <Polygon key={`wl${i}`} testID={`home-plan-stair-well-${stair.connectionId}-${i}`} points={poly(ring)} fill={colors.white} fillOpacity={0.8} stroke={ink} strokeWidth={STAIR_STROKE} strokeLinejoin="round" />)}
    {stair.railings.map((line, i) => line.length >= 2 && <Polyline key={`rl${i}`} testID={`home-plan-stair-railing-${stair.connectionId}-${i}`} points={poly(line)} fill="none" stroke={colors.ink[500]} strokeWidth={1} />)}
    {stair.role === 'up' && stair.treadLines.map((line, i) => {
      const a = project(line.a), b = project(line.b);
      return <Line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={ink} strokeWidth={STAIR_STROKE} strokeDasharray={line.dashed ? '4 3' : undefined} />;
    })}
    {zigzag && <Polyline testID={`home-plan-stair-break-${stair.connectionId}`} points={zigzag} fill="none" stroke={colors.ink[950]} strokeWidth={STAIR_STROKE} />}
    {stair.role === 'down' && stair.topEdge && (() => {
      const a = project(stair.topEdge[0]), b = project(stair.topEdge[1]);
      return <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.ink[950]} strokeWidth={2} />;
    })()}
    {arrow.length >= 2 && <Polyline points={arrow.map((p) => p.join(',')).join(' ')} fill="none" stroke={colors.emerald[700]} strokeWidth={STAIR_STROKE} />}
    {head && <Polygon points={head.map((p) => p.join(',')).join(' ')} fill={colors.emerald[700]} />}
    <SvgText testID={`home-plan-stair-label-${stair.connectionId}`} x={lx} y={ly - 8} textAnchor="middle" alignmentBaseline="central" fontSize={FONT - 1} fill={colors.ink[950]}>{labelText}</SvgText>
  </G>;
}

function RoomLabel({ room, project, tag, t }: { room: PlanRoom; project: (p: Vec2) => Vec2; tag: boolean; t: (key: string, options?: Record<string, unknown>) => string }) {
  if (!room.labelPoint) return null;
  const size = boundsPx(room.polygon, project);
  const nameWidth = room.name.length * FONT * 0.6 + 6;
  const showName = size.width >= nameWidth && size.height >= FONT * 1.8;
  const showArea = showName && size.height >= FONT * 3.2 && size.width >= 6 * FONT * 0.6 + 6;
  const lines: { key: string; text: string; size: number; muted?: boolean }[] = [];
  if (showName) lines.push({ key: 'label', text: room.name, size: FONT });
  if (showArea) lines.push({ key: 'area', text: t('homes.area', { area: room.area.toFixed(1) }), size: FONT - 1, muted: true });
  if (tag) lines.push({ key: 'tag', text: t('homes.plan.notPlaced'), size: FONT - 2, muted: true });
  if (lines.length === 0) return null;
  const [cx, cy] = project(room.labelPoint);
  const lineHeight = FONT * 1.3;
  const top = cy - (lines.length - 1) * lineHeight / 2;
  return <G>{lines.map((line, i) => <SvgText key={line.key} testID={`home-plan-${line.key}-${room.spaceId}`} x={cx} y={top + i * lineHeight}
    textAnchor="middle" alignmentBaseline="central" fontSize={line.size} fill={line.muted ? colors.ink[700] : colors.ink[950]}>{line.text}</SvgText>)}</G>;
}

export function HomeFloorPlan({ home, selectedSpaceId, onRoomPress, onMultiTouch, onScrollLock, levelId: controlledLevelId, onPlanPress, fitExtent, viewAngle = 0, onStairDrag, dragStairId }: {
  home: HomeDetail; selectedSpaceId?: string | null; onRoomPress?: (spaceId: string) => void;
  /** P3-6c: a controlled level (the level tabs are then hidden; the caller shows its own toggle). */
  levelId?: string;
  /** P3-6c: a tap on the plan reports its point in the home frame (metres). Not called while a pinch or second finger is down. */
  onPlanPress?: (point: Vec2) => void;
  /** True when a second finger lands on the plan, false when a finger lifts or the touch ends (see `usePlanScrollLock`). */
  onMultiTouch?: (active: boolean) => void;
  /**
   * P3-6h3b: the generalised parent-scroll lock: true while a second finger is down or a stair drag is in progress
   * (`onMultiTouch` is called with the same combined value, so existing callers keep working).
   */
  onScrollLock?: (locked: boolean) => void;
  /** P3-6h3b: fit the view to this extent (home frame, metres) instead of the level's own, so the camera stays put while stairs change. */
  fitExtent?: PlanBounds;
  /**
   * P3-6h: the plan is drawn turned by this angle (radians, `homeViewAngle`) so the walls are horizontal and vertical. Rooms, walls,
   * doors and stairs turn, text stays upright; taps, the stair drag and its hit test are mapped back to the home frame. With a turn,
   * `fitExtent` is in the view frame (`viewBoundsOf(points, viewAngle)`). Default 0: no turn.
   */
  viewAngle?: number;
  /** P3-6h3b: a one-finger drag that starts on the footprint of `dragStairId` (a connection id) reports the home point. */
  onStairDrag?: (point: Vec2, phase: StairDragPhase) => void;
  dragStairId?: string;
}) {
  const { t } = useTranslation();
  const window = useWindowDimensions();
  const [width, setWidth] = useState(340);
  const height = Math.round(Math.min(width * 0.8, window.height * 0.4));
  const [picked, setPicked] = useState<string | null>(null);
  const input = planInput(home);
  const levelId = controlledLevelId && home.levels.some((l) => l.id === controlledLevelId) ? controlledLevelId
    : picked && home.levels.some((l) => l.id === picked) ? picked : defaultPlanLevel(input);
  const level = home.levels.find((l) => l.id === levelId);
  const plan: HomePlan | null = useMemo(() => (levelId ? homePlan(input, levelId) : null), [input, levelId]);
  // P3-3f: where two scanned rooms meet, the wall between them is one poche body on the measured inner lines, solid along the wall with the doors, openings and low windows cut out; a failure draws none.
  const shared: SharedWalls | null = useMemo(() => {
    try {
      return sharedWalls(home as unknown as DollhouseInput);
    } catch {
      return null;
    }
  }, [home]);
  const levels = useMemo(() => [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder), [home.levels]);
  const reducedMotion = useReducedMotion();
  const zoom = useSharedValue(1);
  const zoomStart = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const multiTouch = useSharedValue(false);
  const pinching = useSharedValue(false);
  const [cameraChanged, setCameraChanged] = useState(false);
  const viewport = useMemo(() => ({ width, height, viewBoxWidth: width, viewBoxHeight: height }), [width, height]);
  const angle = Number.isFinite(viewAngle) ? viewAngle : 0;
  const fit = fitExtent ?? (!plan ? null : angle === 0 ? plan.extent : viewBoundsOf([...plan.rooms.flatMap((r) => r.polygon), ...plan.stairs.flatMap((st) => st.footprint)], angle));
  const [fitMinX, fitMaxX, fitMinZ, fitMaxZ] = fit ? [fit.minX, fit.maxX, fit.minZ, fit.maxZ] : [0, 0, 0, 0];
  const hasFit = !!fit;
  const projection = useMemo<PlanProjection>(() => (hasFit ? fitProjection({ minX: fitMinX, maxX: fitMaxX, minZ: fitMinZ, maxZ: fitMaxZ }, width, height, PADDING, angle) : { origin: [0, 0] as Vec2, pixelsPerMetre: 1 }),
    [hasFit, fitMinX, fitMaxX, fitMinZ, fitMaxZ, width, height, angle]);
  const project = (p: Vec2): Vec2 => projectPlanPoint(p, projection);

  const resetCamera = (animated: boolean) => {
    const move = (value: number) => (animated && !reducedMotion ? withTiming(value, { duration: 250 }) : value);
    zoom.set(move(1)); tx.set(move(0)); ty.set(move(0));
  };
  // A new level starts from a fresh camera.
  useEffect(() => { resetCamera(false); }, [levelId]); // eslint-disable-line react-hooks/exhaustive-deps

  const tap = Gesture.Tap().maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); })
    .onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); })
    .onEnd((event, success) => {
      if (!success || multiTouch.get() || pinching.get() || !plan) return;
      if (cameraChanged && event.x >= width - RESET_CORNER && event.y <= RESET_CORNER) return;
      const point = screenToPlan([event.x, event.y], { scale: zoom.get(), offset: [tx.get(), ty.get()] }, viewport, projection);
      if (onPlanPress) { onPlanPress(point); return; }
      const spaceId = planHitTest(plan, point);
      if (spaceId) onRoomPress?.(spaceId);
    });
  const doubleTap = Gesture.Tap().numberOfTaps(2).maxDelay(250).runOnJS(true).onEnd((_event, success) => { if (success) resetCamera(true); });
  const pinch = Gesture.Pinch().onStart(() => { zoomStart.set(zoom.get()); pinching.set(true); })
    .onUpdate((event) => { zoom.set(pinchScale(zoomStart.get(), event.scale)); })
    .onFinalize(() => { pinching.set(false); });
  const pan = Gesture.Pan().minPointers(2).averageTouches(true).onStart(() => { panX.set(tx.get()); panY.set(ty.get()); })
    .onUpdate((event) => { const offset = panOffset([panX.get(), panY.get()], [event.translationX, event.translationY]); tx.set(offset[0]); ty.set(offset[1]); });
  // The parent scroll lock has two sources: a second finger (the watcher below) and a stair drag. The caller hears the
  // combined value once per change, through `onScrollLock` and (unchanged API) `onMultiTouch`.
  const twoFingers = useSharedValue(false);
  const dragLocked = useSharedValue(false);
  const lockSent = useSharedValue(false);
  const syncLock = () => {
    const locked = twoFingers.get() || dragLocked.get();
    if (locked === lockSent.get()) return;
    lockSent.set(locked);
    onMultiTouch?.(locked);
    onScrollLock?.(locked);
  };
  // A watcher that never activates: it reports a second finger so a parent ScrollView stops scrolling before it takes the pinch.
  const releaseMultiTouch = () => {
    if (!twoFingers.get()) return;
    twoFingers.set(false);
    syncLock();
  };
  const touchWatch = Gesture.Manual().enabled(!!(onMultiTouch || onScrollLock)).runOnJS(true)
    .onTouchesDown((event) => {
      if (event.numberOfTouches < 2 || twoFingers.get()) return;
      twoFingers.set(true);
      syncLock();
    })
    .onTouchesUp((event) => { if (event.numberOfTouches - (event.changedTouches?.length ?? 1) < 2) releaseMultiTouch(); })
    .onTouchesCancelled(releaseMultiTouch).onFinalize(releaseMultiTouch);
  useEffect(() => () => {
    if (!lockSent.get()) return;
    twoFingers.set(false); dragLocked.set(false); lockSent.set(false);
    onMultiTouch?.(false);
    onScrollLock?.(false);
  }, [onMultiTouch, onScrollLock, twoFingers, dragLocked, lockSent]);

  // P3-6h3b: a one-finger drag on a stair. The footprint (plan metres) lives in a shared value so the hit test runs on
  // the UI thread in `onTouchesDown`, which activates the pan (inside the footprint, one finger) or fails it at once, so
  // taps, double taps and scrolling are untouched elsewhere. State: 0 idle, 1 activated (waiting for onStart), 2 dragging.
  const dragStair = dragStairId ? plan?.stairs.find((s) => s.connectionId === dragStairId && s.role === 'up') ?? plan?.stairs.find((s) => s.connectionId === dragStairId) : undefined;
  const dragFootprint = useSharedValue<Vec2[] | null>(null);
  const dragState = useSharedValue(0);
  const dragDown = useSharedValue<Vec2>([0, 0]);
  const dragLast = useSharedValue<Vec2>([0, 0]);
  useEffect(() => { dragFootprint.set(dragStair ? dragStair.footprint.map((p) => [p[0], p[1]] as Vec2) : null); }, [dragStair, dragFootprint]);
  const emitDrag = (point: Vec2, phase: StairDragPhase) => { onStairDrag?.(point, phase); };
  const setDragLock = (value: boolean) => { dragLocked.set(value); syncLock(); };
  const stairDrag = Gesture.Pan().enabled(!!onStairDrag).manualActivation(true).averageTouches(false)
    .onTouchesDown((event, manager) => {
      if (dragState.get() !== 0) {
        // A later finger ends the drag: the caller keeps the last position.
        if (event.numberOfTouches > 1) {
          if (dragState.get() === 2) scheduleOnRN(emitDrag, dragLast.get(), 'cancel');
          dragState.set(0);
          scheduleOnRN(setDragLock, false);
          manager.fail();
        }
        return;
      }
      const footprint = dragFootprint.get(), touch = event.changedTouches[0];
      if (!footprint || !touch || event.numberOfTouches !== 1) { manager.fail(); return; }
      if (cameraChanged && touch.x >= width - RESET_CORNER && touch.y <= RESET_CORNER) { manager.fail(); return; }
      const camera = { scale: zoom.get(), offset: [tx.get(), ty.get()] as Vec2 };
      if (!hitStair([touch.x, touch.y], footprint, camera, viewport, projection, STAIR_HIT_MARGIN)) { manager.fail(); return; }
      const point = screenToPlan([touch.x, touch.y], camera, viewport, projection);
      dragDown.set(point);
      dragLast.set(point);
      dragState.set(1);
      scheduleOnRN(setDragLock, true);
      manager.activate();
    })
    .onTouchesUp((_event, manager) => { if (dragState.get() === 2) manager.end(); })
    .onStart(() => {
      if (dragState.get() !== 1) return;
      dragState.set(2);
      scheduleOnRN(emitDrag, dragDown.get(), 'start');
    })
    .onUpdate((event) => {
      if (dragState.get() !== 2) return;
      const point = screenToPlan([event.x, event.y], { scale: zoom.get(), offset: [tx.get(), ty.get()] }, viewport, projection);
      if (point[0] === dragLast.get()[0] && point[1] === dragLast.get()[1]) return;
      dragLast.set(point);
      scheduleOnRN(emitDrag, point, 'move');
    })
    .onEnd((event, success) => {
      if (dragState.get() !== 2) return;
      dragState.set(0);
      if (!success) { scheduleOnRN(emitDrag, dragLast.get(), 'cancel'); return; }
      const point = screenToPlan([event.x, event.y], { scale: zoom.get(), offset: [tx.get(), ty.get()] }, viewport, projection);
      scheduleOnRN(emitDrag, Number.isFinite(point[0]) && Number.isFinite(point[1]) ? point : dragLast.get(), 'end');
    })
    .onFinalize(() => {
      // Whatever ended the touch (a system cancel included), the drag stops and the parent scroll is released.
      if (dragState.get() === 2) scheduleOnRN(emitDrag, dragLast.get(), 'cancel');
      dragState.set(0);
      scheduleOnRN(setDragLock, false);
    });
  const composed = onStairDrag
    ? Gesture.Simultaneous(Gesture.Exclusive(stairDrag, doubleTap, tap), pinch, pan, touchWatch)
    : Gesture.Simultaneous(Gesture.Exclusive(doubleTap, tap), pinch, pan, touchWatch);
  useAnimatedReaction(() => zoom.value !== 1 || tx.value !== 0 || ty.value !== 0, (changed, previous) => {
    if (changed !== previous) scheduleOnRN(setCameraChanged, changed);
  });
  const transform = useAnimatedProps<{ transform?: string; matrix?: number[] }>(() => {
    const matrix = canvasMatrix({ scale: zoom.value, offset: [tx.value, ty.value] }, viewport);
    return web ? { transform: `matrix(${matrix.join(' ')})` } : { matrix };
  });

  if (!plan || !level) return null;
  const count = plan.rooms.filter((r) => r.placed && !r.invalid).length;
  const notPlaced = plan.rooms.filter((r) => !r.placed && !r.invalid).length;
  const label = (count === 1 ? t('homes.plan.labelOne', { level: level.name }) : t('homes.plan.label', { level: level.name, count }))
    + (notPlaced > 0 ? t('homes.plan.labelNotPlaced', { count: notPlaced }) : '')
    + (plan.stairs.length > 0 ? t('homes.plan.labelStairs', { count: plan.stairs.length }) : '');
  const drawn = plan.rooms.filter((r) => !r.invalid && r.polygon.length >= 3);
  const entranceOwner = (linkId: string) => {
    const connection = home.connections.find((c) => c.id === linkId);
    return plan.rooms.find((r) => r.spaceId === connection?.spaceAId);
  };

  return <View style={{ gap: spacing[3] }}>
    {levels.length >= 2 && !controlledLevelId && <View accessibilityRole="tablist" accessibilityLabel={t('homes.plan.levels')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {levels.map((l) => {
        const selected = l.id === levelId;
        return <Pressable key={l.id} testID={`home-plan-level-${l.id}`} accessibilityRole="tab" accessibilityLabel={l.name} accessibilityState={{ selected }} onPress={() => setPicked(l.id)}
          style={{ minHeight: 44, minWidth: 44, paddingHorizontal: spacing[3], justifyContent: 'center', alignItems: 'center', borderRadius: radii.card, borderWidth: 1,
            borderColor: selected ? colors.emerald[600] : colors.ink[200], backgroundColor: selected ? colors.emerald[600] : colors.white }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: selected ? colors.white : colors.ink[950], fontWeight: typography.weights.semibold }}>{l.name}</Text>
        </Pressable>;
      })}
    </View>}
    <View>
      <GestureDetector gesture={composed}>
        <View testID="home-floor-plan" accessible accessibilityRole="image" accessibilityLabel={label} accessibilityHint={t('homes.plan.hint')}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          style={{ width: '100%', height, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`}>
            <AnimatedGroup animatedProps={transform}>
              {(shared?.bodies ?? []).filter((b) => b.levelId === levelId).flatMap((body) => sharedBodySpans(body).map((quad, i) => (
                <Polygon key={`${body.id}#${i}`} testID="home-plan-shared-wall" points={pointsOf(quad, project)} fill={colors.ink[950]}
                  fillOpacity={body.confidence === 'low' ? 0.35 : 1} strokeWidth={0} />
              )))}
              {drawn.map((room) => {
                const selected = room.spaceId === selectedSpaceId;
                return <Polygon key={room.spaceId} testID={`home-plan-room-${room.spaceId}`} points={pointsOf(room.polygon, project)}
                  fill={selected ? colors.copper[100] : tint(room)}
                  stroke={selected ? colors.copper[600] : room.overlaps ? colors.warning : colors.ink[700]}
                  strokeWidth={selected || room.overlaps ? 3 : 2} strokeDasharray={room.placed ? undefined : DASH} />;
              })}
              {plan.walls.map((wall) => {
                const a = project(wall.a), b = project(wall.b);
                return <Line key={`${wall.spaceId}-${wall.structureId}`} testID={`home-plan-wall-${wall.structureId}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}
                  stroke={colors.ink[950]} strokeOpacity={wall.hanging ? 0.5 : 1} strokeWidth={Math.max(3, wall.thickness * projection.pixelsPerMetre)}
                  strokeDasharray={wall.hanging ? DASH : undefined} />;
              })}
              {(shared?.inferred ?? []).filter((o) => {
                const connection = home.connections.find((c) => c.id === o.connectionId);
                return !!connection?.spaceBId && home.spaces.find((s) => s.id === connection.spaceBId)?.levelId === levelId;
              }).map((o) => {
                const a = project(o.line[0]), b = project(o.line[1]);
                return <G key={o.connectionId} testID={`home-plan-inferred-opening-${o.connectionId}`}>
                  <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.white} strokeWidth={5} />
                  <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.ink[950]} strokeWidth={1.5} strokeDasharray="4 3" />
                </G>;
              })}
              {plan.doors.map((door) => <DoorMarks key={`${door.spaceId}-${door.openingId}`} door={door} project={project} />)}
              {plan.links.map((link) => {
                if (link.kind === 'link') {
                  const a = project(link.a), b = project(link.b);
                  return <Circle key={link.id} testID={`home-plan-link-${link.id}`} cx={(a[0] + b[0]) / 2} cy={(a[1] + b[1]) / 2} r={3.5} fill={colors.emerald[600]} stroke={colors.white} strokeWidth={1} />;
                }
                const tip = project(link.point);
                const owner = entranceOwner(link.id);
                const from = owner?.labelPoint ? project(owner.labelPoint) : [tip[0], tip[1] + 1] as Vec2;
                const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1;
                const dir: Vec2 = [(tip[0] - from[0]) / length, (tip[1] - from[1]) / length];
                const head = arrowHead([tip[0] + dir[0] * 14, tip[1] + dir[1] * 14], dir, 8, 5);
                return <G key={link.id} testID={`home-plan-entrance-${link.id}`}>
                  <Line x1={tip[0]} y1={tip[1]} x2={tip[0] + dir[0] * 6} y2={tip[1] + dir[1] * 6} stroke={colors.emerald[700]} strokeWidth={2} />
                  <Polygon points={head.map((p) => p.join(',')).join(' ')} fill={colors.emerald[700]} />
                </G>;
              })}
              {plan.stairs.map((stair) => <StairMarks key={stair.connectionId} stair={stair} project={project} t={t} />)}
              {drawn.map((room) => <RoomLabel key={room.spaceId} room={room} project={project} tag={!room.placed} t={t} />)}
            </AnimatedGroup>
          </Svg>
          {!plan.extent && <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', padding: spacing[4] }}>
            <Text style={{ color: colors.ink[500] }}>{t('homes.plan.empty')}</Text>
          </View>}
        </View>
      </GestureDetector>
      {cameraChanged && <View testID="home-plan-reset-overlay" style={{ position: 'absolute', top: 4, right: 4, borderRadius: 22, backgroundColor: colors.white }}>
        <IconButton testID="home-plan-reset" accessibilityLabel={t('configurator.resetView')} onPress={() => resetCamera(true)} icon={<RotateCcw size={20} color={colors.ink[950]} />} />
      </View>}
    </View>
  </View>;
}

/** P3-3a A3: a 64 × 48 pt outline-only thumbnail of the default level (placed, valid rooms); no labels or gestures. */
export function HomePlanThumbnail({ home, testID, fallback = null }: { home: HomeDetail; testID?: string; fallback?: ReactNode }) {
  const W = 64, H = 48;
  const input = planInput(home);
  const plan = useMemo(() => {
    const levelId = defaultPlanLevel(input);
    return levelId ? homePlan(input, levelId) : null;
  }, [input]);
  if (!plan?.bounds) return <>{fallback}</>;
  const projection = fitProjection(plan.bounds, W, H, 0.08);
  const project = ([x, z]: Vec2): Vec2 => [projection.origin[0] + x * projection.pixelsPerMetre, projection.origin[1] + z * projection.pixelsPerMetre];
  return <View testID={testID} accessible={false} style={{ width: W, height: H, borderRadius: 6, overflow: 'hidden', backgroundColor: colors.white, borderWidth: 1, borderColor: colors.ink[200] }}>
    <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
      {plan.rooms.filter((r) => r.placed && !r.invalid && r.polygon.length >= 3).map((r) =>
        <Polygon key={r.spaceId} testID={`home-thumb-room-${r.spaceId}`} points={pointsOf(r.polygon, project)} fill="none" stroke={colors.ink[700]} strokeWidth={1.25} />)}
    </Svg>
  </View>;
}
