import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { Component, createContext, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef, type MutableRefObject, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DoubleSide, Plane, Raycaster, TOUCH, Vector2, Vector3, type BufferGeometry, type Object3D } from 'three';
import { bodyWallRects, cameraAzimuth, fadeStep, homeDollhouseRooms, mergeMeshData, homeDollhouseStairs, nestedPairs, roomWallRects, spaceVoids, WALL_GHOST_ALPHA, wallOccluders, wallsFacingOut, type DollhouseBounds, type DollhouseRoomGeometry, type DollhouseStair, type HomeContents, type MeshData, type SharedWallBody, type WallRect } from '@keyif/scene-engine';
import { Button } from '../components/ui/Button';
import { RendererInfoProbe, rendererOverlayEnabled } from '../editor/three/RendererInfoProbe';
import { toGeometry } from '../lib/meshGeometry';
import { throttle } from '../lib/throttle';
import { useMediaQuery } from '../lib/useMediaQuery';
import {
  clampTarget, easeInOut, FLY_MS, FOV, frameOf, HIGHLIGHT_HEX, highlightOf, isometricPosition, lerpFrame, pointerNdc, rayPlanePoint, stairMainShown, STAIR_DRAG_THRESHOLD, upperLevelShown, visibleRooms, visibleStairs,
  type CameraFrame, type DollhouseFrame, type HighlightSpaceIds, type LevelMode,
} from './dollhouseView';
import type { BoxSet } from './homeBoxMeshes';
import { useBoxSet } from './useBoxSet';
import type { HomeDetail } from './homes.api';
import { bodyStance, buildBodies, buildBodyBand, buildWallCaps, disposeBodyBand, indexWallLifts, NO_WALL_LIFTS, type BodyStance, type BodyBandVisual, type BodyVisual, type WallCapVisual, type WallLiftIndex } from './cutWalls';
import { floorCutRoomNames } from './floorCutNote';
import { sharedWallsOf } from './overviewHome';
import { lowWallHeight } from './overviewStage';
import { roomTone, TONE_HEX } from './roomTone';
import { exteriorLifts, LIFT_ID, liftedWallRects, liftRangePlanes, mergeWallLifts, nestedLowWalls, nestedTwinWalls, setGroupAlpha, wholeWallLifts } from './tallWalls';

/**
 * P3-3c: the saved home as a dollhouse (no ceilings, camera cut-away per room). Lazy-loaded by `HomeDetailPage`, so
 * three.js stays out of the rooms chunk. Imports nothing from `editor/three/*` except the dev-only `RendererInfoProbe` (a 20-line file that
 * needs only R3F and `embed/rendererStats`; P3-3e-3 S3 mounts it under `?perf=1` on the dev server).
 */
const WALL = '#dcdad5';
const STRUCTURE = '#c9c6bf';
const STAIR = '#bdb9b0';
const SELECTED = '#e0a86a';
const STEP = 1.25;
/** The camera azimuth is reported at most this often while the user orbits. */
export const AZIMUTH_THROTTLE_MS = 100;

export interface RoomGeos {
  floor: BufferGeometry;
  floorEdge: BufferGeometry;
  floorBottom: BufferGeometry;
  floorHoleSides: BufferGeometry | null;
  raisedTops: BufferGeometry[];
  raisedRisers: BufferGeometry[];
  /** LV-8c: the platform's caps on the walls' inner faces (floor colour, pushed back so the wall wins; empty without a raised area on a wall). */
  raisedWallCaps: BufferGeometry[];
  /**
   * LV-8c follow-up (`ceilingDetail`, the villa walk only): the room's dropped-ceiling and frame faces and thin slab tops merged into one geometry,
   * and the dropped ceilings' wall caps (on the wall's inner face: they need a polygon offset) into another; null when the room has none. The classic
   * views build rooms without `ceilingDetail` and never read these.
   */
  ceilingFaces: BufferGeometry | null;
  ceilingWallCaps: BufferGeometry | null;
  structures: { id: string; sides: BufferGeometry; top: BufferGeometry }[];
  /** Pieces that go with wall `wallIndex`: its faces, floor band and the corner halves it owns. */
  /** Floor slab bands under the walls: never hidden with a wall. */
  floorBands: { floor: BufferGeometry; sides: BufferGeometry[] }[];
  byWall: Map<number, BufferGeometry[]>;
  all: BufferGeometry[];
}

const filled = (m: MeshData) => m.indices.length > 0;

export function buildGeos(room: DollhouseRoomGeometry): RoomGeos {
  const all: BufferGeometry[] = [];
  const make = (m: MeshData) => {
    const g = toGeometry(m);
    all.push(g);
    return g;
  };
  const p = room.parts;
  const byWall = new Map<number, BufferGeometry[]>();
  const slot = (i: number) => {
    let s = byWall.get(i);
    if (!s) byWall.set(i, (s = []));
    return s;
  };
  for (const w of p.walls) {
    for (const m of [w, w.outer, w.cap, w.startCap, w.endCap, w.reveals]) if (filled(m)) slot(w.wallIndex).push(make(m));
  }
  const floorBands = [
    ...p.floorBands.map((b) => ({ mesh: b.mesh, sides: [b.side] })),
    ...p.corners.map((c) => ({ mesh: c.floor, sides: [c.floorPrevSide, c.floorNextSide] })),
  ]
    .filter((b) => filled(b.mesh))
    .map((b) => ({ floor: make(b.mesh), sides: b.sides.filter(filled).map(make) }));
  for (const c of p.corners) {
    if (filled(c.prev)) slot(c.prevWall).push(make(c.prev));
    if (filled(c.next)) slot(c.nextWall).push(make(c.next));
  }
  const merged = (list: readonly MeshData[]) => {
    const parts = list.filter(filled);
    return parts.length > 0 ? make(mergeMeshData(parts)) : null;
  };
  return {
    floor: make(p.floor),
    floorEdge: make(p.floorEdge),
    floorBottom: make(p.floorBottom),
    floorHoleSides: p.floorHoleSides && filled(p.floorHoleSides) ? make(p.floorHoleSides) : null,
    raisedTops: p.raisedTops.filter(filled).map(make),
    raisedRisers: p.raisedRisers.filter(filled).map(make),
    raisedWallCaps: (p.raisedWallCaps ?? []).filter(filled).map(make),
    ceilingFaces: merged([...(p.droppedCeilingTops ?? []), ...(p.droppedCeilingRisers ?? []), ...(p.ceilingFrameTops ?? []), ...(p.ceilingFrameRisers ?? []), ...(p.slabTops ?? [])]),
    ceilingWallCaps: merged(p.droppedCeilingWallCaps ?? []),
    structures: p.structures.map((s) => ({ id: s.id, sides: make(s.sides), top: make(s.top) })),
    floorBands,
    byWall,
    all,
  };
}

export type Registry = Map<string, Set<Object3D>>;

/** P3-6o: the box (home frame, metres) the wall fade keeps in view besides the orbit target: 4 points at mid height are sampled (`FADE_BOX_INSET`). */
export interface FadeBox { min: readonly [number, number, number]; max: readonly [number, number, number] }
/**
 * E31: the 4 samples of a focus box sit this share of the way from its centre to its corners. The box of a stair that is turned
 * against the home axes pokes through the walls BEHIND the stair at its corners; sampled there, those walls would open too.
 */
export const FADE_BOX_INSET = 0.5;

// Floor-type surfaces are pushed back a little so coincident slab faces do not z-fight.
/**
 * E22b: the classic 3D view cuts every visible room's walls at the same low height as the overview (a clip plane per room, keep
 * y <= cut) instead of hiding walls by camera angle. A room is given its plane through this context; the overview's `RoomMesh` has
 * none (its `look()` sets the clip planes itself), so its materials stay as they were.
 */
const ClipContext = createContext<readonly Plane[] | undefined>(undefined);
const Mat = ({ color, offset = false, clipPlanes }: { color: string; offset?: boolean; /** P3-6o: planes of this mesh instead of the room's (a nested low wall of a tall room, the ranged part of a lifted wall). */ clipPlanes?: readonly Plane[] }) => {
  const clip = useContext(ClipContext);
  const planes = clipPlanes ?? clip;
  return <meshStandardMaterial color={color} side={DoubleSide} polygonOffset={offset} polygonOffsetFactor={offset ? 1 : 0} polygonOffsetUnits={offset ? 1 : 0} {...(planes ? { clippingPlanes: planes as Plane[] } : {})} />;
};

/** E31 retest: the current fade opacity of a fade id (the scene's), so a group that registers under an id takes the state of that id. */
const FadeAlphaContext = createContext<((id: string) => number) | undefined>(undefined);

/** A group whose `visible` the scene toggles imperatively; registers itself under `id` (stable ref callback). */
function WallGroup({ id, name, registry, children }: { id: string; name: string; registry: MutableRefObject<Registry>; children: ReactNode }) {
  const node = useRef<Object3D | null>(null);
  const alphaOf = useContext(FadeAlphaContext);
  const placed = useRef(false);
  const ref = useCallback((next: Object3D | null) => {
    if (node.current) registry.current.get(id)?.delete(node.current);
    node.current = next;
    if (!next) return;
    const set = registry.current.get(id) ?? new Set<Object3D>();
    registry.current.set(id, set);
    set.add(next);
    // E31 retest: a group that moves to another id (a handrail whose host wall changes with the selection) must not keep the opacity or
    // the hidden meshes it had under the old one: it takes the state of the id it joins. A fresh group under an opaque id is already opaque.
    const alpha = alphaOf?.(id) ?? 1;
    if (alpha !== 1 || placed.current) setGroupAlpha(next, alpha);
    placed.current = true;
  }, [id, registry, alphaOf]);
  return <group ref={ref} name={name}>{children}</group>;
}

export const RoomMesh = memo(function RoomMesh({ room, geos, selected, highlight, onSelect, registry, clip, wallCut, lowWalls, liftRanges, wholeLifts }: {
  room: DollhouseRoomGeometry;
  geos: RoomGeos;
  selected: boolean;
  /** P3-6h: the stair's lower (blue) or upper (amber) room: a tinted floor and a coloured slab edge (not colour alone). */
  highlight: 'lower' | 'upper' | null;
  onSelect: (spaceId: string) => void;
  registry: MutableRefObject<Registry>;
  /** Classic 3D: the room's low-wall clip plane (none for a tall room). */
  clip?: readonly Plane[];
  /** P3-6o: a tall room's walls in `lowWalls` (nested inside a smaller tall room) keep this low cut. */
  wallCut?: readonly Plane[];
  lowWalls?: ReadonlySet<number>;
  /** P3-6o §2b: per wall of a cut room, the ranges where it stands full height: a second mesh per range, clipped from below and laterally. */
  liftRanges?: ReadonlyMap<number, readonly (readonly Plane[])[]>;
  /** E31: the walls lifted over their whole length: their upper meshes stay in the wall's group (the wall fades as one piece); a partly lifted wall's upper meshes get a group of their own. */
  wholeLifts?: ReadonlySet<number>;
}) {
  const floorColor = selected ? SELECTED : highlight ? HIGHLIGHT_HEX[highlight].floor : TONE_HEX[roomTone(room)];
  // Retest: the upper room's amber slab edge read as a red line on the floor under the walls: only the lower room keeps a coloured edge (the floor tint still marks both).
  const edgeColor = highlight === 'lower' ? HIGHLIGHT_HEX.lower.edge : WALL;
  const t = room.transform;
  // Wall groups are shown or hidden imperatively (`visible`) by the scene on camera change: no React render per frame.
  return (
    <ClipContext.Provider value={clip}>
    <group position={[t.x, t.y, t.z]} rotation={[0, t.rotationY, 0]}>
      <mesh name={`floor-${room.spaceId}`} geometry={geos.floor} onClick={(e) => { if (e.delta > 4) return; e.stopPropagation(); onSelect(room.spaceId); }}>
        <Mat color={floorColor} offset />
      </mesh>
      <mesh name={`slab-edge-${room.spaceId}`} geometry={geos.floorEdge}><Mat color={edgeColor} /></mesh>
      <mesh geometry={geos.floorBottom}><Mat color={WALL} /></mesh>
      {geos.floorHoleSides && <mesh name={`floor-hole-${room.spaceId}`} geometry={geos.floorHoleSides}><Mat color={floorColor} offset /></mesh>}
      {geos.raisedTops.map((g, i) => <mesh key={`rt${i}`} geometry={g}><Mat color={floorColor} offset /></mesh>)}
      {geos.raisedRisers.map((g, i) => <mesh key={`rr${i}`} geometry={g}><Mat color={WALL} /></mesh>)}
      {geos.raisedWallCaps.map((g, i) => <mesh key={`rc${i}`} name={`raised-cap-${room.spaceId}-${i}`} geometry={g} raycast={() => null}><Mat color={floorColor} offset /></mesh>)}
      {geos.structures.map((s) => (
        <group key={s.id}>
          <mesh geometry={s.sides}><Mat color={STRUCTURE} /></mesh>
          <mesh geometry={s.top}><Mat color={STRUCTURE} /></mesh>
        </group>
      ))}
      {geos.floorBands.map((b, i) => (
        <group key={`fb${i}`}>
          <mesh geometry={b.floor}><Mat color={floorColor} offset /></mesh>
          {b.sides.map((g, j) => <mesh key={j} geometry={g}><Mat color={WALL} /></mesh>)}
        </group>
      ))}
      {[...geos.byWall].map(([index, list]) => {
        const lifted = (liftRanges?.get(index) ?? []).map((planes, r) => list.map((geo, i) => <mesh key={`lift${r}-${i}`} name={`wall-lift-${room.spaceId}-${index}-${r}`} geometry={geo}><Mat color={WALL} clipPlanes={planes} /></mesh>));
        const whole = wholeLifts?.has(index) ?? false;
        return (
          <group key={index}>
            <WallGroup id={`${room.spaceId}:${index}`} name={`wall-${room.spaceId}-${index}`} registry={registry}>
              {list.map((geo, i) => <mesh key={i} geometry={geo}><Mat color={WALL} {...(lowWalls?.has(index) && wallCut ? { clipPlanes: wallCut } : {})} /></mesh>)}
              {whole && lifted}
            </WallGroup>
            {!whole && lifted.length > 0 && <WallGroup id={`${room.spaceId}:${index}${LIFT_ID}`} name={`lift-${room.spaceId}-${index}`} registry={registry}>{lifted}</WallGroup>}
          </group>
        );
      })}
    </group>
    </ClipContext.Provider>
  );
});

const NO_SPLIT_BODIES: ReadonlySet<string> = new Set();
const NO_TWINS: ReadonlyMap<string, string> = new Map();

/**
 * The fade id of the wall a handrail part is mounted on (the id its wall group is registered and faded under): a shared body, a tall
 * room's wall, a wall lifted over its whole length (the wall's own id) or the lifted part of a partly lifted wall. No host: no id (stays opaque).
 * E31 retest: `twins` maps a wall kept low as a nested duplicate to the wall that stands in its place; the rail follows that one.
 */
export function railFadeId(part: { spaceId?: string; wallIndex?: number; bodyId?: string }, tall: ReadonlySet<string>, wholeLifts: ReadonlyMap<string, ReadonlySet<number>>, splitBodies: ReadonlySet<string> = NO_SPLIT_BODIES, twins: ReadonlyMap<string, string> = NO_TWINS): string | null {
  // P3-6p: a split body fades by its upper part (the band never fades), so a rail on it joins the upper part's id.
  if (part.bodyId !== undefined) return splitBodies.has(part.bodyId) ? `body:${part.bodyId}${LIFT_ID}` : `body:${part.bodyId}`;
  if (part.spaceId === undefined || part.wallIndex === undefined) return null;
  // E31 retest: a wall kept low as the duplicate of another room's wall is not what stands there: the rail joins the standing (twin) wall.
  const twin = twins.get(`${part.spaceId}:${part.wallIndex}`);
  if (twin !== undefined) {
    const at = twin.lastIndexOf(':');
    return railFadeId({ spaceId: twin.slice(0, at), wallIndex: Number(twin.slice(at + 1)) }, tall, wholeLifts, splitBodies);
  }
  const base = `${part.spaceId}:${part.wallIndex}`;
  return tall.has(part.spaceId) || wholeLifts.get(part.spaceId)?.has(part.wallIndex) ? base : `${base}${LIFT_ID}`;
}

/** A stair as the dollhouse draws it: the optional `meshUpper` (the stairwell guard, split by the engine) is drawn only when the upper level shows. */
type DrawnStair = DollhouseStair & { meshUpper?: MeshData };
/** P3-6q S3: a gallery guard (the engine's `voidGuards`) as the dollhouse draws it: one mesh, shown while its level is. */
interface GuardGeo {
  key: string;
  levelId: string;
  geo: BufferGeometry;
}
interface StairGeos {
  main: BufferGeometry | null;
  upper: BufferGeometry | null;
  /** P3-6m: the wall handrails (with a wall behind them), drawn with the stair material. */
  rails: BufferGeometry | null;
  /** The wall handrails split by the wall they are mounted on (a rail fades with its wall); absent: `rails` as one piece. */
  railParts: { geo: BufferGeometry; spaceId?: string; wallIndex?: number; bodyId?: string }[];
}

/** P3-6h: the phases of a stair drag in 3B; `cancel` means the gesture was aborted (a second finger, the system): the stair keeps its last position. */
export type StairDragPhase = 'start' | 'move' | 'end' | 'cancel';
export type StairDragHandler = (point: [number, number], phase: StairDragPhase) => void;

/** The parts of a pointer event the stair drag reads (R3F's ThreeEvent and the DOM PointerEvent both have them). */
interface DragPointer { clientX: number; clientY: number; pointerId?: number; button?: number; stopPropagation?: () => void }

interface ZoomApi {
  zoom: (factor: number) => void;
  reset: () => void;
}

function Scene({ rooms, bodies, bodyVisuals, stances, bands, lifts, cuts, caps, tall, lowWalls, railTwins, liftRanges, wholeLifts, fadeRects, fadeExempt, fadeBoxes, stairs, stairGeos, voidGuards, boxes, geos, frame, viewAngle, bounds, selectedSpaceId, highlightSpaceIds, onSelect, onAzimuth, dragStairId, onStairDrag, reduced, apiRef }: {
  rooms: DollhouseRoomGeometry[];
  /** P3-3f: the shared wall bodies to draw (one mesh each); shown while either of the two walls they replace is. */
  bodies: SharedWallBody[];
  bodyVisuals: Map<string, BodyVisual>;
  /** P3-6p: how each body is drawn (one low piece, one whole piece, or a low band plus a full-height upper part) and the extra visuals of the split ones. */
  stances: ReadonlyMap<string, BodyStance>;
  bands: ReadonlyMap<string, BodyBandVisual>;
  /** P3-6m: the walls and shared bodies that stay full height behind a wall handrail. */
  lifts: WallLiftIndex;
  /** E22b: the low-wall clip plane and cut height (home frame) of each room. */
  cuts: Map<string, { y: number; plane: Plane }>;
  /** The solid cap laid on each cut room's walls. */
  caps: Map<string, WallCapVisual>;
  /** P3-6o: rooms standing full height (no cut, no cap; P3-6p: the stair rooms and the open room), the walls of a tall room that keep the cut, the lifted ranges of cut rooms. */
  tall: ReadonlySet<string>;
  lowWalls: ReadonlyMap<string, ReadonlySet<number>>;
  /** E31 retest: the low walls' standing twins (`nestedTwinWalls`): a wall handrail on a low wall fades with its twin. */
  railTwins: ReadonlyMap<string, string>;
  liftRanges: ReadonlyMap<string, ReadonlyMap<number, Plane[][]>>;
  /** E31: per cut room, the walls lifted over their whole length (they fade as one piece and have no cap). */
  wholeLifts: ReadonlyMap<string, ReadonlySet<number>>;
  /**
   * P3-6o: the walls and bodies that may fade (tall, uncut), and the focus boxes (the stairs at mid-rise: the editor's stair, or every
   * shown stair of the home page). E31: a room wall also fades while the camera sees its outer side (`wallsFacingOut`).
   */
  fadeRects: readonly WallRect[];
  /** P3-6p: ids of the open room's walls and bodies: they fade by the camera seeing their outer side only (no orbit-target rule). */
  fadeExempt: ReadonlySet<string>;
  fadeBoxes: readonly FadeBox[];
  stairs: { stair: DrawnStair; showMain: boolean; showUpper: boolean }[];
  stairGeos: Map<string, StairGeos>;
  /** P3-6q S3: the gallery guards of the shown levels: no fade, no pointer handlers (a guard is not a pick target). */
  voidGuards: GuardGeo[];
  /** P3-3e-3 S3: the furniture boxes of the chosen level (one instanced mesh per room): mounted beside the room mesh, never faded, clipped or picked. */
  boxes: BoxSet | null;
  geos: Map<string, RoomGeos>;
  frame: DollhouseFrame;
  viewAngle: number;
  bounds: DollhouseBounds | null;
  selectedSpaceId: string | null;
  highlightSpaceIds: HighlightSpaceIds | undefined;
  onSelect: (spaceId: string) => void;
  onAzimuth: ((azimuth: number) => void) | undefined;
  dragStairId: string | undefined;
  onStairDrag: StairDragHandler | undefined;
  reduced: boolean;
  apiRef: MutableRefObject<ZoomApi | null>;
}) {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const invalidate = useThree((s) => s.invalidate);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const registry = useRef<Registry>(new Map());
  const splitIds = useMemo(() => new Set([...stances].filter(([, st]) => st.mode === 'split').map(([id]) => id)), [stances]);
  const minDistance = frame.radius * 0.15;
  const maxDistance = frame.radius * 5;

  // The camera azimuth (camera-to-target direction on XZ) goes to the host throttled while orbiting, and at once when a frame or fly-to settles.
  const azimuthCallback = useRef(onAzimuth);
  const azimuthOut = useRef<ReturnType<typeof throttle<[number]>> | null>(null);
  useEffect(() => { azimuthCallback.current = onAzimuth; });
  // The throttle is created on first use (a child's effect can report before this component's effects run), keeps its timer across
  // renders, reads the latest callback when it sends, and is dropped on unmount.
  const azimuthThrottle = useCallback(() => {
    azimuthOut.current ??= throttle((azimuth: number) => azimuthCallback.current?.(azimuth), AZIMUTH_THROTTLE_MS);
    return azimuthOut.current;
  }, []);
  useEffect(() => () => { azimuthOut.current?.cancel(); azimuthOut.current = null; }, []);
  const currentAzimuth = useCallback(() => {
    const target = controls.current?.target;
    return cameraAzimuth(camera.position, target ?? { x: frame.target[0], z: frame.target[2] });
  }, [camera, frame]);
  const reportAzimuth = useCallback(() => { if (azimuthCallback.current) azimuthThrottle().call(currentAzimuth()); }, [azimuthThrottle, currentAzimuth]);
  const settleAzimuth = useCallback(() => { if (azimuthCallback.current) azimuthThrottle().flush(currentAzimuth()); }, [azimuthThrottle, currentAzimuth]);

  // P3-6o: walls that stand tall (no low cut) fade to a ghost while they stand between the camera and the focus (the orbit target and
  // the stairs' boxes). E31: and, like the room editor's cut-away, every room wall whose OUTER side the camera sees: from wherever the
  // user looks the walls in front open and the ones behind stay (with the handrails on them). Evaluated when the camera or target
  // moved (`applyVisibility`); a ramp runs by animation frame only while some alpha is on its way, invalidating the demand frame loop.
  const fade = useRef<{ alpha: Map<string, number>; target: Map<string, number>; raf: number | null; last: number | null; pose: number[] | null; facing: Set<string>; occ: Set<string> }>({ alpha: new Map(), target: new Map(), raf: null, last: null, pose: null, facing: new Set(), occ: new Set() });
  const fadeInputs = useRef({ fadeRects, fadeBoxes, fadeExempt });
  useLayoutEffect(() => { fadeInputs.current = { fadeRects, fadeBoxes, fadeExempt }; }, [fadeRects, fadeBoxes, fadeExempt]);
  const applyAlpha = useCallback((id: string, alpha: number) => {
    for (const g of registry.current.get(id) ?? []) setGroupAlpha(g, alpha);
  }, []);
  const alphaOf = useCallback((id: string) => fade.current.alpha.get(id) ?? 1, []);
  const rampRef = useRef<(now: number) => void>(() => {});
  const rampStep = useCallback((now: number) => {
    const f = fade.current;
    f.raf = null;
    // A frame without a usable timestamp counts as one 60 Hz frame, so the ramp always ends.
    const dt = f.last === null || !Number.isFinite(now) || !Number.isFinite(f.last) ? 1000 / 60 : Math.max(0, now - f.last);
    f.last = now;
    let moving = false;
    for (const [id, target] of f.target) {
      const cur = f.alpha.get(id) ?? 1;
      const next = fadeStep(cur, target, dt);
      if (next !== cur) { f.alpha.set(id, next); applyAlpha(id, next); }
      if (next === target) { if (target === 1) { f.alpha.delete(id); f.target.delete(id); } } else moving = true;
    }
    invalidate();
    if (moving) f.raf = requestAnimationFrame((t) => rampRef.current(t));
    else f.last = null;
  }, [applyAlpha, invalidate]);
  useEffect(() => { rampRef.current = rampStep; }, [rampStep]);
  const evaluateFade = useCallback((force = false) => {
    const { fadeRects: rects, fadeBoxes: boxes, fadeExempt: exempt } = fadeInputs.current;
    if (rects.length === 0) return;
    const t = controls.current?.target;
    const pose = [camera.position.x, camera.position.y, camera.position.z, t?.x ?? 0, t?.y ?? 0, t?.z ?? 0];
    const last = fade.current.pose;
    if (!force && last && pose.every((v, i) => Math.abs(v - last[i]!) < 1e-4)) return;
    fade.current.pose = pose;
    const eye: [number, number, number] = [camera.position.x, camera.position.y, camera.position.z];
    // 1. Anything between the camera and the orbit target (P3-6o), or within 0.3 m of the camera.
    // Hysteresis: a wall that was hidden at the last evaluation stays hidden a little longer (`previous`), so a camera sliding along the
    // edge of a wall does not flip it every few frames (each flip restarts a ramp: flicker while orbiting).
    const prevOcc = force || !last ? undefined : fade.current.occ;
    const hidden = wallOccluders({ camera: eye, focusPoints: t ? [[t.x, t.y, t.z]] : [], walls: rects, ...(exempt.size > 0 ? { segmentExempt: exempt } : {}), ...(prevOcc ? { previous: prevOcc } : {}) });
    const occ = new Set(hidden);
    // 2. E31: the room walls whose outer side the camera sees (the room editor's rule). The walls seen from the room side stay.
    const f = fade.current;
    f.facing = wallsFacingOut(eye, rects, f.facing);
    for (const id of f.facing) hidden.add(id);
    // 3. The stairs' boxes: only the shared bodies are tested against them (a body has no outer side, or, P3-6p, only on its open
    //    face; a room wall in front of a stair is already open by 2, and one behind it must stay, with the handrail on it).
    if (boxes.length > 0) {
      const bodies = rects.filter((r) => r.id.startsWith('body:'));
      const samples: [number, number, number][] = [];
      for (const box of boxes) {
        const y = (box.min[1] + box.max[1]) / 2;
        const cx = (box.min[0] + box.max[0]) / 2, cz = (box.min[2] + box.max[2]) / 2;
        const hx = ((box.max[0] - box.min[0]) / 2) * FADE_BOX_INSET, hz = ((box.max[2] - box.min[2]) / 2) * FADE_BOX_INSET;
        samples.push([cx - hx, y, cz - hz], [cx + hx, y, cz - hz], [cx + hx, y, cz + hz], [cx - hx, y, cz + hz]);
      }
      if (bodies.length > 0) for (const id of wallOccluders({ camera: eye, focusPoints: samples, walls: bodies, nearWall: 0, ...(prevOcc ? { previous: prevOcc } : {}) })) { hidden.add(id); occ.add(id); }
    }
    f.occ = occ;
    if (force || !last) {
      // A new set of walls (first frame, another level, a stair draft): they take their state at once, with no ramp from opaque.
      if (f.raf !== null) cancelAnimationFrame(f.raf);
      f.raf = null;
      f.last = null;
      f.target.clear();
      for (const id of new Set(rects.map((r) => r.id))) {
        const target = hidden.has(id) ? WALL_GHOST_ALPHA : 1;
        if ((f.alpha.get(id) ?? 1) !== target) applyAlpha(id, target);
        if (target === 1) f.alpha.delete(id);
        else f.alpha.set(id, target);
      }
      return;
    }
    for (const r of rects) {
      const target = hidden.has(r.id) ? WALL_GHOST_ALPHA : 1;
      if ((f.alpha.get(r.id) ?? 1) !== target || f.target.has(r.id)) f.target.set(r.id, target);
    }
    if (f.raf === null && [...f.target].some(([id, tg]) => (f.alpha.get(id) ?? 1) !== tg)) f.raf = requestAnimationFrame((t) => rampRef.current(t));
  }, [camera, applyAlpha]);
  const applyVisibility = useCallback(() => {
    evaluateFade();
    invalidate();
  }, [evaluateFade, invalidate]);
  const tween = useRef<number | null>(null);
  const cancelTween = useCallback(() => {
    if (tween.current !== null) cancelAnimationFrame(tween.current);
    tween.current = null;
  }, []);

  const reset = useCallback(() => {
    cancelTween();
    const [x, y, z] = isometricPosition(frame, viewAngle);
    camera.position.set(x, y, z);
    controls.current?.target.set(...frame.target);
    controls.current?.update();
    camera.lookAt(...frame.target);
    applyVisibility();
    settleAzimuth();
  }, [camera, frame, viewAngle, applyVisibility, cancelTween, settleAzimuth]);

  /** P3-6h: tween the camera and the orbit target to the new frame (400 ms, ease-in-out), starting from where they are now. */
  const flyTo = useCallback(() => {
    cancelTween();
    const target = controls.current?.target;
    const from: CameraFrame = {
      position: [camera.position.x, camera.position.y, camera.position.z],
      target: target ? [target.x, target.y, target.z] : frame.target,
    };
    const to: CameraFrame = { position: isometricPosition(frame, viewAngle), target: frame.target };
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / FLY_MS);
      const pose = lerpFrame(from, to, easeInOut(t));
      camera.position.set(...pose.position);
      controls.current?.target.set(...pose.target);
      controls.current?.update();
      camera.lookAt(...pose.target);
      applyVisibility();
      tween.current = t < 1 ? requestAnimationFrame(step) : null;
      if (t >= 1) settleAzimuth();
    };
    tween.current = requestAnimationFrame(step);
  }, [camera, frame, viewAngle, applyVisibility, cancelTween, settleAzimuth]);

  // Frame on mount (instant); when the shown levels or the focus change fly there, unless reduced motion asks for a jump.
  const mounted = useRef(false);
  useEffect(() => cancelTween, [cancelTween]);
  const frameKey = [...frame.target, frame.radius, viewAngle].map((n) => n.toFixed(3)).join('|');
  useLayoutEffect(() => {
    if (!mounted.current || reduced) reset();
    else flyTo();
    mounted.current = true;
  }, [frameKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { applyVisibility(); }, [applyVisibility]);

  // A new set of fading walls (another level, a stair draft, the tall set changed) or a moved focus box: back to opaque, then evaluated
  // afresh before the next frame is drawn (a layout effect, declared after the framing one so the camera is already in place): a wall
  // that is still in front does not flash opaque, and newly mounted wall meshes never show one opaque frame.
  // A body that changes stance (whole / split / low) remounts its groups, and the unmounted one can no longer be reached through the registry:
  // the shared material it leaves behind is put back to its base state directly, before the forced evaluation below ghosts it again if needed.
  const lastModes = useRef(new Map<string, string | undefined>());
  const stanceKey = bodies.map((b) => `${b.id}:${stances.get(b.id)?.mode ?? ''}`).join('|');
  useLayoutEffect(() => {
    const prev = lastModes.current;
    lastModes.current = new Map(bodies.map((b) => [b.id, stances.get(b.id)?.mode]));
    for (const v of bodyVisuals.values()) {
      const id = v.body.id;
      if (!prev.has(id) || prev.get(id) === lastModes.current.get(id)) continue;
      const base = (v.mat.userData as { fadeBase?: { opacity: number; transparent: boolean; depthWrite: boolean } }).fadeBase;
      if (!base) continue;
      v.mat.opacity = base.opacity;
      if (v.mat.transparent !== base.transparent) { v.mat.transparent = base.transparent; v.mat.needsUpdate = true; }
      v.mat.depthWrite = base.depthWrite;
    }
  }, [stanceKey, bodyVisuals]); // eslint-disable-line react-hooks/exhaustive-deps
  const boxKey = fadeBoxes.map((b) => `${b.min.join()}|${b.max.join()}`).join(';');
  useLayoutEffect(() => {
    const f = fade.current;
    evaluateFade(true);
    return () => {
      if (f.raf !== null) cancelAnimationFrame(f.raf);
      f.raf = null;
      f.last = null;
      f.pose = null;
      f.facing = new Set();
      f.occ = new Set();
      for (const id of f.alpha.keys()) applyAlpha(id, 1);
      f.alpha.clear();
      f.target.clear();
    };
  }, [fadeRects, boxKey, evaluateFade, applyAlpha]);

  // Pan stays near the home: the target is clamped to its box plus 1 m, and the camera moves by the same amount.
  const onChange = useCallback(() => {
    const target = controls.current?.target;
    if (target) {
      const [x, y, z] = clampTarget([target.x, target.y, target.z], bounds, 1);
      if (x !== target.x || y !== target.y || z !== target.z) {
        camera.position.set(camera.position.x + x - target.x, camera.position.y + y - target.y, camera.position.z + z - target.z);
        target.set(x, y, z);
      }
    }
    applyVisibility();
    reportAzimuth();
  }, [bounds, camera, applyVisibility, reportAzimuth]);

  useEffect(() => {
    apiRef.current = {
      reset,
      zoom: (factor) => {
        const target = controls.current?.target;
        if (!target) return;
        const offset = camera.position.clone().sub(target);
        const distance = Math.min(maxDistance, Math.max(minDistance, offset.length() * factor));
        camera.position.copy(target).add(offset.setLength(distance));
        controls.current?.update();
        applyVisibility();
      },
    };
    return () => { apiRef.current = null; };
  }, [apiRef, reset, camera, applyVisibility, minDistance, maxDistance]);

  // P3-6h: drag the stair in 3B. A pointer down on the draft stair's mesh turns the orbit controls off for the gesture; the pointer is
  // raycast onto the horizontal plane at the stair's lower floor and the home x/z is reported (moves coalesced to one per animation
  // frame). A press that never moves 4 px is a tap: 'start' then 'end', no 'move'. A second finger cancels; the stair keeps its place.
  const dragCallback = useRef(onStairDrag);
  useEffect(() => { dragCallback.current = onStairDrag; });
  const raycaster = useMemo(() => new Raycaster(), []);
  const drag = useRef<{ pointerId: number | undefined; planeY: number; startClient: [number, number]; moved: boolean; last: [number, number]; pending: [number, number] | null; raf: number | null; stop: () => void } | null>(null);
  const planePoint = useCallback((clientX: number, clientY: number, planeY: number): [number, number] | null => {
    const rect = gl?.domElement?.getBoundingClientRect?.();
    const ndc = rect ? pointerNdc(rect, [clientX, clientY]) : null;
    if (!ndc) return null;
    camera.updateMatrixWorld();
    raycaster.setFromCamera(new Vector2(ndc[0], ndc[1]), camera);
    const { origin, direction } = raycaster.ray;
    return rayPlanePoint([origin.x, origin.y, origin.z], [direction.x, direction.y, direction.z], planeY);
  }, [gl, camera, raycaster]);
  const finishDrag = useCallback((phase: 'end' | 'cancel', at?: [number, number] | null) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.stop();
    if (d.raf !== null) cancelAnimationFrame(d.raf);
    if (controls.current) controls.current.enabled = true;
    // The move still waiting for its frame is delivered before the end, so the stair ends where the pointer did.
    const final = at ?? d.pending;
    if (final && d.moved) { d.last = final; dragCallback.current?.(final, 'move'); }
    dragCallback.current?.(d.last, phase);
  }, []);
  useEffect(() => () => finishDrag('cancel'), [finishDrag]);
  const beginDrag = useCallback((stair: DrawnStair, e: DragPointer) => {
    if (!dragCallback.current || e.button !== undefined && e.button !== 0) return;
    if (drag.current) { finishDrag('cancel'); return; }
    const start = planePoint(e.clientX, e.clientY, stair.lowerY);
    if (!start) return;
    e.stopPropagation?.();
    cancelTween();
    if (controls.current) controls.current.enabled = false;
    const same = (ev: PointerEvent) => ev.pointerId === undefined || drag.current?.pointerId === undefined || ev.pointerId === drag.current.pointerId;
    const onMove = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || !same(ev)) return;
      if (!d.moved) {
        if (Math.hypot(ev.clientX - d.startClient[0], ev.clientY - d.startClient[1]) < STAIR_DRAG_THRESHOLD) return;
        d.moved = true;
      }
      const p = planePoint(ev.clientX, ev.clientY, d.planeY);
      if (!p) return;
      d.pending = p;
      if (d.raf === null) {
        d.raf = requestAnimationFrame(() => {
          const cur = drag.current;
          if (!cur) return;
          cur.raf = null;
          const q = cur.pending;
          cur.pending = null;
          if (q) { cur.last = q; dragCallback.current?.(q, 'move'); }
        });
      }
    };
    const onUp = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d || !same(ev)) return;
      finishDrag('end', d.moved ? planePoint(ev.clientX, ev.clientY, d.planeY) : null);
    };
    const onCancel = (ev: PointerEvent) => { if (same(ev)) finishDrag('cancel'); };
    // Another pointer going down (a second finger) aborts the drag.
    const onOtherDown = (ev: PointerEvent) => { if (!same(ev)) finishDrag('cancel'); };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('pointerdown', onOtherDown);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('pointerdown', onOtherDown);
    drag.current = { pointerId: e.pointerId, planeY: stair.lowerY, startClient: [e.clientX, e.clientY], moved: false, last: start, pending: null, raf: null, stop };
    dragCallback.current(start, 'start');
  }, [planePoint, finishDrag, cancelTween]);

  return (
    <FadeAlphaContext.Provider value={alphaOf}>
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 10, 4]} intensity={1.6} />
      <directionalLight position={[-5, 6, -6]} intensity={0.6} />
      {/* Dev only (`?perf=1`): draw calls and triangles next to the PerfMeter fps (the editor's probe, CV3-02 section 10). */}
      {rendererOverlayEnabled(window.location.search) && <RendererInfoProbe />}
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan
        screenSpacePanning
        touches={{ ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }}
        enableDamping={!reduced}
        minPolarAngle={(10 * Math.PI) / 180}
        maxPolarAngle={(85 * Math.PI) / 180}
        minDistance={minDistance}
        maxDistance={maxDistance}
        onChange={onChange}
        onStart={cancelTween}
      />
      {rooms.map((room) => {
        const g = geos.get(room.spaceId);
        const cut = cuts.get(room.spaceId);
        const isTall = tall.has(room.spaceId);
        const low = lowWalls.get(room.spaceId);
        const ranges = isTall ? undefined : liftRanges.get(room.spaceId);
        const whole = isTall ? undefined : wholeLifts.get(room.spaceId);
        const cap = caps.get(room.spaceId);
        const boxMesh = boxes?.rooms.get(room.spaceId);
        return g ? (
          <group key={room.spaceId}>
            <RoomMesh room={room} geos={g} selected={room.spaceId === selectedSpaceId} highlight={highlightOf(room.spaceId, highlightSpaceIds)} onSelect={onSelect} registry={registry} {...(cut && !isTall ? { clip: [cut.plane] } : {})} {...(cut && isTall && low ? { wallCut: [cut.plane], lowWalls: low } : {})} {...(ranges ? { liftRanges: ranges } : {})} {...(whole ? { wholeLifts: whole } : {})} />
            {/* P3-3e-3 S3: the furniture boxes, full height, outside every WallGroup (never faded or clipped), no pointer handler, raycast off. */}
            {boxMesh && <primitive object={boxMesh.mesh} name={boxMesh.mesh.name} />}
            {cap && !isTall && (
              <group position={[room.transform.x, room.transform.y, room.transform.z]} rotation={[0, room.transform.rotationY, 0]}>
                <mesh name={`wall-cap-${room.spaceId}`} geometry={cap.geo} material={cap.mat} position={[0, lowWallHeight(room.height), 0]} />
              </group>
            )}
          </group>
        ) : null;
      })}
      {bodies.map((body) => {
        const v = bodyVisuals.get(body.id);
        if (!v?.geo) return null;
        const stance = stances.get(body.id);
        const band = stance?.mode === 'split' ? bands.get(body.id) : undefined;
        if (stance?.mode === 'split' && band && stance.cutY !== undefined) {
          // P3-6p: a body next to an open room. The low band (the neighbour's continuous low wall with its cap) never fades; the
          // upper part is its own group and fades with the camera on the neighbour's side.
          return (
            <Fragment key={body.id}>
              <WallGroup id={`body:${body.id}`} name={`shared-wall-${body.id}`} registry={registry}>
                <mesh geometry={v.geo} material={band.band} />
                {band.cap && <mesh name={`shared-cap-${body.id}`} geometry={band.cap.geo} material={band.cap.mat} position={[0, stance.cutY, 0]} />}
              </WallGroup>
              <WallGroup id={`body:${body.id}${LIFT_ID}`} name={`shared-lift-${body.id}`} registry={registry}>
                <mesh geometry={v.geo} material={band.upper} />
              </WallGroup>
            </Fragment>
          );
        }
        const cutY = stance?.mode === 'low' ? stance.cutY : undefined;
        return (
          <WallGroup key={body.id} id={`body:${body.id}`} name={`shared-wall-${body.id}`} registry={registry}>
            <mesh geometry={v.geo} material={v.mat} />
            {v.cap && cutY !== undefined && cutY < body.yMax - 1e-3 && !lifts.bodies.has(body.id) && <mesh name={`shared-cap-${body.id}`} geometry={v.cap.geo} material={v.cap.mat} position={[0, cutY, 0]} />}
          </WallGroup>
        );
      })}
      {stairs.map(({ stair, showMain, showUpper }) => {
        const g = stairGeos.get(stair.connectionId);
        if (!g) return null;
        return (
          <group key={stair.connectionId} {...(onStairDrag && stair.connectionId === dragStairId ? { onPointerDown: (e: DragPointer) => beginDrag(stair, e) } : {})}>
            {showMain && g.main && <mesh name={`stair-${stair.connectionId}`} geometry={g.main}><Mat color={STAIR} offset /></mesh>}
            {showUpper && g.upper && <mesh name={`stair-upper-${stair.connectionId}`} geometry={g.upper}><Mat color={STAIR} offset /></mesh>}
            {showMain && g.rails && <mesh name={`stair-wall-rail-${stair.connectionId}`} geometry={g.rails}><Mat color={STAIR} offset /></mesh>}
            {/* A wall handrail (rail and brackets) fades with the wall it is mounted on: it joins that wall's fade id (same value, same ramp). */}
            {showMain && g.railParts.map((part, i) => {
              const mesh = <mesh name={`stair-wall-rail-${stair.connectionId}${g.railParts.length > 1 ? `-${i}` : ''}`} geometry={part.geo}><Mat color={STAIR} offset /></mesh>;
              const id = railFadeId(part, tall, wholeLifts, splitIds, railTwins);
              return id ? <WallGroup key={i} id={id} name={`rail-host-${stair.connectionId}-${i}`} registry={registry}>{mesh}</WallGroup> : <group key={i}>{mesh}</group>;
            })}
          </group>
        );
      })}
      {voidGuards.map((g) => <mesh key={g.key} name={`void-guard-${g.key}`} geometry={g.geo}><Mat color={STAIR} offset /></mesh>)}
    </FadeAlphaContext.Provider>
  );
}

export class WebglBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export interface HomeDollhouseProps {
  home: HomeDetail;
  /** The selected level: it and the levels below it are drawn. */
  levelId: string;
  selectedSpaceId: string | null;
  onSelect: (spaceId: string) => void;
  /** Fill the parent's height (embed view) instead of the fixed page height. */
  fill?: boolean;
  /**
   * P3-6g R1: a draft home (same `updatedAt` as the saved one) is re-read only when `rev` changes: the stair meshes and the
   * floor cuts are rebuilt, the rooms are not. Bump `rev` on each (debounced) draft change.
   */
  draft?: { rev: number };
  /** P3-6g R2: the camera frame from stable inputs (home frame, metres); re-framed only when its values change or on reset. */
  focus?: { target: { x: number; y: number; z: number }; radius: number };
  /** P3-6h: `upTo` (default) draws the chosen level and those below; `only` draws exactly that level (and the stairs starting on it). */
  levelMode?: LevelMode;
  /** P3-6h: the stair's lower room (blue) and upper room (amber) are tinted, with a coloured slab edge. */
  highlightSpaceIds?: HighlightSpaceIds;
  /**
   * The camera azimuth in radians (the camera-to-target direction on the XZ plane, `atan2(dx, dz)`, see `screenAxes`): reported on
   * orbit changes (throttled to about 100 ms) and once after a frame or fly-to settles. The stair editor's arrows follow it.
   */
  onCameraAzimuth?: (azimuthRad: number) => void;
  /**
   * P3-6h: plan aligned to the walls (radians, `homeViewAngle`). The default camera keeps its 45 degree iso view but measures it from
   * the wall axes, so the home is seen corner-on whatever angle it was captured at. Default 0: measured from home x/z.
   */
  viewAngle?: number;
  /** P3-6h: connection id of the stair that can be dragged in 3B; needs `onStairDrag` and the stair drawn (its main part). */
  dragStairId?: string;
  /**
   * P3-6h: stair drag in 3B. A pointer down on the stair's mesh switches the orbit controls off until the gesture ends, so one finger
   * (or the mouse) on the stair moves it while one elsewhere still orbits. The point is the pointer's ray on the horizontal plane at
   * the stair's lower floor, home metres `[x, z]`: the RAW pointer position, like the plan drag (the caller keeps the grab offset).
   * 'start' on press, 'move' at most once per animation frame once the pointer moved 4 px, 'end' on release (a tap gives start and
   * end only), 'cancel' when the gesture is aborted (a second finger, the system).
   */
  onStairDrag?: StairDragHandler;
  /**
   * P3-6o: the stair editor's stair footprint box at mid-rise: walls between the camera and it fade (with the orbit target).
   * E31: without it every shown stair's own box is used (the home page), so a wall in front of a stair opens from any side.
   */
  fadeFocus?: FadeBox;
  /**
   * E31: `tall` draws the OUTER walls of the home (no room beyond them, `exteriorWallRanges`) at full height; they fade while the
   * camera sees their outer side, like the room editor's walls. The walls between rooms keep the low cut (E22b). Default `low`:
   * every wall of a room without a stair is cut low (the stair editor preview).
   */
  outerWalls?: 'tall' | 'low';
  /**
   * P3-6p: the selected room OPENS: its walls (outer and inner) stand at full height, have no cap and fade while the camera sees their
   * outer side (the room editor's rule); the shared walls between it and a neighbour stand tall above the neighbour's low cut, the
   * neighbour keeping its low wall. One room at a time; no selection (or a room that is not drawn) opens nothing. Default false:
   * the stair editor preview and other callers keep every non-stair room low.
   */
  openSelected?: boolean;
  /**
   * P3-3e-3 S3: the furniture boxes of the chosen level (`GET /homes/:id/contents`; only the web page's 3D tab and the phone's non-editor
   * 3D pass it, the stair editor does not). Drawn only for the rooms of `levelId` itself (the lower levels of `upTo` get none) and only when
   * `contents.levelId` is that level; `undefined` / `null` (not asked, loading, a 404): no boxes, nothing else changes.
   */
  contents?: HomeContents | null;
}

export default function HomeDollhouse({ home, levelId, selectedSpaceId, onSelect, fill = false, draft, focus, levelMode = 'upTo', highlightSpaceIds, onCameraAzimuth, viewAngle = 0, dragStairId, onStairDrag, fadeFocus, outerWalls = 'low', openSelected = false, contents }: HomeDollhouseProps) {
  const { t } = useTranslation();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [failed, setFailed] = useState(false);
  const api = useRef<ZoomApi | null>(null);
  // Rooms are extruded once per saved version of the home; stairs (and the floor cuts) again on each draft revision. A draft stair can
  // move the stair hall's inferred opening (P3-3f), which the hall is cut with: the shared walls are re-read on each revision (they
  // are cached on the connections) and the rooms are extruded again only when that opening actually differs (`hallKey`), so a
  // width change that leaves it alone keeps the memoised rooms (R3), while 3D follows a draft that moves it, like the plan.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shared = useMemo(() => sharedWallsOf(home), [home.updatedAt, draft?.rev]);
  const hallKey = JSON.stringify(shared?.inferred.map((o) => [o.connectionId, o.spaceId, o.wallIndex, o.u0, o.u1, o.y0, o.y1]) ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const roomsCtx = useMemo(() => homeDollhouseRooms(home, { sharedWalls: shared }), [home.updatedAt, hallKey]);
  const baseGeos = useMemo(() => new Map(roomsCtx.rooms.map((r) => [r.spaceId, buildGeos(r)])), [roomsCtx]);
  useEffect(() => () => { for (const g of baseGeos.values()) for (const geo of g.all) geo.dispose(); }, [baseGeos]);
  // The wall-mounted handrails come out as their own mesh (`wallHandrails`). Every wall here is cut low (E22b), so P3-6m leaves the wall
  // stretches behind a rail uncut (`wallLifts`: no clip plane, no cap over them) and draws only the rails that have a wall behind them.
  // The overview keeps its rule (rails outside only, walls cut).
  // P3-6q S3: the gallery voids are derived once and handed to the engine (the floor cuts and the guards read the same list). They read the
  // connections (the lower room of a stair makes no void), so they follow a stair draft: the same key as `dollhouse`.
  const voids = useMemo(() => {
    try {
      return spaceVoids(home).voids;
    } catch (error) { // like the overview and the plan: an engine throw leaves the floors uncut, it must not blank the 3D tab
      if (typeof console !== 'undefined') console.warn('[spaceVoids] no gallery void is drawn', error);
      return [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomsCtx, draft?.rev]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const dollhouse = useMemo(() => homeDollhouseStairs(home, roomsCtx, { separateWallHandrails: true, supportedWallHandrailsOnly: true, voids }), [roomsCtx, voids, draft?.rev]);
  const lifts = useMemo(() => (dollhouse.wallLifts ? indexWallLifts(dollhouse.wallLifts) : NO_WALL_LIFTS), [dollhouse]);
  // E31: the full-height stretches of the cut rooms' own walls: behind a wall handrail (P3-6m) and, with `outerWalls="tall"`, the outer
  // walls of the home (classified on every placed room, whatever levels are shown: a wall with a room beyond it is an inner wall).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const outer = useMemo(() => (outerWalls === 'tall' ? exteriorLifts(roomsCtx.rooms, nestedPairs(home)) : []), [roomsCtx, outerWalls]);
  const wallLifts = useMemo(() => mergeWallLifts([...(dollhouse.wallLifts ?? []), ...outer]), [dollhouse, outer]);
  // An uncut room keeps its base geometries; only a room whose floor the stair cuts gets (and later disposes) its own.
  const { geos, owned } = useMemo(() => {
    const base = new Map(roomsCtx.rooms.map((r) => [r, baseGeos.get(r.spaceId)!]));
    const own: RoomGeos[] = [];
    const map = new Map<string, RoomGeos>();
    for (const r of dollhouse.rooms) {
      let g = base.get(r);
      if (!g) { g = buildGeos(r); own.push(g); }
      map.set(r.spaceId, g);
    }
    return { geos: map, owned: own };
  }, [dollhouse, roomsCtx, baseGeos]);
  useEffect(() => () => { for (const g of owned) for (const geo of g.all) geo.dispose(); }, [owned]);
  const stairGeos = useMemo(() => {
    const map = new Map<string, StairGeos>();
    for (const s of dollhouse.stairs as DrawnStair[]) {
      const main = filled(s.mesh) ? toGeometry(s.mesh) : null;
      const upper = s.meshUpper && filled(s.meshUpper) ? toGeometry(s.meshUpper) : null;
      const parts = (s.wallHandrailParts ?? []).filter((p) => filled(p.mesh)).map((p) => ({ geo: toGeometry(p.mesh), ...(p.spaceId !== undefined && p.wallIndex !== undefined ? { spaceId: p.spaceId, wallIndex: p.wallIndex } : {}), ...(p.bodyId !== undefined ? { bodyId: p.bodyId } : {}) }));
      const rails = parts.length === 0 && s.wallHandrails && filled(s.wallHandrails) ? toGeometry(s.wallHandrails) : null;
      if (main || upper || rails || parts.length > 0) map.set(s.connectionId, { main, upper, rails, railParts: parts });
    }
    return map;
  }, [dollhouse]);
  const guardGeos = useMemo(
    () => (dollhouse.voidGuards ?? []).filter((g) => filled(g.mesh)).map((g): GuardGeo => ({ key: `${g.voidId}-${g.spaceId}`, levelId: g.levelId, geo: toGeometry(g.mesh) })),
    [dollhouse],
  );
  useEffect(() => () => { for (const g of guardGeos) g.geo.dispose(); }, [guardGeos]);
  useEffect(() => () => { for (const g of stairGeos.values()) { g.main?.dispose(); g.upper?.dispose(); g.rails?.dispose(); for (const p of g.railParts) p.geo.dispose(); } }, [stairGeos]);
  const shown = useMemo(() => visibleRooms(dollhouse.rooms, home.levels, levelId, levelMode), [dollhouse, home.levels, levelId, levelMode]);
  // P3-3e-3 S3: the furniture boxes of the chosen level only, built once per (rooms, contents): a selection, a camera move or a draft revision
  // that leaves both alone rebuilds no instance buffer.
  const boxSet = useBoxSet(roomsCtx, contents?.levelId === levelId ? contents : null);
  // P3-3f: a shared wall body is drawn once, while at least one of its two rooms is shown (the other room's wall skips its part).
  const shownBodies = useMemo(() => {
    const ids = new Set(shown.map((r) => r.spaceId));
    return (roomsCtx.sharedWalls?.bodies ?? []).filter((b) => ids.has(b.a.spaceId) || ids.has(b.b.spaceId));
  }, [roomsCtx, shown]);
  const shownStairs = useMemo(
    () => visibleStairs(dollhouse.stairs as DrawnStair[], home.levels, levelId, levelMode).map((stair) => ({ stair, showMain: stairMainShown(stair, home.levels, levelId, levelMode), showUpper: upperLevelShown(stair, home.levels, levelId, levelMode) })),
    [dollhouse, home.levels, levelId, levelMode],
  );
  // A gallery guard stands on its level's floor: drawn exactly when the stair's upper guard (`meshUpper`) would be for that level.
  const shownGuards = useMemo(
    () => guardGeos.filter((g) => upperLevelShown({ upperLevelId: g.levelId }, home.levels, levelId, levelMode)),
    [guardGeos, home.levels, levelId, levelMode],
  );
  // P3-6o: tall rooms: the rooms of a shown stair (home page: every stair of the shown levels; stair editor preview: the edited stair's lower and
  // upper room) stand full height: no low cut, no cap, and a body next to one is not cut. Everything else keeps the E22b low cut.
  const hlLower = highlightSpaceIds?.lower, hlUpper = highlightSpaceIds?.upper;
  const baseTall = useMemo(() => {
    const shownIds = new Set(shown.map((r) => r.spaceId));
    const ids = new Set<string>();
    if (hlLower || hlUpper) { if (hlLower) ids.add(hlLower); if (hlUpper) ids.add(hlUpper); }
    else {
      for (const { stair } of shownStairs) {
        const c = home.connections.find((x) => x.id === stair.connectionId);
        if (c) { ids.add(c.spaceAId); if (c.spaceBId) ids.add(c.spaceBId); }
      }
    }
    return new Set([...ids].filter((id) => shownIds.has(id)));
  }, [shown, shownStairs, home.connections, hlLower, hlUpper]);
  // P3-6p: the selected room opens. `baseTall` (the stairs' rooms) feeds the heavy memos (caps, body visuals); the open room only the cheap ones
  // (which clip plane a room gets, low walls, fade candidates, the split bodies), so a tap rebuilds no cap and no body geometry.
  const openRoom = openSelected && selectedSpaceId !== null && shown.some((r) => r.spaceId === selectedSpaceId) ? selectedSpaceId : null;
  const tall = useMemo(() => (openRoom === null || baseTall.has(openRoom) ? baseTall : new Set([...baseTall, openRoom])), [baseTall, openRoom]);
  // E22b: low walls. One clip plane per room (keep y <= floor + low-wall height), the cap laid on each cut, the shared bodies cut at the
  // taller of their two rooms' cuts (`bodyCutY`, as in the overview).
  const cuts = useMemo(() => new Map(dollhouse.rooms.map((r) => {
    const y = r.transform.y + lowWallHeight(r.height);
    return [r.spaceId, { y, plane: new Plane(new Vector3(0, -1, 0), y) }] as const;
  })), [dollhouse.rooms]);
  // E31: a wall lifted over its whole length has no low stretch left: it fades as one piece and takes its stretch (and corners) out
  // of the room's cap. A partly lifted wall keeps its low band with the cap along all of it (the lifted part above fades on its own),
  // so a faded stretch never leaves an open wall top or a cap over a ghost. The cap is pushed back a little in depth: under an
  // opaque lifted part it lies inside the wall and must lose against the wall faces along its edges.
  const wholeLifts = useMemo(() => {
    const out = new Map<string, Set<number>>();
    for (const room of dollhouse.rooms) {
      const whole = wholeWallLifts(room, wallLifts);
      if (whole.size > 0) out.set(room.spaceId, whole);
    }
    return out;
  }, [dollhouse.rooms, wallLifts]);
  const caps = useMemo(() => {
    const map = buildWallCaps(home, dollhouse.rooms, wallLifts.filter((l) => l.bodyId === undefined && wholeLifts.get(l.spaceId)?.has(l.wallIndex)), baseTall);
    for (const c of map.values()) { c.mat.polygonOffset = true; c.mat.polygonOffsetFactor = 1; c.mat.polygonOffsetUnits = 1; }
    return map;
  }, [home, dollhouse.rooms, wallLifts, wholeLifts, baseTall]);
  useEffect(() => () => { for (const c of caps.values()) { c.geo.dispose(); c.mat.dispose(); } }, [caps]);
  const bodyVisuals = useMemo(() => {
    return buildBodies(roomsCtx.sharedWalls?.bodies ?? []);
  }, [roomsCtx]);
  // P3-6o §2b: walls of a tall room that stay at the low cut (nested in a smaller tall room); full-height ranges of the lifted walls of CUT rooms.
  const { lowWalls, railTwins } = useMemo(() => {
    const out = new Map<string, Set<number>>();
    const twins = new Map<string, string>();
    // P3-6p: the open room's nested partners join the set: where the open room is the LARGER one of a nested pair its wall in the plane of
    // the smaller room's wall keeps the low cut (the smaller room's low wall carries it). A partner's own walls are cut anyway.
    const only = new Set(tall);
    if (openRoom !== null) {
      for (const p of nestedPairs(home)) {
        const other = p.aId === openRoom ? p.bId : p.bId === openRoom ? p.aId : null;
        if (other !== null && shown.some((r) => r.spaceId === other)) only.add(other);
      }
    }
    if (only.size < 2) return { lowWalls: out, railTwins: twins };
    const inPlay = shown.filter((r) => only.has(r.spaceId));
    const pairs = nestedPairs(home);
    const twinOf = nestedTwinWalls(inPlay, pairs, only);
    for (const id of nestedLowWalls(inPlay, pairs, only)) {
      const at = id.lastIndexOf(':');
      const space = id.slice(0, at);
      if (!tall.has(space)) continue;
      (out.get(space) ?? out.set(space, new Set()).get(space)!).add(Number(id.slice(at + 1)));
      const twin = twinOf.get(id);
      if (twin !== undefined) twins.set(id, twin);
    }
    return { lowWalls: out, railTwins: twins };
  }, [shown, tall, openRoom, home]);
  const liftRanges = useMemo(() => {
    const out = new Map<string, ReadonlyMap<number, Plane[][]>>();
    for (const room of dollhouse.rooms) {
      const cut = cuts.get(room.spaceId);
      if (!cut || baseTall.has(room.spaceId) || wallLifts.length === 0) continue;
      const ranges = liftRangePlanes(room, wallLifts, cut.y);
      if (ranges.size > 0) out.set(room.spaceId, ranges);
    }
    return out;
  }, [dollhouse, cuts, baseTall, wallLifts]);
  // P3-6p: how each shown body is drawn: next to a tall room (a stair room or the open one) it is split at the neighbour's cut into a low band
  // (never fades, keeps the neighbour's wall and cap) and a full-height upper part; between two cut rooms it is cut as before.
  const stances = useMemo(() => {
    const out = new Map<string, BodyStance>();
    for (const b of shownBodies) out.set(b.id, bodyStance(b, cuts, tall, openRoom, lifts.bodies.has(b.id)));
    return out;
  }, [shownBodies, cuts, tall, openRoom, lifts]);
  // The single-piece body material is clipped from the STANCE (a `low` body at its cut; a `whole` one not at all, so it never clips an open room's
  // wall with no cap while it fades). three re-links a program when the number of clip planes changes.
  useLayoutEffect(() => {
    for (const v of bodyVisuals.values()) {
      const st = stances.get(v.body.id);
      const cutY = st?.mode === 'low' ? st.cutY : undefined;
      v.mat.clippingPlanes = cutY !== undefined && cutY < v.body.yMax - 1e-3 ? [new Plane(new Vector3(0, -1, 0), cutY)] : null;
    }
  }, [bodyVisuals, stances]);
  const splitKey = shownBodies.flatMap((b) => { const st = stances.get(b.id); return st?.mode === 'split' ? [`${b.id}@${st.cutY!.toFixed(4)}`] : []; }).join('|');
  const bands = useMemo(() => {
    const out = new Map<string, BodyBandVisual>();
    for (const b of shownBodies) {
      const st = stances.get(b.id);
      if (st?.mode === 'split') out.set(b.id, buildBodyBand(b, st.cutY!));
    }
    return out;
    // Keyed by which bodies are split and at what cut: a tap that opens no body leaves the extras alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitKey, roomsCtx]);
  useEffect(() => () => { for (const v of bands.values()) disposeBodyBand(v); }, [bands]);
  // Fade candidates: tall walls (not the ones kept low), the lifted stretches of cut rooms' walls (E31) and bodies that are not cut
  // (a split body: its upper part only). A low band with a cap on it never fades (the cap is one mesh per room, and the band hides nothing).
  // An open body gets the normal of its open face (`bodyWallRects` inside), so it fades while the camera is on the neighbour's side.
  const fadeRects = useMemo(() => {
    const walls = roomWallRects(shown.filter((r) => tall.has(r.spaceId))).filter((w) => {
      const at = w.id.lastIndexOf(':');
      return !lowWalls.get(w.id.slice(0, at))?.has(Number(w.id.slice(at + 1)));
    });
    const lifted = shown.filter((r) => !tall.has(r.spaceId)).flatMap((r) => liftedWallRects(r, wallLifts, wholeLifts.get(r.spaceId)));
    const candidates: { id: string; polygon: SharedWallBody['polygon']; yMin: number; yMax: number }[] = [];
    const inside = new Map<string, 'a' | 'b'>();
    for (const b of shownBodies) {
      const st = stances.get(b.id);
      if (!st || st.mode === 'low') continue;
      const id = st.mode === 'split' ? `${b.id}${LIFT_ID}` : b.id;
      candidates.push({ id, polygon: b.polygon, yMin: st.mode === 'split' ? st.cutY! : b.yMin, yMax: b.yMax });
      if (st.inside) inside.set(id, st.inside);
    }
    return [...walls, ...lifted, ...bodyWallRects(candidates, inside)];
  }, [shown, shownBodies, tall, lowWalls, stances, wallLifts, wholeLifts]);
  // P3-6p: the open room's walls and the bodies it stands at fade only by the camera seeing their outer side (`wallOccluders` segmentExempt): an
  // orbit target beyond the wall you stand in front of must not hide it. The room's outer walls are not exempt (see below).
  const fadeExempt = useMemo(() => {
    const out = new Set<string>();
    if (openRoom === null) return out;
    // Its OUTER walls keep both rules like every other room's: the neighbours' coplanar outer walls do, and walls must fade together.
    const outerIds = new Set(outer.filter((l) => l.spaceId === openRoom && l.bodyId === undefined).map((l) => `${l.spaceId}:${l.wallIndex}`));
    for (const r of fadeRects) if (r.id.startsWith(`${openRoom}:`) && !outerIds.has(r.id)) out.add(r.id);
    for (const b of shownBodies) if (b.a.spaceId === openRoom || b.b.spaceId === openRoom) { out.add(`body:${b.id}`); out.add(`body:${b.id}${LIFT_ID}`); }
    return out;
  }, [openRoom, fadeRects, shownBodies, outer]);
  const fmin = fadeFocus?.min.join(), fmax = fadeFocus?.max.join();
  // The focus boxes: the editor's stair, else the box of every stair whose flight is shown (plan extent of its mesh, at mid-rise).
  const fadeBoxes = useMemo<FadeBox[]>(() => {
    if (fadeFocus) return [fadeFocus];
    const out: FadeBox[] = [];
    for (const { stair, showMain } of shownStairs) {
      if (!showMain) continue;
      const p = stair.mesh.positions;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i + 2 < p.length; i += 3) { x0 = Math.min(x0, p[i]!); x1 = Math.max(x1, p[i]!); z0 = Math.min(z0, p[i + 2]!); z1 = Math.max(z1, p[i + 2]!); }
      const y = (stair.lowerY + stair.upperY) / 2;
      if ([x0, x1, z0, z1, y].every(Number.isFinite)) out.push({ min: [x0, y, z0], max: [x1, y, z1] });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fmin, fmax, shownStairs]);
  useEffect(() => () => { for (const v of bodyVisuals.values()) { v.geo?.dispose(); v.mat.dispose(); v.cap?.geo.dispose(); v.cap?.mat.dispose(); } }, [bodyVisuals]);
  const fx = focus?.target.x, fy = focus?.target.y, fz = focus?.target.z, fr = focus?.radius;
  const frame = useMemo<DollhouseFrame>(
    () => (fx !== undefined && fy !== undefined && fz !== undefined && fr !== undefined ? { target: [fx, fy, fz], radius: fr } : frameOf(roomsCtx.bounds, shown)),
    // Rooms-only bounds: a stair draft never changes the frame.
    [roomsCtx, shown, fx, fy, fz, fr],
  );
  const onError = useCallback(() => setFailed(true), []);
  // The initial camera only: a later frame change is applied imperatively by the scene, and selection never moves it.
  const [initialCamera] = useState(() => ({ fov: FOV, near: 0.1, far: 500, position: isometricPosition(frame, viewAngle) }));

  if (failed) {
    return <div role="alert" data-testid="home-dollhouse-error" className="grid h-64 place-items-center rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-700">{t('homes.dollhouse.unavailable')}</div>;
  }
  if (dollhouse.rooms.length === 0) {
    return <p className="rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-500">{t('homes.dollhouse.empty')}</p>;
  }
  // Review: a floor cut that failed leaves the floor drawn closed where a gallery opening belongs; say which shown rooms (not in the editor's
  // stair draft, where the stair panel is the focus and the view is a working surface).
  const floorCutNames = draft ? '' : floorCutRoomNames(dollhouse.floorCutFailures, home.spaces, (s) => s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)), new Set(shown.map((r) => r.spaceId)));
  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col' : undefined}>
      <div
        role="group"
        aria-label={t('homes.dollhouse.label', { count: shown.length })}
        data-testid="home-dollhouse"
        className={fill ? 'min-h-0 flex-1 touch-none overflow-hidden bg-ink-50' : 'h-[28rem] touch-none overflow-hidden rounded-xl border border-ink-200 bg-ink-50 lg:h-[34rem]'}
      >
        <WebglBoundary onError={onError}>
          <Canvas
            frameloop="demand"
            dpr={[1, 1.5]}
            camera={initialCamera}
            onCreated={({ gl }) => { gl.localClippingEnabled = true; gl.domElement.addEventListener('webglcontextlost', onError, { once: true }); }}
          >
            <Scene rooms={shown} bodies={shownBodies} bodyVisuals={bodyVisuals} stances={stances} bands={bands} lifts={lifts} cuts={cuts} caps={caps} tall={tall} lowWalls={lowWalls} railTwins={railTwins} liftRanges={liftRanges} wholeLifts={wholeLifts} fadeRects={fadeRects} fadeExempt={fadeExempt} fadeBoxes={fadeBoxes} stairs={shownStairs} stairGeos={stairGeos} voidGuards={shownGuards} boxes={boxSet} geos={geos} frame={frame} viewAngle={viewAngle} bounds={roomsCtx.bounds} selectedSpaceId={selectedSpaceId} highlightSpaceIds={highlightSpaceIds} onSelect={onSelect} onAzimuth={onCameraAzimuth} dragStairId={dragStairId} onStairDrag={onStairDrag} reduced={reduced} apiRef={api} />
          </Canvas>
        </WebglBoundary>
      </div>
      {floorCutNames && <p data-testid="dollhouse-floor-cut-note" className={fill ? 'px-2 pt-2 text-xs text-ink-700' : 'mt-2 text-xs text-ink-700'}>{t('homes.overview.floorCutFailed', { names: floorCutNames })}</p>}
      <div className={fill ? 'flex gap-2 p-2' : 'mt-2 flex gap-2'}>
        <Button size="sm" variant="secondary" aria-label={t('homes.dollhouse.zoomIn')} onClick={() => api.current?.zoom(1 / STEP)}><Plus className="size-4" aria-hidden /></Button>
        <Button size="sm" variant="secondary" aria-label={t('homes.dollhouse.zoomOut')} onClick={() => api.current?.zoom(STEP)}><Minus className="size-4" aria-hidden /></Button>
        <Button size="sm" variant="secondary" aria-label={t('homes.dollhouse.reset')} onClick={() => api.current?.reset()}><RotateCcw className="size-4" aria-hidden /></Button>
      </div>
    </div>
  );
}
