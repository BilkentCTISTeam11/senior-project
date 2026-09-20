import { Html } from '@react-three/drei';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { wallsOf } from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { formatCm, formatDims, spacingLines } from '../measure';

// Below the floating editor chrome (z-10+): drei's default z-index range would paint over menus.
const Z_RANGE: [number, number] = [5, 0];
const LABEL =
  'pointer-events-none select-none whitespace-nowrap rounded-full bg-ink-950/85 px-2 py-0.5 text-[10px] font-semibold text-ink-50 shadow';

/** Room measurements in 3D: each wall length along its foot (just inside the room) and the ceiling height. */
export function RoomMeasurements({ room }: { room: RoomDocument }) {
  const { t } = useTranslation();
  const walls = useMemo(() => wallsOf(room.floorPolygon), [room.floorPolygon]);
  const first = walls[0];
  return (
    <group>
      {walls.map((w) => (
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
          <span className={LABEL} aria-hidden>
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
          <span className={LABEL} aria-hidden>
            {t('editor.ceiling')} {formatCm(room.ceilingHeight)}
          </span>
        </Html>
      )}
    </group>
  );
}

/**
 * Product measurement badge. "Product dimensions" shows the size of every item; "Product spacing"
 * shows, for the selected one, the distance to the nearest wall and neighbours (from the validator's
 * clearances). Each is its own choice; the badge is absent when neither has anything to say. Ceiling
 * lights hang, so their badge sits below them; everything else above.
 */
export function ItemMeasurement({
  item,
  product,
  selected,
}: {
  item: PlacedItem;
  product: EditorProduct;
  selected: boolean;
}) {
  const { t } = useTranslation();
  const showDimensions = useEditorStore((s) => s.measurements.dimensions);
  const showSpacing = useEditorStore((s) => s.measurements.spacing);
  const clearance = useEditorStore((s) =>
    selected && s.measurements.spacing
      ? s.validation?.clearances.find((c) => c.itemId === item.id)
      : undefined,
  );
  const lines = selected && showSpacing ? spacingLines(clearance) : [];
  if (!showDimensions && lines.length === 0) return null;
  return (
    <Html
      center
      zIndexRange={Z_RANGE}
      pointerEvents="none"
      position={[0, item.anchor === 'CEILING' ? -0.15 : product.height + 0.12, 0]}
    >
      <div
        className={`${LABEL} !rounded-lg text-center font-medium leading-tight`}
        data-testid="item-measurement"
        aria-hidden
      >
        {showDimensions && <div>{formatDims(product)}</div>}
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
