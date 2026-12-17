import { resolveExterior, type ExteriorMode } from '@keyif/scene-engine';
import { useBakeStore } from './bake/bake.store';
import { useEditorStore } from './editor.store';

const savedExterior = (s: ReturnType<typeof useEditorStore.getState>): ExteriorMode => {
  const scene = s.aiPreview ?? s.scene;
  return scene ? resolveExterior(scene.lighting).mode : 'SUN';
};

const effective = (saved: ExteriorMode, local: 'day' | 'night' | null): ExteriorMode =>
  local === null ? saved : local === 'night' ? 'MOON' : 'SUN';

/** Mounted materials and restored lightmap receivers must read the same view-only override. */
export function useExteriorMode(): ExteriorMode {
  return effective(useEditorStore(savedExterior), useBakeStore((s) => s.viewMode));
}

export function currentExteriorMode(): ExteriorMode {
  return effective(savedExterior(useEditorStore.getState()), useBakeStore.getState().viewMode);
}
