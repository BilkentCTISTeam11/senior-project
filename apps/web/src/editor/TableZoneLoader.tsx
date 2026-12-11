/**
 * Loads the models of the tables in the design for their obstacle zones (`tableZones.ts`), whatever the view: the plan
 * and the configurator never draw them. Renderless; `useGLTF` shares its cache with the 3D view.
 */
import { useGLTF } from '@react-three/drei';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useAiStore } from './ai/ai.store';
import { dimsOf, useEditorStore } from './editor.store';
import { ModelErrorBoundary } from './three/ModelErrorBoundary';
import { missingTableModels, noteTableModel } from './tableZones';

function TableModel({ url, onLoaded }: { url: string; onLoaded: () => void }) {
  const { scene } = useGLTF(url);
  useEffect(() => {
    if (noteTableModel(url, scene)) onLoaded();
  }, [url, scene, onLoaded]);
  return null;
}

export function TableZoneLoader() {
  // One string, so the loader renders only when the set of missing models changes (not on every drag frame).
  const missing = useEditorStore((s) => {
    const dims = dimsOf(s.products);
    return [s.scene, s.aiPreview]
      .flatMap((scene) => (scene ? missingTableModels(scene, s.products, dims) : []))
      .join('\n');
  });
  const dragging = useEditorStore((s) => s.dragging);
  const [loaded, setLoaded] = useState(0);
  const applied = useRef(0);
  const onLoaded = useCallback(() => setLoaded((n) => n + 1), []);
  // A model that arrives mid-drag waits for the drop.
  useEffect(() => {
    if (dragging || loaded === applied.current) return;
    applied.current = loaded;
    useEditorStore.getState().refreshTableZones();
    // The AI review holds its own validation of the merged scene.
    useAiStore.getState().revalidatePreview();
  }, [loaded, dragging]);
  return [...new Set(missing ? missing.split('\n') : [])].map((url) => (
    // A model that fails to load draws as a box: the corner legs stand in.
    <ModelErrorBoundary key={url} fallback={null}>
      <Suspense fallback={null}>
        <TableModel url={url} onLoaded={onLoaded} />
      </Suspense>
    </ModelErrorBoundary>
  ));
}
