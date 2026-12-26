import { selectEffectiveCapturedObjects } from './capturedSelectors';
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  areaOutline,
  areaSlabThickness,
  ceilingAreaOutline,
  ceilingAreaRegion,
  hasCeilingHoles,
  ceilingFaces,
  frameBands,
  frameMaxDrop,
  frameOpenOf,
  frameProfileGeometry,
  hasFrameProfile,
  legacyFrameOf,
  offsetPolygon,
  ensureCounterClockwise,
  doorSwingPolygon,
  footprintCorners,
  geometricSize,
  interiorWallFaces,
  isHangingWall,
  placedItemRotationY,
  raisedHoles,
  stepEdges,
  polygonArea,
  structureCorners,
  swingArc,
  wallsOf,
  effectiveProduct,
  effectiveRoom,
} from '@keyif/scene-engine';
import { useVisibleIssueIds } from './IssueNotices';
import { useEditorStore } from './editor.store';
import { useAreaHighlight } from './areaHighlight.store';
import { useAreaEdit } from './areaEdit.store';
import { AreaEditLayer } from './areaEdit/AreaEditLayer';
import { AreaEditToolbar } from './areaEdit/AreaEditToolbar';
import { designZonesEditEnabled } from './designZones/designZonesGate';
import { DesignZonesPlanLayer } from './designZones/DesignZonesPlanLayer';
import { DesignZonesPlanToolbar } from './designZones/DesignZonesPlanToolbar';
import { designWallsEditEnabled } from './designWalls/designWallsGate';
import { DesignWallsPlanLayer } from './designWalls/DesignWallsPlanLayer';
import { DesignWallsPlanToolbar } from './designWalls/DesignWallsPlanToolbar';
import { DesignWallsPlanReadOnly } from './designWalls/DesignWallsPlanReadOnly';
import { designOpeningsEditEnabled } from './designOpenings/designOpeningsGate';
import { DesignOpeningsPlanLayer } from './designOpenings/DesignOpeningsPlanLayer';
import { DesignOpeningsPlanToolbar } from './designOpenings/DesignOpeningsPlanToolbar';
import { ElectricalPlanLayer } from './electrical/ElectricalPlanLayer';
import { ElectricalPlanToolbar } from './electrical/ElectricalPlanToolbar';
import { DesignOpeningsPlanReadOnly } from './designOpenings/DesignOpeningsPlanReadOnly';
import { labelPoint, regionLabelPoint } from './polygonLabel';
import { PlanHomeStairs } from './PlanHomeStairs';
import { PlacementHintPlanLine } from './PlacementHintPlanLine';
import { isSlidingDoor, resolveOpeningProduct } from './openings';
import { slideStackArrow } from './slidingDoorUi';
import { formatDims } from './measure';
import { useRoomLength } from './roomLength';

/** LV-8d-3: how far inside its edge a slab's thin plan outline sits, metres. */
const PLAN_SLAB_INSET = 0.03;
const ON_WALL_EPS = 1e-4;
const onSegment = (p: readonly number[], a: readonly number[], b: readonly number[]) => {
  const dx = b[0]! - a[0]!;
  const dz = b[1]! - a[1]!;
  const len2 = dx * dx + dz * dz;
  const u = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dz) / len2));
  return Math.hypot(p[0]! - (a[0]! + u * dx), p[1]! - (a[1]! + u * dz)) < ON_WALL_EPS;
};

/**
 * The low edge of a sloped face: an edge whose BOTH vertices are at the face's lowest height, and which is not on a
 * room wall. A face whose lowest point is a single corner (a FULL triangle) or whose low side is a wall has none.
 */
function lowEdgeOf(
  face: { outline: readonly [number, number][]; y: readonly number[] },
  walls: readonly { start: readonly number[]; end: readonly number[] }[],
): [[number, number], [number, number]] | null {
  const n = face.outline.length;
  const lowest = Math.min(...face.y);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (face.y[i]! > lowest + 1e-6 || face.y[j]! > lowest + 1e-6) continue;
    const a = face.outline[i]!;
    const b = face.outline[j]!;
    if (walls.some((w) => onSegment(a, w.start, w.end) && onSegment(b, w.start, w.end))) continue;
    return [a, b];
  }
  return null;
}

/**
 * Screen 12 — annotated floor plan [FR-DSN-17/18/19]: wall lengths, openings, footprints of
 * placed and captured items; tapping selects and reveals clearances; dragging disabled.
 */
export function FloorPlanView() {
  const { t } = useTranslation();
  const hatchId = `slope-hatch-${useId().replace(/:/g, '')}`;
  const storedRoom = useEditorStore((s) => s.room);
  // LV-8b: while the plan editor is on, the plan draws the DRAFT room (published on commit / release, never per pointer move).
  const draftRoom = useAreaEdit((s) => s.draftRoom);
  const room = draftRoom ?? storedRoom;
  const scene = useEditorStore((s) => s.aiPreview ?? s.scene);
  const aiLocked = useEditorStore((s) => s.aiPhase !== 'idle');
  const products = useEditorStore((s) => s.products);
  const activeOpeningId = useEditorStore((s) => s.activeOpeningId);
  const besidePanel = useEditorStore((s) => s.sheet === 'electrical' && s.electricalPlanEnabled);
  const readOnly = useEditorStore((s) => s.readOnly);
  const selectedId = useEditorStore((s) => s.selectedId);
  const selectedCapturedId = useEditorStore((s) => s.selectedCapturedId);
  const selectCaptured = useEditorStore((s) => s.selectCaptured);
  const select = useEditorStore((s) => s.select);
  const validation = useEditorStore((s) => s.aiPreviewValidation ?? s.validation);
  const measurements = useEditorStore((s) => s.measurements);
  const zoom = useEditorStore((s) => s.planZoom); // the zoom buttons scale the SVG viewBox below
  const structureDrafts = useEditorStore((s) => s.structureDrafts);
  const highlighted = useAreaHighlight((s) => s.ids);

  const captured = useEditorStore(selectEffectiveCapturedObjects);
  const roomLength = useRoomLength();
  // Task 59: the red stroke follows the same visibility rule as the 3D marker.
  const visibleIssues = useVisibleIssueIds();
  // LV-8a: risers and holes are worked out once per room object, not on every render.
  const risers = useMemo(
    () => (room && (room.raisedAreas.length >= 2 || room.raisedAreas.some((a) => (a.holes?.length ?? 0) > 0)) ? stepEdges(room) : []),
    [room],
  );
  const holesById = useMemo(() => new Map((room?.raisedAreas ?? []).map((a) => [a.id, raisedHoles(a)] as const)), [room]);
  // LV-8b: ring-shaped ceiling areas (holes); worked out once per room object. Rooms without ceiling holes build an empty map.
  const ceilingRegions = useMemo(
    () => new Map((room?.ceilingAreas ?? []).filter(hasCeilingHoles).map((a) => [a.id, ceilingAreaRegion(a)] as const)),
    [room],
  );
  // LV-8f-4: doors and windows of the DESIGN (designed wall openings are `dz:` entries); the raw `room.openings` array itself without any.
  const designZones = scene?.designZones;
  const planOpenings = useMemo(() => (room ? effectiveRoom(room, { designZones }).openings : []), [room, designZones]);
  if (!room || !scene) return null;

  const poly = room.floorPolygon;
  const xs = poly.map((p) => p[0]),
    zs = poly.map((p) => p[1]);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs),
    maxZ = Math.max(...zs);
  const pad = 0.8;
  const viewW = (maxX - minX + pad * 2) / zoom;
  const viewH = (maxZ - minZ + pad * 2) / zoom;
  const vb = `${(minX + maxX) / 2 - viewW / 2} ${(minZ + maxZ) / 2 - viewH / 2} ${viewW} ${viewH}`;
  const walls = wallsOf(poly);
  const area = polygonArea(poly);
  const clearance = validation?.clearances.find((c) => c.itemId === selectedId);
  const selectedProduct = selectedId
    ? products[scene.items.find((i) => i.id === selectedId)?.productId ?? '']
    : undefined;
  // A measurement group that is switched on shows fixed-unit cm labels instead of metres. With mm chosen it is always mm.
  const fmtAs = (on: boolean) => (n: number) => (on || roomLength.unit === 'mm' ? roomLength.text(n) : `${n.toFixed(2)} m`);
  const fmt = fmtAs(measurements.room); // wall lengths and ceiling height
  const fmtSpacing = fmtAs(measurements.spacing); // the selected item's distances

  return (
    <div className="relative h-full">
      <svg
        data-testid="floor-plan"
        viewBox={vb}
        // PRO-V2-12: points are placed with the panel open, so the plan stands beside it.
        className={`size-full touch-none bg-ink-100 px-8 pb-40 pt-20 md:px-32 md:pb-48 md:pt-28 ${besidePanel ? 'lg:pr-[548px]' : ''}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ fontFamily: 'inherit' }}
      >
        {/* Room outline */}
        <polygon
          points={poly.map((p) => p.join(',')).join(' ')}
          fill="#f7f4ef"
          stroke="#1f1b16"
          strokeWidth={0.06}
        />
        {room.raisedAreas.map((raised) => {
          // LV-4m: a raised side has a polygon (the region of its step line): drawn along it, labelled at a point inside it.
          const outline = raised.polygon ? areaOutline(raised) : null;
          const holes = holesById.get(raised.id) ?? [];
          const [labelX, labelZ] = outline ? labelPoint(outline) : [raised.x + raised.width / 2, raised.z + raised.depth / 2];
          const marked = highlighted.includes(raised.id);
          const ring = (pts: readonly (readonly number[])[]) => `M${pts.map((p) => p.join(',')).join('L')}Z`;
          return (
            <g key={raised.id} data-testid="raised-area-plan" data-highlighted={marked ? 'true' : undefined}>
              {holes.length > 0 ? (
                // LV-8a: a ring is one path, filled even-odd so the holes stay open.
                <path
                  data-testid="raised-area-ring"
                  d={[outline ?? areaOutline(raised), ...holes].map(ring).join(' ')}
                  fillRule="evenodd"
                  fill="#e8d5b5"
                  fillOpacity={0.7}
                  stroke="#986b37"
                  strokeWidth={marked ? 0.09 : 0.045}
                />
              ) : outline ? (
                <polygon
                  points={outline.map((p) => p.join(',')).join(' ')}
                  fill="#e8d5b5"
                  fillOpacity={0.7}
                  stroke="#986b37"
                  strokeWidth={marked ? 0.09 : 0.045}
                />
              ) : (
                <rect
                  x={raised.x}
                  y={raised.z}
                  width={raised.width}
                  height={raised.depth}
                  fill="#e8d5b5"
                  fillOpacity={0.7}
                  stroke="#986b37"
                  strokeWidth={marked ? 0.09 : 0.045}
                />
              )}
              <text
                x={labelX}
                y={labelZ}
                fontSize={0.2}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#60431e"
              >
                {t('editor.raisedArea.planLabel', { height: Math.round(raised.elevation * 100) })}
              </text>
            </g>
          );
        })}
        {/* LV-8a: with several areas (or a ring) the risers between levels are drawn; one plain area keeps today's plan. */}
        {risers.map((edge, index) => (
            <line
              key={`riser-${index}`}
              data-testid="raised-riser-plan"
              x1={edge.a[0]}
              y1={edge.a[1]}
              x2={edge.b[0]}
              y2={edge.b[1]}
              stroke="#60431e"
              strokeWidth={0.07}
              strokeLinecap="round"
            />
          ))}
        {/* LV-8h §10: the edge a floor drag is held to (nothing without a magnet hint). */}
        <PlacementHintPlanLine room={room} designZones={scene.designZones} />
        {/* P3-6i: the home's stairs, read-only and not hit-testable. */}
        <PlanHomeStairs />
        {room.ceilingAreas.map((dropped) => {
          const outline = ceilingAreaOutline(dropped);
          const region = ceilingRegions.get(dropped.id);
          // A polygon's label sits at a point inside it, a rectangle's at its centre; a ring's never lands in a hole.
          const [labelX, labelZ] = region ? regionLabelPoint(region) : dropped.polygon ? labelPoint(outline) : [dropped.x + dropped.width / 2, dropped.z + dropped.depth / 2];
          return (
          <g key={dropped.id} data-testid="ceiling-area-plan" data-highlighted={highlighted.includes(dropped.id) ? 'true' : undefined}>
            {region ? (
              // LV-8b: a ring is one path, filled even-odd so the holes stay open (as the raised rings).
              <path
                data-testid="ceiling-area-ring"
                d={[region.outline, ...region.holes].map((r) => `M${r.map((p) => p.join(',')).join('L')}Z`).join(' ')}
                fillRule="evenodd"
                fill="#c9d8e8"
                fillOpacity={0.7}
                stroke="#3a5f86"
                strokeWidth={highlighted.includes(dropped.id) ? 0.09 : 0.045}
                strokeDasharray="0.15 0.1"
              />
            ) : (
            <polygon
              points={outline.map((p) => p.join(',')).join(' ')}
              fill="#c9d8e8"
              fillOpacity={0.7}
              stroke="#3a5f86"
              strokeWidth={highlighted.includes(dropped.id) ? 0.09 : 0.045}
              strokeDasharray="0.15 0.1"
            />
            )}
            {/* LV-8d-3: a thin slab (cloud panel) is its solid twin plus a thin solid inner outline, so it reads as a panel, not a solid drop. */}
            {!region && areaSlabThickness(dropped) !== undefined && Math.min(dropped.width, dropped.depth) >= 2 * PLAN_SLAB_INSET && (
              <polygon
                data-testid="ceiling-slab-plan"
                points={offsetPolygon(ensureCounterClockwise(outline), -PLAN_SLAB_INSET).map((p) => p.join(',')).join(' ')}
                fill="none"
                stroke="#3a5f86"
                strokeWidth={0.02}
              />
            )}
            <text
              x={labelX}
              y={labelZ}
              fontSize={0.2}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#1e3a56"
            >
              {t('editor.ceilingArea.planLabel', { height: Math.round(dropped.elevation * 100) })}
            </text>
          </g>
          );
        })}
        {room.ceilingFrame &&
          (() => {
            const frame = room.ceilingFrame;
            // LV-8d: a frame with a usable profile draws EVERY ring dashed and one label per flat band at its drop (the slope hatch below is
            // face-driven already). One that cannot be used, or a frame without a profile, keeps the single open-centre ring.
            const profile = hasFrameProfile(frame) ? frameProfileGeometry(room.floorPolygon, frame) : null;
            if (profile?.ok) {
              const faces = ceilingFaces(room);
              return (
                <g data-testid="ceiling-frame-plan" data-profile="true">
                  {frameBands(profile).map((band) => (
                    <polygon
                      key={`ring-${band.k}`}
                      data-testid="ceiling-frame-ring"
                      points={band.inner.map((p) => p.join(',')).join(' ')}
                      fill="none"
                      stroke="#3a5f86"
                      strokeWidth={0.045}
                      strokeDasharray="0.15 0.1"
                    />
                  ))}
                  {/* LV-8d-3: the cove lip (the slab band) gets a thin solid line just inside its open edge, next to the dashed ring. */}
                  {frameBands(profile)
                    // The lip lies OUTSIDE its open ring (toward the wall): the line sits 3 cm onto the slab, so the ring is offset outward; a lip
                    // narrower than 6 cm draws none.
                    .filter((band) => band.thickness !== undefined && profile.steps[band.k]!.run >= 2 * PLAN_SLAB_INSET)
                    .map((band) => (
                      <polygon
                        key={`lip-${band.k}`}
                        data-testid="ceiling-frame-lip"
                        points={offsetPolygon(band.inner, PLAN_SLAB_INSET).map((p) => p.join(',')).join(' ')}
                        fill="none"
                        stroke="#3a5f86"
                        strokeWidth={0.02}
                      />
                    ))}
                  {frameBands(profile)
                    .filter((band) => band.flat)
                    .map((band) => {
                      // The label sits in the biggest quad of the band (its centre, inside a convex quad).
                      const quads = faces.filter((f) => f.ring === band.k);
                      if (quads.length === 0) return null; // no face carries this band's ring: no label, never a throw
                      const best = quads.reduce((a, b) => (polygonArea(b.outline) > polygonArea(a.outline) ? b : a), quads[0]!);
                      const lx = best.outline.reduce((sum, [x]) => sum + x, 0) / best.outline.length;
                      const lz = best.outline.reduce((sum, [, z]) => sum + z, 0) / best.outline.length;
                      return (
                        <text key={`label-${band.k}`} data-testid="ceiling-frame-label" x={lx} y={lz} fontSize={0.14} textAnchor="middle" dominantBaseline="middle" fill="#1e3a56">
                          {t('editor.ceilingFrame.planLabel', { height: Math.round(band.dropInner * 100) })}
                        </text>
                      );
                    })}
                </g>
              );
            }
            if (hasFrameProfile(frame) && !legacyFrameOf(frame)) return null; // a degenerate profile draws nothing
            const open = frameOpenOf(room.floorPolygon, frame);
            if (!open) return null;
            const cx = open.reduce((sum, [x]) => sum + x, 0) / open.length;
            const cz = open.reduce((sum, [, z]) => sum + z, 0) / open.length;
            return (
              <g data-testid="ceiling-frame-plan">
                <polygon
                  points={open.map((p) => p.join(',')).join(' ')}
                  fill="none"
                  stroke="#3a5f86"
                  strokeWidth={0.045}
                  strokeDasharray="0.15 0.1"
                />
                <text
                  x={cx}
                  y={cz}
                  fontSize={0.2}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="#1e3a56"
                >
                  {t('editor.ceilingFrame.planLabel', {
                    height: Math.round(frameMaxDrop(frame) * 100),
                  })}
                </text>
              </g>
            );
          })()}
        {/* LV-5e: the inclined faces of a sloped ceiling, from the engine's faces: a light hatch and a dashed low edge. */}
        {(() => {
          const slopes = ceilingFaces(room).filter((face) => face.kind === 'SLOPE');
          if (slopes.length === 0) return null;
          return (
            <g data-testid="ceiling-slope-plan" pointerEvents="none">
              <defs>
                <pattern id={hatchId} width={0.12} height={0.12} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <line x1={0} y1={0} x2={0} y2={0.12} stroke="#3a5f86" strokeWidth={0.02} />
                </pattern>
              </defs>
              {slopes.map((face, index) => {
                const low = lowEdgeOf(face, walls);
                return (
                  <g key={index} data-testid="ceiling-slope-face">
                    <polygon points={face.outline.map((p) => p.join(',')).join(' ')} fill={`url(#${hatchId})`} fillOpacity={0.55} stroke="none" />
                    {low && (
                      <line
                        data-testid="ceiling-slope-low-edge"
                        x1={low[0][0]}
                        y1={low[0][1]}
                        x2={low[1][0]}
                        y2={low[1][1]}
                        stroke="#3a5f86"
                        strokeWidth={0.045}
                        strokeDasharray="0.15 0.1"
                      />
                    )}
                  </g>
                );
              })}
            </g>
          );
        })()}
        {/* Wall lengths (FR-DSN-18) */}
        {walls.map((w) => {
          const mx = (w.start[0] + w.end[0]) / 2 - w.inwardNormal[0] * 0.3;
          const mz = (w.start[1] + w.end[1]) / 2 - w.inwardNormal[1] * 0.3;
          // Along the wall: the longer text in mm would lie across an upright wall and end outside the sheet. Read from below or from the right.
          const degrees = (Math.atan2(w.end[1] - w.start[1], w.end[0] - w.start[0]) * 180) / Math.PI;
          const turn = degrees >= 90 - 1e-6 ? degrees - 180 : degrees < -90 - 1e-6 ? degrees + 180 : degrees;
          return (
            <text
              key={w.index}
              x={mx}
              y={mz}
              transform={roomLength.unit === 'mm' ? `rotate(${turn} ${mx} ${mz})` : undefined}
              fontSize={0.22}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#4f4840"
            >
              {fmt(w.length)}
            </text>
          );
        })}
        {/* Openings */}
        {planOpenings.map((o) => {
          const w = walls[o.wallIndex];
          if (!w) return null;
          const ax = w.start[0] + w.dir[0] * o.offset,
            az = w.start[1] + w.dir[1] * o.offset;
          const bx = ax + w.dir[0] * o.width,
            bz = az + w.dir[1] * o.width;
          const arc = o.type === 'DOOR' && !isSlidingDoor(scene, o, products) ? doorSwingPolygon(poly, o) : null;
          // CV2-16g1b-1b-UI: a sliding door shows which way its leaf stacks (a short arrow just inside the wall, from the hole's edge).
          const stack = o.type === 'DOOR' ? slideStackArrow(resolveOpeningProduct(scene, o, products)?.product, o) : null;
          const stackPoints = stack
            ? (() => {
                const sign = stack.side === 'LEFT' ? -1 : 1;
                const edge = stack.side === 'LEFT' ? o.offset : o.offset + o.width;
                const at = (along: number, inward: number): [number, number] => [
                  w.start[0] + w.dir[0] * along + w.inwardNormal[0] * inward,
                  w.start[1] + w.dir[1] * along + w.inwardNormal[1] * inward,
                ];
                const tip = edge + sign * stack.length;
                const barb = tip - sign * 0.1;
                return { from: at(edge, 0.14), tip: at(tip, 0.14), barbs: [at(barb, 0.14 + 0.07), at(barb, 0.14 - 0.07)] };
              })()
            : null;
          return (
            <g key={o.id} data-testid="opening-plan" data-selected={activeOpeningId === o.id}>
              {activeOpeningId === o.id && <line x1={ax} y1={az} x2={bx} y2={bz} stroke="#059669" strokeWidth={0.2} strokeDasharray="0.08 0.04" />}
              <line
                x1={ax}
                y1={az}
                x2={bx}
                y2={bz}
                stroke={o.type === 'WINDOW' ? '#5b8fc9' : '#ffffff'}
                strokeWidth={0.1}
              />
              {arc && (
                <polygon
                  points={arc.map((p) => p.join(',')).join(' ')}
                  fill="rgba(201,100,58,0.15)"
                  stroke="#c9643a"
                  strokeWidth={0.02}
                />
              )}
              {stack && stackPoints && (
                <polyline
                  data-testid="slide-stack"
                  data-side={stack.side}
                  points={[stackPoints.from, stackPoints.tip, stackPoints.barbs[0]!, stackPoints.tip, stackPoints.barbs[1]!].map((p) => p.join(',')).join(' ')}
                  fill="none"
                  stroke="#c9643a"
                  strokeWidth={0.03}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </g>
          );
        })}
        {/* Columns and interior walls (task 40): solid, drawn like the room's wall line. */}
        {(structureDrafts ?? room.structures ?? []).map((s) => {
          // P3-2g-i: a wall hanging from the ceiling is drawn dashed, with how far it hangs.
          const hanging = isHangingWall(s);
          // The label sits above the rotated footprint, so a wall turned 90° never covers it with its own body.
          const labelZ = hanging ? Math.min(...structureCorners(s).map((p) => p[1])) - 0.12 : 0;
          return (
            <g key={s.id}>
              <polygon
                data-testid="structure-plan"
                data-kind={s.kind}
                {...(hanging ? { 'data-hanging': 'true' } : {})}
                points={structureCorners(s)
                  .map((p) => p.join(','))
                  .join(' ')}
                fill={hanging ? 'rgba(95,87,77,0.35)' : '#5f574d'}
                stroke="#1f1b16"
                strokeWidth={0.02}
                {...(hanging ? { strokeDasharray: '0.1 0.06' } : {})}
              />
              {hanging && (
                <text
                  data-testid="structure-plan-drop"
                  data-cm={Math.round(s.drop! * 100)}
                  x={s.x}
                  y={labelZ}
                  fontSize={0.18}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill="#4f4840"
                >
                  {t('editor.structures.planHangs', { cm: Math.round(s.drop! * 100) })}
                </text>
              )}
            </g>
          );
        })}
        {/* P3-2g-e: doors and windows kept on interior walls, after the wall bodies. The host comes from the same list as the
            polygons above, so a dragged wall carries its doors. */}
        {(() => {
          const hosts = new Map((structureDrafts ?? room.structures ?? []).filter((x) => x.kind === 'WALL').map((x) => [x.id, x] as const));
          return (room.structureOpenings ?? []).map((o) => {
            const host = hosts.get(o.structureId);
            if (!host) return null;
            const faces = interiorWallFaces(host);
            const face = faces[0];
            const ax = face.start[0] + face.dir[0] * o.offset + face.inwardNormal[0] * -host.depth / 2;
            const az = face.start[1] + face.dir[1] * o.offset + face.inwardNormal[1] * -host.depth / 2;
            const bx = ax + face.dir[0] * o.width;
            const bz = az + face.dir[1] * o.width;
            const arcFace = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
            const arc =
              o.type === 'DOOR' && o.swing !== 'NONE' && !isSlidingDoor(scene, o, products)
                ? swingArc(arcFace, o, arcFace.inwardNormal)
                : null;
            return (
              <g key={o.id} data-testid="structure-opening-plan" data-structure-id={o.structureId} data-type={o.type} data-selected={activeOpeningId === o.id}>
                {activeOpeningId === o.id && <line x1={ax} y1={az} x2={bx} y2={bz} stroke="#059669" strokeWidth={Math.max(0.2, host.depth + 0.08)} strokeDasharray="0.08 0.04" />}
                <line x1={ax} y1={az} x2={bx} y2={bz} stroke={o.type === 'WINDOW' ? '#5b8fc9' : '#ffffff'} strokeWidth={host.depth} />
                {arc && (
                  <polygon
                    data-testid="structure-opening-arc"
                    points={arc.map((p) => p.join(',')).join(' ')}
                    fill="rgba(201,100,58,0.15)"
                    stroke="#c9643a"
                    strokeWidth={0.02}
                  />
                )}
              </g>
            );
          });
        })()}
        {/* Captured objects (proxies) */}
        {captured
          .filter((c) => c.visible)
          .map((c) => {
            const pts = footprintCorners({
              cx: c.position.x,
              cz: c.position.z,
              width: c.width,
              depth: c.depth,
              rotationY: c.rotationY,
            });
            return (
              <polygon
                key={c.id}
                data-captured-id={c.id}
                onClick={() => selectCaptured(c.id)}
                className="cursor-pointer"
                points={pts.map((p) => p.join(',')).join(' ')}
                fill={c.colorHex ?? '#808080'}
                fillOpacity={0.6}
                stroke={c.id === selectedCapturedId ? '#c9643a' : '#7d746a'}
                strokeWidth={0.03}
                strokeDasharray="0.08 0.06"
              />
            );
          })}
        {/* Placed items */}
        {scene.items.map((item) => {
          const p = effectiveProduct(item, products[item.productId]);
          if (!p) return null;
          const size = geometricSize(p);
          const pts = footprintCorners({
            cx: item.position.x,
            cz: item.position.z,
            width: size.width,
            depth: size.depth,
            rotationY: placedItemRotationY(item, poly),
          });
          const sel = item.id === selectedId;
          const blocked = visibleIssues.blocked.has(item.id);
          return (
            <g key={item.id} onClick={readOnly || aiLocked ? undefined : () => select(item.id)} className={readOnly || aiLocked ? undefined : "cursor-pointer"}>
              <polygon
                points={pts.map((q) => q.join(',')).join(' ')}
                fill={sel ? 'rgba(201,100,58,0.35)' : 'rgba(31,27,22,0.12)'}
                stroke={blocked ? '#b3261e' : sel ? '#c9643a' : '#2b2620'}
                strokeWidth={sel ? 0.05 : 0.03}
              />
              <text
                x={item.position.x}
                y={item.position.z}
                fontSize={0.16}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#1f1b16"
              >
                {measurements.dimensions
                  ? formatDims(size)
                  : `${Math.round(size.width * 100)}×${Math.round(size.depth * 100)}`}
              </text>
            </g>
          );
        })}
        {/* LV-8b: the area edit layer (renders nothing while the flag, the list mode or the Düzenle chip is off). */}
        <AreaEditLayer />
        {/* LV-8e-3: the zone layer (flag default off: nothing is mounted). */}
        {designZonesEditEnabled() && <DesignZonesPlanLayer />}
        {/* LV-8f-2/3: the wall layer (its own flag, default off: nothing is mounted). */}
        {designWallsEditEnabled() && <DesignWallsPlanLayer />}
        {/* LV-8f: the read-only drawing of a stored layer's boxes and new walls (nothing without a layer). */}
        <DesignWallsPlanReadOnly />
        {/* LV-8g-2: the skylight layer (its own flag, default off) and the read-only symbol of a stored one (nothing without an opening). */}
        {designOpeningsEditEnabled() && <DesignOpeningsPlanLayer />}
        <DesignOpeningsPlanReadOnly />
        <ElectricalPlanLayer />
      </svg>
      <AreaEditToolbar />
      {designZonesEditEnabled() && <DesignZonesPlanToolbar />}
      {designWallsEditEnabled() && <DesignWallsPlanToolbar />}
      {designOpeningsEditEnabled() && <DesignOpeningsPlanToolbar />}
      <ElectricalPlanToolbar />
      {/* Room facts + selected-item clearances float above the bottom chrome. */}
      <div className="absolute bottom-[calc(0.75rem+3.5rem+0.75rem)] left-1/2 w-[min(92vw,560px)] -translate-x-1/2 rounded-2xl bg-ink-50/95 px-4 py-3 text-sm shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur md:bottom-[7.5rem]">
        <p>
          {t('editor.roomArea')} <strong>{area.toFixed(2)} m²</strong> · {t('editor.ceiling')}{' '}
          <strong>{fmt(room.ceilingHeight)}</strong>
        </p>
        {clearance && selectedProduct ? (
          <p className="mt-1 text-ink-700">
            {t('editor.selected')}: <strong>{selectedProduct.name}</strong>
            {clearance.nearestWall &&
              ` · ${fmtSpacing(clearance.nearestWall.distance)} ${t('editor.toWall', { n: clearance.nearestWall.wallIndex + 1 })}`}
            {clearance.neighbours[0] &&
              ` · ${fmtSpacing(clearance.neighbours[0].distance)} ${t('editor.toNeighbour')}`}
          </p>
        ) : (
          <p className="mt-1 text-ink-500">{t('editor.tapToInspect')}</p>
        )}
      </div>
    </div>
  );
}
