/**
 * CV3-02a §5 — carcass feasibility. A configuration is feasible when its generator builds it without an issue for every
 * handle geometry (gola lowers the fronts, so both bar and gola are checked): door leaves 0.25–0.60 m (nominal pitch),
 * fronts and drawer fronts at least 0.10 m high, shelf clear pitch at least 0.12 m, appliance niches that fit. The admin
 * API checks every size × declared value combination of a revision at write time; `resolveConfig` checks one config at
 * runtime (rejection `infeasible`).
 */
import { type ConfigModuleType, type ConfigOptionDeclaration, type ConfigRevisionPayload, type PlacedItemConfig } from '@keyif/scene-schema';
import { type HandleStyle, type LineCarcass } from './constants';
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
  payload: Pick<ConfigRevisionPayload, 'slots'>,
  config: Pick<PlacedItemConfig, 'width' | 'height' | 'depth' | 'options'>,
  line: LineCarcass,
  { handle, inRun }: { handle: HandleStyle; inRun: boolean },
): CarcassInput {
  const firstSlotKind = payload.slots?.[0]?.kind;
  return {
    moduleType,
    ...(firstSlotKind ? { firstSlotKind } : {}),
    width: config.width,
    height: config.height,
    depth: config.depth,
    options: config.options,
    line,
    handle,
    inRun,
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

const sizesOf = (range: ConfigRevisionPayload['params']['width'], extra: number | undefined) =>
  [...new Set([range.min, ...(range.standard ?? []), range.max, ...(extra === undefined ? [] : [extra])])].sort((a, b) => a - b);

const valuesOf = (declared: ConfigOptionDeclaration): OptionValue[] =>
  'values' in declared ? [...declared.values] : [...new Set([declared.min, declared.max, ...(declared.default === undefined ? [] : [declared.default])])];

/**
 * §5 write-time check: every size (each axis: min, standard sizes, max, plus `include`, the product's default size) ×
 * every declared value of every well-known option (others at their default), for each handle geometry. Returns the
 * first infeasible combination (in that order), or null.
 */
export function carcassFeasibility(
  moduleType: ConfigModuleType,
  payload: ConfigRevisionPayload,
  line: LineCarcass,
  include?: { width: number; height: number; depth: number },
): CarcassInfeasible | null {
  const firstSlotKind = payload.slots?.[0]?.kind;
  const base: CarcassCheckInput = { moduleType, ...(firstSlotKind ? { firstSlotKind } : {}), width: 0, height: 0, depth: 0, options: {}, line };
  const widths = sizesOf(payload.params.width, include?.width);
  const heights = sizesOf(payload.params.height, include?.height);
  const depths = sizesOf(payload.params.depth, include?.depth);
  let combos: Record<string, OptionValue>[] = [{}];
  for (const [key, declared] of Object.entries(payload.options)) {
    const values = isWellKnownOption(key) ? valuesOf(declared) : declared.default === undefined ? [] : [declared.default];
    if (!values.length) continue;
    combos = combos.flatMap((combo) => values.map((value) => ({ ...combo, [key]: value })));
    if (combos.length > FEASIBILITY_COMBINATIONS_MAX) return { reason: 'too-many-combinations' };
  }
  if (widths.length * heights.length * depths.length * combos.length > FEASIBILITY_COMBINATIONS_MAX) return { reason: 'too-many-combinations' };
  for (const width of widths)
    for (const height of heights)
      for (const depth of depths)
        for (const options of combos)
          for (const handle of FEASIBILITY_HANDLE_STYLES) {
            const [issue] = carcassLayout({ ...base, width, height, depth, options, handle, inRun: false }).issues;
            if (!issue) continue;
            if (issue.reason === 'unsupported') return { reason: 'unsupported' };
            return { ...issue, combination: { width, height, depth, options, handle } };
          }
  return null;
}
