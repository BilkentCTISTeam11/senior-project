import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { isDisplayOnlyVendorSlug, displayOnlyIds } from '../catalog/display-only';
import { publicContactPrefs } from '../catalog/contact-prefs';
import { PUBLIC_PRODUCT_INPUT, PUBLIC_VENDOR_INPUT } from '../catalog/public-where';
import { InteractionType, type Prisma, VendorRequestSource } from '../generated/prisma/client';
import { HomeDesignsService } from '../home-designs/home-designs.service';
import { LIVE_SPACE } from '../homes/homes.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProfessionalService } from '../professional/professional.service';
import {
  QUOTE_DESIGN_NAME,
  quoteBody,
  type QuoteSnapshot,
  QuoteSnapshotSchema,
  quoteStatus,
  type SkippedVendor,
  SkippedVendorSchema,
  splitByVendor,
  type VendorQuote,
} from './quote-request.snapshot';
import type { QuotePreviewResponse, QuoteRequestResponse } from './quote-requests.dto';

/** D6: vendors addressed by one request. */
export const MAX_VENDORS = 30;
/** D6: a vendor gets at most one request from the same project in this window. */
export const REQUEST_WINDOW_MS = 24 * 60 * 60 * 1000;
/** D6: requests kept per project (each may address up to MAX_VENDORS vendors). */
export const MAX_REQUESTS = 50;

const notFound = (what: string) =>
  new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });

type Tx = Prisma.TransactionClient;

interface Plan {
  set: { id: string; name: string };
  currency: string;
  professional: boolean;
  send: (VendorQuote & { companyName: string; email: string })[];
  skipped: SkippedVendor[];
}

/**
 * PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): "teklif iste" on a project. The products of one design set of a
 * linked home are split by vendor (D2, D3); every vendor that takes inquiries gets ONE inquiry thread with only its own rooms,
 * items, variants and quantities (D4, D5). The thread is an ordinary inquiry from then on (same inbox, same replies). A verified
 * professional's request carries the frozen professional label (D8); every new thread is counted in the vendor meter (D9).
 *
 * Owner only: a foreign or unknown project or set answers 404.
 * LOCK ORDER: project row FOR NO KEY UPDATE, then the inquiry rows it creates.
 */
@Injectable()
export class QuoteRequestsService {
  private readonly log = new Logger(QuoteRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly homeDesigns: HomeDesignsService,
    private readonly professional: ProfessionalService,
    private readonly mail: MailService,
  ) {}

  /** What a click would send now: one row per vendor, with the ones left out and why. Changes nothing. */
  async preview(
    userId: string,
    projectId: string,
    homeDesignId: string,
  ): Promise<QuotePreviewResponse> {
    const plan = await this.plan(this.prisma, userId, projectId, homeDesignId, new Date());
    return {
      professional: plan.professional,
      currency: plan.currency,
      vendors: plan.send.map((v) => ({
        vendorName: v.companyName,
        itemCount: v.itemCount,
        total: v.total,
        rooms: v.rooms,
      })),
      skipped: plan.skipped,
    };
  }

  /** D1: one click, one thread per vendor that takes inquiries; 409 NOTHING_TO_REQUEST when no vendor is left. */
  async send(
    userId: string,
    projectId: string,
    input: { homeDesignId: string; note?: string | null },
  ): Promise<QuoteRequestResponse> {
    const note = input.note?.trim() || null;
    const now = new Date();
    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.lockProject(tx, userId, projectId);
        if ((await tx.projectQuoteRequest.count({ where: { projectId } })) >= MAX_REQUESTS)
          throw new ConflictException({
            code: 'QUOTE_REQUEST_LIMIT',
            message: `At most ${MAX_REQUESTS} quote requests per project.`,
          });
        const plan = await this.plan(tx, userId, projectId, input.homeDesignId, now);
        if (plan.send.length === 0)
          throw new ConflictException({
            code: 'NOTHING_TO_REQUEST',
            message: 'No vendor in this design set can take a quote request now.',
            skipped: plan.skipped,
          });
        const request = await tx.projectQuoteRequest.create({
          data: {
            projectId,
            homeDesignId: plan.set.id,
            createdById: userId,
            note,
            skipped: plan.skipped as unknown as Prisma.InputJsonValue,
            createdAt: now,
          },
        });
        const threads: { id: string; vendor: (typeof plan.send)[number]; body: string }[] = [];
        for (const v of plan.send) {
          const snapshot: QuoteSnapshot = QuoteSnapshotSchema.parse({
            kind: 'projectQuote',
            v: 1,
            designName: QUOTE_DESIGN_NAME,
            capturedAt: now.toISOString(),
            currency: plan.currency,
            professional: plan.professional,
            itemCount: v.itemCount,
            total: v.total,
            rooms: v.rooms,
            note,
          });
          const body = quoteBody(v.rooms, note);
          const thread = await tx.inquiryThread.create({
            data: {
              userId,
              vendorId: v.vendorId,
              professional: plan.professional,
              quoteRequestId: request.id,
              lastMessageAt: now,
              createdAt: now,
            },
          });
          await tx.message.create({
            data: {
              threadId: thread.id,
              senderId: userId,
              body,
              attachedSummary: snapshot as unknown as Prisma.InputJsonValue,
              sentAt: now,
            },
          });
          // FR-REC-06 / CON-14: a request is a review-eligibility basis for each product in it, as an inquiry is.
          await tx.interactionEvent.createMany({
            data: v.productIds.map((productId) => ({
              userId,
              productId,
              type: InteractionType.INQUIRY,
              metadata: { threadId: thread.id, vendorId: v.vendorId, quoteRequestId: request.id },
            })),
          });
          await tx.vendorRequestEvent.create({
            data: {
              vendorId: v.vendorId,
              threadId: thread.id,
              source: VendorRequestSource.PROJECT_QUOTE,
              professional: plan.professional,
              createdAt: now,
            },
          });
          threads.push({ id: thread.id, vendor: v, body });
        }
        await tx.project.update({ where: { id: projectId }, data: { updatedAt: now } });
        return { requestId: request.id, threads };
      },
      { timeout: 30_000 },
    );
    void this.notifyVendors(userId, result.threads);
    const [view] = await this.views(userId, projectId, result.requestId);
    return view!;
  }

  /** D7: the project's requests, newest first, each vendor's thread with sent / answered. */
  async list(userId: string, projectId: string): Promise<QuoteRequestResponse[]> {
    const p = await this.prisma.project.findFirst({
      where: { id: projectId, userId },
      select: { id: true },
    });
    if (!p) throw notFound('Project');
    return this.views(userId, projectId);
  }

  // ───────────────────────── internals ─────────────────────────

  private async views(
    userId: string,
    projectId: string,
    onlyId?: string,
  ): Promise<QuoteRequestResponse[]> {
    const rows = await this.prisma.projectQuoteRequest.findMany({
      where: { projectId, project: { userId }, ...(onlyId ? { id: onlyId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        threads: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            number: true,
            userId: true,
            professional: true,
            vendor: { select: { slug: true, companyName: true } },
            messages: { orderBy: { sentAt: 'asc' }, take: 1, select: { attachedSummary: true } },
          },
        },
      },
    });
    const threadIds = rows.flatMap((r) => r.threads.map((t) => t.id));
    // The first message from anyone but the requester (a vendor teammate counts).
    const answered = threadIds.length
      ? await this.prisma.$queryRaw<{ thread_id: string; at: Date }[]>`
          SELECT m.thread_id, min(m.sent_at) AS at FROM messages m JOIN inquiry_threads th ON th.id = m.thread_id
          WHERE m.thread_id = ANY(${threadIds}::text[]) AND m.sender_id <> th.user_id GROUP BY m.thread_id`
      : [];
    const answeredAt = new Map(answered.map((a) => [a.thread_id, a.at]));
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      note: r.note,
      threads: r.threads.map((t) => {
        const snap = QuoteSnapshotSchema.safeParse(t.messages[0]?.attachedSummary);
        const at = answeredAt.get(t.id) ?? null;
        return {
          threadId: t.id,
          number: t.number,
          vendorName: t.vendor.companyName,
          vendorSlug: t.vendor.slug,
          itemCount: snap.success ? snap.data.itemCount : 0,
          total: snap.success ? snap.data.total : 0,
          currency: snap.success ? snap.data.currency : 'TRY',
          professional: t.professional,
          status: quoteStatus(at),
          answeredAt: at?.toISOString() ?? null,
        };
      }),
      skipped: SkippedVendorSchema.array().catch([]).parse(r.skipped),
    }));
  }

  /** D2/D3/D6/D8: the set, its cost split by vendor, who gets a thread and who is left out. Reads only. */
  private async plan(
    db: Tx | PrismaService,
    userId: string,
    projectId: string,
    homeDesignId: string,
    now: Date,
  ): Promise<Plan> {
    const project = await db.project.findFirst({
      where: { id: projectId, userId },
      select: { id: true },
    });
    if (!project) throw notFound('Project');
    const set = await db.homeDesign.findFirst({
      where: {
        id: homeDesignId,
        userId,
        deletedAt: null,
        home: { deletedAt: null, userId, spaces: { some: LIVE_SPACE }, projectLink: { projectId } },
      },
      select: { id: true, name: true },
    });
    if (!set) throw notFound('Design set');
    const cost = await this.homeDesigns.cost(userId, set.id);
    const roomRows = await db.room.findMany({
      where: { id: { in: cost.rooms.map((r) => r.roomId) }, userId },
      select: { id: true, name: true },
    });
    const roomName = new Map(roomRows.map((r) => [r.id, r.name]));
    const productIds = [
      ...new Set(
        cost.rooms.flatMap((r) =>
          [...r.cost.lines, ...r.cost.surfaceLines].map((l) => l.productId),
        ),
      ),
    ];
    // S5: a display product (Açık Katalog / ABO) is never quoted, nor is a product that is no longer public.
    const [shown, live] = await Promise.all([
      displayOnlyIds(db as PrismaService, productIds),
      db.product.findMany({
        where: { id: { in: productIds }, ...PUBLIC_PRODUCT_INPUT },
        select: { id: true },
      }),
    ]);
    const liveIds = new Set(live.map((p) => p.id));
    const quotable = (id: string) => liveIds.has(id) && !shown.has(id);
    const all = splitByVendor(cost.rooms, (id) => roomName.get(id) ?? '');
    const kept = new Map(
      splitByVendor(cost.rooms, (id) => roomName.get(id) ?? '', quotable).map((v) => [
        v.vendorId,
        v,
      ]),
    );

    const vendorIds = all.map((v) => v.vendorId);
    const [vendors, publicVendors, recent] = await Promise.all([
      db.vendorProfile.findMany({
        where: { id: { in: vendorIds } },
        select: {
          id: true,
          slug: true,
          companyName: true,
          contactPrefs: true,
          user: { select: { email: true } },
        },
      }),
      db.vendorProfile.findMany({
        where: { id: { in: vendorIds }, ...PUBLIC_VENDOR_INPUT },
        select: { id: true },
      }),
      db.inquiryThread.findMany({
        where: {
          vendorId: { in: vendorIds },
          quoteRequest: { projectId },
          createdAt: { gt: new Date(now.getTime() - REQUEST_WINDOW_MS) },
        },
        select: { vendorId: true },
      }),
    ]);
    const vendorOf = new Map(vendors.map((v) => [v.id, v]));
    const isPublic = new Set(publicVendors.map((v) => v.id));
    const recently = new Set(recent.map((r) => r.vendorId));

    const send: Plan['send'] = [];
    const skipped: SkippedVendor[] = [];
    for (const v of all) {
      const row = vendorOf.get(v.vendorId);
      const name = row?.companyName ?? '';
      const reason: SkippedVendor['reason'] | null =
        !row || !isPublic.has(v.vendorId)
          ? 'VENDOR_UNAVAILABLE'
          : isDisplayOnlyVendorSlug(row.slug)
            ? 'DISPLAY_ONLY'
            : !kept.has(v.vendorId)
              ? 'NO_QUOTABLE_ITEMS'
              : !publicContactPrefs(row.contactPrefs).inquiry
                ? 'INQUIRY_DISABLED'
                : recently.has(v.vendorId)
                  ? 'RECENTLY_REQUESTED'
                  : send.length >= MAX_VENDORS
                    ? 'TOO_MANY_VENDORS'
                    : null;
      if (reason) {
        skipped.push({ vendorName: name, itemCount: v.itemCount, reason });
        continue;
      }
      send.push({ ...kept.get(v.vendorId)!, companyName: name, email: row!.user.email });
    }
    const professional = await this.professional.isVerified(
      userId,
      db as Pick<Tx, 'professionalProfile'>,
    );
    return { set, currency: cost.currency, professional, send, skipped };
  }

  /** The vendor's usual new-inquiry mail (to the vendor account's address), named after the designer, never the client. */
  private async notifyVendors(
    userId: string,
    threads: { id: string; vendor: { email: string }; body: string }[],
  ): Promise<void> {
    try {
      const sender = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true },
      });
      const name = sender?.name?.trim() || 'Bir müşteri';
      for (const t of threads)
        await this.mail.sendInquiryNotification(t.vendor.email, name, t.body, t.id, 'vendor');
    } catch (err) {
      this.log.warn({ event: 'quote_requests.notify_failed', err: (err as Error).message });
    }
  }

  private async lockProject(tx: Tx, userId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM projects WHERE id = ${id} AND user_id = ${userId} FOR NO KEY UPDATE`;
    if (rows.length === 0) throw notFound('Project');
  }
}
