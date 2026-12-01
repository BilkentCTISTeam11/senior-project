import { useEditorStore } from '../editor/editor.store';

/**
 * The chat tools (get_my_design, propose_*) read the SAVED design on the server. Edits the editor has not saved yet, such as a card
 * the user just applied (the idle autosave waits 10 s), are invisible to them: "there is no table in the design" while the table
 * stands in the room. So before a message of the open design goes out, the editor saves its unsaved edits. A failed save never blocks
 * the chat; it keeps working on the saved design, as before.
 */
export async function saveOpenDesignBeforeChat(designId: string | undefined): Promise<void> {
  const editor = useEditorStore.getState();
  if (!designId || editor.designId !== designId || !editor.dirty || editor.readOnly || !editor.flushDesignSave) return;
  try { await editor.flushDesignSave(); } catch { /* the chat answers from the saved design */ }
}
