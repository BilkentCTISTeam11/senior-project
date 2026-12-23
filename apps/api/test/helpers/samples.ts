import { randomUUID } from 'node:crypto';
import {
  adminToken,
  assignPlan,
  bearer,
  loginAs,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './app';

/** PRO-V1-25: vendors, products, designers and sends shared by the sample request suites. All data is made up. */

export const API = '/api/v1';

export interface SampleVendor {
  id: string;
  userId: string;
  email: string;
  token: string;
  name: string;
}
export interface Designer {
  id: string;
  email: string;
  password: string;
  name: string;
  token: string;
}
export type Line = { productId: string; variantId?: string | null };
/** The parts of an answer the suites read. */
export interface PartView {
  id: string;
  threadId: string;
  vendorName: string;
  vendorAvailable: boolean;
  items: {
    productId: string;
    variantId: string | null;
    productName: string;
    variantName: string | null;
  }[];
  expiresAt: string;
  closedAt: string | null;
  outcome: string | null;
}
export interface RequestView {
  id: string;
  requestKey: string;
  replayed?: boolean;
  parts: PartView[];
}

/** An address whose every field carries one marker, so any copy of any field is found. */
export function markedAddress(mark: string) {
  return {
    recipientName: `Alıcı ${mark}`,
    phone: `05${mark}`,
    addressLine: `Örnek Sokak ${mark} No 1`,
    district: `İlçe ${mark}`,
    city: `Şehir ${mark}`,
  };
}
/** Nine digits: fits the phone field too. */
export const newMark = (): string => String(100_000_000 + Math.floor(Math.random() * 899_999_999));

export class SampleWorld {
  readonly stamp = unique('numune');
  readonly vendors: SampleVendor[] = [];
  private readonly users: string[] = [];
  private categoryId = '';
  admin = '';

  constructor(private readonly t: TestApp) {}

  async start(vendorCount: number): Promise<void> {
    this.admin = await adminToken(this.t);
    this.categoryId = (
      await this.t.prisma.category.create({
        data: { name: `Numune ${this.stamp}`, slug: this.stamp, depth: 2 },
      })
    ).id;
    for (let i = 0; i < vendorCount; i++) await this.vendor(`Numune Satıcı ${i} ${this.stamp}`);
  }

  async stop(): Promise<void> {
    const vendorIds = this.vendors.map((v) => v.id);
    await this.t.prisma.user.deleteMany({ where: { id: { in: this.users } } });
    await this.t.prisma.product.deleteMany({ where: { vendorId: { in: vendorIds } } });
    await this.t.prisma.category.deleteMany({ where: { id: this.categoryId } });
    await this.t.prisma.user.deleteMany({
      where: { id: { in: this.vendors.map((v) => v.userId) } },
    });
  }

  async vendor(name: string): Promise<SampleVendor> {
    const v = await registerVendor(this.t, name);
    const profile = await this.t.prisma.vendorProfile.findFirstOrThrow({
      where: { user: { email: v.email } },
      select: { id: true, userId: true },
    });
    await this.t
      .http()
      .post(`${API}/admin/vendors/${profile.id}/approve`)
      .set(bearer(this.admin))
      .send({})
      .expect(201);
    const row = {
      id: profile.id,
      userId: profile.userId,
      email: v.email,
      token: v.accessToken,
      name,
    };
    this.vendors.push(row);
    return row;
  }

  /** A public product that offers samples, unless `over` says otherwise. */
  async product(
    vendor: SampleVendor,
    name: string,
    over: Record<string, unknown> = {},
  ): Promise<string> {
    const p = await this.t.prisma.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: this.categoryId,
        name: `${name} ${this.stamp}`,
        slug: unique('numune-urun'),
        status: 'ACTIVE',
        price: 1000,
        width: 0.5,
        depth: 0.5,
        height: 0.8,
        offersSamples: true,
        ...over,
      } as never,
    });
    return p.id;
  }

  surface(vendor: SampleVendor, name: string): Promise<string> {
    return this.product(vendor, name, {
      kind: 'SURFACE',
      width: 1,
      depth: 1,
      height: 0.01,
      surface: {
        create: {
          targets: ['FLOOR'],
          priceUnit: 'M2',
          repeatWidth: 0.6,
          repeatHeight: 0.6,
          colorMapUrl: 'https://example.invalid/c.jpg',
        },
      },
    });
  }

  async variant(productId: string, name: string, available = true): Promise<string> {
    return (
      await this.t.prisma.productVariant.create({
        data: { productId, name, type: 'COLOUR', value: '#eeeeee', available },
      })
    ).id;
  }

  async designer(
    name = 'Deniz Tasarım',
    plan: string | null = 'user_pro_monthly',
  ): Promise<Designer> {
    const u = await registerUser(this.t, { name });
    if (plan) await assignPlan(this.t, u.accessToken, plan);
    const row = await this.t.prisma.user.update({
      where: { email: u.email },
      data: { emailVerified: true },
    });
    this.users.push(row.id);
    return { id: row.id, email: u.email, password: u.password, name, token: u.accessToken };
  }

  /** A second person in a vendor's team (role MEMBER). */
  async teammate(vendor: SampleVendor): Promise<Designer> {
    const u = await this.designer('Ekip Üyesi', null);
    await this.t.prisma.user.update({ where: { id: u.id }, data: { role: 'VENDOR_USER' } });
    await this.t.prisma.vendorMember.create({
      data: { vendorId: vendor.id, userId: u.id, role: 'MEMBER' },
    });
    return { ...u, token: await loginAs(this.t, u.email, u.password) };
  }

  async project(designer: Designer, name = `Gizli Proje ${this.stamp}`): Promise<string> {
    return (
      await this.t
        .http()
        .post(`${API}/projects`)
        .set(bearer(designer.token))
        .send({ name })
        .expect(201)
    ).body.id as string;
  }

  body(items: Line[], over: Record<string, unknown> = {}) {
    return {
      requestKey: randomUUID(),
      items,
      address: markedAddress('000000000'),
      noticeVersion: 1,
      ...over,
    };
  }

  post(designer: Designer, projectId: string, body: Record<string, unknown>) {
    return this.t
      .http()
      .post(`${API}/projects/${projectId}/sample-requests`)
      .set(bearer(designer.token))
      .send(body);
  }

  async send(
    designer: Designer,
    projectId: string,
    items: Line[],
    over: Record<string, unknown> = {},
  ): Promise<RequestView> {
    const res = await this.post(designer, projectId, this.body(items, over));
    if (res.status !== 201) throw new Error(`send ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as RequestView;
  }

  async list(designer: Designer, projectId: string): Promise<RequestView[]> {
    return (
      await this.t
        .http()
        .get(`${API}/projects/${projectId}/sample-requests`)
        .set(bearer(designer.token))
        .expect(200)
    ).body as RequestView[];
  }

  cancel(designer: Designer, projectId: string, partId: string) {
    return this.t
      .http()
      .post(`${API}/projects/${projectId}/sample-requests/${partId}/cancel`)
      .set(bearer(designer.token));
  }

  address(token: string, threadId: string) {
    return this.t
      .http()
      .get(`${API}/vendor/inquiries/${threadId}/sample/address`)
      .set(bearer(token));
  }

  close(token: string, threadId: string, outcome: string) {
    return this.t
      .http()
      .post(`${API}/vendor/inquiries/${threadId}/sample/close`)
      .set(bearer(token))
      .send({ outcome });
  }

  async thread(token: string, threadId: string) {
    return (await this.t.http().get(`${API}/inquiries/${threadId}`).set(bearer(token)).expect(200))
      .body;
  }

  async overview(vendor: SampleVendor, filter = 'all') {
    return (
      await this.t
        .http()
        .get(`${API}/vendor/inquiries/overview?filter=${filter}&limit=200`)
        .set(bearer(vendor.token))
        .expect(200)
    ).body as {
      items: {
        id: string;
        awaitingReply: boolean;
        priority: boolean;
        source: string;
        sampleRequest: boolean;
        professionalRequest: boolean;
      }[];
      metrics: Record<string, number>;
    };
  }

  /** Moves everything this person asked for into the past, so a test does not meet the 24-hour limits of an earlier step. */
  async age(designer: Designer, days: number): Promise<void> {
    await this.t.prisma.$executeRaw`
      UPDATE sample_requests SET created_at = created_at - make_interval(days => ${days}::int) WHERE created_by_id = ${designer.id}`;
  }

  /** What is stored for one conversation, address included (tests only). */
  async stored(threadId: string) {
    const part = await this.t.prisma.sampleRequestPart.findUnique({
      where: { threadId },
      include: { address: true, items: { select: { id: true } } },
    });
    const counter = part
      ? await this.t.prisma.vendorSampleEvent.findMany({
          where: { itemId: { in: part.items.map((i) => i.id) } },
          select: { outcome: true },
        })
      : [];
    return {
      outcome: part?.outcome ?? null,
      closedAt: part?.closedAt ?? null,
      address: part?.address ?? null,
      counter: counter.map((c) => c.outcome),
    };
  }
}

/** Every public table with a row that contains the text in any column. */
export async function tablesHolding(t: TestApp, text: string): Promise<string[]> {
  const tables = await t.prisma.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`;
  const found: string[] = [];
  for (const { name } of tables) {
    const rows = await t.prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${name}" x WHERE x::text LIKE $1`,
      `%${text}%`,
    );
    if (rows[0]!.n > 0) found.push(name);
  }
  return found;
}
