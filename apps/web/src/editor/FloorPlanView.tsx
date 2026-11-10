import { selectEffectiveCapturedObjects } from './capturedSelectors';
import { useTranslation } from 'react-i18next';
import {
  ceilingFrameOpenPolygon,
  doorSwingPolygon,
  footprintCorners,
  geometricSize,
  placedItemRotationY,
  polygonArea,
  structureCorners,
  wallsOf,
  effectiveProduct,
} from '@keyif/scene-engine';
import { useVisibleIssueIds } from './IssueNotices';
import { useEditorStore } from './editor.store';
import { isSlidingDoor, resolveOpeningProduct } from './openings';
import { slideStackArrow } from './slidingDoorUi';
import { formatCm, formatDims } from './measure';

/**
 * Screen 12 — annotated floor plan [FR-DSN-17/18/19]: wall lengths, openings, footprints of
 * placed and captured items; tapping selects and reveals clearances; dragging disabled.
 */
export function FloorPlanView() {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.aiPreview ?? s.scene);
  const aiLocked = useEditorStore((s) => s.aiPhase !== 'idle');
  const products = useEditorStore((s) => s.products);
  const activeOpeningId = useEditorStore((s) => s.activeOpeningId);
  const readOnly = useEditorStore((s) => s.readOnly);
  const selectedId = useEditorStore((s) => s.selectedId);
  const selectedCapturedId = useEditorStore((s) => s.selectedCapturedId);
  const selectCaptured = useEditorStore((s) => s.selectCaptured);
  const select = useEditorStore((s) => s.select);
  const validation = useEditorStore((s) => s.aiPreviewValidation ?? s.validation);
  const measurements = useEditorStore((s) => s.measurements);
  const zoom = useEditorStore((s) => s.planZoom); // the zoom buttons scale the SVG viewBox below
  const structureDrafts = useEditorStore((s) => s.structureDrafts);

  const captured = useEditorStore(selectEffectiveCapturedObjects);
  // Task 59: the red stroke follows the same visibility rule as the 3D marker.
  const visibleIssues = useVisibleIssueIds();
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
  // A measurement group that is switched on shows fixed-unit cm labels instead of metres.
  const fmtAs = (on: boolean) => (n: number) => (on ? formatCm(n) : `${n.toFixed(2)} m`);
  const fmt = fmtAs(measurements.room); // wall lengths and ceiling height
  const fmtSpacing = fmtAs(measurements.spacing); // the selected item's distances

  return (
    <div className="relative h-full">
      <svg
        data-testid="floor-plan"
        viewBox={vb}
        className="size-full touch-none bg-ink-100 px-8 pb-40 pt-20 md:px-32 md:pb-48 md:pt-28"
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
        {room.raisedAreas.map((raised) => (
          <g key={raised.id} data-testid="raised-area-plan">
            <rect
              x={raised.x}
              y={raised.z}
              width={raised.width}
              height={raised.depth}
              fill="#e8d5b5"
              fillOpacity={0.7}
              stroke="#986b37"
              strokeWidth={0.045}
            />
            <text
              x={raised.x + raised.width / 2}
              y={raised.z + raised.depth / 2}
              fontSize={0.2}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#60431e"
            >
              {t('editor.raisedArea.planLabel', { height: Math.round(raised.elevation * 100) })}
            </text>
          </g>
        ))}
        {room.ceilingAreas.map((dropped) => (
          <g key={dropped.id} data-testid="ceiling-area-plan">
            <rect
              x={dropped.x}
              y={dropped.z}
              width={dropped.width}
              height={dropped.depth}
              fill="#c9d8e8"
              fillOpacity={0.7}
              stroke="#3a5f86"
              strokeWidth={0.045}
              strokeDasharray="0.15 0.1"
            />
            <text
              x={dropped.x + dropped.width / 2}
              y={dropped.z + dropped.depth / 2}
              fontSize={0.2}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#1e3a56"
            >
              {t('editor.ceilingArea.planLabel', { height: Math.round(dropped.elevation * 100) })}
            </text>
          </g>
        ))}
        {room.ceilingFrame &&
          (() => {
            const open = ceilingFrameOpenPolygon(room.floorPolygon, room.ceilingFrame);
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
                    height: Math.round(room.ceilingFrame.elevation * 100),
                  })}
                </text>
              </g>
            );
          })()}
        {/* Wall lengths (FR-DSN-18) */}
        {walls.map((w) => {
          const mx = (w.start[0] + w.end[0]) / 2 - w.inwardNormal[0] * 0.3;
          const mz = (w.start[1] + w.end[1]) / 2 - w.inwardNormal[1] * 0.3;
          return (
            <text
              key={w.index}
              x={mx}
              y={mz}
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
        {room.openings.map((o) => {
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
        {(structureDrafts ?? room.structures ?? []).map((s) => (
          <polygon
            key={s.id}
            data-testid="structure-plan"
            data-kind={s.kind}
            points={structureCorners(s)
              .map((p) => p.join(','))
              .join(' ')}
            fill="#5f574d"
            stroke="#1f1b16"
            strokeWidth={0.02}
          />
        ))}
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
      </svg>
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
