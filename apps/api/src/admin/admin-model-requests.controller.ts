import { assertNotDrapeProduct, lockObjectProduct } from '../assets/object-promotion';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  ServiceUnavailableException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ASSET_JOB_OPTIONS, ASSET_QUEUE, type AssetJob } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AdminAreas } from './admin-access';
import { AuditService } from '../audit/audit.service';
import { REASON_CODES, type ReasonCode } from '../audit/reason-codes';
import { type AuthUser } from '../auth/auth.types';
import { hasRequiredDimensions, isObjectProduct } from '../catalog/object-product';
import { claimLost } from '../common/claim';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { PageQueryDto, pageArgs, paged } from '../common/pagination';
import { AssetSourceFormat, AssetStatus, AssetTier, ModelRequestStatus, type Prisma, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

/** Team models go through the same pipeline as vendor scans; 50 MB is the vendor upload limit too. */
const MAX_TEAM_GLB_BYTES = 50 * 1024 * 1024;

class UpdateModelRequestDto {
  @ApiProperty({ enum: [ModelRequestStatus.IN_PROGRESS, ModelRequestStatus.REJECTED] })
  @IsEnum(ModelRequestStatus)
  status!: ModelRequestStatus;

  @ApiPropertyOptional({ maxLength: 1000, description: 'Shown to the vendor; required when rejecting.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  adminNote?: string;

  @ApiPropertyOptional({ enum: REASON_CODES })
  @IsOptional()
  @IsIn(REASON_CODES)
  reasonCode?: ReasonCode;
}

class ListModelRequestsQuery extends PageQueryDto {
  @ApiPropertyOptional({ enum: ModelRequestStatus, description: 'Default: open requests (SUBMITTED + IN_PROGRESS)' })
  @IsOptional()
  @IsEnum(ModelRequestStatus)
  status?: ModelRequestStatus;

  @ApiPropertyOptional({ description: "Only this vendor's requests" })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
}

/**
 * Which states a request may come from to reach each target state through `status`. DELIVERED is not set by
 * hand: it follows when the team's uploaded model for the request is approved (A20, admin/assets/:id/approve).
 */
const FROM: Record<ModelRequestStatus, ModelRequestStatus[]> = {
  SUBMITTED: [],
  IN_PROGRESS: ['SUBMITTED'],
  DELIVERED: [],
  REJECTED: ['SUBMITTED', 'IN_PROGRESS'],
};

/** Asset states in which the delivered model is still being processed or reviewed. */
const DELIVERY_OPEN: AssetStatus[] = [AssetStatus.PENDING, AssetStatus.CONVERTING, AssetStatus.VALIDATING, AssetStatus.ADMIN_REVIEW];

/**
 * V31 / A20: the team's queue of Tier 1 model requests: SUBMITTED → IN_PROGRESS → DELIVERED, or REJECTED with a
 * note (a rejected request does not count against the vendor's quota). Delivery uploads a GLB that runs through
 * the vendor asset pipeline and waits in the same admin review; approving it delivers the request.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/model-requests')
export class AdminModelRequestsController {
  private readonly log = new Logger(AdminModelRequestsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    @InjectQueue(ASSET_QUEUE) private readonly queue: Queue<AssetJob>,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Model requests, oldest first (default: open ones)' })
  async list(@Query() query: ListModelRequestsQuery) {
    const where: Prisma.ModelRequestWhereInput = {
      product: { kind: 'OBJECT' },
      status: query.status ?? { in: [ModelRequestStatus.SUBMITTED, ModelRequestStatus.IN_PROGRESS] },
      ...(query.vendorId ? { vendorId: query.vendorId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.modelRequest.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        ...pageArgs(query),
        include: {
          product: { select: { id: true, name: true, slug: true, width: true, depth: true, height: true } },
          vendor: { select: { id: true, companyName: true } },
        },
      }),
      this.prisma.modelRequest.count({ where }),
    ]);
    const assetIds = rows.map((r) => r.deliveredAssetId).filter((id): id is string => Boolean(id));
    const assets = assetIds.length
      ? await this.prisma.asset3D.findMany({ where: { id: { in: assetIds } }, select: { id: true, productId: true, status: true, version: true, rejectionReason: true } })
      : [];
    const byId = new Map(assets.map(({ productId, ...a }) => [`${a.id}:${productId}`, a]));
    return paged(
      rows.map((r) => ({ ...r, deliveredAsset: r.deliveredAssetId ? (byId.get(`${r.deliveredAssetId}:${r.productId}`) ?? null) : null })),
      total,
      query,
    );
  }

  @Post(':id/status')
  @ApiOperation({ summary: 'Start a request (SUBMITTED → IN_PROGRESS) or reject it with a note' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateModelRequestDto, @CurrentUser() admin: AuthUser) {
    const note = dto.adminNote?.trim() || null;
    if (dto.status === ModelRequestStatus.REJECTED && !note) {
      throw new BadRequestException({ code: 'NOTE_REQUIRED', message: 'Explain why the request is rejected.' });
    }
    const finished = dto.status === ModelRequestStatus.REJECTED;
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.modelRequest.updateMany({
        where: { id, product: { kind: 'OBJECT' }, status: { in: FROM[dto.status] } },
        data: { status: dto.status, ...(note ? { adminNote: note } : {}), resolvedAt: finished ? new Date() : null },
      });
      if (claimed.count === 0) {
        const current = await tx.modelRequest.findFirst({ where: { id, product: { kind: 'OBJECT' } }, select: { status: true } });
        throw claimLost(
          Boolean(current),
          {
            code: 'REQUEST_TRANSITION',
            message:
              dto.status === ModelRequestStatus.DELIVERED
                ? 'A request is delivered by approving the uploaded model.'
                : `A ${current?.status ?? 'missing'} request cannot become ${dto.status}.`,
          },
          'Request not found.',
        );
      }
      const row = await tx.modelRequest.findUniqueOrThrow({ where: { id }, include: { product: { select: { name: true } } } });
      await this.audit.record(
        { actorId: admin.id, action: `model_request.${dto.status.toLowerCase()}`, targetType: 'model_request', targetId: id, targetLabel: row.product.name, reasonCode: dto.reasonCode, note },
        tx,
      );
      const { product: _product, ...request } = row;
      return request;
    });
  }

  @Post(':id/deliver')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_TEAM_GLB_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Upload the team-made GLB for a request; it is validated and waits in the 3D review (A20)' })
  async deliver(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() admin: AuthUser,
  ) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the GLB in the "file" field.' });
    if (file.buffer.subarray(0, 4).toString('ascii') !== 'glTF') {
      throw new BadRequestException({ code: 'ASSET_FORMAT', message: 'Team deliveries must be binary glTF (.glb).' });
    }
    const request = await this.prisma.modelRequest.findUnique({ where: { id }, include: { product: true } });
    if (!request || !isObjectProduct(request.product) || !hasRequiredDimensions(request.product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });

    await assertNotDrapeProduct(this.prisma, request.productId);
    if (request.deliveredAssetId) {
      const previous = await this.prisma.asset3D.findUnique({ where: { id: request.deliveredAssetId }, select: { productId: true } });
      if (previous && previous.productId !== request.productId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
    }

    const rawKey = this.storage.newKey(`products/${request.productId}/raw`, 'glb');
    await this.storage.put(rawKey, file.buffer, 'model/gltf-binary', 'private, max-age=0');
    let asset;
    try {
      asset = await this.prisma.$transaction(async (tx) => {
        // Product first: request-first delivery could deadlock with approval's linked-request update.
        if (!await lockObjectProduct(tx, request.productId)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
        // Locks the request: two deliveries at once cannot both attach a model.
        const [locked] = await tx.$queryRaw<{ status: ModelRequestStatus; product_id: string; delivered_asset_id: string | null }[]>`
          SELECT status, product_id, delivered_asset_id FROM model_requests WHERE id = ${id} FOR UPDATE`;
        if (locked && locked.product_id !== request.productId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
        if (!locked || (locked.status !== ModelRequestStatus.SUBMITTED && locked.status !== ModelRequestStatus.IN_PROGRESS)) {
          throw new ConflictException({ code: 'REQUEST_TRANSITION', message: `A ${locked?.status ?? 'missing'} request cannot receive a model.` });
        }
        if (locked.delivered_asset_id) {
          const previous = await tx.asset3D.findUnique({ where: { id: locked.delivered_asset_id }, select: { status: true, productId: true } });
          if (previous && previous.productId !== request.productId) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Request not found.' });
          if (previous && DELIVERY_OPEN.includes(previous.status)) {
            throw new ConflictException({ code: 'DELIVERY_IN_PROGRESS', message: 'The previous model for this request is still being processed or reviewed.' });
          }
        }
        const version = (await tx.asset3D.count({ where: { productId: request.productId } })) + 1;
        const created = await tx.asset3D.create({
          data: {
            productId: request.productId,
            tier: AssetTier.TIER1_TEAM,
            sourceFormat: AssetSourceFormat.GLB,
            rawObjectKey: rawKey,
            status: AssetStatus.PENDING,
            version,
            fileSize: file.size,
          },
        });
        await tx.modelRequest.update({ where: { id }, data: { status: ModelRequestStatus.IN_PROGRESS, deliveredAssetId: created.id } });
        await this.audit.record(
          { actorId: admin.id, action: 'model_request.deliver', targetType: 'model_request', targetId: id, targetLabel: request.product.name, metadata: { assetId: created.id, version } },
          tx,
        );
        return created;
      });
    } catch (err) {
      await this.storage.delete(rawKey).catch((err) => this.log.error({ err, key: rawKey }, 'failed to delete staged delivery object'));
      throw err;
    }

    try {
      await this.queue.add(
        'process-asset',
        {
          type: 'process-asset',
          assetId: asset.id,
          productId: request.productId,
          rawObjectKey: rawKey,
          sourceFormat: 'GLB',
          declared: { width: request.product.width, depth: request.product.depth, height: request.product.height },
        },
        { ...ASSET_JOB_OPTIONS, jobId: `asset-${asset.id}` },
      );
    } catch {
      // Committed but never queued: fail the new model so the request is not stuck behind it. DELIVERY_OPEN does not
      // include FAILED, so the team can deliver again, and the job can also be retried from A26.
      await this.prisma.$transaction(async (tx) => {
        await tx.asset3D.updateMany({
          where: { id: asset.id, status: AssetStatus.PENDING },
          data: { status: AssetStatus.FAILED, rejectionReason: 'Kuyruğa eklenemedi; yeniden deneyin.' },
        });
        await this.audit.record(
          { actorId: admin.id, action: 'model_request.deliver_failed', targetType: 'model_request', targetId: id, targetLabel: request.product.name, metadata: { assetId: asset.id } },
          tx,
        );
      });
      throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: 'The 3D queue is unavailable; the model was not queued. Try again later.' });
    }
    return { request: { id, status: ModelRequestStatus.IN_PROGRESS, deliveredAssetId: asset.id }, asset };
  }
}
