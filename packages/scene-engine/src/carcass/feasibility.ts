/**
 * CV3-02a §5 — carcass feasibility. A configuration is feasible when its generator builds it without an issue for every
 * handle geometry (gola lowers the fronts, so both bar and gola are checked): door leaves 0.25–0.60 m (nominal pitch),
 * fronts and drawer fronts at least 0.10 m high, shelf clear pitch at least 0.12 m, appliance niches that fit. The admin
 * API checks every size × declared value combination of a revision at write time; `resolveConfig` checks one config at
 * runtime (rejection `infeasible`).
 */
import { isStorageModuleType, type ConfigModuleType, type ConfigOptionDeclaration, type ConfigRevisionPayload, type ConfigRevisionPayloadAny, type PlacedItemConfig } from '@keyif/scene-schema';
import { type HandleStyle, type LineCarcass } from './constants';
import { resolveStorageInteriorOf } from '../storage/resolve';
import { type ResolvedInterior } from '../storage/interior';
import { isWellKnownOption } from './options';
import { carcassLayout, type CarcassInput, type CarcassIssue, type CarcassIssueReason } from './parts';

type OptionValue = string | number | boolean;

/** Handle geometries whose fronts differ (a knob lays out like a bar). */
export const FEASIBILITY_HANDLE_STYLES: readonly HandleStyle[] = ['bar', 'gola'];
/** At most this many size × option combinations are checked per revision; more is refused. */
export const FEASIBILITY_COMBINATIONS_MAX = 20_000;

/** The geometry inputs of one configuration (the handle style and run membership are checked for all values). */
export type CarcassCheckInput = Omit<CarcassInput, 'handle' | 'inRun'>;

/** The issues of one configuration over every handle geometry (empty = feasible). */
export function carcassConfigIssues(input: CarcassCheckInput): CarcassIssue[] {
  const issues: CarcassIssue[] = [];
  for (const handle of FEASIBILITY_HANDLE_STYLES)
    for (const issue of carcassLayout({ ...input, handle, inRun: false }).issues)
      if (!issues.some((i) => i.reason === issue.reason && i.part === issue.part)) issues.push(issue);
  return issues;
}

/** The generator input of a placed config against its revision and line. */
export function carcassInputOf(
  moduleType: ConfigModuleType,
  payload: Pick<ConfigRevisionPayload, 'slots'> & Partial<Pick<ConfigRevisionPayload, 'finishKinds'>>,
  config: Pick<PlacedItemConfig, 'width' | 'height' | 'depth' | 'options'>,
  line: LineCarcass,
  { handle, inRun, interior }: { handle: HandleStyle; inRun: boolean; interior?: ResolvedInterior },
): CarcassInput {
  const firstSlotKind = payload.slots?.[0]?.kind;
  return {
    moduleType,
    ...(firstSlotKind ? { firstSlotKind } : {}),
    // D13/R12: an end panel whose revision offers the front finish is drawn in it (rev 1 keeps the carcass).
    ...((moduleType === 'END_PANEL' || moduleType === 'STORAGE_END_PANEL') && payload.finishKinds?.includes('frontFinish') ? { frontPanel: true } : {}),
    width: config.width,
    height: config.height,
    depth: config.depth,
    options: config.options,
    line,
    handle,
    inRun,
    ...(interior ? { interior } : {}),
  };
}

export interface CarcassCombination {
  width: number;
  height: number;
  depth: number;
  options: Record<string, OptionValue>;
  handle: HandleStyle;
}

export interface CarcassInfeasible {
  reason: CarcassIssueReason | 'too-many-combinations';
  part?: string;
  /** The first combination that failed (absent for `unsupported` and `too-many-combinations`). */
  combination?: CarcassCombination;
}

type Range = ConfigRevisionPayload['params']['width'];

/** Min, standard sizes, max and `extra` (the product's default size). */
const standardSizesOf = (range: Range, extra: number | undefined) =>
  [...new Set([range.min, ...(range.standard ?? []), range.max, ...(extra === undefined ? [] : [extra])])].sort((a, b) => a - b);

/** Every size a config may take on this axis (each on-step value plus the standard sizes), or null when over `limit`. */
function onStepSizesOf(range: Range, extra: number | undefined, limit: number): number[] | null {
  if (!range.step || range.step <= 0) return standardSizesOf(range, extra);
  const count = Math.floor((range.max - range.min) / range.step + 1e-6) + 1;
  if (count > limit) return null;
  const steps = Array.from({ length: count }, (_, k) => Math.round((range.min + k * range.step!) * 1e9) / 1e9);
  return [...new Set([...steps, ...standardSizesOf(range, extra)])].sort((a, b) => a - b);
}

const defaultsOf = (payload: ConfigRevisionPayloadAny): Record<string, OptionValue> =>
  Object.fromEntries(Object.entries(payload.options).flatMap(([key, declared]) => (declared.default !== undefined ? [[key, declared.default]] : [])));

const valuesOf = (declared: ConfigOptionDeclaration): OptionValue[] =>
  'values' in declared ? [...declared.values] : [...new Set([declared.min, declared.max, ...(declared.default === undefined ? [] : [declared.default])])];

/**
 * §5 write-time check: every size a config may take (each axis: every on-step value, the standard sizes, min, max and
 * `include`, the product's default size; review 10) × every declared value of every well-known option (others at their
 * default), for each handle geometry. Over `FEASIBILITY_COMBINATIONS_MAX` it falls back to min, standard sizes and max per
 * axis, and refuses when even that is too many. Returns the first infeasible combination (in that order), or null.
 */
export function carcassFeasibility(
  moduleType: ConfigModuleType,
  payload: ConfigRevisionPayloadAny,
  line: LineCarcass,
  include?: { width: number; height: number; depth: number },
): CarcassInfeasible | null {
  const firstSlotKind = payload.slots?.[0]?.kind;
  const base: CarcassCheckInput = { moduleType, ...(firstSlotKind ? { firstSlotKind } : {}), width: 0, height: 0, depth: 0, options: {}, line };
  let combos: Record<string, OptionValue>[] = [{}];
  for (const [key, declared] of Object.entries(payload.options)) {
    const values = isWellKnownOption(key) ? valuesOf(declared) : declared.default === undefined ? [] : [declared.default];
    if (!values.length) continue;
    combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: value })));
    if (combos.length > FEASIBILITY_COMBINATIONS_MAX) return { reason: 'too-many-combinations' };
  }
  const { width, height, depth } = payload.params;
  const limit = FEASIBILITY_COMBINATIONS_MAX;
  const onStep = [onStepSizesOf(width, include?.width, limit), onStepSizesOf(height, include?.height, limit), onStepSizesOf(depth, include?.depth, limit)];
  const fits = (axes: (number[] | null)[]) => axes.every(Boolean) && axes.reduce((n, a) => n * a!.length, combos.length) <= limit;
  const [widths, heights, depths] = fits(onStep)
    ? (onStep as number[][])
    : [standardSizesOf(width, include?.width), standardSizesOf(height, include?.height), standardSizesOf(depth, include?.depth)];
  if (widths!.length * heights!.length * depths!.length * combos.length > limit) return { reason: 'too-many-combinations' };
  for (const w of widths!)
    for (const h of heights!)
      for (const d of depths!)
        for (const options of combos)
          for (const handle of FEASIBILITY_HANDLE_STYLES) {
            // CV3-09: a storage module is drawn from its interior at this size (the revision default), resolved like `resolveConfig`.
            let interior: ResolvedInterior | undefined;
            if (isStorageModuleType(moduleType)) {
              const resolved = resolveStorageInteriorOf(payload, moduleType, line, { width: w, height: h, depth: d, options: { ...defaultsOf(payload), ...options } });
              if (!resolved.ok) {
                const [first] = resolved.issues;
                return { ...first!, combination: { width: w, height: h, depth: d, options, handle } };
              }
              interior = resolved.interior;
            }
            const [issue] = carcassLayout({ ...base, width: w, height: h, depth: d, options, handle, inRun: false, ...(interior ? { interior } : {}) }).issues;
            if (!issue) continue;
            if (issue.reason === 'unsupported' || issue.reason === 'carcass-defaults') return { reason: issue.reason };
            return { ...issue, combination: { width: w, height: h, depth: d, options, handle } };
          }
  return null;
}
