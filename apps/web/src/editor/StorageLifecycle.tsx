/**
 * CV3-09 §7.4 — keeps the storage open state (view state) in step with the editor: everything closes when the design is switched
 * or the custom-design tool is left, auto-opened items (the interior editor's) close with the module sheet, and an entry whose item
 * is gone from the scene is dropped (I2; a mesh that never mounted again cannot do it). Renders nothing.
 */
import { useEffect } from 'react';
import { useEditorStore } from './editor.store';
import { useStorageView } from './storageView.store';

export function StorageLifecycle() {
  useEffect(() => {
    let prev = useEditorStore.getState();
    return useEditorStore.subscribe((s) => {
      const view = useStorageView.getState();
      if (s.designId !== prev.designId) view.closeAll();
      // S1-02: entering presentation mode closes the kitchen sheet only to hide it; the doors the user opened stay open for the shot.
      else if (prev.sheet === 'kitchen' && s.sheet !== 'kitchen' && !(!prev.presenting && s.presenting)) view.closeAll();
      // The module sheet closed or moved to another module: what the interior editor opened closes, its selection goes.
      if (prev.kitchenModule && s.kitchenModule !== prev.kitchenModule) {
        view.closeAuto();
        if (s.storageSelection) useEditorStore.setState({ storageSelection: null });
      }
      if (s.scene !== prev.scene) {
        const ids = Object.keys(view.motion);
        if (ids.length) {
          const present = new Set(s.scene?.items.map((i) => i.id));
          for (const id of ids) if (!present.has(id)) view.forget(id);
        }
      }
      prev = s;
    });
  }, []);
  // Desktop: `O` opens or closes the selected storage item (free in `editorShortcuts`; the guard keeps the view store out of it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'o' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      // S1-02 §4: every editor shortcut but Esc / P, undo, redo and save is ignored in presentation mode.
      if (useEditorStore.getState().presenting) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      const id = useEditorStore.getState().selectedId;
      if (!id || !useStorageView.getState().motion[id]?.length) return;
      e.preventDefault();
      useStorageView.getState().toggleItem(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return null;
}
