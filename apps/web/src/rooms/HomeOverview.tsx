import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { MoreHorizontal } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef, type MutableRefObject, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { BufferAttribute, Color, Plane, SRGBColorSpace, TOUCH, Vector3, DoubleSide, MeshBasicMaterial, MeshStandardMaterial, type BufferGeometry, type Mesh, type Object3D, type PerspectiveCamera } from 'three';
import {
  bakeHomeLevels, homeDollhouseStairs, homeLevelGrounds, homePlan, homeShellMeshes, homeStairs, homeWalkLiftsFrom, isDollhouseDrawable, nestedPairs,
  type ColoredMeshData, type DollhouseRoomGeometry, type DollhouseRooms, type HomeContents, type MeshData, type SharedWallBody,
} from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import { Button } from '../components/ui/Button';
import { resolveNestedPick } from './nestedPick';
import { useMediaQuery } from '../lib/useMediaQuery';
import { clampTarget, easeInOut, FOV, roomWallVisibility, type CameraFrame } from './dollhouseView';
import { RendererInfoProbe, rendererOverlayEnabled } from '../editor/three/RendererInfoProbe';
import { buildGeos, RoomMesh, WebglBoundary, type Registry, type RoomGeos } from './HomeDollhouse';
import { floorCutRoomNames } from './floorCutNote';
import { exteriorSkinWanted, skinCovers, skinMaterials, useHomeSkin, type Skin } from './homeEnvelopeMeshes';
import { applySurroundings, SurroundingsLayer, useHomeSurroundings, type SurroundingsView } from './homeSurroundings';
import type { BoxSet } from './homeBoxMeshes';
import { useBoxSet } from './useBoxSet';
import type { HomeDetail } from './homes.api';
import { overviewRooms, overviewVoids } from './overviewHome';
import { labelSize, nestedLabelIds, offsetNestedLabels, pixelsPerMetre, scaleBar, visibleLabelIds, type LabelBox } from './overviewLabels';
import {
  contextBand, initialStage, lerpStageTarget, levelsByElevation, moveDuration, overviewHomeFrom, stageTarget, stageUp,
  type OrbitLimits, type OverviewHome, type OverviewStair, type OverviewState, type StageTarget,
} from './overviewStage';
import HomeWalkScene, { type WalkPoseInfo, type WalkShellPart } from './HomeWalkScene';
import { HomeWalkOverlay, type WalkLiftEntry, type WalkRoomEntry } from './HomeWalkOverlay';
import { homeWalkAvailability } from './homeWalkState';
import type { WalkRequest } from './homeWalkUrl';
import { bodyCutY, buildBodies, buildContextCaps, buildWallCaps, contextCapY, disposeContextCaps, EMPTY_CONTEXT_CAPS, plain, type BodyVisual, type ContextCaps, type WallCapVisual } from './cutWalls';

export { bodyCutY };

/**
 * P3-3e C6: the home overview (outside -> level -> room) as one three.js view. Controlled: `state` says where it is, a tap on a
 * level or room calls `onStateChange` and the parent decides (the page keeps the stage in the URL, the embed in component
 * state). The stage model (`overviewStage.ts`) says what every stage looks like; this file draws it and moves between stages with
 * one animation driver. Lazy-loaded by its parents so three.js stays out of the rooms chunk. Spec: P3-3e section 8.2.
 */
const BACKGROUND = '#f7f4ef'; // ink-50: the page behind the canvas; dimmed levels fade towards it.
const STAIR = '#bdb9b0';
const CAP = '#cfcbc3';
const FACADE = '#dcdad5';
const WINDOW = '#4b5a66';
const DOOR = '#2b3640';
const GROUND = '#e4e1d9';
/** A press that moved less than this many pixels is a tap (the dollhouse's floor pick uses the same). */
const TAP_DELTA = 4;
/** The click of a press that stopped a move is ignored when it comes within this many ms. */
const SETTLE_CLICK_MS = 300;
/** Exterior hover waits this long after the last camera change (orbit inertia). */
const HOVER_SETTLE_MS = 150;
const OPEN_ORBIT: OrbitLimits = { minPolar: 0, maxPolar: Math.PI, baseAzimuth: 0, minDistance: 0, maxDistance: Infinity };

export interface HomeOverviewProps {
  home: HomeDetail;
  state: OverviewState;
  onStateChange: (next: OverviewState) => void;
  /** Move focus to the navigation bar when the stage changes to the outside or a level (the page does; its room card takes the focus in the room stage). */
  focusNav?: boolean;
  /** When set, the room stage shows a small bar with **Tasarla** (the embed uses it; the web page draws its own card). */
  onDesign?: (spaceId: string) => void;
  /** The "..." button of that bar. */
  onMenu?: (spaceId: string) => void;
  /** Fill the parent's height (embed view) instead of the fixed page height. */
  fill?: boolean;
  /** `homeViewAngle`: the default view looks at the home corner-on. */
  viewAngle?: number;
  /**
   * P3-3e-3 S3: the furniture boxes of the chosen level (`useOverviewContents`: only the level and room stages ask the API). Drawn only
   * for a level this view draws room by room; `undefined` / `null` (not asked, loading, a 404): no boxes, nothing else changes.
   */
  contents?: HomeContents | null;
  /**
   * P3-9: the exterior settings the skin is drawn from. `undefined` (the default): the home's own saved `exterior`; `null`: none (the derived
   * defaults), even if the home has some; an object: that one (the home page passes its unsaved draft, so a change shows live).
   */
  exterior?: HomeExterior | null;
  /** P3-9: ask the engine for the LOW exterior detail (the phone embed does); touch devices get it anyway. */
  lowDetail?: boolean;
  /** P3-9: draw the exterior skin at the outside stage. Default: the `?exterior=1` flag of the page address (spec S6); off = the closing shell exactly as before. */
  skin?: boolean;
  /**
   * P3-7 S11d: the walk (`?walk=1&at=`, parsed by the page). Set = walk inside this very canvas (only when the home is a villa with a valid spawn;
   * otherwise ignored). `at` = the room to start in, null = the entrance. Absent / null = the overview.
   */
  walk?: WalkRequest | null;
  /**
   * Asks the page to enter (`{ at }`), teleport (`{ at }` while walking) or leave (`null`, with the stage to land on: the room the walker stood in).
   * Without it there is no "Gez" button.
   */
  onWalk?: (next: WalkRequest | null, exitTo?: OverviewState) => void;
}

// -- Geometry and materials -------------------------------------------------------------------------------------------------

type ClosingKind = 'cap' | 'facade' | 'window' | 'door';
interface LevelVisual {
  id: string;
  walls: BufferGeometry | null;
  slabs: BufferGeometry | null;
  closing: { kind: ClosingKind; geo: BufferGeometry }[];
  outdoor: BufferGeometry | null;
}
/**
 * E31: the ground under a chosen upper level: the plate (with a hole at each stairwell that arrives on the level) and the depth-only
 * plane around it. Both are built at the base ground height and raised to the level with the stage's `groundLift`.
 */
export interface LevelGroundVisual {
  plate: BufferGeometry;
  occluder: BufferGeometry;
}
interface Visuals {
  levels: Map<string, LevelVisual>;
  ground: BufferGeometry | null;
  levelGrounds: Map<string, LevelGroundVisual>;
  unplaced: number;
  all: BufferGeometry[];
}
type LevelMaterials = Record<'walls' | 'slabs' | ClosingKind, MeshStandardMaterial>;


/** The baked mesh with its vertex colours (sRGB hex values, as `HOME_BAKE_COLORS`) turned into the linear working space. */
function coloured(m: ColoredMeshData): BufferGeometry | null {
  const g = plain(m);
  if (!g) return null;
  const linear = new Float32Array(m.colors.length);
  const c = new Color();
  for (let i = 0; i + 2 < m.colors.length; i += 3) {
    c.setRGB(m.colors[i]!, m.colors[i + 1]!, m.colors[i + 2]!, SRGBColorSpace);
    linear[i] = c.r;
    linear[i + 1] = c.g;
    linear[i + 2] = c.b;
  }
  g.setAttribute('color', new BufferAttribute(linear, 3));
  return g;
}

function buildVisuals(home: HomeDetail, rooms: readonly DollhouseRoomGeometry[], bodies: readonly SharedWallBody[]): Visuals {
  const all: BufferGeometry[] = [];
  const keep = (g: BufferGeometry | null): BufferGeometry | null => {
    if (g) all.push(g);
    return g;
  };
  const levels = new Map<string, LevelVisual>();
  const visual = (id: string): LevelVisual => {
    let v = levels.get(id);
    if (!v) levels.set(id, (v = { id, walls: null, slabs: null, closing: [], outdoor: null }));
    return v;
  };
  for (const b of bakeHomeLevels(rooms, { bodies })) {
    const v = visual(b.levelId);
    v.walls = keep(coloured(b.walls));
    v.slabs = keep(coloured(b.slabs));
  }
  const shell = homeShellMeshes(home);
  for (const l of shell.levels) {
    const v = visual(l.levelId);
    const parts: [ClosingKind, MeshData][] = [['cap', l.cap], ['facade', l.gapSides], ['facade', l.topUps], ['window', l.windows], ['door', l.doors]];
    for (const [kind, mesh] of parts) {
      const geo = keep(plain(mesh));
      if (geo) v.closing.push({ kind, geo });
    }
    v.outdoor = keep(plain(l.outdoor));
  }
  const levelGrounds = new Map<string, LevelGroundVisual>();
  for (const g of homeLevelGrounds(home, shell)) {
    const plate = keep(plain(g.plate)), occluder = keep(plain(g.occluder));
    if (plate && occluder) levelGrounds.set(g.levelId, { plate, occluder });
  }
  return { levels, ground: keep(shell.ground ? plain(shell.ground) : null), levelGrounds, unplaced: shell.unplaced, all };
}

/** Opacity of a stair material (translucent only while it is not fully shown). */
function fade(m: MeshStandardMaterial, opacity: number): void {
  m.opacity = opacity;
  setTranslucent(m, opacity < 0.999);
}

const stairMaterial = (): MeshStandardMaterial => new MeshStandardMaterial({ color: STAIR, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });

function levelMaterials(): LevelMaterials {
  const make = (color: string, extra: { vertexColors?: boolean; offset?: boolean; noClip?: boolean } = {}) => {
    const m = new MeshStandardMaterial({
      color, side: DoubleSide, vertexColors: extra.vertexColors ?? false,
      polygonOffset: extra.offset ?? false, polygonOffsetFactor: extra.offset ? 1 : 0, polygonOffsetUnits: extra.offset ? 1 : 0,
    });
    if (extra.noClip) m.userData.noClip = true;
    return m;
  };
  // The closing parts (caps, gap faces, windows) sit above the level's own band: they are never clipped to it.
  return {
    walls: make('#ffffff', { vertexColors: true }),
    slabs: make('#ffffff', { vertexColors: true, offset: true }),
    cap: make(CAP, { noClip: true }),
    facade: make(FACADE, { noClip: true }),
    window: make(WINDOW, { noClip: true }),
    door: make(DOOR, { noClip: true }),
  };
}

// -- Looks: how a level's materials follow the stage target ------------------------------------------------------------------

export interface Look {
  dim: number;
  alpha: number;
  planes: Plane[] | null;
  order: number;
  /** 0..1: how much of the level's closing shell (cap, gap faces, windows, doors) is shown. */
  closing: number;
  /** 0..1: how much of the level's outdoor slab and parapet (balconies, terraces) is shown; absent = all. */
  outdoor?: number;
  /** Extra clip planes added to `planes` (the low-wall cut of a room); null or absent: none. */
  cut?: Plane | null;
  preview?: boolean;
  /**
   * 0..1: the stage's `contents` fraction (`StageTarget.contents`), carried only by the look of a room's furniture boxes. The boxes are
   * meshes with `userData.contents`: they answer to a look that carries this fraction (alpha times it; hidden at 0) and to no other, so the
   * room's own look (which reaches them through the group) never fights it.
   */
  contents?: number;
}

const combineDim = (a: number, b: number) => 1 - (1 - a) * (1 - b);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Switches a material between opaque and translucent. three compiles `#define OPAQUE` into the program of a material that is not
 * `transparent`, which makes the shader ignore `opacity`; so a change of the flag needs a recompile (`needsUpdate`). Nothing is
 * touched, and nothing recompiled, when the flag already has the wanted value (every frame of a fade calls this).
 */
export function setTranslucent(m: MeshStandardMaterial, translucent: boolean): void {
  if (m.transparent !== translucent) {
    m.transparent = translucent;
    m.needsUpdate = true;
  }
  m.depthWrite = !translucent;
}

/**
 * Applies a level's dim (colour towards the background, through the emissive term), alpha (a level sliding away: translucent,
 * no depth write, drawn in level order) and clip band to every material under `root`. Materials keep their own colour in
 * `userData.base`, so the dim is idempotent.
 */
export function look(root: Object3D, o: Look): void {
  if (typeof root.traverse !== 'function') return;
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    const m = mesh.material as MeshStandardMaterial | MeshStandardMaterial[];
    if (!m || Array.isArray(m) || !m.color) return;
    const contents = mesh.userData?.contents === true;
    if (contents && o.contents === undefined) return;
    const closing = mesh.userData?.closing === true;
    const outdoor = mesh.userData?.outdoor === true;
    if (closing) mesh.visible = o.closing > 0.001;
    if (outdoor) mesh.visible = (o.outdoor ?? 1) > 0.001;
    if (contents) mesh.visible = (o.contents ?? 1) > 0.001;
    const alpha = o.alpha * (closing ? o.closing : 1) * (outdoor ? o.outdoor ?? 1 : 1) * (contents ? o.contents ?? 1 : 1);
    const base = ((m.userData.base as Color | undefined) ?? (m.userData.base = m.color.clone())) as Color;
    m.color.copy(base).multiplyScalar(1 - o.dim);
    m.emissive.set(BACKGROUND).multiplyScalar(o.dim);
    if (o.preview) m.emissive.add(new Color('#16785b').multiplyScalar(0.18));
    const translucent = alpha < 0.999;
    m.opacity = alpha;
    setTranslucent(m, translucent);
    mesh.renderOrder = translucent ? o.order : 0;
    // `noCut` (the furniture boxes) skips only the room's wall cut: the level band still applies. `noClip` drops both.
    setClipping(m, m.userData.noClip ? null : o.planes, m.userData.noClip || m.userData.noCut ? null : o.cut ?? null);
  });
}

/**
 * Sets a material's clip planes without allocating or touching three's state unless the plane set changed. The planes themselves are
 * mutated in place by the animation (`levelClipPlanes`, `roomCutPlane`), so only a different plane OBJECT (or none) is a change; the
 * combined array of a level band and a room cut is kept on the material.
 */
function setClipping(m: MeshStandardMaterial, planes: readonly Plane[] | null, cut: Plane | null): void {
  const last = m.userData.clipSet as { planes: readonly Plane[] | null; cut: Plane | null } | undefined;
  if (last && last.planes === planes && last.cut === cut) return;
  m.userData.clipSet = { planes, cut };
  m.clippingPlanes = cut ? (planes ? [...planes, cut] : [cut]) : planes ? [...planes] : null;
}

/**
 * The two world-space clip planes (keep y between the band's ends) of a level whose group sits `offsetY` above its own frame. The
 * pair is created once per level in `cache` and mutated afterwards: it is called every frame of a move.
 */
export function levelClipPlanes(cache: Map<string, [Plane, Plane]>, id: string, band: readonly [number, number], offsetY: number): [Plane, Plane] {
  let pair = cache.get(id);
  if (!pair) cache.set(id, (pair = [new Plane(new Vector3(0, 1, 0), 0), new Plane(new Vector3(0, -1, 0), 0)]));
  pair[0].constant = -(band[0] + offsetY);
  pair[1].constant = band[1] + offsetY;
  return pair;
}

/**
 * The wall cut plane of a room (keeps y <= `cutY` in the home frame, so floors and low parts stay) for a level group sitting `offsetY`
 * above its own frame. One plane per room in `cache`, mutated every frame of a move. Null when the cut is at (or above) the room's top:
 * the walls stand at full height and nothing needs clipping.
 */
export function roomCutPlane(cache: Map<string, Plane>, id: string, cutY: number | undefined, top: number, offsetY: number): Plane | null {
  if (cutY === undefined || !(cutY < top - 1e-3)) return null;
  let plane = cache.get(id);
  if (!plane) cache.set(id, (plane = new Plane(new Vector3(0, -1, 0), 0)));
  plane.constant = cutY + offsetY;
  return plane;
}

/** True when `y` lies inside the clip band (or there is no band / no y to test). */
export const inBand = (y: number | undefined, band: readonly [number, number] | undefined): boolean => y === undefined || !band || (y >= band[0] - 1e-3 && y <= band[1] + 1e-3);

/**
 * The closing shell of a level (roof or terrace cap, gap faces, exterior windows): shown in the whole-house view only. The level and
 * room stages show the chosen storey's own floors and walls (E22b: no other storey's cap or shell, so no lower storey reads as a
 * second, unreachable floor).
 */
function shellShown(tg: StageTarget): number {
  return tg.capsOn ? 1 : 0;
}

/** Balcony and terrace slabs belong to their own storey: shown outside, and for the chosen level. */
function outdoorShown(tg: StageTarget, id: string): number {
  return tg.capsOn || tg.state.levelId === id ? 1 : 0;
}

/** The shell fractions a stage ends on (closing shell, outdoor slabs by level, wall-mounted stair handrails). */
export interface ShellLook {
  closing: number;
  outdoor: Record<string, number>;
  rails: number;
}

/**
 * `skin` (P3-9): the exterior skin draws the balconies at the outside stage itself, so the old outdoor slabs then show only for the chosen
 * level (the level and room stages, where the skin is hidden); without a skin nothing changed.
 */
export function shellLookOf(tg: StageTarget, skin = false): ShellLook {
  return { closing: shellShown(tg), outdoor: Object.fromEntries(tg.levelOrder.map((id) => [id, skin ? (tg.state.levelId === id ? 1 : 0) : outdoorShown(tg, id)])), rails: tg.capsOn ? 1 : 0 };
}

export const mixShell = (a: ShellLook, b: ShellLook, e: number): ShellLook => ({
  closing: mix(a.closing, b.closing, e),
  outdoor: Object.fromEntries(Object.keys({ ...a.outdoor, ...b.outdoor }).map((id) => [id, mix(a.outdoor[id] ?? b.outdoor[id] ?? 0, b.outdoor[id] ?? a.outdoor[id] ?? 0, e)])),
  rails: mix(a.rails, b.rails, e),
});

// -- Scene ------------------------------------------------------------------------------------------------------------------

interface StairVisual {
  id: string;
  lowerLevelId: string;
  upperLevelId: string;
  main: BufferGeometry | null;
  upper: BufferGeometry | null;
  /** Wall-mounted handrails, split from `main` (E22b2): shown only where the walls are uncut (outside), faded with the cut. */
  rails: BufferGeometry | null;
  /** This stair's own materials: its fade and its rails' fade are independent of the other stairs. */
  mat: MeshStandardMaterial;
  railMat: MeshStandardMaterial;
}

/** P3-6q S3: a gallery guard (one mesh) standing on the floor of `levelId`; it has its own material, faded with its level. */
interface GuardVisual {
  id: string;
  levelId: string;
  geo: BufferGeometry;
  mat: MeshStandardMaterial;
}

interface LabelData {
  id: string;
  name: string;
  area: number;
  areaText: string;
  x: number;
  y: number;
  z: number;
}

interface SceneProps {
  target: StageTarget;
  reduced: boolean;
  bounds: DollhouseRooms['bounds'];
  levelIds: string[];
  visuals: Visuals;
  mats: Map<string, LevelMaterials>;
  /** P3-9: the exterior skin (null: the closing shell is drawn) and its materials, one set per level. */
  skin: Skin | null;
  skinMats: Map<string, ReturnType<typeof skinMaterials>> | null;
  /** P3-9: the surroundings (plot, neighbours, trees, sky); mounted at the outside stage only. null: none (flag off, no outline, style NONE). */
  surroundings: SurroundingsView | null;
  groundMat: MeshStandardMaterial;
  /**
   * E31: the ground of the chosen level (null on the lowest level and outside) and its depth-only material. The base ground plate
   * stays where it is, under the lowest floor: through the plate's stairwell hole it is the floor the stair stands on.
   */
  levelGround: LevelGroundVisual | null;
  occluderMat: MeshBasicMaterial;
  stairs: StairVisual[];
  /** P3-6q S3: the gallery guards; shown with their level exactly as a stair's upper part is. */
  guards: GuardVisual[];
  /** The level whose rooms are drawn one by one (cut-away walls, floor picking); null: every level is baked. */
  renderLevels: readonly string[];
  renderRooms: DollhouseRoomGeometry[];
  geos: Map<string, RoomGeos>;
  /** The wall caps of the drawn rooms, by space id. */
  caps: Map<string, WallCapVisual>;
  /** P3-3f: the shared wall bodies of the drawn level, by body id. */
  bodies: Map<string, BodyVisual>;
  /** E22b: the caps of the lower storeys' cross-section at the chosen floor (rooms and shared bodies the band top passes through). */
  contextCaps: ContextCaps;
  labels: LabelData[];
  /** P3-3e-3 S3: the furniture boxes (one instanced mesh per room of the contents' level); only the rooms drawn here mount theirs. */
  boxes: BoxSet | null;
  /** P3-6n: the level's room pairs scanned inside each other. */
  nestedPairs: { aId: string; bId: string }[];
  labelEls: MutableRefObject<Map<string, HTMLElement>>;
  overlayRef: RefObject<HTMLDivElement | null>;
  scaleRef: RefObject<HTMLDivElement | null>;
  preview: string | null;
  setPreview: (id: string | null, owner?: object) => void;
  onPickLevel: (levelId: string) => void;
  /** `point`: the home-frame ground point [x, z] of the pick's first hit (P3-6n: nested rooms resolve by it). */
  onPickRoom: (spaceId: string, point?: [number, number]) => void;
  /** The drawn level the camera was held on while leaving for the out stage can be swapped for the baked one now. */
  onRelease: () => void;
}

interface Anim {
  from: StageTarget;
  to: StageTarget;
  start: number | null;
  dur: number;
  released: boolean;
}

type PickEvent = { delta?: number; stopPropagation: () => void };

function Scene(props: SceneProps) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const objects = useRef(new Map<string, Object3D>());
  const registry = useRef<Registry>(new Map());
  const previousWalls = useRef(new Map<string, boolean[]>());
  const current = useRef<StageTarget>(props.target);
  const shellFrom = useRef<{ from: ShellLook; to: ShellLook; e: number }>({ from: shellLookOf(props.target, !!props.skin), to: shellLookOf(props.target, !!props.skin), e: 1 });
  // What the shell fractions actually are now (an interrupted move starts its next fade from here, not from a target's end value).
  const shellNow = useRef<ShellLook>(shellLookOf(props.target, !!props.skin));
  const anim = useRef<Anim | null>(null);
  // One pair of clip planes per level, mutated every frame (a slide shifts the band with the level's group).
  const clipPlanes = useRef(new Map<string, [Plane, Plane]>());
  // One wall cut plane per room of the drawn level (rev 3: low walls), mutated every frame of a move.
  const cutPlanes = useRef(new Map<string, Plane>());
  const raf = useRef<number | null>(null);
  // The newest props, for the callbacks the animation frames and the controls keep calling.
  const live = useRef(props);
  const sizeRef = useRef(size);
  useLayoutEffect(() => {
    live.current = props;
    sizeRef.current = size;
  });
  // P3-9: the surroundings exist at the outside stage and while they fade out of it ("entering the building drops the city"): once the
  // closing fraction has reached 0 away from the outside stage `applyLook` clears `lingering` and the layer unmounts (the scene is restored then).
  const stageNow = props.target.state.stage;
  const [prevStage, setPrevStage] = useState(stageNow);
  const [lingering, setLingering] = useState(false);
  if (stageNow !== prevStage) {
    setPrevStage(stageNow);
    if (prevStage === 'out' && stageNow !== 'out') setLingering(true);
  }
  const lingeringRef = useRef(false);
  useLayoutEffect(() => { lingeringRef.current = lingering; }, [lingering]);
  const showSurroundings = props.surroundings !== null && (stageNow === 'out' || lingering);

  /** The shell fractions a stage ends on, for the skin the view has now. */
  const shellOf = useCallback((tg: StageTarget) => shellLookOf(tg, !!live.current.skin), []);

  const reg = useCallback((key: string) => (node: Object3D | null) => {
    if (node) objects.current.set(key, node);
    else objects.current.delete(key);
  }, []);

  const actualFrame = useCallback((): CameraFrame => {
    const t = controls.current?.target;
    return {
      position: [camera.position.x, camera.position.y, camera.position.z],
      target: t ? [t.x, t.y, t.z] : current.current.frame.target,
    };
  }, [camera]);

  const applyCamera = useCallback((frame: CameraFrame) => {
    camera.position.set(...frame.position);
    controls.current?.target.set(...frame.target);
    controls.current?.update();
    camera.lookAt(...frame.target);
  }, [camera]);

  const applyOrbit = useCallback((o: OrbitLimits) => {
    const c = controls.current;
    if (!c) return;
    c.minPolarAngle = o.minPolar;
    c.maxPolarAngle = o.maxPolar;
    // Free 360 degree orbit in every stage (owner, 2026-11-10): no azimuth limit.
    c.minAzimuthAngle = -Infinity;
    c.maxAzimuthAngle = Infinity;
    c.minDistance = o.minDistance;
    c.maxDistance = o.maxDistance;
  }, []);

  /** Drops what damping still has pending (it would keep nudging the camera after an exact write). */
  const flushDamping = useCallback(() => {
    const c = controls.current;
    if (!c) return;
    const damping = c.enableDamping;
    c.enableDamping = false;
    c.update();
    c.enableDamping = damping;
  }, []);

  /** Walls by camera angle for the drawn level (the stage says `all` for the outside: none are hidden). */
  const applyVisibility = useCallback(() => {
    const all = current.current.wallMode === 'all';
    for (const room of live.current.renderRooms) {
      const next = all ? room.walls.map(() => true) : roomWallVisibility(room, camera.position, previousWalls.current.get(room.spaceId) ?? []);
      previousWalls.current.set(room.spaceId, next);
      next.forEach((visible, index) => registry.current.get(`${room.spaceId}:${index}`)?.forEach((o) => { o.visible = visible; }));
    }
    // A shared body is shown while either of the walls it replaced is (a room not drawn on this level counts as shown).
    for (const v of live.current.bodies.values()) {
      const side = (r: { spaceId: string; wallIndex: number }) => previousWalls.current.get(r.spaceId)?.[r.wallIndex] ?? true;
      const o = objects.current.get(`body:${v.body.id}`);
      if (o) o.visible = all || side(v.body.a) || side(v.body.b);
    }
  }, [camera]);

  /** Label positions (screen space, overlapping ones of smaller rooms hidden) and the scale bar, from the camera. */
  const syncOverlay = useCallback(() => {
    const l = live.current;
    const { width, height } = sizeRef.current ?? { width: 0, height: 0 };
    camera.updateMatrixWorld();
    if (l.labels.length > 0 && width > 0 && height > 0) {
      const v = new Vector3();
      const boxes: LabelBox[] = [];
      const at = new Map<string, [number, number]>();
      for (const label of l.labels) {
        v.set(label.x, label.y, label.z).project(camera);
        if (v.z < -1 || v.z > 1) continue;
        const px = (v.x * 0.5 + 0.5) * width;
        const py = (-v.y * 0.5 + 0.5) * height;
        boxes.push({ id: label.id, x: px, y: py, ...labelSize(Math.max(label.name.length, label.areaText.length)), weight: label.area });
      }
      // P3-6n: nested rooms keep both labels (the smaller one moves under the larger); the rest follow the overlap rule.
      const placed = offsetNestedLabels(boxes, l.nestedPairs);
      boxes.length = 0;
      for (const b of placed) {
        boxes.push(b);
        at.set(b.id, [b.x, b.y]);
      }
      // Room stage: only the focused room's label (the others sit over the stair and the neighbours); level stage: all, overlap rule.
      const st = current.current.state;
      const keep = visibleLabelIds(boxes, st.stage === 'room' ? st.spaceId : null, nestedLabelIds(boxes, l.nestedPairs));
      for (const label of l.labels) {
        const el = l.labelEls.current.get(label.id);
        const p = at.get(label.id);
        if (!el) continue;
        if (p && keep.has(label.id)) {
          el.style.visibility = 'visible';
          el.style.transform = `translate(${p[0]}px, ${p[1]}px) translate(-50%, -50%)`;
        } else el.style.visibility = 'hidden';
      }
    }
    const el = l.scaleRef.current;
    if (el) {
      // Metres to pixels at the orbit target, along the screen's horizontal: exact there, foreshortened in depth (it is a perspective view).
      const target = controls.current?.target;
      const distance = target ? camera.position.distanceTo(target) : NaN;
      const bar = scaleBar(pixelsPerMetre(distance, (camera as PerspectiveCamera).fov ?? FOV, height));
      const text = el.firstElementChild as HTMLElement | null;
      const line = el.lastElementChild as HTMLElement | null;
      el.style.visibility = bar ? 'visible' : 'hidden';
      if (bar && text && line && text !== line) {
        text.textContent = `${bar.metres} m`;
        line.style.width = `${Math.round(bar.px)}px`;
      }
    }
  }, [camera]);

  const setOverlayOpacity = useCallback((opacity: '0' | '1') => {
    const el = live.current.overlayRef.current;
    if (el) el.style.opacity = opacity;
  }, []);

  /** Sets every level group, material and stair to `tg`; the closing shell follows `shellFrom` (its own fade). */
  const applyLook = useCallback((tg: StageTarget) => {
    current.current = tg;
    const l = live.current;
    const shell = mixShell(shellFrom.current.from, shellFrom.current.to, shellFrom.current.e);
    shellNow.current = shell;
    tg.levelOrder.forEach((id, index) => {
      const s = tg.levels[id];
      if (!s) return;
      const shown = s.visible && s.alpha > 0.001;
      const group = objects.current.get(`level:${id}`);
      if (group) {
        group.visible = shown;
        if (group.position) group.position.y = s.offsetY;
      }
      if (!shown) return;
      // Clip planes are world-space and the band is in the level's own frame: it moves with the group's offset.
      const planes = s.clipBand && !s.bandFull ? levelClipPlanes(clipPlanes.current, id, s.clipBand, s.offsetY) : null;
      const base: Look = { dim: s.dim, alpha: s.alpha, planes, order: index + 1, closing: shell.closing, outdoor: shell.outdoor[id] ?? 0, preview: l.preview === id && tg.state.stage === 'out' };
      for (const part of ['baked', 'shell', 'skin']) {
        const o = objects.current.get(`${part}:${id}`);
        if (o) look(o, base);
      }
      for (const room of l.renderRooms) {
        if (room.levelId !== id) continue;
        const o = objects.current.get(`room:${room.spaceId}`);
        // Low walls: the room's own materials are clipped above the cut (floors and the rest below it stay). Other levels' materials and
        // the stairs have their own materials and never get this plane.
        const cut = roomCutPlane(cutPlanes.current, room.spaceId, tg.wallCut[room.spaceId], room.transform.y + room.height, s.offsetY);
        if (o) look(o, { ...base, dim: combineDim(s.dim, tg.roomDim[room.spaceId] ?? 0), cut });
        // The room's furniture boxes: the same dim and level fade, the stage's `contents` fraction on top, never the room's wall cut.
        const boxes = l.boxes?.rooms.get(room.spaceId);
        if (boxes) look(boxes.mesh, { ...base, dim: combineDim(s.dim, tg.roomDim[room.spaceId] ?? 0), contents: tg.contents });
        // The cap sits on the cut: shown only while the walls are cut, and at the (animated) cut height in the room's frame.
        const cap = objects.current.get(`cap:${room.spaceId}`);
        if (cap) {
          // A cap whose cut lies outside the level's band (a storey being clipped away on a move) would hang in the air: hide it.
          cap.visible = cut !== null && inBand(tg.wallCut[room.spaceId], s.clipBand);
          if (cut !== null && cap.position) cap.position.y = (tg.wallCut[room.spaceId] ?? 0) - room.transform.y;
        }
      }
      // P3-3f: a shared body follows the lighter of its two rooms' dims (it stands next to the focused room) and `bodyCutY` for its cut.
      for (const v of l.bodies.values()) {
        const b = v.body;
        if (b.levelId !== id) continue;
        const o = objects.current.get(`body:${b.id}`);
        if (!o) continue;
        const cutA = tg.wallCut[b.a.spaceId], cutB = tg.wallCut[b.b.spaceId];
        const cutY = bodyCutY(cutA, cutB);
        const cut = roomCutPlane(cutPlanes.current, `body:${b.id}`, cutY, b.yMax, s.offsetY);
        look(o, { ...base, dim: combineDim(s.dim, Math.min(tg.roomDim[b.a.spaceId] ?? 0, tg.roomDim[b.b.spaceId] ?? 0)), cut });
        const cap = objects.current.get(`bodycap:${b.id}`);
        if (cap) {
          cap.visible = cut !== null && inBand(cutY, s.clipBand);
          if (cut !== null && cap.position && cutY !== undefined) cap.position.y = cutY;
        }
      }
      // E22b: the cross-section of a lower storey at the chosen floor: a cap on every wall the (animated) band top passes through,
      // with the level's own dim and fade. A full band (outside, the chosen level) puts its top above every wall: nothing shows.
      const bandTop = s.bandFull ? undefined : s.clipBand?.[1];
      for (const { room } of l.contextCaps.rooms) {
        if (room.levelId !== id) continue;
        const o = objects.current.get(`ccap:${room.spaceId}`);
        if (!o) continue;
        const y = contextCapY(bandTop, room.transform.y, room.transform.y + room.height);
        o.visible = y !== null;
        if (y !== null) { look(o, base); if (o.position) o.position.y = y - room.transform.y; }
      }
      for (const { body } of l.contextCaps.bodies) {
        if (body.levelId !== id) continue;
        const o = objects.current.get(`cbodycap:${body.id}`);
        if (!o) continue;
        const y = contextCapY(bandTop, body.yMin, body.yMax);
        o.visible = y !== null;
        if (y !== null) { look(o, base); if (o.position) o.position.y = y; }
      }
    });
    // E31: the chosen level stands on the ground: its plate (and the depth-only plane around it) rides up with the stage's lift, and
    // is not drawn at all while it lies in the base ground (outside, the lowest level).
    // P3-9: the surroundings fade (and the sky, fog and sun follow) with the closing shell; gone for good once it is 0 away from the outside stage.
    applySurroundings(objects.current.get('surroundings'), shell.closing);
    if (shell.closing <= 0.001 && tg.state.stage !== 'out' && lingeringRef.current) {
      lingeringRef.current = false;
      setLingering(false);
    }
    const levelGround = objects.current.get('levelGround');
    if (levelGround) {
      levelGround.visible = tg.groundLift > 0.01;
      if (levelGround.position) levelGround.position.y = tg.groundLift;
    }
    const lo0 = (target: StageTarget, id: string) => target.levels[id]?.offsetY ?? 0;
    const levelShown = (id: string) => {
      const s = tg.levels[id];
      return !!s && s.visible && s.alpha > 0.001;
    };
    for (const stair of l.stairs) {
      const st = tg.stairs.find((x) => x.connectionId === stair.id);
      const drawn = !!st?.drawn;
      const stairAlpha = st?.alpha ?? 0;
      fade(stair.mat, stairAlpha);
      // Wall rails are hidden wherever walls are cut: which wall carries a rail is not known, and a rail never hangs where its wall was.
      fade(stair.railMat, stairAlpha * shell.rails);
      const main = objects.current.get(`stair-main:${stair.id}`);
      const upper = objects.current.get(`stair-upper:${stair.id}`);
      const rails = objects.current.get(`stair-rails:${stair.id}`);
      if (rails) {
        rails.visible = drawn && levelShown(stair.lowerLevelId) && stairAlpha * shell.rails > 0.001;
        if (rails.position) rails.position.y = lo0(tg, stair.lowerLevelId);
      }
      // Each part rides its own level: shown only while that level is, and lifted with its slide. The upper part (the stairwell
      // guard) stands on the upper floor, so it also goes as soon as that level has faded half away (no rail hanging in the air).
      const lo = tg.levels[stair.lowerLevelId], up = tg.levels[stair.upperLevelId];
      if (main) {
        main.visible = drawn && levelShown(stair.lowerLevelId);
        if (main.position) main.position.y = lo?.offsetY ?? 0;
      }
      if (upper) {
        upper.visible = drawn && levelShown(stair.upperLevelId) && (up?.alpha ?? 0) >= 0.5;
        if (upper.position) upper.position.y = up?.offsetY ?? 0;
      }
    }
    // P3-6q S3: a gallery guard stands on its level's floor: it follows the level like the stair's upper part (shown while the level is, at
    // half alpha or more, riding its slide), and, like a stair, only where the stage draws that level's content (outside, or the chosen level):
    // during a move at either end of it (`tg.state` is the target end only), so the guard does not vanish before its floor has faded.
    const ends = anim.current ? [anim.current.from.state, anim.current.to.state] : [tg.state];
    for (const guard of l.guards) {
      const gLevel = tg.levels[guard.levelId];
      fade(guard.mat, gLevel?.alpha ?? 0);
      const node = objects.current.get(`void-guard:${guard.id}`);
      if (!node) continue;
      node.visible = ends.some((e) => e.stage === 'out' || e.levelId === guard.levelId) && levelShown(guard.levelId) && (gLevel?.alpha ?? 0) >= 0.5;
      if (node.position) node.position.y = gLevel?.offsetY ?? 0;
    }
    invalidate();
  }, [invalidate]);

  const stopMove = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    anim.current = null;
  }, []);

  /** The end of a stage change (or an instant one): exact values, the stage's orbit limits, labels back. */
  const settle = useCallback((to: StageTarget, camera_?: CameraFrame) => {
    stopMove();
    shellFrom.current = { from: shellOf(to), to: shellOf(to), e: 1 };
    // The stage's limits first, then the exact camera write (its update clamps into them), so nothing moves the camera afterwards.
    applyOrbit(to.orbit);
    flushDamping();
    applyCamera(camera_ ?? to.frame);
    applyLook(to);
    applyVisibility();
    setOverlayOpacity('1');
    syncOverlay();
    invalidate();
    live.current.onRelease();
  }, [stopMove, shellOf, applyCamera, applyLook, applyOrbit, flushDamping, applyVisibility, setOverlayOpacity, syncOverlay, invalidate]);

  const startMove = useCallback((to: StageTarget, dur: number) => {
    live.current.setPreview(null);
    stopMove();
    const from: StageTarget = { ...current.current, frame: actualFrame() };
    const a: Anim = { from, to, start: null, dur, released: false };
    anim.current = a;
    applyOrbit(OPEN_ORBIT);
    setOverlayOpacity('0');
    const shellStart = shellNow.current;
    const shellEnd = shellOf(to);
    shellFrom.current = { from: shellStart, to: shellEnd, e: 0 };
    applyLook(from);
    const step = (now: number) => {
      if (anim.current !== a) return;
      a.start ??= now;
      const t = Math.min(1, (now - a.start) / a.dur);
      const e = easeInOut(t);
      const dest = a.to; // retargeted when the home reloads mid-move
      if (t >= 1) {
        settle(dest);
        return;
      }
      const tg = lerpStageTarget(from, dest, e);
      shellFrom.current = { from: shellStart, to: shellOf(dest), e };
      applyCamera(tg.frame);
      applyLook(tg);
      applyVisibility();
      syncOverlay();
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [stopMove, shellOf, actualFrame, applyOrbit, setOverlayOpacity, applyLook, applyCamera, applyVisibility, syncOverlay, settle]);

  // Rooms, labels or stairs re-rendered (a level became the drawn one): their materials get the current look at once.
  useLayoutEffect(() => {
    // A skin that appeared or went (a changed exterior, a fallback) changes which balcony slabs the shell shows: at rest, that settles at once.
    if (!anim.current) shellFrom.current = { from: shellOf(current.current), to: shellOf(current.current), e: 1 };
    applyLook(current.current);
    applyVisibility();
    syncOverlay();
  }, [props.renderLevels, props.renderRooms, props.caps, props.bodies, props.contextCaps, props.visuals, props.skin, props.skinMats, props.surroundings, showSurroundings, props.levelGround, props.stairs, props.labels, props.boxes, props.preview, shellOf, applyLook, applyVisibility, syncOverlay]);

  useEffect(() => { syncOverlay(); }, [props.target.state.stage, syncOverlay]);

  // The canvas was resized or rotated: the labels and the scale bar are placed from the size, so redo them.
  useLayoutEffect(() => {
    syncOverlay();
  }, [size.width, size.height, syncOverlay]);

  // A new stage target: frame it at once on mount, jump under reduced motion, otherwise move. A target for the same stage (the home
  // reloaded) keeps the camera where the user left it.
  const mounted = useRef(false);
  const lastState = useRef<OverviewState>(props.target.state);
  useLayoutEffect(() => {
    const to = props.target;
    const prev = lastState.current;
    lastState.current = to.state;
    if (!mounted.current) {
      mounted.current = true;
      settle(to);
      return;
    }
    const dur = moveDuration(prev, to.state, live.current.reduced);
    const unchanged = prev.stage === to.state.stage && prev.levelId === to.state.levelId && prev.spaceId === to.state.spaceId;
    const running = anim.current;
    // The same stage again (the home reloaded): a move in the air takes the new target and finishes on it; otherwise the camera stays.
    if (unchanged && running) running.to = to;
    else if (unchanged) settle(to, actualFrame());
    else if (dur === 0) settle(to);
    else startMove(to, dur);
  }, [props.target]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => stopMove, [stopMove]);

  // A press during a move ends the move where the camera is; the other values jump to their end. The click that follows that press
  // must not pick (the user meant to stop the move, not to choose a room): a flag, cleared by the next click or after a moment.
  const settledByPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearSettledByPress = useCallback(() => {
    if (settledByPress.current !== null) clearTimeout(settledByPress.current);
    settledByPress.current = null;
  }, []);
  useEffect(() => clearSettledByPress, [clearSettledByPress]);
  const orbiting = useRef(false);
  // Damping keeps the camera drifting (and emitting `change`) for a moment after the press ends: no hover until it has been still.
  const lastCameraChange = useRef(-Infinity);
  const onStart = useCallback(() => {
    orbiting.current = true;
    live.current.setPreview(null);
    const a = anim.current;
    if (!a) return;
    clearSettledByPress();
    settledByPress.current = setTimeout(() => { settledByPress.current = null; }, SETTLE_CLICK_MS);
    settle(a.to, actualFrame());
  }, [settle, actualFrame, clearSettledByPress]);
  /** True (once) for the click that follows a press which settled a move. */
  const swallowSettleClick = useCallback(() => {
    if (settledByPress.current === null) return false;
    clearSettledByPress();
    return true;
  }, [clearSettledByPress]);

  // Hover resumes after an orbit without a mouse move: one re-evaluation of the pointer a moment after the last camera change.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = gl?.domElement;
    const track = (e: PointerEvent) => { if (e.pointerType !== 'touch') lastPointer.current = { x: e.clientX, y: e.clientY }; };
    el?.addEventListener?.('pointermove', track);
    return () => {
      el?.removeEventListener?.('pointermove', track);
      if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    };
  }, [gl]);
  const onChange = useCallback(() => {
    lastCameraChange.current = performance.now();
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null;
      // A synthetic move at the last pointer position makes r3f raycast again (hover handlers run with the settle gate now open).
      const el = gl?.domElement;
      const at = lastPointer.current;
      if (el && at && typeof PointerEvent !== 'undefined' && !orbiting.current && !anim.current) el.dispatchEvent(new PointerEvent('pointermove', { clientX: at.x, clientY: at.y, pointerType: 'mouse', bubbles: true }));
    }, HOVER_SETTLE_MS + 10);
    if (orbiting.current) live.current.setPreview(null);
    const target = controls.current?.target;
    if (target && !anim.current) {
      const [x, y, z] = clampTarget([target.x, target.y, target.z], live.current.bounds, 1);
      if (x !== target.x || y !== target.y || z !== target.z) {
        camera.position.set(camera.position.x + x - target.x, camera.position.y + y - target.y, camera.position.z + z - target.z);
        target.set(x, y, z);
      }
    }
    applyVisibility();
    syncOverlay();
    invalidate();
  }, [camera, gl, applyVisibility, syncOverlay, invalidate]);

  // Picks: ignored while a move runs, and only what the stage's target says is pickable.
  const canPick = (kind: 'levels' | 'rooms') => !anim.current && current.current.pickable.includes(kind);
  const levelClick = (id: string) => (e: PickEvent) => {
    const s = current.current.levels[id];
    if (swallowSettleClick()) {
      e.stopPropagation(); // the meshes behind this one must not see the click either
      return;
    }
    if ((e.delta ?? 0) > TAP_DELTA) return;
    if (!canPick('levels') || !s || !s.visible || s.alpha < 0.5) return;
    e.stopPropagation();
    live.current.onPickLevel(id);
  };
  // R3F dispatches intersections nearest-first. A clipped intersection must not mask a visible one behind it.
  const levelHover = (id: string) => (e: { stopPropagation: () => void; point?: Vector3; eventObject?: Object3D; nativeEvent?: { pointerType?: string } }) => {
    const s = current.current.levels[id];
    const mesh = e.eventObject as Mesh | undefined;
    const material = mesh?.material as MeshStandardMaterial | undefined;
    if (orbiting.current || performance.now() - lastCameraChange.current < HOVER_SETTLE_MS || e.nativeEvent?.pointerType === 'touch' || !canPick('levels') || current.current.state.stage !== 'out' || !s?.visible || s.alpha < 0.999 || mesh?.visible === false || (material && material.opacity < 0.999)) return;
    if (e.point && material?.clippingPlanes?.some((plane) => plane.distanceToPoint(e.point!) < 0)) { live.current.setPreview(null, e.eventObject); return; }
    e.stopPropagation();
    live.current.setPreview(id, e.eventObject);
  };
  const levelLeave = (e: { eventObject?: Object3D }) => live.current.setPreview(null, e.eventObject);
  // P3-6n: the first hit of the last pointer-down (R3F fires it nearest-first, once per hit object up the tree), for roomPick.
  const lastDown = useRef<[number, number] | null>(null);
  const downEvent = useRef<unknown>(null);
  const recordDown = useCallback((e: { point?: Vector3; nativeEvent?: unknown }) => {
    if (!e.point || downEvent.current === e.nativeEvent) return;
    downEvent.current = e.nativeEvent;
    lastDown.current = [e.point.x, e.point.z];
  }, []);
  const roomPick = useCallback((spaceId: string) => {
    if (swallowSettleClick()) return;
    // Only a room of the chosen storey can be picked; a retained (departing) or context room never is.
    const room = live.current.renderRooms.find((r) => r.spaceId === spaceId);
    if (!anim.current && current.current.pickable.includes('rooms') && room?.levelId === current.current.state.levelId) live.current.onPickRoom(spaceId, lastDown.current ?? undefined);
  }, [swallowSettleClick]);

  const p = props;
  return (
    <>
      <ambientLight intensity={0.9} />
      {/* P3-9: the key light is the sun while the surroundings show (re-aimed and put back by the surroundings layer; no light is added). */}
      <directionalLight name="home-key-light" position={[6, 10, 4]} intensity={1.6} />
      <directionalLight position={[-5, 6, -6]} intensity={0.6} />
      {/* Dev only (`?perf=1`): draw calls and triangles next to the PerfMeter fps (the editor's probe, CV3-02 section 10). */}
      {rendererOverlayEnabled(window.location.search) && <RendererInfoProbe />}
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan
        screenSpacePanning
        touches={{ ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }}
        enableDamping={!p.reduced}
        onChange={onChange}
        onStart={onStart}
        onEnd={() => { orbiting.current = false; }}
      />
      {/* P3-9: plot, neighbours, trees, sky and fog (outside stage only; no pointer handlers: taps go through to the home). */}
      {showSurroundings && p.surroundings && <SurroundingsLayer view={p.surroundings} scene={scene} reg={reg('surroundings')} />}
      {p.visuals.ground && <mesh name="home-ground" geometry={p.visuals.ground} material={p.groundMat} onPointerMove={(e) => { e.stopPropagation(); p.setPreview(null); }} />}
      {/* E31: the chosen level's own ground. The depth-only plane is drawn before everything else, so what lies under the ground shows through the stairwell hole only. */}
      <group name="home-level-ground" ref={reg('levelGround')} visible={false}>
        {p.levelGround && <mesh name="home-level-plate" geometry={p.levelGround.plate} material={p.groundMat} onPointerMove={(e) => { e.stopPropagation(); p.setPreview(null); }} />}
        {p.levelGround && <mesh name="home-ground-occluder" geometry={p.levelGround.occluder} material={p.occluderMat} renderOrder={-1} />}
      </group>
      {p.levelIds.map((id) => {
        const v = p.visuals.levels.get(id);
        const mats = p.mats.get(id);
        const drawn = p.renderLevels.includes(id);
        if (!mats) return null;
        return (
          <group key={id} name={`level-${id}`} ref={reg(`level:${id}`)}>
            {v && !drawn && (
              <group ref={reg(`baked:${id}`)}>
                {v.walls && <mesh name={`level-walls-${id}`} geometry={v.walls} material={mats.walls} onClick={levelClick(id)} onPointerMove={levelHover(id)} onPointerOut={levelLeave} />}
                {v.slabs && <mesh name={`level-slabs-${id}`} geometry={v.slabs} material={mats.slabs} onClick={levelClick(id)} onPointerMove={levelHover(id)} onPointerOut={levelLeave} />}
              </group>
            )}
            {v && (
              <group ref={reg(`shell:${id}`)}>
                {/* P3-9: with the exterior skin the closing parts (caps, gap faces, windows, doors) are not mounted: the skin draws the roofs, facade and apertures. */}
                {!p.skin && v.closing.map((c, i) => <mesh key={i} name={`level-${c.kind}-${id}`} geometry={c.geo} material={mats[c.kind]} userData={{ closing: true }} onClick={levelClick(id)} onPointerMove={levelHover(id)} onPointerOut={levelLeave} />)}
                {v.outdoor && <mesh name={`level-outdoor-${id}`} geometry={v.outdoor} material={mats.cap} userData={{ outdoor: true }} onClick={levelClick(id)} onPointerMove={levelHover(id)} onPointerOut={levelLeave} />}
              </group>
            )}
            {p.skin && p.skinMats?.get(id) && (p.skin.levels.get(id)?.length ?? 0) > 0 && (
              <group name={`skin-layer-${id}`} ref={reg(`skin:${id}`)}>
                {p.skin.levels.get(id)!.map((part) => (
                  <mesh key={part.group} name={`level-skin-${part.group}-${id}`} geometry={part.geo} material={p.skinMats!.get(id)![part.group]} userData={{ closing: true }} onClick={levelClick(id)} onPointerMove={levelHover(id)} onPointerOut={levelLeave} />
                ))}
              </group>
            )}
            {drawn && p.renderRooms.filter((room) => room.levelId === id).map((room) => {
              const g = p.geos.get(room.spaceId);
              const cap = p.caps.get(room.spaceId);
              const boxMesh = p.boxes?.rooms.get(room.spaceId);
              return g ? (
                <group key={room.spaceId} name={`room-${room.spaceId}`} ref={reg(`room:${room.spaceId}`)} onPointerDown={recordDown}>
                  <RoomMesh room={room} geos={g} selected={false} highlight={null} onSelect={roomPick} registry={registry} />
                  {/* P3-3e-3 S3: the room's furniture boxes (home-frame matrices; the group has no transform). No pointer handler, raycast off, no fade registration. */}
                  {boxMesh && <primitive object={boxMesh.mesh} name={boxMesh.mesh.name} />}
                  {cap && (
                    <group position={[room.transform.x, room.transform.y, room.transform.z]} rotation={[0, room.transform.rotationY, 0]}>
                      <mesh name={`wall-cap-${room.spaceId}`} ref={reg(`cap:${room.spaceId}`)} geometry={cap.geo} material={cap.mat} visible={false} />
                    </group>
                  )}
                </group>
              ) : null;
            })}
            {p.contextCaps.rooms.filter(({ room }) => room.levelId === id).map(({ room, cap }) => (
              <group key={`ccap-${room.spaceId}`} position={[room.transform.x, room.transform.y, room.transform.z]} rotation={[0, room.transform.rotationY, 0]}>
                <mesh name={`context-cap-${room.spaceId}`} ref={reg(`ccap:${room.spaceId}`)} geometry={cap.geo} material={cap.mat} visible={false} />
              </group>
            ))}
            {p.contextCaps.bodies.filter(({ body }) => body.levelId === id).map(({ body, cap }) => (
              <mesh key={`cbodycap-${body.id}`} name={`context-body-cap-${body.id}`} ref={reg(`cbodycap:${body.id}`)} geometry={cap.geo} material={cap.mat} visible={false} />
            ))}
            {drawn && [...p.bodies.values()].filter((b) => b.body.levelId === id).map((b) => (
              <group key={b.body.id} name={`shared-wall-${b.body.id}`} ref={reg(`body:${b.body.id}`)}>
                {b.geo && <mesh geometry={b.geo} material={b.mat} />}
                {b.cap && <mesh name={`shared-cap-${b.body.id}`} ref={reg(`bodycap:${b.body.id}`)} geometry={b.cap.geo} material={b.cap.mat} visible={false} />}
              </group>
            ))}
          </group>
        );
      })}
      {p.stairs.map((s) => (
        <group key={s.id} name={`stair-${s.id}`}>
          {s.main && <group ref={reg(`stair-main:${s.id}`)}><mesh name={`stair-main-${s.id}`} geometry={s.main} material={s.mat} /></group>}
          {s.rails && <group ref={reg(`stair-rails:${s.id}`)}><mesh name={`stair-rails-${s.id}`} geometry={s.rails} material={s.railMat} /></group>}
          {s.upper && <group ref={reg(`stair-upper:${s.id}`)}><mesh name={`stair-upper-${s.id}`} geometry={s.upper} material={s.mat} /></group>}
        </group>
      ))}
      {p.guards.map((g) => (
        <group key={g.id} ref={reg(`void-guard:${g.id}`)}><mesh name={`void-guard-${g.id}`} geometry={g.geo} material={g.mat} /></group>
      ))}
    </>
  );
}

/** One label of the overlay. Its ref callback is stable, so a re-render does not detach it from the registry the camera loop reads. */
function OverlayLabel({ label, register }: { label: LabelData; register: (id: string, el: HTMLElement | null) => void }) {
  const { id } = label;
  const ref = useCallback((el: HTMLElement | null) => register(id, el), [id, register]);
  return (
    <div
      ref={ref}
      data-testid="overview-label"
      data-space-id={id}
      className="invisible absolute left-0 top-0 max-w-[9rem] rounded-md bg-white/80 px-1.5 py-0.5 text-center text-[11px] leading-tight text-ink-950 shadow-sm"
    >
      <span className="block truncate font-medium">{label.name}</span>
      <span className="block text-ink-700">{label.areaText}</span>
    </div>
  );
}

// -- Navigation bar ---------------------------------------------------------------------------------------------------------------

interface NavLevel {
  id: string;
  name: string;
}

interface OverviewNavProps {
  state: OverviewState;
  /** The levels that have a drawable room, lowest first. */
  levels: NavLevel[];
  roomName: string;
  up: OverviewState | null;
  /** The home opens above the outside (one level or one room): there is no "Ev" to go to. */
  homeReachable: boolean;
  levelReachable: boolean;
  focusOnChange: boolean;
  onStateChange: (next: OverviewState) => void;
  preview: string | null;
  setPreview: (id: string | null, owner?: object) => void;
}

const navButton = 'inline-flex min-h-11 items-center rounded-lg px-2.5 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';
const levelChip = 'inline-flex min-h-11 items-center rounded-full border border-ink-200 bg-white px-3 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';

/**
 * Rev 3 navigation bar, one for the page and the phone embed: the stage in words, the breadcrumb Ev > level > room (earlier crumbs are
 * buttons), an out button, a one-line hint, the level buttons outside and the neighbour levels in the level stage. It is HTML over the
 * canvas, at its top, so it never covers the room card at the bottom.
 */
function OverviewNav({ state, levels, roomName, up, homeReachable, levelReachable, focusOnChange, onStateChange, preview, setPreview }: OverviewNavProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  const key = `${state.stage}|${state.levelId}|${state.spaceId}`;
  const seen = useRef(key);
  // A stage change to the outside or a level moves focus here (the control that was used is gone); not on the first render.
  useEffect(() => {
    if (seen.current === key) return;
    seen.current = key;
    if (focusOnChange && state.stage !== 'room') ref.current?.focus();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const level = levels.find((l) => l.id === state.levelId);
  const index = level ? levels.indexOf(level) : -1;
  const upper = index >= 0 ? levels[index + 1] : undefined;
  const lower = index > 0 ? levels[index - 1] : undefined;
  const goLevel = (id: string) => onStateChange({ stage: 'level', levelId: id, spaceId: null });
  const parent = state.stage === 'room' ? level?.name ?? '' : t('homes.overview.home');
  const crumbs: { id: string; label: string; go: (() => void) | null }[] = [
    { id: 'home', label: t('homes.overview.home'), go: state.stage !== 'out' && homeReachable ? () => onStateChange({ stage: 'out', levelId: null, spaceId: null }) : null },
  ];
  if (state.stage !== 'out' && level) crumbs.push({ id: 'level', label: level.name, go: state.stage === 'room' && levelReachable ? () => goLevel(level.id) : null });
  if (state.stage === 'room') crumbs.push({ id: 'room', label: roomName, go: null });
  const stageWord = t(state.stage === 'out' ? 'homes.overview.stageOut' : state.stage === 'level' ? 'homes.overview.stageLevel' : 'homes.overview.stageRoom');
  const hint = t(state.stage === 'out' ? 'homes.overview.hintOut' : state.stage === 'level' ? 'homes.overview.hintLevel' : 'homes.overview.hintRoom');
  return (
    <nav
      ref={ref}
      tabIndex={-1}
      aria-label={t('homes.overview.navLabel')}
      data-testid="overview-nav"
      className="pointer-events-auto max-w-full rounded-xl bg-white/90 p-1.5 shadow-sm ring-1 ring-ink-200 outline-none backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {up && (
          <button type="button" data-testid="overview-back" className={`${navButton} border border-ink-200 bg-white`} aria-label={t('homes.overview.backLabel', { name: parent })} onClick={() => onStateChange(up)}>
            <span aria-hidden>{t('homes.overview.back', { name: parent })}</span>
          </button>
        )}
        <span data-testid="overview-stage" className="rounded-full bg-ink-950 px-2.5 py-1 text-xs font-semibold text-white">{stageWord}</span>
        <ol data-testid="overview-crumbs" className="flex min-w-0 flex-wrap items-center gap-x-0.5 text-sm">
          {crumbs.map((c, i) => {
            const current = i === crumbs.length - 1;
            return (
              <li key={c.id} className="flex min-w-0 items-center gap-0.5" data-testid={`overview-crumb-${c.id}`}>
                {i > 0 && <span aria-hidden className="text-ink-400">›</span>}
                {c.go ? (
                  <button type="button" className={navButton} onClick={c.go}>{c.label}</button>
                ) : (
                  <span className={`truncate px-1.5 ${current ? 'font-semibold text-ink-950' : 'text-ink-700'}`} {...(current ? { 'aria-current': 'step' as const } : {})}>{c.label}</span>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <p data-testid="overview-hint" className="px-1.5 pb-0.5 text-xs text-ink-700">{hint}</p>
      {state.stage === 'out' && levels.length > 0 && (
        <div role="group" aria-label={t('homes.overview.levels')} data-testid="overview-levels" className="flex flex-wrap gap-1.5 pt-1">
          {[...levels].reverse().map((l) => (
            <button key={l.id} type="button" data-testid={`overview-level-${l.id}`} className={`${levelChip} ${preview === l.id ? 'ring-2 ring-emerald-600 bg-emerald-50' : ''}`} data-preview={preview === l.id || undefined} onPointerEnter={(e) => { if (e.pointerType !== 'touch') setPreview(l.id, e.currentTarget); }} onPointerLeave={(e) => setPreview(null, e.currentTarget)} onFocus={(e) => setPreview(l.id, e.currentTarget)} onBlur={(e) => setPreview(null, e.currentTarget)} onClick={() => goLevel(l.id)}>{l.name}</button>
          ))}
        </div>
      )}
      {state.stage === 'level' && (upper || lower) && (
        <div role="group" aria-label={t('homes.overview.levels')} data-testid="overview-neighbours" className="flex flex-wrap gap-1.5 pt-1">
          {upper && (
            <button type="button" data-testid="overview-level-up" className={levelChip} aria-label={t('homes.overview.levelUpLabel', { name: upper.name })} onClick={() => goLevel(upper.id)}>
              <span aria-hidden>{t('homes.overview.levelUp', { name: upper.name })}</span>
            </button>
          )}
          {lower && (
            <button type="button" data-testid="overview-level-down" className={levelChip} aria-label={t('homes.overview.levelDownLabel', { name: lower.name })} onClick={() => goLevel(lower.id)}>
              <span aria-hidden>{t('homes.overview.levelDown', { name: lower.name })}</span>
            </button>
          )}
        </div>
      )}
    </nav>
  );
}

// -- Component --------------------------------------------------------------------------------------------------------------

/** The walking view: a fixed layer over the page, the full dynamic viewport height (phones: the toolbars do not cut it), above the app bars (z-20). */
const WALK_FULLSCREEN = 'fixed inset-x-0 top-0 z-40 h-dvh touch-none overflow-hidden bg-ink-50';

export default function HomeOverview({ home, state, onStateChange, onDesign, onMenu, focusNav = false, fill = false, viewAngle = 0, contents, exterior, lowDetail = false, skin: skinProp, walk: walkProp, onWalk }: HomeOverviewProps) {
  const { t, i18n } = useTranslation();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [failed, setFailed] = useState(false);
  const [preview, setPreviewId] = useState<string | null>(null);
  const previewOwner = useRef<object | undefined>(undefined);
  const setPreview = useCallback((id: string | null, owner?: object) => {
    if (id === null && owner && previewOwner.current !== owner) return;
    previewOwner.current = id ? owner : undefined;
    setPreviewId(id);
  }, []);
  useLayoutEffect(() => { setPreview(null); }, [home, state.stage, state.levelId, state.spaceId, setPreview]);
  const overlayRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef<HTMLDivElement>(null);
  const labelEls = useRef(new Map<string, HTMLElement>());
  const registerLabel = useCallback((id: string, el: HTMLElement | null) => {
    if (el) labelEls.current.set(id, el);
    else labelEls.current.delete(id);
  }, []);

  // Rooms are extruded once per saved version of the home, by the same call the page uses for its model (`overviewRooms`), so the
  // page never offers a room this view does not draw; the stairs (and the floor cuts) follow.
  const roomsCtx = useMemo(() => overviewRooms(home), [home]);
  // P3-6q S3: the gallery voids (cut into the upper floors, guarded at the cut edges), derived once per saved version of the home.
  const voids = useMemo(() => overviewVoids(home), [home]);
  // P3-7 S11d: a villa with a valid spawn can be walked (the villa check is cheap and runs first; the walk data is kept per saved version of the home).
  const walkable = walkProp || onWalk ? homeWalkAvailability(home) : null;
  const walking = !!walkProp && !!walkable;
  const [walkPose, setWalkPose] = useState<WalkPoseInfo | null>(null);
  const walkPoseRef = useRef<WalkPoseInfo | null>(null);
  const [walkRespawn, setWalkRespawn] = useState(0);
  const walkRootRef = useRef<HTMLDivElement>(null);
  // The walk fills the viewport (the page behind it must not scroll: the joystick is always on screen). Escape / Çık give the page back.
  useEffect(() => {
    if (!walking) return;
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = overflow; };
  }, [walking]);
  const onWalkPose = useCallback((info: WalkPoseInfo) => { walkPoseRef.current = info; setWalkPose(info); }, []);
  const dollhouse = useMemo(() => homeDollhouseStairs(home, roomsCtx, { separateWallHandrails: true, voids }), [home, roomsCtx, voids]);

  const overview = useMemo<OverviewHome>(() => {
    const derived = new Map(homeStairs(home, (sp) => isDollhouseDrawable(sp, home.levels)).map((s) => [s.connectionId, s]));
    const stairs: OverviewStair[] = dollhouse.stairs.map((s) => {
      const d = derived.get(s.connectionId);
      return { connectionId: s.connectionId, lowerLevelId: s.lowerLevelId, upperLevelId: s.upperLevelId, ...(d?.lowerSpaceId ? { lowerSpaceId: d.lowerSpaceId } : {}), ...(d?.upperSpaceId ? { upperSpaceId: d.upperSpaceId } : {}) };
    });
    return overviewHomeFrom(dollhouse.rooms, home.levels, stairs, viewAngle);
  }, [home, dollhouse, viewAngle]);

  const target = useMemo(
    () => stageTarget(state.stage, overview, state.levelId, state.spaceId),
    [overview, state.stage, state.levelId, state.spaceId],
  );

  // The baked levels and the closing shell (one set per saved version of the home), their materials and the stair meshes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const visuals = useMemo(() => buildVisuals(home, dollhouse.rooms, dollhouse.sharedWalls?.bodies ?? []), [roomsCtx, dollhouse]);
  useEffect(() => () => { for (const g of visuals.all) g.dispose(); }, [visuals]);
  // P3-9: the exterior skin (behind `?exterior=1`): the envelope of the home as one layer per level at the outside stage, built once per saved
  // version of the home and its exterior settings (`useHomeSkin`: layered memos, disposed with the skin). The page passes its unsaved draft as
  // `exterior`; without one the home's own saved settings are used. Anything that goes wrong leaves no skin and the closing shell above is shown.
  const exteriorNow = exterior !== undefined ? exterior : home.exterior ?? null;
  const skinWanted = skinProp ?? exteriorSkinWanted(typeof window === 'undefined' ? '' : window.location.search);
  const skinState = useHomeSkin(home, exteriorNow, { enabled: skinWanted, lowDetail });
  // A level with a closing shell (an indoor outline) must have skin too, or the skin would leave a hole in the house.
  const skinCovered = useMemo(() => {
    if (!skinState.skin) return false;
    const covered = skinCovers(skinState.skin, [...visuals.levels.values()].filter((v) => v.closing.some((c) => c.kind === 'cap')).map((v) => v.id));
    if (!covered && typeof console !== 'undefined') console.warn('[envelope] a level has no skin: the closing shell is drawn');
    return covered;
  }, [skinState.skin, visuals]);
  const skin = skinCovered ? skinState.skin : null;
  // P3-9: the surroundings (behind the same flag as the skin): built once per ground outline, seed, plot style, north angle and LOD, kept across stages.
  const surroundings = useHomeSurroundings(home, exteriorNow, { enabled: skinWanted, lowDetail });
  // A stable id list: every stage target has a fresh `levelOrder` array, but the materials of a level live as long as the level does.
  const levelKey = target.levelOrder.join('\u0000');
  const levelIds = useMemo(() => (levelKey ? levelKey.split('\u0000') : []), [levelKey]);
  const mats = useMemo(() => {
    const map = new Map<string, LevelMaterials>();
    for (const id of levelIds) map.set(id, levelMaterials());
    return map;
  }, [levelIds]);
  useEffect(() => () => { for (const set of mats.values()) for (const m of Object.values(set)) m.dispose(); }, [mats]);
  // One material set per level (the hover preview and the fade are per level), kept while the skin is on, whatever the settings.
  const skinOn = skin !== null;
  const skinMats = useMemo(() => (skinOn ? new Map(levelIds.map((id) => [id, skinMaterials()])) : null), [skinOn, levelIds]);
  useEffect(() => () => { for (const set of skinMats?.values() ?? []) for (const m of Object.values(set)) m.dispose(); }, [skinMats]);
  const fixed = useMemo(() => ({
    ground: new MeshStandardMaterial({ color: GROUND, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    // Writes depth only: it hides what lies under the raised ground beside the plate and draws nothing itself (the page shows through).
    occluder: new MeshBasicMaterial({ colorWrite: false, side: DoubleSide }),
  }), []);
  useEffect(() => () => { fixed.ground.dispose(); fixed.occluder.dispose(); }, [fixed]);

  const stairVisuals = useMemo(() => {
    const geos: BufferGeometry[] = [];
    const own = (m: MeshData | undefined): BufferGeometry | null => {
      const g = m ? plain(m) : null;
      if (g) geos.push(g);
      return g;
    };
    // A stair shows only its own mesh (no ghost hall of the other level, rev 3); the "Stairs ->" chip is the way to the other level.
    const list: StairVisual[] = dollhouse.stairs.map((s) => ({
      id: s.connectionId, lowerLevelId: s.lowerLevelId, upperLevelId: s.upperLevelId, main: own(s.mesh), upper: own(s.meshUpper), rails: own(s.wallHandrails),
      mat: stairMaterial(), railMat: stairMaterial(),
    }));
    return { list, geos };
  }, [dollhouse]);
  useEffect(() => () => { for (const g of stairVisuals.geos) g.dispose(); for (const v of stairVisuals.list) { v.mat.dispose(); v.railMat.dispose(); } }, [stairVisuals]);
  const guardVisuals = useMemo<GuardVisual[]>(() => (dollhouse.voidGuards ?? []).flatMap((g) => {
    const geo = plain(g.mesh);
    return geo ? [{ id: `${g.voidId}-${g.spaceId}`, levelId: g.levelId, geo, mat: stairMaterial() }] : [];
  }), [dollhouse]);
  useEffect(() => () => { for (const g of guardVisuals) { g.geo.dispose(); g.mat.dispose(); } }, [guardVisuals]);

  // Retain both ends of a move until it settles. Geometry maps below stay stable as this set changes.
  const levelNow = target.state.levelId;
  const [retainedLevels, setRetainedLevels] = useState<string[]>(() => levelNow ? [levelNow] : []);
  const renderLevels = useMemo(() => levelNow && !retainedLevels.includes(levelNow) ? [...retainedLevels, levelNow] : retainedLevels, [retainedLevels, levelNow]);
  useEffect(() => {
    // Keep an interrupted move's arriving geometry until the animation releases it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (levelNow) setRetainedLevels((ids) => ids.includes(levelNow) ? ids : [...ids, levelNow]);
  }, [levelNow]);
  const onRelease = useCallback(() => {
    setRetainedLevels((ids) => levelNow ? (ids.length === 1 && ids[0] === levelNow ? ids : [levelNow]) : (ids.length ? [] : ids));
  }, [levelNow]);
  const renderRooms = useMemo(() => dollhouse.rooms.filter((r) => renderLevels.includes(r.levelId)), [dollhouse, renderLevels]);
  // P3-3e-3 S3: the furniture boxes, built once per (rooms, contents) and only while the contents' level is one this view draws room by room
  // (a boolean key: a stage change inside the level, a selection or a camera move rebuilds no instance buffer).
  // P3-7 S11d: while walking the boxes of the contents' level are built whatever the retained levels are (they show when the walker is on that level).
  const boxLevelDrawn = contents?.levelId !== undefined && (walking || renderLevels.includes(contents.levelId));
  const boxSet = useBoxSet(roomsCtx, boxLevelDrawn ? contents : null);
  const geos = useMemo(() => new Map(dollhouse.rooms.map((r) => [r.spaceId, buildGeos(r)])), [dollhouse.rooms]);
  useEffect(() => () => { for (const g of geos.values()) for (const geo of g.all) geo.dispose(); }, [geos]);
  const caps = useMemo(() => buildWallCaps(home, dollhouse.rooms), [home, dollhouse.rooms]);
  useEffect(() => () => { for (const c of caps.values()) { c.geo.dispose(); c.mat.dispose(); } }, [caps]);
  const renderBodies = useMemo(() => dollhouse.sharedWalls?.bodies ?? [], [dollhouse]);
  // The cross-section caps of the lower storeys (E22b), built for the chosen level's band top. The last chosen level is kept while the
  // view leaves for the outside, so the caps ride out with the move instead of vanishing.
  const [capLevel, setCapLevel] = useState<string | null>(levelNow);
  if (levelNow && levelNow !== capLevel) setCapLevel(levelNow);
  const contextCaps = useMemo(
    () => (capLevel && overview.levels.some((l) => l.id === capLevel) ? buildContextCaps(home, dollhouse.rooms, renderBodies, capLevel, contextBand(overview, capLevel)[1]) : EMPTY_CONTEXT_CAPS),
    [home, dollhouse.rooms, renderBodies, overview, capLevel],
  );
  useEffect(() => () => disposeContextCaps(contextCaps), [contextCaps]);
  // E31: the ground of the chosen level (kept, like the caps, while the view leaves for the outside: it sinks back with the move).
  const levelGround = (capLevel ? visuals.levelGrounds.get(capLevel) : undefined) ?? null;
  const bodies = useMemo(() => buildBodies(renderBodies), [renderBodies]);
  useEffect(() => () => { for (const v of bodies.values()) { v.geo?.dispose(); v.mat.dispose(); v.cap?.geo.dispose(); v.cap?.mat.dispose(); } }, [bodies]);

  const fmtMetres = useCallback((n: number) => new Intl.NumberFormat(i18n?.resolvedLanguage ?? 'tr', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n), [i18n?.resolvedLanguage]);

  // Labels (level and room stages): the room's name (else its type) and net floor area at the room's label point.
  const fmtArea = useCallback((n: number) => new Intl.NumberFormat(i18n?.resolvedLanguage ?? 'tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n), [i18n?.resolvedLanguage]);
  const labels = useMemo<LabelData[]>(() => {
    const levelId = target.state.levelId;
    if (target.state.stage === 'out' || !levelId) return [];
    const floorY = new Map(dollhouse.rooms.map((r) => [r.spaceId, r.transform.y]));
    return homePlan(home, levelId).rooms
      .filter((r) => r.placed && !r.invalid && r.labelPoint && floorY.has(r.spaceId))
      .map((r) => ({
        id: r.spaceId,
        name: r.name.trim() || (r.roomType ? t(`roomType.${r.roomType}`) : t(`homes.kind.${r.kind}`)),
        area: r.area,
        areaText: t('homes.areaNet', { area: fmtArea(r.netArea) }),
        x: r.labelPoint![0],
        y: floorY.get(r.spaceId)! + 0.05,
        z: r.labelPoint![1],
      }));
  }, [home, dollhouse, target.state.stage, target.state.levelId, t, fmtArea]);

  const levelNested = useMemo(() => {
    const ids = new Set(labels.map((l) => l.id));
    return nestedPairs(home).filter((p) => ids.has(p.aId) && ids.has(p.bId));
  }, [home, labels]);
  const onPickLevel = useCallback((levelId: string) => onStateChange({ stage: 'level', levelId, spaceId: null }), [onStateChange]);
  // P3-6n: rooms scanned inside each other: a pick inside the smaller room's outline is that room, elsewhere on the larger one.
  const nested = useMemo(() => nestedPairs(home), [home]);
  const onPickRoom = useCallback((picked: string, point?: [number, number]) => {
    const first = overview.rooms.find((r) => r.spaceId === picked);
    if (!first) return;
    const spaceId = nested.length > 0 && point ? resolveNestedPick(picked, point, nested, homePlan(home, first.levelId).rooms) : picked;
    const room = overview.rooms.find((r) => r.spaceId === spaceId) ?? first;
    onStateChange({ stage: 'room', levelId: room.levelId, spaceId: room.spaceId });
  }, [overview, onStateChange, nested, home]);
  // -- P3-7 S11d: the walk's inputs, from the same memos the overview draws (nothing is rebuilt when a walk starts or ends) ----------------------------
  const walkShell = useMemo(() => {
    const map = new Map<string, WalkShellPart[]>();
    for (const [id, v] of visuals.levels) {
      const parts: WalkShellPart[] = v.closing.filter((c) => c.kind === 'cap' || c.kind === 'facade').map((c) => ({ kind: c.kind as 'cap' | 'facade', geo: c.geo }));
      if (v.outdoor) parts.push({ kind: 'outdoor', geo: v.outdoor });
      map.set(id, parts);
    }
    return map;
  }, [visuals]);
  const walkStairs = useMemo(() => stairVisuals.list.map((s) => ({ id: s.id, lowerLevelId: s.lowerLevelId, upperLevelId: s.upperLevelId, main: s.main, upper: s.upper, rails: s.rails })), [stairVisuals]);
  const walkGuards = useMemo(() => guardVisuals.map((g) => ({ id: g.id, levelId: g.levelId, geo: g.geo })), [guardVisuals]);
  const spaceLabel = useCallback((s: HomeDetail['spaces'][number]) => s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)), [t]);
  const walkRoomList = useMemo<WalkRoomEntry[]>(() => {
    if (!walking || !walkable) return [];
    const elevation = new Map(walkable.walk.levels.map((l) => [l.id, l.elevation]));
    return walkable.walk.rooms
      .filter((r) => geos.has(r.spaceId))
      .sort((a, b) => (elevation.get(a.levelId) ?? 0) - (elevation.get(b.levelId) ?? 0) || a.name.localeCompare(b.name))
      .map((r) => {
        const space = home.spaces.find((s) => s.id === r.spaceId);
        return { id: r.spaceId, name: space ? spaceLabel(space) : r.name, levelName: home.levels.find((l) => l.id === r.levelId)?.name ?? '' };
      });
  }, [walking, walkable, geos, home, spaceLabel]);
  // The boxes' materials are the overview's; the walk shows them whole (no level band, no room cut, full contents fraction). The overview's own
  // look is put back by its `Scene` when it mounts again.
  useLayoutEffect(() => {
    if (!walking || !boxSet) return;
    for (const r of boxSet.rooms.values()) look(r.mesh, { dim: 0, alpha: 1, planes: null, cut: null, order: 0, closing: 0, outdoor: 1, contents: 1 });
  }, [walking, boxSet]);
  const exitWalk = useCallback(() => {
    const at = walkPoseRef.current?.spaceId;
    const room = at ? overview.rooms.find((r) => r.spaceId === at) : undefined;
    onWalk?.(null, room ? { stage: 'room', levelId: room.levelId, spaceId: room.spaceId } : undefined);
  }, [overview, onWalk]);
  const teleportWalk = useCallback((spaceId: string) => {
    if (spaceId === walkProp?.at) setWalkRespawn((n) => n + 1); // the address will not change: start again from here
    onWalk?.({ at: spaceId });
  }, [walkProp?.at, onWalk]);
  const resetWalk = useCallback(() => setWalkRespawn((n) => n + 1), []);
  const walkStart = useMemo(() => ({ at: walkProp?.at ?? null, n: walkRespawn }), [walkProp?.at, walkRespawn]);
  const onError = useCallback(() => setFailed(true), []);
  const [initialCamera] = useState(() => ({ fov: FOV, near: 0.1, far: 500, position: target.frame.position }));

  if (failed) {
    return <div role="alert" data-testid="home-overview-error" className="grid h-64 place-items-center rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-700">{t('homes.dollhouse.unavailable')}</div>;
  }
  if (overview.rooms.length === 0) {
    return <p className="rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-500">{t('homes.dollhouse.empty')}</p>;
  }
  const stage = target.state.stage;
  const navLevels: NavLevel[] = levelsByElevation(overview)
    .filter((l) => overview.rooms.some((r) => r.levelId === l.id))
    .map((l) => ({ id: l.id, name: home.levels.find((x) => x.id === l.id)?.name ?? '' }));
  const navSpace = stage === 'room' ? home.spaces.find((s) => s.id === target.state.spaceId) : undefined;
  const navRoomName = navSpace ? navSpace.room.name.trim() || (navSpace.roomType ? t(`roomType.${navSpace.roomType}`) : t(`homes.kind.${navSpace.kind}`)) : '';
  const initial = initialStage(overview);
  // P3-3f: a stair hall whose document has no opening is a scan gap: on its level (level stage) or when it is the focused room, say so.
  const emptyHalls = dollhouse.sharedWalls?.emptyStairHalls ?? [];
  const hallNote = emptyHalls.some((id) => (stage === 'level' && dollhouse.rooms.some((r) => r.spaceId === id && r.levelId === target.state.levelId)) || (stage === 'room' && id === target.state.spaceId));
  // Review: a floor cut that failed leaves the floor drawn closed where a gallery opening belongs; say which rooms (one notice, plain words).
  const floorCutNames = floorCutRoomNames(dollhouse.floorCutFailures, home.spaces, (s) => s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`)));
  const focused = stage === 'room' ? labels.find((l) => l.id === target.state.spaceId) : undefined;
  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col' : undefined}>
      {/* While walking the view is a fixed full-viewport layer; this keeps the page the height it had (no jump when the walk ends). */}
      {walking && !fill && <div aria-hidden className="h-[26rem] sm:h-[30rem] lg:h-[34rem]" />}
      <div
        role="group"
        aria-label={t('homes.overview.label')}
        data-testid="home-overview"
        data-stage={stage}
        data-walking={walking || undefined}
        onPointerLeave={() => setPreview(null)}
        className={walking ? WALK_FULLSCREEN : fill ? 'relative min-h-0 flex-1 touch-none overflow-hidden bg-ink-50' : 'relative h-[26rem] touch-none overflow-hidden rounded-xl border border-ink-200 bg-ink-50 sm:h-[30rem] lg:h-[34rem]'}
      >
        <WebglBoundary onError={onError}>
          <Canvas
            frameloop="demand"
            dpr={[1, 1.5]}
            camera={initialCamera}
            onCreated={({ gl }) => {
              gl.localClippingEnabled = true;
              gl.domElement.addEventListener('webglcontextlost', onError, { once: true });
            }}
          >
            {walking && walkable ? (
              <HomeWalkScene
                walk={walkable.walk}
                rooms={dollhouse.rooms}
                geos={geos}
                bodies={bodies}
                stairs={walkStairs}
                guards={walkGuards}
                shell={walkShell}
                boxes={boxSet}
                start={walkStart}
                reduced={reduced}
                poseEl={walkRootRef}
                onPose={onWalkPose}
                onExit={exitWalk}
              />
            ) : (
            <Scene
              target={target}
              reduced={reduced}
              bounds={roomsCtx.bounds}
              levelIds={levelIds}
              visuals={visuals}
              mats={mats}
              skin={skin}
              skinMats={skinMats}
              surroundings={skin ? surroundings : null} // around the old shell (the skin fell back) a plot and trees would look wrong: they belong to the skin
              groundMat={fixed.ground}
              levelGround={levelGround}
              occluderMat={fixed.occluder}
              stairs={stairVisuals.list}
              guards={guardVisuals}
              renderLevels={renderLevels}
              renderRooms={renderRooms}
              geos={geos}
              caps={caps}
              contextCaps={contextCaps}
              bodies={bodies}
              labels={labels}
              boxes={boxSet}
              nestedPairs={levelNested}
              labelEls={labelEls}
              overlayRef={overlayRef}
              scaleRef={scaleRef}
              preview={preview}
              setPreview={setPreview}
              onPickLevel={onPickLevel}
              onPickRoom={onPickRoom}
              onRelease={onRelease}
            />
            )}
          </Canvas>
        </WebglBoundary>
        <div ref={overlayRef} aria-hidden data-testid="overview-labels" className="pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-150">
          {stage === 'level' && !walking && labels.map((l) => (
            <OverlayLabel key={l.id} label={l} register={registerLabel} />
          ))}
        </div>
        {walking && walkable && (
          <HomeWalkOverlay
            rootRef={walkRootRef}
            rooms={walkRoomList}
            showLevels={home.levels.length > 1}
            currentId={walkPose?.spaceId ?? null}
            currentName={(() => { const sp = home.spaces.find((x) => x.id === walkPose?.spaceId); return sp ? spaceLabel(sp) : ''; })()}
            levelName={home.levels.find((l) => l.id === walkPose?.levelId)?.name ?? ''}
            onStair={!!walkPose?.stairId}
            lifts={walkPose?.spaceId ? homeWalkLiftsFrom(walkable.walk, walkPose.spaceId).map((l): WalkLiftEntry => ({ connectionId: l.connectionId, toSpaceId: l.toSpaceId, toLevelName: home.levels.find((x) => x.id === l.toLevelId)?.name ?? '' })) : []}
            onTeleport={teleportWalk}
            onExit={exitWalk}
            onReset={resetWalk}
          />
        )}
        {!walking && <div data-testid="overview-top" className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-1.5 p-2">
          <OverviewNav
            state={target.state}
            levels={navLevels}
            roomName={navRoomName}
            up={stageUp(target.state, overview)}
            homeReachable={initial === 'out'}
            levelReachable={initial !== 'room'}
            focusOnChange={focusNav}
            onStateChange={onStateChange}
            preview={preview}
            setPreview={setPreview}
          />
          {walkable && onWalk && (
            <div className="pointer-events-auto flex">
              <button
                type="button"
                data-testid="overview-walk-enter"
                aria-label={t('homes.overview.walkEnterLabel')}
                className="inline-flex min-h-11 items-center rounded-lg bg-ink-950 px-4 text-sm font-semibold text-white shadow-sm hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-emerald-600"
                onClick={() => onWalk({ at: stage === 'room' ? target.state.spaceId : null })}
              >
                {t('homes.overview.walkEnter')}
              </button>
            </div>
          )}
          {stage === 'out' && preview && <span data-testid="overview-preview" aria-hidden className="pointer-events-none absolute right-3 top-full rounded bg-white/90 px-2 py-1 text-xs font-semibold shadow-sm">{navLevels.find((l) => l.id === preview)?.name}</span>}
          <div className="flex items-start justify-between gap-2 px-1 text-[11px] leading-snug text-ink-700">
            <div className="max-w-[60%] space-y-1">
              {stage === 'out' && visuals.unplaced > 0 && <p data-testid="overview-unplaced" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.unplaced', { count: visuals.unplaced })}</p>}
              {stage === 'out' && <p data-testid="overview-roof" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t(skin ? 'homes.exterior.approx' : 'homes.overview.roofSchematic')}</p>}
              {stage === 'out' && skin && skinState.thickness?.source === 'DEFAULT' && <p data-testid="overview-wall-estimate" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.exterior.wallEstimate', { thickness: fmtMetres(skinState.thickness.value) })}</p>}
              <p data-testid="overview-approx" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.approx')}</p>
              {hallNote && <p data-testid="overview-hall-note" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.stairHallNoOpenings')}</p>}
              {floorCutNames && <p data-testid="overview-floor-cut-note" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.floorCutFailed', { names: floorCutNames })}</p>}
            </div>
            {stage !== 'out' && (
              <div ref={scaleRef} data-testid="overview-scale" aria-hidden className="invisible flex flex-col items-end gap-0.5">
                <span />
                <div className="h-1.5 border-x border-b border-ink-700" />
              </div>
            )}
          </div>
        </div>}
        {!walking && stage === 'room' && target.state.spaceId && onDesign && (
          <div data-testid="overview-room-bar" className="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-xl bg-white p-3 shadow-lg">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{focused?.name}</p>
              {focused && <p className="text-xs text-ink-500">{focused.areaText}</p>}
            </div>
            <Button size="sm" onClick={() => onDesign(target.state.spaceId!)}>{t('homes.overview.design')}</Button>
            {onMenu && (
              <Button size="sm" variant="secondary" aria-label={t('homes.overview.menu')} onClick={() => onMenu(target.state.spaceId!)}>
                <MoreHorizontal className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
