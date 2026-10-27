import { randomUUID } from 'node:crypto';
import type { VendorStatus } from '../../src/generated/prisma/client';
import { hashPassword } from '../../src/auth/password';
import { adminToken, bearer, createTestApp, loginAs, registerUser, registerVendor, type TestApp, unique } from './app';

export const SURFACE_ROOT = 'yuzey-malzemeleri';
export const REVISION = 'X-Surface-Revision';

export interface VendorActor {
  id: string;
  userId: string;
  email: string;
  token: string;
}

/**
 * Fixtures for the CV2-03c suites. Everything is stamped, ledgered and removed child -> parent by exact id; the canonical
 * `yuzey-malzemeleri` tree is only read: test categories hang below it as extra descendants and are removed again.
 */
export class SurfaceWorld {
  readonly stamp: string;
  admin!: string;
  analyst!: string;
  endUser!: string;
  a!: VendorActor;
  b!: VendorActor;
  /** A vendor whose status the tests toggle. */
  c!: VendorActor;
  /** ACTIVE leaf below an ACTIVE mid category below the canonical root. */
  rootId!: string;
  midId!: string;
  leafId!: string;
  /** Eligible leaf with sibling relationship to `leafId` (admin-added descendant of the root). */
  leaf2Id!: string;
  /** Category outside the surface tree. */
  outsideId!: string;
  outsideLeafId!: string;
  readonly products: string[] = [];
  readonly categories: string[] = [];
  readonly users: string[] = [];
  readonly emails: string[] = [];
  readonly vendorIds: string[] = [];

  private constructor(readonly t: TestApp, stamp: string) {
    this.stamp = stamp;
  }

  static async create(prefix: string, t?: TestApp): Promise<SurfaceWorld> {
    const app = t ?? (await createTestApp());
    const world = new SurfaceWorld(app, unique(prefix));
    try {
      await world.setup();
    } catch (error) {
      await world.cleanup().catch(() => undefined);
      throw error;
    }
    return world;
  }

  private async setup(): Promise<void> {
    const { t, stamp } = this;
    this.admin = await adminToken(t);
    this.endUser = (await registerUser(t, { email: `${stamp}-eu@test.local` })).accessToken;
    this.emails.push(`${stamp}-eu@test.local`);
    this.a = await this.vendor('a', 'APPROVED');
    this.b = await this.vendor('b', 'APPROVED');
    this.c = await this.vendor('c', 'APPROVED');
    const analystEmail = `${stamp}-analyst@test.local`;
    this.emails.push(analystEmail);
    const analyst = await t.prisma.user.create({
      data: { email: analystEmail, name: 'Analyst', role: 'ADMIN', emailVerified: true, passwordHash: await hashPassword('password123') },
    });
    await t.prisma.adminMember.create({ data: { userId: analyst.id, role: 'ANALYST' } });
    this.analyst = await loginAs(t, analystEmail, 'password123');
    const root = await t.prisma.category.findUnique({ where: { slug: SURFACE_ROOT }, select: { id: true } });
    if (!root) throw new Error('keyif_catalog_e2e has no canonical yuzey-malzemeleri root');
    this.rootId = root.id;
    this.midId = await this.category('mid', root.id, 1);
    this.leafId = await this.category('leaf', this.midId, 2);
    this.leaf2Id = await this.category('leaf2', root.id, 1);
    this.outsideId = await this.category('outside', null, 0);
    this.outsideLeafId = await this.category('outside-leaf', this.outsideId, 1);
  }

  async vendor(label: string, status: VendorStatus): Promise<VendorActor> {
    const v = await registerVendor(this.t, `CV2-03c ${this.stamp} ${label}`);
    this.emails.push(v.email);
    const profile = await this.t.prisma.vendorProfile.findFirstOrThrow({ where: { user: { email: v.email } }, select: { id: true, userId: true } });
    this.vendorIds.push(profile.id);
    this.users.push(profile.userId);
    if (status !== 'PENDING') await this.t.prisma.vendorProfile.update({ where: { id: profile.id }, data: { status } });
    return { id: profile.id, userId: profile.userId, email: v.email, token: await loginAs(this.t, v.email, v.password) };
  }

  setVendorStatus(vendor: VendorActor, status: VendorStatus) {
    return this.t.prisma.vendorProfile.update({ where: { id: vendor.id }, data: { status } });
  }

  async category(label: string, parentId: string | null, depth: number, status: 'ACTIVE' | 'HIDDEN' = 'ACTIVE'): Promise<string> {
    const created = await this.t.prisma.category.create({
      data: { name: `${label} ${this.stamp}`, slug: `${label}-${this.stamp}`, depth, parentId, status },
    });
    this.categories.push(created.id);
    return created.id;
  }

  /** A real OBJECT product (control rows share the surface drafts' vendor and category). */
  async object(vendor: VendorActor, label: string, overrides: Record<string, unknown> = {}) {
    const created = await this.t.prisma.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: this.leafId,
        name: `${label} ${this.stamp}`,
        slug: `${label}-${this.stamp}`,
        price: 100,
        width: 1,
        depth: 0.5,
        height: 0.5,
        anchorType: 'FLOOR',
        status: 'ACTIVE',
        ...overrides,
      },
    });
    this.products.push(created.id);
    return created;
  }

  surfaceBody(overrides: Record<string, unknown> = {}) {
    return {
      name: `Yüzey ${this.stamp}`,
      categoryId: this.leafId,
      price: 389.9,
      currency: 'TRY',
      priceUnit: 'SQUARE_METRE',
      targets: ['WALL', 'FLOOR'],
      ...overrides,
    };
  }

  /** Creates a draft through the real HTTP route and records its id for cleanup. */
  async surface(vendor: VendorActor, overrides: Record<string, unknown> = {}) {
    const res = await this.t.http().post('/api/v1/vendor/surface-products').set(bearer(vendor.token)).send(this.surfaceBody(overrides));
    if (res.status !== 201) throw new Error(`surface create failed ${res.status} ${JSON.stringify(res.body)}`);
    this.products.push(res.body.id as string);
    return res.body as SurfaceBody;
  }

  patch(vendor: VendorActor, id: string, revision: number | string | undefined, body: unknown) {
    const request = this.t.http().patch(`/api/v1/vendor/surface-products/${id}`).set(bearer(vendor.token));
    if (revision !== undefined) request.set(REVISION, String(revision));
    return request.send(body as object);
  }

  del(vendor: VendorActor, id: string, revision: number | string | undefined) {
    const request = this.t.http().delete(`/api/v1/vendor/surface-products/${id}`).set(bearer(vendor.token));
    if (revision !== undefined) request.set(REVISION, String(revision));
    return request;
  }

  review(id: string, expectedRevision: unknown, token = this.admin, note?: string) {
    return this.t
      .http()
      .post(`/api/v1/admin/surface-products/${id}/reviewed`)
      .set(bearer(token))
      .send({ expectedRevision, ...(note === undefined ? {} : { note }) });
  }

  async row(id: string) {
    return this.t.prisma.product.findUnique({ where: { id }, include: { surfaceProfile: true } });
  }

  /** Exact child -> parent removal; the deferred profile check follows the cascade (parent gone first). */
  async cleanup(): Promise<void> {
    const { prisma } = this.t;
    const failures: unknown[] = [];
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        failures.push(error);
      }
    };
    const ids = this.products;
    await attempt(() => prisma.favorite.deleteMany({ where: { productId: { in: ids } } }));
    await attempt(() => prisma.interactionEvent.deleteMany({ where: { productId: { in: ids } } }));
    await attempt(() => prisma.$transaction([
      prisma.$executeRaw`SET LOCAL keyif.audit_maintenance = 'on'`,
      prisma.$executeRaw`DELETE FROM admin_audit_logs WHERE target_id = ANY(${ids}::text[]) AND action = 'surface_product.metadata_review'`,
    ]));
    await attempt(() => prisma.product.deleteMany({ where: { id: { in: ids } } }));
    await attempt(() => prisma.tenantAccessLog.deleteMany({ where: { actorUserId: { in: this.users } } }));
    await attempt(() => prisma.user.deleteMany({ where: { email: { in: this.emails } } }));
    for (const id of [...this.categories].reverse()) await attempt(() => prisma.category.deleteMany({ where: { id } }));
    await attempt(async () => {
      const left = await prisma.product.count({ where: { id: { in: ids } } });
      const cats = await prisma.category.count({ where: { id: { in: this.categories } } });
      const profiles = await prisma.productSurfaceProfile.count({ where: { productId: { in: ids } } });
      if (left + cats + profiles !== 0) throw new Error(`cleanup left ${left} products, ${cats} categories, ${profiles} profiles`);
    });
    await this.t.close();
    if (failures.length) throw new AggregateError(failures, 'CV2-03c fixture cleanup incomplete');
  }
}

export interface SurfaceBody {
  id: string;
  slug: string;
  kind: 'SURFACE';
  name: string;
  description: string;
  vendorId: string;
  category: { id: string; slug: string; name: string };
  price: number;
  currency: 'TRY';
  priceUnit: 'SQUARE_METRE';
  brand: string | null;
  sku: string | null;
  status: 'DRAFT';
  width: null;
  depth: null;
  height: null;
  anchorType: null;
  fixtureType: null;
  isBundle: false;
  targets: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
  metadataReviewed: boolean;
  readiness: {
    checks: { category: boolean; targets: boolean; price: boolean };
    metadataReady: boolean;
    vendorApproved: boolean;
    publicationReady: false;
    blockers: string[];
  };
  moderatedVersion?: number | null;
  reviewPending?: boolean;
}

export const newId = () => randomUUID();
