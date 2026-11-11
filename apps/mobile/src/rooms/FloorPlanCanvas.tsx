import { footprintCorners, structureCorners, raisedAreaCorners, wallsOf } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { memo, useState } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { Button } from '../ui';
import { formatLength, wallAtPoint } from './configurator';
import { canvasMatrix, fitCamera, freeformFrame, gestureCamera, IDENTITY_CAMERA, screenToPlan, visibleBounds, wallLabelLayout, type CanvasCamera } from './canvasTransform';

const W = 600;
const H = 480;

/** The freeform camera: fitted to the closed plan, the untransformed grid, or set by pinch/pan. */
type CameraView = 'fit' | 'grid' | CanvasCamera;

type PlanProps = {
  document: RoomDocument; objects?: RoomDocument['capturedObjects'];
  /** Detector suggestions: no fill, a copper[600] 2 px outline with a 4 3 dash; hidden objects keep a grey 6 4 dash
   * and the selection a 4 px stroke. capture-review shows the legend. */
  suggestedObjectIds?: readonly string[]; freeform?: boolean; closed?: boolean; invalidEdges?: number[]; selectedWall?: number;
  onPoint?: (point: Vec2) => void; onWall?: (index: number) => void;
  highlightCorner?: number;
  highlightOpeningId?: string;
  highlightObjectId?: string;
  /** A second highlighted box (an overlap check marks both boxes of the pair). */
  highlightOtherObjectId?: string;
  highlightStructureId?: string;
  highlightCeilingAreaId?: string;
  structures?: RoomDocument['structures'];
  ceilingAreas?: RoomDocument['ceilingAreas'];
  raisedAreas?: RoomDocument['raisedAreas'];
  /** M9-1f rev 3: numbered dots for the "Masa/raf üstü" row in focus (room-local metres, the plan's own frame). */
  surfaceMarkers?: readonly { n: number; x: number; z: number }[];
};

function planWalls(points: Vec2[], closed: boolean) {
  return points.length >= 2 ? wallsOf(points).filter((wall) => closed || wall.index < points.length - 1) : [];
}

/**
 * The camera is React state and the whole plan, labels included, is drawn from it in one render, so the labels can
 * never drift from the walls. (Before AI-13c the camera lived in UI-thread animated SVG props; every React re-render
 * re-sent their mount-time values, so the group and the labels could disagree and Reset could be a no-op.) The static
 * drawing is memoised, so a gesture frame only re-renders the transform and the labels.
 */
export function FloorPlanCanvas({ document, freeform = false, closed = true, invalidEdges, selectedWall, onPoint, onWall, ...drawing }: PlanProps) {
  const { t, i18n } = useTranslation();
  const [width, setWidth] = useState(360);
  const points = document.floorPolygon;
  const canFit = freeform && closed && points.length >= 3;
  // A plan that arrives closed (an AI draft, a mode switch) opens fitted; drawing from scratch keeps the grid.
  const [view, setView] = useState<CameraView>(() => canFit ? 'fit' : 'grid');
  const [wasClosed, setWasClosed] = useState(closed);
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
  const viewport = { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H };
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  // The padding is in screen-constant view-box units: room for the outward wall labels at any zoom.
  const planFit = freeform && points.length >= 3
    ? fitCamera({ left: ox + Math.min(...xs) * scale, right: ox + Math.max(...xs) * scale, top: oz + Math.min(...zs) * scale, bottom: oz + Math.max(...zs) * scale }, viewport, [labelPaddingX, labelPaddingY])
    : IDENTITY_CAMERA;
  const fitted = canFit ? planFit : IDENTITY_CAMERA;
  const resolve = (current: CameraView): CanvasCamera => !freeform || current === 'grid' ? IDENTITY_CAMERA : current === 'fit' ? fitted : current;
  const camera = resolve(view);
  if (wasClosed !== closed) {
    // Undo opens a fitted plan: freeze that view so nothing jumps under the user's finger. Clear goes back to the
    // grid, so drawing a new outline behaves like a fresh session (closing it does not jump into a fitted view).
    setWasClosed(closed);
    if (!closed && view === 'fit') setView(points.length >= 3 ? planFit : 'grid');
  }
  // An empty plan (Clear, or undo down to nothing) always starts over on the plain grid.
  if (freeform && !points.length && view !== 'grid') setView('grid');
  const tap = Gesture.Tap().enabled(!!onPoint || !!onWall).maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); }).onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); }).onEnd((event, success) => {
    if (!success || multiTouch.get()) return;
    const point = screenToPlan([event.x, event.y], camera, viewport, { origin: [ox, oz], pixelsPerMetre: scale });
    if (!closed) {
      if (point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ) onPoint?.(point);
    } else {
      const edge = wallAtPoint(points, point, 22 * W / width / scale / camera.scale);
      if (edge !== undefined) onWall?.(edge);
    }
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
  const pinch = Gesture.Pinch().enabled(freeform).runOnJS(true)
    .onStart((event) => { if (!panActive.get()) lastCamera.set(camera); factor.set(1); focal.set([event.focalX, event.focalY]); rebase(); pinchActive.set(true); })
    .onUpdate((event) => { factor.set(event.scale); apply(); })
    .onFinalize(() => { if (pinchActive.get()) { rebase(); pinchActive.set(false); } });
  const pan = Gesture.Pan().enabled(freeform).minPointers(2).averageTouches(true).runOnJS(true)
    .onStart(() => { if (!pinchActive.get()) lastCamera.set(camera); translation.set([0, 0]); rebase(); panActive.set(true); })
    .onUpdate((event) => { translation.set([event.translationX, event.translationY]); apply(); })
    .onFinalize(() => { if (panActive.get()) { rebase(); panActive.set(false); } });
  const matrix = canvasMatrix(camera, viewport);
  const bounds = visibleBounds(camera, viewport);
  const walls = planWalls(points, closed);
  const corners = points.map(project);
  return <View style={{ gap: 8 }}>
    <GestureDetector gesture={Gesture.Simultaneous(tap, pinch, pan)}>
      <View testID={freeform ? 'freeform-grid' : 'quick-preview'} accessibilityLabel={t('configurator.gridLabel')} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: W / H, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}><G testID="plan-camera" transform={`matrix(${matrix.join(' ')})`}>
            {freeform && <PlanGrid scale={scale} ox={ox} oz={oz} {...gridExtent(frame, bounds, ox, oz, scale)} />}
            <PlanDrawing document={document} closed={closed} invalidEdges={invalidEdges} selectedWall={selectedWall} scale={scale} ox={ox} oz={oz}
              labelFontSize={labelFontSize} {...drawing} />
            {walls.map((wall) => {
              const text = t('configurator.metres', { value: formatLength(wall.length, i18n.language) });
              const placed = wallLabelLayout(project(wall.start), project(wall.end), wall.inwardNormal, corners, text.length, scale, W / width, camera.scale, bounds);
              return <SvgText key={wall.index} testID={`wall-label-${wall.index}`} x={placed.x} y={placed.y} fontSize={placed.fontSize} textAnchor="middle" alignmentBaseline="middle"
                fill={invalidEdges?.includes(wall.index) ? colors.danger : colors.ink[700]}>{text}</SvgText>;
            })}
          </G></Svg>
      </View>
    </GestureDetector>
    {freeform && <Button testID="canvas-reset-view" variant="ghost" accessibilityLabel={t('configurator.resetView')} onPress={() => setView(canFit ? 'fit' : 'grid')}>{t('configurator.resetView')}</Button>}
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

const PlanDrawing = memo(function PlanDrawing({ document, closed, invalidEdges = [], selectedWall, scale, ox, oz, labelFontSize, highlightCorner, highlightOpeningId, highlightObjectId, highlightOtherObjectId, highlightStructureId, highlightCeilingAreaId, objects = [], suggestedObjectIds = [], structures = [], ceilingAreas = [], raisedAreas = [], surfaceMarkers = [] }: Omit<PlanProps, 'onPoint' | 'onWall' | 'freeform' | 'closed'> & {
  closed: boolean; scale: number; ox: number; oz: number; labelFontSize: number;
}) {
  const { t } = useTranslation();
  const points = document.floorPolygon;
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  const walls = planWalls(points, closed);
  const highlighted = (id: string) => id === highlightObjectId || id === highlightOtherObjectId;
  return <>
            {closed && points.length >= 3 && <Polygon points={points.map((p) => project(p).join(',')).join(' ')} fill={colors.emerald[100]} />}
            {raisedAreas.map((area) => <G key={area.id}>
              <Polygon testID={`raised-footprint-${area.id}`} points={raisedAreaCorners(area).map((p) => project(p).join(',')).join(' ')}
                fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2} />
              <SvgText testID={`raised-label-${area.id}`} x={project([area.x + area.width / 2, area.z + area.depth / 2])[0]}
                y={project([area.x + area.width / 2, area.z + area.depth / 2])[1]} textAnchor="middle" fill={colors.ink[950]} fontSize={labelFontSize}>
                {t('capture.level.planHeight', { height: Math.round(area.elevation * 100) })}
              </SvgText>
            </G>)}
            {objects.filter((o) => o.visible || highlighted(o.id)).map((o) => {
              const suggested = suggestedObjectIds.includes(o.id);
              return <Polygon key={o.id} testID={`captured-footprint-${o.id}`} points={footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => project(p).join(',')).join(' ')}
                fill={o.visible && !suggested ? colors.ink[500] : 'none'} fillOpacity={0.4}
                stroke={highlighted(o.id) || suggested ? colors.copper[600] : colors.ink[700]}
                strokeWidth={highlighted(o.id) ? 4 : suggested ? 2 : 1} strokeDasharray={suggested ? '4 3' : !o.visible ? '6 4' : undefined} />;
            })}
            {surfaceMarkers.map((marker) => {
              const [cx, cy] = project([marker.x, marker.z]);
              return <G key={`surface-marker-${marker.n}`} testID={`plan-surface-marker-${marker.n}`}>
                <Circle cx={cx} cy={cy} r={11} fill={colors.copper[600]} stroke={colors.white} strokeWidth={2} />
                <SvgText x={cx} y={cy + labelFontSize * 0.35} textAnchor="middle" fill={colors.white} fontSize={labelFontSize} fontWeight="bold">{marker.n}</SvgText>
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
                stroke={colors.copper[600]} strokeWidth={6} strokeLinecap="round" />;
            })}
            {structures.map((structure) => <Polygon key={structure.id} testID={`structure-footprint-${structure.id}`}
              points={structureCorners(structure).map((p) => project(p).join(',')).join(' ')} fill={colors.ink[950]}
              stroke={structure.id === highlightStructureId ? colors.copper[600] : undefined} strokeWidth={structure.id === highlightStructureId ? 4 : 0} />)}
            {ceilingAreas.map((area) => <Polygon key={area.id} testID={`ceiling-footprint-${area.id}`}
              points={raisedAreaCorners(area).map((p) => project(p).join(',')).join(' ')} fill="none"
              stroke={area.id === highlightCeilingAreaId ? colors.copper[600] : colors.ink[700]} strokeWidth={area.id === highlightCeilingAreaId ? 4 : 2} strokeDasharray="6 4" />)}
            {walls.map((wall) => {
              const [x1, y1] = project(wall.start);
              const [x2, y2] = project(wall.end);
              const danger = invalidEdges.includes(wall.index);
              return <G key={wall.index}>
                <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke={danger ? colors.danger : selectedWall === wall.index ? colors.copper[600] : colors.ink[950]} strokeWidth={5} />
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
              return <G key={opening.id}>
                <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke={colors.white} strokeWidth={8} />
                <Line testID={`opening-stroke-${opening.id}`} x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={highlightOpeningId === opening.id ? colors.copper[600] : colors.copper[500]}
                  strokeWidth={highlightOpeningId === opening.id ? 8 : opening.type === 'WINDOW' ? 5 : 2}
                  strokeDasharray={opening.type === 'OPENING' ? '6 4' : undefined} />
                {opening.type === 'DOOR' && opening.swing !== 'NONE' && <Polyline points={[project(hinge), ...arc, project(hinge)].map((p) => p.join(',')).join(' ')} fill="none" stroke={colors.copper[600]} strokeWidth={2} />}
              </G>;
            })}
            {points.map((point, i) => <Circle key={i} testID={`plan-corner-${i}`} cx={project(point)[0]} cy={project(point)[1]} r={highlightCorner === i ? 12 : i === 0 && !closed ? 10 : 6} fill={highlightCorner === i ? colors.copper[600] : invalidEdges.includes(i) || invalidEdges.includes((i + points.length - 1) % points.length) ? colors.danger : colors.emerald[600]} stroke={colors.white} strokeWidth={2} />)}
            {!points.length && <SvgText x={W / 2} y={H / 2} textAnchor="middle" fill={colors.ink[700]} fontSize={20}>{t('configurator.tapCorners')}</SvgText>}
  </>;
});
