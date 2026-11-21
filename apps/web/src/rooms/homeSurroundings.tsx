import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import {
  BufferAttribute, Color, DataTexture, Fog, InstancedMesh, LinearFilter, Mesh, MeshLambertMaterial, RGBAFormat, SRGBColorSpace, UnsignedByteType,
  type BufferGeometry, type Material, type Object3D, type Scene, type Vector3,
} from 'three';
import {
  instanceColors, instanceMatrices, surroundingsGroundMesh, surroundingsGroundOf, surroundingsInputFor, surroundingsKey, surroundingsLayout, surroundingsStats, surroundingsTemplates,
  type Rgb, type SurroundingsInput, type SurroundingsInstance, type SurroundingsLayout, type SurroundingsStatsResult,
} from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import { deviceTier } from '../lib/device';
import { toGeometry } from '../lib/meshGeometry';
import { envelopeOptionsFor } from './exteriorEnvelope';
import type { HomeDetail } from './homes.api';

/**
 * P3-9 surroundings v1 on the web (docs/tasks/mobile/P3-9-exterior-envelope.md section 4, 5): the generic plot, neighbours, trees, sky, fog and sun
 * of the home overview's OUTSIDE stage, behind the same `?exterior=1` flag as the envelope skin. The engine (`surroundingsLayout`) derives the
 * layout from the home's ground outline; this file memoises it, turns the engine's instance data into InstancedMeshes (one draw call per kind:
 * ground+plot+path, neighbour boxes, gable roofs, trunks, two crown shapes; the sky background is the seventh), and owns the materials and the
 * scene state. No picture, no download, no location: everything is procedural. Display only.
 *
 * Scene state. At the outside stage the overview shows through a transparent canvas (no `scene.background`, no fog; the three lights are literal
 * children of the scene). While the surroundings are mounted, `SurroundingsDress` sets `scene.background` (a 1 x 32 gradient DataTexture, no 2D
 * canvas), `scene.fog` (a linear Fog in the horizon colour) and re-aims the existing KEY light (the directional light named `home-key-light`) along
 * the generic sun; it does not add a light (a changed light count would recompile every lit material at the stage boundary). All three move with the
 * stage's `closing` fraction (colour from the page colour to the sky, the key light from its own position to the sun) and are put back EXACTLY as
 * saved (background, fog, key light position) when the closing fraction reaches 0 and when the layer unmounts. The ambient light and the fill light are never touched.
 */

/** The page colour behind the canvas (`BACKGROUND` of HomeOverview): the sky fades from it, so entering the outside stage does not pop. */
export const SURROUNDINGS_PAGE_COLOR = '#f7f4ef';
/** The name HomeOverview gives its key directional light. */
export const KEY_LIGHT_NAME = 'home-key-light';
/** Name of the surroundings group (the overview registers it by this key). */
export const SURROUNDINGS_GROUP = 'surroundings';

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

// ───────────────────────────── the meshes ─────────────────────────────

export interface SurroundingsPart {
  name: string;
  object: Mesh | InstancedMesh;
}

export interface SurroundingsView {
  layout: SurroundingsLayout;
  stats: SurroundingsStatsResult;
  parts: SurroundingsPart[];
  /** Every material (faded together). */
  materials: Material[];
  geometries: BufferGeometry[];
  /** `opacity` 0..1: translucent while fading, opaque (and depth-writing) at 1. */
  setOpacity: (opacity: number) => void;
  /** Frees the geometries and materials (the owner calls it once when the view is replaced or the overview unmounts). */
  dispose: () => void;
}

const noRaycast = () => {};

function instanced(name: string, geo: BufferGeometry, material: MeshLambertMaterial, list: readonly SurroundingsInstance[]): SurroundingsPart | null {
  if (list.length === 0) return null;
  const mesh = new InstancedMesh(geo, material, list.length);
  mesh.name = name;
  mesh.instanceMatrix.set(instanceMatrices(list));
  const colors = instanceColors(list);
  const c = new Color();
  for (let i = 0; i < list.length; i++) mesh.setColorAt(i, c.setRGB(colors[i * 3]!, colors[i * 3 + 1]!, colors[i * 3 + 2]!, SRGBColorSpace));
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false; // the instances spread over the whole plot ring; the template's own bounds are one unit
  mesh.raycast = noRaycast; // no pointer target: taps and drags go through to the home
  return { name, object: mesh };
}

/** The meshes of one layout; `null` for an empty layout. Pure three.js objects, no GL context needed. */
export function buildSurroundingsView(layout: SurroundingsLayout): SurroundingsView | null {
  if (layout.empty) return null;
  const templates = surroundingsTemplates(layout.lod);
  const geometries: BufferGeometry[] = [];
  const materials: MeshLambertMaterial[] = [];
  const parts: SurroundingsPart[] = [];
  const material = (vertexColors = false): MeshLambertMaterial => {
    const m = new MeshLambertMaterial({ color: 0xffffff, vertexColors });
    materials.push(m);
    return m;
  };
  const geometry = (data: Parameters<typeof toGeometry>[0]): BufferGeometry => {
    const g = toGeometry(data);
    geometries.push(g);
    return g;
  };

  const groundData = surroundingsGroundMesh(layout);
  if (groundData) {
    const geo = geometry(groundData);
    const colors = new Float32Array(groundData.colors.length);
    const c = new Color();
    for (let i = 0; i < colors.length; i += 3) {
      c.setRGB(groundData.colors[i]!, groundData.colors[i + 1]!, groundData.colors[i + 2]!, SRGBColorSpace);
      colors.set([c.r, c.g, c.b], i);
    }
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    const ground = new Mesh(geo, material(true));
    ground.name = 'surroundings-ground';
    ground.raycast = noRaycast;
    parts.push({ name: ground.name, object: ground });
  }
  const ins = layout.instances;
  const kinds: [string, BufferGeometry, readonly SurroundingsInstance[]][] = [
    ['surroundings-neighbours', geometry(templates.box), ins.neighbourBodies],
    ['surroundings-roofs', geometry(templates.roof), ins.neighbourRoofs],
    ['surroundings-trunks', geometry(templates.trunk), ins.trunks],
    ['surroundings-crowns-conifer', geometry(templates.crowns[0]), ins.crowns[0]],
    ['surroundings-crowns-broadleaf', geometry(templates.crowns[1]), ins.crowns[1]],
  ];
  for (const [name, geo, list] of kinds) {
    const part = instanced(name, geo, material(), list);
    if (part) parts.push(part);
  }
  const mats = materials;
  return {
    layout,
    stats: surroundingsStats(layout),
    parts,
    materials: mats,
    geometries,
    setOpacity: (opacity) => {
      const o = clamp01(opacity);
      const translucent = o < 0.999;
      for (const m of mats) {
        m.opacity = o;
        if (m.transparent !== translucent) { m.transparent = translucent; m.needsUpdate = true; }
        m.depthWrite = !translucent;
      }
    },
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of mats) m.dispose();
      for (const p of parts) if (p.object instanceof InstancedMesh) p.object.dispose();
    },
  };
}

// ───────────────────────────── sky, fog and sun on the scene ─────────────────────────────

const SKY_ROWS = 32;
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const hexRgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/**
 * Sets the sky, the fog and the sun on a scene while the surroundings are shown, and puts the scene back. Without a scene (a test double) it
 * does nothing. One per mounted layer; `apply(closing)` runs on every frame of a stage move, so it allocates nothing after the first call.
 */
export class SurroundingsDress {
  private saved: { background: Scene['background']; fog: Scene['fog']; keyLight: Object3D | null; keyPosition: Vector3 | null } | null = null;
  private texture: DataTexture | null = null;
  private fog: Fog | null = null;

  constructor(private readonly scene: Scene | undefined, private readonly layout: SurroundingsLayout) {}

  apply(closing: number): void {
    const scene = this.scene;
    if (!scene) return;
    const t = clamp01(closing);
    if (t <= 0.001) {
      this.restore();
      return;
    }
    if (!this.saved) {
      const key = typeof scene.getObjectByName === 'function' ? scene.getObjectByName(KEY_LIGHT_NAME) ?? null : null;
      this.saved = { background: scene.background, fog: scene.fog, keyLight: key, keyPosition: key ? key.position.clone() : null };
    }
    const page = hexRgb(SURROUNDINGS_PAGE_COLOR);
    const { sky, fog, sun } = this.layout;
    // Sky: a vertical gradient (horizon at the bottom of the screen, zenith at the top), mixed with the page colour while the stage fades.
    if (!this.texture) {
      const tex = new DataTexture(new Uint8Array(SKY_ROWS * 4), 1, SKY_ROWS, RGBAFormat, UnsignedByteType);
      tex.colorSpace = SRGBColorSpace;
      tex.magFilter = LinearFilter;
      tex.minFilter = LinearFilter;
      tex.generateMipmaps = false;
      this.texture = tex;
    }
    const data = this.texture.image.data as Uint8Array;
    for (let row = 0; row < SKY_ROWS; row++) {
      const v = row / (SKY_ROWS - 1); // row 0 is the bottom
      const c = mixRgb(page, mixRgb(sky.horizon, sky.top, smooth(0.3, 1, v)), t);
      data.set([Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255], row * 4);
    }
    this.texture.needsUpdate = true;
    scene.background = this.texture;
    // Fog: linear, in the horizon colour (page colour while it fades); near/far stay put so the home itself is never hazed.
    const fogColor = mixRgb(page, fog.color, t);
    if (!this.fog) this.fog = new Fog(0xffffff, fog.near, fog.far);
    this.fog.color.setRGB(fogColor[0], fogColor[1], fogColor[2], SRGBColorSpace);
    scene.fog = this.fog;
    // Sun: the key light moves from where it stood to the generic sun (same distance); with no north angle there is no sun and it stays.
    const { keyLight, keyPosition } = this.saved;
    if (sun && keyLight && keyPosition) {
      const reach = keyPosition.length();
      keyLight.position.set(sun.direction[0] * reach, sun.direction[1] * reach, sun.direction[2] * reach).sub(keyPosition).multiplyScalar(t).add(keyPosition);
    }
  }

  /** Puts the background, fog and key light back as they were (a no-op when nothing was set). */
  restore(): void {
    const s = this.saved;
    if (!s || !this.scene) return;
    this.scene.background = s.background;
    this.scene.fog = s.fog;
    if (s.keyLight && s.keyPosition) s.keyLight.position.copy(s.keyPosition);
    this.saved = null;
  }

  dispose(): void {
    this.restore();
    this.texture?.dispose();
    this.texture = null;
    this.fog = null;
  }
}

// ───────────────────────────── the layer ─────────────────────────────

const bound = new WeakMap<object, { view: SurroundingsView; dress: SurroundingsDress }>();

/** Applies the stage's closing fraction (0 = the surroundings are gone, 1 = at the outside stage) to a mounted layer. Safe on anything. */
export function applySurroundings(group: object | null | undefined, closing: number): void {
  if (!group) return;
  const b = bound.get(group);
  if (!b) return;
  (group as { visible?: boolean }).visible = closing > 0.001;
  b.view.setOpacity(closing);
  b.dress.apply(closing);
}

/**
 * The surroundings of a home as one group (no pointer handlers, no raycast: a tap or a drag goes through to the home), mounted by the overview
 * at the outside stage only. `reg` registers the group so the overview's `applyLook` can fade it with the stage; the scene state is restored
 * when this unmounts. The geometries belong to the view, which the caller (`useHomeSurroundings`) disposes.
 */
export function SurroundingsLayer({ view, scene, reg }: { view: SurroundingsView; scene: Scene | undefined; reg: (node: Object3D | null) => void }) {
  const dress = useMemo(() => new SurroundingsDress(scene, view.layout), [scene, view]);
  useLayoutEffect(() => () => dress.dispose(), [dress]);
  const ref = useCallback((node: Object3D | null) => {
    reg(node);
    if (node) bound.set(node, { view, dress });
  }, [reg, view, dress]);
  return (
    <group name={SURROUNDINGS_GROUP} ref={ref}>
      {view.parts.map((p) => <primitive key={p.name} object={p.object} dispose={null} />)}
    </group>
  );
}

// ───────────────────────────── the memoised build ─────────────────────────────

const warn = (error: unknown) => { if (typeof console !== 'undefined') console.warn('[surroundings] none is drawn', error); };

/**
 * The surroundings of a home, built once per (ground outline, entrance, seed, plot style and size, north angle, height, LOD): the layout and
 * meshes are keyed on `surroundingsKey`, so a new copy of the home (a save, a roof change) that leaves those alone rebuilds nothing, and
 * neither do a camera move or a stage change (the view stays across the level stage, where it is unmounted but not rebuilt). LOW on touch
 * devices and in the phone embed (`lowDetail`). `null` when disabled, when the home has no ground outline, when the style is NONE or when any step
 * throws. The geometries are disposed when the view is replaced and when the overview unmounts.
 */
export function useHomeSurroundings(home: HomeDetail, exterior: HomeExterior | null, o: { enabled: boolean; lowDetail: boolean }): SurroundingsView | null {
  const [touch] = useState(() => deviceTier() === 'touch');
  const lod = touch || o.lowDetail ? 'LOW' : 'HIGH';
  const floor = exterior?.ground?.floorAboveGround ?? 0;
  const doorsJson = JSON.stringify(exterior?.doors ?? null);
  const plotJson = JSON.stringify(exterior?.plot ?? null);
  const { enabled } = o;

  // The ground outline and the entrance, from the envelope's own functions (NOT a second `buildEnvelope`).
  const ground = useMemo(() => {
    if (!enabled) return null;
    try {
      const envExterior: HomeExterior = { v: 1, ground: { floorAboveGround: floor }, ...(doorsJson !== 'null' ? { doors: JSON.parse(doorsJson) as NonNullable<HomeExterior['doors']> } : {}) };
      return surroundingsGroundOf(home, envelopeOptionsFor(home, envExterior));
    } catch (error) {
      warn(error);
      return null;
    }
  }, [enabled, home, floor, doorsJson]);
  const northAngle = home.northAngle ?? null;
  const input = useMemo<SurroundingsInput | null>(() => {
    if (!ground) return null;
    return surroundingsInputFor(ground, { homeId: home.id, plot: JSON.parse(plotJson) as HomeExterior['plot'] | null, floorAboveGround: floor, northAngle, lod });
  }, [ground, home.id, plotJson, floor, northAngle, lod]);
  return useSurroundingsViewOf(input);
}

/**
 * The meshes of a layout input, built once per `surroundingsKey` (the home's and the building's shared last step): a new copy of the input that
 * changes nothing the layout reads rebuilds nothing. `null` for no input or when a step throws; the geometries are disposed when the view is replaced
 * and on unmount.
 */
export function useSurroundingsViewOf(input: SurroundingsInput | null): SurroundingsView | null {
  // The same key keeps the same input object: a new `home` that changes nothing the layout reads does not rebuild the layout or the meshes.
  const key = input ? surroundingsKey(input) : null;
  const [held, setHeld] = useState<{ key: string; input: SurroundingsInput } | null>(null);
  if ((held?.key ?? null) !== key) setHeld(input && key !== null ? { key, input } : null); // re-renders at once, before anything is built from the stale one
  const stableInput = held && held.key === key ? held.input : null;

  const view = useMemo(() => {
    if (!stableInput) return null;
    try {
      return buildSurroundingsView(surroundingsLayout(stableInput));
    } catch (error) {
      warn(error);
      return null;
    }
  }, [stableInput]);
  useEffect(() => () => view?.dispose(), [view]);
  return view;
}
