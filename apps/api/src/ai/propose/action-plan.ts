import {
  DESIGN_STANDARDS, DestinationSchema, destinationInconsistency, DISTANCE_TOLERANCE_M,
  type SpatialDestination,
} from '@keyif/scene-engine';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SceneDocument } from '@keyif/scene-schema';
import type { ArrangeIntent } from './arrange-intent';
import type { AuthoritativeIntent, IntentRequirement, MovementMode } from './authoritative-intent';
import { modelBreach } from './intent-safety';
import { canonicalNeedsHeading, canonicalReferenceIds, MOVE_ITEM_IDS_MAX, targetedMoveIds } from './targeted-move';

const Id = z.string().trim().min(1).max(128);
const Ids = z.array(Id).max(MOVE_ITEM_IDS_MAX);
const RequirementRef = z.object({ intentId: Id, requirementId: Id }).strict();
const Requirements = z.array(RequirementRef).max(16);
const links = { id: Id, dependsOn: Ids.optional(), jointWith: Ids.optional() };
const held = {
  ...links, reason: z.string().trim().min(1).max(500), targetId: Id.optional(),
  candidateItemIds: Ids.optional(), requirements: Requirements.optional(),
};

export const ActionPlanSchema = z.object({
  designId: Id,
  baseVersion: z.number().int().nonnegative(),
  actions: z.array(z.discriminatedUnion('kind', [
    z.object({ ...links, kind: z.literal('move'), targetId: Id, requirements: Requirements.min(1) }).strict(),
    z.object({ ...held, kind: z.literal('unsupported') }).strict(),
    z.object({ ...held, kind: z.literal('unresolved') }).strict(),
  ])).min(1).max(MOVE_ITEM_IDS_MAX),
  preferences: z.array(z.string().trim().min(1).max(500)).max(8).optional(),
}).strict();

export type ActionPlan = z.infer<typeof ActionPlanSchema>;
type Action = ActionPlan['actions'][number];
type RequirementReference = z.infer<typeof RequirementRef>;

export interface ActionPlanContext {
  designId: string;
  baseVersion: number;
  arrange: Pick<ArrangeIntent, 'baseline' | 'scopeIds' | 'lockedIds'>;
  /** Server-owned requirement sets from the original request, scoped by the intent's target IDs. */
  authority: readonly { id: string; intent: AuthoritativeIntent }[];
  viewHeadingRad?: number;
}

export interface PlannedMove {
  actionId: string;
  targetId: string;
  destination: readonly SpatialDestination[];
  referenceIds: readonly string[];
  /** S2.3 A1: the common mode of the action's bound clause requirements (absent everywhere = 'move', the conservative reading). */
  mode: MovementMode;
}

export interface ActionGroup {
  /** Sorted members. The first member is also the stable group ID used by dependsOn. */
  actionIds: readonly string[];
  dependsOn: readonly string[];
}

type IssueCode = 'INVALID_PLAN' | 'STALE_REVISION' | 'DUPLICATE_ID' | 'MISSING_REFERENCE'
  | 'AMBIGUOUS_REFERENCE' | 'UNKNOWN_DEPENDENCY' | 'DEPENDENCY_CYCLE' | 'CONTRADICTORY_ACTIONS'
  | 'PROTECTED_OBJECT' | 'OUT_OF_SCOPE' | 'UNORDERED_REFERENCE' | 'UNSUPPORTED_OPERATION'
  | 'UNRESOLVED_ACTION' | 'INVALID_REQUIREMENT_BINDING' | 'DROPPED_REQUIREMENT';

interface PlanIssue {
  code: IssueCode;
  actionIds?: readonly string[];
  detail?: string;
}

/** Immutable binding of a validation result to the design, revision and baseline snapshot it was computed for. */
export interface PlanBinding {
  designId: string;
  baseVersion: number;
  /** sha256 over the canonical JSON of the validated baseline scene. */
  sceneDigest: string;
  /** sha256 over the canonical JSON of the authority ledger. */
  authorityDigest: string;
  /** sha256 over plan + moves + groups + scopeIds + protectedIds + sceneDigest + authorityDigest. */
  digest: string;
}

export type ActionPlanValidation =
  | { ok: true; plan: ActionPlan; moves: readonly PlannedMove[]; groups: readonly ActionGroup[];
      scopeIds: readonly string[]; protectedIds: readonly string[]; authority: ActionPlanContext['authority']; binding: PlanBinding }
  | { ok: false; issues: readonly PlanIssue[] };

/** Canonical JSON: object keys sorted, `undefined` members dropped, arrays keep their order. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(v => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}
const sha256 = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');

export const sceneDigestOf = (scene: SceneDocument): string => sha256(scene);

/** Recomputes the binding from the validation's own fields (the scene digest is the one recorded at validation time). */
export function planBindingOf(validation: Extract<ActionPlanValidation, { ok: true }>): PlanBinding {
  const authorityDigest = sha256(validation.authority);
  const { sceneDigest } = validation.binding;
  return {
    designId: validation.plan.designId, baseVersion: validation.plan.baseVersion, sceneDigest, authorityDigest,
    digest: sha256({ plan: validation.plan, moves: validation.moves, groups: validation.groups, scopeIds: validation.scopeIds,
      protectedIds: validation.protectedIds, sceneDigest, authorityDigest }),
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

type RequirementEntry = { intent: AuthoritativeIntent; requirement: IntentRequirement };
const requirementKey = ({ intentId, requirementId }: RequirementReference) => JSON.stringify([intentId, requirementId]);
const oppositeDirection: Readonly<Record<string, string>> = {
  north: 'south', south: 'north', east: 'west', west: 'east',
  left: 'right', right: 'left', forward: 'backward', backward: 'forward',
  toward: 'away', away: 'toward',
};

/** Only contradictions provable from the predicates. Geometry-dependent feasibility belongs to execution. */
function contradict(a: SpatialDestination, b: SpatialDestination): boolean {
  if (a.referenceId !== b.referenceId) return false;
  if (a.kind === 'displacement' && b.kind === 'displacement') {
    if (a.direction && b.direction && oppositeDirection[a.direction] === b.direction) return true;
    if (a.direction === b.direction && a.distanceM !== undefined && b.distanceM !== undefined) {
      const tolerance = (m: number) => Math.min(DISTANCE_TOLERANCE_M, m / 4);
      return Math.abs(a.distanceM - b.distanceM) > tolerance(a.distanceM) + tolerance(b.distanceM) + 1e-9;
    }
  }
  if (a.kind === 'distance' && b.kind === 'distance')
    return Math.abs(a.distanceM - b.distanceM) > 2 * DISTANCE_TOLERANCE_M + 1e-9;
  if (a.kind === 'distance' && b.kind === 'near')
    return a.distanceM - DISTANCE_TOLERANCE_M > DESIGN_STANDARDS.targeted.nextToMaxGapM + 1e-9;
  return a.kind === 'closer' && b.kind === 'farther';
}

function groupActions(actions: readonly Action[], addIssue: (code: IssueCode, actionIds?: string[], detail?: string) => void) {
  const byId = new Map(actions.map(a => [a.id, a]));
  const joint = new Map(actions.map(a => [a.id, new Set<string>()]));
  for (const action of actions) {
    const seen = new Set<string>();
    for (const other of [...action.dependsOn ?? [], ...action.jointWith ?? []]) {
      if (!byId.has(other)) addIssue('UNKNOWN_DEPENDENCY', [action.id], other);
      else if (action.id === other) addIssue('DEPENDENCY_CYCLE', [action.id], other);
      else if (seen.has(other)) addIssue('INVALID_PLAN', [action.id], other);
      seen.add(other);
    }
    for (const peer of action.jointWith ?? []) {
      if (!joint.has(peer)) continue;
      joint.get(action.id)!.add(peer);
      joint.get(peer)!.add(action.id);
    }
  }

  const groupOf = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const id of [...byId.keys()].sort()) {
    if (groupOf.has(id)) continue;
    const component = new Set([id]);
    for (const member of component) {
      groupOf.set(member, id);
      for (const peer of joint.get(member)!) component.add(peer);
    }
    members.set(id, [...component].sort());
  }
  const deps = new Map([...members.keys()].map(id => [id, new Set<string>()]));
  for (const action of actions) {
    const group = groupOf.get(action.id)!;
    for (const prereq of action.dependsOn ?? []) {
      const prior = groupOf.get(prereq);
      if (prior === group) addIssue('DEPENDENCY_CYCLE', [action.id, prereq]);
      else if (prior) deps.get(group)!.add(prior);
    }
  }

  const groups: ActionGroup[] = [];
  const done = new Set<string>();
  const predecessors = new Map<string, Set<string>>();
  while (done.size < members.size) {
    const ready = [...deps.keys()].find(id => !done.has(id) && [...deps.get(id)!].every(d => done.has(d)));
    if (!ready) {
      addIssue('DEPENDENCY_CYCLE', [...members].filter(([id]) => !done.has(id)).flatMap(([, ids]) => ids));
      break;
    }
    const dependsOn = [...deps.get(ready)!].sort();
    predecessors.set(ready, new Set(dependsOn.flatMap(d => [d, ...predecessors.get(d)!])));
    groups.push({ actionIds: members.get(ready)!, dependsOn });
    done.add(ready);
  }
  const ordered = (action: string, prerequisite: string) => {
    const current = groupOf.get(action)!, prior = groupOf.get(prerequisite)!;
    return current === prior || predecessors.get(current)?.has(prior);
  };
  return { groups, ordered };
}

/** Read-only boundary between a proposed grouping/schedule and a future coordinated executor. */
export function validateActionPlan(input: unknown, context: ActionPlanContext): ActionPlanValidation {
  const parsed = ActionPlanSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: [{ code: 'INVALID_PLAN', detail: parsed.error.issues[0]?.path.join('.') ?? '' }] };
  const plan = parsed.data;
  const issues: PlanIssue[] = [];
  const addIssue = (code: IssueCode, actionIds?: string[], detail?: string) =>
    issues.push({ code, ...(actionIds ? { actionIds } : {}), ...(detail ? { detail } : {}) });
  if (plan.designId !== context.designId || plan.baseVersion !== context.baseVersion)
    return { ok: false, issues: [{ code: 'STALE_REVISION' }] };

  const ids = new Set(plan.actions.map(a => a.id));
  if (ids.size !== plan.actions.length) return { ok: false, issues: [{ code: 'DUPLICATE_ID' }] };
  const { baseline, scopeIds, lockedIds } = context.arrange;
  const itemIds = new Set(baseline.items.map(i => i.id));
  const protectedIds = new Set(lockedIds);
  const ledger = new Map<string, RequirementEntry>();
  const intentIds = new Set<string>();
  for (const { id, intent } of context.authority) {
    if (intentIds.has(id)) addIssue('DUPLICATE_ID', undefined, id);
    intentIds.add(id);
    for (const target of intent.targets) if (!itemIds.has(target)) addIssue('MISSING_REFERENCE', undefined, target);
    const hasDestination = intent.requirements.some(r => 'clause' in r || r.source === 'user_extra');
    const holdOnly = intent.requirements.some(r => r.source === 'prohibition' && r.rule.kind === 'noMove');
    if (!hasDestination && !holdOnly) {
      for (const target of intent.targets)
        if (!intent.requirements.some(r => r.source === 'keep' && r.itemId === target)) addIssue('UNRESOLVED_ACTION', undefined, target);
    }
    for (const requirement of intent.requirements) {
      const key = requirementKey({ intentId: id, requirementId: requirement.id });
      if (ledger.has(key)) addIssue('DUPLICATE_ID', undefined, key);
      ledger.set(key, { intent, requirement });
      if (requirement.source === 'keep') {
        if (!itemIds.has(requirement.itemId)) addIssue('MISSING_REFERENCE', undefined, requirement.itemId);
        protectedIds.add(requirement.itemId);
      }
      if (requirement.source !== 'prohibition') continue;
      const rule = requirement.rule;
      if (!intent.targets.length) addIssue('UNRESOLVED_ACTION', undefined, key);
      if (rule.kind === 'noMove') for (const target of intent.targets) protectedIds.add(target);
      if (rule.kind === 'notCloser' || rule.kind === 'notFarther') {
        const refs = rule.referenceId ? [rule.referenceId] : intent.references;
        for (const target of intent.targets) {
          if (!refs.some(ref => ref !== target)) addIssue('UNRESOLVED_ACTION', undefined, key);
          for (const ref of refs) if (!itemIds.has(ref)) addIssue('MISSING_REFERENCE', undefined, ref);
        }
      }
      if (rule.kind === 'notDirection' && (rule.direction === 'toward' || rule.direction === 'away')) {
        addIssue('UNSUPPORTED_OPERATION', undefined, key);
      } else if (rule.kind === 'notDirection' && canonicalNeedsHeading([{ kind: 'displacement', direction: rule.direction, amount: 'default' }])
          && !Number.isFinite(context.viewHeadingRad)) addIssue('UNRESOLVED_ACTION', undefined, key);
    }
  }

  const { groups, ordered } = groupActions(plan.actions, addIssue);
  const targets = new Map<string, string>();
  const effects = new Map<string, Set<string>>();
  const covered = new Map<string, Set<string>>();
  const referenced = new Set<string>();
  const moves: PlannedMove[] = [];
  for (const action of plan.actions) {
    const destination: SpatialDestination[] = [];
    const modes = new Set<MovementMode>();
    const actionKeys = new Set<string>();
    for (const ref of action.requirements ?? []) {
      const key = requirementKey(ref);
      const entry = ledger.get(key);
      if (actionKeys.has(key) || !entry || (action.targetId && !entry.intent.targets.includes(action.targetId))) {
        addIssue('INVALID_REQUIREMENT_BINDING', [action.id], key);
        continue;
      }
      actionKeys.add(key);
      referenced.add(key);
      if (action.kind !== 'move') continue;
      if (!('clause' in entry.requirement)) {
        addIssue(entry.requirement.source === 'user_extra' ? 'UNSUPPORTED_OPERATION' : 'INVALID_REQUIREMENT_BINDING', [action.id], key);
        continue;
      }
      const clause = DestinationSchema.safeParse(entry.requirement.clause);
      if (!clause.success || destinationInconsistency(clause.data)) {
        addIssue('INVALID_REQUIREMENT_BINDING', [action.id], key);
        continue;
      }
      destination.push(clause.data);
      modes.add('mode' in entry.requirement && entry.requirement.mode ? entry.requirement.mode : 'move');
      if (!covered.has(key)) covered.set(key, new Set());
      covered.get(key)!.add(action.targetId);
    }
    if (action.kind !== 'move') {
      addIssue(action.kind === 'unsupported' ? 'UNSUPPORTED_OPERATION'
        : new Set(action.candidateItemIds).size > 1 ? 'AMBIGUOUS_REFERENCE' : 'UNRESOLVED_ACTION', [action.id], action.reason);
      if (action.targetId && !itemIds.has(action.targetId)) addIssue('MISSING_REFERENCE', [action.id], action.targetId);
      for (const candidate of action.candidateItemIds ?? [])
        if (!itemIds.has(candidate)) addIssue('MISSING_REFERENCE', [action.id], candidate);
      continue;
    }
    const { targetId } = action;
    const other = targets.get(targetId);
    if (other) addIssue('CONTRADICTORY_ACTIONS', [other, action.id], targetId);
    targets.set(targetId, action.id);
    if (!itemIds.has(targetId)) addIssue('MISSING_REFERENCE', [action.id], targetId);
    const moved = targetedMoveIds(baseline.items, [targetId]) ?? new Set<string>();
    effects.set(action.id, moved);
    for (const id of moved) {
      if (protectedIds.has(id)) addIssue('PROTECTED_OBJECT', [action.id], id);
      if (!scopeIds.has(id)) addIssue('OUT_OF_SCOPE', [action.id], id);
    }
    const referenceIds = canonicalReferenceIds(destination);
    for (const ref of referenceIds) {
      if (!itemIds.has(ref)) addIssue('MISSING_REFERENCE', [action.id], ref);
      else if (moved.has(ref)) addIssue('CONTRADICTORY_ACTIONS', [action.id], ref);
    }
    if (!destination.length) addIssue('UNRESOLVED_ACTION', [action.id]);
    if (canonicalNeedsHeading(destination) && !Number.isFinite(context.viewHeadingRad)) addIssue('UNRESOLVED_ACTION', [action.id], 'viewHeadingRad');
    if (destination.some((a, i) => (a.kind === 'between' && a.referenceId === a.otherReferenceId)
      || destination.slice(i + 1).some(b => contradict(a, b) || contradict(b, a)))) {
      addIssue('CONTRADICTORY_ACTIONS', [action.id], targetId);
    }
    if (modes.size > 1) addIssue('CONTRADICTORY_ACTIONS', [action.id], 'mixed movement modes');
    const mode: MovementMode = modes.size === 1 ? [...modes][0]! : 'move';
    // closer / farther / displacement are movements by definition: they cannot be "achieved" or "maintained" without moving.
    if (mode !== 'move' && destination.some(d => d.kind === 'closer' || d.kind === 'farther' || d.kind === 'displacement'))
      addIssue('INVALID_REQUIREMENT_BINDING', [action.id], `${mode} with a movement clause`);
    moves.push({ actionId: action.id, targetId, destination, referenceIds, mode });
  }

  for (const [key, { intent, requirement }] of ledger) {
    if ('clause' in requirement) {
      if (!intent.targets.length) addIssue('UNRESOLVED_ACTION', undefined, key);
      for (const target of intent.targets)
        if (!covered.get(key)?.has(target)) addIssue('DROPPED_REQUIREMENT', undefined, JSON.stringify([key, target]));
    } else if (requirement.source === 'user_extra') {
      addIssue(referenced.has(key) ? 'UNSUPPORTED_OPERATION' : 'DROPPED_REQUIREMENT', undefined, key);
    }
  }

  for (const move of moves) {
    const references = new Set(move.referenceIds);
    for (const { intent, requirement } of ledger.values()) {
      if (requirement.source !== 'prohibition' || requirement.rule.kind === 'noMove') continue;
      const rule = requirement.rule;
      const carried = intent.targets.filter(id => id !== move.targetId && !targets.has(id) && effects.get(move.actionId)?.has(id));
      if (rule.kind === 'notDirection' && carried.length) {
        const breach = modelBreach({ item: move.targetId, destination: [...move.destination] }, [rule]);
        if (breach) addIssue('CONTRADICTORY_ACTIONS', [move.actionId], carried.join(', '));
      }
      if (!intent.targets.includes(move.targetId) && !carried.length) continue;
      if (rule.kind === 'notCloser' || rule.kind === 'notFarther') {
        for (const ref of rule.referenceId ? [rule.referenceId] : intent.references) {
          if (ref !== move.targetId) references.add(ref);
        }
      }
      if (!intent.targets.includes(move.targetId)) continue;
      // Proximity and displacement toward a moving reference do not themselves imply a smaller final footprint gap.
      const applies = (d: SpatialDestination) => rule.kind === 'notDirection'
        || ((d.kind === 'closer' || d.kind === 'farther')
          && (rule.referenceId ? d.referenceId === rule.referenceId : intent.references.includes(d.referenceId)));
      const breach = modelBreach({ item: move.targetId, destination: move.destination.filter(applies) }, [rule]);
      if (breach) addIssue('CONTRADICTORY_ACTIONS', [move.actionId], breach);
    }
    // An action using a moving reference must explicitly wait for its mover or belong to the same joint group.
    for (const [actionId, movedItems] of effects) {
      if (actionId === move.actionId || ordered(move.actionId, actionId)) continue;
      if (movedItems.has(move.targetId) || [...references].some(r => movedItems.has(r)))
        addIssue('UNORDERED_REFERENCE', [move.actionId, actionId]);
    }
  }
  if (issues.length) return { ok: false, issues };
  const authorized = new Set([...effects.values()].flatMap(ids => [...ids]));
  // The result owns its authority snapshot (a clone: freezing must not touch the caller's objects) and is immutable.
  const authority = structuredClone(context.authority);
  const scopeList = [...authorized].sort();
  const protectedList = [...itemIds].filter(id => !authorized.has(id)).sort();
  const sceneDigest = sha256(baseline);
  const authorityDigest = sha256(authority);
  const binding: PlanBinding = {
    designId: context.designId, baseVersion: context.baseVersion, sceneDigest, authorityDigest,
    digest: sha256({ plan, moves, groups, scopeIds: scopeList, protectedIds: protectedList, sceneDigest, authorityDigest }),
  };
  return deepFreeze({ ok: true as const, plan, moves, groups, authority, scopeIds: scopeList, protectedIds: protectedList, binding });
}
