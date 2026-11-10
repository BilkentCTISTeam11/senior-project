import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { MoreHorizontal } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef, type MutableRefObject, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { BufferAttribute, Color, Plane, SRGBColorSpace, TOUCH, Vector3, DoubleSide, MeshStandardMaterial, type BufferGeometry, type Mesh, type Object3D, type PerspectiveCamera } from 'three';
import {
  bakeHomeLevels, homeDollhouseStairs, homePlan, homeShellMeshes, homeStairs, isDollhouseDrawable, sharedBodyMesh, sharedRoomOpenings, sharedWallSkips,
  type ColoredMeshData, type DollhouseRoomGeometry, type DollhouseRooms, type MeshData, type SharedWallBody,
} from '@keyif/scene-engine';
import { Button } from '../components/ui/Button';
import { toGeometry } from '../lib/meshGeometry';
import { useMediaQuery } from '../lib/useMediaQuery';
import { clampTarget, easeInOut, FOV, roomWallVisibility, type CameraFrame } from './dollhouseView';
import { buildGeos, RoomMesh, WebglBoundary, type Registry, type RoomGeos } from './HomeDollhouse';
import type { HomeDetail } from './homes.api';
import { overviewRooms } from './overviewHome';
import { labelSize, pixelsPerMetre, scaleBar, visibleLabelIds, type LabelBox } from './overviewLabels';
import {
  initialStage, lerpStageTarget, levelsByElevation, lowWallHeight, moveDuration, overviewHomeFrom, stageTarget, stageUp,
  type OrbitLimits, type OverviewHome, type OverviewStair, type OverviewState, type StageTarget,
} from './overviewStage';
import { bodyCapFor, wallCapFor } from './wallCap';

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
/** The wall tone (as `HOME_BAKE_COLORS.wall`) and how much darker the cap on a cut wall is, so the cut reads as a wall top. */
const WALL_TONE = '#dcdad5';
const CAP_DARKEN = 0.85;
/** A press that moved less than this many pixels is a tap (the dollhouse's floor pick uses the same). */
const TAP_DELTA = 4;
/** The click of a press that stopped a move is ignored when it comes within this many ms. */
const SETTLE_CLICK_MS = 300;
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
interface Visuals {
  levels: Map<string, LevelVisual>;
  ground: BufferGeometry | null;
  unplaced: number;
  all: BufferGeometry[];
}
type LevelMaterials = Record<'walls' | 'slabs' | ClosingKind, MeshStandardMaterial>;

const plain = (m: MeshData): BufferGeometry | null => (m.indices.length > 0 ? toGeometry(m) : null);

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
  return { levels, ground: keep(shell.ground ? plain(shell.ground) : null), unplaced: shell.unplaced, all };
}

/** The solid top laid on the cut walls of one room: its geometry (built once) and its own material (a room can be dimmed alone). */
interface WallCapVisual {
  geo: BufferGeometry;
  mat: MeshStandardMaterial;
}

/** The wall tone darkened in sRGB (a darkening of the linear value would barely show). */
function capColor(): Color {
  const rgb = { r: 0, g: 0, b: 0 };
  new Color(WALL_TONE).getRGB(rgb, SRGBColorSpace);
  return new Color().setRGB(rgb.r * CAP_DARKEN, rgb.g * CAP_DARKEN, rgb.b * CAP_DARKEN, SRGBColorSpace);
}

/**
 * The wall caps of the drawn rooms (P3-3e §9): per room one flat mesh of the wall cross-section at the low cut, built once per room
 * geometry. Rooms with nothing to cap (no band, a full-height room) are left out. The scene moves each mesh to the animated cut.
 */
function buildWallCaps(home: HomeDetail, rooms: readonly DollhouseRoomGeometry[]): Map<string, WallCapVisual> {
  const caps = new Map<string, WallCapVisual>();
  for (const room of rooms) {
    const doc = home.spaces.find((s) => s.id === room.spaceId)?.room;
    if (!doc) continue;
    // P3-3f: the cap gaps follow the openings the room was cut with (a shared wall's union openings, the hall's inferred one).
    const openings = room.shared ? sharedRoomOpenings(doc.openings, room.shared) : doc.openings;
    // The part of the band over a replaced interval is the body's cap (`bodyCapFor`), not this room's.
    const skips = room.shared ? sharedWallSkips(room.shared) : undefined;
    const mesh = wallCapFor(room, { openings, structures: doc.structures, structureOpenings: doc.structureOpenings, ...(skips ? { skips } : {}) }, lowWallHeight(room.height));
    const geo = mesh ? plain(mesh) : null;
    if (!geo) continue;
    const mat = new MeshStandardMaterial({ color: capColor(), side: DoubleSide });
    mat.userData.noClip = true; // it sits on the plane that clips the walls
    mat.userData.wallCap = true;
    caps.set(room.spaceId, { geo, mat });
  }
  return caps;
}

/** A shared wall body of the drawn level: its own meshes (top, ends, jambs) and the solid top laid on it where the walls are cut. */
interface BodyVisual {
  body: SharedWallBody;
  geo: BufferGeometry | null;
  mat: MeshStandardMaterial;
  cap: WallCapVisual | null;
}

/**
 * P3-3f: the shared bodies of the drawn level, built once per set of bodies. Each has its own materials (clip plane and dim follow
 * the rooms it stands between: `applyLook`). The baked levels carry their bodies already (`bakeHomeLevels`).
 */
function buildBodies(bodies: readonly SharedWallBody[]): Map<string, BodyVisual> {
  const out = new Map<string, BodyVisual>();
  for (const body of bodies) {
    const geo = plain(sharedBodyMesh(body));
    const mat = new MeshStandardMaterial({ color: WALL_TONE, side: DoubleSide });
    const capMesh = bodyCapFor(body, body.yMin + lowWallHeight(body.yMax - body.yMin));
    const capGeo = capMesh ? plain(capMesh) : null;
    let cap: WallCapVisual | null = null;
    if (capGeo) {
      const capMat = new MeshStandardMaterial({ color: capColor(), side: DoubleSide });
      capMat.userData.noClip = true;
      capMat.userData.wallCap = true;
      cap = { geo: capGeo, mat: capMat };
    }
    out.set(body.id, { body, geo, mat, cap });
  }
  return out;
}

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
  /** Extra clip planes added to `planes` (the low-wall cut of a room); null or absent: none. */
  cut?: Plane | null;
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
    const closing = mesh.userData?.closing === true;
    if (closing) mesh.visible = o.closing > 0.001;
    const alpha = o.alpha * (closing ? o.closing : 1);
    const base = ((m.userData.base as Color | undefined) ?? (m.userData.base = m.color.clone())) as Color;
    m.color.copy(base).multiplyScalar(1 - o.dim);
    m.emissive.set(BACKGROUND).multiplyScalar(o.dim);
    const translucent = alpha < 0.999;
    m.opacity = alpha;
    setTranslucent(m, translucent);
    mesh.renderOrder = translucent ? o.order : 0;
    m.clippingPlanes = m.userData.noClip ? null : o.cut ? (o.planes ? [...o.planes, o.cut] : [o.cut]) : o.planes;
  });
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

/**
 * The cut height (home frame) of a shared body from the cuts of its two rooms: the TALLER one governs. The body's two big faces are
 * the rooms' own inner faces, each as tall as that room's cut, so cutting the body at the lower cut would leave the taller room's
 * inner face standing above it as a hollow sheet. (Clipping per room is not possible: the body is one mesh with one plane.) A room
 * with no cut entry is not on this stage; the other one's cut stands.
 */
export function bodyCutY(cutA: number | undefined, cutB: number | undefined): number | undefined {
  if (cutA === undefined) return cutB;
  if (cutB === undefined) return cutA;
  return Math.max(cutA, cutB);
}

/** The closing shell of a level: shown for the levels below the chosen one (and everywhere in the out stage), not for it or above. */
function shellShown(tg: StageTarget, id: string): number {
  if (tg.capsOn) return 1;
  const chosen = tg.state.levelId;
  if (!chosen) return 0;
  return tg.levelOrder.indexOf(id) < tg.levelOrder.indexOf(chosen) ? 1 : 0;
}

// -- Scene ------------------------------------------------------------------------------------------------------------------

interface StairVisual {
  id: string;
  lowerLevelId: string;
  upperLevelId: string;
  main: BufferGeometry | null;
  upper: BufferGeometry | null;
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
  groundMat: MeshStandardMaterial;
  stairMat: MeshStandardMaterial;
  stairs: StairVisual[];
  /** The level whose rooms are drawn one by one (cut-away walls, floor picking); null: every level is baked. */
  renderLevel: string | null;
  renderRooms: DollhouseRoomGeometry[];
  geos: Map<string, RoomGeos>;
  /** The wall caps of the drawn rooms, by space id. */
  caps: Map<string, WallCapVisual>;
  /** P3-3f: the shared wall bodies of the drawn level, by body id. */
  bodies: Map<string, BodyVisual>;
  labels: LabelData[];
  labelEls: MutableRefObject<Map<string, HTMLElement>>;
  overlayRef: RefObject<HTMLDivElement | null>;
  scaleRef: RefObject<HTMLDivElement | null>;
  onPickLevel: (levelId: string) => void;
  onPickRoom: (spaceId: string) => void;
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
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const objects = useRef(new Map<string, Object3D>());
  const registry = useRef<Registry>(new Map());
  const previousWalls = useRef(new Map<string, boolean[]>());
  const current = useRef<StageTarget>(props.target);
  const shellFrom = useRef<{ from: StageTarget; to: StageTarget; e: number }>({ from: props.target, to: props.target, e: 1 });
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
        at.set(label.id, [px, py]);
        boxes.push({ id: label.id, x: px, y: py, ...labelSize(Math.max(label.name.length, label.areaText.length)), weight: label.area });
      }
      // Room stage: only the focused room's label (the others sit over the stair and the neighbours); level stage: all, overlap rule.
      const st = current.current.state;
      const keep = visibleLabelIds(boxes, st.stage === 'room' ? st.spaceId : null);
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
    const { from, to, e } = shellFrom.current;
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
      const planes = s.clipBand ? levelClipPlanes(clipPlanes.current, id, s.clipBand, s.offsetY) : null;
      const base: Look = { dim: s.dim, alpha: s.alpha, planes, order: index + 1, closing: mix(shellShown(from, id), shellShown(to, id), e) };
      for (const part of ['baked', 'shell']) {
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
        // The cap sits on the cut: shown only while the walls are cut, and at the (animated) cut height in the room's frame.
        const cap = objects.current.get(`cap:${room.spaceId}`);
        if (cap) {
          cap.visible = cut !== null;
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
          cap.visible = cut !== null;
          if (cut !== null && cap.position && cutY !== undefined) cap.position.y = cutY;
        }
      }
    });
    const levelShown = (id: string) => {
      const s = tg.levels[id];
      return !!s && s.visible && s.alpha > 0.001;
    };
    for (const stair of l.stairs) {
      const st = tg.stairs.find((x) => x.connectionId === stair.id);
      const drawn = !!st?.drawn;
      const main = objects.current.get(`stair-main:${stair.id}`);
      const upper = objects.current.get(`stair-upper:${stair.id}`);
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
    shellFrom.current = { from: to, to, e: 1 };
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
  }, [stopMove, applyCamera, applyLook, applyOrbit, flushDamping, applyVisibility, setOverlayOpacity, syncOverlay, invalidate]);

  const startMove = useCallback((to: StageTarget, dur: number) => {
    stopMove();
    const from: StageTarget = { ...current.current, frame: actualFrame() };
    const a: Anim = { from, to, start: null, dur, released: false };
    anim.current = a;
    applyOrbit(OPEN_ORBIT);
    setOverlayOpacity('0');
    shellFrom.current = { from, to, e: 0 };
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
      shellFrom.current = { from, to: dest, e };
      applyCamera(tg.frame);
      applyLook(tg);
      applyVisibility();
      syncOverlay();
      if (!a.released && dest.state.stage === 'out' && t >= 0.5) {
        a.released = true;
        live.current.onRelease();
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  }, [stopMove, actualFrame, applyOrbit, setOverlayOpacity, applyLook, applyCamera, applyVisibility, syncOverlay, settle]);

  // Rooms, labels or stairs re-rendered (a level became the drawn one): their materials get the current look at once.
  useLayoutEffect(() => {
    applyLook(current.current);
    applyVisibility();
    syncOverlay();
  }, [props.renderLevel, props.renderRooms, props.caps, props.bodies, props.visuals, props.stairs, props.labels, applyLook, applyVisibility, syncOverlay]);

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
  const onStart = useCallback(() => {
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

  const onChange = useCallback(() => {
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
  }, [camera, applyVisibility, syncOverlay, invalidate]);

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
  const roomPick = useCallback((spaceId: string) => {
    if (swallowSettleClick()) return;
    if (!anim.current && current.current.pickable.includes('rooms')) live.current.onPickRoom(spaceId);
  }, [swallowSettleClick]);

  const p = props;
  return (
    <>
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 10, 4]} intensity={1.6} />
      <directionalLight position={[-5, 6, -6]} intensity={0.6} />
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan
        screenSpacePanning
        touches={{ ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }}
        enableDamping={!p.reduced}
        onChange={onChange}
        onStart={onStart}
      />
      {p.visuals.ground && <mesh name="home-ground" geometry={p.visuals.ground} material={p.groundMat} />}
      {p.levelIds.map((id) => {
        const v = p.visuals.levels.get(id);
        const mats = p.mats.get(id);
        const drawn = p.renderLevel === id;
        if (!mats) return null;
        return (
          <group key={id} name={`level-${id}`} ref={reg(`level:${id}`)}>
            {v && !drawn && (
              <group ref={reg(`baked:${id}`)}>
                {v.walls && <mesh name={`level-walls-${id}`} geometry={v.walls} material={mats.walls} onClick={levelClick(id)} />}
                {v.slabs && <mesh name={`level-slabs-${id}`} geometry={v.slabs} material={mats.slabs} onClick={levelClick(id)} />}
              </group>
            )}
            {v && (
              <group ref={reg(`shell:${id}`)}>
                {v.closing.map((c, i) => <mesh key={i} name={`level-${c.kind}-${id}`} geometry={c.geo} material={mats[c.kind]} userData={{ closing: true }} onClick={levelClick(id)} />)}
                {v.outdoor && <mesh name={`level-outdoor-${id}`} geometry={v.outdoor} material={mats.cap} onClick={levelClick(id)} />}
              </group>
            )}
            {drawn && p.renderRooms.map((room) => {
              const g = p.geos.get(room.spaceId);
              const cap = p.caps.get(room.spaceId);
              return g ? (
                <group key={room.spaceId} name={`room-${room.spaceId}`} ref={reg(`room:${room.spaceId}`)}>
                  <RoomMesh room={room} geos={g} selected={false} highlight={null} onSelect={roomPick} registry={registry} />
                  {cap && (
                    <group position={[room.transform.x, room.transform.y, room.transform.z]} rotation={[0, room.transform.rotationY, 0]}>
                      <mesh name={`wall-cap-${room.spaceId}`} ref={reg(`cap:${room.spaceId}`)} geometry={cap.geo} material={cap.mat} visible={false} />
                    </group>
                  )}
                </group>
              ) : null;
            })}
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
          {s.main && <group ref={reg(`stair-main:${s.id}`)}><mesh name={`stair-main-${s.id}`} geometry={s.main} material={p.stairMat} /></group>}
          {s.upper && <group ref={reg(`stair-upper:${s.id}`)}><mesh name={`stair-upper-${s.id}`} geometry={s.upper} material={p.stairMat} /></group>}
        </group>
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
}

const navButton = 'inline-flex min-h-11 items-center rounded-lg px-2.5 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';
const levelChip = 'inline-flex min-h-11 items-center rounded-full border border-ink-200 bg-white px-3 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';

/**
 * Rev 3 navigation bar, one for the page and the phone embed: the stage in words, the breadcrumb Ev > level > room (earlier crumbs are
 * buttons), an out button, a one-line hint, the level buttons outside and the neighbour levels in the level stage. It is HTML over the
 * canvas, at its top, so it never covers the room card at the bottom.
 */
function OverviewNav({ state, levels, roomName, up, homeReachable, levelReachable, focusOnChange, onStateChange }: OverviewNavProps) {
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
            <button key={l.id} type="button" data-testid={`overview-level-${l.id}`} className={levelChip} onClick={() => goLevel(l.id)}>{l.name}</button>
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

export default function HomeOverview({ home, state, onStateChange, onDesign, onMenu, focusNav = false, fill = false, viewAngle = 0 }: HomeOverviewProps) {
  const { t, i18n } = useTranslation();
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [failed, setFailed] = useState(false);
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
  const dollhouse = useMemo(() => homeDollhouseStairs(home, roomsCtx), [home, roomsCtx]);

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
  // A stable id list: every stage target has a fresh `levelOrder` array, but the materials of a level live as long as the level does.
  const levelKey = target.levelOrder.join('\u0000');
  const levelIds = useMemo(() => (levelKey ? levelKey.split('\u0000') : []), [levelKey]);
  const mats = useMemo(() => {
    const map = new Map<string, LevelMaterials>();
    for (const id of levelIds) map.set(id, levelMaterials());
    return map;
  }, [levelIds]);
  useEffect(() => () => { for (const set of mats.values()) for (const m of Object.values(set)) m.dispose(); }, [mats]);
  const fixed = useMemo(() => ({
    ground: new MeshStandardMaterial({ color: GROUND, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    stair: new MeshStandardMaterial({ color: STAIR, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  }), []);
  useEffect(() => () => { fixed.ground.dispose(); fixed.stair.dispose(); }, [fixed]);

  const stairVisuals = useMemo(() => {
    const geos: BufferGeometry[] = [];
    const own = (m: MeshData | undefined): BufferGeometry | null => {
      const g = m ? plain(m) : null;
      if (g) geos.push(g);
      return g;
    };
    // A stair shows only its own mesh (no ghost hall of the other level, rev 3); the "Stairs ->" chip is the way to the other level.
    const list: StairVisual[] = dollhouse.stairs.map((s) => ({
      id: s.connectionId, lowerLevelId: s.lowerLevelId, upperLevelId: s.upperLevelId, main: own(s.mesh), upper: own(s.meshUpper),
    }));
    return { list, geos };
  }, [dollhouse]);
  useEffect(() => () => { for (const g of stairVisuals.geos) g.dispose(); }, [stairVisuals]);

  // The drawn level: the chosen one. When the stage goes out, the camera is still on it for the first half of the move.
  const levelNow = target.state.levelId;
  const [seenLevel, setSeenLevel] = useState(levelNow);
  const [hold, setHold] = useState<string | null>(null);
  if (levelNow !== seenLevel) {
    setSeenLevel(levelNow);
    setHold(levelNow === null && seenLevel !== null && !reduced ? seenLevel : null);
  }
  const renderLevel = levelNow ?? hold;
  const onRelease = useCallback(() => setHold(null), []);
  const renderRooms = useMemo(() => (renderLevel ? dollhouse.rooms.filter((r) => r.levelId === renderLevel) : []), [dollhouse, renderLevel]);
  const geos = useMemo(() => new Map(renderRooms.map((r) => [r.spaceId, buildGeos(r)])), [renderRooms]);
  useEffect(() => () => { for (const g of geos.values()) for (const geo of g.all) geo.dispose(); }, [geos]);
  // The solid tops of the cut walls, one per drawn room (built with the room geometry, freed with it).
  const caps = useMemo(() => buildWallCaps(home, renderRooms), [home, renderRooms]);
  useEffect(() => () => { for (const c of caps.values()) { c.geo.dispose(); c.mat.dispose(); } }, [caps]);
  // P3-3f: the shared wall bodies of the drawn level (the other levels' are baked), with their own tops.
  const renderBodies = useMemo(() => (renderLevel ? (dollhouse.sharedWalls?.bodies ?? []).filter((b) => b.levelId === renderLevel) : []), [dollhouse, renderLevel]);
  const bodies = useMemo(() => buildBodies(renderBodies), [renderBodies]);
  useEffect(() => () => { for (const v of bodies.values()) { v.geo?.dispose(); v.mat.dispose(); v.cap?.geo.dispose(); v.cap?.mat.dispose(); } }, [bodies]);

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
        areaText: t('homes.area', { area: fmtArea(r.area) }),
        x: r.labelPoint![0],
        y: floorY.get(r.spaceId)! + 0.05,
        z: r.labelPoint![1],
      }));
  }, [home, dollhouse, target.state.stage, target.state.levelId, t, fmtArea]);

  const onPickLevel = useCallback((levelId: string) => onStateChange({ stage: 'level', levelId, spaceId: null }), [onStateChange]);
  const onPickRoom = useCallback((spaceId: string) => {
    const room = overview.rooms.find((r) => r.spaceId === spaceId);
    if (room) onStateChange({ stage: 'room', levelId: room.levelId, spaceId });
  }, [overview, onStateChange]);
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
  const focused = stage === 'room' ? labels.find((l) => l.id === target.state.spaceId) : undefined;
  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col' : undefined}>
      <div
        role="group"
        aria-label={t('homes.overview.label')}
        data-testid="home-overview"
        data-stage={stage}
        className={fill ? 'relative min-h-0 flex-1 touch-none overflow-hidden bg-ink-50' : 'relative h-[26rem] touch-none overflow-hidden rounded-xl border border-ink-200 bg-ink-50 sm:h-[30rem] lg:h-[34rem]'}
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
            <Scene
              target={target}
              reduced={reduced}
              bounds={roomsCtx.bounds}
              levelIds={levelIds}
              visuals={visuals}
              mats={mats}
              groundMat={fixed.ground}
              stairMat={fixed.stair}
              stairs={stairVisuals.list}
              renderLevel={renderLevel}
              renderRooms={renderRooms}
              geos={geos}
              caps={caps}
              bodies={bodies}
              labels={labels}
              labelEls={labelEls}
              overlayRef={overlayRef}
              scaleRef={scaleRef}
              onPickLevel={onPickLevel}
              onPickRoom={onPickRoom}
              onRelease={onRelease}
            />
          </Canvas>
        </WebglBoundary>
        <div ref={overlayRef} aria-hidden data-testid="overview-labels" className="pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-150">
          {labels.map((l) => (
            <OverlayLabel key={l.id} label={l} register={registerLabel} />
          ))}
        </div>
        <div data-testid="overview-top" className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-1.5 p-2">
          <OverviewNav
            state={target.state}
            levels={navLevels}
            roomName={navRoomName}
            up={stageUp(target.state, overview)}
            homeReachable={initial === 'out'}
            levelReachable={initial !== 'room'}
            focusOnChange={focusNav}
            onStateChange={onStateChange}
          />
          <div className="flex items-start justify-between gap-2 px-1 text-[11px] leading-snug text-ink-700">
            <div className="max-w-[60%] space-y-1">
              {stage === 'out' && visuals.unplaced > 0 && <p data-testid="overview-unplaced" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.unplaced', { count: visuals.unplaced })}</p>}
              {stage === 'out' && <p data-testid="overview-roof" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.roofSchematic')}</p>}
              <p data-testid="overview-approx" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.approx')}</p>
              {hallNote && <p data-testid="overview-hall-note" className="w-fit rounded bg-white/75 px-1.5 py-0.5">{t('homes.overview.stairHallNoOpenings')}</p>}
            </div>
            {stage !== 'out' && (
              <div ref={scaleRef} data-testid="overview-scale" aria-hidden className="invisible flex flex-col items-end gap-0.5">
                <span />
                <div className="h-1.5 border-x border-b border-ink-700" />
              </div>
            )}
          </div>
        </div>
        {stage === 'room' && target.state.spaceId && onDesign && (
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
