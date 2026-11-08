import { axisPoint, footprintCorners, interiorWallAxis, isHangingWall, structureCorners, raisedAreaCorners, ceilingAreaOutline, wallsOf } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useAnimatedReaction, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Svg, { Circle, G, Line, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { RotateCcw } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { Button, IconButton } from '../ui';
import { MIN_WIDTH } from '../capture/openingEdits';
import { formatLength, wallHitAtPoint } from './configurator';
import { arrowHead, canvasMatrix, labelMatrix, offsetDimensionPoints, panOffset, pinchScale, screenToPlan, spanHandleHit, wallAlongAtScreen, wallBadgePoint, wallBadgeRadius, wallBadgeVisible, wallFocusCamera, wallLabelLayout, wallStartArrow, type SpanGeometry } from './canvasTransform';

const W = 600;
const H = 480;
const AnimatedGroup = Animated.createAnimatedComponent(G);
const web = Platform.OS === 'web';
/** The reset overlay's corner: a 44 pt button 4 pt from the edges. */
const RESET_CORNER = 48;
/** P3-2f8c: a touch within 24 pt of a bar point (a 48 pt target) grabs it; a drag starts after 6 pt of movement. */
const HANDLE_SLOP = 24;
const HANDLE_ACTIVATE = 6;
export type SpanHandleTarget = 'start' | 'end' | 'body';
/** P3-2g-g D1/D2/D4: a marked end of a wall being added: filled when snapped, an outline when free, with its number. */
export interface FreeMark { point: Vec2; snapped?: boolean; label?: string }

/**
 * P3-2f8b (§4.4): never animate `fontSize` or `fontWeight` (or any prop react-native-svg folds into `font`) through
 * `useAnimatedProps` on a react-native-svg element: on iOS the static `font` object overrides it. The label's size is a
 * plain prop, and a wrapping group scaled by `matrix` (1/zoom about the anchor) keeps it 14 pt on screen.
 */
const WallLengthLabel = memo(function WallLengthLabel({ start, end, inwardNormal, corners, text, scale, width, zoom, tx, ty, danger, index }: {
  start: Vec2; end: Vec2; inwardNormal: Vec2; corners: Vec2[]; text: string; scale: number; width: number;
  zoom: SharedValue<number>; tx: SharedValue<number>; ty: SharedValue<number>; danger: boolean; index: number;
}) {
  const props = useAnimatedProps<{ transform?: string; matrix?: number[] }>(() => {
    const matrix = canvasMatrix({ scale: zoom.value, offset: [tx.value, ty.value] }, { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H });
    const bounds = { left: -matrix[4] / zoom.value, top: -matrix[5] / zoom.value, right: (W - matrix[4]) / zoom.value, bottom: (H - matrix[5]) / zoom.value };
    const label = labelMatrix(wallLabelLayout(start, end, inwardNormal, corners, text.length, scale, W / width, zoom.value, bounds), zoom.value);
    return web ? { transform: `matrix(${label.join(' ')})` } : { matrix: label };
  });
  return <AnimatedGroup testID={`wall-label-group-${index}`} animatedProps={props}>
    <SvgText testID={`wall-label-${index}`} x={0} y={0} fontSize={14 * W / width} textAnchor="middle" alignmentBaseline="middle"
      fill={danger ? colors.danger : colors.ink[700]}>{text}</SvgText>
  </AnimatedGroup>;
});
export function FloorPlanCanvas({ document, freeform = false, closed = true, invalidEdges = [], selectedWall, highlightCorner, highlightOpeningId, highlightObjectId, highlightObjectIds, highlightStructureId, highlightStructureOpeningId, highlightCeilingAreaId, fixedFace, onPoint, onWall, objects = [], structures = [], structureOpenings = [], structureLabels, onFreePoint, freeMarks = [], activeFreeMark, freeLength, ceilingAreas = [], raisedAreas = [], wallNumbers = false, wallStart, offsetDimension, zoomable = false, focusWall, preferWall, markAlong, onMiss, spanHandles, onMultiTouch }: {
  document: RoomDocument; objects?: RoomDocument['capturedObjects']; freeform?: boolean; closed?: boolean; invalidEdges?: number[]; selectedWall?: number;
  /**
   * P3-2f6a (opt-in): a number badge per wall. P3-2f8a: the selected wall is drawn in dark ink at stroke 8 over a light
   * copper halo (14), and the highlighted opening keeps its type's stroke, 2 wider, so wall, glass and door stay apart.
   */
  wallNumbers?: boolean;
  /** P3-2f6a: a dot on this wall's start vertex and an arrowhead along the wall (where it starts, which way it runs). */
  wallStart?: number;
  /** P3-2f6a: a dimension line from the wall start to `offset` along the wall, with its length. */
  offsetDimension?: { wallIndex: number; offset: number };
  /** P3-2f6g: more objects drawn with the highlight stroke. */
  highlightObjectIds?: readonly string[];
  onPoint?: (point: Vec2) => void;
  /**
   * `along`: the tap projected onto the wall, metres from its start, clamped to the wall (P3-2f §5.3).
   * `metresPerPoint` (P3-2f7f): plan metres per screen point at the current zoom, for snapping.
   */
  onWall?: (index: number, along: number, metresPerPoint: number) => void;
  /** P3-2f7e (opt-in): pinch and two-finger pan without the freeform grid; screen-sized marks keep their size. */
  zoomable?: boolean;
  /** P3-2f7e: a token; each new `nonce` zooms onto `wall` (zoomable only). */
  focusWall?: { wall: number; nonce: number };
  /** P3-2f7f: a tap within this wall's tolerance picks it over a nearer neighbour. */
  preferWall?: number;
  /** P3-2f7f: a tick across the wall at `along` (the marked start). */
  markAlong?: { wallIndex: number; along: number };
  /** P3-2f7f: a tap that ends on no wall. */
  onMiss?: () => void;
  /** P3-2f8c: draggable ends of a span on a wall (zoomable only). `along` is metres from the wall start, clamped to it. */
  spanHandles?: {
    wallIndex: number; offset: number; width: number;
    /** Called while dragging (coalesced, latest wins) and once more from `onFinalize`. */
    onDrag: (target: SpanHandleTarget, along: number, metresPerPoint: number) => void;
  };
  highlightCorner?: number;
  highlightOpeningId?: string;
  highlightObjectId?: string;
  highlightStructureId?: string;
  /**
   * P3-2g-g C1: an interior-wall opening drawn as selected: its span gets the copper halo and a copper stroke 2 wider, as
   * a selected outer opening; its host wall is lightly highlighted (the halo only, unless it is `highlightStructureId`).
   */
  highlightStructureOpeningId?: string;
  highlightCeilingAreaId?: string;
  structures?: RoomDocument['structures'];
  /** P3-2g §6.3 (opt-in): doors/windows in interior walls, drawn over their host in `structures` (read-only). */
  structureOpenings?: RoomDocument['structureOpenings'];
  /**
   * P3-2g-f §3 (opt-in): a label per interior wall id ("İ1"), at the bar's midpoint, off to one side. A plain
   * `fontSize` prop (fixed, never animated: the 2f8 rule).
   */
  structureLabels?: Readonly<Record<string, string>>;
  /**
   * P3-2g-h B4 (R8): while an interior wall's thickness control is shown, the face that stays put ("Sabit yüz": face 1
   * on the wall's local +Z side, face 2 on the other) as a solid copper line, wider than the selected outline.
   */
  fixedFace?: { structureId: string; face: 1 | 2 };
  /**
   * P3-2g-f f3a (closed mode): every tap reports its plan point in metres, with no 15 × 12 m clamp and no wall hit, and
   * the plan's metres per screen point at the current zoom (for snap distances). Takes over from `onWall` / `onMiss`.
   */
  onFreePoint?: (point: Vec2, metresPerPoint: number) => void;
  /**
   * P3-2g-f f3a: the marked ends of a wall being added. P3-2g-g D1/D2/D4: 4 pt dots (filled when snapped, an outline when
   * free), each `label` ("1", "2") 12 pt beyond its end, along the line the two ends make.
   */
  freeMarks?: readonly FreeMark[];
  /** P3-2g-g R11: the index of the end the next tap and the length stepper move, ringed (with two marks only). */
  activeFreeMark?: number;
  /** P3-2g-g D3: the wall's length at the midpoint of the two marks, beside the bar (`halfThickness` metres plus 12 pt). */
  freeLength?: { text: string; halfThickness: number };
  /**
   * P3-2g-g R10 (zoomable only): true when a second finger lands on the plan, false when a finger lifts or the touch
   * ends. A parent `ScrollView` turns its scroll off meanwhile (`usePlanScrollLock`), so it cannot take the pinch.
   */
  onMultiTouch?: (active: boolean) => void;
  ceilingAreas?: RoomDocument['ceilingAreas'];
  raisedAreas?: RoomDocument['raisedAreas'];
}) {
  const { t, i18n } = useTranslation();
  const [width, setWidth] = useState(360);
  const multiTouch = useSharedValue(false);
  const zoom = useSharedValue(1);
  const zoomStart = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const reducedMotion = useReducedMotion();
  // P3-2f7e: the zoom after the last pinch, focus or reset; screen-sized drawings are divided by it (F7).
  const [committedZoom, setCommittedZoom] = useState(1);
  const [cameraChanged, setCameraChanged] = useState(false);
  // While true, a width change re-applies the last focus; a pinch or pan by the user ends it.
  const followFocus = useSharedValue(false);
  const appliedFocus = useRef<number | undefined>(undefined);
  const previousWidth = useRef(width);
  const zoomGestures = freeform || zoomable;
  const points = document.floorPolygon;
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const minX = freeform ? 0 : Math.min(0, ...xs);
  const minZ = freeform ? 0 : Math.min(0, ...zs);
  const spanX = Math.max(1, ...xs) - minX;
  const spanZ = Math.max(1, ...zs) - minZ;
  const labelFontSize = 14 * W / width;
  const labelPaddingX = labelFontSize * 0.65 * 7 + 10 + 4 * W / width;
  const labelPaddingY = labelFontSize * 1.2 + 10 + 4 * W / width;
  const scale = freeform ? 40 : Math.min((W - 2 * labelPaddingX) / (spanX + 0.7), (H - 2 * labelPaddingY) / (spanZ + 0.7));
  const ox = freeform ? 0 : (W - spanX * scale) / 2 - minX * scale;
  const oz = freeform ? 0 : (H - spanZ * scale) / 2 - minZ * scale;
  // P3-2f8b (R4): stable inputs, so the label mappers are not restarted on every render of the editor.
  const viewport = useMemo(() => ({ width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H }), [width]);
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  const walls = useMemo(() => (points.length >= 2 ? wallsOf(points).filter((wall) => closed || wall.index < points.length - 1) : []), [points, closed]);
  const projectedCorners = useMemo(() => points.map(([x, z]): Vec2 => [ox + x * scale, oz + z * scale]), [points, ox, oz, scale]);
  const wallEnds = useMemo(() => walls.map((wall): [Vec2, Vec2] => [
    [ox + wall.start[0] * scale, oz + wall.start[1] * scale], [ox + wall.end[0] * scale, oz + wall.end[1] * scale],
  ]), [walls, ox, oz, scale]);
  const tap = Gesture.Tap().enabled(!!onPoint || !!onWall || (closed && !!onFreePoint)).maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); }).onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); }).onEnd((event, success) => {
    if (!success || multiTouch.get()) return;
    // P3-2f7e: a tap on the reset overlay (top-right 44 pt button, 4 pt inset) is not a plan tap.
    if (zoomable && cameraChanged && event.x >= width - RESET_CORNER && event.y <= RESET_CORNER) return;
    const point = screenToPlan([event.x, event.y], { scale: zoom.value, offset: [tx.value, ty.value] }, viewport, { origin: [ox, oz], pixelsPerMetre: scale });
    if (!closed) {
      if (point[0] >= 0 && point[0] <= 15 && point[1] >= 0 && point[1] <= 12) onPoint?.(point);
    } else if (onFreePoint) {
      onFreePoint(point, W / width / scale / zoom.value);
    } else {
      const hit = wallHitAtPoint(points, point, 22 * W / width / scale / zoom.value, preferWall);
      if (hit) onWall?.(hit.index, hit.along, W / width / scale / zoom.value);
      else onMiss?.();
    }
  });
  const pinch = Gesture.Pinch().enabled(zoomGestures).onStart(() => { zoomStart.value = zoom.value; followFocus.value = false; })
    .onUpdate((event) => { zoom.value = pinchScale(zoomStart.value, event.scale); })
    .onEnd(() => { if (zoomable) scheduleOnRN(setCommittedZoom, zoom.value); });
  const pan = Gesture.Pan().enabled(zoomGestures).minPointers(2).averageTouches(true).onStart(() => { panX.value = tx.value; panY.value = ty.value; followFocus.value = false; }).onUpdate((event) => { const offset = panOffset([panX.value, panY.value], [event.translationX, event.translationY]); tx.value = offset[0]; ty.value = offset[1]; });
  // P3-2f8c: the span handles. The gesture reads plain captured geometry on the UI thread (never `wallsOf`); the
  // drag state lives in shared values, and only the dragged bar's look is React state (set on activate and finalize).
  const handleWall = zoomable && closed && spanHandles ? walls[spanHandles.wallIndex] : undefined;
  const handleOffset = spanHandles?.offset ?? Number.NaN, handleWidth = spanHandles?.width ?? Number.NaN;
  const spanGeometry = useMemo((): SpanGeometry | null => (handleWall && handleWall.length >= MIN_WIDTH - 1e-9
    && Number.isFinite(handleOffset) && Number.isFinite(handleWidth)
    ? { start: handleWall.start, dir: handleWall.dir, length: handleWall.length, offset: handleOffset, width: handleWidth, origin: [ox, oz], pixelsPerMetre: scale }
    : null), [handleWall, handleOffset, handleWidth, ox, oz, scale]);
  const [activeHandle, setActiveHandle] = useState<SpanHandleTarget | null>(null);
  /** 0 idle, 1 a handle is touched (not yet moved 6 pt), 2 dragging. */
  const handleState = useSharedValue(0);
  const handleTarget = useSharedValue<SpanHandleTarget | null>(null);
  const handlePointer = useSharedValue(-1);
  const handleDown = useSharedValue<Vec2>([0, 0]);
  const handleAt = useSharedValue<Vec2>([0, 0]);
  const handleGrab = useSharedValue(0);
  const lastSentCm = useSharedValue(Number.NaN);
  const dragPending = useSharedValue(false);
  const dragLatest = useSharedValue(0);
  // P3-2g-g R10 (created last: tests read the camera's shared values by creation order).
  const twoFingers = useSharedValue(false);
  // P3-2g-g R10: a watcher that never activates; it reports a second finger, so a parent ScrollView can stop scrolling
  // before its pan takes the pinch (see `usePlanScrollLock`). Any lift, cancel or end releases it.
  const releaseMultiTouch = () => {
    if (!twoFingers.get()) return;
    twoFingers.set(false);
    onMultiTouch?.(false);
  };
  const touchWatch = Gesture.Manual().enabled(zoomGestures && !!onMultiTouch).runOnJS(true)
    .onTouchesDown((event) => {
      if (event.numberOfTouches < 2 || twoFingers.get()) return;
      twoFingers.set(true);
      onMultiTouch?.(true);
    })
    // Release only when fewer than two fingers stay down (3 → 2 keeps the lock; Android re-checks it on every move).
    .onTouchesUp((event) => { if (event.numberOfTouches - (event.changedTouches?.length ?? 1) < 2) releaseMultiTouch(); })
    .onTouchesCancelled(releaseMultiTouch).onFinalize(releaseMultiTouch);
  // The lock lives in the parent: release it if the plan unmounts while two fingers are down.
  // `usePlanScrollLock` hands a stable setter, so this cleanup runs on unmount or when the callback really changes.
  useEffect(() => () => {
    if (!twoFingers.get()) return;
    twoFingers.set(false);
    onMultiTouch?.(false);
  }, [onMultiTouch, twoFingers]);
  const planGestures = onMultiTouch ? Gesture.Simultaneous(tap, pinch, pan, touchWatch) : Gesture.Simultaneous(tap, pinch, pan);
  // JS side of the coalescing (R4): at most one call in flight; it takes the latest value. The gesture is rebuilt on
  // every render, so these call the current `onDrag`.
  const onDrag = spanHandles?.onDrag;
  const deliverDrag = (target: SpanHandleTarget, metresPerPoint: number) => {
    const value = dragLatest.get();
    dragPending.set(false);
    onDrag?.(target, value, metresPerPoint);
  };
  const finishDrag = (target: SpanHandleTarget, value: number, metresPerPoint: number) => {
    onDrag?.(target, value, metresPerPoint);
    setActiveHandle(null);
  };
  const handleCamera = () => {
    'worklet';
    return { scale: zoom.value, offset: [tx.value, ty.value] as Vec2 };
  };
  /** The dragged edge (or the body's start) under the first pointer, grab removed, clamped to the wall. */
  const dragValue = (geometry: SpanGeometry) => {
    'worklet';
    const along = wallAlongAtScreen(handleAt.value, geometry, handleCamera(), viewport) - handleGrab.value;
    const max = handleTarget.value === 'body' ? Math.max(0, geometry.length - geometry.width) : geometry.length;
    return Math.max(0, Math.min(max, along));
  };
  const handlePan = Gesture.Pan().enabled(!!spanGeometry).manualActivation(true).averageTouches(false)
    .onTouchesDown((event, manager) => {
      // R7: a later finger during a drag is ignored; the drag keeps following its first pointer.
      if (handleState.value === 2) return;
      // A second finger before the drag starts leaves pinch and the two-finger pan to the plan.
      if (event.numberOfTouches > 1 || !spanGeometry) { handleState.value = 0; manager.fail(); return; }
      const touch = event.changedTouches[0];
      if (!touch) { manager.fail(); return; }
      const at: Vec2 = [touch.x, touch.y];
      const camera = handleCamera();
      const hit = spanHandleHit(at, spanGeometry, camera, viewport, HANDLE_SLOP, cameraChanged ? RESET_CORNER : 0);
      if (!hit) { handleState.value = 0; manager.fail(); return; }
      handleTarget.value = hit;
      handlePointer.value = touch.id;
      handleDown.value = at;
      handleAt.value = at;
      // R2: the grab offset, so a touch beside a bar does not move it until the finger moves.
      handleGrab.value = wallAlongAtScreen(at, spanGeometry, camera, viewport) - (hit === 'end' ? spanGeometry.offset + spanGeometry.width : spanGeometry.offset);
      lastSentCm.value = Number.NaN;
      handleState.value = 1;
    })
    .onTouchesMove((event, manager) => {
      if (handleState.value === 0) return;
      const touch = event.allTouches.find((candidate) => candidate.id === handlePointer.value);
      if (touch) handleAt.value = [touch.x, touch.y];
      if (handleState.value !== 1) return;
      if (event.numberOfTouches > 1) { handleState.value = 0; manager.fail(); return; }
      const [x, y] = handleAt.value, [x0, y0] = handleDown.value;
      // The drag counts as started only in onStart (a cancel between activate and start emits nothing).
      if (Math.hypot(x - x0, y - y0) >= HANDLE_ACTIVATE) manager.activate();
    })
    .onTouchesUp((event, manager) => {
      if (handleState.value === 0 || !event.changedTouches.some((touch) => touch.id === handlePointer.value)) return;
      // The tracked pointer lifted: a drag ends (onFinalize emits its last value); an undecided touch fails.
      if (handleState.value === 2) manager.end();
      else { handleState.value = 0; manager.fail(); }
    })
    .onStart(() => {
      handleState.value = 2;
      if (handleTarget.value) scheduleOnRN(setActiveHandle, handleTarget.value);
    })
    .onUpdate(() => {
      const target = handleTarget.value;
      if (handleState.value !== 2 || !target || !spanGeometry) return;
      const value = dragValue(spanGeometry);
      // Dedupe per centimetre, then coalesce: one call in flight, the latest value wins.
      const cm = Math.round(value * 100);
      if (cm === lastSentCm.value) return;
      lastSentCm.value = cm;
      dragLatest.value = value;
      if (dragPending.value) return;
      dragPending.value = true;
      scheduleOnRN(deliverDrag, target, W / width / scale / zoom.value);
    })
    .onFinalize(() => {
      const target = handleTarget.value;
      // R8: an ended or cancelled drag emits its last value once, so the span stays where the finger left it.
      if (handleState.value === 2 && target && spanGeometry) scheduleOnRN(finishDrag, target, dragValue(spanGeometry), W / width / scale / zoom.value);
      else if (handleState.value === 2) scheduleOnRN(setActiveHandle, null);
      handleState.value = 0;
      handleTarget.value = null;
      lastSentCm.value = Number.NaN;
    });
  // P3-2f7e (F11): the reset overlay shows while the camera is off its start.
  useAnimatedReaction(() => zoom.value !== 1 || tx.value !== 0 || ty.value !== 0, (changed, previous) => {
    if (changed !== previous) scheduleOnRN(setCameraChanged, changed);
  });
  // Transform the drawing within the SVG viewport, so pan can reveal walls beyond the initial grid.
  const transform = useAnimatedProps<{ transform?: string; matrix?: number[] }>(() => {
    const matrix = canvasMatrix({ scale: zoom.value, offset: [tx.value, ty.value] }, viewport);
    return web ? { transform: `matrix(${matrix.join(' ')})` } : { matrix };
  });
  // P3-2f7e (F2): a focus token zooms onto its wall after layout; a width change (expand, keyboard) re-applies a focus
  // the user has not moved away from, else rescales the pan offset (screen points), so the same part stays in view.
  useEffect(() => {
    const previous = previousWidth.current;
    previousWidth.current = width;
    if (!zoomable) return;
    const wall = focusWall ? walls[focusWall.wall] : undefined;
    if (focusWall && wall?.length && (focusWall.nonce !== appliedFocus.current || (previous !== width && followFocus.get()))) {
      appliedFocus.current = focusWall.nonce;
      const camera = wallFocusCamera(wall, { origin: [ox, oz], pixelsPerMetre: scale }, viewport);
      const move = (value: number) => (reducedMotion ? value : withTiming(value, { duration: 250 }));
      zoom.set(move(camera.scale));
      tx.set(move(camera.offset[0]));
      ty.set(move(camera.offset[1]));
      followFocus.set(true);
      setCommittedZoom(camera.scale);
      return;
    }
    if (previous !== width && previous > 0) {
      tx.set(tx.get() * width / previous);
      ty.set(ty.get() * width / previous);
    }
  }, [focusWall?.nonce, width]); // eslint-disable-line react-hooks/exhaustive-deps
  const resetCamera = () => {
    zoom.set(1); tx.set(0); ty.set(0);
    followFocus.set(false);
    setCommittedZoom(1);
  };
  const svgPerPoint = W / width;
  // F7: in zoomable mode, screen-sized strokes and radii keep their size at any committed zoom.
  const k = zoomable ? 1 / committedZoom : 1;
  const pt = svgPerPoint * k;
  // P3-2f8b: dashes keep their screen length at any committed zoom too ("6 4" at k = 1).
  const dash = `${6 * k} ${4 * k}`;
  const haloEnds = wallNumbers && selectedWall !== undefined && !invalidEdges.includes(selectedWall) && walls[selectedWall] ? wallEnds[selectedWall] : undefined;
  const highlighted = (id: string) => id === highlightObjectId || !!highlightObjectIds?.includes(id);
  const selectedOpeningHost = highlightStructureOpeningId
    ? structureOpenings.find((opening) => opening.id === highlightStructureOpeningId)?.structureId : undefined;
  const polygonPoints = (corners: Vec2[]) => corners.map((p) => project(p).join(',')).join(' ');
  const badgeRadius = wallBadgeRadius(pt);
  const startWall = closed && wallStart !== undefined ? walls[wallStart] : undefined;
  const startDot = 9 * pt;
  // The arrow tip clears the start dot, so the head stays visible (at least 0.25 m along the wall).
  const startArrow = startWall?.length ? wallStartArrow(startWall, Math.min(startWall.length / 2, Math.max(0.25 / (zoomable ? committedZoom : 1), (startDot + 10 * pt) / scale))) : null;
  // P3-2f7e: "Başlangıç" 16 pt into the room from the start vertex and 10 pt back along the wall (outside the arrow);
  // skipped where it would cover this wall's number badge.
  const startLabelAt: Vec2 | null = wallNumbers && startWall?.length ? project([
    startWall.start[0] + (startWall.inwardNormal[0] * 16 - startWall.dir[0] * 10) * pt / scale,
    startWall.start[1] + (startWall.inwardNormal[1] * 16 - startWall.dir[1] * 10) * pt / scale,
  ]) : null;
  const startBadge = startWall?.length && wallBadgeVisible(startWall, scale, pt) ? project(wallBadgePoint(startWall, points, badgeRadius / scale)) : null;
  const startLabel = startLabelAt && !(startBadge && Math.hypot(startLabelAt[0] - startBadge[0], startLabelAt[1] - startBadge[1]) < badgeRadius + 12 * pt)
    ? startLabelAt : null;
  // P3-2f7f: the marked start, a 16 pt tick across its wall.
  const markWall = closed && markAlong ? walls[markAlong.wallIndex] : undefined;
  const markTick: [Vec2, Vec2] | null = markWall?.length && markAlong && Number.isFinite(markAlong.along) ? (() => {
    const at: Vec2 = [markWall.start[0] + markWall.dir[0] * markAlong.along, markWall.start[1] + markWall.dir[1] * markAlong.along];
    const half = 8 * pt / scale;
    return [project([at[0] - markWall.inwardNormal[0] * half, at[1] - markWall.inwardNormal[1] * half]),
      project([at[0] + markWall.inwardNormal[0] * half, at[1] + markWall.inwardNormal[1] * half])];
  })() : null;
  // P3-2f8c: a 28 pt bar across the wall at each end of the span (the hit area is computed, not drawn).
  const handleBars = spanGeometry && handleWall ? (['start', 'end'] as const).map((target) => {
    const along = target === 'start' ? spanGeometry.offset : spanGeometry.offset + spanGeometry.width;
    const at: Vec2 = [handleWall.start[0] + handleWall.dir[0] * along, handleWall.start[1] + handleWall.dir[1] * along];
    const half = 14 * pt / scale;
    return { target, a: project([at[0] - handleWall.inwardNormal[0] * half, at[1] - handleWall.inwardNormal[1] * half]),
      b: project([at[0] + handleWall.inwardNormal[0] * half, at[1] + handleWall.inwardNormal[1] * half]) };
  }) : [];
  const dimensionWall = closed && offsetDimension ? walls[offsetDimension.wallIndex] : undefined;
  const dimension = dimensionWall?.length && offsetDimension ? offsetDimensionPoints(dimensionWall, offsetDimension.offset) : null;
  // The length text sits 16 pt further into the room than the line's midpoint.
  const dimensionLabel = dimension && dimensionWall ? project([
    (dimension.from[0] + dimension.to[0]) / 2 + dimensionWall.inwardNormal[0] * 16 * pt / scale,
    (dimension.from[1] + dimension.to[1]) / 2 + dimensionWall.inwardNormal[1] * 16 * pt / scale,
  ]) : null;
  const headLength = 8 * pt / scale, headHalf = 4.5 * pt / scale;
  // P3-2g-g D1–D4: the added wall's ends. With two apart, the line between them places the end numbers (beyond each
  // end) and the length (beside the midpoint); a single end has its number above it.
  const [freeA, freeB] = freeMarks;
  const freeRun = freeA && freeB ? Math.hypot(freeB.point[0] - freeA.point[0], freeB.point[1] - freeA.point[1]) : 0;
  const freeDir: Vec2 | null = freeA && freeB && freeRun > 1e-9
    ? [(freeB.point[0] - freeA.point[0]) / freeRun, (freeB.point[1] - freeA.point[1]) / freeRun] : null;
  const freeLabelAt = (i: number): Vec2 => {
    const [x, z] = freeMarks[i]!.point, away = 12 * pt / scale;
    if (!freeDir || i > 1) return project([x, z - away]);
    const sign = i === 0 ? -1 : 1;
    return project([x + freeDir[0] * sign * away, z + freeDir[1] * sign * away]);
  };
  const freeLengthAt: Vec2 | null = freeLength && freeDir && freeA ? (() => {
    const side = freeLength.halfThickness + 12 * pt / scale;
    return project([freeA.point[0] + freeDir[0] * freeRun / 2 - freeDir[1] * side, freeA.point[1] + freeDir[1] * freeRun / 2 + freeDir[0] * side]);
  })() : null;
  return <View style={{ gap: 8 }}>
    <GestureDetector gesture={Gesture.Race(handlePan, planGestures)}>
      <View testID={freeform ? 'freeform-grid' : 'quick-preview'} accessibilityLabel={t('configurator.gridLabel')} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: W / H, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}><AnimatedGroup animatedProps={transform}>
            {freeform && <G>{Array.from({ length: 31 }, (_, i) => <Line key={`x${i}`} x1={i * 20} y1={0} x2={i * 20} y2={H} stroke={i % 2 ? colors.ink[100] : colors.ink[200]} strokeWidth={i % 2 ? 1 : 1.5} />)}
              {Array.from({ length: 25 }, (_, i) => <Line key={`z${i}`} x1={0} y1={i * 20} x2={W} y2={i * 20} stroke={i % 2 ? colors.ink[100] : colors.ink[200]} strokeWidth={i % 2 ? 1 : 1.5} />)}</G>}
            {closed && points.length >= 3 && <Polygon points={points.map((p) => project(p).join(',')).join(' ')} fill={colors.emerald[100]} />}
            {raisedAreas.map((area) => <G key={area.id}>
              <Polygon testID={`raised-footprint-${area.id}`} points={raisedAreaCorners(area).map((p) => project(p).join(',')).join(' ')}
                fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2 * k} />
              <SvgText testID={`raised-label-${area.id}`} x={project([area.x + area.width / 2, area.z + area.depth / 2])[0]}
                y={project([area.x + area.width / 2, area.z + area.depth / 2])[1]} textAnchor="middle" fill={colors.ink[950]} fontSize={labelFontSize * k}>
                {t('capture.level.planHeight', { height: Math.round(area.elevation * 100) })}
              </SvgText>
            </G>)}
            {objects.filter((o) => o.visible || highlighted(o.id)).map((o) => <Polygon key={o.id} testID={`captured-footprint-${o.id}`} points={footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => project(p).join(',')).join(' ')}
              fill={o.visible ? colors.ink[500] : 'none'} fillOpacity={0.4}
              stroke={highlighted(o.id) ? colors.copper[600] : colors.ink[700]}
              strokeWidth={(highlighted(o.id) ? 4 : 1) * k} strokeDasharray={!o.visible ? dash : undefined} />)}
            {/* P3-2g-f §3: an interior wall is a filled ink 700 bar with a 1.5 pt ink 950 outline; the highlighted one gets
                the 2f8 copper halo under it and a copper outline. Columns are unchanged. */}
            {structures.map((structure) => {
              const points = polygonPoints(structureCorners(structure));
              const highlight = structure.id === highlightStructureId;
              if (structure.kind !== 'WALL') return <Polygon key={structure.id} testID={`structure-footprint-${structure.id}`} points={points} fill={colors.ink[950]}
                stroke={highlight ? colors.copper[600] : undefined} strokeWidth={highlight ? 4 * k : 0} />;
              return <G key={structure.id}>
                {(highlight || structure.id === selectedOpeningHost) && <Polygon testID={`structure-halo-${structure.id}`} points={points} fill={colors.copper[100]} stroke={colors.copper[100]}
                  strokeWidth={14 * k} strokeLinejoin="round" />}
                {/* P3-2g-i: a wall hanging from the ceiling is a lighter bar with a dashed outline. */}
                <Polygon testID={`structure-footprint-${structure.id}`} points={points} fill={colors.ink[700]} fillOpacity={isHangingWall(structure) ? 0.35 : undefined}
                  stroke={highlight ? colors.copper[600] : colors.ink[950]} strokeWidth={highlight ? 4 * k : 1.5 * pt}
                  strokeDasharray={isHangingWall(structure) ? dash : undefined} />
              </G>;
            })}
            {/* P3-2g §6.3: interior-wall openings after the filled structures, so they draw on top: the span across the
                host footprint in the outer openings' colours and strokes; an arc only for a known swing. */}
            {structureOpenings.map((opening) => {
              const host = structures.find((structure) => structure.id === opening.structureId);
              if (!host || host.kind !== 'WALL' || ![opening.width, opening.offset].every(Number.isFinite)) return null;
              const axis = interiorWallAxis(host);
              const a = axisPoint(axis, opening.offset), b = axisPoint(axis, opening.offset + opening.width);
              const right = opening.swing.endsWith('RIGHT');
              const hinge = right ? b : a;
              const dir = right ? [-axis.dir[0], -axis.dir[1]] : axis.dir;
              const sign = opening.swing.startsWith('OUTWARD') ? -1 : 1;
              const arc = Array.from({ length: 17 }, (_, i) => {
                const angle = i * Math.PI / 32;
                return project([hinge[0] + opening.width * (dir[0]! * Math.cos(angle) + sign * axis.normal[0] * Math.sin(angle)), hinge[1] + opening.width * (dir[1]! * Math.cos(angle) + sign * axis.normal[1] * Math.sin(angle))]);
              });
              const gap = Math.max(8 * k, host.depth * scale + 2 * k);
              const selected = opening.id === highlightStructureOpeningId;
              return <G key={`structure-opening-${opening.id}`}>
                {/* P3-2g-g C1: the selected span's copper halo, 3 pt beyond the white gap on each side (14 on a 0.10 m wall). */}
                {selected && <Line testID="floor-plan-structure-opening-selected" x1={project(a)[0]} y1={project(a)[1]} x2={project(b)[0]} y2={project(b)[1]}
                  stroke={colors.copper[100]} strokeWidth={Math.max(14 * k, gap + 6 * k)} />}
                <Line x1={project(a)[0]} y1={project(a)[1]} x2={project(b)[0]} y2={project(b)[1]} stroke={colors.white} strokeWidth={gap} />
                <Line testID={`structure-opening-${opening.id}`} x1={project(a)[0]} y1={project(a)[1]} x2={project(b)[0]} y2={project(b)[1]}
                  stroke={selected ? colors.copper[600] : colors.copper[500]} strokeWidth={((opening.type === 'WINDOW' ? 5 : 2) + (selected ? 2 : 0)) * k}
                  strokeDasharray={opening.type === 'OPENING' ? dash : undefined} />
                {opening.type === 'DOOR' && opening.swing !== 'NONE' && <Polyline points={[project(hinge), ...arc, project(hinge)].map((p) => p.join(',')).join(' ')} fill="none" stroke={colors.copper[600]} strokeWidth={2 * k} />}
              </G>;
            })}
            {(() => {
              const host = fixedFace && structures.find((structure) => structure.id === fixedFace.structureId && structure.kind === 'WALL');
              if (!host || !fixedFace) return null;
              const axis = interiorWallAxis(host);
              const side = ((fixedFace.face === 1 ? 1 : -1) * axis.thickness) / 2;
              const [a, b] = [project(axisPoint(axis, 0, side)), project(axisPoint(axis, axis.length, side))];
              return <Line testID={`structure-fixed-face-${host.id}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.copper[600]} strokeWidth={7 * k} strokeLinecap="butt" />;
            })()}
            {ceilingAreas.map((area) => <Polygon key={area.id} testID={`ceiling-footprint-${area.id}`}
              points={ceilingAreaOutline(area).map((p) => project(p).join(',')).join(' ')} fill="none"
              stroke={area.id === highlightCeilingAreaId ? colors.copper[600] : colors.ink[700]} strokeWidth={(area.id === highlightCeilingAreaId ? 4 : 2) * k} strokeDasharray={dash} />)}
            {/* P3-2f8a (R6): the selected wall's halo before every wall body, so it never covers a neighbour at a corner. */}
            {haloEnds && <G>
              <Line testID="plan-selected-wall-halo" x1={haloEnds[0][0]} y1={haloEnds[0][1]} x2={haloEnds[1][0]} y2={haloEnds[1][1]}
                stroke={colors.copper[100]} strokeWidth={14 * k} strokeLinecap="round" />
            </G>}
            {walls.map((wall, i) => {
              const [start, end] = wallEnds[i]!;
              const danger = invalidEdges.includes(wall.index);
              const selected = selectedWall === wall.index;
              return <G key={wall.index}>
                <Line x1={start[0]} y1={start[1]} x2={end[0]} y2={end[1]}
                  stroke={danger ? colors.danger : selected && !wallNumbers ? colors.copper[600] : colors.ink[950]}
                  strokeWidth={(wallNumbers && selected ? 8 : 5) * k} />
                <WallLengthLabel index={wall.index} start={start} end={end} inwardNormal={wall.inwardNormal} corners={projectedCorners} scale={scale} width={width} zoom={zoom} tx={tx} ty={ty} danger={danger} text={t('configurator.metres', { value: formatLength(wall.length, i18n.language) })} />
              </G>;
            })}
            {closed && document.openings.map((opening) => {
              const wall = walls[opening.wallIndex];
              if (!wall || !wall.length || ![opening.width, opening.offset].every(Number.isFinite)) return null;
              const a: Vec2 = [wall.start[0] + wall.dir[0] * opening.offset, wall.start[1] + wall.dir[1] * opening.offset];
              const b: Vec2 = [a[0] + wall.dir[0] * opening.width, a[1] + wall.dir[1] * opening.width];
              const [x1, y1] = project(a);
              const [x2, y2] = project(b);
              const hinge = opening.swing.endsWith('RIGHT') ? b : a;
              const dir = opening.swing.endsWith('RIGHT') ? [-wall.dir[0], -wall.dir[1]] : wall.dir;
              const sign = opening.swing.startsWith('OUTWARD') ? -1 : 1;
              const arc = Array.from({ length: 17 }, (_, i) => {
                const angle = i * Math.PI / 32;
                return project([hinge[0] + opening.width * (dir[0]! * Math.cos(angle) + sign * wall.inwardNormal[0] * Math.sin(angle)), hinge[1] + opening.width * (dir[1]! * Math.cos(angle) + sign * wall.inwardNormal[1] * Math.sin(angle))]);
              });
              const highlight = highlightOpeningId === opening.id;
              const typeWidth = opening.type === 'WINDOW' ? 5 : 2;
              return <G key={opening.id}>
                <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke={colors.white} strokeWidth={8 * k} />
                <Line testID={`opening-stroke-${opening.id}`} x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={highlight ? colors.copper[600] : colors.copper[500]}
                  strokeWidth={(highlight && !wallNumbers ? 8 : typeWidth + (highlight ? 2 : 0)) * k}
                  strokeDasharray={opening.type === 'OPENING' ? dash : undefined} />
                {opening.type === 'DOOR' && opening.swing !== 'NONE' && <Polyline points={[project(hinge), ...arc, project(hinge)].map((p) => p.join(',')).join(' ')} fill="none" stroke={colors.copper[600]} strokeWidth={2 * k} />}
              </G>;
            })}
            {dimension && <G>
              <Line testID="plan-offset-dimension" x1={project(dimension.from)[0]} y1={project(dimension.from)[1]} x2={project(dimension.to)[0]} y2={project(dimension.to)[1]}
                stroke={colors.copper[600]} strokeWidth={2 * pt} />
              <Polygon points={polygonPoints(arrowHead(dimension.to, dimensionWall!.dir, headLength, headHalf))} fill={colors.copper[600]} />
              <Polygon points={polygonPoints(arrowHead(dimension.from, [-dimensionWall!.dir[0], -dimensionWall!.dir[1]], headLength, headHalf))} fill={colors.copper[600]} />
              <SvgText testID="plan-offset-dimension-text" x={dimensionLabel![0]} y={dimensionLabel![1]} textAnchor="middle" alignmentBaseline="middle" fill={colors.copper[600]} fontSize={12 * pt}>
                {t('configurator.metres', { value: formatLength(offsetDimension!.offset, i18n.language) })}
              </SvgText>
            </G>}
            {points.map((point, i) => <Circle key={i} testID={`plan-corner-${i}`} cx={project(point)[0]} cy={project(point)[1]} r={(highlightCorner === i ? 12 : i === 0 && !closed ? 10 : 6) * k} fill={highlightCorner === i ? colors.copper[600] : invalidEdges.includes(i) || invalidEdges.includes((i + points.length - 1) % points.length) ? colors.danger : colors.emerald[600]} stroke={colors.white} strokeWidth={2 * k} />)}
            {wallNumbers && closed && walls.filter((wall) => wall.length && wallBadgeVisible(wall, scale, svgPerPoint)).map((wall) => {
              const [cx, cy] = project(wallBadgePoint(wall, points, badgeRadius / scale));
              const selected = selectedWall === wall.index;
              return <G key={`badge-${wall.index}`}>
                <Circle testID={`wall-number-badge-${wall.index}`} cx={cx} cy={cy} r={badgeRadius} fill={selected ? colors.copper[600] : colors.white}
                  stroke={selected ? colors.copper[600] : colors.ink[950]} strokeWidth={1.5 * pt} />
                <SvgText testID={`wall-number-${wall.index}`} x={cx} y={cy} textAnchor="middle" alignmentBaseline="central"
                  fill={selected ? colors.white : colors.ink[950]} fontSize={13 * pt} fontWeight="600">{String(wall.index + 1)}</SvgText>
              </G>;
            })}
            {structureLabels && structures.map((structure) => {
              const text = structureLabels[structure.id];
              if (structure.kind !== 'WALL' || !text) return null;
              // Off the bar's midpoint along its normal: half the thickness and 12 pt of clearance.
              const axis = interiorWallAxis(structure);
              const [lx, ly] = project(axisPoint(axis, axis.length / 2, axis.thickness / 2 + 12 * pt / scale));
              return <G key={`structure-label-${structure.id}`}>
                <SvgText x={lx} y={ly} textAnchor="middle" alignmentBaseline="central" fill={colors.white} stroke={colors.white}
                  strokeWidth={3 * pt} fontSize={13 * pt} fontWeight="600">{text}</SvgText>
                <SvgText testID={`structure-label-${structure.id}`} x={lx} y={ly} textAnchor="middle" alignmentBaseline="central"
                  fill={structure.id === highlightStructureId ? colors.copper[600] : colors.ink[950]} fontSize={13 * pt} fontWeight="600">{text}</SvgText>
              </G>;
            })}
            {startWall && startArrow && <G>
              <Circle testID="plan-wall-start" cx={project(startWall.start)[0]} cy={project(startWall.start)[1]} r={startDot} fill={colors.copper[600]}
                stroke={colors.white} strokeWidth={2 * k} />
              <Line x1={project(startArrow.start)[0]} y1={project(startArrow.start)[1]} x2={project(startArrow.tip)[0]} y2={project(startArrow.tip)[1]}
                stroke={colors.ink[950]} strokeWidth={2.5 * pt} />
              <Polygon testID="plan-wall-start-arrow" points={polygonPoints(arrowHead(startArrow.tip, startWall.dir, headLength, headHalf))}
                fill={colors.ink[950]} stroke={colors.white} strokeWidth={k} />
              {/* A white halo under the copper text, so it reads over walls and the floor. */}
              {startLabel && <SvgText x={startLabel[0]} y={startLabel[1]} textAnchor="middle" alignmentBaseline="middle"
                fill={colors.white} stroke={colors.white} strokeWidth={3 * pt} fontSize={11 * pt} fontWeight="600">
                {t('capture.openings.wallStartLabel')}
              </SvgText>}
              {startLabel && <SvgText testID="plan-wall-start-label" x={startLabel[0]} y={startLabel[1]} textAnchor="middle" alignmentBaseline="middle"
                fill={colors.copper[600]} fontSize={11 * pt} fontWeight="600">
                {t('capture.openings.wallStartLabel')}
              </SvgText>}
            </G>}
            {markTick && <Line testID="plan-mark-start" x1={markTick[0][0]} y1={markTick[0][1]} x2={markTick[1][0]} y2={markTick[1][1]}
              stroke={colors.copper[600]} strokeWidth={3 * pt} strokeLinecap="round" />}
            {handleBars.map(({ target, a, b }) => {
              // The dragged bar (both for the body) is 6 pt; a white halo 3 pt wider keeps it readable over the wall.
              const bar = activeHandle === target || activeHandle === 'body' ? 6 : 4;
              return <G key={`span-handle-${target}`}>
                <Line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.white} strokeWidth={(bar + 3) * pt} strokeLinecap="round" />
                <Line testID={`plan-span-handle-${target}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={colors.copper[600]} strokeWidth={bar * pt} strokeLinecap="round" />
              </G>;
            })}
            {freeLengthAt && <G>
              <SvgText x={freeLengthAt[0]} y={freeLengthAt[1]} textAnchor="middle" alignmentBaseline="central" fill={colors.white} stroke={colors.white}
                strokeWidth={3 * pt} fontSize={13 * pt} fontWeight="600">{freeLength!.text}</SvgText>
              <SvgText testID="plan-free-length" x={freeLengthAt[0]} y={freeLengthAt[1]} textAnchor="middle" alignmentBaseline="central"
                fill={colors.copper[600]} fontSize={13 * pt} fontWeight="600">{freeLength!.text}</SvgText>
            </G>}
            {freeMarks.map((mark, i) => {
              const [cx, cy] = project(mark.point);
              const label = mark.label ? freeLabelAt(i) : null;
              return <G key={`free-mark-${i}`}>
                {freeMarks.length === 2 && activeFreeMark === i && <Circle testID="plan-free-mark-active" cx={cx} cy={cy} r={8 * pt} fill="none"
                  stroke={colors.copper[600]} strokeWidth={1.5 * pt} />}
                <Circle testID={`plan-free-mark-${i}`} cx={cx} cy={cy} r={4 * pt} fill={mark.snapped ? colors.copper[600] : colors.white}
                  stroke={mark.snapped ? colors.white : colors.copper[600]} strokeWidth={(mark.snapped ? 1.5 : 2) * pt} />
                {label && <SvgText x={label[0]} y={label[1]} textAnchor="middle" alignmentBaseline="central" fill={colors.white} stroke={colors.white}
                  strokeWidth={3 * pt} fontSize={11 * pt} fontWeight="700">{mark.label}</SvgText>}
                {label && <SvgText testID={`plan-free-mark-label-${i}`} x={label[0]} y={label[1]} textAnchor="middle" alignmentBaseline="central"
                  fill={colors.ink[950]} fontSize={11 * pt} fontWeight="700">{mark.label}</SvgText>}
              </G>;
            })}
            {!points.length && <SvgText x={W / 2} y={H / 2} textAnchor="middle" fill={colors.ink[700]} fontSize={20}>{t('configurator.tapCorners')}</SvgText>}
          </AnimatedGroup></Svg>
        {zoomable && cameraChanged && <View testID="plan-reset-overlay" style={{ position: 'absolute', top: 4, right: 4, borderRadius: 22, backgroundColor: colors.white }}>
          <IconButton testID="plan-reset-view" accessibilityLabel={t('configurator.resetView')} onPress={resetCamera}
            icon={<RotateCcw size={20} color={colors.ink[950]} />} />
        </View>}
      </View>
    </GestureDetector>
    {freeform && <Button variant="ghost" accessibilityLabel={t('configurator.resetView')} onPress={resetCamera}>{t('configurator.resetView')}</Button>}
  </View>;
}
