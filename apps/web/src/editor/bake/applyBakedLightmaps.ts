import {
  BufferAttribute,
  type BufferGeometry,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  type Texture,
} from 'three';
import type { DesignBakeRecord, LightmapChart } from './bake.api';
import { collectBakeReceivers } from './bakeReceivers';
import { LIGHTMAP_UV_ALGO } from '@keyif/scene-engine';
import { computeReceiverUv1, createReceiverUvCache } from './receiverUv';

export type BakeTimeOfDay = 'day' | 'night';

export interface LoadedBakeTextures {
  dayShell: Texture;
  nightShell: Texture;
  dayItems: Texture | null;
  nightItems: Texture | null;
}

interface SavedMaterialState {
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
  /** Synchronously swaps Day <-> Night lightmap textures and lightMapIntensity on all bound materials. */
  setMode(mode: BakeTimeOfDay): void;
  /** Restores original geometries/materials and disposes all cloned geometries. */
  restore(): void;
  readonly boundCount: number;
}

function isStandardLike(m: unknown): m is MeshStandardMaterial {
  return Boolean(m && typeof m === 'object' && 'lightMap' in m && 'lightMapIntensity' in m);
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

  const bindMesh = (
    mesh: Mesh,
    kind: 'shell' | 'item',
    chart: LightmapChart,
  ): boolean => {
    if (bound.has(mesh)) return false;
    const { tex, intensity } = texAndIntensityFor(kind, currentMode);
    if (!tex) return false;

    const rawMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const stdMats = rawMats.filter(isStandardLike);
    if (stdMats.length === 0) return false;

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

    for (const mat of stdMats) {
      if (!savedMaterials.has(mat)) {
        savedMaterials.set(mat, {
          mat,
          prevLightMap: mat.lightMap,
          prevIntensity: mat.lightMapIntensity,
        });
      }
      mat.lightMap = tex;
      mat.lightMapIntensity = intensity;
      mat.needsUpdate = true;
    }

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
      for (const { key, mesh } of shellMeshes) {
        const chart = shellCharts.get(key);
        if (chart && bindMesh(mesh, 'shell', chart)) newlyBound++;
      }
      for (const { key, mesh } of itemMeshes) {
        const chart = itemCharts.get(key);
        if (chart && bindMesh(mesh, 'item', chart)) newlyBound++;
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
    },

    restore(): void {
      for (const { mat, prevLightMap, prevIntensity } of savedMaterials.values()) {
        mat.lightMap = prevLightMap;
        mat.lightMapIntensity = prevIntensity;
        mat.needsUpdate = true;
      }
      savedMaterials.clear();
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
  };
}
