import { useMemo } from 'react';
import { BufferGeometry, DoubleSide, Float32BufferAttribute } from 'three';
import { regionTriangles, type ResolvedFloorFinish } from '@keyif/scene-engine';
import { materialByKey } from '../materials';

/** Above the surface it paints (a podium top or the base floor), so the two never z-fight; polygon offset does the rest. */
export const DESIGN_FLOOR_ZONE_LIFT = 0.003;

/** The flat triangulated region (outline minus holes) of one floor finish, at its own height. Pure, upward normals. */
export function designFloorFinishGeometry(finish: Pick<ResolvedFloorFinish, 'polygon' | 'holes' | 'elevation'>): BufferGeometry {
  const y = finish.elevation + DESIGN_FLOOR_ZONE_LIFT;
  const positions: number[] = [];
  const normals: number[] = [];
  for (const triangle of regionTriangles({ outline: finish.polygon, holes: finish.holes }))
    for (const [x, z] of triangle) {
      positions.push(x, y, z);
      normals.push(0, 1, 0);
    }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  return geometry;
}

/**
 * LV-8 ADR-1 stage 1b: the read-only render of a design's floor finishes (`designOf(room).floorFinishes`, paint order = draw order, later
 * over earlier). A free colour (`colorHex`) wins over the key; a product finish renders its fallback `key` colour without its texture (not priced
 * yet either). Drawn over the base floor and over a designed rise's top; a SCANNED podium top covers a zone lying under it (limitation).
 */
export function DesignFloorZones({ finishes }: { finishes: readonly ResolvedFloorFinish[] }) {
  const geometries = useMemo(() => finishes.map(designFloorFinishGeometry), [finishes]);
  return (
    <group name="design-floor-zones">
      {finishes.map((finish, index) => (
        <mesh key={finish.zoneId} name={`design-floor-zone:${finish.zoneId}`} geometry={geometries[index]!} receiveShadow raycast={() => null} renderOrder={index}>
          <meshStandardMaterial
            color={finish.finish.colorHex ?? materialByKey(finish.finish.key).color}
            roughness={0.6}
            side={DoubleSide}
            polygonOffset
            polygonOffsetFactor={-1 - index}
            polygonOffsetUnits={-1 - index}
          />
        </mesh>
      ))}
    </group>
  );
}
