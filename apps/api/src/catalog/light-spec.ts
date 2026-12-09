import { BadRequestException } from '@nestjs/common';
import {
  allowedLightProfileIds,
  isLightTypeValidForFixture,
  resolveLightProfileType,
} from '@keyif/scene-engine';
import type { Prisma, ProductLightSpec } from '../generated/prisma/client';
import type { StorageService } from '../storage/storage.service';
import type { ProductLightSpecResponse } from './dto/light-profile.dto';
import { sanitiseIesFilename, validateIesFile, validateIesMetadata } from './ies-validate';

/**
 * S7-02 (Işık-2): 1:1 `product_light_specs` domain helpers (mirrors `curtain-spec.ts`).
 */

export interface ProductLightSpecInput {
  lightType?: string | null;
  profileId?: string | null;
  lumens?: number | null;
  cct?: number | null;
}

/** Extracts `recessShape` from the current VALIDATED asset when loaded alongside a product. */
export function currentRecessShapeOf(
  assets?: readonly { isCurrent?: boolean; status?: string; recessShape?: string | null }[] | null,
): string | null {
  if (!assets?.length) return null;
  const validated = assets.find((a) => a.isCurrent && (!a.status || a.status === 'VALIDATED')) ?? assets[0];
  return validated?.recessShape ?? null;
}

/**
 * Public/editor/vendor wire view of a product's light spec.
 * Returns `null` when `fixtureType === 'NONE'` or no row exists.
 * Drops stale `lightType`/`profileId` values that are incompatible with the product's current `fixtureType`.
 */
export function lightSpecOfProduct(
  row: ProductLightSpec | null | undefined,
  fixtureType: string,
  categorySlug?: string | null,
  recessShape?: string | null,
): ProductLightSpecResponse | null {
  if (!row || fixtureType === 'NONE') return null;

  const validLightType = isLightTypeValidForFixture(fixtureType, row.lightType) ? row.lightType : null;
  const effectiveType = resolveLightProfileType({
    fixtureType,
    categorySlug,
    recessShape,
    productId: row.productId,
    explicitLightType: validLightType,
  });
  const allowed = allowedLightProfileIds(effectiveType);
  const validProfileId = row.profileId && allowed.includes(row.profileId) ? row.profileId : null;

  const customIes =
    row.customIesUrl &&
    row.customIesFilename &&
    row.customIesSha256 &&
    row.customIesSourceUrl &&
    row.customIesLicenceTerms &&
    row.customIesUploadedAt
      ? {
          url: row.customIesUrl,
          filename: row.customIesFilename,
          sha256: row.customIesSha256,
          sourceUrl: row.customIesSourceUrl,
          licenceTerms: row.customIesLicenceTerms,
          uploadedAt: row.customIesUploadedAt.toISOString(),
        }
      : null;

  if (validLightType === null && validProfileId === null && row.lumens === null && row.cct === null && customIes === null) {
    return null;
  }

  return {
    lightType: validLightType,
    profileId: validProfileId,
    lumens: row.lumens,
    cct: row.cct,
    customIes,
  };
}

/**
 * Validates `lightSpec` input against `kind`, effective `fixtureType`, `categorySlug`, `recessShape`, and DB `light_profiles`.
 */
export async function assertLightSpecWritable(
  tx: Pick<Prisma.TransactionClient, 'lightProfile'>,
  params: {
    kind: string;
    fixtureType: string;
    categorySlug?: string | null;
    recessShape?: string | null;
    productId?: string | null;
    lightSpec: ProductLightSpecInput | null | undefined;
  },
): Promise<void> {
  const { kind, fixtureType, categorySlug, recessShape, productId, lightSpec } = params;
  if (!lightSpec) return;

  if (kind !== 'OBJECT' || fixtureType === 'NONE') {
    throw new BadRequestException({
      code: 'LIGHT_SPEC_INVALID',
      field: kind !== 'OBJECT' ? 'kind' : 'fixtureType',
      message: 'Light profile settings can only be set on a lighting OBJECT product.',
    });
  }

  if (lightSpec.lightType !== undefined && lightSpec.lightType !== null) {
    if (!isLightTypeValidForFixture(fixtureType, lightSpec.lightType)) {
      throw new BadRequestException({
        code: 'LIGHT_SPEC_INVALID',
        field: 'lightSpec.lightType',
        message: `Light type "${lightSpec.lightType}" is not valid for fixture type ${fixtureType}.`,
      });
    }
  }

  const effectiveType = resolveLightProfileType({
    fixtureType,
    categorySlug,
    recessShape,
    productId,
    explicitLightType: lightSpec.lightType ?? undefined,
  });

  if (lightSpec.profileId !== undefined && lightSpec.profileId !== null) {
    const allowed = allowedLightProfileIds(effectiveType);
    if (!allowed.includes(lightSpec.profileId)) {
      throw new BadRequestException({
        code: 'LIGHT_SPEC_INVALID',
        field: 'lightSpec.profileId',
        message: `Profile "${lightSpec.profileId}" is not allowed for light type "${effectiveType ?? 'unknown'}".`,
      });
    }
    const exists = await tx.lightProfile.findUnique({ where: { id: lightSpec.profileId }, select: { id: true } });
    if (!exists) {
      throw new BadRequestException({
        code: 'LIGHT_SPEC_INVALID',
        field: 'lightSpec.profileId',
        message: `Light profile "${lightSpec.profileId}" does not exist.`,
      });
    }
  }
}

function isRowEmpty(row: {
  lightType: string | null;
  profileId: string | null;
  lumens: number | null;
  cct: number | null;
  customIesUrl: string | null;
}): boolean {
  return (
    row.lightType === null &&
    row.profileId === null &&
    row.lumens === null &&
    row.cct === null &&
    row.customIesUrl === null
  );
}

/**
 * Writes (or clears) the non-IES fields of `product_light_specs` inside the caller's transaction.
 * - `lightSpec: null` clears `lightType`, `profileId`, `lumens`, `cct` (leaving any uploaded custom IES intact;
 *   deletes the row and manually bumps `content_version` only if no custom IES is attached).
 * - Upsert bumps `content_version` once via the `light_spec_content_touch_trg` trigger (never manually here).
 */
export async function writeLightSpec(
  tx: Prisma.TransactionClient,
  productId: string,
  lightSpec: ProductLightSpecInput | null,
  context?: { fixtureType?: string; categorySlug?: string | null; recessShape?: string | null },
): Promise<ProductLightSpec | null> {
  const existing = await tx.productLightSpec.findUnique({ where: { productId } });

  if (lightSpec === null) {
    if (!existing) return null;
    if (!existing.customIesUrl) {
      await tx.productLightSpec.delete({ where: { productId } });
      await tx.$executeRaw`UPDATE products SET content_updated_at = CURRENT_TIMESTAMP, content_version = content_version + 1 WHERE id = ${productId}`;
      return null;
    }
    return tx.productLightSpec.update({
      where: { productId },
      data: { lightType: null, profileId: null, lumens: null, cct: null },
    });
  }

  let nextLightType = lightSpec.lightType !== undefined ? lightSpec.lightType : (existing?.lightType ?? null);
  let nextProfileId = lightSpec.profileId !== undefined ? lightSpec.profileId : (existing?.profileId ?? null);
  // B3 fix: when fixtureType or lightType changes in a partial PATCH, drop inherited fields that are no longer valid.
  if (context?.fixtureType && context.fixtureType !== 'NONE') {
    if (nextLightType && !isLightTypeValidForFixture(context.fixtureType, nextLightType)) {
      nextLightType = null;
    }
    const effectiveType = resolveLightProfileType({
      fixtureType: context.fixtureType,
      categorySlug: context.categorySlug,
      recessShape: context.recessShape,
      productId,
      explicitLightType: nextLightType,
    });
    if (nextProfileId && !allowedLightProfileIds(effectiveType).includes(nextProfileId)) {
      nextProfileId = null;
    }
  }
  const nextLumens = lightSpec.lumens !== undefined ? lightSpec.lumens : (existing?.lumens ?? null);
  const nextCct = lightSpec.cct !== undefined ? lightSpec.cct : (existing?.cct ?? null);

  if (isRowEmpty({ lightType: nextLightType, profileId: nextProfileId, lumens: nextLumens, cct: nextCct, customIesUrl: existing?.customIesUrl ?? null })) {
    if (existing) {
      await tx.productLightSpec.delete({ where: { productId } });
      await tx.$executeRaw`UPDATE products SET content_updated_at = CURRENT_TIMESTAMP, content_version = content_version + 1 WHERE id = ${productId}`;
    }
    return null;
  }

  return tx.productLightSpec.upsert({
    where: { productId },
    create: {
      productId,
      lightType: nextLightType,
      profileId: nextProfileId,
      lumens: nextLumens,
      cct: nextCct,
    },
    update: {
      lightType: nextLightType,
      profileId: nextProfileId,
      lumens: nextLumens,
      cct: nextCct,
    },
  });
}

/**
 * B6: When a product's `fixtureType` changes between two lighting types (e.g. SPOT → PENDANT) and `lightSpec` was omitted,
 * clear incompatible `lightType` / `profileId` columns in the same transaction (retaining lumens, cct, and custom IES).
 */
export async function clearIncompatibleLightSpecOnFixtureTypeChange(
  tx: Prisma.TransactionClient,
  productId: string,
  newFixtureType: string,
  categorySlug?: string | null,
  recessShape?: string | null,
): Promise<void> {
  if (newFixtureType === 'NONE') return;
  const existing = await tx.productLightSpec.findUnique({ where: { productId } });
  if (!existing) return;

  const keepLightType = isLightTypeValidForFixture(newFixtureType, existing.lightType) ? existing.lightType : null;
  const effectiveType = resolveLightProfileType({
    fixtureType: newFixtureType,
    categorySlug,
    recessShape,
    productId,
    explicitLightType: keepLightType,
  });
  const allowed = allowedLightProfileIds(effectiveType);
  const keepProfileId = existing.profileId && allowed.includes(existing.profileId) ? existing.profileId : null;

  if (keepLightType === existing.lightType && keepProfileId === existing.profileId) return;

  if (isRowEmpty({ lightType: keepLightType, profileId: keepProfileId, lumens: existing.lumens, cct: existing.cct, customIesUrl: existing.customIesUrl })) {
    await tx.productLightSpec.delete({ where: { productId } });
    await tx.$executeRaw`UPDATE products SET content_updated_at = CURRENT_TIMESTAMP, content_version = content_version + 1 WHERE id = ${productId}`;
    return;
  }

  await tx.productLightSpec.update({
    where: { productId },
    data: { lightType: keepLightType, profileId: keepProfileId },
  });
}

export async function deletePreviousIesObject(
  storage: StorageService,
  productId: string,
  key: string | null | undefined,
): Promise<void> {
  const prefix = `products/${productId}/ies/`;
  if (!key || !key.startsWith(prefix)) return;
  const suffix = key.slice(prefix.length);
  if (!suffix || suffix.includes('/') || suffix.includes('..') || /[?#%\\]/.test(suffix)) return;
  await storage.delete(key);
}

/**
 * Shared vendor + admin custom manufacturer IES upload handler.
 */
export async function uploadProductCustomIes(params: {
  prisma: Prisma.TransactionClient;
  storage: StorageService;
  product: {
    id: string;
    kind: string;
    fixtureType: string;
    category?: { slug: string } | null;
    assets?: readonly { isCurrent?: boolean; status?: string; recessShape?: string | null }[];
    lightSpec?: ProductLightSpec | null;
  };
  file: Express.Multer.File | undefined;
  sourceUrl: unknown;
  licenceTerms: unknown;
}): Promise<ProductLightSpecResponse> {
  const { prisma, storage, product, file, sourceUrl, licenceTerms } = params;
  if (product.kind !== 'OBJECT' || product.fixtureType === 'NONE') {
    throw new BadRequestException({
      code: 'LIGHT_SPEC_INVALID',
      field: product.kind !== 'OBJECT' ? 'kind' : 'fixtureType',
      message: 'Custom IES files can only be uploaded for lighting OBJECT products.',
    });
  }

  const validated = validateIesFile(file?.buffer);
  const meta = validateIesMetadata({ sourceUrl, licenceTerms });
  const filename = sanitiseIesFilename(file?.originalname);

  const key = storage.newKey(`products/${product.id}/ies`, 'ies');
  const url = await storage.put(key, file!.buffer, 'text/plain; charset=utf-8');
  const previousKey = product.lightSpec?.customIesKey;

  const updated = await prisma.productLightSpec.upsert({
    where: { productId: product.id },
    create: {
      productId: product.id,
      customIesKey: key,
      customIesUrl: url,
      customIesFilename: filename,
      customIesSha256: validated.sha256,
      customIesSourceUrl: meta.sourceUrl,
      customIesLicenceTerms: meta.licenceTerms,
      customIesUploadedAt: new Date(),
    },
    update: {
      customIesKey: key,
      customIesUrl: url,
      customIesFilename: filename,
      customIesSha256: validated.sha256,
      customIesSourceUrl: meta.sourceUrl,
      customIesLicenceTerms: meta.licenceTerms,
      customIesUploadedAt: new Date(),
    },
  });

  if (previousKey && previousKey !== key) {
    await deletePreviousIesObject(storage, product.id, previousKey);
  }

  return lightSpecOfProduct(updated, product.fixtureType, product.category?.slug, currentRecessShapeOf(product.assets))!;
}

/**
 * Shared vendor + admin custom manufacturer IES delete handler.
 */
export async function deleteProductCustomIes(params: {
  prisma: Prisma.TransactionClient;
  storage: StorageService;
  product: {
    id: string;
    kind: string;
    fixtureType: string;
    category?: { slug: string } | null;
    assets?: readonly { isCurrent?: boolean; status?: string; recessShape?: string | null }[];
    lightSpec?: ProductLightSpec | null;
  };
}): Promise<ProductLightSpecResponse | null> {
  const { prisma, storage, product } = params;
  const existing = product.lightSpec;
  const recessShape = currentRecessShapeOf(product.assets);
  if (!existing?.customIesUrl) {
    return lightSpecOfProduct(existing, product.fixtureType, product.category?.slug, recessShape);
  }

  const previousKey = existing.customIesKey;
  let result: ProductLightSpec | null = null;

  if (isRowEmpty({ lightType: existing.lightType, profileId: existing.profileId, lumens: existing.lumens, cct: existing.cct, customIesUrl: null })) {
    await prisma.productLightSpec.delete({ where: { productId: product.id } });
    await prisma.$executeRaw`UPDATE products SET content_updated_at = CURRENT_TIMESTAMP, content_version = content_version + 1 WHERE id = ${product.id}`;
  } else {
    result = await prisma.productLightSpec.update({
      where: { productId: product.id },
      data: {
        customIesKey: null,
        customIesUrl: null,
        customIesFilename: null,
        customIesSha256: null,
        customIesSourceUrl: null,
        customIesLicenceTerms: null,
        customIesUploadedAt: null,
      },
    });
  }

  await deletePreviousIesObject(storage, product.id, previousKey);
  return lightSpecOfProduct(result, product.fixtureType, product.category?.slug, recessShape);
}
