import { isDeepStrictEqual } from 'node:util';
import {
  evaluateDestination, intentOutcomeOf, type IntentMeasure, type LayoutRelation, type LayoutRelations, type ObjectiveContext,
  type ProductDims, type Prohibition, type CanonicalDestination,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { checkFinalProhibitions } from './prohibition-check';
import { canonicalOpeningIds, canonicalReferenceIds } from './targeted-move';

/**
 * S2.3 A1: how a destination requirement relates to movement. `move` (the default when absent) = the subject itself must travel at least
 * TARGET_PROGRESS_M; `achieve` = the clause must hold in the final scene (no movement needed); `maintain` = it must hold in BOTH the original
 * and the final scene. Only the plan executor reads it; S1 verification is unchanged.
 */
export type MovementMode = 'move' | 'achieve' | 'maintain';

export type IntentRequirement =
  | { id: string; source: 'canonical' | 'followup_hint'; clause: CanonicalDestination; mode?: MovementMode }
  | { id: string; source: 'user_extra'; text: string }
  | { id: string; source: 'keep'; itemId: string }
  | { id: string; source: 'prohibition'; rule: Prohibition };

export interface AuthoritativeIntent {
  originalRequest: string;
  targets: readonly string[];
  references: readonly string[];
  /** FIX-01 Part 7: the wall openings (door / window ids) the canonical clauses name; never item ids. */
  openings: readonly string[];
  requirements: readonly IntentRequirement[];
}

export function authoritativeIntentOf(input: {
  brief: string; userRequest?: string; moveItemIds?: readonly string[]; keepItemIds?: readonly string[];
  canonicalDestination?: readonly CanonicalDestination[]; canonicalSource?: 'followup_hint'; extraConstraints?: readonly string[];
  moveReferenceItemId?: string; moveReferenceItemIds?: readonly string[]; movementMode?: MovementMode;
}, prohibitions: readonly Prohibition[] = []): AuthoritativeIntent {
  const source = input.canonicalSource ?? 'canonical';
  return {
    originalRequest: input.userRequest ?? input.brief,
    targets: [...new Set(input.moveItemIds)],
    references: input.canonicalDestination?.length ? canonicalReferenceIds(input.canonicalDestination)
      : input.moveReferenceItemIds ?? (input.moveReferenceItemId ? [input.moveReferenceItemId] : []),
    openings: input.canonicalDestination?.length ? canonicalOpeningIds(input.canonicalDestination) : [],
    requirements: [
      ...(input.canonicalDestination ?? []).map((clause, index) => ({
        id: `destination:${index + 1}`, source, clause: { ...clause }, ...(input.movementMode ? { mode: input.movementMode } : {}),
      } as const)),
      ...(input.extraConstraints ?? []).map((text, index) => ({ id: `extra:${index + 1}`, source: 'user_extra' as const, text })),
      ...[...new Set(input.keepItemIds)].map((itemId, index) => ({ id: `keep:${index + 1}`, source: 'keep' as const, itemId })),
      ...prohibitions.map((rule, index) => ({ id: `prohibition:${index + 1}`, source: 'prohibition' as const, rule })),
    ],
  };
}

/** A5 sees the original wording and the same contract as repair, using only request-local item aliases. */
export function intentPromptOf(intent: AuthoritativeIntent, aliasOf: ReadonlyMap<string, string>) {
  const alias = (id: string) => aliasOf.get(id) ?? null;
  return {
    originalRequest: intent.originalRequest,
    targets: intent.targets.map(alias),
    references: intent.references.map(alias),
    requirements: intent.requirements.map(r => {
      if ('clause' in r) {
        const { referenceId, otherReferenceId, ...fields } = r.clause as CanonicalDestination & { referenceId?: string; otherReferenceId?: string };
        return { id: r.id, source: r.source, predicate: {
          ...fields, ...(referenceId ? { referenceId: alias(referenceId) } : {}), ...(otherReferenceId ? { otherReferenceId: alias(otherReferenceId) } : {}),
        } };
      }
      if ('rule' in r) {
        const referenceId = 'referenceId' in r.rule ? r.rule.referenceId : undefined;
        return { ...r, rule: { ...r.rule, ...(referenceId ? { referenceId: alias(referenceId) } : {}) } };
      }
      return 'itemId' in r ? { ...r, itemId: alias(r.itemId) } : r;
    }),
  };
}

export function canonicalRequirementRelations(intent: AuthoritativeIntent): LayoutRelations | undefined {
  const destination = intent.requirements.flatMap(r => 'clause' in r ? [r.clause] : []);
  return destination.length ? { zones: [], items: intent.targets.map(item => ({ item, destination })) } : undefined;
}

type Check = ReturnType<typeof evaluateDestination>['status'];
type RequirementCheck = Check | 'unverified';
export interface RequirementVerdict {
  id: string;
  itemId: string;
  source: IntentRequirement['source'] | 'legacy_a5' | 'pinned';
  predicate: string;
  status: RequirementCheck;
}

export interface VerifyIntentArgs {
  intent: AuthoritativeIntent; baseline: SceneDocument; scene: SceneDocument; room: RoomDocument;
  products: ReadonlyMap<string, ProductDims>; legacy?: LayoutRelations | undefined; viewHeadingRad?: number | undefined; holdOnly?: boolean;
}

/** FIX-01 R4: true when any target differs from the baseline beyond the existing epsilons (5 mm, 1 degree, anchor / wall / parent). */
export function targetsMoved(baseline: SceneDocument, scene: SceneDocument, targets: readonly string[]): boolean {
  return targets.some(id => {
    const before = baseline.items.find(i => i.id === id);
    const after = scene.items.find(i => i.id === id);
    if (!before || !after) return false;
    return Math.hypot(before.position.x - after.position.x, before.position.y - after.position.y, before.position.z - after.position.z) >= 0.005
      || Math.abs(before.rotationY - after.rotationY) >= Math.PI / 180
      || before.anchor !== after.anchor || before.wallIndex !== after.wallIndex || before.parentItemId !== after.parentItemId;
  });
}

/**
 * The COMPLETE verification ledger: every verdict row and every measure, no presentation slicing. Decisions (the plan executor) read
 * only this; `verifyAuthoritativeIntent` slices it for display after the status is decided.
 */
export function verifyAuthoritativeIntentComplete(args: VerifyIntentArgs): { status: Check; measures: readonly IntentMeasure[]; requirements: readonly RequirementVerdict[] } {
  const { intent, baseline, scene, room, products, legacy } = args;
  const verdicts: RequirementVerdict[] = [];
  const measures: IntentMeasure[] = [];
  const ctx: ObjectiveContext = {
    baseline, room, products, completeness: { required: new Set(intent.targets), optional: new Map() },
    ...(args.viewHeadingRad !== undefined ? { viewHeadingRad: args.viewHeadingRad } : {}),
  };
  const compare = (r: LayoutRelation, shape: Omit<RequirementVerdict, 'status' | 'itemId'>, targetZones: LayoutRelations['zones'] = []) => {
    const result = evaluateDestination({ ...ctx, targetRelations: [r], targetZones }, scene, r.item);
    verdicts.push({ ...shape, itemId: r.item, status: result.status });
    measures.push(...result.measures);
  };
  const canonical = canonicalRequirementRelations(intent);
  for (const r of intent.requirements) {
    if ('clause' in r) {
      for (const item of intent.targets) compare({ item, destination: [r.clause] }, { id: r.id, source: r.source, predicate: r.clause.kind });
    } else if ('itemId' in r) {
      const original = baseline.items.find(i => i.id === r.itemId);
      const actual = scene.items.find(i => i.id === r.itemId);
      verdicts.push({ id: r.id, source: r.source, itemId: r.itemId, predicate: 'keep', status: original && isDeepStrictEqual(original, actual) ? 'satisfied' : 'unmet' });
    } else if ('text' in r) {
      for (const itemId of intent.targets) verdicts.push({ id: r.id, source: r.source, itemId, predicate: 'user_extra', status: 'unverified' });
    }
  }
  const prohibitions = intent.requirements.filter(r => r.source === 'prohibition');
  for (const checked of checkFinalProhibitions({ baseline, final: scene, targetIds: intent.targets, products, floorPolygon: room.floorPolygon,
    prohibitions: prohibitions.map(r => r.rule), referenceIds: intent.references, openingIds: intent.openings, room, ...(args.viewHeadingRad !== undefined ? { heading: args.viewHeadingRad } : {}),
  })) {
    const r = prohibitions[checked.index]!;
    verdicts.push({ id: r.id, itemId: checked.itemId, source: r.source, predicate: r.rule.kind, status: checked.status });
  }
  const moved = targetsMoved(baseline, scene, intent.targets);
  if (!args.holdOnly && !canonical && !intent.requirements.some(r => r.source === 'user_extra')) {
    for (const [index, item] of intent.targets.entries()) {
      const relation = legacy?.items.find(r => r.item === item);
      compare(relation ?? { item }, { id: `legacy:${index + 1}`, source: 'legacy_a5', predicate: 'destination' }, legacy?.zones);
    }
  }
  const statuses = verdicts.map(v => v.status);
  const hardBreach = verdicts.some(v => (v.source === 'keep' || v.source === 'prohibition') && v.status === 'unmet');
  const hadProgress = moved && verdicts.some(v => v.source !== 'keep' && v.source !== 'prohibition' && (v.status === 'satisfied' || v.status === 'partial'));
  const status: Check = hardBreach ? 'unmet'
    : statuses.includes('infeasible') ? 'infeasible'
      : statuses.includes('unsupported') || statuses.includes('unverified') ? 'unsupported'
        : statuses.length && statuses.every(s => s === 'satisfied') && (canonical || moved || args.holdOnly) ? 'satisfied'
          : hadProgress ? 'partial' : 'unmet';
  return { status, measures, requirements: verdicts };
}

/** Presentation view of the complete ledger (requirements 64, measures 40). Output is identical to the pre-S2.2 verifier. */
export function verifyAuthoritativeIntent(args: VerifyIntentArgs) {
  const complete = verifyAuthoritativeIntentComplete(args);
  const outcome = intentOutcomeOf(complete.status, complete.measures.slice(0, 40)) ?? { status: 'satisfied' as const, items: [] };
  return { ...outcome, requirements: complete.requirements.slice(0, 64) };
}

type VerifiedIntent = ReturnType<typeof verifyAuthoritativeIntent>;

/** Preferences, repair and post-processing may not take away a fulfilled requirement. */
export function preservesVerifiedRequirements(before: VerifiedIntent, after: VerifiedIntent): boolean {
  return (before.status !== 'satisfied' || after.status === 'satisfied')
    && before.requirements.every((r, index) => r.status !== 'satisfied' || after.requirements[index]?.status === 'satisfied');
}
