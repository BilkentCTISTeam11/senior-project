import { renderExclude } from '../render/renderTags';
import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MathUtils } from 'three';
import {
  footprintCorners,
  geometricSize,
  placedItemRotationY,
  roomMeasureAlpha,
  wallsOf,
  effectiveProduct,
} from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { type CameraMode, useEditorStore } from '../editor.store';
import { closestPointPair, formatCm } from '../measure';
import { useRoomLength } from '../roomLength';
import { DimensionLine } from './DimensionLine';

// Below the floating editor chrome (z-10+): drei's default z-index range would paint over menus.
const Z_RANGE: [number, number] = [5, 0];
const LABEL =
  'pointer-events-none select-none whitespace-nowrap rounded-full bg-ink-950/85 px-2 py-0.5 text-[10px] font-semibold text-ink-50 shadow';
const FADE_SPEED = 10; // per second — matches RoomShell's wall/ceiling fade

/**
 * Room measurements in 3D: each wall length along its foot (just inside the room) and the ceiling
 * height. Both fade with the camera, per `roomMeasureAlpha` — the wall lengths as the camera nears a
 * bird's-eye view (always shown in the flat 2D top-down, which has no "camera height" of its own to
 * read), the ceiling height only from roughly eye level, outside the room. The DOM opacity is set
 * imperatively each frame (drei's `Html` labels are plain elements, not scene objects), so re-render
 * never has to touch these on every camera tick.
 */
/** S1-02 §3: not in presentation mode. */
export function RoomMeasurements(props: { room: RoomDocument; mode: CameraMode }) {
  const presenting = useEditorStore((s) => s.presenting);
  return presenting ? null : <RoomMeasurementsView {...props} />;
}

function RoomMeasurementsView({ room, mode }: { room: RoomDocument; mode: CameraMode }) {
  const { t } = useTranslation();
  const { camera } = useThree();
  const { text } = useRoomLength();
  const walls = useMemo(() => wallsOf(room.floorPolygon), [room.floorPolygon]);
  const first = walls[0];
  const wallLabelRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const ceilingLabelRef = useRef<HTMLSpanElement | null>(null);
  const previousCeilingLabel = useRef(false);
  // Plain values, not refs, so the very first paint (before useFrame's first tick) already shows
  // the right state instead of always fading in from nothing — reading a ref during render is
  // also not allowed. The refs below start at the same numbers and take over from here on.
  const initial = roomMeasureAlpha(camera.position, room, false);
  const initialWallAlpha = mode === 'TOP_DOWN' ? 1 : initial.wallLabels;
  const initialCeilingAlpha = initial.ceilingLabel ? 1 : 0;
  const wallAlpha = useRef(initialWallAlpha);
  const ceilingAlpha = useRef(initialCeilingAlpha);

  useFrame((_, delta) => {
    const target = roomMeasureAlpha(camera.position, room, previousCeilingLabel.current);
    previousCeilingLabel.current = target.ceilingLabel;
    const wallTarget = mode === 'TOP_DOWN' ? 1 : target.wallLabels;
    wallAlpha.current = MathUtils.damp(wallAlpha.current, wallTarget, FADE_SPEED, delta);
    ceilingAlpha.current = MathUtils.damp(
      ceilingAlpha.current,
      target.ceilingLabel ? 1 : 0,
      FADE_SPEED,
      delta,
    );
    for (const el of wallLabelRefs.current) {
      if (!el) continue;
      el.style.opacity = String(wallAlpha.current);
      el.style.display = wallAlpha.current > 0.02 ? '' : 'none';
    }
    if (ceilingLabelRef.current) {
      ceilingLabelRef.current.style.opacity = String(ceilingAlpha.current);
      ceilingLabelRef.current.style.display = ceilingAlpha.current > 0.02 ? '' : 'none';
    }
  });

  return (
    <group {...renderExclude('label')}>
      {walls.map((w, i) => (
        <Html
          key={w.index}
          {...renderExclude('label')}
          center
          zIndexRange={Z_RANGE}
          pointerEvents="none"
          position={[
            (w.start[0] + w.end[0]) / 2 + w.inwardNormal[0] * 0.3,
            0.05,
            (w.start[1] + w.end[1]) / 2 + w.inwardNormal[1] * 0.3,
          ]}
        >
          <span
            ref={(el) => {
              wallLabelRefs.current[i] = el;
            }}
            className={LABEL}
            aria-hidden
            style={{ opacity: initialWallAlpha, display: initialWallAlpha > 0.02 ? '' : 'none' }}
          >
            {text(w.length)}
          </span>
        </Html>
      ))}
      {first && (
        <Html
          {...renderExclude('label')}
          center
          zIndexRange={Z_RANGE}
          pointerEvents="none"
          position={[
            first.start[0] + first.inwardNormal[0] * 0.1,
            room.ceilingHeight / 2,
            first.start[1] + first.inwardNormal[1] * 0.1,
          ]}
        >
          <span
            ref={ceilingLabelRef}
            className={LABEL}
            aria-hidden
            style={{
              opacity: initialCeilingAlpha,
              display: initialCeilingAlpha > 0.02 ? '' : 'none',
            }}
          >
            {t('editor.ceiling')} {text(room.ceilingHeight)}
          </span>
        </Html>
      )}
    </group>
  );
}

/**
 * Product measurements (54-D). With "Ürün boyutları" on, the selected item's width, depth and
 * height are dimension lines along its bounding box edges at its real size, each with its own
 * label (in the item's own frame, so they turn with it). The spacing to walls and neighbours is
 * drawn in the room's frame by `SpacingLines`. Ceiling items get their plan lines at their top,
 * against the ceiling; everything else at the floor.
 */
export function ItemMeasurement({
  item,
  product,
  selected,
}: {
  item: PlacedItem;
  product: EditorProduct;
  selected: boolean;
  hovered: boolean;
}) {
  // S1-02 (P4): in presentation mode the "Ölçü etiketi" switch decides, whatever the measurements preference is.
  const showDimensions = useEditorStore((s) => selected && (s.presenting ? s.presentationOptions.sizeLabel : s.measurements.dimensions));
  if (!showDimensions) return null;
  const { width: w, depth: d, height: h } = geometricSize(product);
  const gap = 0.08; // the lines stand off the box, like on a drawing
  const y = item.anchor === 'CEILING' ? h : 0.01;
  return (
    <group {...renderExclude('label')}>
      <DimensionLine
        from={[-w / 2, y, d / 2 + gap]}
        to={[w / 2, y, d / 2 + gap]}
        tickAxis={[0, 0, 1]}
        label={formatCm(w)}
        testId="item-measurement"
      />
      <DimensionLine
        from={[w / 2 + gap, y, -d / 2]}
        to={[w / 2 + gap, y, d / 2]}
        tickAxis={[1, 0, 0]}
        label={formatCm(d)}
        testId="item-measurement-depth"
      />
      <DimensionLine
        from={[w / 2 + gap, 0, d / 2 + gap]}
        to={[w / 2 + gap, h, d / 2 + gap]}
        tickAxis={[1, 0, 0]}
        label={formatCm(h)}
        testId="item-measurement-height"
      />
    </group>
  );
}

/**
 * 54-D: with "Ürün aralıkları" on, the hovered item's gaps to its nearest wall and nearest
 * neighbours (the validator's clearances) as lines on the floor between the closest points, each
 * with its distance. Hidden while anything is being dragged, when the numbers are in flux.
 */
/** The floor outline of one placed item at its effective size (the spacing lines measure from it). */
export function itemOutline(
  scene: Pick<SceneDocument, 'items'>,
  products: Record<string, EditorProduct>,
  polygon: RoomDocument['floorPolygon'],
  id: string,
) {
  const it = scene.items.find((i) => i.id === id);
  const product = it ? effectiveProduct(it, products[it.productId]) : undefined;
  if (!it || !product) return null;
  const size = geometricSize(product);
  return footprintCorners({
    cx: it.position.x,
    cz: it.position.z,
    width: size.width,
    depth: size.depth,
    rotationY: placedItemRotationY(it, polygon),
  });
}

export function SpacingLines() {
  const { t } = useTranslation();
  const { text } = useRoomLength();
  const hoveredId = useEditorStore((s) => (s.measurements.spacing && !s.dragging && s.aiPreview === null && !s.presenting ? s.hoveredItemId : null));
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const clearance = useEditorStore((s) =>
    hoveredId ? s.validation?.clearances.find((c) => c.itemId === hoveredId) : undefined,
  );
  if (!hoveredId || !scene || !room || !clearance) return null;
  const outline = (id: string) => itemOutline(scene, products, room.floorPolygon, id);
  const own = outline(hoveredId);
  if (!own) return null;
  const lines: { key: string; from: [number, number]; to: [number, number]; label: string }[] = [];
  const wall = clearance.nearestWall ? wallsOf(room.floorPolygon)[clearance.nearestWall.wallIndex] : undefined;
  if (wall && clearance.nearestWall) {
    const pair = closestPointPair(own, [wall.start, wall.end]);
    lines.push({
      key: 'wall',
      from: pair.from,
      to: pair.to,
      label: `${text(clearance.nearestWall.distance)} ${t('editor.toWall', { n: wall.index + 1 })}`,
    });
  }
  for (const neighbour of clearance.neighbours.filter((n) => n.kind === 'item').slice(0, 2)) {
    const other = outline(neighbour.id);
    if (!other) continue;
    const pair = closestPointPair(own, other);
    lines.push({ key: neighbour.id, from: pair.from, to: pair.to, label: text(neighbour.distance) });
  }
  return (
    <group {...renderExclude('spacing')}>
      {lines
        .filter((l) => Math.hypot(l.to[0] - l.from[0], l.to[1] - l.from[1]) > 0.005)
        .map((l) => (
          <DimensionLine
            key={l.key}
            from={[l.from[0], 0.02, l.from[1]]}
            to={[l.to[0], 0.02, l.to[1]]}
            label={l.label}
            testId="item-spacing"
          />
        ))}
    </group>
  );
}
