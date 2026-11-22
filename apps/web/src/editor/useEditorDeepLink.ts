import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { useEditorStore } from './editor.store';

/** Consume navigation intent once the requested room is loaded. Placement owns the first action. */
export function useEditorDeepLink(designId: string | undefined, loaded: boolean) {
  const [params, setParams] = useSearchParams();
  const applied = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!loaded || !designId || applied.current === designId) return;
    applied.current = designId;
    const panel = params.get('panel');
    const focus = params.get('focus');
    if (!params.has('place')) {
      const store = useEditorStore.getState();
      if (panel === 'ai') store.openSheet('ai');
      else if (panel === 'dimensions') store.openSheet('room');
      else if (panel === 'openings' || panel === 'structures') store.openSheet(panel);
      if (focus && store.room?.openings.some((o) => o.id === focus)) store.setActiveOpening(focus);
      else if (focus && store.room?.structures?.some((s) => s.id === focus))
        store.setActiveStructure(focus);
      else if (focus && store.room?.capturedObjects.some((o) => o.id === focus))
        store.selectCaptured(focus);
    }
    if (params.has('panel') || params.has('focus')) {
      const next = new URLSearchParams(params);
      next.delete('panel');
      next.delete('focus');
      setParams(next, { replace: true });
    }
  }, [designId, loaded, params, setParams]);
}
