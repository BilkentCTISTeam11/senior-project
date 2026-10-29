import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InteractionType, type Prisma, ReplyStatus, ReportSource, ReportStatus, ReviewStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type ReviewFilter = 'all' | 'awaiting' | 'five' | 'low' | 'reported';
const DAY = 24 * 3600_000;
/** A question or review waiting longer than this is flagged as urgent / priority. */
const URGENT_MS = 48 * 3600_000;

const round1 = (n: number): number => Math.round(n * 10) / 10;
const avg = (values: number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** Words that map a review to a recurring topic (accent-insensitive, matched on the lower-cased body). */
const THEMES: Record<string, string[]> = {
  design: ['tasarim', 'gorunum', 'sik', 'modern', 'estetik'],
  material: ['malzeme', 'kalite', 'kumas', 'iscilik', 'dayanik'],
  fit: ['olcu', 'uyum', 'yerles', 'sigdi', 'boyut'],
  colour: ['renk', 'reng', 'ton', 'isik'],
  installation: ['kurulum', 'montaj', 'kolay'],
  delivery: ['teslimat', 'kargo', 'paket', 'gecikme'],
};
const fold = (s: string): string =>
  s
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ç/g, 'c')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u');

export interface ReplyView {
  id: string;
  status: ReplyStatus;
  body: string;
  moderationNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface VendorReviewItem {
  id: string;
  rating: number;
  body: string;
  createdAt: string;
  status: ReviewStatus;
  product: { id: string; name: string; slug: string; sku: string | null; thumbnailUrl: string | null };
  customer: { id: string; name: string };
  placedInDesign: boolean;
  reply: ReplyView | null;
  reported: boolean;
  /** No reply yet, or the last one was rejected and needs rewriting. */
  awaitingReply: boolean;
  priority: boolean;
}

const replyView = (r: { id: string; status: ReplyStatus; body: string; moderationNote: string | null; createdAt: Date; decidedAt: Date | null } | null): ReplyView | null =>
  r ? { id: r.id, status: r.status, body: r.body, moderationNote: r.moderationNote, createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null } : null;

/** V15/V21/V22/V23/V29: what a vendor sees of its reviews, questions and store rating. Every query is scoped to the tenant. */
@Injectable()
export class VendorReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────── product reviews ─────────────────────────

  private async loadProductReviews(vendorId: string, where: Prisma.ProductReviewWhereInput = {}) {
    return this.prisma.productReview.findMany({
      where: { product: { vendorId }, ...where },
      orderBy: { createdAt: 'desc' },
      include: {
        product: { select: { id: true, name: true, slug: true, sku: true, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } } },
        user: { select: { id: true, name: true } },
        reply: true,
        reports: { where: { status: ReportStatus.OPEN }, select: { id: true } },
      },
    });
  }

  private async placedSet(rows: { userId: string; productId: string }[]): Promise<Set<string>> {
    if (rows.length === 0) return new Set();
    const events = await this.prisma.interactionEvent.findMany({
      where: { type: InteractionType.PLACE, OR: rows.map((r) => ({ userId: r.userId, productId: r.productId })) },
      select: { userId: true, productId: true },
    });
    return new Set(events.map((e) => `${e.userId}:${e.productId}`));
  }

  private toItem(r: Awaited<ReturnType<VendorReviewsService['loadProductReviews']>>[number], placed: Set<string>, now: number): VendorReviewItem {
    const awaitingReply = r.status === ReviewStatus.PUBLISHED && (!r.reply || r.reply.status === ReplyStatus.REJECTED);
    return {
      id: r.id,
      rating: r.rating,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      status: r.status,
      product: { id: r.product.id, name: r.product.name, slug: r.product.slug, sku: r.product.sku, thumbnailUrl: r.product.images[0]?.url ?? null },
      customer: r.user,
      placedInDesign: placed.has(`${r.userId}:${r.productId}`),
      reply: replyView(r.reply),
      reported: r.reports.length > 0,
      awaitingReply,
      priority: awaitingReply && (r.rating <= 3 || now - r.createdAt.getTime() > URGENT_MS),
    };
  }

  async overview(vendorId: string, filter: ReviewFilter, productId?: string, q?: string) {
    const all = await this.loadProductReviews(vendorId, { status: ReviewStatus.PUBLISHED });
    const placed = await this.placedSet(all);
    const now = Date.now();
    const items = all.map((r) => this.toItem(r, placed, now));

    const cutoff = now - 30 * DAY;
    const before = all.filter((r) => r.createdAt.getTime() < cutoff).map((r) => r.rating);
    const average = avg(all.map((r) => r.rating));
    const beforeAvg = avg(before);
    const answered = items.filter((i) => i.reply && i.reply.status !== 'REJECTED').length;
    const questions = await this.questionCounts(vendorId);

    const distribution = [5, 4, 3, 2, 1].map((stars) => {
      const count = all.filter((r) => r.rating === stars).length;
      return { stars, count, percent: all.length ? Math.round((count / all.length) * 100) : 0 };
    });
    const byProduct = new Map<string, { id: string; name: string; ratings: number[] }>();
    for (const r of all) {
      const entry = byProduct.get(r.productId) ?? { id: r.product.id, name: r.product.name, ratings: [] };
      entry.ratings.push(r.rating);
      byProduct.set(r.productId, entry);
    }
    const topProducts = [...byProduct.values()]
      .map((p) => ({ id: p.id, name: p.name, count: p.ratings.length, average: round1(avg(p.ratings) ?? 0) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    const needle = q?.trim() ? fold(q.trim()) : null;
    const filtered = items.filter((i) => {
      if (productId && i.product.id !== productId) return false;
      if (filter === 'awaiting' && !i.awaitingReply) return false;
      if (filter === 'five' && i.rating !== 5) return false;
      if (filter === 'low' && i.rating > 3) return false;
      if (filter === 'reported' && !i.reported) return false;
      if (needle && ![i.customer.name, i.product.name, i.body].some((s) => fold(s).includes(needle))) return false;
      return true;
    });

    return {
      items: filtered.slice(0, 300),
      metrics: {
        average: average === null ? null : round1(average),
        averageDelta: average !== null && beforeAvg !== null ? round1(average - beforeAvg) : null,
        total: all.length,
        new30: all.filter((r) => r.createdAt.getTime() >= cutoff).length,
        awaiting: items.filter((i) => i.awaitingReply).length,
        priority: items.filter((i) => i.priority).length,
        reported: items.filter((i) => i.reported).length,
        responseRate: all.length ? Math.round((answered / all.length) * 100) : null,
        questions,
      },
      distribution,
      topProducts,
    };
  }

  async detail(vendorId: string, id: string) {
    // A removed review is gone for the store too; a hidden one stays visible to it, marked.
    const all = await this.loadProductReviews(vendorId, { status: { not: ReviewStatus.REMOVED } });
    const index = all.findIndex((r) => r.id === id);
    if (index < 0) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    const review = all[index]!;
    const placed = await this.placedSet([review]);
    const mine = all.filter((r) => r.userId === review.userId && r.status === ReviewStatus.PUBLISHED);
    const productReviews = all.filter((r) => r.productId === review.productId && r.status === ReviewStatus.PUBLISHED);
    const product = await this.prisma.product.findUniqueOrThrow({ where: { id: review.productId }, select: { status: true, averageScore: true, reviewCount: true } });
    const newer = all[index - 1];
    const older = all[index + 1];
    return {
      review: this.toItem(review, placed, Date.now()),
      product: {
        id: review.product.id,
        name: review.product.name,
        slug: review.product.slug,
        sku: review.product.sku,
        thumbnailUrl: review.product.images[0]?.url ?? null,
        status: product.status,
        average: round1(Number(product.averageScore)),
        reviewCount: product.reviewCount || productReviews.length,
      },
      customer: { name: review.user.name, reviewCount: mine.length, average: round1(avg(mine.map((r) => r.rating)) ?? 0) },
      previousId: newer?.id ?? null,
      nextId: older?.id ?? null,
    };
  }

  async replyToProductReview(vendorId: string, authorId: string, id: string, body: string): Promise<ReplyView> {
    const review = await this.prisma.productReview.findFirst({ where: { id, product: { vendorId }, status: { not: ReviewStatus.REMOVED } }, include: { reply: true } });
    if (!review) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    return this.writeReply(vendorId, authorId, { productReviewId: id }, review.reply, body);
  }

  async reportProductReview(vendorId: string, reporterId: string, id: string, reason: string): Promise<{ id: string }> {
    const review = await this.prisma.productReview.findFirst({ where: { id, product: { vendorId }, status: { not: ReviewStatus.REMOVED } }, select: { id: true } });
    if (!review) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    return this.writeReport(vendorId, reporterId, { productReviewId: id }, reason);
  }

  private async writeReply(
    vendorId: string,
    authorId: string,
    target: { productReviewId: string } | { storeReviewId: string },
    existing: { id: string; status: ReplyStatus } | null,
    body: string,
  ): Promise<ReplyView> {
    const text = body.trim();
    if (existing && existing.status !== ReplyStatus.REJECTED) {
      throw new ConflictException({ code: 'REPLY_EXISTS', message: 'This review already has a reply; each review gets one public reply.' });
    }
    const row = existing
      ? await this.prisma.reviewReply.update({ where: { id: existing.id }, data: { body: text, authorId, status: ReplyStatus.PENDING, moderationNote: null, decidedAt: null, decidedById: null } })
      : await this.prisma.reviewReply.create({ data: { ...target, vendorId, authorId, body: text } });
    return replyView(row)!;
  }

  private async writeReport(
    vendorId: string,
    reporterId: string,
    target: { productReviewId: string } | { storeReviewId: string },
    reason: string,
  ): Promise<{ id: string }> {
    // Customers' reports on the same review don't count: the store files its own.
    const open = await this.prisma.reviewReport.findFirst({ where: { ...target, vendorId, source: ReportSource.VENDOR, status: ReportStatus.OPEN }, select: { id: true } });
    if (open) throw new ConflictException({ code: 'REPORT_EXISTS', message: 'This review is already reported and waiting for a decision.' });
    const row = await this.prisma.reviewReport.create({ data: { ...target, vendorId, reporterId, source: ReportSource.VENDOR, reason: reason.trim() } });
    return { id: row.id };
  }

  // ───────────────────────── store reviews (V29) ─────────────────────────

  async storeOverview(vendorId: string, filter: 'all' | 'awaiting' | 'reported') {
    const rows = await this.prisma.storeReview.findMany({
      where: { vendorId, status: ReviewStatus.PUBLISHED },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { id: true, name: true } }, reply: true, reports: { where: { status: ReportStatus.OPEN }, select: { id: true } } },
    });
    const threads = await this.prisma.inquiryThread.findMany({ where: { vendorId, userId: { in: rows.map((r) => r.userId) } }, select: { userId: true, _count: { select: { messages: { where: { attachedDesignId: { not: null } } } } } } });
    const withDesign = new Set(threads.filter((t) => t._count.messages > 0).map((t) => t.userId));
    const items = rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      communication: r.communication,
      accuracy: r.accuracy,
      responseSpeed: r.responseSpeed,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      customer: r.user,
      placedInDesign: withDesign.has(r.userId),
      reply: replyView(r.reply),
      reported: r.reports.length > 0,
      awaitingReply: !r.reply || r.reply.status === ReplyStatus.REJECTED,
    }));
    const sub = (key: 'communication' | 'accuracy' | 'responseSpeed') => {
      const a = avg(rows.map((r) => r[key]).filter((v): v is number => v !== null));
      return a === null ? null : round1(a);
    };
    const average = avg(rows.map((r) => r.rating));
    return {
      average: average === null ? null : round1(average),
      total: rows.length,
      distribution: [5, 4, 3, 2, 1].map((stars) => {
        const count = rows.filter((r) => r.rating === stars).length;
        return { stars, count, percent: rows.length ? Math.round((count / rows.length) * 100) : 0 };
      }),
      subScores: { communication: sub('communication'), accuracy: sub('accuracy'), responseSpeed: sub('responseSpeed') },
      items: items.filter((i) => (filter === 'awaiting' ? i.awaitingReply : filter === 'reported' ? i.reported : true)),
      awaiting: items.filter((i) => i.awaitingReply).length,
    };
  }

  async replyToStoreReview(vendorId: string, authorId: string, id: string, body: string): Promise<ReplyView> {
    const review = await this.prisma.storeReview.findFirst({ where: { id, vendorId, status: { not: ReviewStatus.REMOVED } }, include: { reply: true } });
    if (!review) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    return this.writeReply(vendorId, authorId, { storeReviewId: id }, review.reply, body);
  }

  async reportStoreReview(vendorId: string, reporterId: string, id: string, reason: string): Promise<{ id: string }> {
    const review = await this.prisma.storeReview.findFirst({ where: { id, vendorId, status: { not: ReviewStatus.REMOVED } }, select: { id: true } });
    if (!review) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Review not found.' });
    return this.writeReport(vendorId, reporterId, { storeReviewId: id }, reason);
  }

  // ───────────────────────── questions (V15) ─────────────────────────

  async questionCounts(vendorId: string): Promise<{ total: number; unanswered: number; urgent: number }> {
    const rows = await this.prisma.productQuestion.findMany({
      where: { product: { vendorId }, status: ReviewStatus.PUBLISHED },
      select: { createdAt: true, answer: { select: { id: true } } },
    });
    const open = rows.filter((r) => !r.answer);
    return { total: rows.length, unanswered: open.length, urgent: open.filter((r) => Date.now() - r.createdAt.getTime() > URGENT_MS).length };
  }

  async questions(vendorId: string, filter: 'all' | 'unanswered') {
    const rows = await this.prisma.productQuestion.findMany({
      where: { product: { vendorId }, status: ReviewStatus.PUBLISHED },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { product: { select: { id: true, name: true } }, user: { select: { name: true } }, answer: true },
    });
    const items = rows.map((q) => ({
      id: q.id,
      body: q.body,
      createdAt: q.createdAt.toISOString(),
      urgent: !q.answer && Date.now() - q.createdAt.getTime() > URGENT_MS,
      product: q.product,
      customer: { name: q.user.name },
      answer: q.answer ? { body: q.answer.body, createdAt: q.answer.createdAt.toISOString() } : null,
    }));
    return { items: items.filter((i) => (filter === 'unanswered' ? !i.answer : true)), counts: await this.questionCounts(vendorId) };
  }

  async answerQuestion(vendorId: string, authorId: string, id: string, body: string) {
    const question = await this.prisma.productQuestion.findFirst({ where: { id, product: { vendorId } }, include: { answer: true } });
    if (!question) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Question not found.' });
    if (question.answer) throw new ConflictException({ code: 'ANSWER_EXISTS', message: 'This question is already answered.' });
    const row = await this.prisma.productAnswer.create({ data: { questionId: id, vendorId, authorId, body: body.trim() } });
    return { id: row.id, body: row.body, createdAt: row.createdAt.toISOString() };
  }

  // ───────────────────────── analytics (V23) ─────────────────────────

  async analytics(vendorId: string, days: number, productId?: string) {
    const now = Date.now();
    const from = now - days * DAY;
    const previousFrom = from - days * DAY;
    const rows = await this.prisma.productReview.findMany({
      where: { product: { vendorId }, status: ReviewStatus.PUBLISHED, createdAt: { gte: new Date(previousFrom) }, ...(productId ? { productId } : {}) },
      include: { product: { select: { id: true, name: true } }, reply: { select: { status: true, createdAt: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const current = rows.filter((r) => r.createdAt.getTime() >= from);
    const previous = rows.filter((r) => r.createdAt.getTime() < from);

    const stat = (set: typeof rows) => {
      const replied = set.filter((r) => r.reply && r.reply.status !== ReplyStatus.REJECTED);
      const hours = replied.map((r) => (r.reply!.createdAt.getTime() - r.createdAt.getTime()) / 3600_000);
      return {
        average: avg(set.map((r) => r.rating)),
        responseRate: set.length ? (replied.length / set.length) * 100 : null,
        responseHours: avg(hours),
        positiveShare: set.length ? (set.filter((r) => r.rating >= 4).length / set.length) * 100 : null,
      };
    };
    const now30 = stat(current);
    const prev = stat(previous);
    const delta = (a: number | null, b: number | null, digits = 1) => (a !== null && b !== null ? Number((a - b).toFixed(digits)) : null);

    // Weekly average, oldest week first; weeks without reviews are null so the chart shows a gap.
    const weeks: { weekStart: string; average: number | null; count: number }[] = [];
    const weekMs = 7 * DAY;
    const buckets = Math.max(1, Math.ceil((now - from) / weekMs));
    for (let i = 0; i < buckets; i++) {
      const start = from + i * weekMs;
      const inWeek = current.filter((r) => r.createdAt.getTime() >= start && r.createdAt.getTime() < start + weekMs);
      const a = avg(inWeek.map((r) => r.rating));
      weeks.push({ weekStart: new Date(start).toISOString(), average: a === null ? null : round1(a), count: inWeek.length });
    }

    const themes = Object.entries(THEMES)
      .map(([key, words]) => {
        const hit = current.filter((r) => words.some((w) => fold(r.body).includes(w)));
        return { key, positive: hit.filter((r) => r.rating >= 4).length, negative: hit.filter((r) => r.rating <= 3).length };
      })
      .filter((t) => t.positive + t.negative > 0)
      .sort((a, b) => b.positive + b.negative - (a.positive + a.negative));

    const byProduct = new Map<string, { id: string; name: string; ratings: number[] }>();
    for (const r of current) {
      const entry = byProduct.get(r.productId) ?? { id: r.product.id, name: r.product.name, ratings: [] };
      entry.ratings.push(r.rating);
      byProduct.set(r.productId, entry);
    }
    const productRatings = [...byProduct.values()]
      .map((p) => ({ id: p.id, name: p.name, count: p.ratings.length, average: round1(avg(p.ratings) ?? 0) }))
      .sort((a, b) => b.average - a.average || b.count - a.count);

    return {
      range: { from: new Date(from).toISOString(), to: new Date(now).toISOString(), days },
      metrics: {
        average: now30.average === null ? null : round1(now30.average),
        averageDelta: delta(now30.average, prev.average),
        responseRate: now30.responseRate === null ? null : Math.round(now30.responseRate),
        responseRateDelta: delta(now30.responseRate, prev.responseRate, 0),
        responseHours: now30.responseHours === null ? null : round1(now30.responseHours),
        responseHoursDelta: delta(now30.responseHours, prev.responseHours),
        positiveShare: now30.positiveShare === null ? null : Math.round(now30.positiveShare),
        positiveShareDelta: delta(now30.positiveShare, prev.positiveShare, 0),
        total: current.length,
      },
      trend: weeks,
      themes,
      productRatings,
    };
  }
}
