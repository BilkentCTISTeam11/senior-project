import { afterEach, describe, expect, it } from 'vitest';
import { loadScenes } from './scenes';
import { runScene } from './run';
import { setArm } from './arms';

/** AI-29 step 3b: "does not fit" through the real pipeline (scripted FakeAi, no live calls). */
const scene = (id: string) => loadScenes().find((s) => s.id === id)!;
type U = { itemId?: string | null; category?: string; reason: string; fitReason?: string; explanation?: { code: string; en: string; tr: string } };
const unplacedOf = (r: Awaited<ReturnType<typeof runScene>>) => r.unplaced as U[];
afterEach(() => setArm('A'));

describe('AI-29 step 3b does not fit', () => {
  for (const id of ['a-cannot-fit', 'b-cannot-fit']) {
    it(`${id}: flag on places the lamp and explains the bed (ROOM_TOO_SMALL, Turkish and English)`, async () => {
      setArm('C');
      const r = await runScene(scene(id));
      expect(r.completed).toBe(true);
      expect(r.failure).toBeNull();
      const bed = unplacedOf(r).find((u) => u.category === 'yatak')!;
      expect(bed).toMatchObject({ reason: 'NO_FIT', fitReason: 'ROOM_TOO_SMALL' });
      expect(bed.explanation!.en).toContain('does not fit');
      expect(bed.explanation!.tr).toContain('sığmıyor');
      expect(r.finalScene.items.map((i) => i.productId)).toEqual(['yel-kavisli-lambader']);
      expect(r.measurements.newBlocks).toEqual([]);
      expect(unplacedOf(r).every((u) => !!u.explanation)).toBe(true);
    });
    it(`${id}: flag off has no fit reason or explanation`, async () => {
      setArm('A');
      const r = await runScene(scene(id));
      expect(unplacedOf(r).some((u) => u.fitReason || u.explanation)).toBe(false);
    });
  }

  it('a-small-bedroom and b-small-bedroom (bed + 2 nightstands in 2.9 x 3.8 m) are never declared unfit', async () => {
    setArm('C');
    for (const id of ['a-small-bedroom', 'b-small-bedroom']) {
      const r = await runScene(scene(id));
      expect(unplacedOf(r).some((u) => u.fitReason)).toBe(false);
      expect(r.completed).toBe(true);
    }
  });

  it('every item unfit: a proposal with no placement and the explanation, not NOTHING_PLACED', async () => {
    setArm('C');
    for (const id of ['a-cannot-fit', 'b-cannot-fit']) {
      const only = { ...scene(id), items: scene(id).items.filter((i) => i.productKey === 'yalin-cift-kisilik-yatak') };
      const r = await runScene(only);
      expect(r.completed).toBe(true);
      expect(unplacedOf(r)).toHaveLength(1);
      expect(unplacedOf(r)[0]).toMatchObject({ fitReason: 'ROOM_TOO_SMALL' });
      expect(r.finalScene.items).toHaveLength(0);
    }
  });
});
