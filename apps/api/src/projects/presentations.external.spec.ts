import { describe, expect, it, vi } from 'vitest';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix } from './presentation.views';
import { MAX_PRESENTATIONS, PresentationsService } from './presentations.service';

/** PRO-V1-8 part 2 (docs/tasks/pro/PRO-V1-8-external-products.md section 7): publishing a design with off-platform products. */
const PREFIX = presentationPrefix('u', 'p');
const A = 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001';
const B = 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000002';
const uuidOf = (id: string) => id.slice('external:'.length);
const META = JSON.stringify({ homeDesignId: '0a8f3f0e-6a0b-4c1d-8e2f-0000000000aa', title: 'Sunum' });
type Row = { id: string; photoKey: string | null; projectId: string };

function setup({ rows, copy, failCreate, versions = 0 }: { rows: Row[]; copy?: (source: string, destination: string) => Promise<string>; failCreate?: boolean; versions?: number }) {
  const stored = new Set<string>();
  const recorded: unknown[] = [];
  const storage = {
    put: vi.fn(async (key: string) => { stored.add(key); return `https://cdn/${key}`; }),
    delete: vi.fn(async (key: string) => { stored.delete(key); }),
    deleteStrict: vi.fn(async (key: string) => { stored.delete(key); }),
    copyPresentationObject: vi.fn(async (source: string, destination: string) => {
      if (copy) return copy(source, destination);
      stored.add(destination);
      return `https://cdn/${destination}`;
    }),
  };
  const find = vi.fn(async ({ where }: { where: { id: { in: string[] }; project: { userId: string } } }) =>
    rows.filter((r) => where.id.in.includes(r.id) && where.project.userId === 'u' && r.photoKey));
  let snapshot: Record<string, unknown> = {};
  const line = (productId: string, name: string, unitPrice: number | null) => ({ productId, name, quantity: 1, unitPrice, total: unitPrice });
  const external = { lines: [line(A, 'Mermer sehpa', 1500), line(B, 'Antika ayna', null)], subtotal: 1500, unpricedCount: 1 };
  const roomCost = { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], runLines: [], vendors: [], total: 200, itemCount: 0, unpriced: [], external };
  const prisma = {
    project: { findFirst: vi.fn(async () => ({ id: 'p' })), update: vi.fn() },
    homeDesign: { findFirst: vi.fn(async () => ({ id: 'set', name: 'Set', home: { name: 'Ev', spaces: [] } })) },
    projectPresentation: {
      count: vi.fn(async () => 0), aggregate: vi.fn(async () => ({ _count: versions, _max: { version: null } })),
      create: vi.fn(async ({ data }: { data: { snapshot: Record<string, unknown> } }) => {
        if (failCreate) throw new Error('database down');
        snapshot = data.snapshot;
        return { version: 1, title: 'Sunum', note: null, snapshot, publishedAt: new Date(0), lastResponseAt: null, designerSeenAt: null };
      }),
    },
    room: { findMany: vi.fn(async () => [{ id: 'r1', name: 'Salon' }]) },
    productImage: { findMany: vi.fn(async () => []) },
    externalProduct: { findMany: find },
    $queryRaw: vi.fn(async () => [{ id: 'p' }]),
    // The records of files that still have to go: (bucket, target) for each.
    $executeRaw: vi.fn(async (_sql: unknown, rows: { values: unknown[] }) => { recorded.push(...rows.values.filter((v) => v !== 'PUBLIC')); return 1; }),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const service = new PresentationsService(
    prisma as never, { assertUser: vi.fn() } as never,
    { cost: vi.fn(async () => ({ currency: 'TRY', total: 200, external, rooms: [{ roomId: 'r1', total: 200, cost: roomCost }] })) } as never,
    storage as never, {} as never, {} as never, new PendingFileDeletionsService(prisma as never, storage as never, {} as never),
  );
  return { service, storage, stored, recorded, find, snapshot: () => snapshot };
}
const photo = (id: string, over: Partial<Row> = {}): Row => ({ id: uuidOf(id), photoKey: `${PREFIX}product-photos/${uuidOf(id)}.webp`, projectId: 'p', ...over });

describe('PRO-V1-8: publishing off-platform products', () => {
  it('copies each photo into the version\'s folder; the snapshot never names the product\'s own file or id', async () => {
    const s = setup({ rows: [photo(A), photo(B, { photoKey: null })] });
    const view = await s.service.publish('u', 'p', META, {});
    const [source, destination, type, cache] = s.storage.copyPresentationObject.mock.calls[0] as unknown as string[];
    expect(source).toBe(photo(A).photoKey);
    expect(destination).toMatch(new RegExp(`^${PREFIX}[0-9a-f-]{36}/product-1\\.webp$`));
    expect([type, cache]).toEqual(['image/webp', 'public, max-age=86400']);
    expect(view).toMatchObject({ total: 1700, unpricedCount: 1, rooms: [{ total: 1700, items: [{ external: true, imageUrl: `https://cdn/${destination}` }, { priceMissing: true, imageUrl: null }] }] });
    expect(view).not.toHaveProperty('photosLeftOut');
    expect(view).not.toHaveProperty('photosOtherProject');
    const text = JSON.stringify(s.snapshot());
    for (const secret of ['product-photos', uuidOf(A), uuidOf(B)]) expect(text).not.toContain(secret);
  });

  it('a photo that cannot be copied is left out and counted, its half-made copy is deleted and recorded, and the version is published', async () => {
    const s = setup({ rows: [photo(A), photo(B)], copy: async (source, destination) => { if (source.includes(uuidOf(A))) throw new Error('gone'); return `https://cdn/${destination}`; } });
    const view = await s.service.publish('u', 'p', META, {});
    expect(view.photosLeftOut).toBe(1);
    expect(view.rooms[0]!.items.map((i) => i.imageUrl)).toEqual([null, expect.stringMatching(/product-2\.webp$/)]);
    expect(s.storage.deleteStrict).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/product-1\.webp$/));
    expect(s.storage.delete).not.toHaveBeenCalled();
    expect(s.recorded).toEqual([expect.stringMatching(/product-1\.webp$/)]);
    expect(s.snapshot()).not.toHaveProperty('photosLeftOut');
  });

  it('reads the key only from the owner\'s row, and copies nothing out of another project (counted apart, with its reason)', async () => {
    const s = setup({ rows: [photo(A, { projectId: 'other' })] });
    const view = await s.service.publish('u', 'p', META, {});
    expect(view.photosOtherProject).toBe(1);
    expect(view).not.toHaveProperty('photosLeftOut');
    expect(s.snapshot()).not.toHaveProperty('photosOtherProject');
    expect(s.find.mock.calls[0]![0].where).toEqual({ id: { in: [uuidOf(A), uuidOf(B)] }, project: { userId: 'u' }, photoKey: { not: null } });
    expect(s.storage.copyPresentationObject).not.toHaveBeenCalled();
  });

  it('a refused publish deletes its copies at once', async () => {
    const s = setup({ rows: [photo(A), photo(B)], versions: MAX_PRESENTATIONS });
    await expect(s.service.publish('u', 'p', META, {})).rejects.toMatchObject({ response: { code: 'PRESENTATION_LIMIT' } });
    expect(s.storage.copyPresentationObject).toHaveBeenCalledTimes(2);
    expect([[...s.stored], s.recorded]).toEqual([[], []]);
  });

  it('a publish whose end is not known keeps its copies and records them for the daily job', async () => {
    const s = setup({ rows: [photo(A), photo(B)], failCreate: true });
    await expect(s.service.publish('u', 'p', META, {})).rejects.toThrow('database down');
    expect(s.storage.copyPresentationObject).toHaveBeenCalledTimes(2);
    expect(s.storage.deleteStrict).not.toHaveBeenCalled();
    expect([...s.stored]).toEqual([expect.stringMatching(/product-1\.webp$/), expect.stringMatching(/product-2\.webp$/)]);
    expect(s.recorded).toEqual([...s.stored]);
  });
});
