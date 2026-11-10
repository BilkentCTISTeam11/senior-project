import { Edges } from '@react-three/drei';

/** Selected = red, hovered-only = yellow (no matching design token; a plain, high-contrast hex).
 * Independent of the SelectionRing floor fill: a blocked/warned item keeps its red/amber decal and,
 * once selected, this same red outline — the two layers never fight over one colour. */
export const SELECTED_OUTLINE_COLOR = '#b3261e';
export const HOVERED_OUTLINE_COLOR = '#eab308';

/**
 * The hover/selection outline of a box (N3: items and, task 58-C, doors and windows). `position` is the box centre;
 * by default the box stands on its origin (an item's bottom-centre convention).
 */
export function ItemOutline({
  size,
  selected,
  position,
  variant = 'primary',
}: {
  size: { width: number; height: number; depth: number };
  selected: boolean;
  variant?: 'primary' | 'group';
  position?: [number, number, number];
}) {
  return (
    <mesh position={position ?? [0, size.height / 2, 0]} raycast={() => null}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
      <meshBasicMaterial visible={false} />
      <ShellEdgesLine selected={selected} lineWidth={variant === 'group' ? 1 : undefined} opacity={variant === 'group' ? 0.6 : undefined} />
    </mesh>
  );
}

/** The outline line itself, drawn from its parent mesh's geometry (drei `Edges`). */
export function ShellEdgesLine({ selected, lineWidth, opacity = 1 }: { selected: boolean; lineWidth?: number; opacity?: number }) {
  return (
    <Edges
      color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
      lineWidth={lineWidth ?? (selected ? 2 : 1.5)}
      opacity={opacity}
      renderOrder={20}
      depthTest={false}
      depthWrite={false}
      // drei's Line material defaults to opaque, which three.js draws in the opaque pass —
      // *before* the fading walls' transparent pass, so a wall drawn afterwards paints right
      // over this outline regardless of depthTest/renderOrder. Marking it transparent moves it
      // into the same (later) pass, where renderOrder actually keeps it on top.
      transparent
    />
  );
}
