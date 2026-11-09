import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import { repeatMinExceedsSlices, ParamKitSchema, ProductParamSpecSchema, ProductParamSpecWriteSchema, type ProductParamSpec, type ProductParamSpecWrite } from '@keyif/scene-schema';
import type { Prisma, ProductParamSpec as ParamSpecRow } from '../generated/prisma/client';

/**
 * CV2-16e0b: validate the vendor-sent `paramSpec` against the one shared contract (`ProductParamSpecWriteSchema`), and only for
 * a plain OBJECT listing (a SURFACE has no stretch; a bundle has no model of its own). 400 `PARAM_SPEC_INVALID` with the zod issues.
 */
export function assertParamSpec(kind: string, isBundle: boolean, spec: unknown, storedKit?: unknown): ProductParamSpecWrite | undefined {
  if (spec === undefined) return undefined;
  if (kind !== 'OBJECT' || isBundle)
    throw new BadRequestException({ code: 'PARAM_SPEC_INVALID', field: kind !== 'OBJECT' ? 'kind' : 'isBundle', message: 'Only a single OBJECT listing can be resizable.' });
  const parsed = ProductParamSpecWriteSchema.safeParse(spec);
  if (!parsed.success)
    throw new BadRequestException({
      code: 'PARAM_SPEC_INVALID',
      message: 'The resize settings are not valid.',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  // The kit is the worker's; with the stored one known, a REPEAT minimum that needs more slices than the cap is refused.
  const kit = ParamKitSchema.safeParse(storedKit);
  const axis = parsed.data.axes[0];
  if (kit.success && axis && repeatMinExceedsSlices(axis, kit.data, parsed.data.maxSlices))
    throw new BadRequestException({
      code: 'PARAM_SPEC_INVALID',
      message: 'The resize settings are not valid.',
      issues: [{ path: 'maxSlices', message: 'maxSlices is below the slices the minimum length needs' }],
    });
  return parsed.data;
}

/** The columns a vendor controls (`kit` is the worker's, `revision` the database's). */
export function paramSpecData(spec: ProductParamSpecWrite): Omit<Prisma.ProductParamSpecUncheckedCreateInput, 'productId' | 'kit' | 'revision'> {
  return {
    axes: spec.axes,
    openEnabled: spec.openEnabled,
    priceUnit: spec.priceUnit,
    basePrice: spec.basePrice,
    minBillable: spec.minBillable,
    maxSlices: spec.maxSlices,
    hostKinds: spec.hostKinds,
  };
}

/**
 * The API shape of a stored row (`paramSpec` on product payloads): decimals as numbers, the json columns parsed through the
 * shared schema. A row that no longer parses (should be impossible: CHECKs mirror it) is hidden rather than served half-valid.
 */
export function paramSpecOf(row: ParamSpecRow | null | undefined): ProductParamSpec | null {
  if (!row) return null;
  const parsed = ProductParamSpecSchema.safeParse({
    axes: row.axes,
    openEnabled: row.openEnabled,
    priceUnit: row.priceUnit,
    basePrice: Number(row.basePrice),
    minBillable: row.minBillable,
    maxSlices: row.maxSlices,
    hostKinds: row.hostKinds,
    kit: row.kit ?? null,
    revision: row.revision,
  });
  return parsed.success ? parsed.data : null;
}

/** 422 `FEATURE_DISABLED` for a resize-settings write while `ITEM_PARAMS_ENABLED` is off (reads are never gated). */
export function assertParamsWritable(enabled: boolean, spec: unknown): void {
  if (spec === undefined || enabled) return;
  throw new UnprocessableEntityException({
    code: 'FEATURE_DISABLED',
    message: 'Resizable products are not available yet.',
    details: { feature: 'item-params-v1', flag: 'ITEM_PARAMS_ENABLED' },
  });
}
