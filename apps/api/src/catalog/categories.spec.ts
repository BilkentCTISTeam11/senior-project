import { describe, expect, it, vi } from 'vitest';
import { CategoriesController } from './categories.controller';
import { RoomType } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

const row = (id: string, parentId: string | null, depth: number, roomTypes: RoomType[], status = 'ACTIVE') => ({
  id, name: id, nameEn: null, slug: id, parentId, depth, roomTypes, status,
});

/** The two count queries of `categoryGroupCounts` in call order: standalone products per category, then (category, family) pairs. */
const counts = (singles: { categoryId: string; count: bigint }[], families: { categoryId: string; familyId: string }[]) =>
  vi.fn().mockResolvedValueOnce(singles).mockResolvedValueOnce(families);

describe('category effective room types', () => {
  it('unions own, ancestor own and descendant own tags in enum order without siblings', async () => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([
        row('leaf', 'branch', 2, ['BEDROOM']),
        row('branch', 'root', 1, ['LIVING']),
        row('root', null, 0, ['OFFICE']),
        row('sibling', 'root', 1, ['KITCHEN']),
      ]) },
      $queryRaw: counts([], []),
    };
    const root = (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
    expect(root.roomTypes).toEqual(['LIVING', 'KITCHEN', 'BEDROOM', 'OFFICE']);
    expect(root.children[0]!.roomTypes).toEqual(['LIVING', 'BEDROOM', 'OFFICE']);
    expect(root.children[0]!.children[0]!.roomTypes).toEqual(['LIVING', 'BEDROOM', 'OFFICE']);
    expect(root.children[1]!.roomTypes).toEqual(['KITCHEN', 'OFFICE']);
  });

  it('excludes hidden subtrees from tags and counts regardless of row order', async () => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([
        row('hidden-leaf', 'hidden', 2, ['LAUNDRY']),
        row('root', null, 0, []),
        row('hidden', 'root', 1, ['KITCHEN'], 'HIDDEN'),
      ]) },
      $queryRaw: counts([{ categoryId: 'hidden-leaf', count: 3n }], [{ categoryId: 'hidden-leaf', familyId: 'f' }]),
    };
    const root = (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
    expect(root.roomTypes).toEqual([]);
    expect(root.children).toEqual([]);
    expect(root.productCount).toBe(0);
  });
});

describe('category counts are distinct cards (CV2-05v-2b)', () => {
  const tree = async (singles: { categoryId: string; count: bigint }[], families: { categoryId: string; familyId: string }[]) => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue([row('root', null, 0, []), row('a', 'root', 1, []), row('b', 'root', 1, []), row('c', 'a', 2, [])]) },
      $queryRaw: counts(singles, families),
    };
    return (await new CategoriesController(prisma as unknown as PrismaService).tree())[0]!;
  };
  const by = (root: Awaited<ReturnType<typeof tree>>) => ({
    root: root.productCount,
    a: root.children.find((n) => n.id === 'a')!.productCount,
    b: root.children.find((n) => n.id === 'b')!.productCount,
    c: root.children.find((n) => n.id === 'a')!.children[0]!.productCount,
  });

  it('adds standalone products up the tree exactly like before', async () => {
    expect(by(await tree([{ categoryId: 'root', count: 1n }, { categoryId: 'a', count: 2n }, { categoryId: 'c', count: 4n }, { categoryId: 'b', count: 8n }], []))).toEqual({ root: 15, a: 6, b: 8, c: 4 });
  });

  it('counts a family split across leaves once at every ancestor and never as the sum of the children', async () => {
    const root = await tree(
      [{ categoryId: 'a', count: 1n }],
      [{ categoryId: 'c', familyId: 'f1' }, { categoryId: 'b', familyId: 'f1' }, { categoryId: 'b', familyId: 'f2' }, { categoryId: 'a', familyId: 'f1' }],
    );
    // a: 1 standalone + {f1} (own and via c) = 2; c: {f1} = 1; b: {f1, f2} = 2; root: 1 + {f1, f2} = 3 (not 2 + 2)
    expect(by(root)).toEqual({ root: 3, a: 2, b: 2, c: 1 });
  });
});

describe('CV2-16a gated categories (hidden until 2 cards)', () => {
  const slugRow = (slug: string, parentId: string | null, depth: number, status = 'ACTIVE') => ({
    id: slug, name: slug, nameEn: null, slug, parentId, depth, roomTypes: [] as RoomType[], status,
  });
  const rows = [
    slugRow('aydinlatma', null, 0),
    slugRow('spot', 'aydinlatma', 1),
    slugRow('lineer-armatur', 'aydinlatma', 1),
    slugRow('tasarim-uygulamalari', null, 0),
    slugRow('led-profil', 'tasarim-uygulamalari', 1),
    slugRow('baslik-duvari', 'tasarim-uygulamalari', 1),
    slugRow('yuzey-malzemeleri', null, 0),
    slugRow('parke', 'yuzey-malzemeleri', 1),
    slugRow('zemin-kaplama', 'yuzey-malzemeleri', 1),
  ];
  const tree = async (
    singles: { categoryId: string; count: bigint }[],
    families: { categoryId: string; familyId: string }[] = [],
    sparse?: string,
    statusOf: Record<string, string> = {},
  ) => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue(rows.map((r) => ({ ...r, status: statusOf[r.slug] ?? r.status }))) },
      $queryRaw: counts(singles, families),
    };
    return new CategoriesController(prisma as unknown as PrismaService).tree(sparse);
  };
  const slugs = (nodes: Awaited<ReturnType<typeof tree>>): string[] => nodes.flatMap((n) => [n.slug, ...slugs(n.children)]);

  it('drops a gated leaf with 0 or 1 card and shows it from 2; a gated root without a visible child goes too', async () => {
    const none = slugs(await tree([]));
    expect(none).toEqual(['aydinlatma', 'spot', 'yuzey-malzemeleri', 'parke']);
    const one = slugs(await tree([{ categoryId: 'lineer-armatur', count: 1n }, { categoryId: 'led-profil', count: 1n }]));
    expect(one).not.toContain('lineer-armatur');
    expect(one).not.toContain('tasarim-uygulamalari');
    const two = await tree([{ categoryId: 'lineer-armatur', count: 2n }, { categoryId: 'led-profil', count: 2n }]);
    expect(slugs(two)).toEqual([
      'aydinlatma', 'spot', 'lineer-armatur', 'tasarim-uygulamalari', 'led-profil', 'yuzey-malzemeleri', 'parke',
    ]);
    // Counts are not recomputed: the root keeps the cards of its visible leaf only because baslik-duvari has none.
    expect(two.find((n) => n.slug === 'tasarim-uygulamalari')!.productCount).toBe(2);
  });

  it('a gated root with 2 cards spread over two thin leaves is still dropped (no visible child)', async () => {
    const out = slugs(await tree([{ categoryId: 'led-profil', count: 1n }, { categoryId: 'baslik-duvari', count: 1n }]));
    expect(out).not.toContain('tasarim-uygulamalari');
  });

  it('counts cards: one family of 30 colourways keeps a leaf hidden, a second card shows it', async () => {
    const family = [{ categoryId: 'zemin-kaplama', familyId: 'f1' }];
    expect(slugs(await tree([], family))).not.toContain('zemin-kaplama');
    expect(slugs(await tree([{ categoryId: 'zemin-kaplama', count: 1n }], family))).toContain('zemin-kaplama');
    expect(slugs(await tree([], [...family, { categoryId: 'zemin-kaplama', familyId: 'f2' }]))).toContain('zemin-kaplama');
  });

  it('sparse=1 returns the gated nodes too; any other value is the public tree', async () => {
    const sparse = slugs(await tree([], [], '1'));
    for (const r of rows) expect(sparse).toContain(r.slug);
    expect(slugs(await tree([], [], 'true'))).not.toContain('lineer-armatur');
  });

  it('HIDDEN wins over the threshold and over sparse', async () => {
    const out = slugs(await tree([{ categoryId: 'lineer-armatur', count: 5n }], [], '1', { 'lineer-armatur': 'HIDDEN' }));
    expect(out).not.toContain('lineer-armatur');
  });

  it('non-gated categories are unchanged, even when empty', async () => {
    const out = slugs(await tree([]));
    expect(out).toContain('spot');
    expect(out).toContain('parke');
  });
});

describe('CV2-22 gated categories (root > sector group > leaf, hidden until 2 cards)', () => {
  const slugRow = (slug: string, parentId: string | null, depth: number, roomTypes: RoomType[] = [], status = 'ACTIVE') => ({
    id: slug, name: slug, nameEn: null, slug, parentId, depth, roomTypes, status,
  });
  const rows = [
    slugRow('dekorasyon', null, 0, ['LIVING']),
    slugRow('kirlent', 'dekorasyon', 1, ['LIVING']),
    slugRow('yastik', 'dekorasyon', 1, ['BEDROOM', 'HOSPITALITY']),
    slugRow('yapi-elemanlari', null, 0),
    slugRow('priz-anahtar', 'yapi-elemanlari', 1, ['GYM', 'WAREHOUSE']),
    slugRow('ticari-mekan', null, 0),
    slugRow('kafe-restoran', 'ticari-mekan', 1),
    slugRow('banket', 'kafe-restoran', 2, ['HOSPITALITY', 'DINING']),
    slugRow('spor-salonu', 'ticari-mekan', 1),
    slugRow('kardiyo-aleti', 'spor-salonu', 2, ['GYM']),
    slugRow('muzik', null, 0),
    slugRow('piyano', 'muzik', 1, ['LIVING']),
  ];
  const tree = async (
    singles: { categoryId: string; count: bigint }[],
    families: { categoryId: string; familyId: string }[] = [],
    sparse?: string,
    statusOf: Record<string, string> = {},
  ) => {
    const prisma = {
      category: { findMany: vi.fn().mockResolvedValue(rows.map((r) => ({ ...r, status: statusOf[r.slug] ?? r.status }))) },
      $queryRaw: counts(singles, families),
    };
    return new CategoriesController(prisma as unknown as PrismaService).tree(sparse);
  };
  const slugs = (nodes: Awaited<ReturnType<typeof tree>>): string[] => nodes.flatMap((n) => [n.slug, ...slugs(n.children)]);
  const cards = (categoryId: string, count: bigint) => ({ categoryId, count });

  it('the public tree hides every new node while thin: leaves, groups and both roots vanish; non-gated parents stay', async () => {
    const out = slugs(await tree([]));
    expect(out).toEqual(['dekorasyon', 'kirlent', 'yapi-elemanlari']);
    for (const gone of ['yastik', 'priz-anahtar', 'ticari-mekan', 'kafe-restoran', 'banket', 'spor-salonu', 'kardiyo-aleti', 'muzik', 'piyano'])
      expect(out).not.toContain(gone);
  });

  it('a depth-2 leaf with 0 or 1 card stays hidden; with 2 cards its group and root reappear, an empty sibling group does not', async () => {
    expect(slugs(await tree([cards('banket', 1n)]))).not.toContain('ticari-mekan');
    const out = slugs(await tree([cards('banket', 2n)]));
    expect(out).toEqual(['dekorasyon', 'kirlent', 'yapi-elemanlari', 'ticari-mekan', 'kafe-restoran', 'banket']);
    expect(out).not.toContain('spor-salonu');
  });

  it('cards are products plus distinct families, and one thin leaf next to a full one is dropped alone', async () => {
    expect(slugs(await tree([], [{ categoryId: 'kardiyo-aleti', familyId: 'f1' }]))).not.toContain('kardiyo-aleti');
    const out = slugs(await tree([cards('kardiyo-aleti', 1n)], [{ categoryId: 'kardiyo-aleti', familyId: 'f1' }]));
    expect(out).toContain('kardiyo-aleti');
    expect(out).toContain('spor-salonu');
    expect(out).toContain('ticari-mekan');
    const two = slugs(await tree([cards('piyano', 2n), cards('banket', 1n)]));
    expect(two).toContain('muzik');
    expect(two).toContain('piyano');
    expect(two).not.toContain('banket');
  });

  it('a bedding leaf under the ungated dekorasyon hides below 2 cards and shows from 2, while dekorasyon always stays', async () => {
    expect(slugs(await tree([cards('yastik', 1n)]))).not.toContain('yastik');
    const out = slugs(await tree([cards('yastik', 2n)]));
    expect(out).toContain('yastik');
    expect(out).toContain('dekorasyon');
    expect(out).toContain('kirlent');
  });

  it('sparse=1 returns all of them; HIDDEN wins over the threshold and over sparse', async () => {
    const sparse = slugs(await tree([], [], '1'));
    for (const r of rows) expect(sparse).toContain(r.slug);
    const hidden = slugs(await tree([cards('banket', 5n)], [], '1', { 'kafe-restoran': 'HIDDEN' }));
    expect(hidden).not.toContain('kafe-restoran');
    expect(hidden).not.toContain('banket');
    expect(slugs(await tree([cards('banket', 5n)], [], undefined, { banket: 'HIDDEN' }))).not.toContain('banket');
  });

  it('accepted behaviour: a visible ancestor shows the room-type tags of its thin new leaves (roll-up runs before the gate)', async () => {
    const yapi = (await tree([])).find((n) => n.slug === 'yapi-elemanlari')!;
    expect(yapi.children).toEqual([]);
    expect(yapi.roomTypes).toEqual(['WAREHOUSE', 'GYM'].sort((a, b) => Object.values(RoomType).indexOf(a as RoomType) - Object.values(RoomType).indexOf(b as RoomType)));
    const deko = (await tree([])).find((n) => n.slug === 'dekorasyon')!;
    expect(deko.roomTypes).toEqual(['LIVING', 'BEDROOM', 'HOSPITALITY']);
  });
});
