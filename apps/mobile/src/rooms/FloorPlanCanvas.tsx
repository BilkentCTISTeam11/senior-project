import { footprintCorners, structureCorners, raisedAreaCorners, wallsOf } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedProps, useSharedValue, type SharedValue } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Polygon, Polyline, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { colors } from '../theme';
import { Button } from '../ui';
import { formatLength, wallAtPoint } from './configurator';
import { canvasMatrix, freeformFrame, panOffset, pinchScale, screenToPlan, wallLabelLayout } from './canvasTransform';

const W = 600;
const H = 480;
const AnimatedGroup = Animated.createAnimatedComponent(G);
const AnimatedText = Animated.createAnimatedComponent(SvgText);
const web = Platform.OS === 'web';

function WallLengthLabel({ start, end, inwardNormal, corners, text, scale, width, zoom, tx, ty, danger, index }: {
  start: Vec2; end: Vec2; inwardNormal: Vec2; corners: Vec2[]; text: string; scale: number; width: number;
  zoom: SharedValue<number>; tx: SharedValue<number>; ty: SharedValue<number>; danger: boolean; index: number;
}) {
  const props = useAnimatedProps(() => {
    const matrix = canvasMatrix({ scale: zoom.value, offset: [tx.value, ty.value] }, { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H });
    const bounds = { left: -matrix[4] / zoom.value, top: -matrix[5] / zoom.value, right: (W - matrix[4]) / zoom.value, bottom: (H - matrix[5]) / zoom.value };
    return wallLabelLayout(start, end, inwardNormal, corners, text.length, scale, W / width, zoom.value, bounds);
  });
  return <AnimatedText testID={`wall-label-${index}`} animatedProps={props} textAnchor="middle" alignmentBaseline="middle" fill={danger ? colors.danger : colors.ink[700]}>{text}</AnimatedText>;
}
export function FloorPlanCanvas({ document, freeform = false, closed = true, invalidEdges = [], selectedWall, highlightCorner, highlightOpeningId, highlightObjectId, highlightStructureId, highlightCeilingAreaId, onPoint, onWall, objects = [], structures = [], ceilingAreas = [], raisedAreas = [] }: {
  document: RoomDocument; objects?: RoomDocument['capturedObjects']; freeform?: boolean; closed?: boolean; invalidEdges?: number[]; selectedWall?: number;
  onPoint?: (point: Vec2) => void; onWall?: (index: number) => void;
  highlightCorner?: number;
  highlightOpeningId?: string;
  highlightObjectId?: string;
  highlightStructureId?: string;
  highlightCeilingAreaId?: string;
  structures?: RoomDocument['structures'];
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
  // Freeform keeps the fixed 15 × 12 m grid unless the plan (e.g. an AI draft) is larger; then the grid grows to fit.
  const frame = freeformFrame(points, W, H);
  const scale = freeform ? frame.pixelsPerMetre : Math.min((W - 2 * labelPaddingX) / (spanX + 0.7), (H - 2 * labelPaddingY) / (spanZ + 0.7));
  const ox = freeform ? frame.origin[0] : (W - spanX * scale) / 2 - minX * scale;
  const oz = freeform ? frame.origin[1] : (H - spanZ * scale) / 2 - minZ * scale;
  const gridX = Array.from({ length: Math.round((frame.maxX - frame.minX) * 2) + 1 }, (_, i) => frame.minX + i / 2);
  const gridZ = Array.from({ length: Math.round((frame.maxZ - frame.minZ) * 2) + 1 }, (_, i) => frame.minZ + i / 2);
  const viewport = { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H };
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  const tap = Gesture.Tap().enabled(!!onPoint || !!onWall).maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); }).onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); }).onEnd((event, success) => {
    if (!success || multiTouch.get()) return;
    const point = screenToPlan([event.x, event.y], { scale: zoom.value, offset: [tx.value, ty.value] }, viewport, { origin: [ox, oz], pixelsPerMetre: scale });
    if (!closed) {
      if (point[0] >= frame.minX && point[0] <= frame.maxX && point[1] >= frame.minZ && point[1] <= frame.maxZ) onPoint?.(point);
    } else {
      const edge = wallAtPoint(points, point, 22 * W / width / scale / zoom.value);
      if (edge !== undefined) onWall?.(edge);
    }
  });
  const pinch = Gesture.Pinch().enabled(freeform).onStart(() => { zoomStart.value = zoom.value; }).onUpdate((event) => { zoom.value = pinchScale(zoomStart.value, event.scale); });
  const pan = Gesture.Pan().enabled(freeform).minPointers(2).averageTouches(true).onStart(() => { panX.value = tx.value; panY.value = ty.value; }).onUpdate((event) => { const offset = panOffset([panX.value, panY.value], [event.translationX, event.translationY]); tx.value = offset[0]; ty.value = offset[1]; });
  // Transform the drawing within the SVG viewport, so pan can reveal walls beyond the initial grid.
  const transform = useAnimatedProps<{ transform?: string; matrix?: number[] }>(() => {
    const matrix = canvasMatrix({ scale: zoom.value, offset: [tx.value, ty.value] }, viewport);
    return web ? { transform: `matrix(${matrix.join(' ')})` } : { matrix };
  });
  const walls = points.length >= 2 ? wallsOf(points).filter((wall) => closed || wall.index < points.length - 1) : [];
  return <View style={{ gap: 8 }}>
    <GestureDetector gesture={Gesture.Simultaneous(tap, pinch, pan)}>
      <View testID={freeform ? 'freeform-grid' : 'quick-preview'} accessibilityLabel={t('configurator.gridLabel')} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: W / H, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}><AnimatedGroup animatedProps={transform}>
            {freeform && <G>{gridX.map((x, i) => <Line key={`x${i}`} x1={ox + x * scale} y1={0} x2={ox + x * scale} y2={H} stroke={Number.isInteger(x) ? colors.ink[200] : colors.ink[100]} strokeWidth={Number.isInteger(x) ? 1.5 : 1} />)}
              {gridZ.map((z, i) => <Line key={`z${i}`} x1={0} y1={oz + z * scale} x2={W} y2={oz + z * scale} stroke={Number.isInteger(z) ? colors.ink[200] : colors.ink[100]} strokeWidth={Number.isInteger(z) ? 1.5 : 1} />)}</G>}
            {closed && points.length >= 3 && <Polygon points={points.map((p) => project(p).join(',')).join(' ')} fill={colors.emerald[100]} />}
            {raisedAreas.map((area) => <G key={area.id}>
              <Polygon testID={`raised-footprint-${area.id}`} points={raisedAreaCorners(area).map((p) => project(p).join(',')).join(' ')}
                fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2} />
              <SvgText testID={`raised-label-${area.id}`} x={project([area.x + area.width / 2, area.z + area.depth / 2])[0]}
                y={project([area.x + area.width / 2, area.z + area.depth / 2])[1]} textAnchor="middle" fill={colors.ink[950]} fontSize={labelFontSize}>
                {t('capture.level.planHeight', { height: Math.round(area.elevation * 100) })}
              </SvgText>
            </G>)}
            {objects.filter((o) => o.visible || o.id === highlightObjectId).map((o) => <Polygon key={o.id} testID={`captured-footprint-${o.id}`} points={footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => project(p).join(',')).join(' ')}
              fill={o.visible ? colors.ink[500] : 'none'} fillOpacity={0.4}
              stroke={o.id === highlightObjectId ? colors.copper[600] : colors.ink[700]}
              strokeWidth={o.id === highlightObjectId ? 4 : 1} strokeDasharray={!o.visible ? '6 4' : undefined} />)}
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
                <WallLengthLabel index={wall.index} start={[x1, y1]} end={[x2, y2]} inwardNormal={wall.inwardNormal} corners={points.map(project)} scale={scale} width={width} zoom={zoom} tx={tx} ty={ty} danger={danger} text={t('configurator.metres', { value: formatLength(wall.length, i18n.language) })} />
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
          </AnimatedGroup></Svg>
      </View>
    </GestureDetector>
    {freeform && <Button variant="ghost" accessibilityLabel={t('configurator.resetView')} onPress={() => { zoom.set(1); tx.set(0); ty.set(0); }}>{t('configurator.resetView')}</Button>}
  </View>;
}
