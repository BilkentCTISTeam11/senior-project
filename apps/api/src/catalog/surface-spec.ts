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
      .max(3),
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
export function assertSurfaceSpec(kind: string, spec: unknown, active = false): void {
  if (kind !== 'SURFACE') return;
  const result = surfaceSpecSchema.safeParse(spec);
  if (!result.success)
    throw new BadRequestException({
      code: 'SURFACE_SPEC_INVALID',
      field: result.error.issues[0]?.path[0] ?? 'surface',
      message: result.error.issues[0]?.message,
    });
  if (active && result.data.priceUnit === 'M2' && !result.data.colorMapUrl)
    throw new BadRequestException({
      code: 'SURFACE_SPEC_INVALID',
      field: 'colorMapUrl',
      message: 'Upload a colour map before publishing.',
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
  const {
    surface,
    opening,
    variants: _variants,
    bundleMembers: _members,
    isBundle: _bundle,
    ...fields
  } = dto;
  void _variants;
  void _members;
  void _bundle;
  const kind = dto.kind ?? product.kind;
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
  assertSurfaceSpec(
    kind,
    surface ? { ...product.surface, ...surface, ...clear } : product.surface,
    product.status === 'ACTIVE',
  );
  const specs: Pick<Prisma.ProductUpdateInput, 'surface' | 'opening'> = {
    surface:
      kind === 'SURFACE' && surface
        ? { upsert: { create: surface, update: { ...surface, ...clear } } }
        : kind === 'OBJECT' && product.surface
          ? { delete: true }
          : undefined,
    opening:
      (kind === 'SURFACE' || opening === null) && product.opening
        ? { delete: true }
        : opening
          ? { upsert: { create: opening, update: opening } }
          : undefined,
  };
  return { fields, specs };
}
