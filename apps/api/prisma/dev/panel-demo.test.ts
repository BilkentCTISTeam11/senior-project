import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

// The real former defaults are only kept as digests in src/bootstrap/admin.ts; a stand-in proves the wiring.
vi.mock('../../src/bootstrap/admin', () => ({
  isKnownDevPassword: (password: string) => password === 'stand-in-former-default-pw',
}));

import { isDisplayOnly, isDisplayOnlyVendorSlug } from '../../src/catalog/display-only';
import { Prisma } from '../../src/generated/prisma/client';
import { PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX, PANEL_DEMO_VENDOR_SLUGS } from '../../src/common/demo-vendors';
import {
  footprintOf,
  IMAGE_SIZE,
  PANEL_DEMO_CUSTOMERS,
  PANEL_DEMO_IMAGES_DIR,
  PANEL_DEMO_MAX_PRODUCTS,
  PANEL_DEMO_PRODUCT_PREFIX,
  PANEL_DEMO_PRODUCTS,
  PANEL_DEMO_RETIRED_SLUGS,
  PANEL_DEMO_SLUG,
  panelDemoRoomDocument,
  panelDemoScene,
} from './panel-demo-data';
import {
  assertExpectedBucket,
  assertExpectedDatabase,
  assertLocalSessionDatabase,
  assertLocalStorageEndpoint,
  assertNotProduction,
  assertOwnerTakeover,
  describeDatabaseUrl,
  digestRow,
  normalizeOwnerEmail,
  ownerPasswordForCreate,
  ownerPasswordForReset,
  PanelDemoRefusal,
  parsePanelDemoArgs,
} from './panel-demo-guards';
import { saveDemoOwner } from './panel-demo-owner';

const repoRoot = path.resolve(__dirname, '../../../..');

describe('the owner of the panel demo store (GENEL-20)', () => {
  /** What reaches the database, in order; reads left out. */
  function recorder() {
    const steps: string[] = [];
    const write = (name: string) => async (args?: { data?: object }) => {
      steps.push(`${name}${args?.data ? ` ${Object.keys(args.data).sort().join(',')}` : ''}`);
      return { id: 'owner-1', count: 0 };
    };
    const tx = {
      $executeRaw: async (sql: TemplateStringsArray) => void steps.push(sql.join('').includes('pg_advisory_xact_lock') ? 'lock' : 'sql'),
      user: { findUnique: async () => ({ id: 'owner-1' }), findUniqueOrThrow: async () => ({ id: 'owner-1' }), create: write('create'), update: write('update') },
      refreshToken: { updateMany: write('sessions') },
      userMfa: { deleteMany: write('set-up') },
    };
    return { steps, tx: tx as unknown as Prisma.TransactionClient };
  }
  const fields = { role: 'VENDOR_USER' as const, name: 'Demo', emailVerified: true };

  it('takes the lock of the account before it writes the account when the password is reset', async () => {
    const { steps, tx } = recorder();
    await saveDemoOwner(tx, 'owner@example.com', fields, { create: null, reset: 'new-hash' });
    expect(steps[0]).toBe('lock');
    expect(steps.filter((s) => s.startsWith('sessions')).length).toBeGreaterThan(0);
    expect(steps).toContain('set-up');
    expect(steps.filter((s) => s.startsWith('update') && s.includes('passwordHash'))).toHaveLength(1);
  });

  it('closes nothing without a reset', async () => {
    for (const create of ['hash', null]) {
      const { steps, tx } = recorder();
      await saveDemoOwner(tx, 'owner@example.com', fields, { create, reset: null });
      expect(steps).toEqual([create ? 'create email,emailVerified,name,passwordHash,role' : 'update emailVerified,name,role']);
    }
  });
});

describe('panel demo guards (S4-01 §3)', () => {
  it('requires --expect-database and --expect-bucket', () => {
    expect(() => parsePanelDemoArgs([])).toThrow(/--expect-database is required/);
    expect(() => parsePanelDemoArgs(['--expect-database', 'keyif_s4'])).toThrow(/--expect-bucket is required/);
    expect(() => parsePanelDemoArgs(['--expect-bucket', 'keyif-s4'])).toThrow(PanelDemoRefusal);
    expect(() => parsePanelDemoArgs(['--expect-database'])).toThrow(/needs a value/);
    expect(() => parsePanelDemoArgs(['--expect-database', '--dry-run'])).toThrow(/needs a value/);
  });

  it('parses both forms, the pnpm separator and --dry-run; refuses unknown flags', () => {
    expect(parsePanelDemoArgs(['--', '--expect-database', 'keyif_s4', '--expect-bucket=keyif-s4'])).toEqual({
      expectDatabase: 'keyif_s4',
      expectBucket: 'keyif-s4',
      dryRun: false,
      resetOwnerPassword: false,
    });
    expect(parsePanelDemoArgs(['--dry-run', '--expect-database=a', '--expect-bucket', 'b']).dryRun).toBe(true);
    expect(() => parsePanelDemoArgs(['--expect-database=a', '--expect-bucket=b', '--force'])).toThrow(/Unknown argument/);
  });

  it('--reset-owner-password takes only an operator-chosen password of 16+ characters, never a former dev default', () => {
    expect(parsePanelDemoArgs(['--expect-database=a', '--expect-bucket=b', '--reset-owner-password']).resetOwnerPassword).toBe(true);
    expect(() => ownerPasswordForReset(undefined)).toThrow(PanelDemoRefusal);
    expect(() => ownerPasswordForReset('')).toThrow(PanelDemoRefusal);
    expect(() => ownerPasswordForReset('short')).toThrow(/16\+ characters/);
    expect(() => ownerPasswordForReset('fifteen-chars-x')).toThrow(/16\+ characters/);
    expect(() => ownerPasswordForReset('stand-in-former-default-pw')).toThrow(/former hard-coded development password/);
    expect(() => ownerPasswordForReset('stand-in-former-default-pw')).toThrow(PanelDemoRefusal);
    expect(ownerPasswordForReset('sixteen-chars-xx')).toBe('sixteen-chars-xx');
  });

  it('owner password on create: random when unset/blank, otherwise the same rule as a reset', () => {
    for (const raw of [undefined, '', '   ']) expect(ownerPasswordForCreate(raw, () => 'generated')).toEqual({ value: 'generated', generated: true });
    expect(ownerPasswordForCreate('a-chosen-long-password')).toEqual({ value: 'a-chosen-long-password', generated: false });
    expect(() => ownerPasswordForCreate('short-one')).toThrow(/16\+ characters/);
    expect(() => ownerPasswordForCreate('stand-in-former-default-pw')).toThrow(PanelDemoRefusal);
    expect(ownerPasswordForCreate(undefined).value).toMatch(/^[A-Za-z0-9_-]{24}$/);
  });

  it('database allowlist: local host, not 5433/5434, no host override, a keyif_s<N> session database', () => {
    for (const ok of [
      'postgresql://u:p@localhost:5432/keyif_s4',
      'postgresql://u:p@127.0.0.1/keyif_s4_e2e?schema=public',
      'postgresql://u:p@[::1]:5432/keyif_s12_smoke',
      'postgres://u:p@LOCALHOST:5432/keyif_s4',
    ])
      expect(() => assertLocalSessionDatabase(ok), ok).not.toThrow();
    for (const bad of [
      'postgresql://u:p@db.example.com:5432/keyif_s4',
      'postgresql://u:p@10.0.0.5:5432/keyif_s4',
      'postgresql://u:p@localhost:5433/keyif_s4',
      'postgresql://u:p@127.0.0.1:5434/keyif_s4',
      'postgresql://u:p@localhost:5432/keyif',
      'postgresql://u:p@localhost:5432/keyif_mobile',
      'postgresql://u:p@localhost:5432/keyif_s4_prod',
      'postgresql://u:p@localhost:5432/keyif_s',
      'postgresql://u:p@localhost:5432/keyif_s4?host=db.example.com',
      'postgresql://u:p@localhost:5432/keyif_s4?port=5433',
      'postgresql://u:p@localhost:5432/keyif_s4?hostaddr=10.0.0.5',
      'postgresql://u:p@/keyif_s4',
    ])
      expect(() => assertLocalSessionDatabase(bad), bad).toThrow(PanelDemoRefusal);
    expect(() => assertLocalSessionDatabase(undefined)).toThrow(PanelDemoRefusal);
    expect(() => assertLocalSessionDatabase('not a url')).toThrow(PanelDemoRefusal);
  });

  it('storage allowlist: S3_ENDPOINT on localhost or 127.0.0.1 only', () => {
    for (const ok of ['http://localhost:9000', 'http://127.0.0.1:9010/', 'https://LOCALHOST:9000'])
      expect(() => assertLocalStorageEndpoint(ok), ok).not.toThrow();
    for (const bad of [
      'https://abc123.r2.cloudflarestorage.com',
      'https://s3.eu-central-1.amazonaws.com',
      'http://minio.internal:9000',
      'http://localhost.example.com:9000',
      'not a url',
      '',
      undefined,
    ])
      expect(() => assertLocalStorageEndpoint(bad), String(bad)).toThrow(PanelDemoRefusal);
  });

  it('owner e-mail is trimmed and lower case, the default when blank', () => {
    expect(normalizeOwnerEmail('  Ornek-Magaza@Renoda.Invalid ', 'x@y.z')).toBe('ornek-magaza@renoda.invalid');
    expect(normalizeOwnerEmail(undefined, 'Default@Renoda.Invalid')).toBe('default@renoda.invalid');
    expect(normalizeOwnerEmail('   ', 'default@renoda.invalid')).toBe('default@renoda.invalid');
  });

  it('owner takeover: create-only, the store owner only, never a deleted account', () => {
    const email = 'ornek-magaza@renoda.invalid';
    expect(() => assertOwnerTakeover(email, null, null)).not.toThrow();
    expect(() => assertOwnerTakeover(email, null, { id: 'u1', deletedAt: null })).toThrow(/create-only/);
    expect(() => assertOwnerTakeover(email, { userId: 'u1' }, { id: 'u1', deletedAt: null })).not.toThrow();
    expect(() => assertOwnerTakeover(email, { userId: 'u1' }, { id: 'u2', deletedAt: null })).toThrow(/another owner/);
    expect(() => assertOwnerTakeover(email, { userId: 'u1' }, null)).toThrow(/another owner/);
    expect(() => assertOwnerTakeover(email, { userId: 'u1' }, { id: 'u1', deletedAt: new Date() })).toThrow(/deleted account/);
  });

  it('digest rows drop updatedAt/number at the top level only, never inside a JSON column', () => {
    const at = new Date('2026-12-08T10:00:00Z');
    const row = {
      id: 't1',
      number: 42,
      updatedAt: at,
      createdAt: at,
      price: new Prisma.Decimal('10.50'),
      summary: { number: 7, updatedAt: '2026-12-08', items: [{ b: 1, a: 2 }] },
    };
    expect(digestRow(row)).toEqual({
      createdAt: '2026-12-08T10:00:00.000Z',
      id: 't1',
      price: '10.5',
      summary: { items: [{ a: 2, b: 1 }], number: 7, updatedAt: '2026-12-08' },
    });
    expect(JSON.stringify(digestRow(row))).toBe(JSON.stringify(digestRow({ ...row, number: 43, updatedAt: new Date() })));
    expect(JSON.stringify(digestRow(row))).not.toBe(JSON.stringify(digestRow({ ...row, summary: { ...row.summary, number: 8 } })));
  });

  it('refuses NODE_ENV=production', () => {
    expect(() => assertNotProduction('production')).toThrow(PanelDemoRefusal);
    expect(() => assertNotProduction(' Production ')).toThrow(PanelDemoRefusal);
    expect(() => assertNotProduction('development')).not.toThrow();
    expect(() => assertNotProduction('test')).not.toThrow();
    expect(() => assertNotProduction(undefined)).not.toThrow();
  });

  it('refuses a database mismatch', () => {
    expect(() => assertExpectedDatabase('keyif_s4', 'keyif')).toThrow(/Database mismatch/);
    expect(() => assertExpectedDatabase('keyif_s4', 'keyif_s4_e2e')).toThrow(PanelDemoRefusal);
    expect(() => assertExpectedDatabase('keyif_s4', undefined)).toThrow(PanelDemoRefusal);
    expect(() => assertExpectedDatabase('keyif_s4', 'keyif_s4')).not.toThrow();
  });

  it('refuses a bucket mismatch', () => {
    expect(() => assertExpectedBucket('keyif-s4', 'keyif')).toThrow(/Bucket mismatch/);
    expect(() => assertExpectedBucket('keyif-s4', undefined)).toThrow(PanelDemoRefusal);
    expect(() => assertExpectedBucket('keyif-s4', '')).toThrow(PanelDemoRefusal);
    expect(() => assertExpectedBucket('keyif-s4', 'keyif-s4')).not.toThrow();
  });

  it('masks the password of the connection string', () => {
    const d = describeDatabaseUrl('postgresql://keyif:s3cret@localhost:5432/keyif_s4?schema=public');
    expect(d.database).toBe('keyif_s4');
    expect(d.masked).not.toContain('s3cret');
    expect(d.masked).toContain('***');
    const q = describeDatabaseUrl('postgresql://keyif@localhost:5432/keyif_s4?password=qp-secret&sslpassword=ssl-secret&schema=public');
    expect(q.masked).not.toContain('qp-secret');
    expect(q.masked).not.toContain('ssl-secret');
    expect(q.masked).toContain('schema=public');
    expect(() => describeDatabaseUrl(undefined)).toThrow(PanelDemoRefusal);
    expect(() => describeDatabaseUrl('not a url')).toThrow(PanelDemoRefusal);
  });
});

describe('panel demo data (S4-01 §3)', () => {
  const register = readFileSync(path.join(repoRoot, 'seed/assets/LICENSES.md'), 'utf8');

  it('is the panel demo slug and 15–18 ornek- products with unique slugs', () => {
    expect(PANEL_DEMO_VENDOR_SLUGS).toContain(PANEL_DEMO_SLUG);
    expect(PANEL_DEMO_PRODUCTS.length).toBeGreaterThanOrEqual(15);
    expect(PANEL_DEMO_PRODUCTS.length).toBeLessThanOrEqual(PANEL_DEMO_MAX_PRODUCTS);
    expect(PANEL_DEMO_MAX_PRODUCTS).toBe(18);
    expect(new Set(PANEL_DEMO_PRODUCTS.map((p) => p.slug)).size).toBe(PANEL_DEMO_PRODUCTS.length);
    for (const p of PANEL_DEMO_PRODUCTS) {
      expect(p.slug.startsWith(PANEL_DEMO_PRODUCT_PREFIX)).toBe(true);
      expect(p.price).toBeGreaterThan(0);
      expect(Math.min(p.width, p.depth, p.height)).toBeGreaterThan(0);
    }
  });

  it('the retired slug list is fixed, unique and never overlaps the current products', () => {
    expect(PANEL_DEMO_RETIRED_SLUGS.length).toBeGreaterThan(0);
    expect(new Set(PANEL_DEMO_RETIRED_SLUGS).size).toBe(PANEL_DEMO_RETIRED_SLUGS.length);
    const current = new Set(PANEL_DEMO_PRODUCTS.map((p) => p.slug));
    expect(PANEL_DEMO_RETIRED_SLUGS.filter((s) => current.has(s))).toEqual([]);
    // A panel-made product with the same prefix (e.g. "Örnek Masa") is not on the list.
    expect(PANEL_DEMO_RETIRED_SLUGS).not.toContain('ornek-masa');
  });

  it('uses only registered CC0 models that exist: Kenney with its upstream file, generated with its generator', () => {
    for (const p of PANEL_DEMO_PRODUCTS) {
      expect(existsSync(path.join(repoRoot, p.sourceFile)), p.sourceFile).toBe(true);
      const demoModel = p.sourceFile.replace(/^seed\/(assets\/(models\/)?)?/, '');
      const originalModel = demoModel.replace(/^panel-demo-models\/(.+)-forward\.glb$/, '$1.glb');
      const row = register.split('\n').find((line) => line.startsWith(`| \`${originalModel}\``));
      expect(row, `${originalModel} in LICENSES.md`).toBeDefined();
      if (p.licence === 'CC0 1.0') {
        expect(row).toContain(`\`${p.upstream}\``);
        expect(row).toContain('| Kenney |');
      } else {
        expect(p.licence).toBe('CC0 1.0 (generated)');
        expect(row).toContain('CC0 1.0 (generated)');
        expect(existsSync(path.join(repoRoot, p.upstream)), p.upstream).toBe(true);
        expect(register).toContain(path.basename(p.upstream));
      }
      // The demo section of the register lists every demo product with its model and image.
      const demoRow = register.split('\n').find((line) => line.startsWith(`| \`${p.slug}\``));
      expect(demoRow, `${p.slug} in the demo section`).toBeDefined();
      expect(demoRow).toContain(`\`${demoModel}\``);
      expect(demoRow).toContain(`\`${path.basename(p.image)}\``);
    }
  });

  it('keeps the demo store and its products outside the S5 display-only rules', () => {
    expect(isDisplayOnlyVendorSlug(PANEL_DEMO_SLUG)).toBe(false);
    for (const product of PANEL_DEMO_PRODUCTS) {
      expect(isDisplayOnly({
        vendor: { slug: PANEL_DEMO_SLUG },
        catalogSourceProduct: null,
        catalogSourceModel: null,
      }), product.slug).toBe(false);
    }
  });

  it('rotates the Kenney furniture GLB roots by 180 degrees without changing their mesh data', () => {
    for (const product of PANEL_DEMO_PRODUCTS.filter((p) => p.sourceFile.startsWith('seed/assets/panel-demo-models/'))) {
      const filename = path.basename(product.sourceFile).replace('-forward.glb', '.glb');
      const original = readFileSync(path.join(repoRoot, 'seed/assets/models', filename));
      const rotated = readFileSync(path.join(repoRoot, product.sourceFile));
      const originalBinary = 20 + original.readUInt32LE(12);
      const rotatedBinary = 20 + rotated.readUInt32LE(12);
      const originalDocument = JSON.parse(original.toString('utf8', 20, originalBinary));
      const rotatedDocument = JSON.parse(rotated.toString('utf8', 20, rotatedBinary));
      const originalRoots = originalDocument.scenes[0].nodes;
      const [root] = rotatedDocument.scenes[0].nodes;
      expect(rotatedDocument.scenes[0].nodes, filename).toEqual([originalDocument.nodes.length]);
      expect(rotatedDocument.nodes[root], filename).toMatchObject({ rotation: [0, 1, 0, 0], children: originalRoots });
      expect(rotated.subarray(rotatedBinary).equals(original.subarray(originalBinary)), filename).toBe(true);
    }
    expect(PANEL_DEMO_PRODUCTS.filter((p) => p.licence === 'CC0 1.0' && !p.sourceFile.startsWith('seed/proxy-meshes/'))
      .every((p) => p.sourceFile.startsWith('seed/assets/panel-demo-models/'))).toBe(true);
  });

  it('every product has its own rendered 1200 x 900 JPEG and none uses seed/assets/images', async () => {
    for (const p of PANEL_DEMO_PRODUCTS) {
      expect(p.image).toBe(`${PANEL_DEMO_IMAGES_DIR}/${p.slug}.jpg`);
      const file = path.join(repoRoot, p.image);
      expect(existsSync(file), p.image).toBe(true);
      const meta = await sharp(file).metadata();
      expect([meta.format, meta.width, meta.height], p.image).toEqual(['jpeg', IMAGE_SIZE.width, IMAGE_SIZE.height]);
      expect(p.imageLicence).toBe(`rendered from ${p.sourceFile} (same licence as the model)`);
    }
    expect(JSON.stringify(PANEL_DEMO_PRODUCTS)).not.toContain('seed/assets/images');
    for (const source of ['panel-demo-data.ts', 'seed-panel-demo-vendor.ts', 'render-panel-demo-images.ts'])
      expect(readFileSync(path.join(__dirname, source), 'utf8'), source).not.toContain('seed/assets/images');
  });

  it('wall-bound products copy the seed product of the same model (category, anchor, fixture, size) and its spec', () => {
    const seed = JSON.parse(readFileSync(path.join(repoRoot, 'seed/catalog.json'), 'utf8')) as {
      products: {
        categorySlug: string;
        anchorType: string;
        fixtureType: string;
        width: number;
        depth: number;
        height: number;
        asset?: { file: string };
      }[];
    };
    const curtainTypes: Record<string, string> = {
      'curtain-blackout.glb': 'BLACKOUT',
      'curtain-sheer.glb': 'SHEER',
      'curtain-patterned.glb': 'DRAPE',
    };
    const wallBound = PANEL_DEMO_PRODUCTS.filter((p) => ['kapi', 'pencere', 'perde'].includes(p.categorySlug));
    expect(wallBound.length).toBeGreaterThan(0);
    for (const p of PANEL_DEMO_PRODUCTS) {
      if (!wallBound.includes(p)) {
        expect(p.anchorType, p.slug).not.toBe('WALL');
        expect([p.opening, p.curtainType], p.slug).toEqual([null, null]);
        continue;
      }
      const twin = seed.products.find((s) => s.asset?.file === path.basename(p.sourceFile));
      expect(twin, p.slug).toBeDefined();
      expect([p.categorySlug, p.anchorType, p.fixtureType, p.width, p.depth, p.height], p.slug).toEqual([
        twin!.categorySlug,
        twin!.anchorType,
        twin!.fixtureType,
        twin!.width,
        twin!.depth,
        twin!.height,
      ]);
      expect(p.view, p.slug).toBe('front');
      if (p.categorySlug === 'kapi') expect([p.opening, p.curtainType]).toEqual([{ openingType: 'DOOR', operation: 'SINGLE_LEAF' }, null]);
      if (p.categorySlug === 'pencere') expect([p.opening, p.curtainType]).toEqual([{ openingType: 'WINDOW', operation: 'FIXED' }, null]);
      if (p.categorySlug === 'perde') expect([p.opening, p.curtainType]).toEqual([null, curtainTypes[path.basename(p.sourceFile)]]);
    }
  });

  it('has three sample customers on the reserved suffix, each with a valid scene inside the room', () => {
    expect(PANEL_DEMO_CUSTOMERS).toHaveLength(3);
    const ids = new Map(PANEL_DEMO_PRODUCTS.map((p, i) => [p.slug, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`]));
    for (const c of PANEL_DEMO_CUSTOMERS) {
      expect(c.email.endsWith(PANEL_DEMO_CUSTOMER_EMAIL_SUFFIX)).toBe(true);
      expect(c.name).toContain('Örnek');
      expect(c.designName.startsWith('Örnek –')).toBe(true);
      expect(c.items.length).toBeGreaterThanOrEqual(3);
      expect(c.items.length).toBeLessThanOrEqual(5);
      expect(c.items.some((i) => i.productSlug === c.threadProductSlug)).toBe(true);

      const room = panelDemoRoomDocument(c.room);
      expect(room.openings).toEqual([]);
      expect(room.floorPolygon).toEqual([[0, 0], [c.room.width, 0], [c.room.width, c.room.depth], [0, c.room.depth]]);
      const scene = panelDemoScene(c, ids);
      expect(scene.roomId).toBe(c.roomId);
      expect(scene.items).toHaveLength(c.items.length);

      const boxes = c.items.map((item) => ({ item, box: footprintOf(item) }));
      for (const { item, box } of boxes) {
        expect(PANEL_DEMO_PRODUCTS.find((p) => p.slug === item.productSlug)!.anchorType).toBe('FLOOR');
        expect(box.minX, item.productSlug).toBeGreaterThanOrEqual(0);
        expect(box.minZ, item.productSlug).toBeGreaterThanOrEqual(0);
        expect(box.maxX, item.productSlug).toBeLessThanOrEqual(c.room.width);
        expect(box.maxZ, item.productSlug).toBeLessThanOrEqual(c.room.depth);
      }
      // No two pieces of furniture overlap (a rug lies under furniture by design).
      const solid = boxes.filter(({ item }) => PANEL_DEMO_PRODUCTS.find((p) => p.slug === item.productSlug)!.categorySlug !== 'hali');
      for (let a = 0; a < solid.length; a += 1)
        for (let b = a + 1; b < solid.length; b += 1) {
          const A = solid[a]!.box;
          const B = solid[b]!.box;
          const overlap = A.minX < B.maxX && B.minX < A.maxX && A.minZ < B.maxZ && B.minZ < A.maxZ;
          expect(overlap, `${solid[a]!.item.productSlug} / ${solid[b]!.item.productSlug} in ${c.key}`).toBe(false);
        }
    }
  });

  it('has 2-4 "Örnek:" messages per thread, the design on the first customer message, one vendor reply, one unread thread', () => {
    const allIds = PANEL_DEMO_CUSTOMERS.flatMap((c) => [c.homeId, c.levelId, c.spaceId, c.roomId, c.designId, c.threadId, ...c.messages.map((m) => m.id)]);
    expect(new Set(allIds).size).toBe(allIds.length);
    let unreadThreads = 0;
    for (const c of PANEL_DEMO_CUSTOMERS) {
      expect(c.messages.length).toBeGreaterThanOrEqual(2);
      expect(c.messages.length).toBeLessThanOrEqual(4);
      for (const m of c.messages) expect(m.body.startsWith('Örnek:')).toBe(true);
      expect(c.messages[0]!.from).toBe('customer');
      expect(c.messages[0]!.attachDesign).toBe(true);
      expect(c.messages.filter((m) => m.attachDesign)).toHaveLength(1);
      expect(c.messages.filter((m) => m.from === 'vendor')).toHaveLength(1);
      const times = c.messages.map((m) => Date.parse(m.sentAt));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      // Vendor unread = customer messages with readAt null (MessagingService.unreadCount).
      if (c.messages.some((m) => m.from === 'customer' && m.readAt === null)) unreadThreads += 1;
    }
    expect(unreadThreads).toBe(1);
  });
});
