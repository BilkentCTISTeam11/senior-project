import {
  BufferAttribute,
  type BufferGeometry,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type Texture,
  type WebGLRenderer,
} from 'three';
import type { DesignBakeRecord, LightmapChart } from './bake.api';
import { type BakeReceiverEntry, collectBakeReceivers, isEmissiveGlowMesh } from './bakeReceivers';
import { type ExteriorMode, LIGHTMAP_UV_ALGO } from '@keyif/scene-engine';
import { computeReceiverUv1, createReceiverUvCache } from './receiverUv';
import type { LoadedBakeProbe } from './probeDecode';
import { type BakedProbeVolume, bakedProbeGate, bindBakedProbe, hasBakedProbeHook, isBakedProbeBound, unbindBakedProbe } from '../three/bakedProbe';
import { editorEnvironment, peekEditorEnvironment } from '../three/editorEnvironment';
import { editorEnvIntensityOf } from '../three/editorMaterial';
import { isGlassName } from '../three/glassMaterial';
import { renderTagOf, restOpacityOf } from '../render/renderTags';

export type BakeTimeOfDay = 'day' | 'night';

export interface LoadedBakeTextures {
  dayShell: Texture;
  nightShell: Texture;
  dayItems: Texture | null;
  nightItems: Texture | null;
  /** S7-07b: the decoded reflection probe (absent: no probe, nothing about envMaps changes). */
  probe?: LoadedBakeProbe | null;
}

/** S7-07b: what the binder needs beyond the bake to own and give back environment maps. */
export interface BakeBindingOptions {
  /** §8 B1: the renderer whose editor environment is restored symbolically (`editorEnvironment(gl)` at restore time). */
  gl?: WebGLRenderer;
  /** §8 B1: SUN/MOON at restore time; each owner's `envMapIntensity` is recomputed for it. Default SUN. */
  exteriorMode?: () => ExteriorMode;
  /** A bound material was disposed (RoomShell's keyed material swap): the caller schedules a `sync`, which rebinds. */
  onMaterialDisposed?: () => void;
}

interface ProbeMaterialState {
  mat: MeshStandardMaterial;
  /** Its `envMap` was the editor environment (restored symbolically), else it had none. */
  editorEnv: boolean;
  /** For a material without an environment: its own `envMapIntensity` (no owner writes it). */
  prevIntensity: number;
}

interface SavedMaterialState {
  kind: 'shell' | 'item';
  mat: MeshStandardMaterial;
  prevLightMap: Texture | null;
  prevIntensity: number;
}

interface BoundMeshRecord {
  kind: 'shell' | 'item';
  originalGeometry: BufferGeometry;
  clonedGeometry: BufferGeometry;
  materials: MeshStandardMaterial[];
}

export interface BakeBindingHandle {
  /** Idempotently binds any newly mounted receiver meshes without re-cloning already bound meshes. */
  sync(sceneRoot: Object3D): number;
  /** Synchronously swaps Day <-> Night lightmap textures and lightMapIntensity on all bound materials (and the probe cube). */
  setMode(mode: BakeTimeOfDay): void;
  /** Restores original geometries/materials and disposes all cloned geometries. */
  restore(): void;
  readonly boundCount: number;
  /** S7-07b: materials the probe is bound to. */
  readonly probeBoundCount: number;
}

function isStandardLike(m: unknown): m is MeshStandardMaterial {
  return Boolean(m && typeof m === 'object' && 'lightMap' in m && 'lightMapIntensity' in m);
}

function isMeshStandard(m: unknown): m is MeshStandardMaterial {
  return Boolean(m && (m as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial === true);
}

const materialsOfMesh = (mesh: Mesh): Material[] => (Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []);

/**
 * Review: a material that writes no depth or no colour is an editor preview or overlay (KitchenGhost, the captured-object
 * depth mask), not part of the room: the probe leaves it alone, glass rule or not.
 */
export function isProbePreviewMaterial(material: Material): boolean {
  return material.depthWrite === false || material.colorWrite === false;
}

/** S7-07b §8 S2: glass for the probe (specular only): named glass, transmission, or see-through at its resting opacity. */
export function isProbeGlass(mesh: Mesh, material: Material): boolean {
  if (isProbePreviewMaterial(material)) return false;
  // `renderShade` exists only on Render clones (`toTranslucentShade`); a live lamp shade is an opaque standard material and
  // is treated as ordinary furniture (review: accepted, the S11 shade exclusion applies to Render-side graphs only).
  if (mesh.userData.renderShade === true || material.userData?.renderShade === true) return false;
  // As in the Render hand-over: a cut-out (alpha map / alpha test) is not glass.
  const cutout = material as Material & { alphaMap?: Texture | null };
  if (cutout.alphaMap || material.alphaTest > 0) return false;
  if (isGlassName(mesh.name) || isGlassName(material.name)) return true;
  if (((material as Material & { transmission?: number }).transmission ?? 0) > 0) return true;
  const rest = restOpacityOf(material.userData) ?? material.opacity;
  return material.transparent && rest < 0.9;
}

/**
 * S7-07b §8 S11: the probe's targets. Included: the `MeshStandardMaterial`s of the bake receivers (charted or not), every
 * standard material whose `envMap` is the editor environment, and glass (specular-only). Excluded: glow, shades, the LED
 * wash and `renderTag === 'exclude'` subtrees. Value: specular-only.
 */
export function collectProbeTargets(
  root: Object3D,
  receivers: readonly BakeReceiverEntry[],
  editorEnv: Texture | undefined,
): Map<MeshStandardMaterial, boolean> {
  const targets = new Map<MeshStandardMaterial, boolean>();
  const receiverMeshes = new Set<Mesh>();
  for (const { mesh } of receivers) {
    receiverMeshes.add(mesh);
    for (const m of materialsOfMesh(mesh)) if (isMeshStandard(m) && !isProbePreviewMaterial(m)) targets.set(m, false);
  }
  const visit = (obj: Object3D) => {
    if (renderTagOf(obj) === 'exclude' || obj.userData.ledWash === true) return;
    const flags = obj as Object3D & { isLight?: boolean; isCamera?: boolean; isMesh?: boolean };
    if (flags.isLight || flags.isCamera) return;
    if (flags.isMesh && !receiverMeshes.has(obj as Mesh) && obj.userData.renderPlaceholder !== 'loading') {
      const mesh = obj as Mesh;
      if (!isEmissiveGlowMesh(mesh)) {
        for (const m of materialsOfMesh(mesh)) {
          if (!isMeshStandard(m) || targets.has(m) || isProbePreviewMaterial(m)) continue;
          if (m.userData?.renderShade === true || mesh.userData.renderShade === true) continue;
          if (isProbeGlass(mesh, m)) targets.set(m, true);
          else if (editorEnv && m.envMap === editorEnv) targets.set(m, false);
        }
      }
    }
    for (const child of obj.children) visit(child);
  };
  visit(root);
  return targets;
}

/**
 * S7-05 (Işık-5, Architect B2): Non-destructive, idempotent lightmap binder for the live WebGL scene.
 * Clones/un-indexes geometries on bind so shared GLB geometries are never mutated in place, and
 * restores everything cleanly on stale edit, design switch, or unmount.
 */
export function createBakeBinding(
  bake: DesignBakeRecord,
  textures: LoadedBakeTextures,
  initialMode: BakeTimeOfDay,
  options: BakeBindingOptions = {},
): BakeBindingHandle {
  const shellCharts = new Map(bake.manifest.shellCharts.map((c) => [c.key, c]));
  const itemCharts = new Map(bake.manifest.itemCharts.map((c) => [c.key, c]));
  const bound = new Map<Mesh, BoundMeshRecord>();
  // Reviewer fix #1: record original lightMap state ONCE per unique MeshStandardMaterial so shared
  // materials across multiple meshes never record a baked texture as their original state.
  const savedMaterials = new Map<MeshStandardMaterial, SavedMaterialState>();
  let currentMode: BakeTimeOfDay = initialMode;
  // S7-06: v1 bakes (live data from before S7-06) keep their keys, box UVs and per-atlas scale; v2 bakes are sRGB(E·k/H),
  // so the intensity is the headroom H for both atlases and every uv mode comes from the chart.
  const manifest = bake.manifest;
  const legacy = manifest.version !== 2;
  const uvCache = createReceiverUvCache();
  // S7-07b: the probe (v2 only), its per-material state, and the dispose listeners that trigger a rebind.
  const probe = manifest.version === 2 && manifest.probe ? (textures.probe ?? null) : null;
  const probeVolume: BakedProbeVolume | null = probe
    ? { position: probe.record.position, center: probe.record.box.center, halfExtents: probe.record.box.halfExtents, yaw: probe.record.box.yaw }
    : null;
  const probeStates = new Map<MeshStandardMaterial, ProbeMaterialState>();
  const listened = new Set<Material>();
  const onDispose = () => options.onMaterialDisposed?.();
  const listen = (mat: Material) => {
    if (!options.onMaterialDisposed || listened.has(mat)) return;
    listened.add(mat);
    mat.addEventListener('dispose', onDispose);
  };
  const probeFor = (mode: BakeTimeOfDay) =>
    probe ? (mode === 'day' ? { cube: probe.day, intensity: probe.dayIntensity } : { cube: probe.night, intensity: probe.nightIntensity }) : null;

  const texAndIntensityFor = (kind: 'shell' | 'item', mode: BakeTimeOfDay): { tex: Texture | null; intensity: number } => {
    const tex =
      kind === 'shell'
        ? mode === 'day'
          ? textures.dayShell
          : textures.nightShell
        : mode === 'day'
          ? textures.dayItems
          : textures.nightItems;
    if (manifest.version === 2) return { tex, intensity: manifest.encoding.headroom };
    const exposure = manifest[mode];
    return { tex, intensity: kind === 'shell' ? exposure.shellExposure : exposure.itemsExposure };
  };

  // A common paint may be used by both the ceiling and a piece of furniture. They have distinct
  // atlases. Assign a second material only at that boundary and keep sharing within each atlas.
  const alternatives = new Map<MeshStandardMaterial, MeshStandardMaterial>();
  const originals = new Map<Material, MeshStandardMaterial>();
  const changed = new Map<Mesh, { original: Mesh['material']; replacement: Mesh['material'] }>();
  function materialsFor(mesh: Mesh, kind: BoundMeshRecord['kind']): MeshStandardMaterial[] {
    const current = mesh.material;
    let split = false;
    const select = (m: Material): Material => {
      if (!isStandardLike(m)) return m;
      const saved = savedMaterials.get(m);
      if (!saved || saved.kind === kind) return m;
      split = true;
      const original = originals.get(m);
      if (original) return original;
      const existing = alternatives.get(m);
      if (existing) return existing;
      const copy = m.clone();
      copy.onBeforeCompile = m.onBeforeCompile;
      copy.customProgramCacheKey = m.customProgramCacheKey;
      copy.lightMap = saved.prevLightMap;
      copy.lightMapIntensity = saved.prevIntensity;
      // An asynchronously mounted model may share an already probe-bound paint.
      const state = probeStates.get(m);
      if (state) {
        copy.envMap = state.editorEnv && options.gl ? editorEnvironment(options.gl) : null;
        copy.envMapIntensity = state.prevIntensity;
      }
      alternatives.set(m, copy);
      originals.set(copy, m);
      return copy;
    };
    const replacement = Array.isArray(current) ? current.map(select) : select(current);
    if (split) {
      changed.set(mesh, { original: current, replacement });
      mesh.material = replacement;
    }
    return materialsOfMesh(mesh).filter(isStandardLike);
  }

  const bindLightmapMaterials = (mats: readonly MeshStandardMaterial[], tex: Texture, intensity: number, kind: BoundMeshRecord['kind']) => {
    for (const mat of mats) {
      if (!savedMaterials.has(mat)) {
        savedMaterials.set(mat, {
          kind, mat,
          prevLightMap: mat.lightMap,
          prevIntensity: mat.lightMapIntensity,
        });
      }
      mat.lightMap = tex;
      mat.lightMapIntensity = intensity;
      mat.needsUpdate = true;
      listen(mat);
    }
  };

  /**
   * S7-07b nit: a bound mesh whose material object changed (RoomShell remounts its material on a `key` switch) gets the
   * lightmap on the new material; the old one is given back on restore. A replaced geometry drops the record (rebound).
   */
  const refreshBoundMesh = (mesh: Mesh, record: BoundMeshRecord): void => {
    if (mesh.geometry !== record.clonedGeometry) {
      record.clonedGeometry.dispose();
      bound.delete(mesh);
      return;
    }
    const current = materialsFor(mesh, record.kind);
    if (current.length === record.materials.length && current.every((m, i) => m === record.materials[i])) return;
    const { tex, intensity } = texAndIntensityFor(record.kind, currentMode);
    if (tex) bindLightmapMaterials(current, tex, intensity, record.kind);
    record.materials = current;
  };

  /** S7-07b §8 B1/B2: opens the gate and takes over `envMap` / `envMapIntensity`; a foreign environment is left alone. */
  const bindProbeMaterial = (mat: MeshStandardMaterial, specularOnly: boolean, editorEnv: Texture | undefined): boolean => {
    if (!probe || !probeVolume || probeStates.has(mat) || isBakedProbeBound(mat)) return false;
    const env = mat.envMap;
    const isEditor = env !== null && env === editorEnv;
    if (env && !isEditor) return false;
    probeStates.set(mat, { mat, editorEnv: isEditor, prevIntensity: mat.envMapIntensity });
    bindBakedProbe(mat, { specularOnly, volume: probeVolume, previousEnvMapIntensity: mat.envMapIntensity });
    const current = probeFor(currentMode)!;
    mat.envMap = current.cube;
    mat.envMapIntensity = current.intensity;
    listen(mat);
    return true;
  };

  const bindMesh = (
    mesh: Mesh,
    kind: 'shell' | 'item',
    chart: LightmapChart,
  ): boolean => {
    if (bound.has(mesh)) return false;
    const { tex, intensity } = texAndIntensityFor(kind, currentMode);
    if (!tex) return false;

    if (!materialsOfMesh(mesh).some(isStandardLike)) return false;

    const originalGeometry = mesh.geometry;
    const clonedGeometry = originalGeometry.index ? originalGeometry.toNonIndexed() : originalGeometry.clone();
    const posAttr = clonedGeometry.getAttribute('position');
    if (!posAttr || posAttr.count === 0) {
      clonedGeometry.dispose();
      return false;
    }
    // The baker recorded the vertex count it unwrapped: a mesh whose geometry changed since (a product model update) would
    // map onto someone else's texels, so it stays unbaked instead.
    // Unwrapped charts are recomputed with this build's unwrapper: a bake from another algorithm version would not line up.
    const unwrapped = chart.uv === 'charts' || chart.uv === 'mesh';
    const algoMatches = manifest.version !== 2 || manifest.uvAlgo === LIGHTMAP_UV_ALGO;
    if ((unwrapped && !algoMatches) || (chart.vc !== undefined && posAttr.count !== chart.vc)) {
      clonedGeometry.dispose();
      return false;
    }
    const uv1 = computeReceiverUv1(clonedGeometry, chart, uvCache, originalGeometry);
    if (!uv1) {
      clonedGeometry.dispose();
      return false;
    }
    clonedGeometry.setAttribute('uv1', new BufferAttribute(uv1, 2));
    mesh.geometry = clonedGeometry;

    const stdMats = materialsFor(mesh, kind);
    bindLightmapMaterials(stdMats, tex, intensity, kind);

    bound.set(mesh, {
      kind,
      originalGeometry,
      clonedGeometry,
      materials: stdMats,
    });
    return true;
  };

  return {
    sync(sceneRoot: Object3D): number {
      const { shellMeshes, itemMeshes } = collectBakeReceivers(sceneRoot, { legacy });
      let newlyBound = 0;
      for (const [mesh, record] of [...bound.entries()]) refreshBoundMesh(mesh, record);
      for (const { key, mesh } of shellMeshes) {
        const chart = shellCharts.get(key);
        if (chart && bindMesh(mesh, 'shell', chart)) newlyBound++;
      }
      for (const { key, mesh } of itemMeshes) {
        const chart = itemCharts.get(key);
        if (chart && bindMesh(mesh, 'item', chart)) newlyBound++;
      }
      if (probe) {
        // Review: a hook installed after the bind (wrapping or replacing ours) would drop the patch while the gate stays
        // open; rebinding with the same gate puts the probe hook back on top (idempotent) and recompiles.
        for (const { mat } of probeStates.values()) {
          const gate = bakedProbeGate(mat);
          if (gate && !hasBakedProbeHook(mat)) bindBakedProbe(mat, gate);
        }
        const editorEnv = options.gl ? peekEditorEnvironment(options.gl) : undefined;
        for (const [mat, specularOnly] of collectProbeTargets(sceneRoot, [...shellMeshes, ...itemMeshes], editorEnv))
          if (bindProbeMaterial(mat, specularOnly, editorEnv)) newlyBound++;
      }
      return newlyBound;
    },

    setMode(mode: BakeTimeOfDay): void {
      currentMode = mode;
      for (const record of bound.values()) {
        const { tex, intensity } = texAndIntensityFor(record.kind, mode);
        for (const mat of record.materials) {
          mat.lightMap = tex;
          mat.lightMapIntensity = intensity;
          mat.needsUpdate = true;
        }
      }
      // S7-07b §8 S7: the cube swaps, P (so the PMREM size and the program) stays.
      const current = probeFor(mode);
      if (current)
        for (const { mat } of probeStates.values()) {
          mat.envMap = current.cube;
          mat.envMapIntensity = current.intensity;
        }
    },

    restore(): void {
      // S7-07b §8 B1: owners' values are recomputed and the editor environment is fetched now, never put back from a save.
      const exterior = options.exteriorMode?.() ?? 'SUN';
      for (const { mat, editorEnv, prevIntensity } of probeStates.values()) {
        unbindBakedProbe(mat);
        if (editorEnv && options.gl) {
          mat.envMap = editorEnvironment(options.gl);
          mat.envMapIntensity = editorEnvIntensityOf(mat, exterior);
        } else {
          mat.envMap = null;
          mat.envMapIntensity = prevIntensity;
        }
      }
      probeStates.clear();
      for (const mat of listened) mat.removeEventListener('dispose', onDispose);
      listened.clear();
      for (const { mat, prevLightMap, prevIntensity } of savedMaterials.values()) {
        mat.lightMap = prevLightMap;
        mat.lightMapIntensity = prevIntensity;
        mat.needsUpdate = true;
      }
      savedMaterials.clear();
      for (const [mesh, { original, replacement }] of changed) {
        // Preserve later edits, including a single slot replaced since binding.
        const current = mesh.material;
        if (Array.isArray(current)) {
          const restored = current.map((m) => originals.get(m) ?? m);
          if (current === replacement && Array.isArray(original) && restored.length === original.length &&
              restored.every((m, i) => m === original[i])) mesh.material = original;
          else if (restored.some((m, i) => m !== current[i])) mesh.material = restored;
        } else mesh.material = originals.get(current) ?? current;
      }
      changed.clear();
      for (const copy of alternatives.values()) copy.dispose();
      alternatives.clear();
      originals.clear();
      for (const [mesh, record] of bound.entries()) {
        if (mesh.geometry === record.clonedGeometry) {
          mesh.geometry = record.originalGeometry;
        }
        record.clonedGeometry.dispose();
      }
      bound.clear();
    },

    get boundCount(): number {
      return bound.size;
    },

    get probeBoundCount(): number {
      return probeStates.size;
    },
  };
}
