import { describe, expect, it } from 'vitest';
import { PhotoModelService } from './photo-model.service';

/** OC-36: no round is charged while a money ceiling has no room for its next call. */
describe('the budget question before a round is charged', () => {
  const ask = (ai: unknown) => {
    const service = Object.assign(Object.create(PhotoModelService.prototype) as { assertBudgetRoom(vendorId: string): Promise<void> }, { ai, log: { warn: () => undefined } });
    return service.assertBudgetRoom('v');
  };
  const open = { app: false, capture: false, vendor: false, build: false };

  it('refuses with PHOTO_MODEL_PAUSED at any ceiling, and lets a round pass when there is room or the look-ahead fails', async () => {
    for (const name of Object.keys(open)) {
      await expect(ask({ captureCeilings: async () => ({ ...open, [name]: true }) })).rejects.toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_PAUSED' } });
    }
    await expect(ask({ captureCeilings: async () => open })).resolves.toBeUndefined();
    await expect(ask({ captureCeilings: async () => { throw new Error('db'); } })).resolves.toBeUndefined();
  });
});
