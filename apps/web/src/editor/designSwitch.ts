import i18n from '../i18n';
import { useEditorStore } from './editor.store';

/**
 * Task 68 (RoomPlan P3-7 S5): the helper a host calls before it navigates the editor from `/editor/A` to `/editor/B`
 * (`EditorPage` stays mounted, `load()` then replaces the store). It never navigates and never opens UI: the caller
 * awaits it, shows its own message on failure, and on success calls `navigate` at once.
 *
 * Contract:
 * - `expectedDesignId` is the design the caller believes is open (A). The result is `ok` only when the store holds
 *   exactly that design, no AI proposal is pending and nothing is unsaved afterwards (`dirty` is read AFTER the flush:
 *   it stays true while a save is in flight and `markSaved` compares against the scene that was sent).
 * - A clean store is ok without any request. A dirty store is saved through `flushDesignSave` (the page's save path);
 *   if the page is not mounted or is mid-load (`flushDesignSave` undefined) a dirty store fails.
 * - A save already in flight makes the flush answer with the `editor.roomHeight.designSaveBusy` text: only that answer
 *   is retried (150 ms x 3^n, at most 3 retries, like `usePlaceProduct`), then it fails with that text.
 * - Failures: the text of the failed save (409 is `t('editor.conflict')`), `t('editor.switch.notReady')` when the store
 *   holds another design than expected, `t('editor.switch.unsaved')` when a flush returned null but the store is still
 *   dirty or an AI proposal is pending.
 * - Navigating drops the undo/redo history of A (`load()` of B resets it).
 * - An edit made after the flush resolved and before the navigation is lost; the helper cannot prevent it, so call
 *   it and navigate synchronously after the await.
 */
export type SwitchResult = { ok: true } | { ok: false; message: string };

const fail = (message: string): SwitchResult => ({ ok: false, message });

export async function flushBeforeSwitch(expectedDesignId: string): Promise<SwitchResult> {
  const store = () => useEditorStore.getState();
  const notReady = () => fail(i18n.t('editor.switch.notReady'));
  const unsaved = () => fail(i18n.t('editor.switch.unsaved'));
  if (store().designId !== expectedDesignId) return notReady();
  if (store().aiPhase === 'pending') return unsaved();
  if (store().dirty) {
    const flush = store().flushDesignSave;
    if (!flush) return unsaved();
    const busy = i18n.t('editor.roomHeight.designSaveBusy');
    for (let attempt = 0; ; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 150 * 3 ** (attempt - 1)));
      const answer = await flush({ noNavigate: true });
      if (answer === null) break;
      if (answer !== busy || attempt >= 3) return fail(answer);
    }
  }
  // After the awaits: the store may have moved on, a late edit may have made it dirty again.
  if (store().designId !== expectedDesignId) return notReady();
  if (store().aiPhase === 'pending' || store().dirty) return unsaved();
  return { ok: true };
}
