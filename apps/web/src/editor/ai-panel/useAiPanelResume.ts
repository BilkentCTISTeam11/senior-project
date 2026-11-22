import { useEffect } from 'react';
import { useAuthStore } from '../../auth/auth.store';
import { useEditorStore } from '../editor.store';
import { useAiPanelStore } from './ai-panel.store';

/** Keep navigation state across route unmounts without persisting editor/proposal data. */
export function useAiPanelResume(designId: string | undefined, ready: boolean) {
  const userId = useAuthStore((state) => state.principal?.id);
  useEffect(() => {
    if (!ready || !userId || !designId) return;
    const panel = useAiPanelStore.getState();
    const open = panel.restoreView(userId, designId);
    const view = useAiPanelStore.getState().view;
    // openSheet selects the proposal view; restore the navigation view afterwards.
    if (open) {
      useEditorStore.getState().openSheet('ai');
      panel.show(view);
    } else if (useEditorStore.getState().sheet === 'ai') {
      useEditorStore.getState().openSheet(null);
    }
    const remember = () => {
      const editor = useEditorStore.getState();
      if (editor.designId === designId && !editor.readOnly)
        useAiPanelStore.getState().rememberView(userId, designId, editor.sheet === 'ai');
    };
    const unsubscribeEditor = useEditorStore.subscribe((state, previous) => {
      if (state.sheet !== previous.sheet) remember();
    });
    const unsubscribePanel = useAiPanelStore.subscribe((state, previous) => {
      if (state.view !== previous.view) remember();
    });
    return () => { unsubscribeEditor(); unsubscribePanel(); };
  }, [designId, ready, userId]);
}
