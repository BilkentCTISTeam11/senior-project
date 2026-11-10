import { type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, railHeight, type WallSegment } from '@keyif/scene-engine';

/**
 * 54-C / 57-D: a wall rail on its wall, a rod with round ends on two wall brackets at its effective height (`railHeight`), fading with
 * the wall (`userData.base`). A ceiling korniş is drawn by CeilingKornis and fades with the ceiling.
 */
export function WallRail({ rail: r, wall, room }: { rail: CurtainRail; wall: WallSegment; room: RoomDocument }) {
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
