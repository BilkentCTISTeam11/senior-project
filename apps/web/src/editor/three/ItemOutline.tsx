import { useRenderTag } from '../render/useRenderTag';
import { Edges } from '@react-three/drei';

/**
 * The outline palette (three.js needs hex; the tokens are in styles.css). Selected = `--color-emerald-600`, hover =
 * `--color-ink-700`, both dashed over a solid `--color-ink-50` line, so they read on a white wall and on a dark floor.
 * Red (`--color-danger-600`) only says "refused".
 */
export const SELECTED_OUTLINE_COLOR = '#47664a';
export const HOVERED_OUTLINE_COLOR = '#4f4840';
export const REFUSED_OUTLINE_COLOR = '#b3261e';
export const OUTLINE_UNDERLAY_COLOR = '#f7f4ef';

export type OutlineTone = 'selected' | 'hovered' | 'refused';

/**
 * Widths in px; dashes in metres, so they sit still on the object and keep one density on a lamp and on a sofa. They are long, and the
 * underlay is soft, because short dashes over a bright line read as a flickering rope on a phone, where 8 cm is about 5 px.
 */
const TONES = {
  selected: { color: SELECTED_OUTLINE_COLOR, width: 2, under: 3, underOpacity: 0.65, dash: 0.2, gap: 0.08 },
  hovered: { color: HOVERED_OUTLINE_COLOR, width: 1, under: 2, underOpacity: 0.5, dash: 0.1, gap: 0.08 },
  refused: { color: REFUSED_OUTLINE_COLOR, width: 2, under: 0, underOpacity: 0, dash: 0, gap: 0 },
};
/** The group outline is the selected one, lighter. */
const GROUP = { width: 1 / 2, under: 2 / 3, opacity: 0.6 };

/**
 * The line passes of an outline, for drei `Line` / `Edges`: the light underlay (none for "refused"), then the tone on top.
 * `toneMapped={false}`: S7-07a §9 item 8, the colour holds under the baked camera's ACES. `transparent`: drei's Line
 * material is opaque by default, drawn *before* the fading walls' transparent pass, so a wall would paint over the
 * outline regardless of depthTest/renderOrder.
 */
export function outlinePasses(tone: OutlineTone, variant: 'primary' | 'group' = 'primary') {
  const t = TONES[tone];
  const group = variant === 'group';
  const base = { depthTest: false, depthWrite: false, toneMapped: false, transparent: true };
  const top = {
    ...base,
    key: 'line',
    color: t.color,
    lineWidth: t.width * (group ? GROUP.width : 1),
    opacity: group ? GROUP.opacity : 1,
    dashed: t.dash > 0,
    dashSize: t.dash || 1,
    gapSize: t.gap,
    renderOrder: 21,
  };
  if (!t.under) return [top];
  const under = {
    ...base,
    key: 'underlay',
    color: OUTLINE_UNDERLAY_COLOR,
    lineWidth: t.under * (group ? GROUP.under : 1),
    opacity: t.underOpacity * (group ? GROUP.opacity : 1),
    dashed: false,
    dashSize: 1,
    gapSize: 0,
    renderOrder: 20,
  };
  return [under, top];
}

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
  refused = false,
  position,
  variant = 'primary',
}: {
  size: { width: number; height: number; depth: number };
  selected: boolean;
  /** The place under the pointer is refused: a solid red line instead. */
  refused?: boolean;
  variant?: 'primary' | 'group';
  position?: [number, number, number];
}) {
  // LV-8i: the outline and its invisible box are editor-only; per-instance (the item fade writes userData on every mesh of an item).
  const tag = useRenderTag('exclude', 'outline');
  return (
    <mesh position={position ?? [0, size.height / 2, 0]} raycast={() => null} {...tag}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
      <meshBasicMaterial visible={false} />
      <ShellEdgesLine tone={refused ? 'refused' : selected ? 'selected' : 'hovered'} variant={variant} />
    </mesh>
  );
}

/** The outline lines themselves, drawn from their parent mesh's geometry (drei `Edges`). */
export function ShellEdgesLine({ tone, variant }: { tone: OutlineTone; variant?: 'primary' | 'group' }) {
  const tag = useRenderTag('exclude', 'outline');
  return (
    <>
      {outlinePasses(tone, variant).map(({ key, ...pass }) => (
        <Edges key={key} {...tag} {...pass} />
      ))}
    </>
  );
}
