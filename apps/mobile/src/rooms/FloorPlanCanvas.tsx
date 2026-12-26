import { axisPoint, footprintCorners, interiorWallAxis, isHangingWall, structureCorners, raisedAreaCorners, areaOutline, pointInPolygon, polygonArea, ceilingAreaOutline, pointInRegion, wallsOf, type WallSegment } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import Svg, { Circle, G, Line, Path, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { RotateCcw } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { Button, IconButton } from '../ui';
import { MIN_WIDTH } from '../capture/openingEdits';
import { formatLength, wallHitAtPoint } from './configurator';
import {
  arrowHead, canvasMatrix, fitCamera, freeformFrame, gestureCamera, IDENTITY_CAMERA, offsetDimensionPoints, screenToPlan, spanHandleHit,
  visibleBounds, wallAlongAtScreen, wallBadgePoint, wallBadgeRadius, wallBadgeVisible, wallFocusCamera, wallLabelLayout, wallStartArrow,
  type CanvasCamera, type SpanGeometry,
} from './canvasTransform';

const W = 600;
const H = 480;
/** The reset overlay's corner: a 44 pt button 4 pt from the edges. */
const RESET_CORNER = 48;
/** P3-2f8c: a touch within 24 pt of a bar point (a 48 pt target) grabs it; a drag starts after 6 pt of movement. */
const HANDLE_SLOP = 24;
const HANDLE_ACTIVATE = 6;
export type SpanHandleTarget = 'start' | 'end' | 'body';
/** P3-2g-g D1/D2/D4: a marked end of a wall being added: filled when snapped, an outline when free, with its number. */
export interface FreeMark { point: Vec2; snapped?: boolean; label?: string }

/** The camera: fitted to the closed freeform plan, the untransformed view, or set by pinch/pan (and by a wall focus). */
type CameraView = 'fit' | 'grid' | CanvasCamera;

type PlanProps = {
  document: RoomDocument; objects?: RoomDocument['capturedObjects'];
  /** Detector suggestions: no fill, a copper[600] 2 px outline with a 4 3 dash; hidden objects keep a grey 6 4 dash
   * and the selection a 4 px stroke. capture-review shows the legend. */
  suggestedObjectIds?: readonly string[]; freeform?: boolean; closed?: boolean; invalidEdges?: number[]; selectedWall?: number;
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
  /** A second highlighted box (an overlap check marks both boxes of the pair). */
  highlightOtherObjectId?: string;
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
  /** M9-1f rev 3: numbered dots for the "Masa/raf üstü" row in focus (room-local metres, the plan's own frame). */
  surfaceMarkers?: readonly { n: number; x: number; z: number }[];
  /** Opt-in: numbered marks for the listed detections (room-local metres), screen-sized; the selected one is copper. */
  marks?: readonly PlanMark[];
  /**
   * Opt-in: a tap on a mark (44 pt, the nearest centre wins; a repeat tap walks through marks on the same spot), on a
   * mark's `area`, or, while there are no `marks`, on a `surfaceMarkers` dot.
   */
  onMarkPress?: (n: number) => void;
  /** Opt-in: a letter before the wall badge numbers, where the plan also numbers items. */
  wallLabelPrefix?: string;
};
export interface PlanMark { n: number; x: number; z: number; selected?: boolean; area?: readonly Vec2[] }

/** The number a tap means, or undefined. `slop` and `tie` are plan metres. */
export function markAt(marks: readonly PlanMark[], [x, z]: Vec2, slop: number, tie: number): number | undefined {
  const near = marks.map((mark) => ({ mark, distance: Math.hypot(mark.x - x, mark.z - z) })).filter((entry) => entry.distance <= slop)
    .sort((a, b) => a.distance - b.distance);
  if (near.length) {
    const stack = near.filter((entry) => entry.distance - near[0]!.distance <= tie);
    const current = stack.findIndex((entry) => entry.mark.selected);
    return stack[(current + 1) % stack.length]!.mark.n;
  }
  // No mark under the finger: the smallest footprint around it.
  return marks.filter((mark) => mark.area && pointInPolygon([x, z], mark.area as Vec2[]))
    .sort((a, b) => polygonArea(a.area as Vec2[]) - polygonArea(b.area as Vec2[]))[0]?.n;
}

/** Everything the static drawing needs; the camera-dependent labels and gestures stay in `FloorPlanCanvas`. */
type DrawingProps = Omit<PlanProps, 'onPoint' | 'onWall' | 'freeform' | 'closed' | 'focusWall' | 'preferWall' | 'onMiss' | 'onFreePoint' | 'spanHandles' | 'onMultiTouch' | 'onMarkPress'> & {
  closed: boolean; scale: number; ox: number; oz: number; labelFontSize: number; width: number; committedZoom: number;
  /** The span being edited with handles (zoomable only), and the bar being dragged. */
  spanGeometry: SpanGeometry | null; handleWall?: WallSegment; activeHandle: SpanHandleTarget | null;
};

function planWalls(points: Vec2[], closed: boolean) {
  return points.length >= 2 ? wallsOf(points).filter((wall) => closed || wall.index < points.length - 1) : [];
}

/** LV-4m: a point inside `polygon` for a plan label (centroid when inside, else the middle of the widest stretch on its row). */
export function polygonLabelPoint(polygon: readonly Vec2[]): Vec2 {
  const n = polygon.length;
  const mean: Vec2 = [polygon.reduce((a, [x]) => a + x, 0) / n, polygon.reduce((a, [, z]) => a + z, 0) / n];
  let a2 = 0, cx = 0, cz = 0;
  for (let i = 0; i < n; i++) {
    const [x0, z0] = polygon[i]!, [x1, z1] = polygon[(i + 1) % n]!;
    const cross = x0 * z1 - x1 * z0;
    a2 += cross; cx += (x0 + x1) * cross; cz += (z0 + z1) * cross;
  }
  if (Math.abs(a2) < 1e-9 || polygonArea(polygon) <= 0) return mean;
  const centroid: Vec2 = [cx / (3 * a2), cz / (3 * a2)];
  if (pointInPolygon(centroid, polygon)) return centroid;
  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x0, z0] = polygon[i]!, [x1, z1] = polygon[(i + 1) % n]!;
    if (z0 > centroid[1] !== z1 > centroid[1]) xs.push(x0 + ((centroid[1] - z0) / (z1 - z0)) * (x1 - x0));
  }
  xs.sort((p, q) => p - q);
  let best: Vec2 | null = null, widest = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1]! - xs[i]! > widest) { widest = xs[i + 1]! - xs[i]!; best = [(xs[i]! + xs[i + 1]!) / 2, centroid[1]]; }
  }
  return best ?? (pointInPolygon(mean, polygon) ? mean : polygon[0]!);
}

/** LV-8a: `x,z` rings of an area's holes (an area without `holes` has none). */
const areaHoleRings = (area: { holes?: readonly (readonly Vec2[])[] }): Vec2[][] => (area.holes ?? []).filter((ring) => ring.length >= 3).map((ring) => ring.map(([x, z]) => [x, z] as Vec2));

/** LV-8a: a label point inside the region (outline minus holes): the outline's own point, else the widest stretch on a row. */
export function regionLabelPoint(outline: readonly Vec2[], holes: readonly (readonly Vec2[])[]): Vec2 {
  const first = polygonLabelPoint(outline);
  const region = { outline: outline as Vec2[], holes: holes as Vec2[][] };
  if (holes.length === 0 || pointInRegion(first, region)) return first;
  const zs = outline.map((p) => p[1]);
  const [minZ, maxZ] = [Math.min(...zs), Math.max(...zs)];
  let best: Vec2 | null = null, widest = 0;
  for (let row = 1; row < 20; row++) {
    const z = minZ + ((maxZ - minZ) * row) / 20 + 1e-7;
    const xs: number[] = [];
    for (const ring of [outline, ...holes]) {
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i]!, [x1, z1] = ring[(i + 1) % ring.length]!;
        if (z0 > z !== z1 > z) xs.push(x0 + ((z - z0) / (z1 - z0)) * (x1 - x0));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const mid: Vec2 = [(xs[i]! + xs[i + 1]!) / 2, z];
      if (xs[i + 1]! - xs[i]! > widest && pointInRegion(mid, region)) { widest = xs[i + 1]! - xs[i]!; best = mid; }
    }
  }
  return best ?? first;
}

/**
 * The camera is React state and the whole plan, labels included, is drawn from it in one render, so the labels can
 * never drift from the walls (AI-13c). The static drawing is memoised, so a gesture frame only re-renders the transform
 * and the labels. The span-handle gesture runs on the UI thread and reads a shared-value mirror of the camera.
 */
export function FloorPlanCanvas({
  document, freeform = false, closed = true, invalidEdges, selectedWall, onPoint, onWall, onFreePoint, preferWall, onMiss,
  zoomable = false, focusWall, spanHandles, onMultiTouch, onMarkPress, ...drawing
}: PlanProps) {
  const { t, i18n } = useTranslation();
  const [width, setWidth] = useState(360);
  const points = document.floorPolygon;
  const zoomGestures = freeform || zoomable;
  const canFit = freeform && closed && points.length >= 3;
  // A plan that arrives closed (an AI draft, a mode switch) opens fitted; drawing from scratch keeps the grid.
  const [view, setView] = useState<CameraView>(() => canFit ? 'fit' : 'grid');
  const [wasClosed, setWasClosed] = useState(closed);
  // P3-2f7e: the zoom after the last pinch, focus or reset; screen-sized drawings are divided by it (F7). It is state of its
  // own, committed when a pinch ends, so a pinch does not redraw the plan on every frame.
  const [committedZoom, setCommittedZoom] = useState(1);
  // While true, a width change re-applies the last focus; a pinch or pan by the user ends it.
  const followFocus = useSharedValue(false);
  const appliedFocus = useRef<number | undefined>(undefined);
  const previousWidth = useRef(width);
  // Gesture bookkeeping only (read in JS callbacks, never rendered). Pinch and pan share one start camera; when one
  // starts while the other runs, the start is rebased on the current camera and the other's progress so far.
  const multiTouch = useSharedValue(false);
  const gestureStart = useSharedValue<CanvasCamera>(IDENTITY_CAMERA);
  const focal = useSharedValue<Vec2>([0, 0]);
  const factor = useSharedValue(1);
  const factorBase = useSharedValue(1);
  const translation = useSharedValue<Vec2>([0, 0]);
  const translationBase = useSharedValue<Vec2>([0, 0]);
  const lastCamera = useSharedValue<CanvasCamera>(IDENTITY_CAMERA);
  const pinchActive = useSharedValue(false);
  const panActive = useSharedValue(false);
  const xs = points.map((p) => p[0]);
  const zs = points.map((p) => p[1]);
  const minX = freeform ? 0 : Math.min(0, ...xs);
  const minZ = freeform ? 0 : Math.min(0, ...zs);
  const spanX = Math.max(1, ...xs) - minX;
  const spanZ = Math.max(1, ...zs) - minZ;
  const labelFontSize = 14 * W / width;
  const labelPaddingX = labelFontSize * 0.65 * 7 + 10 + 4 * W / width;
  const labelPaddingY = labelFontSize * 1.2 + 10 + 4 * W / width;
  // Freeform keeps the fixed 15 × 12 m grid unless the plan (e.g. an AI draft) is larger; then the grid grows to fit.
  const frame = freeformFrame(points, W, H);
  const scale = freeform ? frame.pixelsPerMetre : Math.min((W - 2 * labelPaddingX) / (spanX + 0.7), (H - 2 * labelPaddingY) / (spanZ + 0.7));
  const ox = freeform ? frame.origin[0] : (W - spanX * scale) / 2 - minX * scale;
  const oz = freeform ? frame.origin[1] : (H - spanZ * scale) / 2 - minZ * scale;
  // P3-2f8b (R4): stable inputs, so the handle gesture is not rebuilt on every render of the editor.
  const viewport = { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H };
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  // The padding is in screen-constant view-box units: room for the outward wall labels at any zoom.
  const planFit = freeform && points.length >= 3
    ? fitCamera({ left: ox + Math.min(...xs) * scale, right: ox + Math.max(...xs) * scale, top: oz + Math.min(...zs) * scale, bottom: oz + Math.max(...zs) * scale }, viewport, [labelPaddingX, labelPaddingY])
    : IDENTITY_CAMERA;
  const fitted = canFit ? planFit : IDENTITY_CAMERA;
  const resolve = (current: CameraView): CanvasCamera => !zoomGestures || current === 'grid' ? IDENTITY_CAMERA : current === 'fit' ? fitted : current;
  const camera = resolve(view);
  // P3-2f7e (F11): the reset overlay shows while the camera is off its start.
  const cameraChanged = camera.scale !== 1 || camera.offset[0] !== 0 || camera.offset[1] !== 0;
  if (wasClosed !== closed) {
    // Undo opens a fitted plan: freeze that view so nothing jumps under the user's finger. Clear goes back to the
    // grid, so drawing a new outline behaves like a fresh session (closing it does not jump into a fitted view).
    setWasClosed(closed);
    if (!closed && view === 'fit') setView(points.length >= 3 ? planFit : 'grid');
  }
  // An empty plan (Clear, or undo down to nothing) always starts over on the plain grid.
  if (freeform && !points.length && view !== 'grid') setView('grid');
  const walls = planWalls(points, closed);
  // The UI-thread span-handle gesture reads the camera from here (set after each render that changed it).
  const cameraMirror = useSharedValue<CanvasCamera>(IDENTITY_CAMERA);
  useEffect(() => { cameraMirror.set(camera); }, [camera.scale, camera.offset[0], camera.offset[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  const tap = Gesture.Tap().enabled(!!onPoint || !!onWall || !!onMarkPress || (closed && !!onFreePoint)).maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); }).onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); }).onEnd((event, success) => {
    if (!success || multiTouch.get()) return;
    // P3-2f7e: a tap on the reset overlay (top-right 44 pt button, 4 pt inset) is not a plan tap.
    if (zoomable && cameraChanged && event.x >= width - RESET_CORNER && event.y <= RESET_CORNER) return;
    const point = screenToPlan([event.x, event.y], camera, viewport, { origin: [ox, oz], pixelsPerMetre: scale });
    if (onMarkPress) {
      const perPoint = W / width / scale / camera.scale;
      const targets = drawing.marks?.length ? drawing.marks : drawing.surfaceMarkers ?? [];
      const n = markAt(targets, point, 22 * perPoint, 6 * perPoint);
      if (n !== undefined) { onMarkPress(n); return; }
    }
    if (!closed) {
      if (point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ) onPoint?.(point);
    } else if (onFreePoint) {
      onFreePoint(point, W / width / scale / camera.scale);
    } else {
      const hit = wallHitAtPoint(points, point, 22 * W / width / scale / camera.scale, preferWall);
      if (hit) onWall?.(hit.index, hit.along, W / width / scale / camera.scale);
      else onMiss?.();
    }
  });
  // P3-2f8c: the span handles. The gesture reads plain captured geometry on the UI thread (never `wallsOf`); the
  // drag state lives in shared values, and only the dragged bar's look is React state (set on activate and finalize).
  const handleWall = zoomable && closed && spanHandles ? walls[spanHandles.wallIndex] : undefined;
  const handleOffset = spanHandles?.offset ?? Number.NaN, handleWidth = spanHandles?.width ?? Number.NaN;
  const spanGeometry: SpanGeometry | null = handleWall && handleWall.length >= MIN_WIDTH - 1e-9
    && Number.isFinite(handleOffset) && Number.isFinite(handleWidth)
    ? { start: handleWall.start, dir: handleWall.dir, length: handleWall.length, offset: handleOffset, width: handleWidth, origin: [ox, oz], pixelsPerMetre: scale }
    : null;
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
    return { scale: cameraMirror.value.scale, offset: cameraMirror.value.offset };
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
      scheduleOnRN(deliverDrag, target, W / width / scale / cameraMirror.value.scale);
    })
    .onFinalize(() => {
      const target = handleTarget.value;
      // R8: an ended or cancelled drag emits its last value once, so the span stays where the finger left it.
      if (handleState.value === 2 && target && spanGeometry) scheduleOnRN(finishDrag, target, dragValue(spanGeometry), W / width / scale / cameraMirror.value.scale);
      else if (handleState.value === 2) scheduleOnRN(setActiveHandle, null);
      handleState.value = 0;
      handleTarget.value = null;
      lastSentCm.value = Number.NaN;
    });
  // Pinch zooms about its focal point and two-finger pan moves; they run together from one shared start camera.
  // Whenever one starts or ends while the other may continue, the start is rebased on the last applied camera, so a
  // finger lifting a frame early never undoes the other gesture's progress.
  const rebase = () => { gestureStart.set(lastCamera.get()); factorBase.set(factor.get()); translationBase.set(translation.get()); };
  const apply = () => {
    const [tx, ty] = translation.get();
    const [bx, by] = translationBase.get();
    const next = gestureCamera(gestureStart.get(), factor.get() / factorBase.get(), focal.get(), [tx - bx, ty - by], viewport);
    lastCamera.set(next);
    setView(next);
  };
  const pinch = Gesture.Pinch().enabled(zoomGestures).runOnJS(true)
    .onStart((event) => { followFocus.set(false); if (!panActive.get()) lastCamera.set(camera); factor.set(1); focal.set([event.focalX, event.focalY]); rebase(); pinchActive.set(true); })
    .onUpdate((event) => { factor.set(event.scale); apply(); })
    .onFinalize(() => { if (pinchActive.get()) { rebase(); pinchActive.set(false); if (zoomable) setCommittedZoom(lastCamera.get().scale); } });
  const pan = Gesture.Pan().enabled(zoomGestures).minPointers(2).averageTouches(true).runOnJS(true)
    .onStart(() => { followFocus.set(false); if (!pinchActive.get()) lastCamera.set(camera); translation.set([0, 0]); rebase(); panActive.set(true); })
    .onUpdate((event) => { translation.set([event.translationX, event.translationY]); apply(); })
    .onFinalize(() => { if (panActive.get()) { rebase(); panActive.set(false); } });
  const planGestures = onMultiTouch ? Gesture.Simultaneous(tap, pinch, pan, touchWatch) : Gesture.Simultaneous(tap, pinch, pan);
  // P3-2f7e (F2): a focus token zooms onto its wall after layout; a width change (expand, keyboard) re-applies a focus
  // the user has not moved away from, else rescales the pan offset (screen points), so the same part stays in view.
  useEffect(() => {
    const previous = previousWidth.current;
    previousWidth.current = width;
    if (!zoomable) return;
    const wall = focusWall ? walls[focusWall.wall] : undefined;
    if (focusWall && wall?.length && (focusWall.nonce !== appliedFocus.current || (previous !== width && followFocus.get()))) {
      appliedFocus.current = focusWall.nonce;
      const next = wallFocusCamera(wall, { origin: [ox, oz], pixelsPerMetre: scale }, viewport);
      lastCamera.set(next);
      setView(next);
      followFocus.set(true);
      setCommittedZoom(next.scale);
      return;
    }
    if (previous !== width && previous > 0) {
      setView((current) => (typeof current === 'object'
        ? { ...current, offset: [current.offset[0] * width / previous, current.offset[1] * width / previous] }
        : current));
    }
  }, [focusWall?.nonce, width]); // eslint-disable-line react-hooks/exhaustive-deps
  const resetCamera = () => {
    setView(canFit ? 'fit' : 'grid');
    lastCamera.set(IDENTITY_CAMERA);
    followFocus.set(false);
    setCommittedZoom(1);
  };
  const matrix = canvasMatrix(camera, viewport);
  const bounds = visibleBounds(camera, viewport);
  const corners = points.map(project);
  return <View style={{ gap: 8 }}>
    <GestureDetector gesture={Gesture.Race(handlePan, planGestures)}>
      <View testID={freeform ? 'freeform-grid' : 'quick-preview'} accessibilityLabel={t('configurator.gridLabel')} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: W / H, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}><G testID="plan-camera" transform={`matrix(${matrix.join(' ')})`}>
            {freeform && <PlanGrid scale={scale} ox={ox} oz={oz} {...gridExtent(frame, bounds, ox, oz, scale)} />}
            <PlanDrawing document={document} closed={closed} invalidEdges={invalidEdges} selectedWall={selectedWall} scale={scale} ox={ox} oz={oz}
              labelFontSize={labelFontSize} width={width} committedZoom={committedZoom} zoomable={zoomable}
              spanGeometry={spanGeometry} handleWall={handleWall} activeHandle={activeHandle} {...drawing} />
            {walls.map((wall) => {
              const text = t('configurator.metres', { value: formatLength(wall.length, i18n.language) });
              const placed = wallLabelLayout(project(wall.start), project(wall.end), wall.inwardNormal, corners, text.length, scale, W / width, camera.scale, bounds);
              return <SvgText key={wall.index} testID={`wall-label-${wall.index}`} x={placed.x} y={placed.y} fontSize={placed.fontSize} textAnchor="middle" alignmentBaseline="middle"
                fill={invalidEdges?.includes(wall.index) ? colors.danger : colors.ink[700]}>{text}</SvgText>;
            })}
          </G></Svg>
        {zoomable && cameraChanged && <View testID="plan-reset-overlay" style={{ position: 'absolute', top: 4, right: 4, borderRadius: 22, backgroundColor: colors.white }}>
          <IconButton testID="plan-reset-view" accessibilityLabel={t('configurator.resetView')} onPress={resetCamera}
            icon={<RotateCcw size={20} color={colors.ink[950]} />} />
        </View>}
      </View>
    </GestureDetector>
    {freeform && <Button testID="canvas-reset-view" variant="ghost" accessibilityLabel={t('configurator.resetView')} onPress={resetCamera}>{t('configurator.resetView')}</Button>}
  </View>;
}

/** Half-metre grid indices covering the frame and everything the camera shows (so a fitted or zoomed-out view has no blank edges). */
function gridExtent(frame: { minX: number; maxX: number; minZ: number; maxZ: number }, bounds: { left: number; right: number; top: number; bottom: number }, ox: number, oz: number, scale: number) {
  const cap = 400; // half-metre lines per axis; zoom is clamped, so this only guards degenerate input
  const fromX = Math.max(-cap, Math.min(frame.minX * 2, Math.floor((bounds.left - ox) / scale * 2)));
  const toX = Math.min(cap, Math.max(frame.maxX * 2, Math.ceil((bounds.right - ox) / scale * 2)));
  const fromZ = Math.max(-cap, Math.min(frame.minZ * 2, Math.floor((bounds.top - oz) / scale * 2)));
  const toZ = Math.min(cap, Math.max(frame.maxZ * 2, Math.ceil((bounds.bottom - oz) / scale * 2)));
  return { fromX, toX, fromZ, toZ };
}

/** Memoised on whole half-metre indices, so a gesture frame re-renders the grid only when new lines come into view. */
const PlanGrid = memo(function PlanGrid({ scale, ox, oz, fromX, toX, fromZ, toZ }: { scale: number; ox: number; oz: number; fromX: number; toX: number; fromZ: number; toZ: number }) {
  const x1 = ox + fromX / 2 * scale;
  const x2 = ox + toX / 2 * scale;
  const z1 = oz + fromZ / 2 * scale;
  const z2 = oz + toZ / 2 * scale;
  const line = (i: number) => ({ stroke: i % 2 ? colors.ink[100] : colors.ink[200], strokeWidth: i % 2 ? 1 : 1.5 });
  return <G testID="plan-grid">
    {Array.from({ length: toX - fromX + 1 }, (_, n) => fromX + n).map((i) => <Line key={`x${i}`} x1={ox + i / 2 * scale} y1={z1} x2={ox + i / 2 * scale} y2={z2} {...line(Math.abs(i))} />)}
    {Array.from({ length: toZ - fromZ + 1 }, (_, n) => fromZ + n).map((i) => <Line key={`z${i}`} x1={x1} y1={oz + i / 2 * scale} x2={x2} y2={oz + i / 2 * scale} {...line(Math.abs(i))} />)}
  </G>;
});

const PlanDrawing = memo(function PlanDrawing({
  document, closed, invalidEdges = [], selectedWall, scale, ox, oz, labelFontSize, width, committedZoom, zoomable = false,
  wallNumbers = false, wallStart, offsetDimension, highlightCorner, highlightOpeningId, highlightObjectId, highlightObjectIds, highlightOtherObjectId, highlightStructureId,
  highlightStructureOpeningId, highlightCeilingAreaId, fixedFace, objects = [], suggestedObjectIds = [], structures = [], structureOpenings = [], structureLabels,
  freeMarks = [], activeFreeMark, freeLength, ceilingAreas = [], raisedAreas = [], surfaceMarkers = [], markAlong, spanGeometry, handleWall, activeHandle, marks = [], wallLabelPrefix = '',
}: DrawingProps) {
  const { t, i18n } = useTranslation();
  const points = document.floorPolygon;
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  const walls = useMemo(() => planWalls(points, closed), [points, closed]);
  const wallEnds = useMemo(() => walls.map((wall): [Vec2, Vec2] => [
    [ox + wall.start[0] * scale, oz + wall.start[1] * scale], [ox + wall.end[0] * scale, oz + wall.end[1] * scale],
  ]), [walls, ox, oz, scale]);
  const svgPerPoint = W / width;
  // F7: in zoomable mode, screen-sized strokes and radii keep their size at any committed zoom.
  const k = zoomable ? 1 / committedZoom : 1;
  const pt = svgPerPoint * k;
  // P3-2f8b: dashes keep their screen length at any committed zoom too ("6 4" at k = 1).
  const dash = `${6 * k} ${4 * k}`;
  const haloEnds = wallNumbers && selectedWall !== undefined && !invalidEdges.includes(selectedWall) && walls[selectedWall] ? wallEnds[selectedWall] : undefined;
  const highlighted = (id: string) => id === highlightObjectId || id === highlightOtherObjectId || !!highlightObjectIds?.includes(id);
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
  return <>
            {closed && points.length >= 3 && <Polygon points={points.map((p) => project(p).join(',')).join(' ')} fill={colors.emerald[100]} />}
            {raisedAreas.map((area) => {
              // LV-4m: a raised side is drawn along its polygon and labelled at a point inside it.
              // LV-8a: a ring (holes) is one even-odd path, so the holes stay open; every area of the list is drawn.
              const holes = areaHoleRings(area);
              const outline = area.polygon ? areaOutline(area) : raisedAreaCorners(area);
              const [lx, lz] = holes.length > 0 ? regionLabelPoint(outline, holes) : area.polygon ? polygonLabelPoint(outline) : [area.x + area.width / 2, area.z + area.depth / 2];
              return <G key={area.id}>
                {holes.length > 0
                  ? <Path testID={`raised-footprint-${area.id}`} d={[outline, ...holes].map((ring) => `M${ring.map((p) => project(p).join(',')).join(' L')} Z`).join(' ')}
                    fillRule="evenodd" fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2 * k} />
                  : <Polygon testID={`raised-footprint-${area.id}`} points={outline.map((p) => project(p).join(',')).join(' ')}
                    fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2 * k} />}
                <SvgText testID={`raised-label-${area.id}`} x={project([lx, lz])[0]}
                  y={project([lx, lz])[1]} textAnchor="middle" fill={colors.ink[950]} fontSize={labelFontSize * k}>
                  {t('capture.level.planHeight', { height: Math.round(area.elevation * 100) })}
                </SvgText>
              </G>;
            })}
            {objects.filter((o) => o.visible || highlighted(o.id)).map((o) => {
              const suggested = suggestedObjectIds.includes(o.id);
              return <Polygon key={o.id} testID={`captured-footprint-${o.id}`} points={footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => project(p).join(',')).join(' ')}
                fill={o.visible && !suggested ? colors.ink[500] : 'none'} fillOpacity={0.4}
                stroke={highlighted(o.id) || suggested ? colors.copper[600] : colors.ink[700]}
                strokeWidth={(highlighted(o.id) ? 4 : suggested ? 2 : 1) * k} strokeDasharray={suggested ? `${4 * k} ${3 * k}` : !o.visible ? dash : undefined} />;
            })}
            {surfaceMarkers.map((marker) => {
              const [cx, cy] = project([marker.x, marker.z]);
              return <G key={`surface-marker-${marker.n}`} testID={`plan-surface-marker-${marker.n}`}>
                <Circle cx={cx} cy={cy} r={11 * k} fill={colors.copper[600]} stroke={colors.white} strokeWidth={2 * k} />
                <SvgText x={cx} y={cy + labelFontSize * k * 0.35} textAnchor="middle" fill={colors.white} fontSize={labelFontSize * k} fontWeight="bold">{marker.n}</SvgText>
              </G>;
            })}
            {/* A wall item's footprint is too thin to see: the selected one also gets a 6 px segment along its width. */}
            {objects.filter((o) => highlighted(o.id) && o.anchor === 'WALL').map((o) => {
              const half = o.width / 2;
              const c = Math.cos(o.rotationY);
              const s = Math.sin(o.rotationY);
              const [x1, y1] = project([o.position.x - half * c, o.position.z + half * s]);
              const [x2, y2] = project([o.position.x + half * c, o.position.z - half * s]);
              return <Line key={`wall-highlight-${o.id}`} testID={`captured-wall-highlight-${o.id}`} x1={x1} y1={y1} x2={x2} y2={y2}
                stroke={colors.copper[600]} strokeWidth={6 * k} strokeLinecap="round" />;
            })}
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
            {ceilingAreas.map((area) => {
              const holes = areaHoleRings(area);
              const stroke = area.id === highlightCeilingAreaId ? colors.copper[600] : colors.ink[700];
              const strokeWidth = (area.id === highlightCeilingAreaId ? 4 : 2) * k;
              // LV-8a: holes are extra dashed rings of the same path (nothing is filled).
              return holes.length > 0
                ? <Path key={area.id} testID={`ceiling-footprint-${area.id}`} fillRule="evenodd" fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={dash}
                  d={[ceilingAreaOutline(area), ...holes].map((ring) => `M${ring.map((p) => project(p).join(',')).join(' L')} Z`).join(' ')} />
                : <Polygon key={area.id} testID={`ceiling-footprint-${area.id}`}
                  points={ceilingAreaOutline(area).map((p) => project(p).join(',')).join(' ')} fill="none"
                  stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={dash} />;
            })}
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
                  fill={selected ? colors.white : colors.ink[950]} fontSize={(wallLabelPrefix ? 11 : 13) * pt} fontWeight="600">{`${wallLabelPrefix}${wall.index + 1}`}</SvgText>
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
            {/* Item marks last, the selected one on top. */}
            {[...marks].sort((a, b) => Number(!!a.selected) - Number(!!b.selected)).map((mark) => {
              const [cx, cy] = project([mark.x, mark.z]);
              return <G key={`mark-${mark.n}`} testID={`plan-mark-${mark.n}`}>
                <Circle testID={`plan-mark-dot-${mark.n}`} cx={cx} cy={cy} r={(mark.selected ? 14 : 11) * pt} fill={mark.selected ? colors.copper[600] : colors.ink[950]}
                  stroke={colors.white} strokeWidth={2 * pt} />
                <SvgText x={cx} y={cy} textAnchor="middle" alignmentBaseline="central" fill={colors.white} fontSize={(mark.selected ? 14 : 12) * pt} fontWeight="700">{String(mark.n)}</SvgText>
              </G>;
            })}
            {!points.length && <SvgText x={W / 2} y={H / 2} textAnchor="middle" fill={colors.ink[700]} fontSize={20}>{t('configurator.tapCorners')}</SvgText>}
  </>;
});
