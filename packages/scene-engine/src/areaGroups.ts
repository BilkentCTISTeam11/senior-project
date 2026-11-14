import { PRESET_MAX_BYTES, PRESET_MAX_PARAMS } from './areaLimits';

/** LV-8a §7: display-only group fields. */
export const GROUP_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const PRESET_KIND_PATTERN = /^[A-Z][A-Z0-9_]{0,23}$/;

interface GroupedArea {
  id: string;
  groupId?: string;
  preset?: { kind: string; params: Record<string, unknown> };
}

export interface AreaGroupIssue {
  code: 'AREA_GROUP_INVALID';
  message: string;
  areaId: string;
}

const isVec2 = (v: unknown): boolean =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/**
 * `groupId` / `preset` are display-only (never geometry). Checks: `groupId` matches `[A-Za-z0-9_-]{1,40}`; `preset`
 * needs a `groupId`; one preset per group; `kind` matches `/^[A-Z][A-Z0-9_]{0,23}$/`; at most 16 params, each a finite
 * number, a string or a point; at most 1 KB of JSON. An unknown (newer) kind is fine as long as it matches the pattern.
 */
export function validateAreaGroups(areas: readonly GroupedArea[]): AreaGroupIssue[] {
  const issues: AreaGroupIssue[] = [];
  const presetOf = new Map<string, string>();
  for (const a of areas) {
    const bad = (message: string) => issues.push({ code: 'AREA_GROUP_INVALID', message, areaId: a.id });
    if (a.groupId !== undefined && !GROUP_ID_PATTERN.test(a.groupId)) bad('The group id must be 1-40 letters, digits, _ or -.');
    if (!a.preset) continue;
    if (a.groupId === undefined) {
      bad('A preset needs a group id.');
      continue;
    }
    const seen = presetOf.get(a.groupId);
    if (seen !== undefined) bad('A group can carry only one preset.');
    else presetOf.set(a.groupId, a.id);
    if (!PRESET_KIND_PATTERN.test(a.preset.kind)) bad('The preset kind must look like KIND_NAME (A-Z, 0-9, _).');
    const entries = Object.entries(a.preset.params);
    if (entries.length > PRESET_MAX_PARAMS) bad(`A preset can have at most ${PRESET_MAX_PARAMS} parameters.`);
    else if (
      entries.some(([, v]) => !(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || isVec2(v)))
    ) {
      bad('Preset parameters must be numbers, text or points.');
    }
    if (JSON.stringify(a.preset).length > PRESET_MAX_BYTES) bad('The preset is larger than 1 KB.');
  }
  return issues;
}

/** The first area id that occurs twice, in list order; `undefined` when every id is unique. */
export function firstDuplicateId(areas: readonly { id: string }[]): string | undefined {
  const seen = new Set<string>();
  for (const a of areas) {
    if (seen.has(a.id)) return a.id;
    seen.add(a.id);
  }
  return undefined;
}
