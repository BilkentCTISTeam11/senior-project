import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PUBLIC_PRODUCT_INPUT } from '../catalog/public-where';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { FileBucket, MoodboardItemKind, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { PHOTO_CACHE } from './external-product.view';
import { MAX_IMAGE_PIXELS, PhotoQueueFullError, photoQueue, type PhotoRefusal, prepareImage } from './image-step';
import { type AddMoodboardItemDto, MAX_BOARD_ITEMS, type MoodboardItemResponse, type MoodboardResponse, type UpdateMoodboardItemDto } from './moodboard.dto';
import { tileText } from './moodboard.rules';
import { addPendingFileDeletions } from './pending-file-deletions';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix } from './presentation.views';

export { MAX_BOARD_ITEMS };
export const MAX_BOARD_PHOTOS = 30;
export const MAX_BOARD_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_RULES = { formats: ['jpeg', 'png', 'webp'], maxPixels: MAX_IMAGE_PIXELS, sides: [1600] } as const;
const PHOTO_REFUSALS: Record<PhotoRefusal, string> = {
  INVALID_IMAGE: 'The picture must be a JPEG, PNG or WebP of at most 10 MB and 40 megapixels.',
  PHOTO_TOO_COMPLEX: 'A 16-bit or interlaced PNG can have at most 10 megapixels. Save it as an ordinary PNG or a JPEG.',
};

type Tx = Prisma.TransactionClient;
type TileField = 'text' | 'productId' | 'variantId' | 'externalProductId' | 'colorHex';

/** The fields a kind takes when it is added, the needed ones first. An edit takes those of `UpdateMoodboardItemDto` among them. */
const FIELDS: Record<MoodboardItemKind, readonly TileField[]> = {
  PRODUCT: ['productId', 'variantId'],
  EXTERNAL: ['externalProductId'],
  PHOTO: ['text'],
  COLOR: ['colorHex', 'text'],
  NOTE: ['text'],
};

const EXTERNAL = { externalProduct: { select: { id: true, name: true, photoUrl: true } } } as const satisfies Prisma.MoodboardItemInclude;
type Row = Prisma.MoodboardItemGetPayload<{ include: typeof EXTERNAL }>;

const notFound = (what: string) => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found.` });
const invalid = (message: string, field?: string) => new BadRequestException({ code: 'VALIDATION_FAILED', message, ...(field ? { field } : {}) });
/** One answer for a product or variant that is unknown, foreign, deleted or not offered. */
const productInvalid = () => new UnprocessableEntityException({ code: 'MOODBOARD_PRODUCT_INVALID', message: 'This product cannot be put on the board.' });

/**
 * PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md sections 4 to 6): the tiles of a project's moodboard. Owner only: every read and write is
 * scoped by the project's owner, and a foreign or unknown project or tile answers 404 alike. While `MOODBOARD_ENABLED` is off only reading
 * and deleting work. Nothing here reaches the client: the share link does not read these rows. Texts, colours and addresses are never logged.
 *
 * LOCK ORDER: project row FOR NO KEY UPDATE (a new tile, the order), then the product of a new tile FOR KEY SHARE. An edit locks its tile only. No storage
 * call runs inside a transaction. A picture that has to go is recorded with the deletion and deleted after it (PRO-PENDING-FILE-DELETIONS).
 */
@Injectable()
export class MoodboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    private readonly storage: StorageService,
    private readonly fileDeletions: PendingFileDeletionsService,
  ) {}

  async read(userId: string, projectId: string): Promise<MoodboardResponse> {
    await this.ownProject(userId, projectId);
    return this.board(this.prisma, projectId);
  }

  async add(userId: string, projectId: string, dto: AddMoodboardItemDto): Promise<MoodboardItemResponse> {
    this.assertEnabled();
    await this.entitlements.assertUser(userId, 'project.create'); // the Pro tools gate of the projects themselves
    const { kind } = dto;
    this.assertFields(kind, dto);
    if (kind !== MoodboardItemKind.NOTE && dto[FIELDS[kind][0]!] === undefined) throw invalid(`${kind} needs ${FIELDS[kind][0]}.`, FIELDS[kind][0]);
    const text = this.text(kind, dto.text);
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, projectId);
      await this.assertRoom(tx, projectId, false);
      // The row stays until the tile names it. An edit needs no lock: a product deleted meanwhile empties the tile's id.
      if (dto.productId !== undefined) await tx.$queryRaw`SELECT id FROM products WHERE id = ${dto.productId} FOR KEY SHARE`;
      return this.view(
        await this.append(tx, projectId, {
          kind,
          text,
          colorHex: dto.colorHex,
          ...(dto.productId !== undefined && { productId: dto.productId, ...(await this.offered(tx, dto.productId, dto.variantId ?? null)) }),
          ...(dto.externalProductId !== undefined && { externalProductId: await this.ownExternal(tx, projectId, dto.externalProductId) }),
        }),
      );
    });
  }

  async update(userId: string, projectId: string, id: string, dto: UpdateMoodboardItemDto): Promise<MoodboardItemResponse> {
    this.assertEnabled();
    const { clientVisible, ...fields } = dto;
    if (Object.values(dto).every((v) => v === undefined)) throw invalid('Nothing to change.');
    return this.prisma.$transaction(async (tx) => {
      const [tile] = await tx.$queryRaw<{ kind: MoodboardItemKind; productId: string | null }[]>`
        SELECT i.kind::text AS kind, i.product_id AS "productId" FROM moodboard_items i JOIN projects p ON p.id = i.project_id
         WHERE i.id = ${id} AND i.project_id = ${projectId} AND p.user_id = ${userId} FOR UPDATE OF i`;
      if (!tile) throw notFound('Tile');
      this.assertFields(tile.kind, fields);
      return this.view(
        await tx.moodboardItem.update({
          where: { id },
          data: {
            clientVisible,
            colorHex: dto.colorHex,
            ...(dto.text !== undefined && { text: this.text(tile.kind, dto.text) }),
            ...(dto.variantId !== undefined && (await this.offered(tx, tile.productId, dto.variantId))),
          },
          include: EXTERNAL,
        }),
      );
    });
  }

  /** The new order names every tile once; otherwise the board changed in another tab. */
  async order(userId: string, projectId: string, ids: string[]): Promise<MoodboardResponse> {
    this.assertEnabled();
    return this.prisma.$transaction(async (tx) => {
      await this.lockProject(tx, userId, projectId);
      const tiles = await tx.moodboardItem.findMany({ where: { projectId }, select: { id: true } });
      const wanted = new Set(ids);
      if (ids.length !== tiles.length || !tiles.every((tile) => wanted.has(tile.id)))
        throw new ConflictException({ code: 'MOODBOARD_CHANGED', message: 'The board has changed. Load it again.' });
      await tx.$executeRaw`
        UPDATE moodboard_items i SET sort_order = o.place::int FROM unnest(${ids}::text[]) WITH ORDINALITY AS o(id, place)
         WHERE i.id = o.id AND i.project_id = ${projectId}`;
      return this.board(tx, projectId);
    });
  }

  async remove(userId: string, projectId: string, id: string): Promise<void> {
    const key = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ photo_key: string | null }[]>`
        DELETE FROM moodboard_items i USING projects p
         WHERE i.id = ${id} AND i.project_id = ${projectId} AND p.id = i.project_id AND p.user_id = ${userId}
        RETURNING i.photo_key`;
      if (rows.length === 0) throw notFound('Tile');
      const { photo_key: photo } = rows[0]!;
      if (photo) await addPendingFileDeletions(tx, FileBucket.PUBLIC, [photo]);
      return photo;
    });
    if (key) await this.fileDeletions.deleteNow(key);
  }

  // ───────────────────────── pictures ─────────────────────────

  /** Before the body is read (`MoodboardPhotoUpload`). */
  async assertMayAddPhoto(userId: string, projectId: string): Promise<void> {
    this.assertEnabled();
    await this.entitlements.assertUser(userId, 'project.create');
    await this.ownProject(userId, projectId);
    await this.assertRoom(this.prisma, projectId, true);
  }

  /** `assertMayAddPhoto` has run. The tile is written last; a refusal then leaves no file. */
  async addPhoto(userId: string, projectId: string, caption: string | null | undefined, file: Express.Multer.File | undefined): Promise<MoodboardItemResponse> {
    const text = this.text(MoodboardItemKind.PHOTO, caption);
    if (!file) throw this.refused('INVALID_IMAGE');
    const prepared = await photoQueue.run(userId, () => prepareImage(file.buffer, PHOTO_RULES)).catch((error: unknown) => {
      if (error instanceof PhotoQueueFullError)
        throw new HttpException({ code: 'PHOTO_BUSY', message: 'Too many images are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
      throw error;
    });
    if (typeof prepared === 'string') throw this.refused(prepared);
    const image = prepared[0]!;
    const photoKey = `${presentationPrefix(userId, projectId)}moodboard/${randomUUID()}.webp`;
    const row = await this.fileDeletions.withNewFiles(async (files) => {
      await files.store(photoKey, () => this.storage.put(photoKey, image.data, 'image/webp', PHOTO_CACHE));
      return files.commit(async (tx) => {
        await this.lockProject(tx, userId, projectId);
        await this.assertRoom(tx, projectId, true);
        return this.append(tx, projectId, { kind: MoodboardItemKind.PHOTO, text, photoKey, photoWidth: image.width, photoHeight: image.height });
      });
    });
    return this.view(row);
  }

  // ───────────────────────── internals ─────────────────────────

  private refused(reason: PhotoRefusal) {
    return new BadRequestException({ code: reason, message: PHOTO_REFUSALS[reason], field: 'photo' });
  }

  private assertEnabled(): void {
    if (this.config.get('MOODBOARD_ENABLED')) return;
    throw new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message: 'The moodboard is not available here.', details: { feature: 'MOODBOARD_ENABLED' } });
  }

  private assertFields(kind: MoodboardItemKind, dto: Partial<Record<TileField, unknown>>): void {
    const other = (Object.keys(dto) as (TileField | 'kind')[]).find((key) => key !== 'kind' && dto[key] !== undefined && !FIELDS[kind].includes(key));
    if (other) throw invalid(`${kind} has no ${other}.`, other);
  }

  private text(kind: MoodboardItemKind, value: string | null | undefined): string | null {
    const text = tileText(kind, value);
    if (text === undefined) throw invalid('This text does not fit the tile.', 'text');
    return text;
  }

  /** The names of a product that is offered now, with one of its available variants. */
  private async offered(tx: Tx, productId: string | null, variantId: string | null) {
    if (!productId) throw productInvalid();
    const product = await tx.product.findFirst({
      where: { id: productId, ...PUBLIC_PRODUCT_INPUT },
      select: { name: true, variants: { where: { id: variantId ?? '', available: true }, select: { name: true } } },
    });
    if (!product || (variantId && product.variants.length === 0)) throw productInvalid();
    return { productName: product.name, variantId, variantName: product.variants[0]?.name ?? null };
  }

  private async ownExternal(tx: Tx, projectId: string, id: string): Promise<string> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM external_products WHERE id = ${id} AND project_id = ${projectId} FOR KEY SHARE`;
    if (rows.length === 0) throw productInvalid();
    return id;
  }

  /** D7: a note starts hidden. */
  private async append(tx: Tx, projectId: string, data: Omit<Prisma.MoodboardItemUncheckedCreateInput, 'projectId' | 'sortOrder' | 'clientVisible'>): Promise<Row> {
    const { _max } = await tx.moodboardItem.aggregate({ where: { projectId }, _max: { sortOrder: true } });
    return tx.moodboardItem.create({
      data: { ...data, projectId, sortOrder: (_max.sortOrder ?? 0) + 1, clientVisible: data.kind !== MoodboardItemKind.NOTE },
      include: EXTERNAL,
    });
  }

  private async assertRoom(db: Tx, projectId: string, photo: boolean): Promise<void> {
    if ((await db.moodboardItem.count({ where: { projectId } })) >= MAX_BOARD_ITEMS)
      throw new ConflictException({ code: 'MOODBOARD_LIMIT', message: `At most ${MAX_BOARD_ITEMS} tiles per board.` });
    if (photo && (await db.moodboardItem.count({ where: { projectId, kind: MoodboardItemKind.PHOTO } })) >= MAX_BOARD_PHOTOS)
      throw new ConflictException({ code: 'MOODBOARD_PHOTO_LIMIT', message: `At most ${MAX_BOARD_PHOTOS} pictures per board.` });
  }

  private async board(db: Tx, projectId: string): Promise<MoodboardResponse> {
    const rows = await db.moodboardItem.findMany({ where: { projectId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: EXTERNAL });
    return { items: rows.map((row) => this.view(row)) };
  }

  private view(r: Row): MoodboardItemResponse {
    return {
      id: r.id,
      kind: r.kind,
      clientVisible: r.clientVisible,
      text: r.text,
      productId: r.productId,
      productName: r.productName,
      variantId: r.variantId,
      variantName: r.variantName,
      externalProduct: r.externalProduct,
      colorHex: r.colorHex,
      photo: r.photoKey === null ? null : { url: this.storage.publicUrlFor(r.photoKey), width: r.photoWidth!, height: r.photoHeight! },
    };
  }

  private async ownProject(userId: string, id: string): Promise<void> {
    if ((await this.prisma.project.count({ where: { id, userId } })) === 0) throw notFound('Project');
  }

  private async lockProject(tx: Tx, userId: string, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${id} AND user_id = ${userId} FOR NO KEY UPDATE`;
    if (rows.length === 0) throw notFound('Project');
  }
}
