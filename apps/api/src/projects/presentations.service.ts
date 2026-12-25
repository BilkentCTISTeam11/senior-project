import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { externalProductId, externalProductUuid } from '@keyif/scene-schema';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type Prisma, PresentationResponseKind, type ProjectRender } from '../generated/prisma/client';
import { HomeDesignsService } from '../home-designs/home-designs.service';
import { LIVE_SPACE } from '../homes/homes.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { PHOTO_CACHE } from './external-product.view';
import { MAX_IMAGE_PIXELS, PhotoQueueFullError, photoQueue, type PhotoRefusal, prepareImage, type PreparedImage, PreparationTooLongError } from './image-step';
import {
  buildRooms,
  countFeedback,
  feedbackByItem,
  PresentationSnapshotSchema,
  type PresentationSnapshot,
  NOTIFY_INTERVAL_MS,
  svgRefusal,
} from './presentation.snapshot';
import { type NewFiles, PendingFileDeletionsService } from './pending-file-deletions.service';
import { detailView, feedbackView, presentationPrefix, RESPONSE_SELECT, summaryView } from './presentation.views';
import type {
  PresentationDetailResponse,
  PresentationItemFeedbackResponse,
  PresentationRespondDto,
  PresentationSummaryResponse,
} from './presentations.dto';
import { ProjectsService } from './projects.service';

/** D1: versions per project. */
export const MAX_PRESENTATIONS = 20;
/** D7: answers per version. */
export const MAX_RESPONSES = 1000;
/** D4. */
export const MAX_RENDERS = 12;
export const MAX_RENDER_BYTES = 10 * 1024 * 1024;
export const RENDER_MAX_SIDE = 2400;
/** D5. */
export const MAX_PLANS = 8;
/** PRO-V1-8 and PRO-V1-7b: pictures copied at a time, and how long a publish goes on starting copies. Product photos that are not copied by then are left out; a chosen render never is: the publish ends. */
const PHOTO_COPIES = 5;
const PHOTO_COPY_BUDGET_MS = 30_000;

const RENDER_RULES = { formats: ['jpeg', 'png', 'webp'], maxPixels: MAX_IMAGE_PIXELS, sides: [RENDER_MAX_SIDE] } as const;
const RENDER_REFUSALS: Record<PhotoRefusal, string> = {
  INVALID_IMAGE: 'A render must be a JPEG, PNG or WebP of at most 40 megapixels.',
  PHOTO_TOO_COMPLEX: 'A 16-bit or interlaced PNG can have at most 10 megapixels. Save it as a JPEG.',
};

/** On the disk (`PresentationUploads`): each file has a `path` and no `buffer`. */
export interface PresentationFiles {
  renders?: Express.Multer.File[];
  plans?: Express.Multer.File[];
}

const MetaSchema = z.object({
  homeDesignId: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
  note: z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((v) => (v ? v : null)),
  planLevels: z.array(z.string().trim().min(1).max(80)).max(MAX_PLANS).optional(),
  // PRO-V1-7b: the project's own renders, in the order of the presentation.
  renderIds: z
    .array(z.string().uuid().toLowerCase())
    .max(MAX_RENDERS)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
});

const RUN_LABELS: Record<string, string> = { BASE: 'Alt dolap tezgâhı ve süpürgeliği', WALL: 'Üst dolap kornişi' };

const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const renderGone = () => new NotFoundException({ code: 'NOT_FOUND', message: 'A chosen render was not found.', field: 'renderIds' });
const invalid = (message: string, extra: Record<string, unknown> = {}) =>
  new BadRequestException({ code: 'VALIDATION_FAILED', message, ...extra });

type Tx = Prisma.TransactionClient;
type ChosenRender = Pick<ProjectRender, 'id' | 'imageKey' | 'width' | 'height'>;

/**
 * PRO-V1-5 (docs/tasks/pro/PRO-V1-5-client-presentation.md): publishing a frozen presentation of one design set (D1-D5) and the
 * client's per-item answers through the project's share link (D7, D8). Owner only for the designer's side: a foreign or unknown
 * project, set or version answers 404. Publishing needs the plan's Pro tools (D9).
 *
 * LOCK ORDER: project row FOR NO KEY UPDATE (publish); presentation row FOR UPDATE (an answer). Files are written before the
 * transaction; when the publish fails they are deleted, or recorded for the daily job (`withNewFiles`).
 */
@Injectable()
export class PresentationsService {
  private readonly log = new Logger(PresentationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly homeDesigns: HomeDesignsService,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly projects: ProjectsService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  // ───────────────────────── designer ─────────────────────────

  /** The rights and the room for one more version, checked before the upload is received and again when it is there. */
  async assertMayPublish(userId: string, projectId: string): Promise<void> {
    await this.entitlements.assertUser(userId, 'presentation.publish');
    await this.ownProject(userId, projectId);
    if ((await this.prisma.projectPresentation.count({ where: { projectId } })) >= MAX_PRESENTATIONS) throw this.limit();
  }

  /** `left`: the client has gone. Nothing is prepared or stored for it any more; a publish that already stores its files goes on. */
  async publish(userId: string, projectId: string, rawMeta: unknown, files: PresentationFiles, left?: AbortSignal): Promise<PresentationDetailResponse> {
    await this.assertMayPublish(userId, projectId);
    const meta = this.parseMeta(rawMeta);
    const renders = files.renders ?? [];
    const plans = files.plans ?? [];
    const renderIds = meta.renderIds ?? [];
    if (renderIds.length + renders.length > MAX_RENDERS) throw invalid(`At most ${MAX_RENDERS} renders, chosen and uploaded ones together.`);
    if (plans.length > MAX_PLANS) throw invalid(`At most ${MAX_PLANS} plan sheets.`);
    const levels = meta.planLevels ?? [];
    if (levels.length !== plans.length) throw invalid('planLevels must name each plans file, in order.');

    // D2: a live set of a home that is linked to this project (and still live).
    const set = await this.prisma.homeDesign.findFirst({
      where: {
        id: meta.homeDesignId,
        userId,
        deletedAt: null,
        home: { deletedAt: null, userId, spaces: { some: LIVE_SPACE }, projectLink: { projectId } },
      },
      select: {
        id: true,
        name: true,
        home: {
          select: {
            name: true,
            spaces: { where: LIVE_SPACE, select: { createdAt: true, level: { select: { sortOrder: true } }, room: { select: { name: true } } } },
          },
        },
      },
    });
    if (!set) throw notFound('Design set');

    // Check every file before anything is stored.
    const chosen = await this.chosenRenders(userId, projectId, renderIds);
    const prepared = await this.prepareRenders(userId, renders, left);
    const sheets: Buffer[] = [];
    for (const [index, f] of plans.entries()) {
      const sheet = await readFile(f.path);
      const reason = svgRefusal(sheet);
      if (reason) throw new BadRequestException({ code: 'INVALID_PLAN', message: 'The plan sheet is not a plain SVG.', reason, index });
      sheets.push(sheet);
    }

    const cost = await this.homeDesigns.cost(userId, set.id);
    left?.throwIfAborted();
    const folder = `${presentationPrefix(userId, projectId)}${randomUUID()}/`;
    return this.fileDeletions.withNewFiles(async (newFiles) => {
      const store = (name: string, body: Buffer, type: string) => newFiles.store(`${folder}${name}`, () => this.storage.put(`${folder}${name}`, body, type));
      const renderUrls = await this.copyRenders(projectId, folder, newFiles, chosen);
      for (const r of prepared)
        renderUrls.push({ url: await store(`render-${renderUrls.length + 1}.webp`, r.data, 'image/webp'), width: r.width, height: r.height });
      const planUrls = [];
      for (const [i, sheet] of sheets.entries())
        planUrls.push({ level: levels[i]!, url: await store(`plan-${i + 1}.svg`, sheet, 'image/svg+xml') });

      const photos = await this.copyPhotos(userId, projectId, folder, newFiles, (cost.external?.lines ?? []).map((l) => l.productId));
      const snapshotRooms = await this.rooms(userId, cost.rooms, photos.urls);

      const snapshot: PresentationSnapshot = PresentationSnapshotSchema.parse({
        v: 1,
        currency: cost.currency,
        total: Math.round((cost.total + (cost.external?.subtotal ?? 0)) * 100) / 100,
        ...(cost.external?.unpricedCount ? { unpricedCount: cost.external.unpricedCount } : {}),
        homeName: homeLabel(set.home),
        setName: set.name,
        renders: renderUrls,
        plans: planUrls,
        rooms: snapshotRooms,
      });

      const created = await newFiles.commit(async (tx) => {
        await this.lockProject(tx, userId, projectId);
        const agg = await tx.projectPresentation.aggregate({ where: { projectId }, _count: true, _max: { version: true } });
        if (agg._count >= MAX_PRESENTATIONS) throw this.limit();
        const p = await tx.projectPresentation.create({
          data: {
            projectId,
            version: (agg._max.version ?? 0) + 1,
            homeDesignId: set.id,
            title: meta.title,
            note: meta.note,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            createdById: userId,
          },
        });
        await tx.project.update({ where: { id: projectId }, data: { updatedAt: new Date() } });
        return p;
      });
      return {
        ...detailView({ ...created, responses: [] }),
        ...(photos.leftOut ? { photosLeftOut: photos.leftOut } : {}),
        ...(photos.otherProject ? { photosOtherProject: photos.otherProject } : {}),
      };
    });
  }

  async list(userId: string, projectId: string): Promise<PresentationSummaryResponse[]> {
    await this.ownProject(userId, projectId);
    const rows = await this.prisma.projectPresentation.findMany({
      where: { projectId },
      orderBy: { version: 'desc' },
      include: { responses: { select: RESPONSE_SELECT } },
    });
    return rows.map(summaryView);
  }

  async get(userId: string, projectId: string, version: number): Promise<PresentationDetailResponse> {
    const p = await this.prisma.projectPresentation.findFirst({
      where: { projectId, version, project: { userId } },
      include: { responses: { select: RESPONSE_SELECT } },
    });
    if (!p) throw notFound('Presentation');
    return detailView(p);
  }

  /** D8: opening a version marks its answers seen (idempotent). */
  async markSeen(userId: string, projectId: string, version: number): Promise<void> {
    const { count } = await this.prisma.projectPresentation.updateMany({
      where: { projectId, version, project: { userId } },
      data: { designerSeenAt: new Date() },
    });
    if (count === 0) throw notFound('Presentation');
  }

  // ───────────────────────── client (public link) ─────────────────────────

  /** D7: one answer on one item of the latest version, through a live share link. */
  async respond(token: string, dto: PresentationRespondDto): Promise<PresentationItemFeedbackResponse> {
    const share = await this.projects.resolveShare(token);
    if (dto.kind === PresentationResponseKind.COMMENT && !dto.body)
      throw invalid('A comment needs text.', { field: 'body' });
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const latest = await tx.projectPresentation.findFirst({
        where: { projectId: share.projectId },
        orderBy: { version: 'desc' },
        select: { id: true, version: true },
      });
      if (!latest || dto.version > latest.version) throw notFound('Presentation');
      if (dto.version < latest.version)
        throw new ConflictException({
          code: 'PRESENTATION_SUPERSEDED',
          message: 'A newer version of this presentation was published.',
          version: latest.version,
        });
      const locked = await tx.$queryRaw<{ snapshot: unknown; project_name: string }[]>`
        SELECT p.snapshot, pr.name AS project_name FROM project_presentations p JOIN projects pr ON pr.id = p.project_id
        WHERE p.id = ${latest.id} FOR UPDATE OF p`;
      if (locked.length === 0) throw notFound('Presentation');
      const snapshot = PresentationSnapshotSchema.parse(locked[0]!.snapshot);
      if (!snapshot.rooms.some((r) => r.items.some((i) => i.key === dto.itemKey))) throw notFound('Item');
      if ((await tx.presentationResponse.count({ where: { presentationId: latest.id } })) >= MAX_RESPONSES)
        throw new ConflictException({ code: 'RESPONSE_LIMIT', message: `At most ${MAX_RESPONSES} answers per version.` });
      await tx.presentationResponse.create({
        data: {
          presentationId: latest.id,
          shareId: share.shareId,
          itemKey: dto.itemKey,
          kind: dto.kind,
          body: dto.body ?? null,
          authorName: dto.authorName ?? null,
          createdAt: now,
        },
      });
      await tx.projectPresentation.update({ where: { id: latest.id }, data: { lastResponseAt: now } });
      const rows = await tx.presentationResponse.findMany({ where: { presentationId: latest.id }, select: RESPONSE_SELECT });
      return { presentationId: latest.id, version: latest.version, projectName: locked[0]!.project_name, rows };
    });
    const feedback = feedbackByItem(result.rows);
    await this.notify(share.userId, share.projectId, result, countFeedback(feedback), now);
    return feedbackView(dto.itemKey, feedback.get(dto.itemKey));
  }

  // ───────────────────────── internals ─────────────────────────

  /** D8: at most one mail per version per 30 minutes, to a verified, live account; the client's words are never in it. */
  private async notify(
    userId: string,
    projectId: string,
    p: { presentationId: string; version: number; projectName: string },
    counts: { approved: number; changesRequested: number; comments: number },
    now: Date,
  ): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true, emailVerified: true, deletedAt: true, locale: true },
      });
      if (!user || !user.emailVerified || user.deletedAt) return;
      const claim = await this.prisma.projectPresentation.updateMany({
        where: { id: p.presentationId, OR: [{ notifiedAt: null }, { notifiedAt: { lte: new Date(now.getTime() - NOTIFY_INTERVAL_MS) } }] },
        data: { notifiedAt: now },
      });
      if (claim.count !== 1) return;
      await this.mail.sendPresentationResponses(user.email, user.name, {
        projectId,
        projectName: p.projectName,
        version: p.version,
        ...counts,
        locale: user.locale,
      });
    } catch (err) {
      this.log.warn({ event: 'presentations.notify_failed', err: (err as Error).message });
    }
  }

  private parseMeta(raw: unknown) {
    let value = raw;
    if (typeof raw === 'string') {
      try {
        value = JSON.parse(raw);
      } catch {
        throw invalid('meta is not valid JSON.', { field: 'meta' });
      }
    }
    const parsed = MetaSchema.safeParse(value);
    if (!parsed.success) throw invalid('meta is not valid.', { field: 'meta', issues: parsed.error.issues.map((i) => i.path.join('.')) });
    return parsed.data;
  }

  /**
   * D4, through the shared image step (PRO-PRESENTATION-IMAGE-STEP.md): one place in the line for the whole publish, one file after the
   * other. The first file that is refused names its place in the request.
   */
  private async prepareRenders(userId: string, files: readonly Express.Multer.File[], left?: AbortSignal): Promise<PreparedImage[]> {
    if (files.length === 0) return [];
    try {
      return await photoQueue.batch(userId, async (turn) => {
        const prepared: PreparedImage[] = [];
        for (const [index, file] of files.entries()) {
          const image = await turn(() => prepareImage(file.path, RENDER_RULES));
          if (typeof image === 'string') throw new BadRequestException({ code: image, message: RENDER_REFUSALS[image], index });
          prepared.push(...image);
        }
        return prepared;
      }, left);
    } catch (error) {
      if (error instanceof PreparationTooLongError)
        throw new ServiceUnavailableException({ code: 'PREPARATION_TIMEOUT', message: 'The renders took too long to prepare. Try again with fewer or smaller files.' });
      if (error instanceof PhotoQueueFullError)
        throw new HttpException({ code: 'PHOTO_BUSY', message: 'Too many images are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
      throw error;
    }
  }

  /** PRO-V1-7b: the owner's renders in this project, in the chosen order. */
  private async chosenRenders(userId: string, projectId: string, ids: string[]): Promise<ChosenRender[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.projectRender.findMany({
      where: { id: { in: ids }, projectId, project: { userId } },
      select: { id: true, imageKey: true, width: true, height: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => {
      const row = byId.get(id);
      if (!row) throw renderGone();
      return row;
    });
  }

  /**
   * PRO-V1-7b D12: the version's own copies of the chosen renders, so deleting a render never changes a published version. Unlike a product
   * photo, a render is never left out: a copy that fails ends the publish, and `withNewFiles` removes what was copied.
   */
  private async copyRenders(projectId: string, folder: string, newFiles: NewFiles, chosen: ChosenRender[]): Promise<PresentationSnapshot['renders']> {
    const copy = async ({ imageKey, width, height }: ChosenRender, n: number) => {
      const key = `${folder}render-${n}.webp`;
      return { url: await newFiles.store(key, () => this.storage.copyPresentationObject(imageKey, key, 'image/webp', PHOTO_CACHE)), width, height };
    };
    const copied: PresentationSnapshot['renders'] = [];
    try {
      for (let i = 0; i < chosen.length; i += PHOTO_COPIES)
        copied.push(...(await Promise.all(chosen.slice(i, i + PHOTO_COPIES).map((r, j) => copy(r, i + j + 1)))));
      return copied;
    } catch (err) {
      this.log.warn({ event: 'presentations.render_copy_failed', err: (err as Error).name });
      const left = await this.prisma.projectRender.count({ where: { id: { in: chosen.map((r) => r.id) }, projectId } });
      if (left < chosen.length) throw renderGone();
      throw new ServiceUnavailableException({ code: 'RENDER_COPY_FAILED', message: 'The chosen renders could not be copied. Try again shortly.' });
    }
  }

  /**
   * PRO-V1-8 (spec section 7): the version's own copies of the off-platform products' photos, so a later edit or deletion never changes a
   * published version. Both keys are made here: the source from the owner's row in this project, the copy in this version's folder. A photo that
   * cannot be copied is left out and counted (publishing goes on); a copy that failed or ran out of time is deleted and recorded (`withNewFiles`).
   */
  private async copyPhotos(userId: string, projectId: string, folder: string, newFiles: NewFiles, productIds: string[]): Promise<{ urls: Map<string, string>; leftOut: number; otherProject: number }> {
    const urls = new Map<string, string>();
    const ids = productIds.flatMap((id) => externalProductUuid(id) ?? []);
    if (!ids.length) return { urls, leftOut: 0, otherProject: 0 };
    const found = await this.prisma.externalProduct.findMany({
      where: { id: { in: ids }, project: { userId }, photoKey: { not: null } },
      select: { id: true, photoKey: true, projectId: true },
    });
    // A home moved to another project keeps its boxes, but this project's folder never takes a file of another one.
    const rows = found.filter((row) => row.projectId === projectId);
    const until = Date.now() + PHOTO_COPY_BUDGET_MS;
    const copy = async (row: (typeof rows)[number], n: number) => {
      if (!row.photoKey || Date.now() > until) return;
      const key = `${folder}product-${n}.webp`;
      try {
        const { photoKey } = row;
        const url = await newFiles.store(key, () => this.storage.copyPresentationObject(photoKey, key, 'image/webp', PHOTO_CACHE));
        urls.set(externalProductId(row.id), url);
      } catch (err) {
        this.log.warn({ event: 'presentations.photo_copy_failed', err: (err as Error).name });
      }
    };
    for (let i = 0; i < rows.length; i += PHOTO_COPIES) await Promise.all(rows.slice(i, i + PHOTO_COPIES).map((row, j) => copy(row, i + j + 1)));
    return { urls, leftOut: rows.length - urls.size, otherProject: found.length - rows.length };
  }

  /** D3: rooms and items from the set's cost, with room names, vendor names and each product's first catalogue image. */
  private async rooms(
    userId: string,
    costRooms: Awaited<ReturnType<HomeDesignsService['cost']>>['rooms'],
    photos: ReadonlyMap<string, string>,
  ): Promise<PresentationSnapshot['rooms']> {
    const roomRows = await this.prisma.room.findMany({ where: { id: { in: costRooms.map((r) => r.roomId) }, userId }, select: { id: true, name: true } });
    const roomName = new Map(roomRows.map((r) => [r.id, r.name]));
    const vendorName = new Map(costRooms.flatMap((r) => r.cost.vendors.map((v) => [v.vendorId, v.companyName] as const)));
    const productIds = [...new Set(costRooms.flatMap((r) => [...r.cost.lines, ...r.cost.surfaceLines].map((l) => l.productId)))];
    const images = await this.prisma.productImage.findMany({
      where: { productId: { in: productIds } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { productId: true, url: true },
    });
    const imageOf = new Map<string, string>();
    for (const img of images) if (!imageOf.has(img.productId)) imageOf.set(img.productId, img.url);
    return buildRooms(costRooms, {
      roomName: (id) => roomName.get(id) ?? '',
      vendorName: (id) => vendorName.get(id) ?? '',
      imageUrl: (id) => imageOf.get(id) ?? null,
      externalImageUrl: (id) => photos.get(id) ?? null,
      runLabel: (kind) => RUN_LABELS[kind ?? ''] ?? 'Dolap dizisi',
    });
  }

  private limit() {
    return new ConflictException({ code: 'PRESENTATION_LIMIT', message: `At most ${MAX_PRESENTATIONS} presentations per project.` });
  }

  private async ownProject(userId: string, projectId: string): Promise<void> {
    const p = await this.prisma.project.findFirst({ where: { id: projectId, userId }, select: { id: true } });
    if (!p) throw notFound('Project');
  }

  private async lockProject(tx: Tx, userId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${id} AND user_id = ${userId} FOR NO KEY UPDATE`;
    if (rows.length === 0) throw notFound('Project');
  }
}

/** The home's name as the project page shows it: its own name, else the first live room's (captured homes have no name). */
function homeLabel(home: { name: string | null; spaces: { createdAt: Date; level: { sortOrder: number }; room: { name: string } }[] }): string {
  const primary = [...home.spaces].sort(
    (a, b) => a.level.sortOrder - b.level.sortOrder || a.createdAt.getTime() - b.createdAt.getTime(),
  )[0];
  return home.name ?? primary?.room.name ?? '';
}
