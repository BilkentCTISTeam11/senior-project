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
import { formatLength, wallHitAtPoint } from './configurator';
import { arrowHead, canvasMatrix, offsetDimensionPoints, panOffset, pinchScale, screenToPlan, wallBadgePoint, wallBadgeRadius, wallBadgeVisible, wallLabelLayout, wallStartArrow } from './canvasTransform';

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
export function FloorPlanCanvas({ document, freeform = false, closed = true, invalidEdges = [], selectedWall, highlightCorner, highlightOpeningId, highlightObjectId, highlightObjectIds, highlightStructureId, highlightCeilingAreaId, onPoint, onWall, objects = [], structures = [], ceilingAreas = [], raisedAreas = [], wallNumbers = false, wallStart, offsetDimension }: {
  document: RoomDocument; objects?: RoomDocument['capturedObjects']; freeform?: boolean; closed?: boolean; invalidEdges?: number[]; selectedWall?: number;
  /** P3-2f6a (opt-in): a number badge per wall, and the selected wall drawn thicker (stroke 8 instead of 5). */
  wallNumbers?: boolean;
  /** P3-2f6a: a dot on this wall's start vertex and an arrowhead along the wall (where it starts, which way it runs). */
  wallStart?: number;
  /** P3-2f6a: a dimension line from the wall start to `offset` along the wall, with its length. */
  offsetDimension?: { wallIndex: number; offset: number };
  /** P3-2f6g: more objects drawn with the highlight stroke. */
  highlightObjectIds?: readonly string[];
  onPoint?: (point: Vec2) => void;
  /** `along`: the tap projected onto the wall, metres from its start, clamped to the wall (P3-2f §5.3). */
  onWall?: (index: number, along: number) => void;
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
  const scale = freeform ? 40 : Math.min((W - 2 * labelPaddingX) / (spanX + 0.7), (H - 2 * labelPaddingY) / (spanZ + 0.7));
  const ox = freeform ? 0 : (W - spanX * scale) / 2 - minX * scale;
  const oz = freeform ? 0 : (H - spanZ * scale) / 2 - minZ * scale;
  const viewport = { width, height: width * H / W, viewBoxWidth: W, viewBoxHeight: H };
  const project = ([x, z]: Vec2): Vec2 => [ox + x * scale, oz + z * scale];
  const tap = Gesture.Tap().enabled(!!onPoint || !!onWall).maxDistance(8).runOnJS(true).onBegin(() => { multiTouch.set(false); }).onTouchesDown((event) => { if (event.numberOfTouches > 1) multiTouch.set(true); }).onEnd((event, success) => {
    if (!success || multiTouch.get()) return;
    const point = screenToPlan([event.x, event.y], { scale: zoom.value, offset: [tx.value, ty.value] }, viewport, { origin: [ox, oz], pixelsPerMetre: scale });
    if (!closed) {
      if (point[0] >= 0 && point[0] <= 15 && point[1] >= 0 && point[1] <= 12) onPoint?.(point);
    } else {
      const hit = wallHitAtPoint(points, point, 22 * W / width / scale / zoom.value);
      if (hit) onWall?.(hit.index, hit.along);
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
  const svgPerPoint = W / width;
  const highlighted = (id: string) => id === highlightObjectId || !!highlightObjectIds?.includes(id);
  const polygonPoints = (corners: Vec2[]) => corners.map((p) => project(p).join(',')).join(' ');
  const badgeRadius = wallBadgeRadius(svgPerPoint);
  const startWall = closed && wallStart !== undefined ? walls[wallStart] : undefined;
  const startDot = 9 * svgPerPoint;
  // The arrow tip clears the start dot, so the head stays visible (at least 0.25 m along the wall).
  const startArrow = startWall?.length ? wallStartArrow(startWall, Math.min(startWall.length / 2, Math.max(0.25, (startDot + 10 * svgPerPoint) / scale))) : null;
  const dimensionWall = closed && offsetDimension ? walls[offsetDimension.wallIndex] : undefined;
  const dimension = dimensionWall?.length && offsetDimension ? offsetDimensionPoints(dimensionWall, offsetDimension.offset) : null;
  // The length text sits 16 pt further into the room than the line's midpoint.
  const dimensionLabel = dimension && dimensionWall ? project([
    (dimension.from[0] + dimension.to[0]) / 2 + dimensionWall.inwardNormal[0] * 16 * svgPerPoint / scale,
    (dimension.from[1] + dimension.to[1]) / 2 + dimensionWall.inwardNormal[1] * 16 * svgPerPoint / scale,
  ]) : null;
  const headLength = 8 * svgPerPoint / scale, headHalf = 4.5 * svgPerPoint / scale;
  return <View style={{ gap: 8 }}>
    <GestureDetector gesture={Gesture.Simultaneous(tap, pinch, pan)}>
      <View testID={freeform ? 'freeform-grid' : 'quick-preview'} accessibilityLabel={t('configurator.gridLabel')} onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ width: '100%', aspectRatio: W / H, overflow: 'hidden', backgroundColor: colors.white, borderRadius: 12 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}><AnimatedGroup animatedProps={transform}>
            {freeform && <G>{Array.from({ length: 31 }, (_, i) => <Line key={`x${i}`} x1={i * 20} y1={0} x2={i * 20} y2={H} stroke={i % 2 ? colors.ink[100] : colors.ink[200]} strokeWidth={i % 2 ? 1 : 1.5} />)}
              {Array.from({ length: 25 }, (_, i) => <Line key={`z${i}`} x1={0} y1={i * 20} x2={W} y2={i * 20} stroke={i % 2 ? colors.ink[100] : colors.ink[200]} strokeWidth={i % 2 ? 1 : 1.5} />)}</G>}
            {closed && points.length >= 3 && <Polygon points={points.map((p) => project(p).join(',')).join(' ')} fill={colors.emerald[100]} />}
            {raisedAreas.map((area) => <G key={area.id}>
              <Polygon testID={`raised-footprint-${area.id}`} points={raisedAreaCorners(area).map((p) => project(p).join(',')).join(' ')}
                fill={colors.copper[500]} fillOpacity={0.3} stroke={colors.copper[600]} strokeWidth={2} />
              <SvgText testID={`raised-label-${area.id}`} x={project([area.x + area.width / 2, area.z + area.depth / 2])[0]}
                y={project([area.x + area.width / 2, area.z + area.depth / 2])[1]} textAnchor="middle" fill={colors.ink[950]} fontSize={labelFontSize}>
                {t('capture.level.planHeight', { height: Math.round(area.elevation * 100) })}
              </SvgText>
            </G>)}
            {objects.filter((o) => o.visible || highlighted(o.id)).map((o) => <Polygon key={o.id} testID={`captured-footprint-${o.id}`} points={footprintCorners({ cx: o.position.x, cz: o.position.z, width: o.width, depth: o.depth, rotationY: o.rotationY }).map((p) => project(p).join(',')).join(' ')}
              fill={o.visible ? colors.ink[500] : 'none'} fillOpacity={0.4}
              stroke={highlighted(o.id) ? colors.copper[600] : colors.ink[700]}
              strokeWidth={highlighted(o.id) ? 4 : 1} strokeDasharray={!o.visible ? '6 4' : undefined} />)}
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
                <Line x1={x1} y1={y1} x2={x2} y2={y2} stroke={danger ? colors.danger : selectedWall === wall.index ? colors.copper[600] : colors.ink[950]}
                  strokeWidth={wallNumbers && selectedWall === wall.index ? 8 : 5} />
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
            {dimension && <G>
              <Line testID="plan-offset-dimension" x1={project(dimension.from)[0]} y1={project(dimension.from)[1]} x2={project(dimension.to)[0]} y2={project(dimension.to)[1]}
                stroke={colors.copper[600]} strokeWidth={2 * svgPerPoint} />
              <Polygon points={polygonPoints(arrowHead(dimension.to, dimensionWall!.dir, headLength, headHalf))} fill={colors.copper[600]} />
              <Polygon points={polygonPoints(arrowHead(dimension.from, [-dimensionWall!.dir[0], -dimensionWall!.dir[1]], headLength, headHalf))} fill={colors.copper[600]} />
              <SvgText testID="plan-offset-dimension-text" x={dimensionLabel![0]} y={dimensionLabel![1]} textAnchor="middle" alignmentBaseline="middle" fill={colors.copper[600]} fontSize={12 * svgPerPoint}>
                {t('configurator.metres', { value: formatLength(offsetDimension!.offset, i18n.language) })}
              </SvgText>
            </G>}
            {points.map((point, i) => <Circle key={i} testID={`plan-corner-${i}`} cx={project(point)[0]} cy={project(point)[1]} r={highlightCorner === i ? 12 : i === 0 && !closed ? 10 : 6} fill={highlightCorner === i ? colors.copper[600] : invalidEdges.includes(i) || invalidEdges.includes((i + points.length - 1) % points.length) ? colors.danger : colors.emerald[600]} stroke={colors.white} strokeWidth={2} />)}
            {wallNumbers && closed && walls.filter((wall) => wall.length && wallBadgeVisible(wall, scale, svgPerPoint)).map((wall) => {
              const [cx, cy] = project(wallBadgePoint(wall, points, badgeRadius / scale));
              const selected = selectedWall === wall.index;
              return <G key={`badge-${wall.index}`}>
                <Circle testID={`wall-number-badge-${wall.index}`} cx={cx} cy={cy} r={badgeRadius} fill={selected ? colors.copper[600] : colors.white}
                  stroke={selected ? colors.copper[600] : colors.ink[950]} strokeWidth={1.5 * svgPerPoint} />
                <SvgText testID={`wall-number-${wall.index}`} x={cx} y={cy} textAnchor="middle" alignmentBaseline="central"
                  fill={selected ? colors.white : colors.ink[950]} fontSize={13 * svgPerPoint} fontWeight="600">{String(wall.index + 1)}</SvgText>
              </G>;
            })}
            {startWall && startArrow && <G>
              <Circle testID="plan-wall-start" cx={project(startWall.start)[0]} cy={project(startWall.start)[1]} r={startDot} fill={colors.copper[600]}
                stroke={colors.white} strokeWidth={2} />
              <Line x1={project(startArrow.start)[0]} y1={project(startArrow.start)[1]} x2={project(startArrow.tip)[0]} y2={project(startArrow.tip)[1]}
                stroke={colors.ink[950]} strokeWidth={2.5 * svgPerPoint} />
              <Polygon testID="plan-wall-start-arrow" points={polygonPoints(arrowHead(startArrow.tip, startWall.dir, headLength, headHalf))}
                fill={colors.ink[950]} stroke={colors.white} strokeWidth={1} />
            </G>}
            {!points.length && <SvgText x={W / 2} y={H / 2} textAnchor="middle" fill={colors.ink[700]} fontSize={20}>{t('configurator.tapCorners')}</SvgText>}
          </AnimatedGroup></Svg>
      </View>
    </GestureDetector>
    {freeform && <Button variant="ghost" accessibilityLabel={t('configurator.resetView')} onPress={() => { zoom.set(1); tx.set(0); ty.set(0); }}>{t('configurator.resetView')}</Button>}
  </View>;
}
