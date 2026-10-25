/** Deterministic conversion of processed metadata. Model and image bytes belong to inspect. */
import { z } from 'zod';
import {
  AXIS_MAPPING,
  byteCompare,
  DimensionsSchema,
  FIXTURE_KIND_CATEGORY,
  fixtureExclusion,
  GENERATOR_DEFAULTS_PROVENANCE,
  GENERATOR_OUTER_SIZE_PROVENANCE,
  validateFixtureSelection,
  MountSchema,
  SCALE_ABS_FLOOR_M,
  SCALE_TOLERANCE,
  ScaleEvidenceInputSchema,
  sha256,
  stableJson,
  type CategoryRoles,
  type Dimensions,
} from '@keyif/catalog-manifest';
import { Descriptor, type InspectionDescriptor } from './descriptor.js';
import {
  aboStatus,
  assertSafeMetadata,
  assertSafeSourceUrl,
  FileToken,
  manifestRows,
} from './descriptor-input.js';
import {
  ABO_PHOTO_LICENCE,
  aboProvenance,
  fixtureProvenance,
  RENDER_LICENCE,
  samProvenance,
  type HandoffAttestations,
} from './descriptor-provenance.js';

export const AboManifestRow = z
  .object({
    id: FileToken,
    status: z.string(),
    images: z.array(z.object({ file: FileToken, sourceId: z.string().optional() })).default([]),
    error: z.string().optional(),
  })
  .passthrough();
export const SamManifestRow = z
  .object({
    name: FileToken,
    dims_m: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
    target_m: z
      .union([
        z.number().positive().finite(),
        z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
        DimensionsSchema,
      ])
      .optional(),
    mount: MountSchema,
  })
  .passthrough();

export function overlayRows<T extends { name: string }>(...layers: T[][]): T[] {
  const effective = new Map<string, T>();
  for (const layer of layers) for (const row of layer) effective.set(row.name, row);
  return [...effective.values()].sort((a, b) => byteCompare(a.name, b.name));
}

const dimensions = ([width, depth, height]: [number, number, number]): Dimensions => ({
  width,
  depth,
  height,
});
export function convertAbo(
  bytes: Uint8Array,
  mappedBytes: Uint8Array,
  mobileExists: (path: string) => boolean,
  handoff: HandoffAttestations,
): InspectionDescriptor[] {
  const { modelProvenance, front } = aboProvenance(handoff);
  const rows = manifestRows(bytes, AboManifestRow, (row) => row.id);
  const mapped = z
    .array(
      z.object({
        id: FileToken,
        ext: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
      }),
    )
    .parse(JSON.parse(Buffer.from(mappedBytes).toString('utf8')));
  const byId = new Map<string, (typeof mapped)[number]>();
  for (const row of mapped) {
    if (byId.has(row.id)) throw new Error('duplicate_mapped_identity');
    byId.set(row.id, row);
  }
  return rows.map((row) => {
    const source = byId.get(row.id);
    if (!source) throw new Error('unknown_mapped_identity');
    const [width, height, depth] = source.ext;
    const values = { width, depth, height };
    const mobile = `abo/mobile/${row.id}.glb`;
    return Descriptor.parse({
      source: 'abo',
      modelId: row.id,
      status: aboStatus(row.status, row.error),
      metadata: {
        dimensions: values,
        axisMapping: AXIS_MAPPING,
        scaleBasis: {
          kind: 'source_model_extent',
          values,
          axisOrder: AXIS_MAPPING,
          evidenceSha256: sha256(mappedBytes),
        },
        modelProvenance,
      },
      primary: { path: `abo/glb/${row.id}.glb`, front },
      mobile: { path: mobileExists(mobile) ? mobile : `abo/missing-mobile/${row.id}.glb`, front },
      images: row.images.map((image) => ({
        path: `abo/img/${image.file}`,
        role: 'catalogue_photo',
        licence: ABO_PHOTO_LICENCE,
      })),
    });
  });
}

export function convertSam(
  baseBytes: Uint8Array,
  fixBytes: Uint8Array,
  sources: unknown,
  nominalBytes: Uint8Array,
  roles: CategoryRoles,
  handoff: HandoffAttestations,
): InspectionDescriptor[] {
  const read = (bytes: Uint8Array) => manifestRows(bytes, SamManifestRow, (row) => row.name);
  const rows = overlayRows(read(baseBytes), read(fixBytes));
  const sourceRows = z
    .array(
      z.object({
        name: FileToken,
        category: z.string(),
        status: z.string(),
        photo: z.url({ protocol: /^https?$/ }),
        licence: z.string(),
        author: z.string(),
        note: z.string().optional(),
        generator: z.string(),
      }),
    )
    .parse(sources);
  const sourceIndex = new Map<string, (typeof sourceRows)[number]>();
  for (const row of sourceRows) {
    if (sourceIndex.has(row.name)) throw new Error('duplicate_sam_source_identity');
    sourceIndex.set(row.name, row);
  }
  const nominal = ScaleEvidenceInputSchema.parse(
    JSON.parse(Buffer.from(nominalBytes).toString('utf8')),
  );
  if (nominal.kind !== 'approved_nominal') throw new Error('scale_evidence_kind_mismatch');
  const nominalIndex = new Map(
    nominal.records
      .filter((row) => row.source === 'renoda-sam3d')
      .map((row) => [row.modelId, row.values]),
  );
  return rows.map((row) => {
    const source = sourceIndex.get(row.name);
    if (source)
      assertSafeMetadata({
        licence: source.licence,
        author: source.author,
        note: source.note,
        generator: source.generator,
      });
    if (source) assertSafeSourceUrl(source.photo);
    const provenance = source ? samProvenance(handoff, source) : undefined;
    const rule =
      source && Object.hasOwn(roles, source.category) ? roles[source.category] : undefined;
    const mount = rule && !rule.mounts.includes(row.mount) ? rule.defaultMount : row.mount;
    const values = nominalIndex.get(row.name);
    return Descriptor.parse({
      source: 'renoda-sam3d',
      modelId: row.name,
      status: source?.status === 'ok' || source?.status === 'review' ? source.status : 'unknown',
      metadata: {
        mount,
        dimensions: dimensions(row.dims_m),
        axisMapping: AXIS_MAPPING,
        sourceMetadata: {
          ...(row.target_m === undefined ? {} : { targetM: row.target_m }),
          mount: row.mount,
        },
        ...(values
          ? {
              scaleBasis: {
                kind: 'approved_nominal',
                values,
                axisOrder: AXIS_MAPPING,
                evidenceSha256: sha256(nominalBytes),
              },
            }
          : {}),
        ...(source
          ? {
              sourcePhotos: [
                {
                  sourceUrl: source.photo,
                  licenceId: source.licence,
                  author: source.author,
                  ...(source.note ? { changes: source.note } : {}),
                },
              ],
            }
          : {}),
        ...(provenance ? { modelProvenance: provenance.modelProvenance } : {}),
      },
      primary: {
        path: `sam3d/out/${row.name}.glb`,
        ...(provenance ? { front: provenance.front } : {}),
      },
      mobile: { derivation: 'worker' },
      images: [
        {
          path: `sam3d/out/${row.name}-studio.png`,
          role: 'studio_render',
          licence: RENDER_LICENCE,
        },
      ],
    });
  });
}

export const descriptorJsonl = (rows: InspectionDescriptor[]): string =>
  rows.map((row) => JSON.stringify(JSON.parse(stableJson(row)))).join('\n') +
  (rows.length ? '\n' : '');

export const FixtureManifestRow = z
  .object({
    name: FileToken,
    kind: z.string(),
    params: z.record(z.string(), z.json()),
    dims_m: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
    mount: z.enum(['floor', 'wall', 'ceiling', 'surface', 'opening']),
    licence: z.string(),
  })
  .passthrough();
const SIZE_PARAMS = {
  width: { metres: 'width', millimetres: ['width_mm', 'length_mm', 'w_mm'] },
  depth: { metres: 'depth', millimetres: ['depth_mm', 'd_mm'] },
  height: { metres: 'height', millimetres: ['height_mm', 'h_mm'] },
} as const;
const KNOWN_SIZE_PARAMS = new Set<string>(
  Object.values(SIZE_PARAMS).flatMap((axis) => [axis.metres, ...axis.millimetres]),
);
/** Keys that look like a size but are not in the reviewed mapping stop conversion. */
const SIZE_LIKE_PARAM =
  /(?:^|_)(?:w|d|h|width|depth|height|length|size)(?:_(?:mm|cm|m))?$|_(?:mm|cm|m)$/;
/** Reviewed range hood styles; any other style stops conversion. */
const RANGE_HOOD_STYLE_MOUNT: Readonly<Record<string, 'wall' | 'ceiling'>> = Object.freeze({
  island: 'ceiling',
  chimney: 'wall',
  slim: 'wall',
  wall: 'wall',
});
/** Kinds whose width parameter is the panel body; the outer width (with fittings) is `dims_m`. */
const BODY_WIDTH_KINDS = new Set(['panel_radiator', 'towel_radiator']);
/**
 * CV2-05a3 §5: each axis comes from the generator parameters (metres, or explicit mm fields).
 * An axis without a size parameter uses gen_fixture.py's fixed nominal size as declared in the
 * processed manifest (`dims_m`) and is recorded with the "gen_fixture.py defaults" provenance.
 * Measured model bounds are never used here.
 */
export function generatorDimensions(
  params: Record<string, unknown>,
  declared: Dimensions,
  kind?: string,
): {
  values: Dimensions;
  defaultedAxes: (keyof Dimensions)[];
  outerSizeAxes: (keyof Dimensions)[];
} {
  for (const key of Object.keys(params))
    if (!KNOWN_SIZE_PARAMS.has(key) && SIZE_LIKE_PARAM.test(key))
      throw new Error('unknown_generator_size_param');
  const values = { ...declared };
  const defaultedAxes: (keyof Dimensions)[] = [];
  const outerSizeAxes: (keyof Dimensions)[] = [];
  for (const axis of ['width', 'depth', 'height'] as const) {
    const { metres, millimetres } = SIZE_PARAMS[axis];
    const supplied = [params[metres], ...millimetres.map((key) => params[key])]
      .map((value, index) => {
        if (value === undefined) return undefined;
        // Numbers or plain decimal strings only; booleans, signs, exponents and units are rejected.
        if (
          !(typeof value === 'number' && Number.isFinite(value)) &&
          !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))
        )
          throw new Error('invalid_generator_dimensions');
        return Number(value) / (index === 0 ? 1 : 1000);
      })
      .filter((value): value is number => value !== undefined);
    if (
      supplied.some((value) => !Number.isFinite(value) || value <= 0 || value > 10) ||
      new Set(supplied).size > 1
    )
      throw new Error('invalid_generator_dimensions');
    if (!supplied.length) defaultedAxes.push(axis);
    // Orchestrator decision 2026-10-25: radiator length/width params describe the panel body. The
    // body stays a constraint: it may not exceed the declared outer width beyond the scale tolerance.
    else if (axis === 'width' && kind !== undefined && BODY_WIDTH_KINDS.has(kind)) {
      const outer = declared.width;
      if (supplied[0]! > outer + Math.max(SCALE_TOLERANCE * outer, SCALE_ABS_FLOOR_M) + 1e-12)
        throw new Error('radiator_body_exceeds_outer');
      outerSizeAxes.push(axis);
    } else values[axis] = supplied[0]!;
  }
  return { values, defaultedAxes, outerSizeAxes };
}

export function convertFixtures(
  baseBytes: Uint8Array,
  fixBytes: Uint8Array,
  fix2Bytes: Uint8Array,
  roles: CategoryRoles,
  handoff: HandoffAttestations,
) {
  const read = (bytes: Uint8Array, directory: string) =>
    manifestRows(bytes, FixtureManifestRow, (row) => row.name).map((row) => ({
      ...row,
      directory,
    }));
  const base = read(baseBytes, 'out');
  const fixes = overlayRows(read(fixBytes, 'out'), read(fix2Bytes, 'out-fix2'));
  const effective = overlayRows(base, fixes);
  for (const row of [...base, ...fixes])
    if (!Object.hasOwn(FIXTURE_KIND_CATEGORY, row.kind)) throw new Error('unknown_fixture_kind');
  validateFixtureSelection(effective, { requireObservedSet: true });
  const normalize = (row: (typeof effective)[number]) => {
    assertSafeMetadata(row.params);
    fixtureProvenance(handoff, row.licence);
    const category = FIXTURE_KIND_CATEGORY[row.kind]!;
    const rule = roles[category];
    if (!rule) throw new Error('fixture_role_missing');
    let mount: z.infer<typeof MountSchema>;
    switch (row.kind) {
      case 'door':
      case 'window':
        if (row.mount !== 'opening' || rule.role !== 'opening')
          throw new Error('fixture_opening_role_mismatch');
        mount = 'wall';
        break;
      case 'shower':
      case 'oven':
        mount = 'floor';
        break;
      case 'range_hood': {
        const style = String(row.params.style);
        if (!Object.hasOwn(RANGE_HOOD_STYLE_MOUNT, style)) throw new Error('unknown_fixture_style');
        mount = RANGE_HOOD_STYLE_MOUNT[style]!;
        break;
      }
      case 'hob':
        mount = rule.mounts.includes(row.mount as z.infer<typeof MountSchema>)
          ? (row.mount as z.infer<typeof MountSchema>)
          : rule.defaultMount;
        break;
      case 'kitchen_unit':
        if (!['base', 'tall', 'wall'].includes(String(row.params.style)))
          throw new Error('unknown_fixture_style');
        mount = row.params.style === 'wall' ? 'wall' : 'floor';
        break;
      case 'panel_radiator':
      case 'towel_radiator':
      case 'combi_boiler':
      case 'water_heater':
        mount = 'wall';
        break;
      default:
        throw new Error('unknown_fixture_kind');
    }
    const exclusion = fixtureExclusion(row.kind, row.name);
    // The named island hood keeps its reviewed ceiling mount so it is reported, just not selected;
    // no other fixture may resolve to ceiling (no attested ceiling origin convention).
    if ((exclusion === 'ceiling_origin_unattested') !== (mount === 'ceiling'))
      throw new Error('fixture_selection_mismatch');
    return {
      name: row.name,
      kind: row.kind,
      category,
      mount,
      ...(exclusion ? { exclusion } : {}),
      params: row.params,
      declaredDimensions: dimensions(row.dims_m),
      originalMount: row.mount,
      licence: row.licence,
      directory: row.directory,
    };
  };
  const normalized = effective.map(normalize);
  const evidence = ScaleEvidenceInputSchema.parse({
    schemaVersion: 1,
    kind: 'generator_params',
    provenance: `gen_fixture.py parameters; axes without a size parameter use ${GENERATOR_DEFAULTS_PROVENANCE} (declared dims_m); radiator widths use ${GENERATOR_OUTER_SIZE_PROVENANCE} (declared dims_m)`,
    records: normalized.map((row) => {
      const { values, defaultedAxes, outerSizeAxes } = generatorDimensions(
        row.params,
        row.declaredDimensions,
        row.kind,
      );
      const defaults = [
        ...(defaultedAxes.length
          ? [{ provenance: GENERATOR_DEFAULTS_PROVENANCE, axes: defaultedAxes }]
          : []),
        ...(outerSizeAxes.length
          ? [{ provenance: GENERATOR_OUTER_SIZE_PROVENANCE, axes: outerSizeAxes }]
          : []),
      ];
      return {
        source: 'renoda-fixture',
        modelId: row.name,
        values,
        params: row.params,
        declaredDimensions: row.declaredDimensions,
        ...(defaults.length ? { defaults } : {}),
      };
    }),
  });
  const evidenceContent = stableJson(evidence);
  const evidenceIndex = new Map(evidence.records.map((row) => [row.modelId, row.values]));
  const declaredAxes = new Map(
    evidence.records.map((row) => {
      const axes = new Set(row.defaults?.flatMap((group) => group.axes) ?? []);
      return [
        row.modelId,
        (['width', 'depth', 'height'] as const).filter((axis) => axes.has(axis)),
      ];
    }),
  );
  const descriptors = normalized.map((row) => {
    const values = evidenceIndex.get(row.name);
    const { modelProvenance, front } = fixtureProvenance(handoff, row.licence);
    return Descriptor.parse({
      source: 'renoda-fixture',
      modelId: row.name,
      status: 'ok',
      metadata: {
        mount: row.mount,
        dimensions: row.declaredDimensions,
        axisMapping: AXIS_MAPPING,
        sourceMetadata: {
          mount: row.originalMount,
          fixtureKind: row.kind,
          ...(row.exclusion ? { fixtureExclusion: row.exclusion } : {}),
          ...(declaredAxes.get(row.name)!.length
            ? { scaleDeclaredAxes: declaredAxes.get(row.name) }
            : {}),
        },
        ...(values
          ? {
              scaleBasis: {
                kind: 'generator_params',
                values,
                axisOrder: AXIS_MAPPING,
                evidenceSha256: sha256(evidenceContent),
              },
            }
          : {}),
        modelProvenance,
      },
      primary: { path: `fixtures/${row.directory}/${row.name}.glb`, front },
      mobile: { derivation: 'worker' },
      images: ['studio', 'room'].map((role) => ({
        path: `fixtures/${row.directory}/${row.name}-${role}.png`,
        role: `${role}_render`,
        licence: RENDER_LICENCE,
      })),
    });
  });
  const baseNames = new Set(base.map((row) => row.name));
  return {
    descriptors,
    evidenceContent,
    sources: [...base.map(normalize), ...normalized.filter((row) => !baseNames.has(row.name))].sort(
      (a, b) => byteCompare(a.name, b.name),
    ),
    fixes: fixes.filter((row) => baseNames.has(row.name)).map(normalize),
    generatorDefaultRecords: evidence.records.filter((row) =>
      row.defaults?.some((group) => group.provenance === GENERATOR_DEFAULTS_PROVENANCE),
    ).length,
    generatorOuterSizeRecords: evidence.records.filter((row) =>
      row.defaults?.some((group) => group.provenance === GENERATOR_OUTER_SIZE_PROVENANCE),
    ).length,
  };
}
