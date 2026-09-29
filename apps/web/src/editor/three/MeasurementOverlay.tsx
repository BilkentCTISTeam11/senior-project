import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MathUtils } from 'three';
import { geometricSize, roomMeasureAlpha, wallsOf } from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { type CameraMode, useEditorStore } from '../editor.store';
import { formatCm, formatDims, spacingLines } from '../measure';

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
export function RoomMeasurements({ room, mode }: { room: RoomDocument; mode: CameraMode }) {
  const { t } = useTranslation();
  const { camera } = useThree();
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
    <group>
      {walls.map((w, i) => (
        <Html
          key={w.index}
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
            {formatCm(w.length)}
          </span>
        </Html>
      ))}
      {first && (
        <Html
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
            {t('editor.ceiling')} {formatCm(room.ceilingHeight)}
          </span>
        </Html>
      )}
    </group>
  );
}

/**
 * Product measurement badge. "Product dimensions" shows once the item is selected (a click);
 * "product spacing" — the distance to the nearest wall and neighbours, from the validator's
 * clearances — while it is merely hovered. Neither is ever shown on its own outside those states,
 * so the badge is absent when neither has anything to say. Ceiling lights hang, so their badge sits
 * below them; everything else above.
 */
export function ItemMeasurement({
  item,
  product,
  selected,
  hovered,
}: {
  item: PlacedItem;
  product: EditorProduct;
  selected: boolean;
  hovered: boolean;
}) {
  const { t } = useTranslation();
  const showDimensions = useEditorStore((s) => selected && s.measurements.dimensions);
  const showSpacing = useEditorStore((s) => hovered && s.measurements.spacing);
  const clearance = useEditorStore((s) =>
    showSpacing ? s.validation?.clearances.find((c) => c.itemId === item.id) : undefined,
  );
  const lines = showSpacing ? spacingLines(clearance) : [];
  if (!showDimensions && lines.length === 0) return null;
  return (
    <Html
      center
      zIndexRange={Z_RANGE}
      pointerEvents="none"
      position={[0, item.anchor === 'CEILING' ? -0.15 : geometricSize(product).height + 0.12, 0]}
    >
      <div
        className={`${LABEL} !rounded-lg text-center font-medium leading-tight`}
        data-testid="item-measurement"
        aria-hidden
      >
        {showDimensions && <div>{formatDims(geometricSize(product))}</div>}
        {lines.map((line, i) => (
          <div key={i} className="text-[9px] font-normal text-ink-200">
            {line.cm} cm{' '}
            {line.kind === 'wall'
              ? t('editor.toWall', { n: line.wallIndex + 1 })
              : t('editor.toNeighbour')}
          </div>
        ))}
      </div>
    </Html>
  );
}
