import { displayOnlyIds, PRODUCT_DISPLAY_ONLY } from '../catalog/display-only';
import { isObjectProduct } from '../catalog/object-product';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsDateString, IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import {
  CampaignStatus,
  CampaignType,
  InteractionType,
  Prisma,
  ProductStatus,
  Role,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';

export const CAMPAIGN_MAX_PRODUCTS = 50;
const DAY = 86_400_000;

export type CampaignPhase = 'DRAFT' | 'PENDING_REVIEW' | 'REJECTED' | 'CANCELLED' | 'PLANNED' | 'ACTIVE' | 'ENDED';

class CampaignDto {
  @ApiProperty({ example: 'Sonbahar Koleksiyonu' })
  @IsString()
  @Length(2, 80)
  name!: string;

  @ApiProperty({ enum: CampaignType })
  @IsEnum(CampaignType)
  type!: CampaignType;

  @ApiPropertyOptional({ description: 'ISO date; a campaign starts immediately when empty' })
  @IsOptional()
  @IsDateString()
  startsAt?: string;

  @ApiPropertyOptional({ description: 'ISO date; empty = runs until cancelled' })
  @IsOptional()
  @IsDateString()
  endsAt?: string;

  @ApiPropertyOptional({ type: [String], description: 'Products to promote (not used by store promotions)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CAMPAIGN_MAX_PRODUCTS)
  @IsUUID('all', { each: true })
  productIds?: string[];
}

/** Where a campaign is in its life: what the vendor chose plus what the dates say. */
export function campaignPhase(
  c: { status: CampaignStatus; startsAt: Date | null; endsAt: Date | null },
  now = new Date(),
): CampaignPhase {
  if (c.status !== CampaignStatus.SCHEDULED) return c.status === CampaignStatus.CANCELLED ? 'CANCELLED' : c.status;
  if (c.endsAt && c.endsAt < now) return 'ENDED';
  if (c.startsAt && c.startsAt > now) return 'PLANNED';
  return 'ACTIVE';
}

type CampaignRow = Prisma.CampaignGetPayload<{
  include: { products: { include: { product: { select: { id: true; kind: true; name: true; status: true; stock: true; deletedAt: true; takenDownAt: true; images: { select: { id: true }; take: 1 } } } } } };
}>;

const WITH_PRODUCTS = {
  products: {
    include: {
      product: { select: { id: true, kind: true, name: true, status: true, stock: true, deletedAt: true, takenDownAt: true, images: { select: { id: true }, take: 1 } } },
    },
  },
} satisfies Prisma.CampaignInclude;

/**
 * V17 Kampanyalar & Görünürlük [FR-SUB-06]: time-boxed promotions of the vendor's own published products (or of the
 * store). An Editor's Pick is reviewed by the Renoda team first; the other types go live on their start date.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/campaigns')
export class VendorCampaignsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Campaigns with their visibility, this month\'s numbers and the visibility rules' })
  async overview(@VendorId() vendorId: string) {
    const now = new Date();
    const rows = await this.prisma.campaign.findMany({
      where: { vendorId },
      orderBy: [{ startsAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
      include: WITH_PRODUCTS,
    });
    const items = rows.map((c) => this.present(c, now));
    const active = rows.filter((c) => campaignPhase(c, now) === 'ACTIVE');
    const productIds = [...new Set(active.flatMap((c) => c.products.map((p) => p.productId)))];

    const since = new Date(now.getTime() - 30 * DAY);
    const before = new Date(now.getTime() - 60 * DAY);
    const count = (type: InteractionType[], from: Date, to: Date) =>
      productIds.length === 0
        ? Promise.resolve(0)
        : this.prisma.interactionEvent.count({ where: { productId: { in: productIds }, type: { in: type }, createdAt: { gte: from, lt: to } } });
    const [views, viewsBefore, leads, favourites, placements] = await Promise.all([
      count([InteractionType.VIEW], since, now),
      count([InteractionType.VIEW], before, since),
      count([InteractionType.INQUIRY], since, now),
      count([InteractionType.FAVOURITE], since, now),
      count([InteractionType.PLACE], since, now),
    ]);

    return {
      stats: {
        active: active.length,
        startedThisWeek: active.filter((c) => c.startsAt && c.startsAt.getTime() > now.getTime() - 7 * DAY).length,
        views,
        viewsDelta: viewsBefore > 0 ? Math.round(((views - viewsBefore) / viewsBefore) * 100) : null,
        leads,
      },
      interactions: { views, favourites, placements, leads },
      items,
    };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One campaign with its products' })
  async one(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.present(await this.owned(id, vendorId, user, req));
  }

  @VendorScoped({ access: 'approved' })
  @Post()
  @ApiOperation({ summary: 'Create a campaign as a draft' })
  async create(@VendorId() vendorId: string, @Body() dto: CampaignDto) {
    this.assertDates(dto);
    const productIds = await this.ownProducts(vendorId, dto);
    const created = await this.prisma.campaign.create({
      data: {
        vendorId,
        name: dto.name.trim(),
        type: dto.type,
        startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
        endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
        products: { create: productIds.map((productId) => ({ productId })) },
      },
      include: WITH_PRODUCTS,
    });
    return this.present(created);
  }

  @VendorScoped({ access: 'approved' })
  @Put(':id')
  @ApiOperation({ summary: 'Edit a draft or rejected campaign' })
  async update(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CampaignDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const existing = await this.owned(id, vendorId, user, req);
    if (existing.status !== CampaignStatus.DRAFT && existing.status !== CampaignStatus.REJECTED) {
      throw new ConflictException({ code: 'CAMPAIGN_LOCKED', message: 'Only a draft or rejected campaign can be edited.' });
    }
    this.assertDates(dto);
    const productIds = await this.ownProducts(vendorId, dto);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.campaignProduct.deleteMany({ where: { campaignId: id } });
      return tx.campaign.update({
        where: { id },
        data: {
          name: dto.name.trim(),
          type: dto.type,
          startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
          endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
          status: CampaignStatus.DRAFT,
          adminNote: null,
          products: { create: productIds.map((productId) => ({ productId })) },
        },
        include: WITH_PRODUCTS,
      });
    });
    return this.present(updated);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/publish')
  @HttpCode(200)
  @ApiOperation({ summary: 'Schedule the campaign; an Editor\'s Pick goes to the Renoda team for review first' })
  async publish(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const campaign = await this.owned(id, vendorId, user, req);
    if (campaign.status !== CampaignStatus.DRAFT) {
      throw new ConflictException({ code: 'CAMPAIGN_LOCKED', message: 'Only a draft campaign can be published.' });
    }
    if (campaign.type !== CampaignType.STORE_PROMO && campaign.products.length === 0) {
      throw new BadRequestException({ code: 'CAMPAIGN_NO_PRODUCTS', message: 'Add at least one product.' });
    }
    if (campaign.endsAt && campaign.endsAt < new Date()) {
      throw new BadRequestException({ code: 'CAMPAIGN_DATES', message: 'The end date is in the past.' });
    }
    // Validate every retained association, including malformed STORE_PROMO members, before writing.
    // owned stays metadata-only so replacement/clearing/cancel/delete remain possible repairs.
    if (campaign.products.some((p) => !isObjectProduct(p.product))) {
      throw new BadRequestException({ code: 'CAMPAIGN_PRODUCTS_INVALID', message: 'Some products are not yours or no longer exist.' });
    }
    const notLive = campaign.products.filter((p) => p.product.status !== ProductStatus.ACTIVE || p.product.deletedAt || p.product.takenDownAt);
    if (notLive.length > 0) {
      throw new BadRequestException({
        code: 'CAMPAIGN_PRODUCT_NOT_LIVE',
        message: `Only published products can be promoted: ${notLive.map((p) => p.product.name).join(', ')}.`,
      });
    }
    // S5/GENEL-16: a display product is shown, never sold and never promoted (docs/legal/abo-display-only.md).
    if ((await displayOnlyIds(this.prisma, campaign.products.map((p) => p.productId))).size > 0) {
      throw new ConflictException({ code: PRODUCT_DISPLAY_ONLY, message: 'Display products cannot be promoted.' });
    }
    const updated = await this.prisma.campaign.update({
      where: { id },
      data: { status: campaign.type === CampaignType.EDITORS_PICK ? CampaignStatus.PENDING_REVIEW : CampaignStatus.SCHEDULED },
      include: WITH_PRODUCTS,
    });
    return this.present(updated);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop a scheduled, active or pending campaign' })
  async cancel(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const campaign = await this.owned(id, vendorId, user, req);
    if (campaign.status !== CampaignStatus.SCHEDULED && campaign.status !== CampaignStatus.PENDING_REVIEW) {
      throw new ConflictException({ code: 'CAMPAIGN_LOCKED', message: 'This campaign is not running or waiting.' });
    }
    const updated = await this.prisma.campaign.update({ where: { id }, data: { status: CampaignStatus.CANCELLED }, include: WITH_PRODUCTS });
    return this.present(updated);
  }

  @VendorScoped({ access: 'approved' })
  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a draft, rejected or cancelled campaign' })
  async remove(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<void> {
    const campaign = await this.owned(id, vendorId, user, req);
    if (campaign.status === CampaignStatus.SCHEDULED || campaign.status === CampaignStatus.PENDING_REVIEW) {
      throw new ConflictException({ code: 'CAMPAIGN_LOCKED', message: 'Cancel the campaign before deleting it.' });
    }
    await this.prisma.campaign.delete({ where: { id } });
  }

  private async owned(id: string, vendorId: string, user: AuthUser, req: Request): Promise<CampaignRow> {
    return this.tenant.assertOwned(await this.prisma.campaign.findUnique({ where: { id }, include: WITH_PRODUCTS }), vendorId, {
      user,
      resourceType: 'Campaign',
      method: req.method,
      path: req.originalUrl,
    });
  }

  private assertDates(dto: CampaignDto): void {
    if (dto.startsAt && dto.endsAt && new Date(dto.endsAt) <= new Date(dto.startsAt)) {
      throw new BadRequestException({ code: 'CAMPAIGN_DATES', message: 'The end date must be after the start date.' });
    }
  }

  /** Products must be the vendor's own; foreign or unknown ids are refused, never silently dropped. */
  private async ownProducts(vendorId: string, dto: CampaignDto): Promise<string[]> {
    if (dto.type === CampaignType.STORE_PROMO) return [];
    const ids = [...new Set(dto.productIds ?? [])];
    const owned = await this.prisma.product.count({ where: { kind: 'OBJECT', id: { in: ids }, vendorId, deletedAt: null } });
    if (owned !== ids.length) {
      throw new BadRequestException({ code: 'CAMPAIGN_PRODUCTS_INVALID', message: 'Some products are not yours or no longer exist.' });
    }
    return ids;
  }

  /** Plan visibility: the share of the promoted products that can actually be shown (published, with a photo, in stock). */
  private present(c: CampaignRow, now = new Date()) {
    const products = c.products.map((p) => {
      const live = isObjectProduct(p.product) && p.product.status === ProductStatus.ACTIVE && !p.product.deletedAt && !p.product.takenDownAt;
      const reason = !live ? 'notPublished' : p.product.images.length === 0 ? 'noImage' : p.product.stock === 0 ? 'outOfStock' : null;
      return { id: p.product.id, name: p.product.name, hiddenReason: reason };
    });
    const shown = products.filter((p) => p.hiddenReason === null).length;
    const visibility = c.type === CampaignType.STORE_PROMO ? 100 : products.length === 0 ? 0 : Math.round((shown / products.length) * 100);
    return {
      id: c.id,
      name: c.name,
      type: c.type,
      status: c.status,
      phase: campaignPhase(c, now),
      startsAt: c.startsAt,
      endsAt: c.endsAt,
      adminNote: c.adminNote,
      products,
      visibility,
    };
  }
}
