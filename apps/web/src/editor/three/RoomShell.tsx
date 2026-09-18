import { useMemo } from 'react';
import { BufferAttribute, BufferGeometry, DoubleSide } from 'three';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { doorSwingPolygon, extrudeRoom, type MeshData, wallsOf } from '@keyif/scene-engine';
import { materialByKey } from '../materials';
import { useEditorStore } from '../editor.store';

function toGeometry(m: MeshData): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new BufferAttribute(m.normals, 3));
  g.setAttribute('uv', new BufferAttribute(m.uvs, 2));
  g.setIndex(new BufferAttribute(m.indices, 1));
  return g;
}

/**
 * Floor, walls and (optionally) ceiling from the frozen room document (FR-DSN-01).
 * Walls facing the camera are hidden in orbit/dollhouse modes so the interior stays visible.
 */
export function RoomShell({ room, scene, hideWalls }: { room: RoomDocument; scene: SceneDocument; hideWalls: Set<number> }) {
  const geometry = useMemo(() => extrudeRoom(room), [room]);
  const floorGeo = useMemo(() => toGeometry(geometry.floor), [geometry]);
  const wallGeos = useMemo(() => geometry.walls.map((w) => ({ index: w.wallIndex, geo: toGeometry(w) })), [geometry]);
  const floor = materialByKey(scene.floor.key);
  const openings = useMemo(() => wallsOf(room.floorPolygon), [room]);
  const cameraMode = useEditorStore((s) => s.cameraMode);
  const select = useEditorStore((s) => s.select);

  return (
    <group>
      <mesh geometry={floorGeo} receiveShadow onPointerDown={(e) => { if (e.button === 0 && !e.altKey) select(null); }}>
        <meshStandardMaterial color={floor.color} roughness={floor.roughness} metalness={floor.metalness ?? 0} />
      </mesh>
      {wallGeos.map(({ index, geo }) => {
        const key = scene.walls.find((w) => w.wallIndex === index)?.material.key ?? scene.defaultWall.key;
        const mat = materialByKey(key);
        const hidden = hideWalls.has(index);
        return (
          <mesh key={index} geometry={geo} visible={!hidden} receiveShadow>
            <meshStandardMaterial color={mat.color} roughness={mat.roughness} side={DoubleSide} transparent={cameraMode === 'DOLLHOUSE'} opacity={cameraMode === 'DOLLHOUSE' ? 0.85 : 1} />
          </mesh>
        );
      })}
      {/* Openings drawn as overlays: door leaf + swing arc on the floor, window as a lighter panel. */}
      {room.openings.map((o) => {
        const wall = openings[o.wallIndex];
        if (!wall) return null;
        const cx = wall.start[0] + wall.dir[0] * (o.offset + o.width / 2) + wall.inwardNormal[0] * 0.012;
        const cz = wall.start[1] + wall.dir[1] * (o.offset + o.width / 2) + wall.inwardNormal[1] * 0.012;
        const angle = Math.atan2(-wall.dir[1], wall.dir[0]);
        const arc = o.type === 'DOOR' ? doorSwingPolygon(room.floorPolygon, o) : null;
        return (
          <group key={o.id}>
            <mesh position={[cx, o.sillHeight + o.height / 2, cz]} rotation={[0, angle, 0]}>
              <planeGeometry args={[o.width, o.height]} />
              <meshStandardMaterial color={o.type === 'WINDOW' ? '#cfe3f5' : '#c9b79c'} roughness={0.5} side={DoubleSide} transparent opacity={o.type === 'WINDOW' ? 0.8 : 1} />
            </mesh>
            {arc && <ArcOverlay points={arc} />}
          </group>
        );
      })}
    </group>
  );
}

function ArcOverlay({ points }: { points: [number, number][] }) {
  const geo = useMemo(() => {
    const g = new BufferGeometry();
    const pos: number[] = [];
    // Fan triangles from the hinge.
    for (let i = 1; i < points.length - 1; i++) {
      pos.push(points[0]![0], 0.004, points[0]![1], points[i]![0], 0.004, points[i]![1], points[i + 1]![0], 0.004, points[i + 1]![1]);
    }
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    return g;
  }, [points]);
  return (
    <mesh geometry={geo}>
      <meshBasicMaterial color="#c9643a" transparent opacity={0.18} side={DoubleSide} depthWrite={false} />
    </mesh>
  );
}
