import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { FileBucket, type Prisma, type ProjectRender } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { PHOTO_CACHE } from './external-product.view';
import { PhotoQueueFullError, photoQueue, prepareImage } from './image-step';
import { addPendingFileDeletions } from './pending-file-deletions';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix } from './presentation.views';
import type { ProjectRenderResponse, UploadProjectRenderDto } from './project-renders.dto';

/** D10: an abuse guard, not a plan quota. */
export const MAX_PROJECT_RENDERS = 100;
export const MAX_RENDER_UPLOAD_BYTES = 10 * 1024 * 1024;
/** The browser sends JPEG only. The stored picture and the small one for lists come from one decode. */
const RULES = { formats: ['jpeg'], maxPixels: 10_000_000, sides: [2400, 480] } as const;

const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const full = () => new ConflictException({ code: 'RENDER_LIMIT', message: `At most ${MAX_PROJECT_RENDERS} renders per project.` });
const notAnImage = () => new BadRequestException({ code: 'INVALID_IMAGE', message: 'The render must be a JPEG of at most 10 MB and 10 megapixels.' });

/** The same key was stored while this upload was prepared: its files go, and the answer is the stored row. */
class AlreadyStored extends ConflictException {
  constructor(readonly row: ProjectRender) {
    super();
  }
}

/**
 * PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md section 4): the renders of a project's designs. Owner only: a foreign or unknown
 * project, design or render answers 404 alike. While `PROJECT_RENDERS_ENABLED` is off only reading and deleting work.
 *
 * The files are in the public bucket under long random names, as product photos and presentation renders are (D11): the list is private,
 * an address is not. A presentation copies them inside that bucket (`copyPresentationObject`).
 *
 * LOCK ORDER: project row FOR NO KEY UPDATE (upload). No storage call runs inside a transaction. The files of a deleted render are
 * recorded with the deletion and deleted after it (PRO-PENDING-FILE-DELETIONS).
 */
@Injectable()
export class ProjectRendersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  async list(userId: string, projectId: string): Promise<ProjectRenderResponse[]> {
    await this.ownProject(userId, projectId);
    const rows = await this.prisma.projectRender.findMany({
      where: { projectId, project: { userId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.view(row));
  }

  /** Before the body is read (`ProjectRenderUpload`). */
  async assertMayUpload(userId: string, projectId: string): Promise<void> {
    if (!this.config.get('PROJECT_RENDERS_ENABLED'))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Renders cannot be stored in a project here.',
        details: { feature: 'PROJECT_RENDERS_ENABLED' },
      });
    await this.entitlements.assertUser(userId, 'project.create'); // the Pro tools gate of the projects themselves
    await this.ownProject(userId, projectId);
  }

  /** `assertMayUpload` has run. A repeated or refused upload costs no decode; the row is written last, and a refusal then leaves no file. */
  async store(userId: string, projectId: string, dto: UploadProjectRenderDto, file: Express.Multer.File | undefined): Promise<ProjectRenderResponse> {
    const design = await this.prisma.design.findFirst({
      where: { id: dto.designId, userId, deletedAt: null, room: { deletedAt: null }, home: { deletedAt: null, userId, projectLink: { projectId } } },
      select: { name: true },
    });
    if (!design) throw notFound('Design');
    const { batchId, position } = dto;
    const key = { projectId_batchId_position: { projectId, batchId, position } };
    const known = await this.prisma.projectRender.findUnique({ where: key });
    if (known) return this.view(known);
    if ((await this.prisma.projectRender.count({ where: { projectId } })) >= MAX_PROJECT_RENDERS) throw full();
    if (!file) throw notAnImage();

    const prepared = await photoQueue.run(userId, () => prepareImage(file.buffer, RULES)).catch((error: unknown) => {
      if (error instanceof PhotoQueueFullError)
        throw new HttpException({ code: 'PHOTO_BUSY', message: 'Too many images are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
      throw error;
    });
    if (typeof prepared === 'string') throw notAnImage();
    const [image, thumb] = prepared as [(typeof prepared)[number], (typeof prepared)[number]];
    const path = `${presentationPrefix(userId, projectId)}renders/${randomUUID()}`;
    const [imageKey, thumbKey] = [`${path}.webp`, `${path}-s.webp`];
    try {
      const row = await this.fileDeletions.withNewFiles(async (files) => {
        const put = (name: string, body: Buffer) => files.store(name, () => this.storage.put(name, body, 'image/webp', PHOTO_CACHE));
        await Promise.all([put(imageKey, image.data), put(thumbKey, thumb.data)]);
        return files.commit(async (tx) => {
          const project = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${projectId} AND user_id = ${userId} FOR NO KEY UPDATE`;
          if (project.length === 0) throw notFound('Project');
          const stored = await tx.projectRender.findUnique({ where: key });
          if (stored) throw new AlreadyStored(stored);
          if ((await tx.projectRender.count({ where: { projectId } })) >= MAX_PROJECT_RENDERS) throw full();
          return tx.projectRender.create({
            data: {
              projectId, designId: dto.designId, designName: design.name, batchId, position, name: dto.name,
              width: image.width, height: image.height, bytes: image.data.length + thumb.data.length, imageKey, thumbKey,
            },
          });
        });
      });
      return this.view(row);
    } catch (error) {
      if (error instanceof AlreadyStored) return this.view(error.row);
      throw error;
    }
  }

  async remove(userId: string, projectId: string, id: string): Promise<void> {
    const keys = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const rows = await tx.$queryRaw<{ image_key: string; thumb_key: string }[]>`
        DELETE FROM project_renders r USING projects p
         WHERE r.id = ${id} AND r.project_id = ${projectId} AND p.id = r.project_id AND p.user_id = ${userId}
        RETURNING r.image_key, r.thumb_key`;
      if (rows.length === 0) throw notFound('Render');
      const files = [rows[0]!.image_key, rows[0]!.thumb_key];
      await addPendingFileDeletions(tx, FileBucket.PUBLIC, files);
      return files;
    });
    await Promise.all(keys.map((key) => this.fileDeletions.deleteNow(key)));
  }

  private view(r: ProjectRender): ProjectRenderResponse {
    return {
      id: r.id,
      batchId: r.batchId,
      position: r.position,
      name: r.name,
      designId: r.designId,
      designName: r.designName,
      width: r.width,
      height: r.height,
      url: this.storage.publicUrlFor(r.imageKey),
      thumbUrl: this.storage.publicUrlFor(r.thumbKey),
      createdAt: r.createdAt.toISOString(),
    };
  }

  private async ownProject(userId: string, id: string): Promise<void> {
    if ((await this.prisma.project.count({ where: { id, userId } })) === 0) throw notFound('Project');
  }
}
