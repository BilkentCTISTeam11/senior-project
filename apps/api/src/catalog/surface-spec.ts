import {
  type Product,
  type ProductSurfaceSpec,
  type ProductOpeningSpec,
  type ProductParamSpec,
  type Prisma,
} from '../generated/prisma/client';
import { type CreateProductDto, type UpdateProductDto } from './dto/vendor-product.dto';
import { BadRequestException } from '@nestjs/common';
import { surfaceSpecProblem } from '@keyif/catalog-manifest/surface-spec';
import { assertParamSpec, paramSpecData } from './param-spec';

/** CV2-16b1a §3: the rules live in `@keyif/catalog-manifest/surface-spec` (shared with the importer); these are the same objects. */
export { surfaceSpecSchema, surfaceSpecProblem } from '@keyif/catalog-manifest/surface-spec';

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

/**
 * CV2-16d0a: the cross-field rules of an opening spec that a column CHECK cannot state (the first three also exist as CHECKs, so
 * the vendor gets a 400 with the field instead of a database error). `outer` is the product's frame-inclusive size.
 */
export function openingSpecProblem(
  spec: Pick<ProductOpeningSpec, 'openingType' | 'operation'> &
    Partial<Pick<ProductOpeningSpec, 'clearWidth' | 'clearHeight' | 'sillHeight' | 'slideDepth' | 'stackHint' | 'slideMode'>>,
  outer: { width: number; height: number },
): { field: string; reason: string } | null {
  if (spec.operation !== 'SLIDING' && spec.slideDepth != null) return { field: 'slideDepth', reason: 'SLIDING_ONLY' };
  if (spec.operation !== 'SLIDING' && spec.stackHint != null) return { field: 'stackHint', reason: 'SLIDING_ONLY' };
  // CV2-16g1b-1a-i: `slideMode` is importer-only (the vendor DTO has no such field), so it can only be the STORED value of a row an
  // update merges into; these keep a vendor edit of an importer row from hitting the CHECKs as a 500 (opening_spec_slide_mode_sliding_only,
  // opening_spec_surface_hole) and answer a 400 with the field instead.
  if (spec.slideMode != null && spec.operation !== 'SLIDING') return { field: 'operation', reason: 'SLIDE_MODE_SLIDING_ONLY' };
  if (spec.slideMode === 'SURFACE' && spec.clearWidth == null) return { field: 'clearWidth', reason: 'SURFACE_NEEDS_HOLE' };
  if (spec.slideMode === 'SURFACE' && spec.clearHeight == null) return { field: 'clearHeight', reason: 'SURFACE_NEEDS_HOLE' };
  if (spec.openingType === 'DOOR' && spec.sillHeight != null && spec.sillHeight !== 0)
    return { field: 'sillHeight', reason: 'DOOR_SILL_ZERO' };
  if (spec.clearWidth != null && spec.clearWidth > outer.width + 1e-9) return { field: 'clearWidth', reason: 'CLEAR_EXCEEDS_OUTER' };
  if (spec.clearHeight != null && spec.clearHeight > outer.height + 1e-9) return { field: 'clearHeight', reason: 'CLEAR_EXCEEDS_OUTER' };
  return null;
}

function assertOpeningSpec(spec: Parameters<typeof openingSpecProblem>[0], outer: { width: number; height: number }): void {
  const problem = openingSpecProblem(spec, outer);
  if (problem) throw new BadRequestException({ code: 'OPENING_SPEC_INVALID', ...problem });
}

export function assertProductSpecs(dto: CreateProductDto): void {
  assertSurfaceSpec(dto.kind ?? 'OBJECT', dto.surface);
  assertParamSpec(dto.kind ?? 'OBJECT', dto.isBundle ?? false, dto.paramSpec);
  if (dto.kind === 'SURFACE' && dto.isBundle)
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'isBundle' });
  if (dto.surface && dto.kind !== 'SURFACE')
    throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind' });
  if (dto.opening && (dto.kind === 'SURFACE' || dto.anchorType !== 'WALL'))
    throw new BadRequestException({ code: 'OPENING_SPEC_INVALID' });
  if (dto.opening) assertOpeningSpec(dto.opening, dto);
}

export function surfaceUpdateData(
  product: Product & { surface: ProductSurfaceSpec | null; opening: ProductOpeningSpec | null; paramSpec?: ProductParamSpec | null },
  dto: UpdateProductDto,
) {
  assertKindUnchanged(product, dto);
  const {
    surface,
    opening,
    // CV2-21 21a0: the curtain type is validated and written by the controller (it needs the category slug); only kept out of `fields`.
    curtain: _curtain,
    // S7-02 (Işık-2): lightSpec is validated and written by the controller; only kept out of `fields`.
    lightSpec: _lightSpec,
    paramSpec,
    variants: _variants,
    bundleMembers: _members,
    isBundle: _bundle,
    kind: _kind,
    ...fields
  } = dto;
  void _curtain;
  void _lightSpec;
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
  if (opening || (opening !== null && product.opening && (dto.width !== undefined || dto.height !== undefined))) {
    // The row as it will be stored: the stored spec with the patch laid over it (a null in the patch clears the column).
    // A DTO instance carries own keys set to `undefined` for every field the body omitted (class fields); they mean "unchanged", as
    // Prisma reads them, so they must not overwrite the stored values here.
    const patch = Object.fromEntries(Object.entries(opening ?? {}).filter(([, v]) => v !== undefined));
    const next = { ...(product.opening ?? {}), ...patch } as ProductOpeningSpec;
    if (next.openingType && next.operation)
      assertOpeningSpec(next, { width: dto.width ?? product.width, height: dto.height ?? product.height });
  }
  const clear =
    surface?.priceUnit === 'LITRE'
      ? { colorMapUrl: null, normalMapUrl: null, roughnessMapUrl: null }
      : { paintHex: null, coverageM2PerLitre: null };
  // CV2-18: paint has no waste or pack size. A LITRE update that itself names either value is refused (400, like create); the
  // values STORED from an earlier M2 spec are cleared when the unit switches (surface_spec_waste_pack_m2_only).
  const litre = surface?.priceUnit === 'LITRE';
  const clearWaste = litre ? { wastePct: null, packM2: null } : {};
  const nextSpec = surface ? { ...product.surface, ...surface, ...clear, ...clearWaste } : product.surface;
  assertSurfaceSpec(
    kind,
    litre ? { ...nextSpec, wastePct: surface?.wastePct ?? null, packM2: surface?.packM2 ?? null } : nextSpec,
    product.status === 'ACTIVE',
  );
  // CV2-16e0b: the same rules as create, judged on the bundle flag the product will have after this update.
  const nextParam = assertParamSpec(kind, dto.isBundle ?? product.isBundle, paramSpec, product.paramSpec?.kit);
  if (product.paramSpec && (dto.isBundle ?? product.isBundle))
    throw new BadRequestException({ code: 'PARAM_SPEC_INVALID', field: 'isBundle', message: 'A resizable listing cannot become a bundle.' });
  const specs: Pick<Prisma.ProductUpdateInput, 'surface' | 'opening' | 'paramSpec'> = {
    paramSpec: nextParam ? { upsert: { create: paramSpecData(nextParam), update: paramSpecData(nextParam) } } : undefined,
    // The kind never changes, so a spec is only ever created or updated here, never deleted (the database refuses it).
    surface:
      kind === 'SURFACE' && surface
        ? { upsert: { create: surface, update: { ...surface, ...clear, ...clearWaste } } }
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
