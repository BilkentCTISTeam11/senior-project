import { useEffect, useMemo, type ReactNode } from 'react';
import type { BufferGeometry } from 'three';
import type { DesignRoom, ResolvedDesign } from '@keyif/scene-engine';
import type { MaterialRef } from '@keyif/scene-schema';
import { materialByKey } from '../materials';
import { openingRects, wallZonePieces, zoneRect, type Rect } from '../designWalls/wallFrame';
import { DESIGN_WALL_LIFT, prismGeometry, wallQuadsGeometry, type WallFrameLike } from './designWallGeometry';
import { WallTreatmentZone } from './WallTreatmentZone';

/** CV3-10-2: a lining with a relief panel or recesses: drawn by `WallTreatmentZone` (its own body, face and returns). */
export const isTreatedZone = (z: { protrusion?: number; panel?: unknown; recesses?: readonly unknown[] }): boolean =>
  z.protrusion !== undefined && (z.panel !== undefined || (z.recesses?.length ?? 0) > 0);

/**
 * CV3-10-2: a floor-to-ceiling treated lining whose structure skirting would cover part of the treatment: a bottom LED strip (and its floor
 * wash) at the floor, or a recess starting below the skirting top. Such a lining gets no skirting round its footprint.
 */
export const treatedZoneDropsSkirting = (
  z: { protrusion?: number; panel?: { led?: string } | undefined; recesses?: readonly { bottom: number }[] | undefined; bottom?: number | undefined },
  skirtingHeight: number,
): boolean =>
  isTreatedZone(z) &&
  (z.bottom ?? 0) < 1e-3 &&
  (z.panel?.led === 'BOTTOM' || z.panel?.led === 'BOTH' || (z.recesses ?? []).some((r) => r.bottom < skirtingHeight + 1e-9));

/** The finish identity two zones share when they can be drawn as one mesh (a library key, a product + variant or a free colour). */
export const finishIdentity = (f: MaterialRef): string => `${f.productId ?? ''}|${f.variantId ?? ''}|${f.colorHex ?? ''}|${f.key}`;

export interface WallPiece {
  /** Zone ids merged into this mesh. */
  zoneIds: string[];
  finish: MaterialRef;
  /** Metres into the room from the wall's inner face (the lift; a lining's protrusion plus the lift). */
  depth: number;
  rects: Rect[];
}

/**
 * LV-8f §3.3: the finish quads of one wall, merged per finish identity and depth. A finish-only zone is its rectangle minus the scanned openings
 * (`wallZonePieces`), 3 mm in front of the wall face; a lining's visible face lies at its protrusion; a niche paints its BACK (`nicheBacks`), not
 * the face, so it adds no piece. Pure.
 */
export function wallFinishPieces(design: Pick<ResolvedDesign, 'wallZones'>, wallIndex: number, openings: readonly Rect[]): WallPiece[] {
  const groups = new Map<string, WallPiece>();
  for (const z of design.wallZones) {
    if (z.wallIndex !== wallIndex || !z.finish || z.nicheDepth !== undefined || isTreatedZone(z)) continue;
    const depth = (z.protrusion ?? 0) + DESIGN_WALL_LIFT;
    const rects = z.protrusion !== undefined ? [zoneRect(z)] : wallZonePieces(zoneRect(z), openings);
    if (rects.length === 0) continue;
    const key = `${finishIdentity(z.finish)}@${depth}`;
    const g = groups.get(key);
    if (g) {
      g.zoneIds.push(z.zoneId);
      g.rects.push(...rects);
    } else groups.set(key, { zoneIds: [z.zoneId], finish: z.finish, depth, rects: [...rects] });
  }
  return [...groups.values()];
}

/**
 * LV-8f-2/3: everything the design layer draws on ONE room wall, a child of that wall's fade group (so it fades with its wall, never on its own):
 * the finish overlays of wall zones, the returns of a partial lining, the back of each niche, and the joinery boxes. `material` is the shell's own
 * surface material (texture, product variant or free colour); a joinery box is a plain library / free colour. Nothing here takes a pointer
 * (`raycast = null`), so a click still selects the wall. Floor-to-ceiling linings and new walls are structures of the effective room (drawn by
 * `extrudeRoom`), so only their finish face is added here.
 */
export function DesignWallZones({
  design,
  wallIndex,
  wall,
  room,
  bodyColor,
  nicheBacks,
  material,
  surface = material,
  ceilingHeight = Number.POSITIVE_INFINITY,
}: {
  design: ResolvedDesign;
  wallIndex: number;
  wall: WallFrameLike;
  room: Pick<DesignRoom, 'openings'>;
  bodyColor: string;
  nicheBacks: readonly { zoneId: string; geo: BufferGeometry }[];
  material: (finish: MaterialRef) => ReactNode;
  /** CV3-10-2: the material of a solid treatment surface (no overlay polygon offset); default `material`. */
  surface?: (finish: MaterialRef) => ReactNode;
  /** CV3-10-2: the room's ceiling height (where a top LED washes the ceiling instead of the wall). */
  ceilingHeight?: number;
}) {
  const holes = useMemo(() => openingRects(room, wallIndex), [room, wallIndex]);
  const pieces = useMemo(() => wallFinishPieces(design, wallIndex, holes), [design, wallIndex, holes]);
  const pieceGeos = useMemo(() => pieces.map((p) => wallQuadsGeometry(wall, p.rects, p.depth)), [pieces, wall]);
  const returns = useMemo(
    () =>
      design.obstacles
        .filter((o) => o.kind === 'lining' && design.wallZones.some((z) => z.zoneId === o.zoneId && z.wallIndex === wallIndex && !isTreatedZone(z)))
        .map((o) => ({ zoneId: o.zoneId, geo: prismGeometry(o.footprint, o.baseY, o.topY, true) })),
    [design, wallIndex],
  );
  const boxes = useMemo(
    () =>
      design.joinery
        .filter((j) => j.wallIndex === wallIndex)
        .map((j) => {
          const o = design.obstacles.find((x) => x.zoneId === j.zoneId && x.kind === 'joinery');
          return { j, geo: prismGeometry(j.footprint, o?.baseY ?? j.baseY, o?.topY ?? j.topY, true) };
        }),
    [design, wallIndex],
  );
  // The geometries are built here, so they are released here (a layer edit rebuilds them; the niche backs belong to the shell's own memo).
  useEffect(() => () => pieceGeos.forEach((g) => g.dispose()), [pieceGeos]);
  useEffect(() => () => returns.forEach((r) => r.geo.dispose()), [returns]);
  useEffect(() => () => boxes.forEach((b) => b.geo.dispose()), [boxes]);
  const niches = nicheBacks.filter((b) => design.wallZones.some((z) => z.zoneId === b.zoneId));
  const treated = design.wallZones.filter((z) => z.wallIndex === wallIndex && isTreatedZone(z));
  if (pieces.length === 0 && returns.length === 0 && boxes.length === 0 && niches.length === 0 && treated.length === 0) return null;
  return (
    <group name={`design-wall-zones:${wallIndex}`}>
      {pieces.map((p, i) => (
        <mesh key={`${p.zoneIds.join('+')}`} name={`design-wall-zone:${p.zoneIds.join('+')}`} geometry={pieceGeos[i]!} receiveShadow raycast={() => null} renderOrder={2}>
          {material(p.finish)}
        </mesh>
      ))}
      {returns.map((r) => (
        <mesh key={r.zoneId} name={`design-lining:${r.zoneId}`} geometry={r.geo} receiveShadow raycast={() => null}>
          <meshStandardMaterial color={bodyColor} roughness={0.9} transparent userData={{ base: 1 }} />
        </mesh>
      ))}
      {niches.map((b) => {
        const z = design.wallZones.find((q) => q.zoneId === b.zoneId);
        return (
          <mesh key={b.zoneId} name={`design-niche:${b.zoneId}`} geometry={b.geo} receiveShadow raycast={() => null}>
            {z?.finish ? material(z.finish) : <meshStandardMaterial color={bodyColor} roughness={0.9} transparent userData={{ base: 1 }} />}
          </mesh>
        );
      })}
      {treated.map((z) => (
        <WallTreatmentZone key={z.zoneId} zone={z} wall={wall} openings={holes} ceilingHeight={ceilingHeight} bodyColor={bodyColor} surface={surface} />
      ))}
      {boxes.map(({ j, geo }) => (
        <mesh key={j.zoneId} name={`design-joinery:${j.zoneId}`} userData={{ type: j.type }} geometry={geo} castShadow receiveShadow raycast={() => null}>
          <meshStandardMaterial
            color={j.finish ? (j.finish.colorHex ?? materialByKey(j.finish.key).color) : '#c9b79c'}
            roughness={0.7}
            transparent
            userData={{ base: 1 }}
          />
        </mesh>
      ))}
    </group>
  );
}
