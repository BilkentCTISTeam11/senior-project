import { generateCategoryPlacement, placementRows } from '../prisma/scripts/genCategoryPlacement';
import { ANCHOR_ORDER, effectiveAnchors, isMountable } from '@keyif/scene-engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma, type AnchorType } from '../src/generated/prisma/client';
import { allowsAnchorSql, mountableSql } from '../src/catalog/placement';
import { bearer, createTestApp, registerUser, type TestApp, unique } from './helpers/app';

/** Uses the configured e2e database and an ephemeral HTTP port, like the other API suites. */
describe('CV2-07a placement API/SQL', () => {
  let t: TestApp | undefined;
  let token: string;
  let email: string;
  let categoryId: string;
  let rootId: string;
  let tvId: string;
  let tvSlug: string;
  const stamp = unique('placement');

  beforeAll(async () => {
    t = await createTestApp();
    const user = await registerUser(t);
    token = user.accessToken;
    email = user.email;
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { status: 'APPROVED' } });
    const root = await t.prisma.category.create({
      data: { name: stamp, slug: stamp, depth: 0, roomTypes: ['LIVING'] },
    });
    rootId = root.id;
    const category = await t.prisma.category.create({
      data: { name: 'TV fixture', slug: `${stamp}-tv`, depth: 1, parentId: rootId },
    });
    categoryId = category.id;
    await t.prisma.categoryPlacementRule.create({
      data: {
        categoryId,
        defaultAnchor: 'FLOOR',
        defaultFixture: 'NONE',
        allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
      },
    });
    for (let i = 0; i < 3; i++) {
      const tv = await t.prisma.product.create({
        data: {
          vendorId: vendor.id,
          categoryId,
          name: `TV ${i}`,
          slug: `${stamp}-${i}`,
          status: 'ACTIVE',
          price: 100 + i,
          width: 1.2,
          depth: 0.1,
          height: 0.7,
          anchorType: 'FLOOR',
        },
      });
      if (i === 0) {
        tvId = tv.id;
        tvSlug = tv.slug;
      }
    }
  });

  afterAll(async () => {
    if (!t) return;
    try {
      if (email) await t.prisma.user.deleteMany({ where: { email } });
      if (categoryId) {
        await t.prisma.interactionEvent.deleteMany({ where: { product: { categoryId } } });
        await t.prisma.product.deleteMany({ where: { categoryId } });
        await t.prisma.categoryPlacementRule.deleteMany({ where: { categoryId } });
        await t.prisma.category.deleteMany({ where: { id: categoryId } });
      }
      if (rootId) await t.prisma.category.deleteMany({ where: { id: rootId } });
    } finally {
      await t.close();
    }
  });

  it('runs the SQL and TS helpers over the same exhaustive anchor truth table', async () => {
    const db = t!.prisma;
    const ruleSets: { exists: boolean; allowedAnchors: AnchorType[] | null }[] = [
      { exists: false, allowedAnchors: null },
      { exists: true, allowedAnchors: null },
      ...Array.from({ length: 16 }, (_, mask) => ({
        exists: true,
        allowedAnchors: ANCHOR_ORDER.filter((_, i) => (mask & (1 << i)) !== 0),
      })),
    ];
    let checked = 0;
    for (const anchorType of [null, ...ANCHOR_ORDER]) {
      for (const { exists, allowedAnchors } of ruleSets) {
        for (const kind of ['OBJECT', 'SURFACE']) {
          for (const isBundle of [false, true]) {
            const product = { kind, isBundle, anchorType };
            const rule = exists ? { allowedAnchors: allowedAnchors ?? [] } : null;
            const [sql] = await db.$queryRaw<
              {
                mountable: boolean;
                floor: boolean;
                wall: boolean;
                ceiling: boolean;
                surface: boolean;
              }[]
            >(Prisma.sql`
              WITH category_placement_rules AS (
                SELECT 'rule' AS category_id, ${allowedAnchors}::"AnchorType"[] AS allowed_anchors WHERE ${exists}
              )
              SELECT ${mountableSql()} AS mountable, ${allowsAnchorSql('FLOOR')} AS floor,
                ${allowsAnchorSql('WALL')} AS wall, ${allowsAnchorSql('CEILING')} AS ceiling,
                ${allowsAnchorSql('SURFACE')} AS surface
              FROM (SELECT ${kind}::text AS kind, ${isBundle}::boolean AS is_bundle,
                ${anchorType}::"AnchorType" AS anchor_type, 'rule' AS category_id) p`);
            const label = JSON.stringify({ product, exists, allowedAnchors });
            expect(sql!.mountable, label).toBe(isMountable(product, rule));
            const anchors = effectiveAnchors(product, rule);
            expect([sql!.floor, sql!.wall, sql!.ceiling, sql!.surface], label).toEqual(
              ANCHOR_ORDER.map((anchor) => anchors.includes(anchor)),
            );
            checked++;
          }
        }
      }
    }
    expect(checked).toBe(360);
  });

  it('executes the frozen migration: 93 inserts, idempotence, missing leaf and admin preservation', async () => {
    // Temporary shadow tables keep this migration probe off persistent catalogue rows.
    await t!.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE categories (id text PRIMARY KEY, slug text, parent_id text) ON COMMIT DROP',
      );
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE category_placement_rules (
        category_id text PRIMARY KEY, default_anchor "AnchorType" NOT NULL, default_fixture "FixtureType" NOT NULL,
        allowed_anchors "AnchorType"[], updated_at timestamp NOT NULL,
        CHECK (default_anchor = ANY(allowed_anchors))) ON COMMIT DROP`);
      const rows = placementRows();
      await tx.$executeRaw(
        Prisma.sql`INSERT INTO categories (id, slug) VALUES ${Prisma.join(rows.map((row) => Prisma.sql`(${row.slug}, ${row.slug})`))}`,
      );
      await tx.$executeRawUnsafe(generateCategoryPlacement());
      const count = () =>
        tx.$queryRaw<
          { count: bigint }[]
        >`SELECT count(*)::bigint AS count FROM category_placement_rules`;
      expect((await count())[0]!.count).toBe(93n);
      await tx.$executeRaw`UPDATE category_placement_rules SET default_anchor = 'CEILING', allowed_anchors = ARRAY['CEILING']::"AnchorType"[] WHERE category_id = ${rows[0]!.slug}`;
      await tx.$executeRaw`DELETE FROM category_placement_rules WHERE category_id = ${rows.at(-1)!.slug}`;
      await tx.$executeRaw`DELETE FROM categories WHERE id = ${rows.at(-1)!.slug}`;
      await tx.$executeRawUnsafe(generateCategoryPlacement());
      expect((await count())[0]!.count).toBe(92n);
      const admin = await tx.$queryRaw<
        { default_anchor: string }[]
      >`SELECT default_anchor FROM category_placement_rules WHERE category_id = ${rows[0]!.slug}`;
      expect(admin[0]!.default_anchor).toBe('CEILING');
    });
  });

  it('combines filters with inherited room, category and pagination; exposes effective DTOs', async () => {
    const root = await t!.prisma.category.findUniqueOrThrow({ where: { id: rootId } });
    const filtered = {
      category: root.slug,
      roomType: 'LIVING',
      mountable: 'true',
      allowsAnchor: 'WALL',
      pageSize: 2,
      page: 1,
      sort: 'price_asc',
    };
    const first = await t!.http().get('/api/v1/products').query(filtered).expect(200);
    expect(first.body.total).toBe(3);
    expect(first.body.items).toHaveLength(2);
    const fields = { allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'], mountable: true };
    expect(first.body.items[0]).toMatchObject({ id: tvId, ...fields });
    const second = await t!
      .http()
      .get('/api/v1/products')
      .query({ ...filtered, page: 2 })
      .expect(200);
    expect(second.body.items).toHaveLength(1);
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    for (const extra of [
      { mountable: 'false' },
      { allowsAnchor: 'CEILING' },
      { roomType: 'KITCHEN' },
    ]) {
      const excluded = await t!
        .http()
        .get('/api/v1/products')
        .query({ ...filtered, ...extra })
        .expect(200);
      expect(excluded.body.total).toBe(0);
    }
    const detail = await t!.http().get(`/api/v1/products/${tvSlug}`).expect(200);
    expect(detail.body).toMatchObject(fields);
    const batch = await t!.http().get('/api/v1/products/batch').query({ ids: tvId }).expect(200);
    expect(batch.body[0]).toMatchObject(fields);
  });

  it('saves a wall TV, blocks ceiling, and only grandfathers the unchanged stored tuple', async () => {
    const room = await t!
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({ name: stamp, width: 5, depth: 4, ceilingHeight: 2.7 })
      .expect(201);
    const design = await t!
      .http()
      .post('/api/v1/designs')
      .set(bearer(token))
      .send({ roomId: room.body.id, name: stamp })
      .expect(201);
    const item = {
      id: 'tv-wall',
      productId: tvId,
      variantId: null,
      assetVersion: 1,
      position: { x: 2.5, y: 1, z: 0.05 },
      rotationY: 0,
      anchor: 'WALL',
      wallIndex: 0,
      origin: 'MANUAL',
    };
    const scene = { ...design.body.scene, items: [item] };
    const saved = await t!
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(token))
      .send({ scene, baseVersion: 1 })
      .expect(200);
    expect(saved.body.validation.ok).toBe(true);
    const check = (items: unknown[]) =>
      t!
        .http()
        .post(`/api/v1/designs/${design.body.id}/check`)
        .set(bearer(token))
        .send({ scene: { ...scene, items } });
    const ceiling = await check([{ ...item, anchor: 'CEILING' }]).expect(201);
    expect(ceiling.body.validation.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK' }),
    );
    await t!.prisma.categoryPlacementRule.update({
      where: { categoryId },
      data: { allowedAnchors: ['FLOOR'] },
    });
    const loaded = await t!
      .http()
      .get(`/api/v1/designs/${design.body.id}`)
      .set(bearer(token))
      .expect(200);
    expect(loaded.body.validation.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_NO_LONGER_ALLOWED', severity: 'WARNING' }),
    );
    const kept = await t!
      .http()
      .put(`/api/v1/designs/${design.body.id}`)
      .set(bearer(token))
      .send({ scene, baseVersion: 2 })
      .expect(200);
    expect(kept.body.validation.ok).toBe(true);
    const added = await check([{ ...item, id: 'new-tv' }]).expect(201);
    expect(added.body.validation.issues).toContainEqual(
      expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK' }),
    );
  });
});

/**
 * CV2-05f3a: the bulk mount widening of migration 20261031090000_catalog_mount_widening_bulk, seen through the API on the migrated
 * database. One product per widened category carries the category's seed default anchor (the live seed products of spec 3.10 and the
 * corrected bulk anchors at their default); the effective set and `mountable` are compared before (the frozen pre-state rule, through the
 * same TS helpers and SQL twins) and after (the rule the migration left in the database, through the API).
 */
describe('CV2-05f3a widened bulk categories', () => {
  type Case = {
    slug: string;
    defaultAnchor: AnchorType;
    before: AnchorType[];
    after: AnchorType[];
    effectiveAfter: AnchorType[];
    mountableAfter: boolean;
  };
  const CASES: Case[] = [
    {
      slug: 'klima',
      defaultAnchor: 'WALL',
      before: ['WALL'],
      after: ['WALL', 'FLOOR'],
      effectiveAfter: ['FLOOR', 'WALL'],
      mountableAfter: true,
    },
    {
      slug: 'dolap',
      defaultAnchor: 'FLOOR',
      before: ['FLOOR'],
      after: ['FLOOR', 'WALL'],
      effectiveAfter: ['FLOOR', 'WALL'],
      mountableAfter: true,
    },
    {
      slug: 'vantilator',
      defaultAnchor: 'FLOOR',
      before: ['FLOOR'],
      after: ['FLOOR', 'SURFACE'],
      effectiveAfter: ['FLOOR', 'SURFACE'],
      mountableAfter: false,
    },
    {
      slug: 'vazo-obje',
      defaultAnchor: 'SURFACE',
      before: ['SURFACE'],
      after: ['SURFACE', 'FLOOR', 'WALL'],
      effectiveAfter: ['FLOOR', 'WALL', 'SURFACE'],
      mountableAfter: true,
    },
  ];
  let t: TestApp | undefined;
  const stamp = unique('widebulk');
  const products = new Map<string, { id: string; slug: string }>();

  beforeAll(async () => {
    t = await createTestApp();
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { status: 'APPROVED' } });
    for (const c of CASES) {
      const category = await t.prisma.category.findUniqueOrThrow({ where: { slug: c.slug } });
      const product = await t.prisma.product.create({
        data: {
          vendorId: vendor.id,
          categoryId: category.id,
          name: `${stamp} ${c.slug}`,
          slug: `${stamp}-${c.slug}`,
          status: 'ACTIVE',
          price: 100,
          width: 0.6,
          depth: 0.4,
          height: 0.8,
          anchorType: c.defaultAnchor,
        },
      });
      products.set(c.slug, { id: product.id, slug: product.slug });
    }
  });

  afterAll(async () => {
    if (!t) return;
    try {
      const ids = [...products.values()].map((p) => p.id);
      if (ids.length) {
        await t.prisma.interactionEvent.deleteMany({ where: { productId: { in: ids } } });
        await t.prisma.product.deleteMany({ where: { id: { in: ids } } });
      }
    } finally {
      await t.close();
    }
  });

  it('the migrated rules hold exactly the widened sets in the widened order, defaults unchanged', async () => {
    for (const c of CASES) {
      const rule = await t!.prisma.categoryPlacementRule.findFirstOrThrow({
        where: { category: { slug: c.slug } },
      });
      expect(rule.allowedAnchors, c.slug).toEqual(c.after);
      expect(rule.defaultAnchor, c.slug).toBe(c.defaultAnchor);
    }
  });

  it.each(CASES)(
    '$slug: effective anchors and mountable before and after, TS helper, SQL twin and API agree',
    async (c) => {
      const db = t!.prisma;
      const product = { kind: 'OBJECT', isBundle: false, anchorType: c.defaultAnchor };
      const sqlFor = async (allowedAnchors: AnchorType[]) =>
        (
          await db.$queryRaw<
            {
              mountable: boolean;
              floor: boolean;
              wall: boolean;
              ceiling: boolean;
              surface: boolean;
            }[]
          >(Prisma.sql`
            WITH category_placement_rules AS (SELECT 'rule' AS category_id, ${allowedAnchors}::"AnchorType"[] AS allowed_anchors)
            SELECT ${mountableSql()} AS mountable, ${allowsAnchorSql('FLOOR')} AS floor, ${allowsAnchorSql('WALL')} AS wall,
              ${allowsAnchorSql('CEILING')} AS ceiling, ${allowsAnchorSql('SURFACE')} AS surface
            FROM (SELECT 'OBJECT'::text AS kind, false AS is_bundle, ${c.defaultAnchor}::"AnchorType" AS anchor_type, 'rule' AS category_id) p`)
        )[0]!;
      for (const [label, allowedAnchors] of [
        ['before', c.before],
        ['after', c.after],
      ] as const) {
        const anchors = effectiveAnchors(product, { allowedAnchors });
        const sql = await sqlFor(allowedAnchors);
        expect([sql.floor, sql.wall, sql.ceiling, sql.surface], `${c.slug} ${label}`).toEqual(
          ANCHOR_ORDER.map((anchor) => anchors.includes(anchor)),
        );
        expect(sql.mountable, `${c.slug} ${label}`).toBe(isMountable(product, { allowedAnchors }));
      }
      expect(effectiveAnchors(product, { allowedAnchors: c.before })).toEqual(
        ANCHOR_ORDER.filter((a) => c.before.includes(a)),
      );
      expect(isMountable(product, { allowedAnchors: c.before })).toBe(false);
      expect(effectiveAnchors(product, { allowedAnchors: c.after })).toEqual(c.effectiveAfter);
      expect(isMountable(product, { allowedAnchors: c.after })).toBe(c.mountableAfter);

      const created = products.get(c.slug)!;
      const detail = await t!.http().get(`/api/v1/products/${created.slug}`).expect(200);
      expect(detail.body.allowedAnchors, c.slug).toEqual(c.effectiveAfter);
      expect(detail.body.mountable, c.slug).toBe(c.mountableAfter);
      const listed = await t!
        .http()
        .get('/api/v1/products')
        .query({
          category: c.slug,
          allowsAnchor: c.effectiveAfter.at(-1) ?? 'FLOOR',
          pageSize: 60,
        })
        .expect(200);
      expect(listed.body.items.map((i: { id: string }) => i.id)).toContain(created.id);
      // the widened anchors the category gained are listed as allowed, the one it never had is not
      for (const anchor of c.after.filter((a) => !c.before.includes(a))) {
        const gained = await t!
          .http()
          .get('/api/v1/products')
          .query({ category: c.slug, allowsAnchor: anchor, pageSize: 60 })
          .expect(200);
        expect(
          gained.body.items.map((i: { id: string }) => i.id),
          `${c.slug} ${anchor}`,
        ).toContain(created.id);
      }
      const never = await t!
        .http()
        .get('/api/v1/products')
        .query({ category: c.slug, allowsAnchor: 'CEILING', pageSize: 60 })
        .expect(200);
      expect(never.body.items.map((i: { id: string }) => i.id)).not.toContain(created.id);
    },
  );

  it('mountable listing: klima, dolap and vazo-obje products appear, vantilator does not', async () => {
    const result = await t!
      .http()
      .get('/api/v1/products')
      .query({ mountable: 'true', pageSize: 60, q: stamp })
      .expect(200);
    const found = new Set(result.body.items.map((i: { id: string }) => i.id));
    for (const c of CASES)
      expect(found.has(products.get(c.slug)!.id), c.slug).toBe(c.mountableAfter);
  });
});
