import { useRenderTag } from '../render/useRenderTag';
import { Edges } from '@react-three/drei';

/** Selected = red, hovered-only = yellow (no matching design token; a plain, high-contrast hex).
 * Independent of the SelectionRing floor fill: a blocked/warned item keeps its red/amber decal and,
 * once selected, this same red outline — the two layers never fight over one colour. */
export const SELECTED_OUTLINE_COLOR = '#b3261e';
export const HOVERED_OUTLINE_COLOR = '#eab308';

/**
 * MOD-FIX-01 B: which outline a placed item shows, or null for none. Precedence: surface candidate > selected > hovered >
 * group member (a member of the selected sofa group that is not the tapped one). Outside a surface pick only editable items
 * are outlined.
 */
export function itemOutlineState(s: {
  surfaceCandidate: boolean;
  activeSurfaceHost: boolean;
  selected: boolean;
  hovered: boolean;
  groupSelected: boolean;
  editable: boolean;
}): { selected: boolean; variant: 'primary' | 'group' } | null {
  if (s.surfaceCandidate) return { selected: s.activeSurfaceHost, variant: 'primary' };
  if (!s.editable) return null;
  if (s.selected) return { selected: true, variant: 'primary' };
  if (s.hovered) return { selected: false, variant: 'primary' };
  if (s.groupSelected) return { selected: true, variant: 'group' };
  return null;
}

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
  // LV-8i: the outline and its invisible box are editor-only; per-instance (the item fade writes userData on every mesh of an item).
  const tag = useRenderTag('exclude', 'outline');
  return (
    <mesh position={position ?? [0, size.height / 2, 0]} raycast={() => null} {...tag}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
      <meshBasicMaterial visible={false} />
      <ShellEdgesLine selected={selected} lineWidth={variant === 'group' ? 1 : undefined} opacity={variant === 'group' ? 0.6 : undefined} />
    </mesh>
  );
}

/** The outline line itself, drawn from its parent mesh's geometry (drei `Edges`). */
export function ShellEdgesLine({ selected, lineWidth, opacity = 1 }: { selected: boolean; lineWidth?: number; opacity?: number }) {
  const tag = useRenderTag('exclude', 'outline');
  return (
    <Edges
      {...tag}
      color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
      lineWidth={lineWidth ?? (selected ? 2 : 1.5)}
      opacity={opacity}
      renderOrder={20}
      depthTest={false}
      depthWrite={false}
      // S7-07a §9 item 8: the outline keeps its colour under the baked camera's ACES.
      toneMapped={false}
      // drei's Line material defaults to opaque, which three.js draws in the opaque pass —
      // *before* the fading walls' transparent pass, so a wall drawn afterwards paints right
      // over this outline regardless of depthTest/renderOrder. Marking it transparent moves it
      // into the same (later) pass, where renderOrder actually keeps it on top.
      transparent
    />
  );
}
