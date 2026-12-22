import { beforeEach, expect, it, vi } from 'vitest';
import { useEditorStore } from '../editor/editor.store';
import { saveOpenDesignBeforeChat } from './saveBeforeChat';

const flush = vi.fn<() => Promise<string | null>>();
beforeEach(() => {
  flush.mockReset().mockResolvedValue(null);
  useEditorStore.setState({ designId: 'd1', dirty: true, readOnly: false, flushDesignSave: flush });
});
it('saves the unsaved edits of the open design before a chat message', async () => {
  await saveOpenDesignBeforeChat('d1');
  expect(flush).toHaveBeenCalledOnce();
});
it.each([
  ['nothing unsaved', { dirty: false }],
  ['another design is open', { designId: 'other' }],
  ['a read-only design', { readOnly: true }],
  ['no editor save is registered', { flushDesignSave: undefined }],
])('does not save when %s', async (_name, state) => {
  useEditorStore.setState(state);
  await saveOpenDesignBeforeChat('d1');
  expect(flush).not.toHaveBeenCalled();
});
it('does nothing without a design id, and a failed save never throws', async () => {
  await saveOpenDesignBeforeChat(undefined);
  expect(flush).not.toHaveBeenCalled();
  flush.mockRejectedValue(new Error('offline'));
  await expect(saveOpenDesignBeforeChat('d1')).resolves.toBeUndefined();
});
