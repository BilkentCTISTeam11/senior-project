import {
  type Product,
  type ProductSurfaceSpec,
  type ProductOpeningSpec,
  type Prisma,
} from '../generated/prisma/client';
import { type CreateProductDto, type UpdateProductDto } from './dto/vendor-product.dto';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export const surfaceSpecSchema = z
  .object({
    targets: z
      .array(z.enum(['FLOOR', 'WALL', 'CEILING']))
      .min(1)
      .max(3)
      // surface_spec_targets_valid refuses duplicates in the database; answer 400 with the field instead of a 500.
      .refine((targets) => new Set(targets).size === targets.length, { message: 'Targets must be unique.' }),
    priceUnit: z.enum(['M2', 'LITRE']),
    repeatWidth: z.number().finite().min(0.05).max(5),
    repeatHeight: z.number().finite().min(0.05).max(5),
    colorMapUrl: z.string().nullable().optional(),
    normalMapUrl: z.string().nullable().optional(),
    roughnessMapUrl: z.string().nullable().optional(),
    paintHex: z
      .string()
      .regex(/^#[\da-f]{6}$/i)
      .nullable()
      .optional(),
    paintCode: z.string().max(40).nullable().optional(),
    coverageM2PerLitre: z.number().finite().min(1).max(30).nullable().optional(),
    coats: z.number().int().min(1).max(3).default(2),
  })
  .superRefine((s, ctx) => {
    if (s.priceUnit === 'LITRE') {
      if (!s.paintHex)
        ctx.addIssue({ code: 'custom', path: ['paintHex'], message: 'Paint colour is required.' });
      if (!s.coverageM2PerLitre)
        ctx.addIssue({
          code: 'custom',
          path: ['coverageM2PerLitre'],
          message: 'Coverage is required.',
        });
      for (const key of ['colorMapUrl', 'normalMapUrl', 'roughnessMapUrl'] as const)
        if (s[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'Paint cannot have textures.' });
    }
  });
/** The first problem of a surface spec (null = fine). `active`: an M2 finish also needs its colour map to be published. */
export function surfaceSpecProblem(spec: unknown, active = false): { field: string; message: string } | null {
  const result = surfaceSpecSchema.safeParse(spec);
  if (!result.success)
    return {
      field: String(result.error.issues[0]?.path[0] ?? 'surface'),
      message: result.error.issues[0]?.message ?? 'Invalid surface spec.',
    };
  if (active && result.data.priceUnit === 'M2' && !result.data.colorMapUrl)
    return { field: 'colorMapUrl', message: 'Upload a colour map before publishing.' };
  return null;
}

export function assertSurfaceSpec(kind: string, spec: unknown, active = false): void {
  if (kind !== 'SURFACE') return;
  const problem = surfaceSpecProblem(spec, active);
  if (problem) throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', ...problem });
}

/**
 * D6 (CV2-03r): a product's kind is its identity and is fixed at creation (products_kind_immutable in the database).
 * An update that names another kind is answered 400 here, before anything is written; naming the same kind is a no-op.
 */
export function assertKindUnchanged(product: Pick<Product, 'kind'>, dto: Pick<UpdateProductDto, 'kind'>): void {
  if (dto.kind !== undefined && dto.kind !== product.kind)
    throw new BadRequestException({
      code: 'PRODUCT_KIND_IMMUTABLE',
      field: 'kind',
      message: 'A product keeps the kind it was created with. Create a new product instead.',
    });
}

export function assertProductSpecs(dto: CreateProductDto): void {
  assertSurfaceSpec(dto.kind ?? 'OBJECT', dto.surface);
  if (dto.kind === 'SURFACE' && dto.isBundle)
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'isBundle' });
  if (dto.surface && dto.kind !== 'SURFACE')
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind' });
  if (dto.opening && (dto.kind === 'SURFACE' || dto.anchorType !== 'WALL'))
    throw new BadRequestException({ code: 'OPENING_SPEC_INVALID' });
}

export function surfaceUpdateData(
  product: Product & { surface: ProductSurfaceSpec | null; opening: ProductOpeningSpec | null },
  dto: UpdateProductDto,
) {
  assertKindUnchanged(product, dto);
  const {
    surface,
    opening,
    variants: _variants,
    bundleMembers: _members,
    isBundle: _bundle,
    kind: _kind,
    ...fields
  } = dto;
  void _variants;
  void _members;
  void _bundle;
  void _kind;
  const kind = product.kind;
  if (surface && kind !== 'SURFACE')
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind' });
  if (kind === 'SURFACE' && (dto.isBundle ?? product.isBundle))
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'isBundle' });
  if (
    (opening || (kind === 'OBJECT' && product.opening && opening !== null)) &&
    (kind !== 'OBJECT' || (dto.anchorType ?? product.anchorType) !== 'WALL')
  )
    throw new BadRequestException({ code: 'OPENING_SPEC_INVALID' });
  const clear =
    surface?.priceUnit === 'LITRE'
      ? { colorMapUrl: null, normalMapUrl: null, roughnessMapUrl: null }
      : { paintHex: null, coverageM2PerLitre: null };
  const nextSpec = surface ? { ...product.surface, ...surface, ...clear } : product.surface;
  assertSurfaceSpec(kind, nextSpec, product.status === 'ACTIVE');
  const specs: Pick<Prisma.ProductUpdateInput, 'surface' | 'opening'> = {
    // The kind never changes, so a spec is only ever created or updated here, never deleted (the database refuses it).
    surface:
      kind === 'SURFACE' && surface
        ? { upsert: { create: surface, update: { ...surface, ...clear } } }
        : undefined,
    opening:
      opening === null && product.opening
        ? { delete: true }
        : opening
          ? { upsert: { create: opening, update: opening } }
          : undefined,
  };
  return { fields, specs, nextSpec };
}
