import { useThree } from '@react-three/fiber';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Object3D } from 'three';
import { type RecessCutout } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { requestLampShadowRefresh } from './lampShadows';
import {
  createRecessState,
  installRecessMasks,
  type RecessPickMode,
  shouldRefreshLampShadows,
  writeRecessCutouts,
} from './recessMaterials';

/**
 * Installs the shader discard (colour, depth and distance passes) and the picking filter on `target` while it has
 * openings, and keeps the uniforms current. The patch is applied once, when the first opening appears (or at mount),
 * and stays: later count or pose changes only write uniforms, never shader source or `needsUpdate`.
 */
export function useRecessMasks(
  target: Object3D | null,
  cutouts: readonly RecessCutout[],
  options: { pick?: RecessPickMode; onUnsupported?: () => void; blocked?: boolean } = {},
) {
  const { pick = 'band', onUnsupported, blocked = false } = options;
  const { invalidate } = useThree();
  const [armed, setArmed] = useState(cutouts.length > 0);
  if (cutouts.length > 0 && !armed) setArmed(true);
  // A new state per target: a re-cloned model starts with its own uniform objects.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const state = useMemo(() => createRecessState(), [target]);
  const refuse = useRef(onUnsupported);
  useLayoutEffect(() => {
    refuse.current = onUnsupported;
  }, [onUnsupported]);
  useLayoutEffect(() => {
    if (!target || !armed) return;
    // A material that could not be cloned is the cached GLTF's own: never hook it, refuse the model instead.
    if (blocked) {
      refuse.current?.();
      return;
    }
    const install = installRecessMasks(target, state, { pick });
    if (state.unsupported > 0) refuse.current?.();
    return () => install.dispose();
  }, [target, armed, state, pick, blocked]);
  const written = useRef<{ state: unknown; count: number } | null>(null);
  useLayoutEffect(() => {
    if (!target || !armed || blocked) return;
    writeRecessCutouts(state, cutouts);
    const previous = written.current;
    written.current = { state, count: cutouts.length };
    const store = useEditorStore.getState();
    // Static lamp shadow maps must notice a mask change, but not on every pointer move of a drag or a pick preview.
    if (
      shouldRefreshLampShadows({
        first: previous?.state !== state,
        countChanged: previous?.count !== cutouts.length,
        dragging: store.dragging,
        picking: store.surfacePick !== null,
      })
    )
      requestLampShadowRefresh();
    invalidate();
  }, [target, armed, blocked, state, cutouts, invalidate]);
}
