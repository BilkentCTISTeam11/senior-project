import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useRef } from 'react';
import { Mesh, Vector3, type Camera, type Group, type Intersection, type Object3D, type OrthographicCamera, type Raycaster } from 'three';
import { interiorWallFaces, wallsOf, type WallSegment } from '@keyif/scene-engine';
import type { RoomDocument, RoomOpening, StructureOpening } from '@keyif/scene-schema';
import { DOT_PX, HIT_PX, metresPerPxAt } from '../areaEdit/areaEdit3d';
import { useEditorStore } from '../editor.store';
import { useRoomLength } from '../roomLength';
import { openingCardVisible, openingResize3dEnabled, useOpeningMove, type OpeningEdge } from '../openingMove';
import { resolveOpeningProduct } from '../openings';
import { renderExclude, renderTag } from '../render/renderTags';
import { DimensionLine } from './DimensionLine';
import { isFromAbove } from './openingDrag';
import { shellFade } from './shellFade';
import { useOpeningDrag } from './useOpeningDrag';

/** The colour of the area handles. */
const BLUE = '#2563eb';
/** Screen px from the opening's middle to a handle, at least: the middle 44 px stay free for moving it. */
export const MIN_REACH_PX = 2 * HIT_PX;
/** Under this many screen px per metre along its edge's way (a wall seen from its end) a handle would jump, so it is not shown. */
const MIN_PX_PER_METRE = 10;
/** The sine of the smallest angle to a wall from which the height of a point on it can still be read off the pointer. */
const MIN_FACING = 0.1;
/** Screen px between the opening and its size line. */
const LINE_GAP_PX = 18;
// `heightHandle` is the tag `handlePriority` reads: a handle takes the press before whatever stands in front of it.
const HANDLES_DATA = renderTag('exclude', { heightHandle: 'opening', editorInteraction: 'handle' }, 'handle');

const HANDLE_NAME = 'opening-handle-';

type Edge = { edge: OpeningEdge; at: Vector3 };

/** Where the opening's middle and its draggable edges are in the room. A handle stands on the wall, in an interior wall inside it. */
export function openingEdges(opening: RoomOpening | StructureOpening, wall: WallSegment, depth: number): { centre: Vector3; edges: Edge[] } {
  const { offset, width, height, sillHeight } = opening;
  const point = (along: number, y: number) =>
    new Vector3(
      wall.start[0] + wall.dir[0] * along - (wall.inwardNormal[0] * depth) / 2,
      y,
      wall.start[1] + wall.dir[1] * along - (wall.inwardNormal[1] * depth) / 2,
    );
  const [middle, level] = [offset + width / 2, sillHeight + height / 2];
  const edges: Edge[] = [
    { edge: 'left', at: point(offset, level) },
    { edge: 'right', at: point(offset + width, level) },
    { edge: 'top', at: point(middle, sillHeight + height) },
  ];
  // Only a window has a sill; a door stays on the floor.
  if (opening.type === 'WINDOW') edges.push({ edge: 'bottom', at: point(middle, sillHeight) });
  return { centre: point(middle, level), edges };
}

const [a, b, right, up, view] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()];

/**
 * Puts a handle at its edge, further out when that is nearer than `MIN_REACH_PX` to the middle on the screen. False when the edge cannot
 * be dragged from here (`out` is then the edge itself, or anywhere).
 */
function placeHandle(out: Vector3, { edge, at }: Edge, centre: Vector3, wall: WallSegment, camera: Camera, screen: { width: number; height: number }): boolean {
  if (edge === 'top' || edge === 'bottom') {
    // The way of the ray that will take it (`grabOpening` asks the same).
    if ((camera as OrthographicCamera).isOrthographicCamera) camera.getWorldDirection(view);
    else view.copy(at).sub(camera.position).normalize();
    if (isFromAbove(view.y)) return false;
    if (Math.abs(view.x * wall.inwardNormal[0] + view.z * wall.inwardNormal[1]) < MIN_FACING) return false;
  }
  a.copy(centre).project(camera);
  b.copy(at).project(camera);
  if (Math.abs(b.z) > 1) return false; // behind the camera
  const x = ((b.x - a.x) * screen.width) / 2;
  const y = ((b.y - a.y) * screen.height) / 2;
  const reach = Math.hypot(x, y);
  if (reach < MIN_PX_PER_METRE * at.distanceTo(centre)) return false;
  out.copy(at);
  if (reach >= MIN_REACH_PX) return true;
  const metres = ((MIN_REACH_PX - reach) / reach) * metresPerPxAt(camera, at, screen.height);
  right.setFromMatrixColumn(camera.matrixWorld, 0);
  up.setFromMatrixColumn(camera.matrixWorld, 1);
  out.addScaledVector(right, x * metres).addScaledVector(up, y * metres);
  return true;
}

export interface PlacedHandle {
  edge: OpeningEdge;
  at: Vector3;
  shown: boolean;
}

/**
 * Where every handle stands and which are shown. On a wall seen from the side the way up and the way along run nearly together on the
 * screen: a top or bottom handle that would stand inside the press area of a side one is not shown there.
 */
export function placeHandles(edges: Edge[], centre: Vector3, wall: WallSegment, camera: Camera, screen: { width: number; height: number }): PlacedHandle[] {
  const placed = edges.map((item) => {
    const at = item.at.clone();
    return { edge: item.edge, at, shown: placeHandle(at, item, centre, wall, camera, screen) };
  });
  const sides = placed.filter((p) => p.shown && (p.edge === 'left' || p.edge === 'right'));
  for (const p of placed) {
    if (!p.shown || p.edge === 'left' || p.edge === 'right') continue;
    a.copy(p.at).project(camera);
    p.shown = !sides.some((side) => {
      b.copy(side.at).project(camera);
      return Math.hypot(((b.x - a.x) * screen.width) / 2, ((b.y - a.y) * screen.height) / 2) < HIT_PX;
    });
  }
  return placed;
}

/** Screen px from the pointer's ray to the middle of a handle (its scale is metres per px). */
const pxFromRay = (raycaster: Raycaster, handle: Object3D) => raycaster.ray.distanceToPoint(handle.getWorldPosition(a)) / handle.scale.x;

/**
 * Two press areas may overlap: the nearer dot takes the press. three.js raycasts invisible meshes too, and a handle that is not shown must
 * not take it.
 */
export function raycastHandle(this: Mesh, raycaster: Raycaster, hits: Intersection[]) {
  const handle = this.parent;
  if (!handle?.visible) return;
  const mine = pxFromRay(raycaster, handle);
  if (handle.parent?.children.some((other) => other !== handle && other.visible && other.name.startsWith(HANDLE_NAME) && pxFromRay(raycaster, other) < mine)) return;
  Mesh.prototype.raycast.call(this, raycaster, hits);
}

/**
 * GENEL-14: the handles on the edges of the selected door/window, or of the unconfirmed one. The drag itself is `useOpeningDrag`. `room`
 * is the room as it is drawn, with the live size; `editable` is the viewport's one canvas gate (read-only, plan, walkthrough, inspect,
 * a wall pick, an AI request). Without the build flag there is nothing.
 */
export function OpeningResizeHandles({ room, editable }: { room: RoomDocument; editable: boolean }) {
  const presenting = useEditorStore((s) => s.presenting);
  return editable && !presenting && openingResize3dEnabled() ? <SelectedOpeningHandles room={room} /> : null;
}

function SelectedOpeningHandles({ room }: { room: RoomDocument }) {
  const id = useEditorStore((s) => (s.selectedShell?.kind === 'opening' ? s.selectedShell.id : s.draftOpeningId));
  const picking = useEditorStore((s) => s.surfacePick !== null);
  const opening = [...room.openings, ...(room.structureOpenings ?? [])].find((o) => o.id === id);
  // The product's size is the opening's size: its card locks the fields too.
  const fitted = useEditorStore((s) => Boolean(opening && s.scene && resolveOpeningProduct(s.scene, opening, s.products)));
  if (!opening || picking || fitted) return null;
  if ('structureId' in opening) {
    const host = room.structures?.find((s) => s.kind === 'WALL' && s.id === opening.structureId);
    return host ? <Handles key={opening.id} opening={opening} wall={interiorWallFaces(host)[0]} depth={host.depth} /> : null;
  }
  const wall = wallsOf(room.floorPolygon)[opening.wallIndex];
  return wall ? <Handles key={opening.id} opening={opening} wall={wall} depth={0} /> : null;
}

function Handles({ opening, wall, depth }: { opening: RoomOpening | StructureOpening; wall: WallSegment; depth: number }) {
  const drag = useOpeningDrag();
  const groups = useRef<Partial<Record<OpeningEdge, Group | null>>>({});
  const active = useOpeningMove((s) => (s.live?.id === opening.id ? (s.live.edge ?? null) : null));
  const busy = useOpeningMove((s) => s.request !== null || s.saving > 0);
  const { centre, edges } = openingEdges(opening, wall, depth);
  const wallIndex = 'wallIndex' in opening ? opening.wallIndex : null;
  useEffect(() => () => useOpeningMove.setState({ hoveredEdge: null }), []);

  useFrame(({ camera, gl }) => {
    const { clientWidth: width, clientHeight: height } = gl.domElement;
    if (!width || !height) return;
    // A wall the camera looks through takes no press, and neither do the handles of its doors and windows.
    const solid = wallIndex === null || (shellFade.walls[wallIndex] ?? 1) >= 0.5;
    for (const { edge, at, shown } of placeHandles(edges, centre, wall, camera, { width, height })) {
      const group = groups.current[edge];
      if (!group) continue;
      // The one in the hand stays, wherever it is dragged to; the others would be in the way of the numbers.
      group.visible = active ? active === edge : shown && solid;
      if (!group.visible) continue;
      group.position.copy(at);
      group.quaternion.copy(camera.quaternion);
      group.scale.setScalar(metresPerPxAt(camera, group.position, height));
    }
  });

  return (
    <group name={`opening-handles-${opening.id}`} userData={HANDLES_DATA}>
      {edges.map(({ edge, at }) => {
        const handlers = drag(opening, wall, edge);
        return (
          <group key={edge} name={`${HANDLE_NAME}${edge}`} ref={(el: Group | null) => void (groups.current[edge] = el)} position={at} visible={false} {...renderExclude('handle')}>
            <mesh
              name="opening-handle-hit"
              renderOrder={40}
              raycast={raycastHandle}
              {...handlers}
              onPointerDown={(event: ThreeEvent<PointerEvent>) => {
                handlers.onPointerDown(event);
                event.stopPropagation(); // also when no drag starts: the press was not meant for what stands behind
              }}
              onClick={(event: ThreeEvent<MouseEvent>) => event.stopPropagation()}
              onPointerOver={(event: ThreeEvent<PointerEvent>) => {
                event.stopPropagation();
                if (event.pointerType === 'mouse') useOpeningMove.setState({ hoveredEdge: edge });
              }}
              onPointerOut={() => useOpeningMove.setState((s) => (s.hoveredEdge === edge ? { hoveredEdge: null } : s))}
            >
              <circleGeometry args={[HIT_PX, 24]} />
              <meshBasicMaterial visible={false} />
            </mesh>
            <mesh renderOrder={41} raycast={() => null}>
              <circleGeometry args={[DOT_PX + 2, 20]} />
              <meshBasicMaterial color="#ffffff" depthTest={false} depthWrite={false} transparent toneMapped={false} opacity={busy ? 0.4 : 1} />
            </mesh>
            <mesh renderOrder={42} raycast={() => null}>
              <circleGeometry args={[DOT_PX, 20]} />
              <meshBasicMaterial color={BLUE} depthTest={false} depthWrite={false} transparent toneMapped={false} opacity={busy ? 0.4 : 1} />
            </mesh>
          </group>
        );
      })}
      {active && <LiveSize opening={opening} wall={wall} edge={active} centre={centre} edges={edges} />}
    </group>
  );
}

/** The width or height that is being dragged, next to the opening; only while its card does not show it. */
function LiveSize({ opening, wall, edge, centre, edges }: { opening: RoomOpening | StructureOpening; wall: WallSegment; edge: OpeningEdge; centre: Vector3; edges: Edge[] }) {
  const inCard = useEditorStore(openingCardVisible);
  const camera = useThree((s) => s.camera);
  const height = useThree((s) => s.size.height);
  const { text } = useRoomLength();
  if (inCard) return null;
  const gap = LINE_GAP_PX * metresPerPxAt(camera, centre, height);
  const at = (name: OpeningEdge) => edges.find((e) => e.edge === name)!.at;
  const [start, end] = [at('left'), at('right')];
  const top = opening.sillHeight + opening.height;
  if (edge === 'left' || edge === 'right')
    return <DimensionLine from={[start.x, top + gap, start.z]} to={[end.x, top + gap, end.z]} label={text(opening.width)} testId="opening-resize-size" />;
  // Beside the opening, where the finger does not cover it.
  const [x, z] = [start.x - wall.dir[0] * gap, start.z - wall.dir[1] * gap];
  const tickAxis: [number, number, number] = [wall.dir[0], 0, wall.dir[1]];
  return (
    <>
      <DimensionLine from={[x, opening.sillHeight, z]} to={[x, top, z]} tickAxis={tickAxis} label={text(opening.height)} testId="opening-resize-size" />
      {edge === 'bottom' && opening.sillHeight > 0 && (
        <DimensionLine from={[x, 0, z]} to={[x, opening.sillHeight, z]} tickAxis={tickAxis} label={text(opening.sillHeight)} testId="opening-resize-sill" />
      )}
    </>
  );
}
