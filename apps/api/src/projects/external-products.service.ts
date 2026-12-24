import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { AnchorType, type ExternalProduct, ExternalProductKind, FileBucket, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { parseLink, PhotoQueueFullError, photoQueue, type PhotoRefusal, preparePhoto } from './external-product.rules';
import type { CreateExternalProductDto, ExternalAnchor, ExternalProductResponse, UpdateExternalProductDto } from './external-products.dto';
import { addPendingFileDeletions } from './pending-file-deletions';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix } from './presentation.views';
import { looksPersonal, supplierKey } from './supplier-name';

/** An abuse guard, not a plan quota. */
export const MAX_EXTERNAL_PRODUCTS = 200;

/** One day, not the year other assets get: a deleted photo should leave the edge caches soon. */
const PHOTO_CACHE = 'public, max-age=86400';

type Tx = Prisma.TransactionClient;

const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const refuse = (code: string, field: string, message: string) => new BadRequestException({ code, message, field });
/** Sizes are kept to the millimetre. */
const mm = (metres: number) => Math.round(metres * 1000) / 1000;

const view = (p: ExternalProduct): ExternalProductResponse => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  anchor: p.anchor as ExternalAnchor,
  width: p.width,
  depth: p.depth,
  height: p.height,
  price: p.price === null ? null : Number(p.price),
  supplierName: p.supplierName,
  link: p.link,
  linkHost: p.linkHost,
  photoUrl: p.photoUrl,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

const PHOTO_REFUSALS: Record<PhotoRefusal, string> = {
  INVALID_IMAGE: 'The photo must be a JPEG, PNG or WebP of at most 10 MB and 40 megapixels.',
  PHOTO_TOO_COMPLEX: 'A 16-bit or interlaced PNG can have at most 10 megapixels. Save it as an ordinary PNG or a JPEG.',
};

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): the products a designer buys outside Renoda, kept in one project. Owner
 * only: every read and write is scoped by the project's owner, and a foreign or unknown project or product answers 404 alike.
 * While `EXTERNAL_PRODUCTS_ENABLED` is off only reading and deleting work.
 *
 * LOCK ORDER: project row FOR NO KEY UPDATE (create); product row FOR UPDATE (edit, photo). No storage call runs inside a transaction.
 * A photo that has to go is recorded with the change and deleted after it (PRO-PENDING-FILE-DELETIONS).
 */
@Injectable()
export class ExternalProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  async list(userId: string, projectId: string): Promise<ExternalProductResponse[]> {
    await this.ownProject(userId, projectId);
    const rows = await this.prisma.externalProduct.findMany({
      where: { projectId, project: { userId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(view);
  }

  async create(userId: string, projectId: string, dto: CreateExternalProductDto): Promise<ExternalProductResponse> {
    this.assertEnabled();
    await this.entitlements.assertUser(userId, 'project.create'); // the Pro tools gate of the projects themselves
    const data = {
      name: dto.name,
      kind: dto.kind ?? ExternalProductKind.GENERAL,
      anchor: dto.anchor ?? AnchorType.FLOOR,
      width: mm(dto.width),
      depth: mm(dto.depth),
      height: mm(dto.height),
      price: dto.price ?? null,
      ...this.supplier(dto.supplierName ?? null),
      ...this.link(dto.link ?? null),
    };
    this.assertAnchor(data);
    return this.prisma.$transaction(async (tx) => {
      const project = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${projectId} AND user_id = ${userId} FOR NO KEY UPDATE`;
      if (project.length === 0) throw notFound('Project');
      if ((await tx.externalProduct.count({ where: { projectId } })) >= MAX_EXTERNAL_PRODUCTS)
        throw new ConflictException({ code: 'EXTERNAL_PRODUCT_LIMIT', message: `At most ${MAX_EXTERNAL_PRODUCTS} external products per project.` });
      return view(await tx.externalProduct.create({ data: { projectId, ...data } }));
    });
  }

  async update(userId: string, projectId: string, id: string, dto: UpdateExternalProductDto): Promise<ExternalProductResponse> {
    this.assertEnabled();
    if (Object.values(dto).every((v) => v === undefined)) throw new BadRequestException({ code: 'VALIDATION_FAILED', message: 'Nothing to change.' });
    const data: Prisma.ExternalProductUpdateInput = {
      name: dto.name,
      kind: dto.kind,
      anchor: dto.anchor,
      ...(dto.width !== undefined && { width: mm(dto.width) }),
      ...(dto.depth !== undefined && { depth: mm(dto.depth) }),
      ...(dto.height !== undefined && { height: mm(dto.height) }),
      price: dto.price,
      ...(dto.supplierName !== undefined && this.supplier(dto.supplierName)),
      ...(dto.link !== undefined && this.link(dto.link)),
    };
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lockOwn(tx, userId, projectId, id);
      if (!current) throw notFound('External product');
      this.assertAnchor({ kind: dto.kind ?? current.kind, anchor: dto.anchor ?? current.anchor });
      return view(await tx.externalProduct.update({ where: { id }, data }));
    });
  }

  async remove(userId: string, projectId: string, id: string): Promise<void> {
    const photo = await this.prisma.$transaction(
      async (tx) => {
        // One statement: it waits for an upload that holds the row and then returns the key that upload wrote.
        const rows = await tx.$queryRaw<{ photo_key: string | null }[]>`
          DELETE FROM external_products e USING projects p
           WHERE e.id = ${id} AND e.project_id = ${projectId} AND p.id = e.project_id AND p.user_id = ${userId}
          RETURNING e.photo_key`;
        if (rows.length === 0) throw notFound('External product');
        return this.dropPhoto(tx, rows[0]!.photo_key);
      },
      { timeout: 30_000 },
    );
    if (photo) await this.fileDeletions.deleteNow(photo);
  }

  /**
   * The new object is stored first, then the row is pointed to it, then the old object goes. When the row is gone by then (a delete
   * won), the new object is removed instead: neither side leaves a row without its file or a file without its row. When it is not known
   * whether the row was written, nothing is deleted here (`withNewFiles`).
   */
  async setPhoto(userId: string, projectId: string, id: string, file: Express.Multer.File | undefined): Promise<ExternalProductResponse> {
    this.assertEnabled();
    // Before the image is decoded, so a foreign id costs nothing.
    if ((await this.prisma.externalProduct.count({ where: { id, projectId, project: { userId } } })) === 0) throw notFound('External product');
    if (!file) throw refuse('INVALID_IMAGE', 'photo', PHOTO_REFUSALS.INVALID_IMAGE);
    const photo = await photoQueue.run(userId, () => preparePhoto(file.buffer)).catch((error: unknown) => {
      // 429, not 503: a full line is ordinary back-pressure, and the exception filter logs every 5xx as an error.
      if (error instanceof PhotoQueueFullError) throw new HttpException({ code: 'PHOTO_BUSY', message: 'Too many photos are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
      throw error;
    });
    if (typeof photo === 'string') throw refuse(photo, 'photo', PHOTO_REFUSALS[photo]);
    const key = `${presentationPrefix(userId, projectId)}product-photos/${randomUUID()}.webp`;
    const { previous, answer } = await this.fileDeletions.withNewFiles(async (files) => {
      const url = await files.store(key, () => this.storage.put(key, photo, 'image/webp', PHOTO_CACHE));
      const saved = await files.commit(async (tx) => {
        const current = await this.lockOwn(tx, userId, projectId, id);
        if (!current) throw notFound('External product');
        const row = await tx.externalProduct.update({ where: { id }, data: { photoKey: key, photoUrl: url } });
        return { previous: await this.dropPhoto(tx, current.photoKey), row };
      });
      return { previous: saved.previous, answer: view(saved.row) };
    });
    if (previous) await this.fileDeletions.deleteNow(previous);
    return answer;
  }

  /** Idempotent. */
  async removePhoto(userId: string, projectId: string, id: string): Promise<void> {
    const previous = await this.prisma.$transaction(async (tx) => {
      const current = await this.lockOwn(tx, userId, projectId, id);
      if (!current) throw notFound('External product');
      if (current.photoKey) await tx.externalProduct.update({ where: { id }, data: { photoKey: null, photoUrl: null } });
      return this.dropPhoto(tx, current.photoKey);
    });
    if (previous) await this.fileDeletions.deleteNow(previous);
  }

  /** Records a photo that no row will name after this transaction; the caller deletes it after the commit. */
  private async dropPhoto(tx: Tx, key: string | null): Promise<string | null> {
    if (key) await addPendingFileDeletions(tx, FileBucket.PUBLIC, [key]);
    return key;
  }

  private assertEnabled(): void {
    if (this.config.get('EXTERNAL_PRODUCTS_ENABLED')) return;
    throw new UnprocessableEntityException({
      code: 'FEATURE_DISABLED',
      message: 'External products are not available here.',
      details: { feature: 'EXTERNAL_PRODUCTS_ENABLED' },
    });
  }

  /** D3: a rug, a table and a chair stand on the floor. */
  private assertAnchor({ kind, anchor }: { kind: ExternalProductKind; anchor: AnchorType }): void {
    if (kind !== ExternalProductKind.GENERAL && anchor !== AnchorType.FLOOR)
      throw refuse('VALIDATION_FAILED', 'anchor', 'A rug, a table and a chair stand on the floor.');
  }

  private supplier(name: string | null): { supplierName: string | null; supplierKey: string | null } {
    if (name === null) return { supplierName: null, supplierKey: null };
    if (looksPersonal(name)) throw refuse('SUPPLIER_NAME_PERSONAL', 'supplierName', 'Write the company name, not an e-mail address or a phone number.');
    const key = supplierKey(name);
    if (!key) throw refuse('SUPPLIER_NAME_INVALID', 'supplierName', 'The supplier name needs a letter or a digit.');
    return { supplierName: name, supplierKey: key };
  }

  private link(value: string | null): { link: string | null; linkHost: string | null } {
    if (value === null) return { link: null, linkHost: null };
    const parsed = parseLink(value);
    if (!parsed) throw refuse('LINK_INVALID', 'link', 'The link must be an http or https address.');
    return { link: parsed.link, linkHost: parsed.host };
  }

  private async ownProject(userId: string, id: string): Promise<void> {
    if ((await this.prisma.project.count({ where: { id, userId } })) === 0) throw notFound('Project');
  }

  /** The row of this owner's project, locked; null for a foreign, unknown or just deleted one. */
  private async lockOwn(tx: Tx, userId: string, projectId: string, id: string): Promise<{ kind: ExternalProductKind; anchor: AnchorType; photoKey: string | null } | null> {
    const rows = await tx.$queryRaw<{ kind: ExternalProductKind; anchor: AnchorType; photoKey: string | null }[]>`
      SELECT e.kind::text AS kind, e.anchor::text AS anchor, e.photo_key AS "photoKey"
        FROM external_products e JOIN projects p ON p.id = e.project_id
       WHERE e.id = ${id} AND e.project_id = ${projectId} AND p.user_id = ${userId}
         FOR UPDATE OF e`;
    return rows[0] ?? null;
  }
}
