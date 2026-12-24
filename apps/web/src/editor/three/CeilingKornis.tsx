import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { type Group } from 'three';
import { type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { CURTAIN_RAIL_STANDOFF, ROD_DROP, railHeight, railMount, wallsOf, type WallSegment } from '@keyif/scene-engine';
import { applyItemFade, itemFadeAlpha } from './shellFade';
import { isLayeredRail, layeredKornisGeometry } from './railLayerGeometry';

/** The track's own height and depth (its top is flush with the ceiling). */
const TRACK_HEIGHT = 0.026;
const TRACK_DEPTH = 0.034;
/** The ceiling brackets that hold the track: a bit wider than it, thin, every ~1 m and at both ends. */
const BRACKET = { long: 0.05, tall: 0.008, deep: 0.05 };
const BRACKET_SPACING = 1;
const COLOR = '#d8d8d4';

/**
 * 57-D: ceiling-mounted korniş tracks. Each is a thin aluminium track flush under the local
 * ceiling, at the curtain rail standoff in front of its wall, held by small ceiling brackets. The
 * curtain hooks run in it, so its rod line (`railHeight`) is `ROD_DROP` under the ceiling. Like a
 * ceiling item (54-E) it fades with the ceiling, down to the ceiling-item ghost; it also fades with
 * its own wall, as its curtains do, so it never floats alone in front of a hidden wall (GENEL-19).
 */
export function CeilingKornis({ room, rails }: { room: RoomDocument; rails: readonly CurtainRail[] | undefined }) {
  const group = useRef<Group>(null);
  const faded = useRef(new Map<string, number>());
  const walls = useMemo(() => wallsOf(room.floorPolygon), [room.floorPolygon]);
  // The layout (ceiling sampling in `railHeight`) is recomputed only when the room or rails change.
  const kornis = useMemo(
    () =>
      (rails ?? [])
        .filter((r) => railMount(r) === 'CEILING' && walls[r.wallIndex])
        .map((r) => {
          const wall = walls[r.wallIndex]!;
          const count = Math.max(2, Math.round(r.length / BRACKET_SPACING) + 1);
          return {
            r,
            wall,
            top: railHeight(r, room) + ROD_DROP,
            angle: Math.atan2(-wall.dir[1], wall.dir[0]),
            brackets: Array.from({ length: count }, (_, i) => r.offset + 0.04 + ((r.length - 0.08) * i) / (count - 1)),
          };
        }),
    [rails, walls, room],
  );
  useFrame(() => {
    for (const { r } of kornis) {
      const g = group.current?.getObjectByName(`curtain-rail-${r.id}`) as Group | undefined;
      if (!g) continue;
      const alpha = Math.min(itemFadeAlpha({ anchor: 'CEILING' }), itemFadeAlpha({ anchor: 'WALL', wallIndex: r.wallIndex }));
      // Re-applied every frame while faded: a re-render resets declarative opacities (as PlacedItemMesh).
      if (alpha === 1 && (faded.current.get(r.id) ?? 1) === 1) continue;
      faded.current.set(r.id, alpha);
      // LV-8i: the render draws it although its wall hides it here. Tagged only once it fades: the legacy snapshot pins the resting userData.
      g.userData.render = 'keep';
      applyItemFade(g, alpha);
    }
  });
  if (kornis.length === 0) return null;
  return (
    <group ref={group}>
      {kornis.map(({ r, wall, top, angle, brackets }) => {
        const at = (a: number, y: number): [number, number, number] => [
          wall.start[0] + wall.dir[0] * a + wall.inwardNormal[0] * CURTAIN_RAIL_STANDOFF,
          y,
          wall.start[1] + wall.dir[1] * a + wall.inwardNormal[1] * CURTAIN_RAIL_STANDOFF,
        ];
        // CV2-21b: two or three layers take the layered path; no layers or one layer keep the original meshes below, unchanged.
        if (isLayeredRail(r)) return <LayeredKornis key={`kornis-${r.id}`} rail={r} wall={wall} top={top} />;
        return (
          <group key={`kornis-${r.id}`} name={`curtain-rail-${r.id}`} userData={{ railMount: 'CEILING' }}>
            <mesh
              name="kornis-track"
              position={at(r.offset + r.length / 2, top - BRACKET.tall - TRACK_HEIGHT / 2)}
              rotation={[0, angle, 0]}
              castShadow
              raycast={() => null}
            >
              <boxGeometry args={[r.length, TRACK_HEIGHT, TRACK_DEPTH]} />
              <meshStandardMaterial color={COLOR} metalness={0.5} roughness={0.4} />
            </mesh>
            {brackets.map((a) => (
              <mesh
                key={a}
                name="kornis-bracket"
                position={at(a, top - BRACKET.tall / 2)}
                rotation={[0, angle, 0]}
                castShadow
                raycast={() => null}
              >
                <boxGeometry args={[BRACKET.long, BRACKET.tall, BRACKET.deep]} />
                <meshStandardMaterial color={COLOR} metalness={0.5} roughness={0.4} />
              </mesh>
            ))}
          </group>
        );
      })}
    </group>
  );
}

/** CV2-21b §4.1: a ceiling korniş with 2-3 layers: one track per layer on shared deepened clips, merged into two meshes. */
function LayeredKornis({ rail: r, wall, top }: { rail: CurtainRail; wall: WallSegment; top: number }) {
  const geometry = useMemo(() => layeredKornisGeometry(r, wall, top)!, [r, wall, top]);
  useEffect(
    () => () => {
      geometry.rods.dispose();
      geometry.brackets.dispose();
    },
    [geometry],
  );
  return (
    <group name={`curtain-rail-${r.id}`} userData={{ railMount: 'CEILING', layers: geometry.layers }}>
      <mesh name="kornis-track" geometry={geometry.rods} castShadow raycast={() => null}>
        <meshStandardMaterial color={COLOR} metalness={0.5} roughness={0.4} />
      </mesh>
      <mesh name="kornis-bracket" geometry={geometry.brackets} castShadow raycast={() => null}>
        <meshStandardMaterial color={COLOR} metalness={0.5} roughness={0.4} />
      </mesh>
    </group>
  );
}
