import { gestureRuns, unfinishedWork } from './conflict/openWork';
import { useEditorStore } from './editor.store';

/**
 * PRO-V2-13: why the unfolding of a wall cannot be exported now (a text key), or null. A proposal is shown but is not in the scene. A door that is
 * not confirmed is in the room but not decided, and a column being edited is still in the room at its old place: the sheet would show neither
 * what the screen shows nor what is saved. Reads the stores; `subscribeOpenWork` says when to ask again.
 *
 * Its own file, without the drawing: the menu asks it in the first load.
 */
export function unfoldingBlockReason(): string | null {
  const { aiPhase, aiPreview } = useEditorStore.getState();
  if (aiPhase !== 'idle' || aiPreview !== null) return 'editor.unfolding.aiOpen';
  return unfinishedWork() || gestureRuns() ? 'editor.unfolding.draftOpen' : null;
}
