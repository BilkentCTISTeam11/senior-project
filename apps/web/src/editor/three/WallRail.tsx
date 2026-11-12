import { useEffect, useMemo } from 'react';
import { type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, railHeight, type WallSegment } from '@keyif/scene-engine';
import { isLayeredRail, layeredWallRailGeometry } from './railLayerGeometry';

/**
 * 54-C / 57-D: a wall rail on its wall, a rod with round ends on two wall brackets at its effective height (`railHeight`), fading with
 * the wall (`userData.base`). A ceiling korniş is drawn by CeilingKornis and fades with the ceiling.
 */
export function WallRail(props: { rail: CurtainRail; wall: WallSegment; room: RoomDocument }) {
  // CV2-21b: two or three layers take the layered path; no layers or one layer keep the original meshes, unchanged.
  return isLayeredRail(props.rail) ? <LayeredWallRail {...props} /> : <SingleWallRail {...props} />;
}

const ROD_COLOR = '#3a3a3c';

/**
 * CV2-21b §4.1: a wall rail with 2-3 layers: one rod per layer on shared brackets, merged into two meshes (rods with finials and
 * cradles, brackets), so a rail costs at most two draw calls. The meshes keep the name prefixes (`rail-bracket`) and `userData.base`.
 */
function LayeredWallRail({ rail: r, wall, room }: { rail: CurtainRail; wall: WallSegment; room: RoomDocument }) {
  const rod = railHeight(r, room);
  const geometry = useMemo(() => layeredWallRailGeometry(r, wall, rod)!, [r, wall, rod]);
  useEffect(
    () => () => {
      geometry.rods.dispose();
      geometry.brackets.dispose();
    },
    [geometry],
  );
  return (
    <group name={`curtain-rail-${r.id}`} userData={{ railMount: 'WALL', layers: geometry.layers }}>
      <mesh name="rail-rods" geometry={geometry.rods} castShadow raycast={() => null}>
        <meshStandardMaterial color={ROD_COLOR} metalness={0.6} roughness={0.35} transparent userData={{ base: 1 }} />
      </mesh>
      <mesh name="rail-bracket" geometry={geometry.brackets} raycast={() => null}>
        <meshStandardMaterial color={ROD_COLOR} metalness={0.6} roughness={0.35} transparent userData={{ base: 1 }} />
      </mesh>
    </group>
  );
}

function SingleWallRail({ rail: r, wall, room }: { rail: CurtainRail; wall: WallSegment; room: RoomDocument }) {
  const along = r.offset + r.length / 2;
  const angle = Math.atan2(-wall.dir[1], wall.dir[0]);
  const rod = railHeight(r, room);
  const at = (a: number, out = CURTAIN_RAIL_STANDOFF): [number, number, number] => [
    wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * out,
    rod,
    wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * out,
  ];
  const inset = Math.min(0.1, r.length / 4);
  return (
    <group name={`curtain-rail-${r.id}`} userData={{ railMount: 'WALL' }}>
      <mesh position={at(along)} rotation={[0, angle, Math.PI / 2]} castShadow raycast={() => null}>
        <cylinderGeometry args={[0.012, 0.012, r.length, 12]} />
        <meshStandardMaterial color="#3a3a3c" metalness={0.6} roughness={0.35} transparent userData={{ base: 1 }} />
      </mesh>
      {[r.offset, r.offset + r.length].map((a) => (
        <mesh key={a} position={at(a)} raycast={() => null}>
          <sphereGeometry args={[0.022, 12, 8]} />
          <meshStandardMaterial color="#3a3a3c" metalness={0.6} roughness={0.35} transparent userData={{ base: 1 }} />
        </mesh>
      ))}
      {[r.offset + inset, r.offset + r.length - inset].map((a) => (
        <mesh key={`bracket-${a}`} name="rail-bracket" position={at(a, CURTAIN_RAIL_STANDOFF / 2)} rotation={[0, angle, 0]} raycast={() => null}>
          <boxGeometry args={[0.018, 0.03, CURTAIN_RAIL_STANDOFF]} />
          <meshStandardMaterial color="#3a3a3c" metalness={0.6} roughness={0.35} transparent userData={{ base: 1 }} />
        </mesh>
      ))}
    </group>
  );
}
