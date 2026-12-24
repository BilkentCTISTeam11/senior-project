import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DISPLAY_ONLY_PRODUCT_SELECT } from '../catalog/display-only';
import { PUBLIC_PRODUCT_INPUT } from '../catalog/public-where';
import { assertSamplesEnabled } from '../catalog/sample-offer';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import {
  InteractionType,
  type Prisma,
  SampleOutcome,
  VendorStatus,
} from '../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProfessionalService } from '../professional/professional.service';
import {
  announceSampleClose,
  closeSampleParts,
  sampleRequestClosed,
  sendSampleNotices,
} from './sample-requests.close';
import type {
  SampleAddressDto,
  SampleLineDto,
  SamplePreviewResponse,
  SampleRequestResponse,
  SendSampleRequestDto,
  SentSampleRequestResponse,
} from './sample-requests.dto';
import {
  errorCode,
  LIMIT_WINDOW_MS,
  lineKey,
  linesByVendor,
  MAX_SAMPLES_PER_DAY,
  refusalOf,
  REPEAT_AFTER_SENT_MS,
  type RuleProduct,
  SAMPLE_LIFETIME_MS,
  SAMPLE_NOTICE_VERSION,
  sampleBody,
  type SampleLine,
  sameLines,
} from './sample-requests.rules';

type Tx = Prisma.TransactionClient;

/** Newest requests shown on the project page; an older one with an open part is added. */
const LISTED = 50;

const PRODUCT_SELECT = {
  id: true,
  name: true,
  sku: true,
  kind: true,
  isBundle: true,
  offersSamples: true,
  vendorId: true,
  vendor: {
    select: {
      slug: true,
      companyName: true,
      contactPrefs: true,
      user: { select: { email: true } },
    },
  },
  variants: { select: { id: true, name: true, sku: true, available: true } },
  ...DISPLAY_ONLY_PRODUCT_SELECT,
} satisfies Prisma.ProductSelect;
type PlanProduct = Prisma.ProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

/** The address is left out on purpose: nothing on the designer's side reads it back. */
const VIEW_INCLUDE = {
  parts: {
    include: {
      vendor: { select: { slug: true, companyName: true, status: true } },
      items: true,
    },
  },
} satisfies Prisma.SampleRequestInclude;
type RequestRow = Prisma.SampleRequestGetPayload<{ include: typeof VIEW_INCLUDE }>;

const notFound = (what: string) =>
  new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });

const byName = (a: string, b: string) => a.localeCompare(b, 'tr');

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md): "numune iste" on a project. The chosen samples are split by vendor; each vendor
 * gets one ordinary inquiry thread, its own part of the request, and its own copy of the delivery address. All or nothing (D3).
 *
 * Owner only: a foreign or unknown project or part answers 404.
 * LOCK ORDER: user row, project row (both FOR NO KEY UPDATE), then new rows; a close goes on with sample-requests.close.ts.
 *
 * THE ADDRESS never enters a message, a mail, an event, a log line or an answer of this service. It is written with a parameterised raw
 * statement, and a database error of the send is replaced (`withoutDetails`), so no error text can carry it either.
 */
@Injectable()
export class SampleRequestsService {
  private readonly log = new Logger(SampleRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly entitlements: EntitlementsService,
    private readonly professional: ProfessionalService,
    private readonly mail: MailService,
  ) {}

  /** What a send would do now. Changes nothing and takes no address. */
  async preview(
    userId: string,
    projectId: string,
    items: SampleLineDto[],
  ): Promise<SamplePreviewResponse> {
    assertSamplesEnabled(this.config);
    await this.entitlements.assertUser(userId, 'project.create');
    await this.assertProject(userId, projectId);
    const lines = toLines(items);
    const plan = await this.plan(this.prisma, userId, lines, new Date());
    return {
      professional: await this.professional.isVerified(userId, this.prisma),
      vendors: linesByVendor(plan.accepted, plan.products).map((v) => {
        const { vendor } = plan.products.get(v.items[0]!.productId)!;
        return {
          vendorName: vendor.companyName,
          vendorSlug: vendor.slug,
          items: v.items.map(({ sku: _sku, ...item }) => item),
        };
      }),
      refused: plan.refused,
    };
  }

  async send(
    userId: string,
    projectId: string,
    input: SendSampleRequestDto,
  ): Promise<SentSampleRequestResponse> {
    assertSamplesEnabled(this.config);
    await this.entitlements.assertUser(userId, 'project.create');
    const lines = toLines(input.items);
    const result = await this.withoutDetails(() =>
      this.prisma.$transaction((tx) => this.sendIn(tx, userId, projectId, lines, input), {
        timeout: 30_000,
      }),
    );
    if (result.mails.length) void this.notify(userId, result.mails);
    const [view] = await this.views({ id: result.requestId, createdById: userId });
    if (!view) throw notFound('Request');
    return { ...view, replayed: result.replayed };
  }

  /** The newest requests of the project, each vendor's part with its state. */
  async list(userId: string, projectId: string): Promise<SampleRequestResponse[]> {
    await this.assertProject(userId, projectId);
    return this.views({ projectId, createdById: userId });
  }

  /** "İptal et" for one vendor. Works with the flag off and after a downgrade. */
  async cancel(userId: string, projectId: string, partId: string): Promise<SampleRequestResponse> {
    const part = await this.prisma.sampleRequestPart.findFirst({
      where: { id: partId, request: { projectId, createdById: userId } },
      select: { requestId: true },
    });
    if (!part) throw notFound('Request');
    const notices = await this.prisma.$transaction(async (tx) => {
      const closed = await closeSampleParts(tx, { id: partId }, SampleOutcome.CANCELLED);
      if (closed.parts.length === 0) throw sampleRequestClosed();
      return announceSampleClose(tx, closed, SampleOutcome.CANCELLED, userId);
    });
    void sendSampleNotices(this.mail, notices);
    const [view] = await this.views({ id: part.requestId, createdById: userId });
    if (!view) throw notFound('Request');
    return view;
  }

  // ───────────────────────── internals ─────────────────────────

  private async sendIn(
    tx: Tx,
    userId: string,
    projectId: string,
    lines: SampleLine[],
    input: SendSampleRequestDto,
  ): Promise<{
    requestId: string;
    replayed: boolean;
    mails: { to: string; body: string; threadId: string }[];
  }> {
    // The limits are per person, so the person's row comes first. An account that was deleted meanwhile is refused here.
    const user = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users WHERE id = ${userId} AND deleted_at IS NULL FOR NO KEY UPDATE`;
    const project = user.length
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM projects WHERE id = ${projectId} AND user_id = ${userId} FOR NO KEY UPDATE`
      : [];
    if (project.length === 0) throw notFound('Project');
    const now = new Date();

    const stored = await tx.sampleRequest.findUnique({
      where: { createdById_requestKey: { createdById: userId, requestKey: input.requestKey } },
      select: {
        id: true,
        projectId: true,
        parts: { select: { items: { select: { productId: true, variantId: true } } } },
      },
    });
    if (stored) {
      if (
        stored.projectId !== projectId ||
        !sameLines(
          stored.parts.flatMap((p) => p.items),
          lines,
        )
      )
        throw new ConflictException({
          code: 'REQUEST_KEY_REUSED',
          message: 'This key belongs to another request.',
        });
      return { requestId: stored.id, replayed: true, mails: [] };
    }

    if (input.noticeVersion !== SAMPLE_NOTICE_VERSION)
      throw new ConflictException({
        code: 'NOTICE_OUTDATED',
        message: 'The text about the delivery address changed. Reload the page and read it again.',
        noticeVersion: SAMPLE_NOTICE_VERSION,
      });

    const today = await tx.sampleRequestItem.count({
      where: {
        part: {
          request: {
            createdById: userId,
            createdAt: { gt: new Date(now.getTime() - LIMIT_WINDOW_MS) },
          },
        },
      },
    });
    if (today + lines.length > MAX_SAMPLES_PER_DAY)
      throw new ConflictException({
        code: 'SAMPLE_DAILY_LIMIT',
        message: `At most ${MAX_SAMPLES_PER_DAY} samples in 24 hours.`,
        limit: MAX_SAMPLES_PER_DAY,
        used: today,
      });

    const plan = await this.plan(tx, userId, lines, now);
    if (plan.refused.length)
      throw new ConflictException({
        code: 'SAMPLES_CHANGED',
        message: 'Some samples cannot be requested now. Nothing was sent.',
        refused: plan.refused,
      });

    const professional = await this.professional.isVerified(userId, tx);
    const request = await tx.sampleRequest.create({
      data: {
        projectId,
        createdById: userId,
        requestKey: input.requestKey,
        noticeVersion: input.noticeVersion,
        createdAt: now,
      },
      select: { id: true },
    });
    const mails: { to: string; body: string; threadId: string }[] = [];
    for (const v of linesByVendor(plan.accepted, plan.products)) {
      const body = sampleBody(v.items);
      const thread = await tx.inquiryThread.create({
        data: { userId, vendorId: v.vendorId, professional, lastMessageAt: now, createdAt: now },
        select: { id: true },
      });
      await tx.message.create({
        data: { threadId: thread.id, senderId: userId, body, sentAt: now },
      });
      const part = await tx.sampleRequestPart.create({
        data: {
          requestId: request.id,
          vendorId: v.vendorId,
          threadId: thread.id,
          expiresAt: new Date(now.getTime() + SAMPLE_LIFETIME_MS),
        },
        select: { id: true },
      });
      const items = await tx.sampleRequestItem.createManyAndReturn({
        data: v.items.map((i) => ({ ...i, partId: part.id })),
        select: { id: true },
      });
      await this.storeAddress(tx, part.id, input.address);
      // FR-REC-06 / CON-14: a review-eligibility basis for each product, as an inquiry is. Without the request's id: it would link vendors.
      await tx.interactionEvent.createMany({
        data: [...new Set(v.items.map((i) => i.productId))].map((productId) => ({
          userId,
          productId,
          type: InteractionType.INQUIRY,
          metadata: { threadId: thread.id, vendorId: v.vendorId },
        })),
      });
      // One counter row per sample. The meter of ordinary inquiries (vendor_request_events) is not written: a sample counts once.
      await tx.vendorSampleEvent.createMany({
        data: items.map((i) => ({
          vendorId: v.vendorId,
          itemId: i.id,
          professional,
          createdAt: now,
        })),
      });
      mails.push({
        to: plan.products.get(v.items[0]!.productId)!.vendor.user.email,
        body,
        threadId: thread.id,
      });
    }
    await tx.project.update({ where: { id: projectId }, data: { updatedAt: now } });
    return { requestId: request.id, replayed: false, mails };
  }

  /** The only write of an address. Raw and parameterised: a model call could print its arguments when it fails. */
  private async storeAddress(tx: Tx, partId: string, a: SampleAddressDto): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO sample_request_addresses (part_id, recipient_name, phone, address_line, district, city)
      VALUES (${partId}, ${a.recipientName}, ${a.phone ?? null}, ${a.addressLine}, ${a.district}, ${a.city})`;
  }

  /** Which lines can be asked for now. The preview and the send share it; the send runs it inside its transaction. */
  private async plan(db: Tx | PrismaService, userId: string, lines: SampleLine[], now: Date) {
    const productIds = [...new Set(lines.map((l) => l.productId))];
    const since = new Date(now.getTime() - LIMIT_WINDOW_MS);
    const sentSince = new Date(now.getTime() - REPEAT_AFTER_SENT_MS);
    const rows = await db.product.findMany({
      where: { id: { in: productIds }, ...PUBLIC_PRODUCT_INPUT },
      select: PRODUCT_SELECT,
    });
    const asked = await db.sampleRequestItem.findMany({
      where: {
        productId: { in: productIds },
        part: {
          request: { createdById: userId },
          OR: [{ closedAt: null }, { outcome: SampleOutcome.SENT, closedAt: { gt: sentSince } }],
        },
      },
      select: { productId: true, variantId: true },
    });
    const recent = await db.sampleRequestPart.groupBy({
      by: ['vendorId'],
      where: {
        vendorId: { in: [...new Set(rows.map((r) => r.vendorId))] },
        request: { createdById: userId, createdAt: { gt: since } },
      },
      _count: { _all: true },
    });
    const products = new Map<string, PlanProduct & RuleProduct>(rows.map((r) => [r.id, r]));
    const history = {
      blocked: new Set(asked.map(lineKey)),
      requestsToVendor: new Map(recent.map((r) => [r.vendorId, r._count._all])),
    };
    const accepted: SampleLine[] = [];
    const refused: SamplePreviewResponse['refused'] = [];
    for (const line of lines) {
      const p = products.get(line.productId);
      const reason = refusalOf(p, line, history);
      if (!reason) accepted.push(line);
      else
        refused.push({
          productId: line.productId,
          variantId: line.variantId,
          productName: p?.name ?? null,
          vendorName: p?.vendor.companyName ?? null,
          reason,
        });
    }
    return { products, accepted, refused };
  }

  private async views(where: Prisma.SampleRequestWhereInput): Promise<SampleRequestResponse[]> {
    const orderBy: Prisma.SampleRequestOrderByWithRelationInput[] = [
      { createdAt: 'desc' },
      { id: 'desc' },
    ];
    const rows = await this.prisma.sampleRequest.findMany({
      where,
      orderBy,
      take: LISTED,
      include: VIEW_INCLUDE,
    });
    // Older ones that are still open: they can be cancelled, and an address is stored for them.
    const open =
      rows.length < LISTED
        ? []
        : await this.prisma.sampleRequest.findMany({
            where: {
              AND: [
                where,
                { id: { notIn: rows.map((r) => r.id) }, parts: { some: { closedAt: null } } },
              ],
            },
            orderBy,
            include: VIEW_INCLUDE,
          });
    return [...rows, ...open].map(requestView);
  }

  private async assertProject(userId: string, projectId: string): Promise<void> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      select: { id: true },
    });
    if (!project) throw notFound('Project');
  }

  /** Our own answers pass; anything else becomes an error that says nothing about the data it was about. */
  private async withoutDetails<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.log.error({ event: 'sample_requests.send_failed', code: errorCode(error) });
      // eslint-disable-next-line preserve-caught-error -- on purpose: the original may quote the address, and a `cause` is logged too
      throw new Error('The sample request could not be stored.');
    }
  }

  /** The usual new-inquiry mail to each vendor, named after the designer. The text says where the address is, never what it is. */
  private async notify(
    userId: string,
    mails: { to: string; body: string; threadId: string }[],
  ): Promise<void> {
    try {
      const sender = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      });
      const name = sender?.name?.trim() || 'Bir müşteri';
      for (const m of mails)
        await this.mail.sendInquiryNotification(m.to, name, m.body, m.threadId, 'vendor');
    } catch (error) {
      this.log.warn({ event: 'sample_requests.notify_failed', err: (error as Error)?.name });
    }
  }
}

const toLines = (items: SampleLineDto[]): SampleLine[] =>
  items.map((i) => ({ productId: i.productId, variantId: i.variantId ?? null }));

function requestView(r: RequestRow): SampleRequestResponse {
  return {
    id: r.id,
    requestKey: r.requestKey,
    createdAt: r.createdAt.toISOString(),
    parts: r.parts
      .map((p) => ({
        id: p.id,
        threadId: p.threadId,
        vendorName: p.vendor.companyName,
        vendorSlug: p.vendor.slug,
        vendorAvailable: p.vendor.status === VendorStatus.APPROVED,
        items: p.items
          .map((i) => ({
            productId: i.productId,
            variantId: i.variantId,
            productName: i.productName,
            variantName: i.variantName,
            kind: i.kind,
          }))
          .sort(
            (a, b) =>
              byName(a.productName, b.productName) ||
              byName(a.variantName ?? '', b.variantName ?? ''),
          ),
        expiresAt: p.expiresAt.toISOString(),
        closedAt: p.closedAt?.toISOString() ?? null,
        outcome: p.outcome,
      }))
      .sort((a, b) => byName(a.vendorName, b.vendorName)),
  };
}
