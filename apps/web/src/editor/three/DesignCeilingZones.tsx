import { renderKeep } from '../render/renderTags';
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef, type MutableRefObject, type ReactNode } from 'react';
import { BufferGeometry, Float32BufferAttribute, type Material, type Mesh } from 'three';
import { pointInRegion, regionTriangles, type ResolvedCeilingZone } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import type { CeilingHoleFeed } from '../ceilingHoleSelectors';

/** Below the plane it paints (the flat ceiling or a ceiling area), so the two never z-fight. */
export const DESIGN_CEILING_ZONE_LIFT = 0.003;

/** The flat triangulated region (outline minus holes) of one ceiling zone at its plane, normals pointing DOWN, UVs in metres. Pure. */
export function designCeilingZoneGeometry(zone: Pick<ResolvedCeilingZone, 'polygon' | 'holes' | 'planeY'>, extraHoles: readonly (readonly Vec2[])[] = []): BufferGeometry {
  const y = zone.planeY - DESIGN_CEILING_ZONE_LIFT;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  for (const triangle of regionTriangles({ outline: zone.polygon, holes: [...zone.holes, ...extraHoles] as Vec2[][] }))
    for (const [x, z] of triangle) {
      positions.push(x, y, z);
      normals.push(0, -1, 0);
      uvs.push(x, z);
    }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  return geometry;
}

/**
 * The openings of the ceiling plane a zone lies on (recess spots, ring holes, a stairwell cut: `selectCeilingHoles`) must stay open under the zone's
 * finish. A hole wholly inside the zone becomes one more hole of the zone; a hole that does not touch the zone is ignored; a hole that crosses the
 * zone's boundary cannot be cut without a polygon boolean, so the zone is NOT drawn (`skip`): the caller warns, the panel says so.
 */
export function ceilingZoneHoleFit(zone: Pick<ResolvedCeilingZone, 'polygon' | 'holes' | 'planeKey'>, feed: CeilingHoleFeed): { holes: Vec2[][] } | { skip: true } {
  const plane = feed.get(zone.planeKey);
  if (!plane) return { holes: [] };
  const region = { outline: zone.polygon, holes: zone.holes };
  const rings: Vec2[][] = [...plane.innerHoles, ...plane.holes.map((h) => h.polygon)].map((r) => r.map(([x, z]) => [x, z] as Vec2));
  const inside: Vec2[][] = [];
  for (const ring of rings) {
    const n = ring.filter((p) => pointInRegion(p, region)).length;
    if (n === ring.length) inside.push(ring);
    else if (n > 0) return { skip: true };
    else if (zone.polygon.some((p) => pointInRegion(p, { outline: ring, holes: [] }))) return { skip: true };
  }
  return { holes: inside };
}

/**
 * LV-8e-3: the render of a design's finish-only CEILING zones (`designOf(room).ceilingZones`, disjoint by rule A1). A zone paints its finish on its
 * plane (flat ceiling or a ceiling area), seen from below, 3 mm under the plane. `material` is the shell's own surface material (texture, variant or
 * free colour, as the base ceiling), so a priced product shows as it will be built. The zones fade with the ceiling (`alpha`, the shell's ceiling
 * visibility) and never take a pointer (a click goes to the ceiling behind them, which keeps the selection of the whole ceiling).
 */
export function DesignCeilingZones({ zones, alpha, material, holeFeed }: { zones: readonly ResolvedCeilingZone[]; alpha: MutableRefObject<number>; material: (zone: ResolvedCeilingZone) => ReactNode; holeFeed: CeilingHoleFeed }) {
  const fitted = useMemo(() => {
    const out: { zone: ResolvedCeilingZone; geometry: BufferGeometry }[] = [];
    for (const zone of zones) {
      const fit = ceilingZoneHoleFit(zone, holeFeed);
      if ('skip' in fit) {
        console.warn(`[LV-8e] ceiling zone ${zone.zoneId} is not drawn: an opening of its ceiling plane (recess spot / stairwell) crosses its edge.`);
        continue;
      }
      out.push({ zone, geometry: designCeilingZoneGeometry(zone, fit.holes) });
    }
    return out;
  }, [zones, holeFeed]);
  const meshes = useRef<(Mesh | null)[]>([]);
  useFrame(() => {
    for (const mesh of meshes.current) {
      if (!mesh) continue;
      const m = mesh.material as Material & { opacity: number };
      mesh.visible = alpha.current > 0.02;
      m.transparent = true;
      m.opacity = alpha.current;
      m.depthWrite = alpha.current > 0.5;
    }
  });
  return (
    <group name="design-ceiling-zones">
      {fitted.map(({ zone, geometry }, index) => (
        <mesh
          key={zone.zoneId}
          ref={(mesh) => {
            meshes.current[index] = mesh;
          }}
          name={`design-ceiling-zone:${zone.zoneId}`}
          {...renderKeep()}
          geometry={geometry}
          raycast={() => null}
          renderOrder={index}
        >
          {material(zone)}
        </mesh>
      ))}
    </group>
  );
}
