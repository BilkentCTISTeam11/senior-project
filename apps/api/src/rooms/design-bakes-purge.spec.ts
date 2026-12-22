import { describe, expect, it, vi } from 'vitest';
import { purgeAccountBakes, purgeBakesOfDesigns } from './design-bakes-purge';

/** In-memory bucket + designs + design_bakes. `listKeys` honours the prefix the way StorageService does. */
function world(opts: { designs: { id: string; userId: string }[]; objects: string[]; bakes: { id: string; designId: string }[] }) {
  const objects = new Set(opts.objects);
  let bakes = [...opts.bakes];
  const listKeys = vi.fn(async (prefix: string) => [...objects].filter((k) => k.startsWith(prefix)));
  const deleteStrict = vi.fn(async (key: string) => {
    objects.delete(key);
  });
  const prisma = {
    design: {
      findMany: vi.fn(async (args: { where: { userId: string; id?: { gt: string } }; take: number }) =>
        opts.designs
          .filter((d) => d.userId === args.where.userId && (!args.where.id || d.id > args.where.id.gt))
          .sort((a, b) => a.id.localeCompare(b.id))
          .slice(0, args.take)
          .map((d) => ({ id: d.id })),
      ),
    },
    designBake: {
      deleteMany: vi.fn(async (args: { where: { designId: string } }) => {
        const before = bakes.length;
        bakes = bakes.filter((b) => b.designId !== args.where.designId);
        return { count: before - bakes.length };
      }),
    },
  };
  return { prisma: prisma as never, storage: { listKeys, deleteStrict }, objects, bakes: () => bakes, raw: prisma };
}

describe('S9 KVKK: purgeAccountBakes', () => {
  it('lists each design prefix, deletes every object (rowless orphans too), then the rows; another account is untouched', async () => {
    const w = world({
      designs: [
        { id: 'd1', userId: 'u1' },
        { id: 'd2', userId: 'u1' },
        { id: 'd9', userId: 'u2' },
      ],
      objects: [
        'bakes/d1/b1/day-shell.webp',
        'bakes/d1/b1/night-shell.webp',
        'bakes/d2/orphan/day-shell.webp', // no row: an upload that never committed
        'bakes/d9/b9/day-shell.webp',
        'bakes/d10/x/day-shell.webp', // a sibling prefix of d1 must not match `bakes/d1/`
      ],
      bakes: [
        { id: 'b1', designId: 'd1' },
        { id: 'b9', designId: 'd9' },
      ],
    });
    const result = await purgeAccountBakes(w.prisma, w.storage, 'u1');

    expect(result).toEqual({ purge: 'done', objects: 3, bakes: 1, failed: 0 });
    expect([...w.objects].sort()).toEqual(['bakes/d10/x/day-shell.webp', 'bakes/d9/b9/day-shell.webp']);
    expect(w.bakes()).toEqual([{ id: 'b9', designId: 'd9' }]);
    expect(w.storage.listKeys).toHaveBeenCalledWith('bakes/d1/');
    expect(w.storage.listKeys).not.toHaveBeenCalledWith('bakes/d9/');
  });

  it('a failed delete keeps that design rows and reports pending; a rerun finishes (idempotent)', async () => {
    const w = world({
      designs: [
        { id: 'd1', userId: 'u1' },
        { id: 'd2', userId: 'u1' },
      ],
      objects: ['bakes/d1/b1/day-shell.webp', 'bakes/d1/b1/night-shell.webp', 'bakes/d2/b2/day-shell.webp'],
      bakes: [
        { id: 'b1', designId: 'd1' },
        { id: 'b2', designId: 'd2' },
      ],
    });
    const real = w.storage.deleteStrict.getMockImplementation()!;
    w.storage.deleteStrict.mockImplementation(async (key: string) => {
      if (key === 'bakes/d1/b1/night-shell.webp') throw new Error('storage down');
      return real(key);
    });
    expect(await purgeAccountBakes(w.prisma, w.storage, 'u1')).toEqual({ purge: 'pending', objects: 2, bakes: 1, failed: 1 });
    expect(w.bakes()).toEqual([{ id: 'b1', designId: 'd1' }]);

    w.storage.deleteStrict.mockImplementation(real);
    expect(await purgeAccountBakes(w.prisma, w.storage, 'u1')).toEqual({ purge: 'done', objects: 1, bakes: 1, failed: 0 });
    expect(w.bakes()).toEqual([]);
    expect(w.objects.size).toBe(0);
  });

  it('a prefix that cannot be listed changes nothing for that design and is pending', async () => {
    const w = world({ designs: [{ id: 'd1', userId: 'u1' }], objects: ['bakes/d1/b1/day-shell.webp'], bakes: [{ id: 'b1', designId: 'd1' }] });
    w.storage.listKeys.mockRejectedValueOnce(new Error('403'));
    expect(await purgeAccountBakes(w.prisma, w.storage, 'u1')).toEqual({ purge: 'pending', objects: 0, bakes: 0, failed: 1 });
    expect(w.bakes()).toHaveLength(1);
    expect(w.raw.designBake.deleteMany).not.toHaveBeenCalled();
  });

  it('pages through more designs than one page', async () => {
    const designs = Array.from({ length: 450 }, (_, i) => ({ id: `d${String(i).padStart(4, '0')}`, userId: 'u1' }));
    const w = world({ designs, objects: designs.map((d) => `bakes/${d.id}/b/day-shell.webp`), bakes: [] });
    expect(await purgeAccountBakes(w.prisma, w.storage, 'u1')).toEqual({ purge: 'done', objects: 450, bakes: 0, failed: 0 });
    expect(w.raw.design.findMany).toHaveBeenCalledTimes(3);
  });
});

describe('S9: purgeBakesOfDesigns', () => {
  it('dedupes ids and is done with nothing to purge', async () => {
    const w = world({ designs: [], objects: [], bakes: [] });
    expect(await purgeBakesOfDesigns(w.prisma, w.storage, ['d1', 'd1'])).toEqual({ purge: 'done', objects: 0, bakes: 0, failed: 0 });
    expect(w.storage.listKeys).toHaveBeenCalledTimes(1);
  });
});
