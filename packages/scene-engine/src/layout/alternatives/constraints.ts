/**
 * The trusted constraint contract of a candidate layout. It is built by the server or taken from an explicit user instruction, and
 * is never derived from a preference profile: preferences rank alternatives, constraints decide which candidates may exist at all.
 */
import type { Vec2 } from '@keyif/scene-schema';
import { hashOf } from '../graph/hash';

export type ConstraintSource = 'user' | 'server';
export interface ProtectedRegion { readonly id: string; readonly polygon: readonly Vec2[] }
export type MandatoryRequirement =
  | { readonly id: string; readonly kind: 'present'; readonly itemId: string }
  | { readonly id: string; readonly kind: 'pose'; readonly itemId: string; readonly x: number; readonly z: number; readonly toleranceM: number }
  | { readonly id: string; readonly kind: 'near'; readonly itemId: string; readonly targetId: string; readonly maxGapM: number };

export interface CandidateConstraints {
  /** Only a person's explicit instruction or the server may author constraints. Preference data never can. */
  readonly source: ConstraintSource;
  /** The design revision the candidate was derived from (opaque to the engine; the server compares it with the live revision). */
  readonly baseRevision: string;
  /** `poseHashOf(baseline)` at the time the constraints were issued. */
  readonly baselineFingerprint: string;
  readonly protectedObjectIds: readonly string[];
  readonly protectedRegions: readonly ProtectedRegion[];
  /** Ids that may change pose. Children of a moved scoped host may travel with it. */
  readonly movementScopeIds: readonly string[];
  readonly mandatory: readonly MandatoryRequirement[];
  /** Required clear route width (m) for the circulation check. */
  readonly requiredCirculationWidthM: number;
  /** 'no_regression' (default): no circulation failure that the baseline did not have. 'strict': no circulation failure at all. */
  readonly circulationMode?: 'no_regression' | 'strict';
}

export type ConstraintIssueCode = 'bad_source' | 'bad_type' | 'duplicate_id' | 'bad_number' | 'bad_polygon' | 'preference_data' | 'unknown_field';
export interface ConstraintIssue { readonly path: string; readonly code: ConstraintIssueCode }

const FIELDS = new Set(['source', 'baseRevision', 'baselineFingerprint', 'protectedObjectIds', 'protectedRegions', 'movementScopeIds', 'mandatory', 'requiredCirculationWidthM', 'circulationMode']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '');

/** Structural validation. A caller must pass server- or user-authored data only; this rejects anything that looks like preference data. */
export function validateConstraints(raw: unknown): { readonly ok: true; readonly constraints: CandidateConstraints } | { readonly ok: false; readonly issues: readonly ConstraintIssue[] } {
  const issues: ConstraintIssue[] = [];
  if (!isRecord(raw)) return { ok: false, issues: [{ path: '', code: 'bad_type' }] };
  for (const key of Object.keys(raw)) {
    if (key === 'version' || key === 'ownerId' || key === 'revision' || key === 'balance' || key === 'activityPriorities') issues.push({ path: key, code: 'preference_data' });
    else if (!FIELDS.has(key)) issues.push({ path: key, code: 'unknown_field' });
  }
  if (raw.source !== 'user' && raw.source !== 'server') issues.push({ path: 'source', code: 'bad_source' });
  for (const key of ['baseRevision', 'baselineFingerprint'] as const) if (typeof raw[key] !== 'string' || raw[key] === '') issues.push({ path: key, code: 'bad_type' });
  for (const key of ['protectedObjectIds', 'movementScopeIds'] as const) {
    const v = raw[key];
    if (!strings(v)) issues.push({ path: key, code: 'bad_type' });
    else if (new Set(v).size !== v.length) issues.push({ path: key, code: 'duplicate_id' });
  }
  const width = raw.requiredCirculationWidthM;
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0 || width > 5) issues.push({ path: 'requiredCirculationWidthM', code: 'bad_number' });
  if (raw.circulationMode !== undefined && raw.circulationMode !== 'no_regression' && raw.circulationMode !== 'strict') issues.push({ path: 'circulationMode', code: 'bad_type' });
  if (!Array.isArray(raw.protectedRegions)) issues.push({ path: 'protectedRegions', code: 'bad_type' });
  else raw.protectedRegions.forEach((r, i) => {
    const ok = isRecord(r) && typeof r.id === 'string' && Array.isArray(r.polygon) && r.polygon.length >= 3
      && r.polygon.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === 'number' && Number.isFinite(n)));
    if (!ok) issues.push({ path: `protectedRegions.${i}`, code: 'bad_polygon' });
  });
  if (!Array.isArray(raw.mandatory)) issues.push({ path: 'mandatory', code: 'bad_type' });
  else {
    const ids = new Set<string>();
    raw.mandatory.forEach((m, i) => {
      if (!isRecord(m) || typeof m.id !== 'string' || typeof m.itemId !== 'string' || !['present', 'pose', 'near'].includes(m.kind as string)) { issues.push({ path: `mandatory.${i}`, code: 'bad_type' }); return; }
      if (ids.has(m.id)) issues.push({ path: `mandatory.${i}`, code: 'duplicate_id' });
      ids.add(m.id);
      const nums = m.kind === 'pose' ? [m.x, m.z, m.toleranceM] : m.kind === 'near' ? [m.maxGapM] : [];
      if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n)) || (m.kind === 'near' && typeof m.targetId !== 'string')) issues.push({ path: `mandatory.${i}`, code: 'bad_number' });
    });
  }
  return issues.length ? { ok: false, issues } : { ok: true, constraints: raw as unknown as CandidateConstraints };
}

export const constraintsHash = (c: CandidateConstraints): string => hashOf(c);
