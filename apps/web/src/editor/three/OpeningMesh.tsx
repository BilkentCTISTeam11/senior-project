import { type RoomOpening } from '@keyif/scene-schema';
import { OPENING_FRAME_DEPTH, WINDOW_SILL_CENTER_INSET, WINDOW_SILL_DEPTH, WINDOW_SILL_HEIGHT, WINDOW_SILL_WIDTH_OVERHANG, windowHasSillLedge } from '@keyif/scene-engine';
import { type ResolvedOpeningFinish, shade } from '../openings';

const F = 0.06; // frame width
const D = OPENING_FRAME_DEPTH;
const M = 0.04; // window mullion width
const GLASS = '#d4e6f5';
const HANDLE = '#4d4d50';

/**
 * A single box part. Every material is transparent with `userData.base` so the wall-group fade in
 * RoomShell (which multiplies opacity by the wall alpha) treats openings like the wall itself.
 */
function Part({
  pos,
  size,
  color,
  base = 1,
  glass = false,
}: {
  pos: [number, number, number];
  size: [number, number, number];
  color: string;
  base?: number;
  glass?: boolean;
}) {
  return (
    <mesh position={pos} castShadow={!glass}>
      <boxGeometry args={size} />
      <meshStandardMaterial
        color={color}
        transparent
        opacity={base}
        roughness={glass ? 0.12 : 0.55}
        metalness={glass ? 0.1 : 0}
        userData={{ base }}
      />
    </mesh>
  );
}

/**
 * Door / window built from a few boxes in the opening's local frame: x along the wall, y up,
 * z pointing into the room, origin at the opening centre on the wall plane. The parent group
 * positions and rotates it onto the wall. Shapes and colours come from the scene's `openings`.
 */
export function OpeningMesh({
  opening,
  finish,
}: {
  opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight'>;
  finish: ResolvedOpeningFinish;
}) {
  const { width: w, height: h } = opening;
  const color = finish.hex;
  const dark = shade(color, 0.82);
  const frame = (
    <>
      <Part pos={[-(w / 2 - F / 2), 0, D / 2]} size={[F, h, D]} color={dark} />
      <Part pos={[w / 2 - F / 2, 0, D / 2]} size={[F, h, D]} color={dark} />
      <Part pos={[0, h / 2 - F / 2, D / 2]} size={[w, F, D]} color={dark} />
    </>
  );

  if (opening.type === 'OPENING') return frame; // plain pass-through: trim only

  if (opening.type === 'DOOR') {
    const lw = w - 2 * F; // leaf width
    const lh = h - F; // leaf height (floor to head)
    const ly = -F / 2; // leaf centre (bottom sits on the floor)
    const handleY = Math.min(1.0, h * 0.5) - h / 2; // ~1 m above the floor
    const handle = (x: number) => (
      <Part pos={[x, handleY, 0.07]} size={[0.13, 0.02, 0.025]} color={HANDLE} />
    );
    let leaf: React.ReactNode;
    switch (finish.style) {
      case 'PANEL':
        leaf = (
          <>
            <Part pos={[0, ly, 0.025]} size={[lw, lh, 0.04]} color={color} />
            <Part
              pos={[0, ly + lh * 0.24, 0.046]}
              size={[lw * 0.62, lh * 0.34, 0.012]}
              color={dark}
            />
            <Part
              pos={[0, ly - lh * 0.24, 0.046]}
              size={[lw * 0.62, lh * 0.34, 0.012]}
              color={dark}
            />
            {handle(lw / 2 - 0.14)}
          </>
        );
        break;
      case 'GLAZED': {
        const half = lh / 2;
        const top = ly + half / 2; // centre of the upper half
        return (
          <>
            {frame}
            <Part pos={[0, ly - half / 2, 0.025]} size={[lw, half, 0.04]} color={color} />
            <Part pos={[-(lw / 2 - 0.05), top, 0.025]} size={[0.1, half, 0.04]} color={color} />
            <Part pos={[lw / 2 - 0.05, top, 0.025]} size={[0.1, half, 0.04]} color={color} />
            <Part pos={[0, ly + lh / 2 - 0.05, 0.025]} size={[lw, 0.1, 0.04]} color={color} />
            <Part
              pos={[0, top - 0.05, 0.025]}
              size={[lw - 0.2, half - 0.1, 0.008]}
              color={GLASS}
              base={0.4}
              glass
            />
            {handle(lw / 2 - 0.14)}
          </>
        );
      }
      case 'DOUBLE': {
        const half = lw / 2 - 0.006;
        leaf = (
          <>
            <Part pos={[-(half / 2 + 0.006), ly, 0.025]} size={[half, lh, 0.04]} color={color} />
            <Part pos={[half / 2 + 0.006, ly, 0.025]} size={[half, lh, 0.04]} color={color} />
            {handle(-0.09)}
            {handle(0.09)}
          </>
        );
        break;
      }
      default:
        leaf = (
          <>
            <Part pos={[0, ly, 0.025]} size={[lw, lh, 0.04]} color={color} />
            {handle(lw / 2 - 0.14)}
          </>
        );
    }
    return (
      <>
        {frame}
        {leaf}
      </>
    );
  }

  // WINDOW: full frame incl. sill, a glass pane, mullions by style, and a small interior sill ledge.
  const gw = w - 2 * F;
  const gh = h - 2 * F;
  const mullions: React.ReactNode[] = [];
  const vBar = (x: number, y: number, len: number, key: string) => (
    <Part key={key} pos={[x, y, 0.02]} size={[M, len, 0.04]} color={color} />
  );
  const hBar = (y: number, key: string) => (
    <Part key={key} pos={[0, y, 0.02]} size={[gw, M, 0.04]} color={color} />
  );
  if (finish.style === 'DOUBLE') mullions.push(vBar(0, 0, gh, 'v0'));
  else if (finish.style === 'GRID') {
    mullions.push(vBar(-gw / 6, 0, gh, 'v1'), vBar(gw / 6, 0, gh, 'v2'), hBar(0, 'h0'));
  } else if (finish.style === 'TRANSOM') {
    const ty = gh / 4; // transom bar at 75% height
    const lowerH = ty - M / 2 + gh / 2; // lower sash: sill → bar
    mullions.push(hBar(ty, 'h0'), vBar(0, -gh / 2 + lowerH / 2, lowerH, 'v0'));
  }
  return (
    <>
      {frame}
      <Part pos={[0, -(h / 2 - F / 2), D / 2]} size={[w, F, D]} color={dark} />
      <Part pos={[0, 0, 0.012]} size={[gw, gh, 0.006]} color={GLASS} base={0.35} glass />
      {mullions}
      {/* A floor-level window has no room under it for the ledge (it would sink into the floor). */}
      {windowHasSillLedge(opening) && (
        <Part pos={[0, -h / 2 - WINDOW_SILL_HEIGHT / 2, WINDOW_SILL_CENTER_INSET]} size={[w + WINDOW_SILL_WIDTH_OVERHANG, WINDOW_SILL_HEIGHT, WINDOW_SILL_DEPTH]} color={dark} />
      )}
    </>
  );
}
