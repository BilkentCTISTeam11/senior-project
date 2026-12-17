import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import {
  LinearFilter,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
} from 'three';
import { resolveExterior } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { onLampShadowRefresh } from '../three/lampShadows';
import { useBakeStore } from './bake.store';
import {
  type BakeBindingHandle,
  type BakeTimeOfDay,
  createBakeBinding,
  type LoadedBakeTextures,
} from './applyBakedLightmaps';
import { decodeBakeProbe, disposeBakeProbe } from './probeDecode';

function configureLightmapTexture(tex: Texture): Texture {
  tex.colorSpace = SRGBColorSpace;
  tex.flipY = false;
  tex.channel = 1;
  // S7-06 (architect S3): no mipmaps. Charts are packed 2 px apart, so coarser mip levels would average neighbouring charts
  // (a dark cabinet side bleeding onto a lit wall) at grazing angles; bilinear on the base level is what the gutters cover.
  tex.generateMipmaps = false;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function loadTextureAsync(loader: TextureLoader, url: string): Promise<Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => resolve(configureLightmapTexture(tex)),
      undefined,
      (err) => reject(err instanceof Error ? err : new Error(`Failed to load lightmap: ${url}`)),
    );
  });
}

function disposeTextures(textures: LoadedBakeTextures | null): void {
  if (!textures) return;
  textures.dayShell.dispose();
  textures.nightShell.dispose();
  textures.dayItems?.dispose();
  textures.nightItems?.dispose();
  disposeBakeProbe(textures.probe);
}

/** S7-07b §8 B1: the SUN/MOON the env-map owners (PlacedItemMesh, cabinet materials) follow, read at restore time. */
function currentExteriorMode() {
  const scene = useEditorStore.getState().scene;
  return scene ? resolveExterior(scene.lighting).mode : 'SUN';
}

/**
 * The time of day the baked view shows: the walkthrough's local Day/Night override, else the scene's exterior (MOON = night).
 * S7-07a §9 item 11: the one selector, shared by the lightmap binding and `BakedCamera`.
 */
export function useBakeViewMode(): BakeTimeOfDay {
  const viewMode = useBakeStore((s) => s.viewMode);
  const exteriorMode = useEditorStore((s) => {
    const doc = s.aiPreview ?? s.scene;
    return doc ? resolveExterior(doc.lighting).mode : 'SUN';
  });
  return viewMode ?? (exteriorMode === 'MOON' ? 'night' : 'day');
}

/**
 * S7-05 (Işık-5): Mounted inside the R3F `<Canvas>`. Loads Day + Night WebP lightmap textures for
 * `useBakeStore.activeBake`, binds them non-destructively to live scene meshes (including async GLBs
 * via `onLampShadowRefresh`), swaps Day <-> Night instantaneously, and restores cleanly when stale.
 */
export function BakeLightmapLayer() {
  const { scene, invalidate, gl } = useThree();
  const activeBake = useBakeStore((s) => s.activeBake);
  const mode = useBakeViewMode();
  const modeRef = useRef<BakeTimeOfDay>(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  const bindingRef = useRef<BakeBindingHandle | null>(null);

  // 1. Load textures & bind meshes whenever `activeBake` changes
  useEffect(() => {
    if (!activeBake) {
      bindingRef.current?.restore();
      bindingRef.current = null;
      useBakeStore.getState().setLightmapApplied(false);
      invalidate();
      return;
    }

    let cancelled = false;
    let loadedTextures: LoadedBakeTextures | null = null;
    let rafId: number | null = null;
    let unsubRefresh: (() => void) | null = null;

    const loader = new TextureLoader();
    loader.setCrossOrigin('anonymous');

    const loadAll = async () => {
      const results = await Promise.allSettled([
        loadTextureAsync(loader, activeBake.dayShellUrl),
        loadTextureAsync(loader, activeBake.nightShellUrl),
        activeBake.dayItemsUrl ? loadTextureAsync(loader, activeBake.dayItemsUrl) : Promise.resolve(null),
        activeBake.nightItemsUrl ? loadTextureAsync(loader, activeBake.nightItemsUrl) : Promise.resolve(null),
      ]);
      const anyRejected = results.some((r) => r.status === 'rejected');
      if (anyRejected || cancelled) {
        for (const r of results) {
          if (r.status === 'fulfilled' && r.value) r.value.dispose();
        }
        if (anyRejected && !cancelled) {
          useBakeStore.getState().setLightmapApplied(false);
        }
        return;
      }
      const bundle: LoadedBakeTextures = {
        dayShell: (results[0] as PromiseFulfilledResult<Texture>).value,
        nightShell: (results[1] as PromiseFulfilledResult<Texture>).value,
        dayItems: (results[2] as PromiseFulfilledResult<Texture | null>).value,
        nightItems: (results[3] as PromiseFulfilledResult<Texture | null>).value,
      };
      loadedTextures = bundle;
      // S7-07b §8 B6: the probe is decoded from the loaded shell images before anything binds, so the one S7-07a hold
      // (set off by `setLightmapApplied(true)`) compiles the probe programs and builds the PMREM too.
      const manifest = activeBake.manifest;
      if (manifest.version === 2 && manifest.probe) {
        const probe = await decodeBakeProbe(manifest.probe, bundle.dayShell.image, bundle.nightShell.image, manifest.nightHasLitFixtures);
        // The cleanup already disposed the bundle when cancelled: the late probe is this closure's to dispose.
        if (cancelled) {
          disposeBakeProbe(probe);
          return;
        }
        bundle.probe = probe;
      }

      // Architect B2: idempotently bind newly-loaded async GLB meshes (PlacedItemMesh's refresh) and, S7-07b, meshes whose
      // material object was replaced (a bound material's dispose event).
      const scheduleSync = () => {
        if (cancelled || rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          if (!cancelled && bindingRef.current) {
            const added = bindingRef.current.sync(scene);
            if (added > 0) invalidate();
          }
        });
      };
      const handle = createBakeBinding(activeBake, bundle, modeRef.current, {
        gl,
        exteriorMode: currentExteriorMode,
        onMaterialDisposed: scheduleSync,
      });
      // Review: a throw in the first sync must not leave half-bound materials behind.
      try {
        handle.sync(scene);
      } catch (error) {
        handle.restore();
        throw error;
      }
      bindingRef.current = handle;
      useBakeStore.getState().setLightmapApplied(true, activeBake.id);
      invalidate();

      unsubRefresh = onLampShadowRefresh(scheduleSync);
    };

    void loadAll().catch(() => {
      if (!cancelled) {
        useBakeStore.getState().setLightmapApplied(false);
      }
    });

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      unsubRefresh?.();
      bindingRef.current?.restore();
      bindingRef.current = null;
      disposeTextures(loadedTextures);
      loadedTextures = null;
      useBakeStore.getState().setLightmapApplied(false);
      invalidate();
    };
  }, [activeBake, scene, invalidate, gl]);

  // 2. Synchronous Day <-> Night swap without re-downloading or re-cloning
  useEffect(() => {
    if (!bindingRef.current) return;
    bindingRef.current.setMode(mode);
    invalidate();
  }, [mode, invalidate]);

  return null;
}
