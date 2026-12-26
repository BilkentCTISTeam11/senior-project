import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { answered, STORAGE_CALL_MS, StorageTimeout } from './pending-file-deletions.service';
import {
  countFeedback,
  feedbackByItem,
  type ItemFeedback,
  PresentationSnapshotSchema,
  type ResponseRow,
} from './presentation.snapshot';
import type {
  PresentationDetailResponse,
  PresentationItemFeedbackResponse,
  PresentationRoomResponse,
  PresentationSummaryResponse,
  PublicPresentationResponse,
} from './presentations.dto';

/**
 * PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): the read side of presentations that the project pages need (the
 * unseen badge, the client's view of the latest version) and the stored files' clean-up. It lives in ProjectsModule, which the
 * publish side (PresentationsModule) imports: that way projects never depend on the design-set cost and no module cycle forms.
 */

/**
 * Stored files: `presentations/<user tag>/<project tag>/<folder>/…`, so a project or a whole account can be cleared by prefix.
 * The tags are one-way hashes of the ids: the file URLs are public (the client's link), and they must not reveal the account's
 * or the project's id. PRO-V1-8 keeps the photos of external products in the same project folder (`product-photos/`), so both purges
 * cover them. An empty id is refused: it must never name the account's whole folder, or one shared by every empty id.
 */
export function presentationTag(id: string): string {
  if (!id) throw new Error('presentation folder: empty id');
  return createHash('sha256').update(`presentation:${id}`).digest('base64url').slice(0, 22);
}
export const presentationPrefix = (userId: string, projectId?: string) =>
  projectId !== undefined
    ? `presentations/${presentationTag(userId)}/${presentationTag(projectId)}/`
    : `presentations/${presentationTag(userId)}/`;

export const RESPONSE_SELECT = { itemKey: true, kind: true, body: true, authorName: true, createdAt: true } as const;

export interface PresentationRow {
  version: number;
  title: string;
  note: string | null;
  snapshot: unknown;
  publishedAt: Date;
  lastResponseAt: Date | null;
  designerSeenAt: Date | null;
  responses: ResponseRow[];
}

const emptyFeedback: ItemFeedback = { status: null, statusAt: null, comments: [] };

export function feedbackView(itemKey: string, f: ItemFeedback | undefined): PresentationItemFeedbackResponse {
  const v = f ?? emptyFeedback;
  return { itemKey, status: v.status, statusAt: v.statusAt, comments: v.comments };
}

export const isUnseen = (p: { lastResponseAt: Date | null; designerSeenAt: Date | null }) =>
  p.lastResponseAt !== null && (p.designerSeenAt === null || p.lastResponseAt > p.designerSeenAt);

function content(p: PresentationRow) {
  const snap = PresentationSnapshotSchema.parse(p.snapshot);
  const feedback = feedbackByItem(p.responses);
  const rooms: PresentationRoomResponse[] = snap.rooms.map((r) => ({
    name: r.name,
    total: r.total,
    quoteOnly: r.quoteOnly,
    items: r.items.map((i) => {
      const f = feedback.get(i.key) ?? emptyFeedback;
      return { ...i, status: f.status, statusAt: f.statusAt, comments: f.comments };
    }),
  }));
  return { snap, feedback, rooms };
}

/** PRO-V1-8: only when the version holds products without a price. */
const unpriced = (snap: { unpricedCount?: number }) => (snap.unpricedCount ? { unpricedCount: snap.unpricedCount } : {});

export function summaryView(p: PresentationRow): PresentationSummaryResponse {
  const { snap, feedback } = content(p);
  return {
    version: p.version,
    title: p.title,
    note: p.note,
    homeName: snap.homeName,
    setName: snap.setName,
    itemCount: snap.rooms.reduce((n, r) => n + r.items.length, 0),
    publishedAt: p.publishedAt.toISOString(),
    lastResponseAt: p.lastResponseAt?.toISOString() ?? null,
    unseen: isUnseen(p),
    counts: countFeedback(feedback),
  };
}

export function detailView(p: PresentationRow): PresentationDetailResponse {
  const { snap, rooms } = content(p);
  return { ...summaryView(p), currency: snap.currency, total: snap.total, ...unpriced(snap), renders: snap.renders, plans: snap.plans, rooms };
}

export function publicView(p: PresentationRow): PublicPresentationResponse {
  const { snap, rooms } = content(p);
  return {
    version: p.version,
    title: p.title,
    note: p.note,
    homeName: snap.homeName,
    setName: snap.setName,
    publishedAt: p.publishedAt.toISOString(),
    currency: snap.currency,
    total: snap.total,
    ...unpriced(snap),
    renders: snap.renders,
    plans: snap.plans,
    rooms,
  };
}

@Injectable()
export class PresentationViews {
  private readonly log = new Logger(PresentationViews.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** D8: the projects of this user with an answer newer than the designer's last look at that version. */
  async unseenProjectIds(userId: string, projectId?: string): Promise<Set<string>> {
    const rows = await this.prisma.projectPresentation.findMany({
      where: { project: { userId }, ...(projectId ? { projectId } : {}), lastResponseAt: { not: null } },
      select: { projectId: true, lastResponseAt: true, designerSeenAt: true },
    });
    return new Set(rows.filter(isUnseen).map((r) => r.projectId));
  }

  /** D6: the latest version with every answer, or null before the first publish. */
  async publicLatest(projectId: string): Promise<PublicPresentationResponse | null> {
    const p = await this.prisma.projectPresentation.findFirst({
      where: { projectId },
      orderBy: { version: 'desc' },
      include: { responses: { select: RESPONSE_SELECT } },
    });
    return p ? publicView(p) : null;
  }

  /**
   * D10: deletes every stored file under the prefix (best effort per object). 'pending' when listing or any delete failed, so an
   * account purge can be retried; a project delete only logs it. Never throws; safe to run again. Each storage call is waited for at most
   * 30 s, and the first one without an answer is the last. A project delete, whose folder is recorded for the daily job, also starts none after 30 s.
   */
  async deleteFiles(userId: string, projectId?: string): Promise<'done' | 'pending'> {
    try {
      const until = projectId === undefined ? Infinity : Date.now() + STORAGE_CALL_MS;
      const keys = await answered(this.storage.listKeys(presentationPrefix(userId, projectId)));
      let failed = 0;
      for (const [i, key] of keys.entries()) {
        const error = Date.now() < until ? await answered(this.storage.deleteStrict(key)).then(() => null, (e: unknown) => e) : new StorageTimeout();
        if (error instanceof StorageTimeout) {
          failed += keys.length - i;
          break;
        }
        if (error) failed++;
      }
      if (failed) this.log.warn({ event: 'presentations.files_delete_failed', failed });
      return failed ? 'pending' : 'done';
    } catch (err) {
      this.log.warn({ event: 'presentations.files_list_failed', err: (err as Error).message });
      return 'pending';
    }
  }
}
