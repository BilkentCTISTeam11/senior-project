import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ModularConnector, type ModularModuleType } from '@keyif/scene-schema';
import { AppConfigService } from '../src/config/app-config.service';
import { adminToken, bearer, createTestApp, registerUser, registerVendor, type TestApp, unique } from './helpers/app';

// Each case registers a throw-away vendor; the registration throttle (5/min) is not what this suite tests (as in MOD-1b).
vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * MOD-8 part A against a real database: `GET /products?collapseSeries=true` lists one card per ACTIVE modular system with its
 * `modular.series` block, and nothing changes without the parameter or with MODULAR_ENABLED off. Every case has its own approved
 * vendor and lists `vendor=<slug>`, so totals are exact. Own fixtures only (a "bagley-like" system as in MOD-1b); everything is
 * removed at the end (published systems through the same guarded clean-up as modular-systems.e2e.ts).
 */
describe('MOD-8 series card (API)', () => {
  const stamp = unique('mod8').toLowerCase();
  const api = '/api/v1';
  const flags = { MODULAR_ENABLED: true };
  const emails: string[] = [];
  const vendorIds: string[] = [];
  let t: TestApp;
  let admin: string;
  let categoryId: string;
  let seq = 0;

  // ───────────────────────── fixture ─────────────────────────

  const connectors = (type: ModularModuleType, w: number, d: number): ModularConnector[] => {
    const left: ModularConnector = { key: 'l', x: -w / 2, z: -d / 2, side: 'LEFT', profile: 'bagley' };
    const right: ModularConnector = { key: 'r', x: w / 2, z: -d / 2, side: 'RIGHT', profile: 'bagley' };
    switch (type) {
      case 'ARM_LEFT': return [right];
      case 'ARM_RIGHT': return [left];
      case 'CORNER': return [left, { key: 'f', x: w / 2, z: d / 2, side: 'FRONT', profile: 'bagley', mates: 'LEFT' }];
      default: return [left, right];
    }
  };
  const MODULES: [string, ModularModuleType, number, number][] = [
    ['laf-loveseat', 'ARM_LEFT', 1.388, 0.991],
    ['armless-chair', 'ARMLESS', 0.674, 1.02],
    ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991],
    ['laf-sofa', 'ARM_LEFT', 1.962, 1.034],
    ['corner', 'CORNER', 1.084, 1.146],
    ['armless-sofa', 'ARMLESS', 2.092, 1.127],
  ];
  const payload = {
    payloadVersion: 1,
    modules: MODULES.map(([key, moduleType, w, d]) => ({ key, moduleType, labelTr: key, labelEn: key, footprint: { w, d }, connectors: connectors(moduleType, w, d) })),
    finishes: [
      { key: 'dove', labelTr: 'Güvercin', labelEn: 'Dove', colourHex: '#aabbcc' },
      { key: 'linen', labelTr: 'Keten', labelEn: 'Linen' },
      { key: 'velvet', labelTr: 'Kadife', labelEn: 'Velvet', colourHex: '#552233' },
    ],
    presets: [
      { key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'raf-loveseat'] },
      { key: 'l-right', labelTr: 'L sağ', shape: 'L_RIGHT', chain: ['laf-sofa', 'corner', 'raf-loveseat'] },
    ],
    rules: { maxModules: 8, openEnd: 'WARN' },
  };
  /**
   * The mapping: dove covers both presets (ACTIVE needs it), linen builds "straight", velvet maps only the corner (builds no
   * preset, so it is never a dot). Prices make the cheapest module the armless chair in dove (1500).
   */
  const MAPPING: [module: string, finish: string, price: number][] = [
    ['laf-loveseat', 'dove', 3000], ['armless-chair', 'dove', 1500], ['raf-loveseat', 'dove', 3000], ['laf-sofa', 'dove', 4000], ['corner', 'dove', 2500],
    ['laf-loveseat', 'linen', 3100], ['armless-chair', 'linen', 1600], ['raf-loveseat', 'linen', 3100],
    ['corner', 'velvet', 2600],
  ];

  interface Vendor { id: string; slug: string }

  async function approvedVendor(): Promise<Vendor> {
    const v = await registerVendor(t, `MOD8 ${stamp} ${seq++}`);
    emails.push(v.email);
    const profile = await t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } }, select: { id: true, slug: true } });
    await t.http().post(`${api}/admin/vendors/${profile.id}/approve`).set(bearer(admin)).send({}).expect(201);
    vendorIds.push(profile.id);
    return profile;
  }

  async function product(vendor: Vendor, moduleKey: string | null, price: number, extra: Record<string, unknown> = {}) {
    const row = MODULES.find(([k]) => k === moduleKey);
    const n = seq++;
    return (await t.prisma.product.create({
      data: {
        vendorId: vendor.id, categoryId, name: `${moduleKey ?? 'plain'} ${stamp} ${n}`, slug: `${stamp}-${moduleKey ?? 'plain'}-${n}`,
        price, width: row ? row[2] : 1, depth: row ? row[3] : 1, height: 0.9, status: 'ACTIVE', kind: 'OBJECT', ...extra,
      },
      select: { id: true },
    })).id;
  }

  const version = async (id: string) => (await t.prisma.modularSystem.findUniqueOrThrow({ where: { id } })).contentVersion;
  const patch = async (id: string, status: 'ACTIVE' | 'HIDDEN') =>
    t.http().patch(`${api}/admin/modular-systems/${id}`).set(bearer(admin)).send({ contentVersion: await version(id), status }).expect(200);

  /** A system of `vendor` with revision 1 and the whole MAPPING (fresh products); returns its id and `module:finish` -> product. */
  async function system(vendor: Vendor, { active = true, place = {} as Record<string, number> } = {}) {
    const created = await t.http().post(`${api}/admin/modular-systems`).set(bearer(admin))
      .send({ vendorId: vendor.id, name: `Bagley ${stamp} ${seq}`, slug: `bagley-${stamp}-${seq++}`, categoryId }).expect(201);
    const id = created.body.id as string;
    await t.http().post(`${api}/admin/modular-systems/${id}/revisions`).set(bearer(admin)).send({ baseRev: null, payload }).expect(201);
    const products = new Map<string, string>();
    for (const [moduleKey, finishKey, price] of MAPPING) {
      const key = `${moduleKey}:${finishKey}`;
      products.set(key, await product(vendor, moduleKey, price, { placeCount: place[key] ?? 0 }));
    }
    const set = MAPPING.map(([moduleKey, finishKey]) => ({ moduleKey, finishKey, productId: products.get(`${moduleKey}:${finishKey}`)!, variantId: null }));
    await t.http().put(`${api}/admin/modular-systems/${id}/mapping`).set(bearer(admin)).send({ contentVersion: await version(id), set, remove: [] }).expect(200);
    if (active) await patch(id, 'ACTIVE');
    const row = await t.prisma.modularSystem.findUniqueOrThrow({ where: { id }, select: { slug: true, name: true } });
    return { id, slug: row.slug, name: row.name, products };
  }

  const list = async (vendor: Vendor, query: Record<string, unknown> = {}) =>
    (await t.http().get(`${api}/products`).query({ vendor: vendor.slug, pageSize: 60, ...query }).expect(200)).body as Json;
  const seriesList = (vendor: Vendor, query: Record<string, unknown> = {}) => list(vendor, { collapseSeries: true, ...query });
  const ids = (page: Json) => (page.items as Json[]).map((c) => c.id as string);

  /** Guarded clean-up of every system of this suite's vendors (published systems cannot be deleted otherwise; e2e DB only). */
  async function purgeSystems() {
    if (!vendorIds.length) return;
    await t.prisma.$transaction([
      t.prisma.$executeRawUnsafe('ALTER TABLE modular_systems DISABLE TRIGGER modular_systems_guard_trg'),
      t.prisma.modularSystem.deleteMany({ where: { vendorId: { in: vendorIds } } }),
      t.prisma.$executeRawUnsafe('ALTER TABLE modular_systems ENABLE TRIGGER modular_systems_guard_trg'),
    ]);
  }

  beforeAll(async () => {
    t = await createTestApp();
    const config = t.app.get(AppConfigService);
    const get = config.get.bind(config);
    (config as { get: typeof config.get }).get = ((key) => (key in flags ? flags[key as keyof typeof flags] : get(key))) as typeof config.get;
    admin = await adminToken(t);
    categoryId = (await t.prisma.category.findUniqueOrThrow({ where: { slug: 'moduler-kanepe' } })).id;
  });
  beforeEach(() => {
    flags.MODULAR_ENABLED = true;
  });
  afterAll(async () => {
    if (!t) return;
    try {
      await purgeSystems();
      if (vendorIds.length) {
        await t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
        await t.prisma.productFamily.deleteMany({ where: { vendorId: { in: vendorIds } } });
      }
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  // ───────────────────────── cases ─────────────────────────

  it('lists one card per ACTIVE system with its series block, and total counts each system once', async () => {
    const vendor = await approvedVendor();
    const a = await system(vendor, { place: { 'corner:dove': 5 } });
    const b = await system(vendor);
    const plain = await product(vendor, null, 999);

    const page = await seriesList(vendor);
    expect(page.total).toBe(3);
    expect(page.items).toHaveLength(3);
    const cardA = (page.items as Json[]).find((c) => c.modular?.systemId === a.id)!;
    const cardB = (page.items as Json[]).find((c) => c.modular?.systemId === b.id)!;
    // Default representative of a series: the most placed module, then the cheapest.
    expect(cardA.id).toBe(a.products.get('corner:dove'));
    expect(cardB.id).toBe(b.products.get('armless-chair:dove'));
    expect(cardA.modular).toEqual({
      systemId: a.id, slug: a.slug, name: a.name,
      series: {
        moduleCount: 5,
        // velvet maps only the corner: it builds no preset, so it is neither a dot nor counted.
        finishes: [
          { key: 'dove', labelTr: 'Güvercin', labelEn: 'Dove', colourHex: '#aabbcc' },
          { key: 'linen', labelTr: 'Keten', labelEn: 'Linen', colourHex: null },
        ],
        finishCount: 2,
        priceMin: 1500,
        currency: 'TRY',
      },
    });
    expect((page.items as Json[]).find((c) => c.id === plain)!.modular).toBeNull();

    // Without the parameter the page is the per-product listing it always was (series null on every card).
    const ordinary = await list(vendor);
    expect(ordinary.total).toBe(MAPPING.length * 2 + 1);
    expect(new Set(ids(ordinary))).toEqual(new Set([...a.products.values(), ...b.products.values(), plain]));
    expect((ordinary.items as Json[]).every((c) => c.modular === null || c.modular.series === null)).toBe(true);
  });

  it('reads the series blocks in one batch per page (no N+1), the raw mapping read included', async () => {
    const one = await approvedVendor();
    await system(one);
    const three = await approvedVendor();
    for (let i = 0; i < 3; i++) await system(three);
    const count = async (vendor: Vendor) => {
      const systems = vi.spyOn(t.prisma.modularSystem, 'findMany');
      const mapping = vi.spyOn(t.prisma.modularSystemProduct, 'findMany');
      const raw = vi.spyOn(t.prisma, '$queryRaw');
      try {
        const page = await seriesList(vendor);
        const sqls = raw.mock.calls.map((c) => (c[0] as unknown as { sql: string }).sql);
        return {
          cards: page.items.length as number,
          systems: systems.mock.calls.length,
          mapping: mapping.mock.calls.length,
          seriesRaw: sqls.filter((sql) => /AS matches/.test(sql)).length,
          raw: sqls.length,
        };
      } finally {
        systems.mockRestore();
        mapping.mockRestore();
        raw.mockRestore();
      }
    };
    const a = await count(one);
    const b = await count(three);
    expect([a.cards, b.cards]).toEqual([1, 3]);
    // The page's ACTIVE revisions once, MOD-4's identity once, the series mapping rows once, whatever the number of systems.
    for (const c of [a, b]) expect([c.systems, c.mapping, c.seriesRaw]).toEqual([1, 1, 1]);
    expect(b.raw).toBe(a.raw);
  });

  it('newest dates a series by its oldest visible mapped product, not by its representative', async () => {
    const vendor = await approvedVendor();
    const s = await system(vendor);
    const DAY = 86_400_000;
    // The representative (armless chair, dove: cheapest) is brand new; one other module is 30 days old.
    await t.prisma.product.update({ where: { id: s.products.get('laf-sofa:dove')! }, data: { createdAt: new Date(Date.now() - 30 * DAY) } });
    const plain = await product(vendor, null, 999, { createdAt: new Date(Date.now() - 10 * DAY) });
    const page = await seriesList(vendor, { sort: 'newest' });
    expect(page.total).toBe(2);
    expect(ids(page)).toEqual([plain, s.products.get('armless-chair:dove')]);
  });

  it('with MODULAR_ENABLED off the parameter is ignored: byte-identical page and no modular read', async () => {
    const vendor = await approvedVendor();
    await system(vendor);
    flags.MODULAR_ENABLED = false;
    const systems = vi.spyOn(t.prisma.modularSystem, 'findMany');
    const mapping = vi.spyOn(t.prisma.modularSystemProduct, 'findMany');
    try {
      const withParam = await t.http().get(`${api}/products`).query({ vendor: vendor.slug, pageSize: 60, collapseSeries: true }).expect(200);
      const without = await t.http().get(`${api}/products`).query({ vendor: vendor.slug, pageSize: 60 }).expect(200);
      expect(withParam.text).toBe(without.text);
      expect(withParam.body.total).toBe(MAPPING.length);
      expect(systems).not.toHaveBeenCalled();
      expect(mapping).not.toHaveBeenCalled();
    } finally {
      systems.mockRestore();
      mapping.mockRestore();
    }
  });

  it('DRAFT and HIDDEN systems list their products as ordinary cards', async () => {
    const vendor = await approvedVendor();
    const draft = await system(vendor, { active: false });
    expect(new Set(ids(await seriesList(vendor)))).toEqual(new Set(draft.products.values()));
    const hidden = await system(vendor);
    expect((await seriesList(vendor)).total).toBe(MAPPING.length + 1);
    await patch(hidden.id, 'HIDDEN');
    const page = await seriesList(vendor);
    expect(page.total).toBe(MAPPING.length * 2);
    expect((page.items as Json[]).every((c) => c.modular === null)).toBe(true);
  });

  it('a price filter keeps the series when any module matches; the card shows a matching module and the matching price', async () => {
    const vendor = await approvedVendor();
    const s = await system(vendor, { place: { 'corner:dove': 5 } });
    // Only the linen loveseats (3100) are in range; the default representative (the corner) is not.
    const page = await seriesList(vendor, { priceMin: 3050, priceMax: 3200 });
    expect(page.total).toBe(1);
    const [card] = page.items as Json[];
    expect([s.products.get('laf-loveseat:linen'), s.products.get('raf-loveseat:linen')]).toContain(card!.id);
    expect(card!.modular.series).toMatchObject({ priceMin: 3100, moduleCount: 5, finishCount: 2 });
    // price_asc ranks the series by its cheapest matching module, and priceMin agrees with it.
    const cheap = await seriesList(vendor, { sort: 'price_asc' });
    expect((cheap.items as Json[])[0]!.id).toBe(s.products.get('armless-chair:dove'));
    expect((cheap.items as Json[])[0]!.modular.series.priceMin).toBe(1500);
  });

  it('a module that is also a family member groups by its system; the rest of the family stays a family card (§6.5)', async () => {
    const vendor = await approvedVendor();
    const s = await system(vendor);
    const module = s.products.get('armless-chair:dove')!;
    const sibling = await product(vendor, null, 1700);
    const family = await t.prisma.productFamily.create({ data: { id: crypto.randomUUID(), vendorId: vendor.id } });
    await t.prisma.productFamilyMember.create({ data: { productId: module, familyId: family.id, label: 'Gri', axis: 'COLOUR', colourHex: '#777777', isDefault: true, sortOrder: 0 } });
    await t.prisma.productFamilyMember.create({ data: { productId: sibling, familyId: family.id, label: 'Mavi', axis: 'COLOUR', colourHex: '#2244aa', isDefault: false, sortOrder: 1 } });

    const page = await seriesList(vendor);
    expect(page.total).toBe(2);
    const series = (page.items as Json[]).find((c) => c.modular?.systemId === s.id)!;
    const rest = (page.items as Json[]).find((c) => c.id === sibling)!;
    expect(series.modular.series.moduleCount).toBe(5);
    expect(series.id).not.toBe(sibling);
    // Accepted for v1: the family card still lists the module as a swatch (linking to the module's own page).
    expect(rest.family).toMatchObject({ id: family.id, memberCount: 2 });
    expect(rest.modular).toBeNull();

    // Without the parameter the family collapses as before: the module and its sibling are one card.
    const ordinary = await list(vendor);
    expect(ordinary.total).toBe(MAPPING.length);
  });

  it('series is null on favorites and absent from the editor batch and the detail', async () => {
    const vendor = await approvedVendor();
    const s = await system(vendor);
    const pid = s.products.get('corner:dove')!;
    const identity = { systemId: s.id, slug: s.slug, name: s.name };

    const batch = await t.http().get(`${api}/products/batch`).query({ ids: pid, placement: 'saved' }).expect(200);
    expect(batch.body[0].modular).toEqual(identity);
    const slug = (await t.prisma.product.findUniqueOrThrow({ where: { id: pid } })).slug;
    const detail = await t.http().get(`${api}/products/${slug}`).expect(200);
    expect(detail.body.modular).toEqual(identity);
    for (const other of detail.body.otherFromVendor as Json[]) expect(other.modular?.series ?? null).toBeNull();

    const user = await registerUser(t);
    emails.push(user.email);
    await t.http().post(`${api}/favorites/${pid}`).set(bearer(user.accessToken)).expect(201);
    const favorites = await t.http().get(`${api}/favorites`).set(bearer(user.accessToken)).expect(200);
    const favourite = (favorites.body as Json[]).find((c) => c.id === pid)!;
    expect(favourite.modular).toEqual({ ...identity, series: null });
  });

  it('refuses a collapseSeries value that is not a boolean', async () => {
    const vendor = await approvedVendor();
    await t.http().get(`${api}/products`).query({ vendor: vendor.slug, collapseSeries: 'maybe' }).expect(400);
    expect((await list(vendor, { collapseSeries: false })).total).toBe(0);
  });
});
