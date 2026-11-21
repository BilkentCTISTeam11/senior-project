import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { DoubleSide, MathUtils, MeshStandardMaterial, type BufferGeometry, type Camera, type Object3D, type PerspectiveCamera } from 'three';
import { homeWalkSpawn, newVisibleHold, walkLinkedLevels, walkVisibleSetHeld, type DollhouseRoomGeometry, type WalkVisibleSet, type HomeWalk, type WalkPose, type WalkSpawn } from '@keyif/scene-engine';
// Read-only imports from the editor team's walk modules: all three are store-free (checked: walkInput imports the engine and schema types only,
// walkLock nothing, WalkthroughControls lucide / i18n / walkInput). Moved to a neutral folder later (spec E5).
import { RendererInfoProbe, rendererOverlayEnabled } from '../editor/three/RendererInfoProbe';
import { clearWalkInput, resolveWalkInput, screenWalkInput, setWalkKey, subscribeWalkInput, walkKeys, type WalkDir } from '../editor/three/walkInput';
import type { BodyVisual } from './cutWalls';
import { FOV } from './dollhouseView';
import { RoomMesh, type Registry, type RoomGeos } from './HomeDollhouse';
import type { BoxSet } from './homeBoxMeshes';
import { damp, walkTick } from './walkTick';
import { walkArrival } from './walkFacing';

/**
 * P3-7 S11d: the walk mode of the home overview. It is mounted INSIDE the overview's own `<Canvas>` in place of the overview `Scene` (one WebGL
 * context; the geometry memos live in `HomeOverview`, so leaving only remounts `Scene`), and draws the level the walker stands on (plus both levels
 * of the stair while on it) at full wall height from the very builders the overview uses: the rooms (`RoomMesh`: their floors already carry the
 * stairwell and gallery-void cuts of `homeDollhouseStairs`), the shared wall bodies, the stair meshes with their rails and stairwell guards, and the
 * level's cap slab (`homeShellMeshes`: it has the upper level, taller rooms and the stairwells already subtracted, so it is the ceiling with its holes).
 * Everything it draws has materials of its own: the overview's materials (dimmed, clipped, faded by `look`) are never touched here.
 *
 * Forked from the editor's `WalkthroughRig` (store-bound, so not importable): the same keys, damping and drag-look, with the engine's `stepHomeWalk`
 * instead of the single-room polygon clamp, no pointer lock (drag-look only: Esc and Q leave), and a frame loop that asks for the next frame only
 * while something moves (`frameloop="demand"`).
 *
 * P3-7 S7 / S11e: portal culling. The rooms of the walker's level (and the levels a stair of it leads to) are MOUNTED once, but only the rooms
 * `walkVisibleSet` lists (the walker's own, the rooms seen through a door or opening, both ends of a stair while on it) are `visible`; the
 * decision runs every frame from the pose and the camera heading (microseconds), and touches `Object3D.visible` only when the set changed.
 * A room that drops out of the set stays drawn for a short grace (300 ms or 0.3 rad of turning: `walkVisibleSetHeld`) so the last slot does not
 * flicker; the frame loop asks for another frame while a grace runs. Geometry is never rebuilt. `?cull=0` switches the culling off (the whole mounted level is drawn, as before S7) for the A/B measurement
 * with `?perf=1`.
 */

export interface WalkVisualStair {
  id: string;
  lowerLevelId: string;
  upperLevelId: string;
  main: BufferGeometry | null;
  upper: BufferGeometry | null;
  rails: BufferGeometry | null;
}
export interface WalkShellPart {
  kind: 'cap' | 'facade' | 'outdoor';
  geo: BufferGeometry;
}
export interface WalkGuard {
  id: string;
  levelId: string;
  geo: BufferGeometry;
}
export interface WalkPoseInfo {
  spaceId: string | null;
  levelId: string | null;
  stairId: string | null;
}

export interface HomeWalkSceneProps {
  walk: HomeWalk;
  rooms: readonly DollhouseRoomGeometry[];
  geos: ReadonlyMap<string, RoomGeos>;
  bodies: ReadonlyMap<string, BodyVisual>;
  stairs: readonly WalkVisualStair[];
  guards: readonly WalkGuard[];
  shell: ReadonlyMap<string, readonly WalkShellPart[]>;
  boxes: BoxSet | null;
  /** Where to start: `at` (a room id, or the entrance) and a counter that is bumped to start again (a teleport to the same room, "Başa dön"). */
  start: { at: string | null; n: number };
  reduced: boolean;
  /** The overlay's root: the frame loop writes `data-pose` ("x,z") and `data-yaw` there without a React render. */
  poseEl: RefObject<HTMLElement | null>;
  /** Called when the room, level or stair the walker stands on changes (and on every start). */
  onPose: (info: WalkPoseInfo) => void;
  onExit: () => void;
}

const WALK_FOV = 70;
const TURN_SPEED = MathUtils.degToRad(100);
const PITCH_LIMIT = MathUtils.degToRad(75);
const DRAG_SPEED = 0.005;
const CAP = '#cfcbc3';
const FACADE = '#dcdad5';
const STAIR = '#bdb9b0';
const WALL = '#dcdad5';
/** Elements whose own keyboard handling wins over walking (the editor rig's guard). */
const KEY_OWNERS = 'input, select, textarea, [contenteditable="true"], [role="menu"]';

type Key = WalkDir | 'reset' | 'exit';
const KEYS: Record<string, Key> = {
  KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r',
  KeyZ: 'tl', KeyC: 'tr', ShiftLeft: 'run', ShiftRight: 'run', KeyR: 'reset', KeyQ: 'exit', Escape: 'exit',
};

const setFov = (camera: Camera, fov: number) => {
  const p = camera as PerspectiveCamera;
  if (!p.isPerspectiveCamera) return;
  p.fov = fov;
  p.updateProjectionMatrix();
};

/** The levels drawn for a pose: its own, and both ends of the stair while on one. */
export function walkLevelsOf(walk: HomeWalk, pose: Pick<WalkPose, 'levelId' | 'stairId'>): string[] {
  const ids = new Set<string>();
  if (pose.levelId) ids.add(pose.levelId);
  const stair = pose.stairId ? walk.stairs.find((s) => s.connectionId === pose.stairId) : undefined;
  if (stair) { ids.add(stair.lowerLevelId); ids.add(stair.upperLevelId); }
  return [...ids].sort();
}

/**
 * The levels MOUNTED for a pose: the walker's own, both ends of the stair while on one, the levels the stairs of the walker's level lead to
 * (so a stair in view can show the room at its other end without a remount), and the levels a two-level portal or a double-height void of it
 * opens onto (the room behind a step, the gallery above a tall room, the tall room below a gallery). What is drawn inside them is `walkVisibleSet`'s call.
 */
export function walkMountedLevels(walk: HomeWalk, pose: Pick<WalkPose, 'levelId' | 'stairId'>): string[] {
  const ids = new Set<string>(walkLevelsOf(walk, pose));
  if (pose.levelId) {
    for (const s of walk.stairs) {
      if (s.lowerLevelId === pose.levelId) ids.add(s.upperLevelId);
      else if (s.upperLevelId === pose.levelId) ids.add(s.lowerLevelId);
    }
    for (const id of walkLinkedLevels(walk, pose.levelId)) ids.add(id);
  }
  return [...ids].sort();
}

const cullingOn = (): boolean => typeof window === 'undefined' || new URLSearchParams(window.location.search).get('cull') !== '0';

export default function HomeWalkScene({ walk, rooms, geos, bodies, stairs, guards, shell, boxes, start, reduced, poseEl, onPose, onExit }: HomeWalkSceneProps) {
  const gl = useThree((s) => s.gl);
  const registry = useRef<Registry>(new Map()) as MutableRefObject<Registry>;
  const pose = useRef<WalkPose | null>(null);
  const velocity = useRef<[number, number]>([0, 0]);
  const last = useRef<string>('');
  const look = useRef<{ x: number; y: number; id: number } | null>(null);
  const cameraRef = useRef<Camera | null>(null);
  const invalidateRef = useRef<(() => void) | null>(null);
  const [levels, setLevels] = useState<string[]>([]);
  const live = useRef({ walk, start, reduced, onPose, onExit });
  // Portal culling: the objects whose `visible` follows the set (rooms, stairs, shared wall bodies, a level's shell) and the last set applied.
  const nodes = useRef({ rooms: new Map<string, Object3D>(), stairs: new Map<string, Object3D>(), bodies: new Map<string, { node: Object3D; a: string; b: string }>(), shells: new Map<string, Object3D>() });
  const appliedKey = useRef('');
  // A ref callback per object, memoised per id (see `makeTracker`): a new function on every render would make React detach and re-attach every node.
  // eslint-disable-next-line react-hooks/refs -- the callbacks only touch the refs when React attaches a node, never during render
  const [track] = useState(() => makeTracker(() => nodes.current, () => { appliedKey.current = ''; }));
  const hold = useRef(newVisibleHold());

  const mats = useMemo(() => {
    const m = (color: string, offset = false) => new MeshStandardMaterial({ color, side: DoubleSide, polygonOffset: offset, polygonOffsetFactor: offset ? 1 : 0, polygonOffsetUnits: offset ? 1 : 0 });
    return { cap: m(CAP), facade: m(FACADE), stair: m(STAIR, true), rail: m(STAIR, true), body: m(WALL), ceiling: m(CAP), ceilingCap: m(CAP, true) };
  }, []);
  useEffect(() => () => { for (const m of Object.values(mats)) m.dispose(); }, [mats]);

  const report = (p: WalkPose, force = false) => {
    const key = `${p.spaceId}|${p.levelId}|${p.stairId}`;
    if (!force && key === last.current) return;
    last.current = key;
    setLevels((prev) => {
      const next = walkMountedLevels(live.current.walk, p);
      return prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next;
    });
    live.current.onPose({ spaceId: p.spaceId, levelId: p.levelId, stairId: p.stairId });
  };
  const writePose = (p: WalkPose, yaw: number) => {
    const el = poseEl.current;
    if (!el) return;
    el.setAttribute('data-pose', `${p.x.toFixed(2)},${p.z.toFixed(2)}`);
    el.setAttribute('data-yaw', yaw.toFixed(3));
  };

  /** R1-R8 for the current pose and heading; `visible` is written only when the set changed (or `force`, after a mount). */
  const applyCulling = (cam: Camera, force = false): boolean => {
    const p = pose.current;
    if (!p) return false;
    let pending = false;
    const n = nodes.current;
    let set: WalkVisibleSet | null = null;
    let key = 'all';
    if (cullingOn()) {
      const persp = cam as PerspectiveCamera;
      const aspect = persp.isPerspectiveCamera && persp.aspect > 0 ? persp.aspect : 1;
      const half = Math.atan(Math.tan(MathUtils.degToRad(WALK_FOV) / 2) * aspect) + 0.2; // a margin: the room must be there before it is looked at
      const r = walkVisibleSetHeld(live.current.walk, p, { x: cam.position.x, z: cam.position.z, yaw: cam.rotation.y, halfAngle: MathUtils.clamp(half, 0.5, Math.PI / 2) }, hold.current, performance.now());
      set = r.set;
      pending = r.pending;
      key = `${set.full.join(',')}|${set.stairs.join(',')}`;
    }
    if (!force && key === appliedKey.current) return pending;
    appliedKey.current = key;
    const full = set ? new Set(set.full) : null;
    const levelsOn = set ? new Set(set.levels) : null;
    // eslint-disable-next-line react-hooks/immutability -- three.js nodes are mutated on purpose (the whole point of the culling pass)
    for (const [id, node] of n.rooms) node.visible = !full || full.has(id);
    for (const [id, node] of n.stairs) node.visible = !set || set.stairs.includes(id);
    for (const { node, a, b } of n.bodies.values()) node.visible = !full || full.has(a) || full.has(b);
    for (const [id, node] of n.shells) node.visible = !levelsOn || levelsOn.has(id);
    invalidateRef.current?.();
    return pending;
  };

  /** Puts the walker at the spawn of `at` (or the entrance), looking into the room. The camera is only touched here, in the frame loop and in a drag. */
  const spawn = (camera: Camera, at: string | null) => {
    const found = homeWalkSpawn(live.current.walk, at ? { spaceId: at } : {});
    if (!found) return;
    // A room asked for (a teleport, a link, "Başa dön"): face a stair foot / door / the longest line, not a corner. The entrance keeps the engine's look.
    const arrival = at && found.spaceId ? walkArrival(live.current.walk, found.spaceId, found) : null;
    const s: WalkSpawn = arrival ? { ...arrival.pose, look: arrival.look } : found;
    pose.current = s;
    velocity.current = [0, 0];
    camera.rotation.order = 'YXZ';
    camera.position.set(s.x, s.eye, s.z);
    // The camera looks down -Z at yaw 0; the yaw for a floor direction (lx, lz) is atan2(-lx, -lz).
    camera.rotation.set(0, Math.atan2(-s.look[0], -s.look[1]), 0);
    setFov(camera, WALK_FOV);
    writePose(s, camera.rotation.y);
    report(s, true);
    hold.current = newVisibleHold(); // a teleport: nothing of the old place is held
    applyCulling(camera, true);
    invalidateRef.current?.();
  };

  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  // The latest props and three handles for the event handlers and the frame loop (written after each render, never during it).
  useLayoutEffect(() => {
    live.current = { walk, start, reduced, onPose, onExit };
    cameraRef.current = camera;
    invalidateRef.current = invalidate;
  });

  useLayoutEffect(() => {
    spawn(camera, start.at);
  }, [camera, walk, start.at, start.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // A newly mounted level starts visible: bring it in line with the set (before the first paint of it).
  useLayoutEffect(() => {
    appliedKey.current = '';
    applyCulling(camera, true);
  }, [levels]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keys, held input from the joystick, focus loss: the same guards as the editor's tour.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const d = KEYS[e.code];
      if (!d || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.(KEY_OWNERS)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (d === 'exit') {
        if (e.repeat) return;
        e.preventDefault();
        live.current.onExit();
        return;
      }
      if (d === 'reset') {
        if (cameraRef.current) spawn(cameraRef.current, live.current.start.at);
      } else setWalkKey(d, true);
      e.preventDefault(); // arrows must not scroll the page
      invalidateRef.current?.();
    };
    const up = (e: KeyboardEvent) => {
      const d = KEYS[e.code];
      if (d && d !== 'reset' && d !== 'exit') setWalkKey(d, false);
    };
    const clear = () => clearWalkInput();
    const clearWhenHidden = () => { if (document.hidden) clearWalkInput(); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clearWhenHidden);
    // The joystick and the turn buttons change the shared input: a held one needs frames.
    const unsubscribe = subscribeWalkInput(() => invalidateRef.current?.());
    return () => {
      unsubscribe();
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clearWhenHidden);
      clearWalkInput(); // module singletons: a key held while the walk ends must not start the next one walking
      const c = cameraRef.current;
      if (c) {
        setFov(c, FOV);
        c.rotation.order = 'XYZ';
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Drag to look: a finger, or the mouse (button 0). No pointer lock (spec: optional); the cursor stays visible.
  useEffect(() => {
    const el = gl?.domElement;
    if (!el?.addEventListener) return;
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      look.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      try { el.setPointerCapture?.(e.pointerId); } catch { /* the pointer is already gone */ }
    };
    const move = (e: PointerEvent) => {
      const s = look.current, c = cameraRef.current;
      if (!s || s.id !== e.pointerId || !c) return;
      c.rotation.order = 'YXZ';
      c.rotation.y -= (e.clientX - s.x) * DRAG_SPEED;
      c.rotation.x = MathUtils.clamp(c.rotation.x - (e.clientY - s.y) * DRAG_SPEED, -PITCH_LIMIT, PITCH_LIMIT);
      s.x = e.clientX;
      s.y = e.clientY;
      if (pose.current) writePose(pose.current, c.rotation.y);
      invalidateRef.current?.();
    };
    const up = (e: PointerEvent) => {
      if (look.current?.id !== e.pointerId) return;
      look.current = null;
      try { el.releasePointerCapture?.(e.pointerId); } catch { /* not captured */ }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [gl]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(({ camera: cam, invalidate: again }, rawDelta) => {
    cameraRef.current = cam;
    const p = pose.current;
    if (!p) return;
    const delta = Math.min(rawDelta, 0.1);
    const input = resolveWalkInput(walkKeys, screenWalkInput);
    if (input.turn !== 0) cam.rotation.y += input.turn * TURN_SPEED * delta;
    const r = walkTick(live.current.walk, p, cam.rotation.y, input, velocity.current, delta);
    velocity.current = r.velocity;
    if (r.pose !== p) {
      pose.current = r.pose;
      cam.position.x = r.pose.x;
      cam.position.z = r.pose.z;
      report(r.pose);
    }
    // Reduced motion: no easing of the eye height either (stairs step it instantly).
    const eye = r.pose.eye;
    const y = live.current.reduced ? eye : damp(cam.position.y, eye, 15, delta);
    cam.position.y = Math.abs(y - eye) < 1e-3 ? eye : y;
    writePose(r.pose, cam.rotation.y);
    const graceRunning = applyCulling(cam);
    const held = input.forward !== 0 || input.strafe !== 0 || input.turn !== 0;
    if (r.moving || held || graceRunning || cam.position.y !== eye) again();
  });

  const levelRooms = (id: string) => rooms.filter((r) => r.levelId === id);
  const drawn = new Set(levels);
  return (
    <>
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 10, 4]} intensity={1.6} />
      <directionalLight position={[-5, 6, -6]} intensity={0.6} />
      {/* Dev only (`?perf=1`): draw calls and triangles next to the PerfMeter fps (the overview's probe is not mounted while walking). */}
      {rendererOverlayEnabled(window.location.search) && <RendererInfoProbe />}
      {levels.map((id) => (
        <group key={id} name={`walk-level-${id}`}>
          {levelRooms(id).map((room) => {
            const g = geos.get(room.spaceId);
            const box = boxes?.rooms.get(room.spaceId);
            return g ? (
              <group key={room.spaceId} name={`room-${room.spaceId}`} ref={track('rooms', room.spaceId)}>
                <RoomMesh room={room} geos={g} selected={false} highlight={null} onSelect={noop} registry={registry} />
                {box && <primitive object={box.mesh} name={box.mesh.name} />}
                {(g.ceilingFaces || g.ceilingWallCaps) && (
                  // LV-8c: dropped ceilings, the ceiling frame and thin slabs in the room's own frame, inside the culled room group (they follow its visibility).
                  <group name={`walk-ceiling-${room.spaceId}`} position={[room.transform.x, room.transform.y, room.transform.z]} rotation={[0, room.transform.rotationY, 0]}>
                    {g.ceilingFaces && <mesh name={`walk-ceiling-faces-${room.spaceId}`} geometry={g.ceilingFaces} material={mats.ceiling} raycast={noRaycast} />}
                    {g.ceilingWallCaps && <mesh name={`walk-ceiling-caps-${room.spaceId}`} geometry={g.ceilingWallCaps} material={mats.ceilingCap} raycast={noRaycast} />}
                  </group>
                )}
              </group>
            ) : null;
          })}
          <group name={`walk-shell-${id}`} ref={track('shells', id)}>
            {(shell.get(id) ?? []).map((part, i) => (
              <mesh key={i} name={`walk-${part.kind}-${id}`} geometry={part.geo} material={part.kind === 'facade' ? mats.facade : mats.cap} />
            ))}
            {guards.filter((g) => g.levelId === id).map((g) => (
              <mesh key={g.id} name={`void-guard-${g.id}`} geometry={g.geo} material={mats.stair} />
            ))}
          </group>
          {[...bodies.values()].filter((b) => b.body.levelId === id && b.geo).map((b) => (
            <mesh key={b.body.id} name={`shared-wall-${b.body.id}`} geometry={b.geo!} material={mats.body} ref={track('bodies', b.body.id, { a: b.body.a.spaceId, b: b.body.b.spaceId })} />
          ))}
        </group>
      ))}
      {stairs.map((s) => (
        <group key={s.id} name={`stair-${s.id}`} ref={track('stairs', s.id)}>
          {s.main && drawn.has(s.lowerLevelId) && <mesh name={`stair-main-${s.id}`} geometry={s.main} material={mats.stair} />}
          {s.rails && drawn.has(s.lowerLevelId) && <mesh name={`stair-rails-${s.id}`} geometry={s.rails} material={mats.rail} />}
          {s.upper && drawn.has(s.upperLevelId) && <mesh name={`stair-upper-${s.id}`} geometry={s.upper} material={mats.stair} />}
        </group>
      ))}
    </>
  );
}

const noop = () => {};
const noRaycast = () => null;

type CullNodes = { rooms: Map<string, Object3D>; stairs: Map<string, Object3D>; bodies: Map<string, { node: Object3D; a: string; b: string }>; shells: Map<string, Object3D> };

/**
 * Per-id ref callbacks for the culling pass, one function per (kind, id) for the life of the scene: React re-runs a ref whose function identity
 * changed (detach with null, attach again), which would restart the culling pass (`appliedKey = ''`) on every parent render. A callback registers
 * its node and drops it on unmount.
 */
function makeTracker(nodes: () => CullNodes, restart: () => void) {
  const cache = new Map<string, (node: Object3D | null) => void>();
  return <K extends keyof CullNodes>(kind: K, id: string, extra?: { a: string; b: string }) => {
    const key = `${kind}|${id}|${extra ? `${extra.a}|${extra.b}` : ''}`;
    let cb = cache.get(key);
    if (!cb) {
      cb = (node: Object3D | null) => {
        const map = nodes()[kind] as Map<string, unknown>;
        if (!node) { map.delete(id); return; }
        map.set(id, kind === 'bodies' ? { node, ...extra } : node);
        // Newly mounted: start in line with the last set applied (a level that mounts while the set is unchanged would otherwise show everything).
        restart();
      };
      cache.set(key, cb);
    }
    return cb;
  };
}
