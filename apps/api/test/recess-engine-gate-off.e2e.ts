import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers/app';
import { createRecessWorld, type RecessWorld } from './helpers/recess-fixture';

/**
 * CV2-09a2 with the activation gate OFF (the default): stored positive depth, a positive category default and
 * a host capability are all inert, so server validation is exactly today's ordinary surface behaviour.
 */
describe('CV2-09a2 depth-1 recess engine, gate off', () => {
  let t: TestApp;
  let w: RecessWorld;
  const reasons = (v: { issues: { code: string; details?: { reason?: string } }[] }) =>
    v.issues.filter((i) => i.code === 'ANCHOR_SURFACE').map((i) => i.details?.reason);

  beforeAll(async () => {
    delete process.env.RECESS_ENABLED;
    t = await createTestApp();
    w = await createRecessWorld(t, 'cv2-09a2-off', { sinkCategoryDefault: 0.2 });
  });

  afterAll(async () => {
    try {
      await w?.cleanup();
    } finally {
      await t?.close();
    }
  });

  it('treats a basin with stored depth 0.2 as an ordinary guest: the top is valid, the recessed base is base-height', async () => {
    expect(await w.check(w.scene([w.hostItem(), w.sink('s', 0, 0, 0.9)]))).toMatchObject({ ok: true, issues: [] });
    expect(reasons(await w.check(w.scene([w.hostItem(), w.sink('s', 0, 0, 0.7)])))).toEqual(['base-height']);
  });

  it('keeps the ordinary 2 cm overhang, the legacy overlap warning and no cap or margin rules', async () => {
    // 0.83..0.87 would be a recess-margin/overhang case; ordinary support allows 2 cm of overhang (|lx| <= 1.02 - 0.15).
    expect(await w.check(w.scene([w.hostItem(), w.sink('s', 0.86, 0, 0.9)]))).toMatchObject({ ok: true, issues: [] });
    const overlap = await w.check(w.scene([w.hostItem(), w.sink('a', 0, 0, 0.9), w.sink('b', 0.2, 0, 0.9)]));
    expect(overlap.issues.map((i) => [i.code, i.severity, i.details?.kind])).toEqual([['ITEM_OVERLAP', 'WARNING', 'surface-guests']]);
    const five = [-0.8, -0.4, 0, 0.4, 0.8].map((lx, i) => w.sink(`c${i}`, lx, 0, 0.9));
    expect(await w.check(w.scene([w.hostItem(), ...five]))).toMatchObject({ ok: true, issues: [] });
  });
});
