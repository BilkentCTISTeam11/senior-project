import { assertKindUnchanged, assertProductSpecs, surfaceUpdateData } from './surface-spec';
import { assertFamilyMemberNotBundle, vendorFamilyContexts } from './product-families.query';
import { assertSurfaceReady, surfaceCategoryEligible } from './surface-readiness';
import { withFreshSlug } from './product-identity';
import { assertSamplesEnabled } from './sample-offer';
import { setPiecePrices } from './set-offer';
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
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { isConfigModuleCategorySlug } from '@keyif/scene-schema';
import { AppConfigService } from '../config/app-config.service';
import { assertCurtainTypeForActivation, assertCurtainWritable, CURTAIN_INCLUDE, curtainSpecOf, writeCurtainType } from './curtain-spec';
import {
  assertLightSpecWritable,
  clearIncompatibleLightSpecOnFixtureTypeChange,
  currentRecessShapeOf,
  lightSpecOfProduct,
  writeLightSpec,
} from './light-spec';
import { assertParamSpec, assertParamsWritable, paramSpecData, paramSpecOf } from './param-spec';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { AssetStatus, ProductStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { isSkuConflict } from '../vendor/sku';
import {
  type BundleMemberInputDto,
  CreateProductDto,
  ReorderImagesDto,
  UpdateProductDto,
  type VariantInputDto,
  VendorProductQueryDto,
} from './dto/vendor-product.dto';
import { vendorProductSearchSql } from './vendor-product-search';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

type SerializableProduct = {
  price: unknown;
  averageScore: unknown;
  variants?: { priceDelta: unknown }[];
  bundleMembers?: unknown;
  [k: string]: unknown;
};


/** Object keys under `catalog/` belong to the catalogue importer (content-addressed, possibly shared); never vendor-deleted. */
export const isImporterOwnedObjectKey = (key: string): boolean => key.startsWith('catalog/');

/**
 * FR-VND-01/02/05/06 + FR-SUB-03: vendor product management, web-only (FR-VND-14).
 * Every query is scoped by the tenant id from the token (FR-ACC-13).
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/products')
export class VendorProductsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly storage: StorageService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Own listings with status, counts and quota' })
  async list(@VendorId() vendorId: string, @Query() q: VendorProductQueryDto) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 30;
    // With a search, the database picks and counts the page (`tr_fold`); the same vendor/status filter stays on the read.
    const search = q.q ? vendorProductSearchSql({ vendorId, q: q.q, status: q.status, page, pageSize }) : null;
    const found = search ? (await this.prisma.$queryRaw<{ id: string }[]>(search.ids)).map((r) => r.id) : null;
    const where = { vendorId, deletedAt: null, ...(q.status ? { status: q.status as ProductStatus } : {}), ...(found ? { id: { in: found } } : {}) };
    const [items, total, byStatus, entitlements] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        ...(found ? {} : { skip: (page - 1) * pageSize, take: pageSize }),
        include: {
          surface: true,
          opening: true,
          curtain: true,
          lightSpec: true,
          category: { select: { id: true, slug: true, name: true } },
          images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } },
          // The version in use; without one, the newest UPLOAD, so a model in review or turned down shows as such.
          // AI-08 repair children are system-made versions: they never stand in for the scan the vendor uploaded
          // (their PENDING/REJECTED/FAILED states say nothing about it) unless an admin approved one as the current model.
          assets: { where: { OR: [{ isCurrent: true }, { repairSourceAssetId: null }] }, orderBy: [{ isCurrent: 'desc' }, { version: 'desc' }], take: 1, select: { id: true, status: true, tier: true, rejectionReason: true, isCurrent: true, recessShape: true } },
          _count: { select: { variants: true, inquiries: true, images: true } },
        },
      }),
      search ? this.prisma.$queryRaw<{ total: number }[]>(search.count).then((r) => r[0]?.total ?? 0) : this.prisma.product.count({ where }),
      // The status counts (and the quota) stay those of the whole catalogue: they describe the store, not the search.
      this.prisma.product.groupBy({ by: ['status'], where: { vendorId, deletedAt: null }, _count: { _all: true } }),
      this.entitlements.forVendor(vendorId),
    ]);
    // CV2-05v-3c: read-only family context ("Aile: Gri (4 seçenek)"); one batched lookup for the page.
    const [families, pieces] = await Promise.all([
      vendorFamilyContexts(this.prisma, items.map((p) => p.id)),
      setPiecePrices(this.prisma, items.filter((p) => !p.isBundle).map((p) => p.id)),
    ]);
    return {
      items: items.map((p) => ({
        family: families.get(p.id) ?? null,
        // OC-43: what the listing counts for as a piece of a set (`set-offer.ts`); 'SOLD_OUT', or null = not published or no fixed price.
        setPiecePrice: pieces.get(p.id) ?? null,
        kind: p.kind,
        surface: p.surface,
        opening: p.opening,
        curtain: curtainSpecOf(p.curtain, p.category?.slug),
        lightSpec: lightSpecOfProduct(p.lightSpec, p.fixtureType, p.category?.slug, currentRecessShapeOf(p.assets)),
        id: p.id,
        slug: p.slug,
        name: p.name,
        status: p.status,
        price: Number(p.price),
        currency: p.currency,
        category: p.category,
        thumbnailUrl: p.images[0]?.url ?? null,
        // OC-00 rule 28 (b): the listed size in metres, which the phone shows before a scan (the scan is checked against it).
        width: p.width,
        depth: p.depth,
        height: p.height,
        asset: p.assets[0] ?? null,
        isBundle: p.isBundle,
        sku: p.sku,
        brand: p.brand,
        imageCount: p._count.images,
        variantCount: p._count.variants,
        inquiryCount: p._count.inquiries,
        viewCount: p.viewCount,
        placeCount: p.placeCount,
        updatedAt: p.updatedAt,
        // A11: shown as "Admin tarafından yayından kaldırıldı" with the reason; hidden from customers until restored.
        takenDownAt: p.takenDownAt,
        takedownReason: p.takedownReason,
      })),
      page,
      pageSize,
      total,
      counts: {
        all: byStatus.reduce((n, g) => n + g._count._all, 0),
        DRAFT: byStatus.find((g) => g.status === 'DRAFT')?._count._all ?? 0,
        ACTIVE: byStatus.find((g) => g.status === 'ACTIVE')?._count._all ?? 0,
        INACTIVE: byStatus.find((g) => g.status === 'INACTIVE')?._count._all ?? 0,
      },
      entitlements,
      // PRO-V1-25: whether the product form offers the "offers samples" box.
      features: { sampleRequests: this.config.get('SAMPLE_REQUESTS_ENABLED') },
    };
  }

  // New listings wait for the approval (PENDING applicants keep editing the drafts they already have).
  @VendorScoped({ access: 'approved' })
  @Post()
  @ApiOperation({ summary: 'Create a listing (stays DRAFT until activated; FR-VND-01)' })
  async create(@VendorId() vendorId: string, @Body() dto: CreateProductDto) {
    const categorySlug = await this.assertLeafCategory(dto.categoryId);
    await this.assertSkuFree(vendorId, dto.sku);
    if (dto.offersSamples) assertSamplesEnabled(this.config);
    const { surface, opening, curtain, lightSpec, paramSpec, variants, bundleMembers, isBundle, ...fields } = dto;
    assertProductSpecs(dto);
    assertCurtainWritable(dto.kind ?? 'OBJECT', categorySlug, curtain);
    await assertLightSpecWritable(this.prisma, {
      kind: dto.kind ?? 'OBJECT',
      fixtureType: dto.fixtureType ?? 'NONE',
      categorySlug,
      lightSpec,
    });
    this.assertParamsEnabled(paramSpec);
    if (isBundle) await this.assertBundleMembers(vendorId, null, bundleMembers ?? []);
    const product = await this.withFreshSlug(dto.name, (slug) =>
      this.prisma.product.create({
      data: {
        vendorId,
        ...fields,
        surface: surface ? { create: surface } : undefined,
        opening: opening ? { create: opening } : undefined,
        curtain: curtain ? { create: { curtainType: curtain.curtainType } } : undefined,
        lightSpec: lightSpec
          ? {
              create: {
                lightType: lightSpec.lightType ?? null,
                profileId: lightSpec.profileId ?? null,
                lumens: lightSpec.lumens ?? null,
                cct: lightSpec.cct ?? null,
              },
            }
          : undefined,
        paramSpec: paramSpec ? { create: paramSpecData(assertParamSpec('OBJECT', false, paramSpec)!) } : undefined,
        isBundle: isBundle ?? false,
        sku: fields.sku?.trim() || null,
        brand: fields.brand?.trim() || null,
        description: fields.description ?? '',
        slug,
        status: ProductStatus.DRAFT,
        variants: variants?.length
          ? { create: variants.map((v, i) => this.variantData(v, i)) }
          : undefined,
        bundleMembers:
          isBundle && bundleMembers?.length
            ? { create: bundleMembers.map((m, i) => this.bundleMemberCreateData(m, i)) }
            : undefined,
      },
      include: { surface: true, opening: true, ...CURTAIN_INCLUDE, lightSpec: true, paramSpec: true, variants: true, images: true, bundleMembers: this.bundleMembersInclude },
    }),
    ).catch(this.skuRace);
    return this.serialize(this.shapeBundleMembers(product));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Own listing detail for editing' })
  async detail(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(id, vendorId, user, req);
    const memberIds = [...new Set(product.bundleMembers.map((m) => m.memberProduct.id))];
    const [families, pieces] = await Promise.all([
      vendorFamilyContexts(this.prisma, [product.id]),
      setPiecePrices(this.prisma, memberIds),
    ]);
    return {
      ...this.serialize(this.shapeBundleMembers(product)),
      family: families.get(product.id) ?? null,
      // OC-43: as `setPiecePrice` of the list, for pieces that are not on the page of the list the form has.
      setPiecePrices: Object.fromEntries(pieces),
    };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a listing; variants array (when present) replaces the set, matched by id' })
  @ApiResponse({ status: 200, description: '' })
  @ApiResponse({ status: 409, description: 'SKU_TAKEN, or FAMILY_MEMBER_NOT_BUNDLE / FAMILY_CONSTRAINT when the change would break the rules of the product family the listing belongs to, or PRODUCT_MODULAR_MAPPED {constraint} when it would break the listing\'s modular system mapping (category outside the system subtree, bundle)' })
  async update(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(id, vendorId, user, req);
    // D6: before any lookup or write (and before surfaceUpdateData); the kind is fixed at creation.
    assertKindUnchanged(product, dto);
    // CV2-05v-2c: a family member never becomes a bundle; refused before any other lookup or write.
    await assertFamilyMemberNotBundle(this.prisma, product.id, dto.isBundle ?? product.isBundle);
    const nextCategorySlug = dto.categoryId ? await this.assertLeafCategory(dto.categoryId) : product.category.slug;
    // CV2-21: a type is set only on an OBJECT in the leaf the product will have after this edit; `curtain: null` removes the row.
    assertCurtainWritable(product.kind, nextCategorySlug, dto.curtain);
    const nextFixtureType = dto.fixtureType ?? product.fixtureType;
    const recessShape = currentRecessShapeOf(product.assets);
    await assertLightSpecWritable(this.prisma, {
      kind: product.kind,
      fixtureType: nextFixtureType,
      categorySlug: nextCategorySlug,
      recessShape,
      productId: product.id,
      lightSpec: dto.lightSpec,
    });
    if (dto.sku !== undefined) await this.assertSkuFree(vendorId, dto.sku, product.id);
    if (dto.offersSamples && !product.offersSamples) assertSamplesEnabled(this.config);
    const { variants, bundleMembers, isBundle } = dto;
    this.assertParamsEnabled(dto.paramSpec);
    const { fields, specs, nextSpec } = surfaceUpdateData(product, dto);
    // An ACTIVE surface cannot be edited into an unpublishable state (spec, price, category).
    if (product.kind === 'SURFACE' && product.status === ProductStatus.ACTIVE) {
      const categoryId = dto.categoryId ?? product.categoryId;
      assertSurfaceReady({
        spec: nextSpec,
        price: dto.price ?? product.price,
        categoryEligible: await surfaceCategoryEligible(this.prisma, categoryId),
        active: true,
      });
    }
    const nextIsBundle = isBundle ?? product.isBundle;
    const turningOn = isBundle === true && !product.isBundle;
    const hasMembersToSync = (bundleMembers?.length ?? 0) > 0;
    // Membership is only ever touched when the caller actually sends a non-empty member list, or
    // explicitly flips the flag — re-affirming isBundle (or any other field) on an already-bundle
    // product without resending bundleMembers must never require, wipe, or re-validate membership.
    if (hasMembersToSync && !nextIsBundle) {
      throw new BadRequestException({ code: 'BUNDLE_MEMBERS_ON_NON_BUNDLE', message: 'Set isBundle to true to save bundle members.' });
    }
    if (turningOn || hasMembersToSync) await this.assertBundleMembers(vendorId, product.id, bundleMembers ?? []);
    const syncBundle = hasMembersToSync || isBundle === false;

    const updated = await this.prisma
      .$transaction(async (tx) => {
      if (syncBundle) {
        // OC-42: one member replacement at a time. Without the row lock two overlapping saves each delete the list they see and
        // both insert, and nothing in the table refuses the doubled set. The flag is read again: the other save may have changed it.
        const [locked] = await tx.$queryRaw<{ is_bundle: boolean }[]>`SELECT is_bundle FROM products WHERE id = ${product.id} FOR UPDATE`;
        if (hasMembersToSync && !(isBundle ?? locked?.is_bundle)) {
          throw new ConflictException({ code: 'CONFLICT', message: 'The listing changed meanwhile; it is no longer a bundle.' });
        }
      }
      if (variants) {
        const keep = variants.filter((v) => v.id).map((v) => v.id!);
        await tx.productVariant.deleteMany({ where: { productId: product.id, id: { notIn: keep } } });
        for (const [i, v] of variants.entries()) {
          const data = this.variantData(v, i);
          if (v.id) await tx.productVariant.updateMany({ where: { id: v.id, productId: product.id }, data });
          else await tx.productVariant.create({ data: { ...data, productId: product.id } });
        }
      }
      if (syncBundle) {
        // The vendor form always sends the whole member list, so a full replace (rather than
        // diffing by id, the way variants do above) keeps this simple — membership has no identity
        // of its own worth preserving.
        await tx.bundleMember.deleteMany({ where: { bundleProductId: product.id } });
        if (hasMembersToSync) {
          await tx.bundleMember.createMany({
            data: bundleMembers!.map((m, i) => ({ bundleProductId: product.id, ...this.bundleMemberCreateData(m, i) })),
          });
        }
      }
      const data = {
        ...fields,
        ...(isBundle !== undefined ? { isBundle } : {}),
        ...(fields.sku !== undefined ? { sku: fields.sku.trim() || null } : {}),
        ...(fields.brand !== undefined ? { brand: fields.brand.trim() || null } : {}),
      };
      // CV2-21: the type row in the same transaction; a removal bumps the content version itself (no DELETE trigger).
      if (dto.curtain !== undefined) await writeCurtainType(tx, product.id, dto.curtain ? { curtainType: dto.curtain.curtainType } : null);
      // S7-02 (Işık-2): lightSpec write or fixtureType-change cleanup in the same transaction.
      if (dto.lightSpec !== undefined) {
        await writeLightSpec(tx, product.id, dto.lightSpec, {
          fixtureType: nextFixtureType,
          categorySlug: nextCategorySlug,
          recessShape,
        });
      } else if (dto.fixtureType !== undefined && dto.fixtureType !== product.fixtureType) {
        await clearIncompatibleLightSpecOnFixtureTypeChange(tx, product.id, nextFixtureType, nextCategorySlug, recessShape);
      }
      return tx.product.update({
        where: { id: product.id },
        data: { ...data, ...specs },
        include: {
          surface: true,
          opening: true,
          ...CURTAIN_INCLUDE,
          lightSpec: true,
          paramSpec: true,
          assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 },
          variants: { orderBy: { sortOrder: 'asc' } },
          images: { orderBy: { sortOrder: 'asc' } },
          bundleMembers: this.bundleMembersInclude,
        },
      });
    })
      .catch(this.skuRace);
    return this.serialize(this.shapeBundleMembers(updated));
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/activate')
  @ApiOperation({ summary: 'Publish the listing — quota enforced server-side (FR-SUB-03); requires ≥1 image' })
  async activate(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(id, vendorId, user, req);
    if (product.kind === 'SURFACE')
      assertSurfaceReady({
        spec: product.surface,
        price: product.price,
        categoryEligible: await surfaceCategoryEligible(this.prisma, product.categoryId),
        active: true,
      });
    if (product.status === ProductStatus.ACTIVE) return this.serialize(this.shapeBundleMembers(product));
    // CV2-21 (R8): checked at activation only; ACTIVE untyped curtains stay active and editable.
    assertCurtainTypeForActivation(product);
    const imageCount = await this.prisma.productImage.count({ where: { productId: product.id } });
    if (imageCount === 0) {
      throw new BadRequestException({ code: 'IMAGE_REQUIRED', message: 'Add at least one photograph before publishing.' });
    }
    // V26 publish lock: a scan waiting for admin approval keeps the listing a draft until it is decided.
    // An unreviewed AI-08 repair child must not hold the vendor back once the scan they uploaded has been decided.
    // OC-11 A: a scan the score gate holds (gate on, enforced, no admin ended it) goes to no admin, so it holds nothing back:
    // otherwise a held scan never re-shot would keep the listing a draft for ever, even after a new scan is approved.
    const held = this.config.captureReviewGate.mode === 'on' ? { NOT: { captureReviewHold: { is: { mode: 'ENFORCED', releasedAt: null } } } } : {};
    const inReview = await this.prisma.asset3D.count({ where: { productId: product.id, status: AssetStatus.ADMIN_REVIEW, repairSourceAssetId: null, ...held } });
    if (inReview > 0) {
      throw new ConflictException({ code: 'ASSET_IN_REVIEW', message: 'The 3D model is waiting for admin approval; the listing stays a draft until then.' });
    }
    // The limit check and the change run under one lock per store, so simultaneous requests cannot share the last place.
    const updated = await this.prisma.$transaction(async (tx) => {
      await this.entitlements.assertListingActivate(vendorId, product.id, tx);
      return tx.product.update({
        where: { id: product.id },
        data: { status: ProductStatus.ACTIVE },
        include: { surface: true, opening: true, ...CURTAIN_INCLUDE, lightSpec: true, assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 }, variants: true, images: true, bundleMembers: this.bundleMembersInclude },
      });
    });
    return this.serialize(this.shapeBundleMembers(updated));
  }

  @Post(':id/deactivate')
  @ApiOperation({ summary: 'Hide the listing from the public catalog (FR-VND-02)' })
  async deactivate(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const product = await this.owned(id, vendorId, user, req);
    const updated = await this.prisma.product.update({
      where: { id: product.id },
      data: { status: ProductStatus.INACTIVE },
      include: { surface: true, opening: true, ...CURTAIN_INCLUDE, lightSpec: true, assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 }, variants: true, images: true, bundleMembers: this.bundleMembersInclude },
    });
    return this.serialize(this.shapeBundleMembers(updated));
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Soft-delete; existing designs keep rendering (FR-VND-02)' })
  async remove(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Req() req: Request): Promise<void> {
    const product = await this.owned(id, vendorId, user, req);
    await this.prisma.product.update({ where: { id: product.id }, data: { status: ProductStatus.DELETED, deletedAt: new Date() } });
  }

  // ───────────────────────── images ─────────────────────────

  @Post(':id/images')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({ summary: 'Upload a product photograph (JPEG/PNG/WebP, ≤ 8 MB); re-encoded to JPEG ≤ 1600px (NFR-SEC-04)' })
  async uploadImage(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(id, vendorId, user, req);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a file in the "file" field.' });

    // Content inspection, not extension: sharp refuses anything that is not a real raster image.
    let pipeline: Sharp;
    let meta: Metadata;
    try {
      pipeline = sharp(file.buffer, { failOn: 'error' }).rotate();
      meta = await pipeline.metadata();
    } catch {
      throw new BadRequestException({ code: 'IMAGE_INVALID', message: 'The file is not a valid image.' });
    }
    if (!meta.format || !['jpeg', 'png', 'webp', 'heif', 'avif'].includes(meta.format)) {
      throw new BadRequestException({ code: 'IMAGE_FORMAT', message: 'Use a JPEG, PNG or WebP photograph.' });
    }
    let out: { data: Buffer; info: { width: number; height: number } };
    try {
      out = await pipeline.resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 84, mozjpeg: true }).toBuffer({ resolveWithObject: true });
    } catch {
      // A valid header with a corrupt body (truncated upload, wrong extension) is still a client error.
      throw new BadRequestException({ code: 'IMAGE_INVALID', message: 'The image could not be decoded. Try exporting it again.' });
    }

    const key = this.storage.newKey(`products/${product.id}/images`, 'jpg');
    const url = await this.storage.put(key, out.data, 'image/jpeg');
    const count = await this.prisma.productImage.count({ where: { productId: product.id } });
    const image = await this.prisma.productImage.create({
      data: { productId: product.id, objectKey: key, url, width: out.info.width, height: out.info.height, sortOrder: count },
    });
    return image;
  }

  @Put(':id/images/order')
  @ApiOperation({ summary: 'Reorder photographs (FR-AST-11)' })
  async reorderImages(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReorderImagesDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    const product = await this.owned(id, vendorId, user, req);
    await this.prisma.$transaction(
      dto.imageIds.map((imageId, i) => this.prisma.productImage.updateMany({ where: { id: imageId, productId: product.id }, data: { sortOrder: i } })),
    );
    return this.prisma.productImage.findMany({ where: { productId: product.id }, orderBy: { sortOrder: 'asc' } });
  }

  @Delete(':id/images/:imageId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a photograph' })
  async deleteImage(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<void> {
    const product = await this.owned(id, vendorId, user, req);
    const image = await this.prisma.productImage.findFirst({ where: { id: imageId, productId: product.id } });
    if (!image) return;
    await this.prisma.productImage.delete({ where: { id: image.id } });
    // CV2-16b1a: a `catalog/` key is content-addressed and owned by the catalogue importer (other rows may share it, and
    // its rollback accounts for it); only the vendor's own uploads are removed from storage.
    if (!isImporterOwnedObjectKey(image.objectKey)) await this.storage.delete(image.objectKey);
  }

  // ───────────────────────── internals ─────────────────────────

  private async owned(id: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: {
        surface: true,
        opening: true,
        ...CURTAIN_INCLUDE,
        lightSpec: true,
        paramSpec: true,
        assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { isCurrent: true, status: true, recessShape: true }, take: 1 },
        variants: { orderBy: { sortOrder: 'asc' } },
        images: { orderBy: { sortOrder: 'asc' } },
        bundleMembers: this.bundleMembersInclude,
      },
    });
    return this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
  }

  /** task 19 (bundles): a member's summary as the vendor form needs it to render its picker. */
  private readonly bundleMembersInclude = {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      memberProduct: {
        select: {
          id: true,
          slug: true,
          name: true,
          images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } },
        },
      },
    },
  };

  private bundleMemberCreateData(m: BundleMemberInputDto, sortOrder: number) {
    return {
      memberProductId: m.productId,
      offsetX: m.offsetX ?? 0,
      offsetY: m.offsetY ?? 0,
      offsetZ: m.offsetZ ?? 0,
      rotationDelta: m.rotationDelta ?? 0,
      sortOrder,
    };
  }

  /** Reshapes the raw `bundleMembers` Prisma include into what the vendor form's `VendorProduct`
   *  type expects — a flat `product` summary per member, not the join row's own field names. */
  private shapeBundleMembers(p: SerializableProduct): SerializableProduct {
    const members = p.bundleMembers as
      | {
          offsetX: number;
          offsetY: number;
          offsetZ: number;
          rotationDelta: number;
          memberProduct: { id: string; slug: string; name: string; images: { url: string }[] };
        }[]
      | undefined;
    if (!members) return p;
    return {
      ...p,
      bundleMembers: members.map((m) => ({
        offsetX: m.offsetX,
        offsetY: m.offsetY,
        offsetZ: m.offsetZ,
        rotationDelta: m.rotationDelta,
        product: {
          id: m.memberProduct.id,
          slug: m.memberProduct.slug,
          name: m.memberProduct.name,
          thumbnailUrl: m.memberProduct.images[0]?.url ?? null,
        },
      })),
    };
  }

  /** A bundle member must be one of the vendor's own, non-deleted, non-bundle products (no nested
   *  bundles) and not the bundle itself; the same product may be placed several times (OC-42). */
  private async assertBundleMembers(
    vendorId: string,
    bundleProductId: string | null,
    members: BundleMemberInputDto[],
  ): Promise<void> {
    if (members.length === 0) {
      throw new BadRequestException({ code: 'BUNDLE_MEMBERS_REQUIRED', message: 'A bundle needs at least one member product.' });
    }
    // OC-42: each entry is one placed piece, so the same product may appear several times.
    const ids = [...new Set(members.map((m) => m.productId))];
    if (bundleProductId && ids.includes(bundleProductId)) {
      throw new BadRequestException({ code: 'BUNDLE_SELF_REFERENCE', message: 'A bundle cannot include itself.' });
    }
    const rows = await this.prisma.product.findMany({
      // bundle_members_object_parents: a SURFACE can never be a member, so it is answered as unknown (400), never a 500.
      where: { kind: 'OBJECT', id: { in: ids }, vendorId, deletedAt: null },
      select: { id: true, isBundle: true },
    });
    if (rows.length !== ids.length) {
      throw new BadRequestException({ code: 'BUNDLE_MEMBER_UNKNOWN', message: 'A bundle member must be one of your own products.' });
    }
    if (rows.some((r) => r.isBundle)) {
      throw new BadRequestException({ code: 'BUNDLE_NESTED', message: 'A bundle member cannot itself be a bundle.' });
    }
  }

  private async assertLeafCategory(categoryId: string): Promise<string> {
    const cat = await this.prisma.category.findUnique({ where: { id: categoryId }, include: { _count: { select: { children: true } } } });
    if (!cat) throw new BadRequestException({ code: 'CATEGORY_UNKNOWN', message: 'Unknown category.' });
    if (cat._count.children > 0) throw new BadRequestException({ code: 'CATEGORY_NOT_LEAF', message: 'Pick the most specific category.' });
    // CV3-01b §3.4: the configurable-module leaf holds platform template products only (a DB trigger enforces it too).
    if (isConfigModuleCategorySlug(cat.slug))
      throw new BadRequestException({ code: 'CATEGORY_RESERVED', message: 'This category is reserved for configurable modules.' });
    return cat.slug;
  }

  /** Variant columns from the input; reaching stock 0 switches the combination off (V14 auto-pause). */
  private variantData(v: VariantInputDto, sortOrder: number) {
    return {
      name: v.name,
      type: v.type,
      value: v.value,
      priceDelta: v.priceDelta ?? 0,
      available: v.stock === 0 ? false : (v.available ?? true),
      sortOrder,
      sku: v.sku?.trim() || null,
      stock: v.stock ?? null,
      minStock: v.minStock ?? null,
      leadTimeDays: v.leadTimeDays ?? null,
    };
  }

  /** Two writes can pass the check above together; the unique index stops the second, which is reported the same way. */
  private skuRace = (error: unknown): never => {
    if (isSkuConflict(error)) throw new ConflictException({ code: 'SKU_TAKEN', message: 'You already have a product with this stock code.' });
    throw error;
  };

  /** SKUs are unique per vendor among live products (case-insensitive). */
  private async assertSkuFree(vendorId: string, sku: string | undefined, exceptId?: string): Promise<void> {
    const value = sku?.trim();
    if (!value) return;
    const clash = await this.prisma.product.findFirst({
      where: { vendorId, deletedAt: null, sku: { equals: value, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new ConflictException({ code: 'SKU_TAKEN', message: 'You already have a product with this stock code.' });
  }

  /** Creates with a free slug (CV2-17: the shared `product-identity` minter, which also skips former slugs). */
  private withFreshSlug<T>(name: string, create: (slug: string) => Promise<T>): Promise<T> {
    return withFreshSlug(this.prisma, name, create);
  }

  private serialize(p: SerializableProduct) {
    // Moderation bookkeeping stays with the team; the vendor sees only whether and why a product was taken down.
    const { moderatedAt: _m, moderatedById: _mb, moderatedVersion: _mv, contentVersion: _cv, takenDownById: _tb, category: _category, assets: _assets, ...rest } = p as SerializableProduct & { assets?: readonly { isCurrent?: boolean; status?: string; recessShape?: string | null }[] };
    return {
      ...rest,
      // CV2-21 (R8): `{ curtainType }` only while the leaf is `perde`, else null; the leaf slug comes from the include and is not returned.
      ...('curtain' in p ? { curtain: curtainSpecOf(p.curtain as Parameters<typeof curtainSpecOf>[0], (_category as { slug?: string } | undefined)?.slug) } : {}),
      ...('lightSpec' in p ? { lightSpec: lightSpecOfProduct(p.lightSpec as Parameters<typeof lightSpecOfProduct>[0], String(p.fixtureType ?? 'NONE'), (_category as { slug?: string } | undefined)?.slug, currentRecessShapeOf(_assets)) } : {}),
      price: Number(p.price),
      averageScore: Number(p.averageScore),
      variants: p.variants?.map((v) => ({ ...v, priceDelta: Number(v.priceDelta) })),
      // CV2-16e0b: decimals as numbers, json columns through the shared schema (null when the listing is not resizable).
      ...('paramSpec' in p ? { paramSpec: paramSpecOf(p.paramSpec as Parameters<typeof paramSpecOf>[0]) } : {}),
    };
  }

  /** CV2-16e0b: resize settings can only be written while ITEM_PARAMS_ENABLED is on (422 FEATURE_DISABLED); reads are not gated. */
  private assertParamsEnabled(paramSpec: unknown): void {
    assertParamsWritable(this.config.get('ITEM_PARAMS_ENABLED'), paramSpec);
  }
}
