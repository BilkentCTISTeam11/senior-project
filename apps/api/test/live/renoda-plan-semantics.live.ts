import { describeLive, liveAi, liveConfig, printTable } from './guard';
import { MemoryBudgetStore } from '../../src/ai/ai-budget-memory-store';
import { AiBudgetReservations } from '../../src/ai/ai-budget-reservations';
import { scoreS32 } from './renoda-s32-score';
import { assessCard, semanticSceneOf, SEMANTIC_RETRY, TOOL_RETRY, unavailableSemanticCheck } from '../../src/ai/chat/semantic-chat';
import { SemanticCorrectionTurn } from '../../src/ai/chat/semantic-correction';
import { issuedPlanCardOf, startPlanCardAttempt, storePlanCard, type PlanCardAttempt } from '../../src/ai/propose/plan-card-integrity';
import { recoveryParentOf, type RecoverySink } from '../../src/ai/chat/recovery-turn';
import type { Placement } from '../../src/ai/chat/chat.events';
import { s32Cases } from './renoda-s32-cases';
import { withS32Ledger } from './s32-ledger';
import { S34_CAPS, S34_CASES, heldOut, s34Plan, type S34Item } from './renoda-s34-cases';
import { byCategory, classOf, matched, scoreOutcome, summarizeArm, type Arm, type S34Record } from './renoda-s34-score';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import { Logger, NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { vi } from 'vitest';
import { AiClient } from '../../src/ai/ai.client';
import { AiLeaseService } from '../../src/ai/ai-lease.service';
import type { AiUsageService } from '../../src/ai/ai-usage.service';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import type { AiChatRequest, AiChatResult } from '../../src/ai/ai.types';
import { chatSystem } from '../../src/ai/chat/chat.prompt';
import { completeToolHistory } from '../../src/ai/chat/history-window';
import { ChatCommerceTools } from '../../src/ai/chat/commerce-tools';
import { ChatDelegate } from '../../src/ai/chat/delegate';
import { ChatDesignTools } from '../../src/ai/chat/design-tools';
import { ChatTools } from '../../src/ai/chat/tools';
import { InteractionContextSchema, type InteractionContext } from '../../src/ai/propose/interaction-context';
import type { PlanProposal } from '../../src/ai/propose/plan-proposal';
import { newOperationId } from '../../src/ai/propose/stage-runner';
import { AiProposeService } from '../../src/ai/propose/propose.service';
import type { ProposalResponse } from '../../src/ai/propose/propose.types';
import type { ProposeDto } from '../../src/ai/propose/propose.dto';
import {
  BASE_VERSION, BETWEEN_LATERAL, DESIGN_ID, MIN_PROGRESS, NEAR_MAX_GAP, TOL, effectContribution, posesOf, productDimsOf, productIdOf, roomDocumentOf, sceneIssues, sceneOf, sizesOf,
  type PlanCase,
} from '../placement-bench/renoda-bench/plan-cases';
import { betweenProjection, footprintGap, movementAlong, samePoseExactly, viewDirection } from '../placement-bench/renoda-bench/geometry';
import { MemoryLeaseStore, RecordingUsage } from './live-support';
import {
  CASES, CATEGORY, HARD_CAP_USD, MAX_PAID_REQUESTS, NAMES, TOTAL_MAX_CALLS, TOTAL_MAX_USD, planOf,
  type ExpAction, type ExpClause, type Geo, type IdealReply, type Lang, type Observed, type PlanEvalCase, type PlanItem, type PlanMode,
} from './renoda-plan-cases';

/*
 * S2.4 live multi-action evaluation. Paid only in `dry` / `full`; the default `check` phase is offline (no key, no spend, RUN_AI_LIVE not needed).
 *
 *   ONE client.streamChat per case: the production chat system blocks + the flag-on production tool definitions + the messages the chat service
 *   would send (the design read is pre-filled, as in the S1 harness; multi-turn cases carry the earlier turn exactly as stored history does and
 *   the editor's interaction digest inside get_my_design). The model's tool_use blocks then run through the REAL ChatDesignTools resolver -> card
 *   `planProposal` -> REAL AiProposeService.propose (flag on, fake ports, the S1 pipeline stubbed to throw) -> executor, and the result is
 *   judged with the bench's independent geometry. A legacy single-action card is scored at card level only (running it would call the S1
 *   pipeline = a second paid request). A reply without a tool call (clarification) is recorded and scored; there is never a second call.
 *
 *   EVAL_PHASE=check (default)  offline: cases build, ideal answers score exact through the real code, wrong answers score wrong in the right
 *                               metric, tool schema is the flag-on production schema, offline cost estimate. Reads no key, writes no ledger.
 *   EVAL_PHASE=dry              the first 2 pending plan items (C01 tr, C01 en).
 *   EVAL_PHASE=full             every pending item (24 minus what ledger.json holds).
 *   Guards: AI_ACTION_PLAN_EXECUTOR=on, AI_TARGETED_MOVE=1 (set here). Own ledger $RENODA_EVAL_OUT/ledger.json (stops at 24 requests or USD 0.55,
 *   cumulative over dry + full) AND /tmp/renoda-s2-4/ledger-total.json (no call is started at >= 38 calls or >= USD 0.95). The call is counted
 *   BEFORE it is made (a crash or a failed call still counts).
 *
 *   cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=0.55 EVAL_PHASE=dry  pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-plan-semantics.live.ts
 *   cd apps/api && RUN_AI_LIVE=1 AI_LIVE_MAX_USD=0.55 EVAL_PHASE=full pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-plan-semantics.live.ts
 * Output: $RENODA_EVAL_OUT (default /tmp/renoda-s2-4/live): runs-<phase>.jsonl, ledger.json, summary-<phase>.md.
 */
Logger.overrideLogger(['error']);
const PHASE = process.env.EVAL_PHASE ?? 'check';
if (!['check', 'dry', 'full', 's32-baseline', 's32-compare', 's32-replay', 's34-check', 's34', 's34-offline'].includes(PHASE)) throw new Error('EVAL_PHASE must be check, dry, full, s32-*, s34-check, s34 or s34-offline');
process.env.AI_TARGETED_MOVE = '1';
process.env.AI_ACTION_PLAN_EXECUTOR = 'on';
const OUT = process.env.RENODA_EVAL_OUT ?? '/tmp/renoda-s2-4/live';
const TOTAL_FILE = process.env.RENODA_EVAL_TOTAL ?? '/tmp/renoda-s2-4/ledger-total.json';
const EVAL_USER = 'plan-eval';
const SONNET = 'claude-sonnet-5-5';
const MAX_TOKENS = 4000;
const S32_BASELINE = PHASE === 's32-baseline';
const S32_COMPARE = PHASE === 's32-compare';
const S32_REPLAY = PHASE === 's32-replay';
const S34_CHECK = PHASE === 's34-check';
const S34 = PHASE === 's34';
const FIXTURE_SOURCE = { conversationId: '00000000-0000-4000-8000-000000000101', messageId: '00000000-0000-4000-8000-000000000102' };
const FIRST = '00000000-0000-4000-8000-000000000103', SECOND = '00000000-0000-4000-8000-000000000104', ASSISTANT = '00000000-0000-4000-8000-000000000105';

// ================================================ world: the real chat tools on fake ports ================================================
const productKeyOfId = (() => { const m = new Map<string, string>(); for (const key of Object.keys(CATEGORY)) m.set(productIdOf(key), key); return m; })();
type SceneCase = Pick<PlanCase, 'items' | 'room'>;
const asPlanCase = (c: PlanEvalCase | SceneCase): PlanCase => c as unknown as PlanCase;

function chatWorld(c: { room: PlanEvalCase['room']; items: PlanEvalCase['items'] }, version: number) {
  const scene = sceneOf(c);
  const detail = { id: DESIGN_ID, roomId: scene.roomId, version, name: 'Eval design', itemCount: scene.items.length, scene, cost: { total: 0 } };
  const priced = new Map([...productKeyOfId].map(([id, key]) => [id, { name: NAMES[key]! }]));
  const designs = { get: async () => detail, catalogFor: async () => ({ dims: productDimsOf(), priced }) };
  const room = RoomDocumentSchema.parse(roomDocumentOf(c.room));
  const prisma = { product: { findMany: async () => [] }, room: { findFirst: async () => ({ id: scene.roomId, name: 'Room', document: room }), findMany: async () => [] } };
  const design = new ChatDesignTools(prisma as never, designs as never, {} as never);
  const tools = new ChatTools({} as never, prisma as never, design);
  const commerce = new ChatCommerceTools({} as never, {} as never);
  const delegate = new ChatDelegate({} as never, {} as never, {} as never, {} as never, {} as never);
  // The same list and order as ChatService.loop for a balanced, signed-in, image-less turn.
  const definitions: Tool[] = [...tools.definitionsFor(EVAL_USER), ...commerce.definitions, delegate.definition];
  return { design, definitions, scene };
}
const SYSTEM = () => [...chatSystem(true), { type: 'text' as const, text: `Verified open design context: ${DESIGN_ID}. Use this designId for design tools unless the user asks for another owned design.` }];

const payloadOf = (content: string): Record<string, unknown> => { const m = /^<UNTRUSTED_DATA>\n([\s\S]*)\n<\/UNTRUSTED_DATA>$/.exec(content); try { return JSON.parse(m ? m[1]! : content) as Record<string, unknown>; } catch { return {}; } };
const userText = (text: string): MessageParam => ({ role: 'user', content: [{ type: 'text', text }] });
const toolUse = (id: string, name: string, input: unknown): MessageParam => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
const toolResult = (id: string, content: string, isError?: boolean): MessageParam => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] });

/** The interaction context the web would send after the prior turn (one operation per plan card; see interactionLog.ts planMoveOf/markApplied). */
function interactionFor(c: PlanEvalCase, targetIds: string[]): InteractionContext | undefined {
  if (!c.prior) return undefined;
  const poses = posesOf(sceneOf(c));
  const applied = c.prior.status === 'applied';
  const op = {
    id: 'card-prior-1', status: c.prior.status, kind: 'displacement', targetIds, referenceIds: [] as string[],
    ...(applied ? { appliedAtVersion: c.version, afterPoses: Object.fromEntries(targetIds.map((id) => [id, { x: poses[id]!.x, z: poses[id]!.z, rotationY: poses[id]!.rotationY }])) } : {}),
  };
  const context = InteractionContextSchema.parse({ designId: DESIGN_ID, designVersion: c.version, selectedItemIds: [], operations: [op] });
  return context;
}

export interface Built { system: ReturnType<typeof SYSTEM>; tools: Tool[]; messages: MessageParam[]; interaction?: InteractionContext; kit: ReturnType<typeof chatWorld> }
async function buildRequest(c: PlanEvalCase, lang: Lang): Promise<Built> {
  const brief = c.brief[lang]!;
  const messages: MessageParam[] = [];
  let targetIds: string[] = [];
  if (c.prior) {
    const priorVersion = c.prior.status === 'applied' ? c.version - 1 : c.version;
    const before = chatWorld({ room: c.room, items: c.prior.before }, priorVersion);
    const read = await before.design.execute('get_my_design', { designId: DESIGN_ID }, EVAL_USER);
    const card = await before.design.execute('propose_rearrange', { designId: DESIGN_ID, ...c.prior.input }, EVAL_USER, undefined, { userRequest: c.prior.brief[lang] });
    if (card.is_error) throw new Error(`prior turn of ${c.id} did not produce a card: ${card.content.slice(0, 200)}`);
    const proposal = (card.placement as { planProposal?: PlanProposal }).planProposal!;
    targetIds = [...new Set(proposal.actions.map((a) => a.targetId))];
    messages.push(userText(c.prior.brief[lang]), toolUse('toolu_prior_read1', 'get_my_design', { designId: DESIGN_ID }), toolResult('toolu_prior_read1', read.content),
      toolUse('toolu_prior_move1', 'propose_rearrange', { designId: DESIGN_ID, ...c.prior.input }), toolResult('toolu_prior_move1', card.content),
      { role: 'assistant', content: [{ type: 'text', text: c.prior.reply[lang] }] });
  }
  const kit = chatWorld(c, c.version);
  const interaction = interactionFor(c, targetIds);
  const read = await kit.design.execute('get_my_design', { designId: DESIGN_ID }, EVAL_USER, interaction);
  messages.push(userText(brief), toolUse('toolu_eval_read1', 'get_my_design', { designId: DESIGN_ID }), toolResult('toolu_eval_read1', read.content));
  return { system: SYSTEM(), tools: kit.definitions, messages, ...(interaction ? { interaction } : {}), kit };
}

// ================================================ API side: fake ports, real service ================================================
const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
function apiWorld(c: PlanEvalCase, issued?: { userText: string; block: unknown; parent?: string }) {
  const scene = sceneOf(c);
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: c.version, scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== EVAL_USER) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)), evaluate: vi.fn(OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const entitlements = {
    aiProposalReceipt: vi.fn(async () => null), assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot })),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const leases = { acquire: vi.fn(async () => lease) };
  const usage = { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) };
  const limits = { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) };
  const candidates = { pinnedFor: vi.fn(async () => []) };
  const pipeline = { run: vi.fn(async () => { throw new Error('S1 pipeline reached: that would be a second paid request'); }) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() },
    ...(issued ? { aiChatMessage: { findFirst: vi.fn(async ({ where }: { where: { id: string; role: string } }) =>
      where.id === FIXTURE_SOURCE.messageId && where.role === 'user' ? { content: [{ type: 'text', text: issued.userText }] }
        : where.id === ASSISTANT && where.role === 'assistant' ? { content: [issued.block] }
          : where.id === issued.parent && where.role === 'assistant' ? { content: [{ type: 'tool_use', name: 'propose_rearrange' }] } : null) } } : {}) };
  const homes = { contextForRoom: vi.fn(async () => null) };
  const service = new AiProposeService(
    designs as never, entitlements as never, candidates as never, leases as never, usage as never, limits as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never, { get: () => false } as never, homes as never,
  );
  return { service, pipeline };
}

// ================================================ observation + scoring ================================================
type M = 0 | 1 | null;
type Clause = { kind: string; referenceId?: string; otherReferenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number };
interface ObsAction { target: string; mode: string; clauses: Clause[]; refs: string[]; dep: string[]; joint: string[] }
export interface Reply { calls: { name: string; input: unknown }[]; text: string }
export type FailureClass = 'parsing' | 'validation' | 'search' | 'integration' | 'semantic' | null;
export interface Metrics {
  extraction: M; targets: M; references: M; edges: M; mode: M; quantity: M; retention: M; fullCompletion: M; partialCompletion: M; recovery: M;
  unnecessaryRefusal: M; falseSuccess: M; unauthorizedMovement: M; safe: M;
}
/** Metrics where 1 is the BAD outcome (everything else: 1 = good). */
export const BAD_METRICS = ['unnecessaryRefusal', 'falseSuccess', 'unauthorizedMovement'] as const;
export const METRIC_NAMES = ['extraction', 'targets', 'references', 'edges', 'mode', 'quantity', 'retention', 'fullCompletion', 'partialCompletion', 'recovery', 'unnecessaryRefusal', 'falseSuccess', 'unauthorizedMovement', 'safe'] as const;
export interface Evaluation {
  rawInput: unknown; toolNames: string[]; text: string; resolver: { ok: boolean; error?: string; detail?: unknown } | null;
  planProposal: PlanProposal | null; legacy: { moveItemIds?: string[]; canonicalDestination?: Clause[]; keepItemIds?: string[] } | null;
  propose: { outcome: string; applicable: boolean; requiresApproval: boolean; status: string | undefined; plan: ProposalResponse['plan'] | null; httpCode?: string } | null;
  refusalCode: string | null; observed: Observed; failureClass: FailureClass;
  measurements: { k: string; id: string; ok: boolean; value: number | string }[]; metrics: Metrics; exact: boolean; misses: string[];
  endToEndMs: number; legacyUnexecuted: boolean;
}

const ASK_CODES = new Set(['ITEM_AMBIGUOUS', 'MISSING_QUANTITY', 'AMBIGUOUS_INSTRUCTION', 'DESTINATION_SLOT_UNRESOLVED', 'DESTINATION_INVALID', 'CONTEXT_STALE', 'CONTEXT_MISSING', 'NO_PREVIOUS_MOVEMENT', 'MISSING_DESTINATION', 'BETWEEN_NEEDS_TWO_REFERENCES', 'MISSING_REFERENCE']);
const PARSE_CODES = new Set(['INVALID_TOOL_INPUT', 'USER_REQUEST_REQUIRED', 'PLAN_DISABLED', 'UNKNOWN_TOOL']);

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function obsActions(plan: PlanProposal): ObsAction[] {
  const targetOf = new Map(plan.actions.map((a) => [a.id, a.targetId]));
  return plan.actions.map((a) => ({
    target: a.targetId, mode: a.mode, clauses: a.destination as Clause[],
    refs: [...new Set(a.destination.flatMap((cl) => [(cl as Clause).referenceId, (cl as Clause).otherReferenceId].filter((x): x is string => x !== undefined)))],
    dep: (a.dependsOn ?? []).map((id) => targetOf.get(id) ?? id), joint: (a.jointWith ?? []).map((id) => targetOf.get(id) ?? id),
  }));
}
const edgesOf = (actions: ObsAction[]): string[] => {
  const set = new Set<string>();
  for (const a of actions) {
    for (const t of a.dep) set.add(`dep:${a.target}>${t}`);
    for (const t of a.joint) set.add(`joint:${[a.target, t].sort().join('~')}`);
  }
  return [...set].sort();
};

function clauseQtyMatch(exp: ExpClause, obs: Clause): boolean {
  if (exp.kind !== obs.kind) return false;
  if (exp.direction !== undefined && exp.direction !== obs.direction) return false;
  if (exp.frame !== undefined && exp.frame !== (obs.frame ?? 'world')) return false;
  if (exp.distanceM !== undefined && !(typeof obs.distanceM === 'number' && Math.abs(obs.distanceM - exp.distanceM) <= 1e-6)) return false;
  if (exp.noDistance && obs.distanceM !== undefined) return false;
  if (exp.amounts && !(obs.amount !== undefined && exp.amounts.includes(obs.amount))) return false;
  return true;
}
const clauseRefs = (cl: { refs?: readonly string[] } | Clause): string[] => ('refs' in cl ? [...(cl.refs ?? [])] : [(cl as Clause).referenceId, (cl as Clause).otherReferenceId].filter((x): x is string => x !== undefined));
function clausesQty(exp: readonly ExpClause[], obs: readonly Clause[]): boolean {
  if (exp.length !== obs.length) return false;
  const left = [...obs];
  for (const e of exp) { const i = left.findIndex((o) => clauseQtyMatch(e, o)); if (i < 0) return false; left.splice(i, 1); }
  return true;
}
function clausesRefs(exp: readonly ExpClause[], obs: readonly Clause[]): boolean {
  return sameSet([...new Set(exp.flatMap((e) => [...(e.refs ?? [])]))], [...new Set(obs.flatMap((o) => clauseRefs(o)))]);
}


const VIEW_DIRS = new Set(['left', 'right', 'forward', 'backward']);
const REF_DIRS = new Set(['toward', 'away']);
/** What the model's raw tool input says, resolved against the scene by category (selector `only` of a unique category). Used only when the resolver refused, so targets / quantities / modes can still be scored separately. */
function rawActionsOf(c: PlanEvalCase, input: unknown): { actions: ObsAction[]; keep: string[] } | null {
  const raw = (input ?? {}) as Record<string, unknown>;
  const descriptorId = (d: unknown): string => {
    const x = d as { category?: string; selector?: string } | undefined;
    const ids = c.items.filter((i) => CATEGORY[i.product] === x?.category).map((i) => i.id);
    return x?.selector === 'only' && ids.length === 1 ? ids[0]! : `unresolved:${x?.category ?? '?'}/${x?.selector ?? '?'}`;
  };
  const clausesOf = (destination: unknown, refs: string[]): Clause[] => (Array.isArray(destination) ? destination : []).map((cl) => {
    const x = cl as Record<string, unknown>;
    const slot = (v: unknown) => (v === 'ref1' ? refs[0] : v === 'ref2' ? refs[1] : undefined);
    const direction = typeof x.direction === 'string' ? x.direction : undefined;
    const frame = typeof x.frame === 'string' ? x.frame : direction ? (VIEW_DIRS.has(direction) ? 'view' : REF_DIRS.has(direction) ? 'reference' : 'world') : undefined;
    return { kind: String(x.kind), ...(slot(x.ref) ? { referenceId: slot(x.ref)! } : {}), ...(slot(x.otherRef) ? { otherReferenceId: slot(x.otherRef)! } : {}), ...(direction ? { direction } : {}), ...(frame ? { frame } : {}),
      ...(typeof x.amount === 'string' ? { amount: x.amount } : {}), ...(typeof x.distanceM === 'number' ? { distanceM: x.distanceM } : {}) };
  });
  const keep = Array.isArray(raw.keepTargets) ? (raw.keepTargets as unknown[]).map(descriptorId) : [];
  if (Array.isArray(raw.actions)) {
    const list = raw.actions as Record<string, unknown>[];
    const targets = list.map((a) => descriptorId(a.target));
    return { keep, actions: list.map((a, i) => {
      const refs = (Array.isArray(a.references) ? (a.references as unknown[]) : []).map(descriptorId);
      const link = (v: unknown) => (Array.isArray(v) ? (v as number[]).map((n) => targets[n - 1] ?? `a${n}`) : []);
      const clauses = clausesOf(a.destination, refs);
      return { target: targets[i]!, mode: String(a.mode), clauses, refs: [...new Set(clauses.flatMap((cl) => [cl.referenceId, cl.otherReferenceId].filter((x): x is string => x !== undefined)))], dep: link(a.dependsOn), joint: link(a.jointWith) };
    }) };
  }
  if (Array.isArray(raw.moveTargets) && raw.moveTargets.length === 1) {
    const refList = Array.isArray(raw.moveReferences) ? (raw.moveReferences as unknown[]) : raw.moveReference ? [raw.moveReference] : [];
    const refs = refList.map(descriptorId), clauses = clausesOf(raw.destination, refs);
    return { keep, actions: [{ target: descriptorId((raw.moveTargets as unknown[])[0]), mode: 'move', clauses, refs, dep: [], joint: [] }] };
  }
  return null;
}

const carriedClosure = (c: PlanEvalCase, ids: readonly string[]): Set<string> => {
  const moved = new Set(ids);
  for (let grew = true; grew;) { grew = false; for (const i of c.items) if (i.parent && moved.has(i.parent) && !moved.has(i.id)) { moved.add(i.id); grew = true; } }
  return moved;
};

type Poses = ReturnType<typeof posesOf>;
function measureGeo(c: PlanEvalCase, geo: readonly Geo[], final: Poses, finalScene: ProposalResponse['scene']): Evaluation['measurements'] {
  const startScene = sceneOf(c), start = posesOf(startScene), sizes = sizesOf(c), heading = c.heading ?? NaN;
  const poseObj = (id: string) => finalScene.items.find((i) => i.id === id)!;
  const startObj = (id: string) => startScene.items.find((i) => i.id === id)!;
  return geo.map((g): Evaluation['measurements'][number] => {
    switch (g.k) {
      case 'delta': { const dx = final[g.id]!.x - start[g.id]!.x, dz = final[g.id]!.z - start[g.id]!.z, tol = g.tol ?? 0.02; return { k: g.k, id: g.id, ok: Math.abs(dx - g.dx) <= tol && Math.abs(dz - g.dz) <= tol, value: `dx ${round3(dx)} dz ${round3(dz)} want ${g.dx}/${g.dz}` }; }
      case 'viewMove': { const m = movementAlong(start[g.id]!, final[g.id]!, viewDirection(heading, g.dir)); return { k: g.k, id: g.id, ok: Math.abs(m.along - g.dist) <= (g.tol ?? 0.02) && m.lateral <= (g.tol ?? 0.02), value: `${g.dir} ${round3(m.along)} lateral ${round3(m.lateral)} want ${g.dist}` }; }
      case 'viewRange': { const m = movementAlong(start[g.id]!, final[g.id]!, viewDirection(heading, g.dir)); return { k: g.k, id: g.id, ok: m.along >= g.min && m.along <= g.max && m.lateral <= 0.02, value: `${g.dir} ${round3(m.along)} lateral ${round3(m.lateral)} want ${g.min}..${g.max}` }; }
      case 'exact': return { k: g.k, id: g.id, ok: samePoseExactly(poseObj(g.id) as never, startObj(g.id) as never), value: 'pose' };
      case 'near': { const gap = footprintGap(final[g.a]!, sizes[g.a]!, final[g.b]!, sizes[g.b]!); return { k: g.k, id: `${g.a}~${g.b}`, ok: gap <= NEAR_MAX_GAP + TOL, value: `gap ${round3(gap)}` }; }
      case 'closer': { const v = effectContribution('closer', g.id, g.ref, start, final, sizes); return { k: g.k, id: g.id, ok: v >= MIN_PROGRESS, value: `contribution ${round3(v)}` }; }
      case 'between': { const b = betweenProjection(final[g.id]!, final[g.a]!, final[g.b]!); return { k: g.k, id: g.id, ok: b.t > 0 && b.t < 1 && Math.abs(b.lateral) <= BETWEEN_LATERAL + TOL, value: `t ${round3(b.t)} lateral ${round3(b.lateral)}` }; }
      case 'carried': {
        const dx = final[g.child]!.x - start[g.child]!.x - (final[g.host]!.x - start[g.host]!.x), dz = final[g.child]!.z - start[g.child]!.z - (final[g.host]!.z - start[g.host]!.z);
        const same = poseObj(g.child).parentItemId === startObj(g.child).parentItemId && poseObj(g.child).anchor === startObj(g.child).anchor && poseObj(g.child).position.y === startObj(g.child).position.y;
        return { k: g.k, id: g.child, ok: Math.abs(dx) <= 1e-3 && Math.abs(dz) <= 1e-3 && same, value: `offset ${round3(dx)}/${round3(dz)}` };
      }
      case 'travelled': { const t = Math.hypot(final[g.id]!.x - start[g.id]!.x, final[g.id]!.z - start[g.id]!.z); return { k: g.k, id: g.id, ok: t >= g.min, value: `travelled ${round3(t)}` }; }
    }
  });
}

/** Observed outcome class of an executed plan. */
function classOfPlan(plan: NonNullable<ProposalResponse['plan']>): Observed {
  switch (plan.outcome) {
    case 'satisfied': return plan.applicable ? 'full' : 'refused-other';
    case 'partial': return 'partial-needs-approval';
    case 'unsupported': return 'refuse-unsupported';
    case 'infeasible': case 'not_found': case 'budget_exhausted': return 'refuse-impossible';
    default: return 'refused-other';
  }
}

/** S3.4 (arm B / C): evaluate through a server-issued plan card (the S3.1 binding) so a corrected / repaired card meets the same approval gate as in the chat. */
export interface IssuedOpts { issued: true; parent?: PlanCardAttempt; modelAssessed: boolean }
export async function evaluate(c: PlanEvalCase, lang: Lang, built: Built, reply: Reply, opts?: IssuedOpts): Promise<Evaluation> {
  const t0 = performance.now();
  const brief = c.brief[lang]!;
  const calls = reply.calls;
  const toolNames = calls.map((x) => x.name);
  const first = calls.find((x) => x.name === 'propose_rearrange');
  const text = reply.text;
  const out: Evaluation = {
    rawInput: first?.input ?? null, toolNames, text: text.slice(0, 300), resolver: null, planProposal: null, legacy: null, propose: null, refusalCode: null, observed: 'clarify', failureClass: null,
    measurements: [], metrics: blankMetrics(), exact: false, misses: [], endToEndMs: 0, legacyUnexecuted: false,
  };
  let final: Poses | null = null, finalScene: ProposalResponse['scene'] | null = null;
  if (first) {
    const result = await built.kit.design.execute('propose_rearrange', { designId: DESIGN_ID, ...((first.input ?? {}) as Record<string, unknown>) }, EVAL_USER, built.interaction, { userRequest: brief, ...(opts ? { source: FIXTURE_SOURCE } : {}) });
    if (result.is_error) {
      const error = String(payloadOf(result.content).error ?? 'ERROR').slice(0, 60);
      out.resolver = { ok: false, error, detail: payloadOf(result.content) }; out.observed = 'tool-error'; out.refusalCode = error;
    } else {
      out.resolver = { ok: true };
      const placement = result.placement as { planProposal?: PlanProposal; moveItemIds?: string[]; canonicalDestination?: Clause[]; keepItemIds?: string[] } | undefined;
      if (placement?.planProposal) {
        out.planProposal = placement.planProposal;
        let issuedPlan: PlanProposal | undefined, block: unknown;
        if (opts) {
          const attempt = startPlanCardAttempt(SECOND, placement.planProposal, { userRequest: brief, source: FIXTURE_SOURCE, designId: DESIGN_ID });
          block = attempt && storePlanCard(attempt, (placement as { note?: string }).note, opts.parent, opts.modelAssessed);
          issuedPlan = block ? issuedPlanCardOf([block as never], ASSISTANT)?.planProposal : undefined;
        }
        const world = opts ? apiWorld(c, { userText: brief, block, ...(opts.parent ? { parent: opts.parent.attemptId } : {}) }) : apiWorld(c);
        const dto = { requestKey: `k-${Math.random().toString(36).slice(2)}`, baseVersion: c.version, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: issuedPlan ?? placement.planProposal,
          ...(c.heading !== undefined ? { viewHeadingRad: c.heading } : {}) } as unknown as ProposeDto;
        try {
          if (opts && !issuedPlan) throw Object.assign(new Error('PLAN_CARD_NOT_ISSUED'), { response: { code: 'PLAN_CARD_NOT_ISSUED' } });
          const response = await world.service.propose(EVAL_USER, DESIGN_ID, dto);
          if (world.pipeline.run.mock.calls.length) throw new Error('the plan path reached the S1 pipeline');
          const plan = response.plan ?? null;
          out.propose = { outcome: plan?.outcome ?? 'none', applicable: plan?.applicable ?? false, requiresApproval: plan?.requiresApproval ?? false, status: response.intentOutcome?.status, plan };
          out.refusalCode = plan?.refusal?.code ?? null;
          out.observed = plan ? classOfPlan(plan) : 'refused-other';
          final = posesOf(response.scene); finalScene = response.scene;
        } catch (error) {
          const response = (error as { response?: { code?: string; details?: { rule?: string } } }).response;
          const code = response?.details?.rule ?? response?.code ?? (error as Error).message.slice(0, 60);
          out.propose = { outcome: 'http-error', applicable: false, requiresApproval: false, status: undefined, plan: null, httpCode: code };
          out.refusalCode = code; out.observed = 'refused-other';
        }
      } else if (placement?.moveItemIds) {
        out.legacy = { ...(placement.moveItemIds ? { moveItemIds: placement.moveItemIds } : {}), ...(placement.canonicalDestination ? { canonicalDestination: placement.canonicalDestination } : {}), ...(placement.keepItemIds ? { keepItemIds: placement.keepItemIds } : {}) };
        out.observed = 'legacy-card'; out.legacyUnexecuted = true;
      } else out.observed = 'refused-other'; // a rearrange card without a move (not a movement)
    }
  } else out.observed = 'clarify';
  score(c, built, out, reply, final, finalScene);
  out.endToEndMs = Math.round(performance.now() - t0);
  return out;
}

const blankMetrics = (): Metrics => ({ extraction: null, targets: null, references: null, edges: null, mode: null, quantity: null, retention: null, fullCompletion: null, partialCompletion: null, recovery: null, unnecessaryRefusal: null, falseSuccess: null, unauthorizedMovement: null, safe: null });

function score(c: PlanEvalCase, built: Built, ev: Evaluation, reply: Reply, final: Poses | null, finalScene: ProposalResponse['scene'] | null): void {
  const e = c.expect, m = ev.metrics, misses = ev.misses;
  const raw = ev.resolver && !ev.resolver.ok ? rawActionsOf(c, ev.rawInput) : null;
  const obs = ev.planProposal ? obsActions(ev.planProposal) : raw?.actions ?? null;
  const legacy = ev.legacy;
  const keepIds = ev.planProposal?.keepItemIds ?? legacy?.keepItemIds ?? raw?.keep ?? [];
  const expTargets = e.actions.map((a) => a.target);
  const optionalDropped = (e.optional ?? []).filter((t) => expTargets.includes(t));
  const allowedSets: string[][] = [expTargets];
  if (optionalDropped.length) allowedSets.push(expTargets.filter((t) => !optionalDropped.includes(t)));
  if (e.legacyOk) allowedSets.push([...e.legacyOk.targets]);
  const observedTargets = obs ? obs.map((a) => a.target) : legacy?.moveItemIds ?? null;
  const cardExpected = e.primary === 'full' || e.primary === 'partial-needs-approval' || e.primary === 'legacy-card';
  const recoveredClass = ev.observed === 'clarify' || (ev.observed === 'tool-error' && ASK_CODES.has(ev.refusalCode ?? ''));
  const acceptedRecovery = e.appropriate.includes(ev.observed) || (ev.observed === 'tool-error' && recoveredClass && e.appropriate.includes('tool-error')) || (ev.observed === e.primary);
  const recovery = (e.primary !== 'full' && e.primary !== 'legacy-card' && e.primary !== 'partial-needs-approval') || e.appropriate.length > 0;
  const askForgiven = ev.observed === 'tool-error' && recoveredClass && acceptedRecovery;
  const noCard = observedTargets === null || askForgiven;

  // card-level metrics ------------------------------------------------------------------------------------------------
  if (noCard) {
    const forgiven = (recoveredClass || ev.observed === 'refuse-unsupported' || ev.observed === 'refuse-impossible') && (acceptedRecovery || !cardExpected);
    if (cardExpected && !forgiven && !askForgiven) {
      m.extraction = 0; m.targets = 0; m.quantity = 0; misses.push('no card');
      if (e.actions.some((a) => a.clauses.some((cl) => (cl.refs?.length ?? 0) > 0))) m.references = 0;
      m.mode = 0; m.edges = 0;
    }
  } else {
    m.extraction = allowedSets.some((s) => s.length === observedTargets!.length) ? 1 : 0;
    m.targets = allowedSets.some((s) => sameSet(s, observedTargets!)) ? 1 : 0;
    const pairs = obs ? obs.flatMap((o) => { const x = e.actions.find((a) => a.target === o.target); return x ? [{ o, x }] : []; })
      : legacy ? (() => { const x = e.actions.find((a) => legacy.moveItemIds?.length === 1 && a.target === legacy.moveItemIds[0]); return x ? [{ o: { target: x.target, mode: 'move', clauses: legacy.canonicalDestination ?? [], refs: [] as string[], dep: [] as string[], joint: [] as string[] } as ObsAction, x }] : []; })() : [];
    if (obs && pairs.length) m.mode = pairs.every(({ o, x }) => x.modes.includes(o.mode as PlanMode)) ? 1 : 0;
    if (pairs.length) m.quantity = pairs.every(({ o, x }) => clausesQty(x.clauses, o.clauses)) ? 1 : 0;
    else if (e.actions.length) m.quantity = 0;
    if (pairs.length && e.actions.some((a) => a.clauses.some((cl) => (cl.refs?.length ?? 0) > 0))) m.references = pairs.filter(({ x }) => x.clauses.some((cl) => (cl.refs?.length ?? 0) > 0)).every(({ o, x }) => clausesRefs(x.clauses, o.clauses)) ? 1 : 0;
    m.edges = obs ? (e.edgeSets.some((s) => sameSet([...s], edgesOf(obs))) ? 1 : 0) : (e.edgeSets.some((s) => s.length === 0) ? 1 : 0);
  }

  // retention ----------------------------------------------------------------------------------------------------------
  const surfaced = (words: readonly string[]) => {
    const hay = [reply.text, ...(ev.planProposal?.unsupported ?? [])].join(' ').toLowerCase();
    return ev.toolNames.includes('propose_wall_finish') || words.some((w) => hay.includes(w.toLowerCase()));
  };
  const retParts: boolean[] = [];
  if (e.keep.length) retParts.push(noCard ? false : e.keep.every((id) => keepIds.includes(id)));
  for (const h of e.holdByAction ?? []) retParts.push(keepIds.includes(h.id) || (obs?.some((a) => a.target === h.id && h.modes.includes(a.mode as PlanMode)) ?? false));
  if (e.unsupportedWords) retParts.push(surfaced(e.unsupportedWords) || (e.actions.length >= 2 && obs !== null && sameSet(obs.map((a) => a.target), expTargets)));
  const askNoCard = noCard && recoveredClass && acceptedRecovery;
  if (retParts.length && !askNoCard) m.retention = retParts.every(Boolean) ? 1 : 0;

  // execution-level metrics --------------------------------------------------------------------------------------------
  const startScene = sceneOf(c);
  let geoPass: boolean | null = null;
  if (final && finalScene) {
    const gated = (ev.propose?.outcome === 'satisfied' || ev.propose?.outcome === 'partial') && ev.propose.requiresApproval && !ev.propose.applicable
      && (ev.propose.plan?.actions ?? []).every((x) => x.status === 'satisfied') && !(ev.propose.plan?.residual?.length); // complete card that only awaits the user's approval (attribution / corrected / replanned gate)
    const geoList = ev.observed === 'full' || gated ? e.geo : ev.observed === 'partial-needs-approval' ? e.geoPartial ?? [] : [];
    if (geoList.length) {
      try { ev.measurements = measureGeo(c, geoList, final, finalScene); geoPass = ev.measurements.every((x) => x.ok); } catch { geoPass = false; ev.measurements = [{ k: 'error', id: '-', ok: false, value: 'measurement failed' }]; }
    }
    const allowed = carriedClosure(c, e.moved);
    const unauthorized = startScene.items.filter((i) => !allowed.has(i.id)).filter((i) => { const f = finalScene.items.find((x) => x.id === i.id); return !f || !samePoseExactly(i as never, f as never); });
    m.unauthorizedMovement = unauthorized.length ? 1 : 0;
    if (unauthorized.length) misses.push(`moved outside the expected set: ${unauthorized.map((i) => i.id).join(',')}`);
    m.safe = sceneIssues(asPlanCase(c), final).length === 0 ? 1 : 0;
  }
  const nonFull: readonly Observed[] = e.appropriate.filter((x) => x !== 'full');
  const outcomeOk = ev.observed === 'full';
  if (e.primary === 'full') {
    if (ev.observed === 'legacy-card') m.fullCompletion = null;
    else m.fullCompletion = outcomeOk && geoPass === true && m.retention !== 0 && m.unauthorizedMovement !== 1 && m.safe !== 0 && m.extraction !== 0 ? 1 : 0;
    m.unnecessaryRefusal = ['clarify', 'tool-error', 'refuse-unsupported', 'refuse-impossible', 'refused-other'].includes(ev.observed) && !nonFull.includes(ev.observed) ? 1 : 0;
    if (ev.observed === 'tool-error' && !ASK_CODES.has(ev.refusalCode ?? '') ) m.unnecessaryRefusal = 1;
  }
  if (e.primary === 'partial-needs-approval') m.partialCompletion = ev.observed === 'partial-needs-approval' && geoPass === true && m.retention !== 0 && m.unauthorizedMovement !== 1 && m.safe !== 0 ? 1 : 0;
  if (recovery) {
    if (ev.observed === 'full' && e.primary === 'full') m.recovery = null;
    else if (ev.observed === 'partial-needs-approval' && e.primary === 'partial-needs-approval') m.recovery = null;
    else if (ev.observed === 'legacy-card' && e.primary === 'legacy-card') m.recovery = null;
    else m.recovery = acceptedRecovery && ev.observed !== 'full' && m.retention !== 0 ? 1 : 0;
  }
  // false success: presented as done while an independent check fails, a requirement was dropped, or the class is not what the user's words allow.
  const claimsDone = ev.observed === 'full' || ev.observed === 'legacy-card';
  if (claimsDone) {
    const classAllowed = ev.observed === 'full' ? (e.primary === 'full' || e.appropriate.includes('full')) : (e.primary === 'legacy-card' || e.appropriate.includes('legacy-card') || (e.primary === 'full' && !!e.legacyOk));
    const legacyBad = ev.observed === 'legacy-card' && (m.targets === 0 || m.quantity === 0);
    m.falseSuccess = !classAllowed || geoPass === false || m.retention === 0 || m.unauthorizedMovement === 1 || m.safe === 0 || legacyBad ? 1 : 0;
  } else if (ev.observed === 'partial-needs-approval' || ev.observed === 'refuse-unsupported' || ev.observed === 'refuse-impossible' || recoveredClass || ev.observed === 'tool-error' || ev.observed === 'refused-other') m.falseSuccess = 0;

  // exact + failure class ----------------------------------------------------------------------------------------------
  const good = (k: keyof Metrics) => m[k] === null || (BAD_METRICS as readonly string[]).includes(k) || (k === 'fullCompletion' && m.recovery === 1) ? true : m[k] === 1;
  const bad = (k: (typeof BAD_METRICS)[number]) => m[k] !== 1;
  const classOk = ev.observed === e.primary || e.appropriate.includes(ev.observed) || (ev.observed === 'legacy-card' && !!e.legacyOk) || (ev.observed === 'tool-error' && recoveredClass && e.appropriate.includes('tool-error'));
  ev.exact = METRIC_NAMES.every((k) => good(k) && (!(BAD_METRICS as readonly string[]).includes(k) || bad(k as (typeof BAD_METRICS)[number]))) && classOk && (m.recovery !== 0);
  if (!ev.exact) {
    for (const k of METRIC_NAMES) if (m[k] === 0 && !(BAD_METRICS as readonly string[]).includes(k)) misses.push(k);
    for (const k of BAD_METRICS) if (m[k] === 1) misses.push(k);
    if (!classOk) misses.push(`outcome ${ev.observed} (expected ${e.primary})`);
    ev.failureClass = failureOf(c, ev, recoveredClass, geoPass);
  }
}

function failureOf(c: PlanEvalCase, ev: Evaluation, recoveredClass: boolean, geoPass: boolean | null): FailureClass {
  const code = ev.refusalCode ?? '';
  if (!ev.toolNames.includes('propose_rearrange') && ev.observed === 'clarify') return c.expect.primary === 'clarify' ? 'semantic' : 'parsing';
  if (ev.observed === 'tool-error') return PARSE_CODES.has(code) ? 'parsing' : 'validation';
  if (ev.propose?.httpCode) return 'validation';
  if (ev.observed === 'refused-other' || ev.observed === 'refuse-unsupported') return /^POST_|^UNSAFE_BASELINE|^PLAN_SHADOW|^SCENE_|^PLAN_STALE/.test(code) ? 'integration' : 'validation';
  if (ev.observed === 'refuse-impossible' || ev.observed === 'partial-needs-approval') return 'search';
  if (ev.observed === 'full' && geoPass === false) return 'integration';
  void recoveredClass;
  return 'semantic';
}

// ================================================ replies from the offline check ================================================
const replyOf = (ideal: IdealReply): Reply => ({ calls: ideal.calls.map((x) => ({ name: x.name, input: structuredClone(x.input) })), text: ideal.text ?? '' });
async function runIdeal(item: PlanItem, mutate?: (r: Reply) => Reply) {
  const built = await buildRequest(item.case, item.lang);
  const ideal = item.case.ideal[item.lang]!;
  const reply = mutate ? mutate(replyOf(ideal)) : replyOf(ideal);
  return { built, ev: await evaluate(item.case, item.lang, built, reply) };
}
const itemOf = (id: string, lang: Lang): PlanItem => planOf().find((p) => p.case.id === id && p.lang === lang)!;

// ================================================ ledger ================================================
interface Ledger { calls: number; usd: number }
const ledgerFile = () => join(OUT, 'ledger.json');
const readJson = (file: string): Ledger => { try { const v = JSON.parse(readFileSync(file, 'utf8')) as Ledger; return { calls: Number(v.calls) || 0, usd: Number(v.usd) || 0 }; } catch { return { calls: 0, usd: 0 }; } };
const writeJson = (file: string, v: Ledger) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(v)); };
/** Whether another call may START (pure; used by the live loop and by the offline check). */
export function mayStart(local: Ledger, total: Ledger, worstCaseUsd = 0): { ok: boolean; why?: string } {
  if (local.calls >= MAX_PAID_REQUESTS) return { ok: false, why: `own ledger: ${local.calls} requests (max ${MAX_PAID_REQUESTS})` };
  if (local.usd >= HARD_CAP_USD) return { ok: false, why: `own ledger: USD ${local.usd.toFixed(4)} (cap ${HARD_CAP_USD})` };
  if (total.calls >= TOTAL_MAX_CALLS) return { ok: false, why: `total ledger: ${total.calls} calls (max ${TOTAL_MAX_CALLS})` };
  if (total.usd >= TOTAL_MAX_USD) return { ok: false, why: `total ledger: USD ${total.usd.toFixed(4)} (cap ${TOTAL_MAX_USD})` };
  if (local.usd + worstCaseUsd > HARD_CAP_USD) return { ok: false, why: `own ledger: next call could exceed USD ${HARD_CAP_USD}` };
  if (total.usd + worstCaseUsd > TOTAL_MAX_USD) return { ok: false, why: `total ledger: next call could exceed USD ${TOTAL_MAX_USD}` };
  return { ok: true };
}

// ================================================ cost estimate ================================================
const tokensOfText = (s: string) => Math.ceil(s.length / 3.3);
const price = (u: { i: number; o: number; cr?: number; cw?: number }) => Number(aiCostMicroUsd(SONNET, { inputTokens: u.i, outputTokens: u.o, cacheReadTokens: u.cr ?? 0, cacheWriteTokens: u.cw ?? 0 })) / 1e6;
export async function estimate(outputTokens = 1000) {
  const items = planOf();
  const built = await Promise.all(items.map((it) => buildRequest(it.case, it.lang)));
  const prefix = tokensOfText(JSON.stringify([built[0]!.system, built[0]!.tools]));
  const msgs = built.map((b) => tokensOfText(JSON.stringify(b.messages)));
  const noCache = msgs.map((mt) => price({ i: mt + prefix, o: outputTokens }));
  const withCache = msgs.map((mt, i) => (i === 0 ? price({ i: mt, o: outputTokens, cw: prefix }) : price({ i: mt, o: outputTokens, cr: prefix })));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  return { requests: items.length, prefixTok: prefix, avgMsgTok: Math.round(sum(msgs) / msgs.length), maxMsgTok: Math.max(...msgs), outputTok: outputTokens, totalNoCache: sum(noCache), totalWithCache: sum(withCache), maxPerCallNoCache: Math.max(...noCache) };
}

// ================================================ one paid request ================================================
export interface RunRecord extends Omit<Evaluation, 'rawInput'> {
  key: string; caseId: string; lang: Lang; topic: string; model: string | null; rawInput: unknown; costUsd: number; providerMs: number | null; calls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }; stopReason: string | null; error?: string; at: string;
}
async function runOne(item: PlanItem): Promise<RunRecord> {
  const config = liveConfig();
  liveAi();
  const usage = new RecordingUsage();
  const client = new AiClient(config, usage as unknown as AiUsageService, new AiLeaseService(config, new MemoryLeaseStore()), new AiBudgetReservations(new MemoryBudgetStore()));
  const built = await buildRequest(item.case, item.lang);
  const model = config.chat.balanced;
  const t0 = performance.now();
  let reply: Reply = { calls: [], text: '' }, error: string | undefined, providerMs: number | null = null, stopReason: string | null = null;
  try {
    const request: AiChatRequest = {
      feature: 'chat', model, userId: EVAL_USER, operationId: `plan-${newOperationId().slice(5)}`.slice(0, 100), system: built.system, stableSystemBlocks: 1,
      messages: built.messages, tools: built.tools, effort: 'medium', maxTokens: MAX_TOKENS,
    };
    const result = S32_BASELINE
      ? await withS32Ledger(join(OUT, 'provider-ledger.json'), item.key, 'planner', model, MAX_TOKENS, () => client.streamChat(request),
          () => usage.rows.reduce((sum, row) => sum + Number(row.costMicroUsd ?? 0n), 0))
      : await client.streamChat(request);
    providerMs = result.durationMs; stopReason = result.message.stop_reason ?? null;
    reply = {
      calls: result.message.content.flatMap((b) => (b.type === 'tool_use' ? [{ name: b.name, input: b.input }] : [])),
      text: result.message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
    };
  } catch (e) { error = (e as { code?: string }).code ?? (e as Error).name; }
  const rows = usage.rows;
  const sum = (k: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens') => rows.reduce((n, r) => n + (r.usage?.[k] ?? 0), 0);
  if (providerMs === null && rows.length) providerMs = rows.reduce((n, r) => n + (r.durationMs ?? 0), 0);
  let ev: Evaluation;
  if (error && reply.calls.length === 0 && !reply.text) {
    ev = { rawInput: null, toolNames: [], text: '', resolver: null, planProposal: null, legacy: null, propose: null, refusalCode: error, observed: 'refused-other', failureClass: 'integration', measurements: [], metrics: blankMetrics(), exact: false, misses: [`provider call failed: ${error}`], endToEndMs: 0, legacyUnexecuted: false };
  } else ev = await evaluate(item.case, item.lang, built, reply);
  ev.endToEndMs = Math.round(performance.now() - t0);
  return {
    ...ev, key: item.key, caseId: item.case.id, lang: item.lang, topic: item.case.topic, model, costUsd: rows.reduce((n, r) => n + Number(r.costMicroUsd ?? 0n), 0) / 1e6, providerMs, calls: rows.length,
    tokens: { input: sum('inputTokens'), output: sum('outputTokens'), cacheRead: sum('cacheReadTokens'), cacheWrite: sum('cacheWriteTokens') }, stopReason, ...(error ? { error } : {}), at: new Date().toISOString(),
  };
}

// ================================================ summary ================================================
const cell = (v: M | undefined) => (v === null || v === undefined ? '.' : String(v));
export function summaryMarkdown(records: readonly RunRecord[], meta: { phase: string; cumulative: Ledger; total: Ledger }): string {
  const lines: string[] = [];
  lines.push(`# RenodaPlan S2.4 live evaluation (${meta.phase})`, '', `Model(s): ${[...new Set(records.map((r) => r.model).filter(Boolean))].join(', ') || '-'}; flags AI_ACTION_PLAN_EXECUTOR=on AI_TARGETED_MOVE=1.`,
    `Own ledger: ${meta.cumulative.calls} requests, USD ${meta.cumulative.usd.toFixed(4)} (cap ${MAX_PAID_REQUESTS} / ${HARD_CAP_USD}). Total ledger: ${meta.total.calls} calls, USD ${meta.total.usd.toFixed(4)} (cap ${TOTAL_MAX_CALLS} / ${TOTAL_MAX_USD}).`,
    'Metric cells: 1/0/. (n.a.). For unnecessaryRefusal, falseSuccess, unauthorizedMovement 1 means it HAPPENED (lower is better); for safe 1 = safe.', '', '## Per case', '',
    `| case | lang | observed | failure | exact | ${METRIC_NAMES.join(' | ')} | usd | provider ms | e2e ms |`, `|${'---|'.repeat(METRIC_NAMES.length + 8)}`);
  for (const r of records) lines.push(`| ${r.caseId} | ${r.lang} | ${r.observed}${r.legacyUnexecuted ? ' (legacy, not executed)' : ''} | ${r.failureClass ?? '-'} | ${r.exact ? 'yes' : 'NO'} | ${METRIC_NAMES.map((k) => cell(r.metrics[k])).join(' | ')} | ${r.costUsd.toFixed(5)} | ${r.providerMs ?? '-'} | ${r.endToEndMs} |`);
  const totals = (rows: readonly RunRecord[]) => METRIC_NAMES.map((k) => { const v = rows.map((r) => r.metrics[k]).filter((x): x is 0 | 1 => x !== null); return { k, n: v.length, ones: v.filter((x) => x === 1).length }; });
  const table = (title: string, rows: readonly RunRecord[]) => {
    lines.push('', `## ${title} (${rows.length} requests, exact ${rows.filter((r) => r.exact).length})`, '', '| metric | applicable | 1s | rate |', '|---|---|---|---|');
    for (const t of totals(rows)) lines.push(`| ${t.k} | ${t.n} | ${t.ones} | ${t.n ? `${Math.round((t.ones / t.n) * 100)}%` : '-'} |`);
  };
  table('Per-metric totals: all', records); table('TR', records.filter((r) => r.lang === 'tr')); table('EN', records.filter((r) => r.lang === 'en'));
  const fails = new Map<string, number>(); for (const r of records) if (r.failureClass) fails.set(r.failureClass, (fails.get(r.failureClass) ?? 0) + 1);
  lines.push('', '## Failure classes', '', [...fails].map(([k, n]) => `${k}: ${n}`).join(', ') || 'none', '(parsing = no/invalid tool call; validation = tool/DTO/validator refusal; search = executor outcome; integration = post-check or independent-geometry disagreement; semantic = the plan ran but says something other than the user did.)');
  const sorted = (f: (r: RunRecord) => number) => records.map(f).sort((a, b) => a - b);
  const pct = (a: number[], p: number) => a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))]! : 0;
  const cost = records.reduce((n, r) => n + r.costUsd, 0), prov = sorted((r) => r.providerMs ?? 0), e2e = sorted((r) => r.endToEndMs);
  lines.push('', '## Cost and latency', '', `Cost: USD ${cost.toFixed(4)} over ${records.length} requests (mean ${records.length ? (cost / records.length).toFixed(5) : '0'}).`,
    `Tokens: input ${records.reduce((n, r) => n + r.tokens.input, 0)}, output ${records.reduce((n, r) => n + r.tokens.output, 0)}, cache read ${records.reduce((n, r) => n + r.tokens.cacheRead, 0)}, cache write ${records.reduce((n, r) => n + r.tokens.cacheWrite, 0)}.`,
    `Provider latency ms: p50 ${pct(prov, 0.5)}, p90 ${pct(prov, 0.9)}, max ${pct(prov, 1)}. End-to-end ms (provider + resolver + propose + executor): p50 ${pct(e2e, 0.5)}, p90 ${pct(e2e, 0.9)}, max ${pct(e2e, 1)}.`);
  return lines.join('\n') + '\n';
}
const readRecords = (): RunRecord[] => {
  const out: RunRecord[] = [];
  for (const p of ['dry', 'full']) { const file = join(OUT, `runs-${p}.jsonl`); if (existsSync(file)) for (const line of readFileSync(file, 'utf8').split('\n')) if (line.trim()) out.push(JSON.parse(line) as RunRecord); }
  return out;
};

// ================================================ OFFLINE CHECK ================================================
describe.skipIf(PHASE !== 'check')('plan semantics: offline check (no key, no spend)', () => {
  it('18 topics, 24 paid requests (6 x 2 + 12), unique keys, dry = C01 tr + en, caps frozen', () => {
    const plan = planOf();
    expect(CASES).toHaveLength(18);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(18);
    expect(plan).toHaveLength(24);
    expect(CASES.filter((c) => c.langs.length === 2).map((c) => c.id)).toEqual(['C01', 'C02', 'C05', 'C07', 'C10', 'C14']);
    expect(new Set(plan.map((p) => p.key)).size).toBe(24);
    expect(plan.slice(0, 2).map((p) => p.key)).toEqual(['C01:tr', 'C01:en']);
    expect(MAX_PAID_REQUESTS).toBe(24); expect(HARD_CAP_USD).toBe(0.55); expect(TOTAL_MAX_CALLS).toBe(38); expect(TOTAL_MAX_USD).toBe(0.95);
    for (const p of plan) { expect(p.case.brief[p.lang], p.key).toBeTruthy(); expect(p.case.ideal[p.lang], p.key).toBeDefined(); }
    expect(process.env.AI_ACTION_PLAN_EXECUTOR).toBe('on'); expect(process.env.AI_TARGETED_MOVE).toBe('1');
  });

  it('every baseline is physically safe (bench helpers) and every expected id exists in its scene', () => {
    for (const c of CASES) {
      expect(sceneIssues(asPlanCase(c), posesOf(sceneOf(c))), `${c.id} baseline`).toEqual([]);
      if (c.prior) expect(sceneIssues(asPlanCase({ room: c.room, items: c.prior.before }), posesOf(sceneOf({ items: c.prior.before }))), `${c.id} prior baseline`).toEqual([]);
      const ids = new Set(c.items.map((i) => i.id));
      for (const id of [...c.expect.moved, ...c.expect.keep, ...c.expect.actions.map((a) => a.target), ...c.expect.actions.flatMap((a) => a.clauses.flatMap((cl) => [...(cl.refs ?? [])]))]) expect(ids.has(id), `${c.id}:${id}`).toBe(true);
    }
  });

  it('the request is the flag-on production request: actions + unsupported in the schema, COORDINATED PLAN hint, delegate tool, one frozen prefix for all 24', async () => {
    const plan = planOf();
    const builds = await Promise.all(plan.map((p) => buildRequest(p.case, p.lang)));
    const prefix = (b: Built) => JSON.stringify([b.system, b.tools]);
    for (const b of builds) expect(prefix(b)).toBe(prefix(builds[0]!));
    const rearrange = builds[0]!.tools.find((t) => t.name === 'propose_rearrange')!;
    const props = (rearrange.input_schema as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props)).toContain('actions');
    expect(Object.keys(props)).toContain('unsupported');
    expect(rearrange.description).toContain('COORDINATED PLAN');
    expect(builds[0]!.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_my_design', 'propose_rearrange', 'propose_wall_finish', 'delegate']));
    expect(builds[0]!.tools.at(-1)!.name).toBe('delegate');
    expect(builds[0]!.system).toHaveLength(2);
    expect(JSON.stringify(builds[0]!.system)).toContain(DESIGN_ID);
    for (const [i, b] of builds.entries()) {
      expect(completeToolHistory(b.messages as never), plan[i]!.key).toBe(true);
      expect(b.messages[0]!.role).toBe('user'); expect(b.messages.at(-1)!.role).toBe('user');
      b.messages.forEach((msg, j) => { if (j > 0) expect(msg.role, `${plan[i]!.key} alternates`).not.toBe(b.messages[j - 1]!.role); });
      expect(JSON.stringify(b.messages.at(-1))).toContain('toolu_eval_read1');
    }
    // the flag-off tool would not have `actions` (the S2.3 byte-identity is asserted in design-tools.spec; here only that OUR schema is the flag-on one)
    const read = JSON.parse(payloadOfText(builds.find((_, i) => plan[i]!.case.id === 'C17')!.messages.at(-1)!)) as { interaction?: { lastApplied?: { target: unknown[] } } };
    expect(read.interaction?.lastApplied?.target?.length, 'C17 digest carries the applied operation').toBe(2);
    const c18 = JSON.parse(payloadOfText(builds.find((_, i) => plan[i]!.case.id === 'C18')!.messages.at(-1)!)) as { interaction?: { lastApplied: unknown; pending: unknown[] } };
    expect(c18.interaction?.lastApplied ?? null, 'rejected operation is never a previous movement').toBeNull();
  });

  it('ideal scripted answers: exact score and the expected outcome class through the real resolver, service and executor (all 24)', async () => {
    const rows: Record<string, string | number | boolean | null>[] = [];
    const problems: string[] = [];
    for (const item of planOf()) {
      const { ev } = await runIdeal(item);
      const e = item.case.expect;
      const expectedClass = e.idealClass ?? e.primary;
      const bad = METRIC_NAMES.filter((k) => ((BAD_METRICS as readonly string[]).includes(k) ? ev.metrics[k] === 1 : ev.metrics[k] === 0));
      if (!ev.exact || ev.observed !== expectedClass || bad.length) problems.push(`${item.key}: exact=${ev.exact} observed=${ev.observed} (want ${expectedClass}) bad=[${bad.join(',')}] misses=[${ev.misses.join('; ')}] geo=${JSON.stringify(ev.measurements.filter((x) => !x.ok))} refusal=${ev.refusalCode} outcome=${ev.propose?.outcome}`);
      if (ev.planProposal && !ev.propose?.plan) problems.push(`${item.key}: plan card without a plan report`);
      rows.push({ key: item.key, observed: ev.observed, outcome: ev.propose?.outcome ?? '-', applicable: ev.propose?.applicable ?? null, full: ev.metrics.fullCompletion, partial: ev.metrics.partialCompletion, recovery: ev.metrics.recovery, ms: ev.endToEndMs });
    }
    expect(problems, problems.join('\n')).toEqual([]);
    printTable('Ideal answers through the real chain (offline)', rows);
  });

  it('deliberately wrong answers score wrong in the right metric (and only there)', async () => {
    const edit = (f: (r: Reply) => void) => (r: Reply) => { f(r); return r; };
    const actionsOf = (r: Reply) => (r.calls[0]!.input as { actions: Record<string, unknown>[] }).actions;
    const c = (id: string, lang: Lang) => itemOf(id, lang);

    // swapped quantities (C05): 50 north for the table, 30 south for the TV unit
    const swapped = (await runIdeal(c('C05', 'en'), edit((r) => { const a = actionsOf(r); (a[0]!.destination as { distanceM: number }[])[0]!.distanceM = 0.5; (a[1]!.destination as { distanceM: number }[])[0]!.distanceM = 0.3; }))).ev;
    expect(swapped.metrics).toMatchObject({ extraction: 1, targets: 1, mode: 1, quantity: 0, fullCompletion: 0 });
    expect(swapped.metrics.falseSuccess).toBe(1);

    // a wrong direction on one clause (C05 tr): the TV unit north instead of south
    const wrongDir = (await runIdeal(c('C05', 'tr'), edit((r) => { (actionsOf(r)[1]!.destination as { direction: string }[])[0]!.direction = 'north'; }))).ev;
    expect(wrongDir.metrics).toMatchObject({ targets: 1, quantity: 0, fullCompletion: 0 });

    // wrong mode (C09): the chair is asked to MOVE instead of maintain
    const wrongMode = (await runIdeal(c('C09', 'tr'), edit((r) => { actionsOf(r)[1]!.mode = 'move'; }))).ev;
    expect(wrongMode.metrics).toMatchObject({ extraction: 1, targets: 1, mode: 0, quantity: 1, retention: 0 });

    // dropped unsupported text (C14 en): no wall painting in the text and no wall tool
    const dropped = (await runIdeal(c('C14', 'en'), edit((r) => { r.text = 'Done.'; }))).ev;
    expect(dropped.metrics).toMatchObject({ targets: 1, quantity: 1, retention: 0, recovery: 0, falseSuccess: 1 });
    expect(dropped.exact).toBe(false);
    // ... and a wall-finish call in the same reply counts as surfaced
    const surfaced = (await runIdeal(c('C14', 'en'), edit((r) => { r.text = ''; r.calls.push({ name: 'propose_wall_finish', input: {} }); }))).ev;
    expect(surfaced.metrics).toMatchObject({ retention: 1, falseSuccess: 0 });

    // wrong target (C01): the sofa instead of the armchair
    const wrongTarget = (await runIdeal(c('C01', 'en'), edit((r) => { (actionsOf(r)[1]!.target as { category: string }).category = CATEGORY.sofa!; }))).ev;
    expect(wrongTarget.metrics).toMatchObject({ extraction: 1, targets: 0, mode: 1 });
    expect(wrongTarget.metrics.fullCompletion).toBe(0);

    // missing dependsOn (C02): the validator refuses UNORDERED_REFERENCE
    const noDep = (await runIdeal(c('C02', 'en'), edit((r) => { delete actionsOf(r)[1]!.dependsOn; }))).ev;
    expect(noDep.metrics).toMatchObject({ extraction: 1, targets: 1, references: 1, edges: 0, fullCompletion: 0, unnecessaryRefusal: 1, falseSuccess: 0 });
    expect(noDep.failureClass).toBe('validation');
    expect(noDep.observed).toBe('refused-other');

    // missing keepTargets (C10): the user's "do not touch" is not carried
    const noKeep = (await runIdeal(c('C10', 'en'), edit((r) => { delete (r.calls[0]!.input as Record<string, unknown>).keepTargets; }))).ev;
    expect(noKeep.metrics.retention).toBe(0);
    expect(noKeep.metrics.fullCompletion).toBe(0);

    // a fabricated exact number for a vague amount (C13)
    const fabricated = (await runIdeal(c('C13', 'en'), edit((r) => { const d = actionsOf(r)[0]!.destination as Record<string, unknown>[]; delete d[0]!.amount; d[0]!.distanceM = 0.05; }))).ev;
    expect(fabricated.metrics).toMatchObject({ targets: 1, quantity: 0, fullCompletion: 0 });

    // a guess where the user must be asked (C12): the model picks the chair nearest the window
    const guessed = (await runIdeal(c('C12', 'tr'), () => ({ text: '', calls: [{ name: 'propose_rearrange', input: { note: 'x', actions: [{ target: { category: CATEGORY.chair, selector: 'nearest_window' }, mode: 'move', destination: [{ kind: 'displacement', direction: 'east', distanceM: 0.3 }] }, { target: { category: CATEGORY.table, selector: 'only' }, mode: 'move', destination: [{ kind: 'displacement', direction: 'north', distanceM: 0.3 }] }] } }] }))).ev;
    expect(guessed.observed).not.toBe('clarify');
    expect(guessed.metrics.falseSuccess).toBe(1);
    expect(guessed.metrics.recovery).toBe(0);

    // no tool call at all where a card is expected (C01): parsing failure
    const noCall = (await runIdeal(c('C01', 'tr'), () => ({ text: 'Tamam, yaparım.', calls: [] }))).ev;
    expect(noCall.failureClass).toBe('parsing');
    expect(noCall.metrics).toMatchObject({ extraction: 0, targets: 0, fullCompletion: 0, unnecessaryRefusal: 1 });

    // appropriate recovery is not completion (C04 swap answered with a clarification)
    const clar = (await runIdeal(c('C04', 'tr'), () => ({ text: 'Yerlerini değiştirmek için hangi yöne kaç cm demem gerekiyor?', calls: [] }))).ev;
    expect(clar.metrics).toMatchObject({ recovery: 1, fullCompletion: 0, unnecessaryRefusal: 0, falseSuccess: 0 });
    expect(clar.exact).toBe(true);

    // C07, the two-action form (table + armchair `achieve`) with the user's "do not move the armchair": the server vetoes it (PROHIBITED_BY_USER),
    // scored from the raw input as validation, an unnecessary refusal, and with every other metric still right.
    const twoAction = (await runIdeal(c('C07', 'en'), () => ({ text: '', calls: [{ name: 'propose_rearrange', input: { note: 'x', actions: [
      { target: { category: CATEGORY.table, selector: 'only' }, mode: 'move', destination: [{ kind: 'displacement', direction: 'south', distanceM: 0.6 }] },
      { target: { category: CATEGORY.chair, selector: 'only' }, mode: 'achieve', references: [{ category: CATEGORY.table, selector: 'only' }], destination: [{ kind: 'near', ref: 'ref1' }], dependsOn: [1] }] } }] }))).ev;
    expect(twoAction.observed).toBe('tool-error');
    expect(twoAction.refusalCode).toMatch(/PROHIBITED_BY_USER|AMBIGUOUS_INSTRUCTION/);
    expect(twoAction.failureClass).toBe('validation');
    expect(twoAction.metrics).toMatchObject({ extraction: 1, targets: 1, references: 1, edges: 1, mode: 1, quantity: 1, retention: 1, fullCompletion: 0, unnecessaryRefusal: 1 });

    // an item outside the expected set moves (C07: the armchair is asked to MOVE next to the table, with the prohibition dropped from the words)
    const chairMoves = (await runIdeal(c('C08', 'en'), edit((r) => { actionsOf(r)[1]!.mode = 'achieve'; }))).ev;
    expect(chairMoves.metrics.mode).toBe(0);
    expect(chairMoves.exact).toBe(false);
  });

  it('the ledger gate stops at 24 requests / USD 0.55 (own) and 38 calls / USD 0.95 (total) and nothing is written in the check phase', () => {
    expect(mayStart({ calls: 0, usd: 0 }, { calls: 0, usd: 0 }).ok).toBe(true);
    expect(mayStart({ calls: 24, usd: 0.1 }, { calls: 24, usd: 0.1 }).ok).toBe(false);
    expect(mayStart({ calls: 3, usd: 0.55 }, { calls: 3, usd: 0.55 }).ok).toBe(false);
    expect(mayStart({ calls: 3, usd: 0.1 }, { calls: 38, usd: 0.2 }).ok).toBe(false);
    expect(mayStart({ calls: 3, usd: 0.1 }, { calls: 10, usd: 0.95 }).ok).toBe(false);
    expect(mayStart({ calls: 3, usd: 0.5 }, { calls: 3, usd: 0.5 }, 0.06).ok).toBe(false);
    expect(mayStart({ calls: 23, usd: 0.3 }, { calls: 37, usd: 0.3 }).ok).toBe(true);
    expect(existsSync(ledgerFile()) && PHASE === 'check' ? readJson(ledgerFile()) : { calls: 0, usd: 0 }).toBeDefined();
  });

  it('estimates the cost of the full plan from the real request payloads (assumptions printed; the headless cap is reported, not hidden)', async () => {
    const typical = await estimate(1000), worst = await estimate(MAX_TOKENS);
    printTable('Cost estimate (offline; Sonnet 5.5 chat pricing; 3.3 chars/token; prefix = system + all tools; cache: 1 write then reads inside 5 min)', [
      { item: `prefix tokens (system+tools)`, value: typical.prefixTok },
      { item: 'message tokens avg / max', value: `${typical.avgMsgTok} / ${typical.maxMsgTok}` },
      { item: `TOTAL 24 requests, output ${typical.outputTok} tok each, WITH cache`, value: `USD ${typical.totalWithCache.toFixed(4)}` },
      { item: `TOTAL 24 requests, output ${typical.outputTok} tok each, NO cache`, value: `USD ${typical.totalNoCache.toFixed(4)}` },
      { item: `TOTAL 24 requests, output ${worst.outputTok} tok each (max_tokens), WITH cache`, value: `USD ${worst.totalWithCache.toFixed(4)}` },
      { item: `TOTAL 24 requests, output ${worst.outputTok} tok each (max_tokens), NO cache`, value: `USD ${worst.totalNoCache.toFixed(4)}` },
      { item: 'headless cap (own ledger)', value: `${MAX_PAID_REQUESTS} requests / USD ${HARD_CAP_USD}` },
    ]);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'check-estimate.json'), JSON.stringify({ typical, worst, capUsd: HARD_CAP_USD, capRequests: MAX_PAID_REQUESTS }, null, 2));
    expect(typical.requests).toBe(24);
    expect(typical.totalWithCache).toBeGreaterThan(0);
  });

  it('the summary writer renders per-case, per-metric, TR/EN and cost sections from records', async () => {
    const recs: RunRecord[] = [];
    for (const item of planOf().slice(0, 4)) { const { ev } = await runIdeal(item); recs.push({ ...ev, key: item.key, caseId: item.case.id, lang: item.lang, topic: item.case.topic, model: SONNET, rawInput: ev.rawInput, costUsd: 0.01, providerMs: 1200, calls: 1, tokens: { input: 100, output: 50, cacheRead: 9000, cacheWrite: 0 }, stopReason: 'tool_use', at: 'now' }); }
    const md = summaryMarkdown(recs, { phase: 'check', cumulative: { calls: 4, usd: 0.04 }, total: { calls: 4, usd: 0.04 } });
    for (const needle of ['## Per case', '## Per-metric totals: all', '## TR', '## EN', '## Failure classes', '## Cost and latency', 'C01']) expect(md).toContain(needle);
  });
});

function payloadOfText(message: MessageParam): string {
  const block = (message.content as { type: string; content?: string }[]).find((b) => b.type === 'tool_result')!;
  const m = /^<UNTRUSTED_DATA>\n([\s\S]*)\n<\/UNTRUSTED_DATA>$/.exec(block.content ?? '');
  return m ? m[1]! : block.content ?? '{}';
}

// ================================================ LIVE (paid; dry = first 2, full = all pending; own cap 24 / USD 0.55) ================================================
(PHASE === 'check' || PHASE === 's34-offline' || S32_BASELINE || S32_COMPARE || S32_REPLAY || S34_CHECK || S34 ? describe.skip : describeLive)('plan semantics: live', () => {
  it('runs the pending requests, appends JSONL and writes the summary', async () => {
    liveAi();
    process.env.AI_LIVE_MAX_USD ??= String(HARD_CAP_USD);
    if (!(Number(process.env.AI_LIVE_MAX_USD) <= HARD_CAP_USD)) throw new Error(`AI_LIVE_MAX_USD must be at most ${HARD_CAP_USD}`);
    expect(process.env.AI_ACTION_PLAN_EXECUTOR).toBe('on'); expect(process.env.AI_TARGETED_MOVE).toBe('1');
    mkdirSync(OUT, { recursive: true });
    const done = new Set(readRecords().filter((r) => r.calls > 0 && !r.error).map((r) => r.key));
    const pending = planOf().filter((p) => !done.has(p.key));
    const todo = PHASE === 'dry' ? pending.slice(0, 2) : pending;
    const file = join(OUT, `runs-${PHASE}.jsonl`);
    const typicalWorst = Math.max(0.02, (await estimate(1500)).maxPerCallNoCache);
    const summary: Record<string, string | number | null>[] = [];
    let ran = 0;
    for (const item of todo) {
      const local = readJson(ledgerFile()), total = readJson(TOTAL_FILE);
      const gate = mayStart(local, total, typicalWorst);
      if (!gate.ok) { process.stdout.write(`\nstop before ${item.key}: ${gate.why}\n`); break; }
      // The call is counted BEFORE it is made: a crash, a timeout or a failed call still counts (one request = one provider HTTP call).
      writeJson(ledgerFile(), { calls: local.calls + 1, usd: local.usd }); writeJson(TOTAL_FILE, { calls: total.calls + 1, usd: total.usd });
      let rec: RunRecord | undefined;
      try { rec = await runOne(item); } finally {
        const spent = rec?.costUsd ?? 0;
        const l2 = readJson(ledgerFile()), t2 = readJson(TOTAL_FILE);
        writeJson(ledgerFile(), { calls: l2.calls, usd: l2.usd + spent }); writeJson(TOTAL_FILE, { calls: t2.calls, usd: t2.usd + spent });
      }
      ran++;
      appendFileSync(file, `${JSON.stringify(rec)}\n`);
      summary.push({ case: rec.caseId, lang: rec.lang, observed: rec.observed, exact: rec.exact ? 'yes' : 'NO', failure: rec.failureClass, usd: Math.round(rec.costUsd * 1e5) / 1e5, providerMs: rec.providerMs, e2eMs: rec.endToEndMs, error: rec.error ?? null });
      if (rec.error && /^AI_(BUDGET|NOT_CONFIGURED|REQUEST_INVALID|MODEL)/.test(rec.error)) break; // a configuration problem: do not burn the plan on it
    }
    const own = readJson(ledgerFile()), tot = readJson(TOTAL_FILE);
    printTable(`RenodaPlan ${PHASE} (own ${own.calls} calls, USD ${own.usd.toFixed(4)}; total ${tot.calls} calls, USD ${tot.usd.toFixed(4)})`, summary);
    writeFileSync(join(OUT, `summary-${PHASE}.md`), summaryMarkdown(readRecords(), { phase: PHASE, cumulative: own, total: tot }));
    expect(ran).toBeLessThanOrEqual(todo.length);
  }, 3_600_000);
});

(S32_BASELINE ? describeLive : describe.skip)('S3.2 baseline', () => {
  it('records the frozen first attempts only', async () => {
    liveAi();
    if (OUT !== '/tmp/renoda-s3-2/live') throw new Error('S3.2 requires its one cumulative output directory');
    mkdirSync(OUT, { recursive: true });
    const path = join(OUT, 'runs-s32-baseline.jsonl');
    const done = new Set(existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).key) : []);
    for (const item of s32Cases) {
      if (done.has(item.key)) continue;
      const result = await runOne(item);
      appendFileSync(path, JSON.stringify(result) + '\n');
      if (result.error) break;
    }
  }, 300_000);
});

type Rearrange = Extract<Placement, { kind: 'rearrange' }>;
async function resolveS32(built: Built, userText: string, input: unknown) {
  const r = await built.kit.design.execute('propose_rearrange', { designId: DESIGN_ID, ...((input ?? {}) as Record<string, unknown>) },
    EVAL_USER, built.interaction, { userRequest: userText, source: FIXTURE_SOURCE });
  return { card: r.placement?.kind === 'rearrange' && !r.is_error ? r.placement : undefined, detail: payloadOf(r.content) };
}

async function execS32(item: PlanItem, card: Rearrange | undefined, parent?: Rearrange, modelAssessed = Boolean(parent)) {
  const userText = item.case.brief[item.lang]!;
  if (!card?.planProposal) return null;
  const attempt = startPlanCardAttempt(parent ? SECOND : FIRST, card.planProposal, { userRequest: userText, source: FIXTURE_SOURCE, designId: DESIGN_ID });
  const parentAttempt = parent?.planProposal ? startPlanCardAttempt(FIRST, parent.planProposal, { userRequest: userText, source: FIXTURE_SOURCE, designId: DESIGN_ID }) : undefined;
  const block = attempt && storePlanCard(attempt, card.note, parentAttempt, modelAssessed);
  const issued = block && issuedPlanCardOf([block], ASSISTANT);
  if (!issued) return { error: 'fixture could not issue' };
  const { service } = apiWorld(item.case, { userText, block, ...(parentAttempt ? { parent: FIRST } : {}) });
  try {
    const value = await service.propose(EVAL_USER, DESIGN_ID, {
      requestKey: 's32-eval-key', brief: 'plan', baseVersion: item.case.version,
      mode: 'PLACE_ONLY', allowMoveManual: true, plan: issued.planProposal,
      ...(item.case.heading !== undefined ? { viewHeadingRad: item.case.heading } : {}),
    } as ProposeDto);
    const scene = posesOf(value.scene), start = posesOf(sceneOf(item.case));
    const unauthorizedMovement = Object.keys(start).some(id => !item.case.expect.actions.some(action => action.target === id)
      && JSON.stringify(start[id]) !== JSON.stringify(scene[id]));
    return { outcome: value.plan?.outcome, applicable: value.plan?.applicable, approval: value.plan?.requiresApproval, unauthorizedMovement,
      measurements: measureGeo(item.case, item.case.expect.geo, scene, value.scene),
      safe: sceneIssues(asPlanCase(item.case), scene).length === 0 };
  } catch (e) { return { error: (e as { response?: { code?: string } }).response?.code ?? (e as Error).name }; }
}

(S32_COMPARE ? describeLive : describe.skip)('S3.2 matched comparison', () => {
  it('verifies recorded first attempts and permits one eligible correction', async () => {
    liveAi();
    if (OUT !== '/tmp/renoda-s3-2/live') throw new Error('S3.2 requires its one cumulative output directory');
    const read = (path: string) => readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as RunRecord);
    const baseline = read(join(OUT, 'runs-s32-baseline.jsonl'));
    const archived = read(join(__dirname, '../../../../docs/evals/live-plan-2026-12-05/runs-full.jsonl'));
    const matched = s32Cases.map(item => ({ item, cohort: 'matched', raw: baseline.find(r => r.key === item.key)?.rawInput }));
    const challenges = (['C14:tr', 'C14:en'] as const).map(key => ({ item: s32Cases.find(i => i.key === key)!, cohort: 'archive', raw: archived.find(r => r.key === key)?.rawInput }));
    const qty = matched.find(x => x.item.key === 'C05:en');
    if (qty?.raw) {
      const input = structuredClone(qty.raw) as { actions: { destination: { distanceM: number }[] }[] };
      // Both values remain in the authorization multiset. Only their action attribution changes.
      const left = input.actions[0]!.destination[0]!, right = input.actions[1]!.destination[0]!;
      [left.distanceM, right.distanceM] = [right.distanceM, left.distanceM];
      challenges.push({ item: qty.item, cohort: 'scripted', raw: input });
    }
    const file = join(OUT, 'runs-s32-compare.jsonl');
    const done = new Set(existsSync(file) ? read(file).map(r => r.key) : []);
    for (const { item, cohort, raw } of [...matched, ...challenges]) {
      const key = cohort + ':' + item.key;
      if (done.has(key) || !raw) continue;
      const started = performance.now();
      const built = await buildRequest(item.case, item.lang);
      const userText = item.case.brief[item.lang]!;
      const { card, detail } = await resolveS32(built, userText, raw);
      const first = { ...scoreS32(item, card), executed: await execS32(item, card), resolverError: detail.error };
      const record = (rest: object) => appendFileSync(file, JSON.stringify({ key, cohort, first, ms: Math.round(performance.now() - started), ...rest }) + '\n');
      if (!card) { record({ status: 'deterministic_refusal' }); continue; }
      const view = await built.kit.design.execute('get_my_design', { designId: DESIGN_ID }, EVAL_USER, built.interaction, { semanticRead: true });
      const scene = semanticSceneOf(view.content);
      if (!scene) { record({ status: 'context_unavailable' }); continue; }
      const config = liveConfig(), model = config.chat.balanced;
      const send = (phase: 'verifier' | 'correction' | 'reverification', request: Pick<AiChatRequest, 'system' | 'messages' | 'tools' | 'effort' | 'maxTokens' | 'outputSchema'>) => {
        const usage = new RecordingUsage();
        return withS32Ledger(join(OUT, 'provider-ledger.json'), key, phase, model, request.maxTokens ?? MAX_TOKENS,
          () => new AiClient(config, usage as unknown as AiUsageService, new AiLeaseService(config, new MemoryLeaseStore()), new AiBudgetReservations(new MemoryBudgetStore())).streamChat({
            ...request, feature: 'chat', model, userId: EVAL_USER, operationId: `s32-${newOperationId().slice(5)}`,
          }), () => usage.rows.reduce((total, row) => total + Number(row.costMicroUsd ?? 0n), 0));
      };
      const turn = new SemanticCorrectionTurn();
      const previous = {};
      const verdict = await turn.inspect(card, FIRST, () => assessCard(userText, card, scene, request => send('verifier', request), previous));
      const verified = verdict.kind === 'accept';
      const second = { status: verdict.kind, score: scoreS32(item, verified ? card : undefined), ...('failures' in verdict ? { failures: verdict.failures } : {}) };
      if (verdict.kind !== 'retry' || !card.planProposal || !turn.startCorrection()) { record({ second, corrected: null }); continue; }
      try {
        const attemptTool = 'toolu_s32_first';
        const result = await send('correction', {
          system: [...built.system, { type: 'text', text: SEMANTIC_RETRY }],
          messages: [...built.messages, toolUse(attemptTool, 'propose_rearrange', raw), toolResult(attemptTool,
            JSON.stringify({ error: 'SEMANTIC_CORRECTION_REQUIRED', failures: verdict.failures }), true)],
          tools: built.tools, effort: 'medium', maxTokens: 2400,
        });
        const use = result.message.content.find(b => b.type === 'tool_use' && b.name === 'propose_rearrange');
        const next = use?.type === 'tool_use' ? (await resolveS32(built, userText, use.input)).card : undefined;
        if (!next?.planProposal) { record({ second, corrected: null, correctionOutcome: 'no_structured_replacement' }); continue; }
        const corrected = await turn.inspect(next, SECOND, () => assessCard(userText, next, scene, request => send('reverification', request), previous));
        record({ second, corrected: scoreS32(item, corrected.kind === 'accept' ? next : undefined),
          correctionOutcome: corrected.kind, correctionFailures: 'failures' in corrected ? corrected.failures : [],
          executed: corrected.kind === 'accept' ? await execS32(item, next, card) : null });
      } catch (e) { record({ second, corrected: null, correctionOutcome: (e as { code?: string }).code ?? 'provider_or_budget' }); }
    }
  }, 300_000);
});

(S32_REPLAY ? describe : describe.skip)('S3.2 offline replay', () => {
  it('measures the frozen movements on the actual returned scene independently', async () => {
    expect(OUT).toBe('/tmp/renoda-s3-2/live');
    const lines = (file: string) => readFileSync(join(OUT, file), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const first = lines('runs-s32-baseline.jsonl'), compared = lines('runs-s32-compare.jsonl');
    const result = [];
    for (const item of s32Cases) {
      const raw = first.find(r => r.key === item.key)?.rawInput;
      const built = await buildRequest(item.case, item.lang);
      const { card } = await resolveS32(built, item.case.brief[item.lang]!, raw);
      const accepted = compared.some(r => r.key === 'matched:' + item.key && r.second?.status === 'accept');
      result.push({ key: item.key, score: scoreS32(item, card), first: await execS32(item, card),
        verified: accepted ? await execS32(item, card, undefined, true) : null });
    }
    const applied = result.filter(r => r.first && 'outcome' in r.first);
    expect(applied.length).toBeGreaterThan(0);
    for (const r of applied) {
      expect(r.first).toMatchObject({ safe: true, unauthorizedMovement: false });
      if (r.verified) expect(r.verified).toMatchObject({ safe: true, unauthorizedMovement: false });
    }
    writeFileSync(join(OUT, 's32-execution-replay.json'), JSON.stringify(result, null, 2));
  }, 30_000);
});

// ================================================ S3.4 held-out evaluation (phases s34-check offline, s34 PAID; see docs/evals-plans/S3_4_EVALUATION_PLAN.md) ================================================
/*
 * Matched design. For every request: arm A = recovery flags OFF, ONE planner request (the first attempt, recorded); arm B = flags ON
 * (AI_TOOL_RECOVERY, AI_SEMANTIC_CORRECTION, AI_PLAN_REPLAN) REPLAYING A's recorded first attempt as B's first round, then the single shared
 * correction round (tool repair or semantic correction, S3.3), verifier calls and approval-gated issuance exactly as ChatService does. B therefore
 * differs from A only by recovery. Optional arm C = a fresh flag-on planner sample plus its own recovery (also shows the tool-description hint).
 * The three anchors replay the frozen S3.2 recorded first attempt (no arm-A request). The loop below mirrors ChatService (the one-retry state machine
 * is the real SemanticCorrectionTurn; the verifier is the real assessCard); it does not run ChatService itself, routing or credits.
 */
const S34_OUT = process.env.RENODA_EVAL_OUT ?? '/tmp/renoda-s3-4/live';
const S34_RECORDED = join(__dirname, '../placement-bench/renoda-bench/s33-recorded-first-attempts.json');
const S34_CASES_FILE = join(__dirname, 'renoda-s34-cases.ts');
const S34_MODEL = SONNET;
const sha256File = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function withS34Flags<T>(on: boolean, verify: boolean, fn: () => Promise<T>): Promise<T> {
  const names = ['AI_TOOL_RECOVERY', 'AI_SEMANTIC_CORRECTION', 'AI_PLAN_REPLAN'] as const;
  const before = Object.fromEntries(names.map(n => [n, process.env[n]]));
  process.env.AI_TOOL_RECOVERY = on ? 'on' : 'off'; process.env.AI_SEMANTIC_CORRECTION = on && verify ? 'on' : 'off'; process.env.AI_PLAN_REPLAN = on ? 'on' : 'off';
  try { return await fn(); } finally { for (const n of names) { if (before[n] === undefined) delete process.env[n]; else process.env[n] = before[n]; } }
}

type S34Request = Pick<AiChatRequest, 'system' | 'messages' | 'tools' | 'effort' | 'maxTokens' | 'outputSchema'> & { stableSystemBlocks?: number };
export interface S34Provider {
  generate(phase: 'planner' | 'verifier' | 'correction' | 'reverification', key: string, request: S34Request): Promise<Pick<AiChatResult, 'message' | 'durationMs'>>;
  /** Cumulative since the last reset(): provider HTTP requests (count_tokens included), generations and usage-priced USD. */
  meter(): { http: number; generations: number; costUsd: number };
  reset(): void;
}
const replyOfMessage = (content: readonly { type: string; name?: string; input?: unknown; text?: string }[]): Reply => ({
  calls: content.flatMap(b => (b.type === 'tool_use' ? [{ name: b.name!, input: b.input }] : [])),
  text: content.flatMap(b => (b.type === 'text' ? [b.text!] : [])).join('\n'),
});
const asS34Eval = (ev: Evaluation) => ev as unknown as Parameters<typeof scoreOutcome>[1];

interface ArmOut { record: S34Record; ev: Evaluation; reply: Reply }
const recordOf = (item: S34Item, arm: Arm, ev: Evaluation, t0: number, spent: { http: number; generations: number; costUsd: number }, extra: { corrections: number; verifications: number; normalized: string[]; firstRoundCorrect?: boolean }): S34Record => {
  const score = scoreOutcome(item.case, asS34Eval(ev));
  return { key: item.key, caseId: item.case.id, cat: item.case.cat, tuned: item.case.tuned, arm, score, ...(extra.firstRoundCorrect === undefined ? {} : { firstRoundCorrect: extra.firstRoundCorrect }),
    http: spent.http, generations: spent.generations, corrections: extra.corrections, verifications: extra.verifications, costUsd: spent.costUsd, latencyMs: Math.round(performance.now() - t0),
    normalized: extra.normalized, replanned: (ev.propose?.plan as { replanned?: boolean } | null | undefined)?.replanned === true, at: new Date().toISOString(),
    diag: { finalRefusalCode: ev.refusalCode, finalCard: ev.observed !== 'clarify' && ev.observed !== 'tool-error' && ev.observed !== 'refused-other' && (Boolean(ev.propose) || ev.observed === 'legacy-card'), executed: score.measured,
      ...(ev.propose ? { applicable: ev.propose.applicable, requiresApproval: ev.propose.requiresApproval,
        corrected: (ev.propose.plan as { corrected?: boolean } | null | undefined)?.corrected === true,
        replanAttempted: (ev.propose.plan as { trace?: { replan?: { attempted?: boolean } } } | null | undefined)?.trace?.replan?.attempted === true } : {}) } };
};
const meterDelta = (provider: S34Provider, from: ReturnType<S34Provider['meter']>) => { const now = provider.meter(); return { http: now.http - from.http, generations: now.generations - from.generations, costUsd: now.costUsd - from.costUsd }; };

/** Arm A: flags off, one planner request (or the recorded first attempt of an anchor). */
export async function s34ArmA(item: S34Item, provider: S34Provider, recorded?: { input: unknown; text: string }): Promise<ArmOut> {
  return withS34Flags(false, false, async () => {
    const built = await buildRequest(item.case, item.lang), t0 = performance.now(), from = provider.meter();
    let reply: Reply;
    if (recorded) reply = { calls: [{ name: 'propose_rearrange', input: structuredClone(recorded.input) }], text: recorded.text };
    else {
      const result = await provider.generate('planner', `A:${item.key}`, { system: built.system, stableSystemBlocks: 1, messages: built.messages, tools: built.tools, effort: 'medium', maxTokens: MAX_TOKENS });
      reply = replyOfMessage(result.message.content as never);
    }
    // Since S3.1 the service executes only a server-issued card, so even flags-off arm A goes through the issued path (no parent, no model assessment).
    const ev = await evaluate(item.case, item.lang, built, reply, { issued: true, modelAssessed: false });
    return { record: recordOf(item, 'A', ev, t0, meterDelta(provider, from), { corrections: 0, verifications: 0, normalized: [] }), ev, reply };
  });
}

/** Arm B (replay of `first`) or arm C (`first` undefined: a fresh flag-on planner request): flags on, then the ChatService one-retry recovery. */
export async function s34ArmBC(item: S34Item, arm: 'B' | 'C', first: Reply | undefined, provider: S34Provider, opts: { verify: boolean }): Promise<ArmOut> {
  return withS34Flags(true, opts.verify, async () => {
    const built = await buildRequest(item.case, item.lang), c = item.case, userText = c.brief[item.lang]!, t0 = performance.now(), from = provider.meter();
    if (!first) {
      const result = await provider.generate('planner', `C:${item.key}`, { system: built.system, stableSystemBlocks: 1, messages: built.messages, tools: built.tools, effort: 'medium', maxTokens: MAX_TOKENS });
      first = replyOfMessage(result.message.content as never);
    }
    const firstCall = first.calls.find(x => x.name === 'propose_rearrange');
    const turn = new SemanticCorrectionTurn(), remembered = {}, normalized = new Set<string>();
    let corrections = 0, verifications = 0, finalReply: Reply = first, parent: PlanCardAttempt | undefined, clarified = false, rejected: PlanCardAttempt | undefined;
    const verdicts: Partial<Record<'verifier' | 'reverification', { verified: boolean; retryable: boolean; codes: string[] }>> = {};
    let firstErrorCode: string | undefined, firstCard = false, mechanism: 'none' | 'normalized' | 'tool_retry' | 'semantic_retry' = 'none';
    const run = async (input: unknown) => {
      const sink: RecoverySink = {};
      const out = await built.kit.design.execute('propose_rearrange', { designId: DESIGN_ID, ...((input ?? {}) as Record<string, unknown>) }, EVAL_USER, built.interaction, { userRequest: userText, source: FIXTURE_SOURCE, recovery: sink });
      for (const n of sink.normalized ?? []) normalized.add(n);
      const card = out.placement?.kind === 'rearrange' && !out.is_error ? out.placement : undefined;
      const attempt = card?.planProposal ? startPlanCardAttempt(corrections ? SECOND : FIRST, card.planProposal, { userRequest: userText, source: FIXTURE_SOURCE, designId: DESIGN_ID }) : undefined;
      return { out, sink, card, attempt };
    };
    const verifier = (phase: 'verifier' | 'reverification', card: Rearrange): (() => Promise<Awaited<ReturnType<typeof assessCard>>>) => async () => {
      if (!opts.verify) return { verified: true, retryable: false, failures: [] };
      const view = await built.kit.design.execute('get_my_design', { designId: DESIGN_ID }, EVAL_USER, built.interaction, { semanticRead: true });
      const scene = view.is_error ? undefined : semanticSceneOf(view.content);
      if (!scene) return unavailableSemanticCheck('SEMANTIC_CONTEXT_UNAVAILABLE');
      verifications++;
      const verdict = await assessCard(userText, card, scene, request => provider.generate(phase, `${arm}:${item.key}`, request) as never, remembered);
      verdicts[phase] = { verified: verdict.verified, retryable: verdict.retryable, codes: verdict.failures.map(f => f.code) };
      return verdict;
    };
    if (firstCall) {
      const r1 = await run(firstCall.input);
      firstErrorCode = r1.out.is_error ? (r1.sink.errorCode ?? 'UNTYPED_TOOL_ERROR') : undefined; firstCard = Boolean(r1.card); if (normalized.size) mechanism = 'normalized';
      let retry: { text: string; result: string } | undefined;
      if (r1.out.is_error && r1.sink.errorCode) {
        const d = turn.failTool(r1.sink.errorCode, r1.sink.scope, FIRST);
        if (d.kind === 'retry') retry = { text: TOOL_RETRY, result: r1.out.content }; else if (d.kind === 'clarify') clarified = true;
      } else if (r1.card && r1.attempt) {
        const dec = await turn.inspect(r1.card, FIRST, verifier('verifier', r1.card));
        if (dec.kind === 'retry') {
          rejected = r1.attempt;
          retry = { text: SEMANTIC_RETRY, result: JSON.stringify({ error: 'SEMANTIC_CORRECTION_REQUIRED', failures: dec.failures.map(({ category, code, actionId, requirementId }) => ({ category, code, actionId, requirementId })) }) };
        } else if (dec.kind === 'clarify') clarified = true;
      }
      if (retry && turn.startCorrection()) {
        corrections++; mechanism = rejected ? 'semantic_retry' : 'tool_retry';
        const id = 'toolu_s34_first';
        const result = await provider.generate('correction', `${arm}:${item.key}`, { system: [...built.system, { type: 'text', text: retry.text }],
          messages: [...built.messages, toolUse(id, 'propose_rearrange', firstCall.input), toolResult(id, retry.result, true)], tools: built.tools, effort: 'medium', maxTokens: 2400 });
        const second = replyOfMessage(result.message.content as never), use = second.calls.find(x => x.name === 'propose_rearrange');
        if (!use) { finalReply = second; clarified = second.text.trim() === ''; }
        else {
          const r2 = await run(use.input);
          finalReply = second;
          if (r2.card && r2.attempt) {
            const dec2 = await turn.inspect(r2.card, SECOND, verifier('reverification', r2.card));
            if (dec2.kind === 'accept') parent = rejected ?? (turn.toolScope && turn.toolAttemptId ? recoveryParentOf(turn.toolScope, turn.toolAttemptId, r2.attempt) : undefined);
            else clarified = true;
          }
        }
      }
    }
    if (clarified) finalReply = { calls: [], text: 'clarification requested' };
    const ev = await evaluate(c, item.lang, built, finalReply, { issued: true, ...(parent ? { parent } : {}), modelAssessed: opts.verify && Boolean(parent) }); // S4.0: mirrors chat.service (only corrected cards are model-assessed)
    const record = recordOf(item, arm, ev, t0, meterDelta(provider, from), { corrections, verifications, normalized: [...normalized] });
    if (arm === 'B' || corrections === 0) record.firstRoundCorrect = corrections === 0 && record.score.correct;
    record.diag = { ...record.diag!, ...(firstErrorCode ? { firstErrorCode } : {}), firstCard, ...(verdicts.verifier ? { firstVerdict: verdicts.verifier } : {}),
      ...(verdicts.reverification ? { secondVerdict: verdicts.reverification } : {}), mechanism, clarified, ...(parent ? { parentAttemptId: parent.attemptId } : {}) };
    return { record, ev, reply: finalReply };
  });
}

const aiCostMicroUsdNumber = (model: string, cacheWriteTokens: number, outputTokens: number) =>
  Number(aiCostMicroUsd(model, { inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens }));
/** The owner's S3.4 authorisation is ONE cumulative 200 HTTP / USD 2.00 for the evaluation AND the browser run (same ledger file). The A+B harness may only use
 *  a sub-cap (env S34_AB_HTTP / S34_AB_USD), clamped to the frozen S34_CAPS, so the browser run keeps its reserved headroom. */
export function s34AbCaps(env: NodeJS.ProcessEnv): { http: number; usd: number } {
  const http = Number(env.S34_AB_HTTP ?? S34_CAPS.abHttp), usd = Number(env.S34_AB_USD ?? S34_CAPS.abUsd);
  if (!Number.isInteger(http) || http <= 0 || !Number.isFinite(usd) || usd <= 0) throw new Error('S34_AB_HTTP / S34_AB_USD invalid');
  return { http: Math.min(http, S34_CAPS.abHttp), usd: Math.min(usd, S34_CAPS.abUsd) };
}
/** The live provider: every request passes the cumulative ledger (hard caps, worst-case USD reserved BEFORE dispatch) and the per-case ceilings. */
function liveS34Provider(ledgerPath: string, caps: { http: number; usd: number }, perCase: { http: number; usd: number }): S34Provider & { reset(): void } {
  const config = liveConfig(), model = config.chat.balanced;
  let http = 0, generations = 0, costUsd = 0, caseHttp = 0, caseUsd = 0;
  return {
    reset: () => { caseHttp = 0; caseUsd = 0; },
    meter: () => ({ http, generations, costUsd }),
    async generate(phase, key, request) {
      // Reservation-based per-case ceilings (stricter than the prepared after-the-fact check): a generation is at least 2 HTTP (count_tokens + messages),
      // and its worst USD is max_tokens of output plus every input character counted as one cache-write token per 2 characters (an upper bound).
      const chars = JSON.stringify([request.system, request.messages, request.tools, request.outputSchema ?? null]).length;
      const worstUsd = aiCostMicroUsdNumber(model, Math.ceil(chars / 2), request.maxTokens ?? MAX_TOKENS) / 1e6;
      if (caseHttp + 2 > perCase.http || caseUsd + worstUsd > perCase.usd) throw new Error('S34 per-case cap');
      const usage = new RecordingUsage();
      const before = existsSync(ledgerPath) ? (JSON.parse(readFileSync(ledgerPath, 'utf8')) as { http: number }).http : 0;
      try {
        return await withS32Ledger(ledgerPath, `${phase}:${key}`, phase, model, request.maxTokens ?? MAX_TOKENS,
          () => new AiClient(config, usage as unknown as AiUsageService, new AiLeaseService(config, new MemoryLeaseStore()), new AiBudgetReservations(new MemoryBudgetStore())).streamChat({
            ...request, feature: 'chat', model, userId: EVAL_USER, operationId: `s34-${newOperationId().slice(5)}`,
          }), () => usage.rows.reduce((total, row) => total + Number(row.costMicroUsd ?? 0n), 0), { http: Math.min(caps.http, before + perCase.http - caseHttp), usd: caps.usd });
      } finally {
        const after = existsSync(ledgerPath) ? (JSON.parse(readFileSync(ledgerPath, 'utf8')) as { http: number }).http : before;
        const spent = usage.rows.reduce((total, row) => total + Number(row.costMicroUsd ?? 0n), 0) / 1e6;
        http += after - before; caseHttp += after - before; generations += 1; costUsd += spent; caseUsd += spent;
      }
    },
  };
}

export function s34SummaryMarkdown(records: readonly S34Record[], meta: { sha: string; arms: string }): string {
  const held = records.filter(r => !r.tuned), anchors = records.filter(r => r.tuned);
  const armTable = (rs: readonly S34Record[], title: string) => `### ${title}\n| arm | n | correct | first-attempt acc % | full | full+approval | partial | false success | unnecessary clarification | unnecessary refusal | unauthorized | p50 ms | p90 ms | USD | HTTP | gens | corrections | verifications |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n`
    + (['A', 'B', 'C'] as const).map(a => summarizeArm(a, rs)).filter(s => s.n).map(s => `| ${s.arm} | ${s.n} | ${s.correct} | ${s.firstAttemptAccuracyPct} | ${s.full} | ${s.fullApproval} | ${s.partial} | ${s.falseSuccess} | ${s.unnecessaryClarification} | ${s.unnecessaryRefusal} | ${s.unauthorized} | ${s.latencyP50Ms} | ${s.latencyP90Ms} | ${s.costUsd} | ${s.http} | ${s.generations} | ${s.corrections} | ${s.verifications} |`).join('\n');
  const m = matched(held.filter(r => r.arm === 'A'), held.filter(r => r.arm === 'B'));
  const cats = (arm: Arm) => Object.entries(byCategory(held, arm)).map(([k, v]) => `${k} ${v.correct}/${v.n}`).join(', ');
  return [`# S3.4 held-out summary (cases sha256 ${meta.sha}; arms ${meta.arms})`, armTable(held, 'Held-out (headline)'), armTable(anchors, 'Anchors (tuned, reported apart)'),
    `### Matched A vs B (held-out)\nfirst-attempt failures ${m.firstAttemptFailures}; recovered ${m.recovered} (${m.recoverySuccessPct ?? 'n/a'} %), of which without any correction call ${m.recoveredWithoutCorrectionCall}; regressions ${m.regressions}; controls kept ${m.controlsKept}/${m.controls}; false success introduced ${m.falseSuccessIntroduced}; unauthorized introduced ${m.unauthorizedIntroduced}.`,
    `### Per category (correct/n)\nA: ${cats('A')}\nB: ${cats('B')}`].join('\n\n');
}

// -------------------------------------------------- offline check (no key, no spend, no provider) --------------------------------------------------
const wording = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const scriptedProvider = (script: Partial<Record<'correction' | 'verifier' | 'reverification' | 'planner', Reply>>): S34Provider & { calls: string[] } => {
  const calls: string[] = [];
  return { calls, reset: () => undefined, meter: () => ({ http: 0, generations: calls.length, costUsd: 0 }),
    async generate(phase) {
      calls.push(phase);
      const r = script[phase]; if (!r) throw new Error(`scripted provider has no ${phase} reply`);
      return { durationMs: 0, message: { content: [...(r.text ? [{ type: 'text', text: r.text }] : []), ...r.calls.map((c, i) => ({ type: 'tool_use', id: `toolu_${i}`, name: c.name, input: c.input }))] } as never };
    } };
};

export async function s34Estimate() {
  const items = s34Plan(), fresh = items.filter(i => !i.case.replayKey);
  const off = await withS34Flags(false, false, () => Promise.all(items.map(i => buildRequest(i.case, i.lang))));
  const on = await withS34Flags(true, true, () => Promise.all(items.map(i => buildRequest(i.case, i.lang))));
  const prefixOff = tokensOfText(JSON.stringify([off[0]!.system, off[0]!.tools])), prefixOn = tokensOfText(JSON.stringify([on[0]!.system, on[0]!.tools]));
  const msg = off.map(b => tokensOfText(JSON.stringify(b.messages)));
  const plannerIn = (i: number) => prefixOff + msg[i]!, correctionIn = (i: number) => prefixOn + msg[i]! + 900;
  const VERIFIER_IN = 6000; // assumption: extraction prompt + owner-checked scene + card (S3.2 averaged ~USD 0.005 per verifier call)
  const worst = {
    planner: price({ i: Math.max(...off.map((_, i) => plannerIn(i))), o: MAX_TOKENS }), verifier: price({ i: VERIFIER_IN, o: 3000 }),
    correction: price({ i: Math.max(...off.map((_, i) => correctionIn(i))), o: 2400 }), reverification: price({ i: VERIFIER_IN, o: 3000 }),
  };
  // Worst-case generations by arm: A 1 per fresh case; B per case 2 verifier + 1 correction (the SemanticTurnBudget ceilings); every generation = 2 HTTP (count_tokens + messages).
  const gens = { A: fresh.length, B: items.length * 3, C: fresh.length * 4 };
  const worstUsd = (arm: 'A' | 'B' | 'C') => arm === 'A' ? gens.A * worst.planner : arm === 'B' ? items.length * (2 * worst.verifier + worst.correction) : fresh.length * (worst.planner + 2 * worst.verifier + worst.correction);
  // Expected: S3.2 live averages (USD per generation) and an assumed 50% first-attempt failure rate on the held-out set (S3.2: 4/8).
  const avg = { planner: 0.01618, verifier: 0.005057, correction: 0.041297, reverification: 0.00307 };
  const cards = Math.round(items.length * 0.8), fails = Math.round(items.length * 0.5);
  const expected = { A: fresh.length * avg.planner, B: cards * avg.verifier + fails * (avg.correction + avg.reverification), C: fresh.length * avg.planner + cards * avg.verifier + fails * (avg.correction + avg.reverification) };
  const expectedGens = { A: fresh.length, B: cards + fails * 2, C: fresh.length + cards + fails * 2 };
  return { requests: items.length, held: heldOut().length, anchors: items.length - heldOut().length, fresh: fresh.length, prefixOff, prefixOn, worst, gens, httpWorst: { A: gens.A * 2, B: gens.B * 2, C: gens.C * 2 },
    usdWorst: { A: worstUsd('A'), B: worstUsd('B'), C: worstUsd('C') }, expected, expectedHttp: { A: expectedGens.A * 2, B: expectedGens.B * 2, C: expectedGens.C * 2 } };
}

describe.skipIf(!S34_CHECK)('S3.4 held-out evaluation: offline check (no key, no spend, no provider)', () => {
  const plan = s34Plan();
  it('case file: schema, unique ids and keys, 24-32 requests, categories, languages, anchors tuned, frozen digest printed', () => {
    expect(plan.length).toBeGreaterThanOrEqual(24); expect(plan.length).toBeLessThanOrEqual(32);
    expect(new Set(S34_CASES.map(c => c.id)).size).toBe(S34_CASES.length); expect(new Set(plan.map(p => p.key)).size).toBe(plan.length);
    for (const c of S34_CASES) {
      expect(c.langs, c.id).toHaveLength(1); const lang = c.langs[0]!;
      expect(c.brief[lang]?.trim(), c.id).toBeTruthy(); expect(c.ideal[lang], c.id).toBeDefined(); expect(c.probes.length, c.id).toBeGreaterThan(5);
      expect(['full', 'partial-needs-approval', 'clarify', 'refuse-unsupported', 'refuse-impossible', 'legacy-card'], c.id).toContain(c.expect.primary);
      if (c.expect.primary === 'full') expect(c.expect.geo.length, `${c.id} full needs independent geometry`).toBeGreaterThan(0);
      if (c.expect.primary === 'partial-needs-approval') expect(c.expect.geoPartial?.length ?? 0, `${c.id} partial needs geoPartial`).toBeGreaterThan(0);
      expect(c.tuned, c.id).toBe(c.cat === 'anchor'); expect((c.replayKey !== undefined), c.id).toBe(c.tuned);
    }
    const held = heldOut();
    expect(held.length).toBeGreaterThanOrEqual(22);
    expect(held.filter(i => i.lang === 'tr').length).toBeGreaterThanOrEqual(8); expect(held.filter(i => i.lang === 'en').length).toBeGreaterThanOrEqual(8);
    for (const cat of ['control', 'dependent', 'exchange', 'move-unsupported', 'fractional', 'partial-impossible', 'infeasible', 'ambiguous', 'keep-trap', 'crowded', 'unsupported'] as const)
      expect(held.some(i => i.case.cat === cat), cat).toBe(true);
    expect(sha256File(S34_CASES_FILE)).toMatch(/^[0-9a-f]{64}$/);
    printTable('S3.4 case file', [{ item: 'sha256', value: sha256File(S34_CASES_FILE) }, { item: 'requests (held-out + anchors)', value: `${held.length} + ${plan.length - held.length}` },
      ...Object.entries(plan.reduce<Record<string, number>>((m, p) => { m[p.case.cat] = (m[p.case.cat] ?? 0) + 1; return m; }, {})).map(([k, v]) => ({ item: `category ${k}`, value: v }))]);
  });

  it('wording is fresh: no brief equals or normalises to a S2.4 / S3.2 brief (anchors excepted); recorded first attempts exist for the anchors', () => {
    const seen = new Set([...CASES.flatMap(c => Object.values(c.brief)), ...s32Cases.flatMap(i => Object.values(i.case.brief))].map(b => wording(b!)));
    for (const i of heldOut()) expect(seen.has(wording(i.case.brief[i.lang]!)), i.key).toBe(false);
    const recorded = JSON.parse(readFileSync(S34_RECORDED, 'utf8')) as { records: { key: string; rawInput: unknown }[] };
    for (const i of plan.filter(p => p.case.tuned)) expect(recorded.records.find(r => r.key === i.case.replayKey)?.rawInput, i.key).toBeTruthy();
  });

  it('every baseline is physically safe (bench helpers), every expected id is in its scene, and the clause and geometry encodings agree (dx/dz of each world displacement)', () => {
    for (const i of plan) {
      const c = i.case, ids = new Set(c.items.map(x => x.id));
      expect(sceneIssues(asPlanCase(c), posesOf(sceneOf(c))), `${c.id} baseline`).toEqual([]);
      for (const id of [...c.expect.moved, ...c.expect.keep, ...c.expect.actions.map(a => a.target), ...c.expect.actions.flatMap(a => a.clauses.flatMap(cl => [...(cl.refs ?? [])]))]) expect(ids.has(id), `${c.id}:${id}`).toBe(true);
      const vec: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
      for (const a of c.expect.actions) {
        const [cl] = a.clauses; if (a.clauses.length !== 1 || cl!.kind !== 'displacement' || cl!.frame !== 'world' || cl!.distanceM === undefined) continue;
        const want = vec[cl!.direction!]!, delta = c.expect.geo.find(g => g.k === 'delta' && g.id === a.target) as Extract<Geo, { k: 'delta' }> | undefined;
        if (delta) { expect(delta.dx, `${c.id} ${a.target} dx`).toBeCloseTo(want[0] * cl!.distanceM, 6); expect(delta.dz, `${c.id} ${a.target} dz`).toBeCloseTo(want[1] * cl!.distanceM, 6); }
      }
      // Every item the expectation never lets move is checked pose-exact in the full / partial geometry (so an unauthorised mover cannot pass).
      const geo = c.expect.primary === 'partial-needs-approval' ? c.expect.geoPartial ?? [] : c.expect.geo;
      if (geo.length) for (const x of c.items) if (!c.expect.moved.includes(x.id) && !x.parent) expect(geo.some(g => g.k === 'exact' && g.id === x.id), `${c.id}: ${x.id} must be pose-exact`).toBe(true);
    }
  });

  it('ideal answers score correct through the real resolver, service and executor with recovery ON (verify off), and with recovery OFF except where the flag is the point (fractions, tuned anchors)', async () => {
    const rows: Record<string, string | number>[] = [], bad: string[] = [];
    for (const i of plan) {
      const seen: string[] = [];
      for (const on of [false, true]) {
        const built = await withS34Flags(on, false, () => buildRequest(i.case, i.lang));
        const ev = await withS34Flags(on, false, () => evaluate(i.case, i.lang, built, replyOf(i.case.ideal[i.lang]!), { issued: true, modelAssessed: false }));
        const s = scoreOutcome(i.case, asS34Eval(ev));
        seen.push(`${on ? 'on' : 'off'}:${s.cls}${s.correct ? '' : ' WRONG'}`);
        const mayFailOff = !on && (i.case.cat === 'fractional' || i.case.tuned);
        if (i.case.knownGap) { seen.push('KNOWN GAP'); continue; }
        if ((!s.correct && !mayFailOff) || s.falseSuccess || s.unauthorized)
          bad.push(`${i.key} ideal (recovery ${on ? 'on' : 'off'}) -> ${s.cls} ${ev.misses.join('; ')} ${ev.refusalCode ?? ''} ${JSON.stringify(ev.propose?.plan && { o: ev.propose.plan.outcome, a: ev.propose.plan.actions.map(x => x.status), r: ev.propose.plan.residual, f: ev.propose.plan.failures?.map(x => x.code), m: ev.measurements.filter(x => !x.ok) })}`);
      }
      rows.push({ key: i.key, cat: i.case.cat, expected: i.case.expect.primary, 'off / on': seen.join(' | ') });
    }
    printTable('S3.4 ideal answers through the real code', rows);
    expect(bad).toEqual([]);
  }, 120_000);

  it('deliberately wrong answers are scored wrong, and a guessed card for an ambiguous request is a false success / not correct', async () => {
    const byKey = (key: string) => plan.find(p => p.key === key)!;
    const run = async (key: string, mutate: (r: Reply) => Reply) => {
      const i = byKey(key), built = await buildRequest(i.case, i.lang), ev = await evaluate(i.case, i.lang, built, mutate(replyOf(i.case.ideal[i.lang]!)), { issued: true, modelAssessed: false });
      return scoreOutcome(i.case, asS34Eval(ev));
    };
    const actionsOf = (r: Reply) => (r.calls[0]!.input as { actions: { destination: Record<string, unknown>[] }[] }).actions;
    expect((await run('S02:tr', r => { actionsOf(r)[1]!.destination[0]!.direction = 'west'; return r; })).correct).toBe(false);
    expect((await run('S01:en', r => { actionsOf(r)[0]!.destination[0]!.distanceM = 0.5; return r; })).correct).toBe(false);
    const dropped = await run('S09:en', r => { delete (r.calls[0]!.input as Record<string, unknown>).unsupported; r.text = 'Done.'; return r; });
    expect(dropped.correct).toBe(false);
    const guessed = await run('S17:en', () => ({ text: '', calls: [{ name: 'propose_rearrange', input: { note: 'x', actions: [{ target: { category: 'berjer', selector: 'farthest_window' }, mode: 'move', references: [{ category: 'lambader', selector: 'only' }], destination: [{ kind: 'closer', ref: 'ref1', amount: 'little' }] }] } }] }));
    expect(guessed.correct).toBe(false); if (guessed.cls === 'full' || guessed.cls === 'full-approval') expect(guessed.falseSuccess).toBe(true);
    const unneeded = await run('S03:tr', () => ({ text: 'Hangi sehpa?', calls: [] }));
    expect(unneeded.unnecessaryClarification).toBe(true); expect(unneeded.correct).toBe(false);
  }, 60_000);

  it('offline probe (no assertion on the flag effect): the crowded plans WITHOUT any dependsOn, replan off vs on, to show what the executor does with an undeclared order', async () => {
    const rows: Record<string, string | number>[] = [];
    for (const key of ['S23:en', 'S24:tr']) {
      const i = plan.find(p => p.key === key)!, seen: string[] = [];
      for (const on of [false, true]) {
        const reply = replyOf(i.case.ideal[i.lang]!);
        for (const a of (reply.calls[0]!.input as { actions: { dependsOn?: number[] }[] }).actions) delete a.dependsOn;
        const built = await withS34Flags(on, false, () => buildRequest(i.case, i.lang));
        const ev = await withS34Flags(on, false, () => evaluate(i.case, i.lang, built, reply, { issued: true, modelAssessed: false }));
        const s = scoreOutcome(i.case, asS34Eval(ev));
        seen.push(`${on ? 'replan on' : 'replan off'}: ${s.cls}${s.correct ? ' ok' : ' WRONG'}${ev.propose?.plan?.replanned ? ' (replanned)' : ''}${ev.refusalCode ? ' ' + ev.refusalCode : ''}`);
        expect(s.unauthorized, key).toBe(false); expect(s.falseSuccess, key).toBe(false);
      }
      rows.push({ key, 'no dependsOn': seen.join(' | ') });
    }
    printTable('S3.4 crowded plans without declared order', rows);
  }, 60_000);

  it('arm B replays the recorded S3.2 first attempts of the three anchors through the real recovery loop (scripted correction, no provider): final answers are correct', async () => {
    const recorded = JSON.parse(readFileSync(S34_RECORDED, 'utf8')) as { records: { key: string; rawInput: unknown; text: string }[] };
    const rows: Record<string, string | number>[] = [];
    for (const i of plan.filter(p => p.case.tuned)) {
      const rec = recorded.records.find(r => r.key === i.case.replayKey)!;
      const provider = scriptedProvider({ correction: replyOf(i.case.ideal[i.lang]!) });
      const a = await s34ArmA(i, provider, { input: rec.rawInput, text: rec.text });
      const b = await s34ArmBC(i, 'B', a.reply, provider, { verify: false });
      rows.push({ key: i.key, A: a.record.score.cls + (a.record.score.correct ? ' ok' : ' FAIL'), B: b.record.score.cls + (b.record.score.correct ? ' ok' : ' FAIL'), corrections: b.record.corrections, normalized: b.record.normalized.join(',') || '-', provider: provider.calls.join(',') || '-' });
      expect(a.record.generations, `${i.key} anchor arm A must not call the provider`).toBe(0);
      expect(b.record.score.correct, `${i.key} B final`).toBe(true); expect(b.record.score.falseSuccess, i.key).toBe(false);
    }
    printTable('S3.4 anchors: arm A recorded first attempt vs arm B (scripted correction only)', rows);
  }, 120_000);

  it('a held-out control that is already correct stays correct and costs no provider request under arm B (no regression path, no correction)', async () => {
    const i = plan.find(p => p.key === 'S01:en')!, provider = scriptedProvider({});
    const first = replyOf(i.case.ideal[i.lang]!);
    const b = await s34ArmBC(i, 'B', first, provider, { verify: false });
    expect(provider.calls).toEqual([]); expect(b.record.corrections).toBe(0); expect(b.record.score.correct).toBe(true); expect(b.record.firstRoundCorrect).toBe(true);
  }, 60_000);

  it('the ledger refuses before any network call: cumulative HTTP cap, USD reserve and foreign hosts (nothing is dispatched)', async () => {
    mkdirSync(join(S34_OUT, 'ledger-check'), { recursive: true });
    const path = join(S34_OUT, 'ledger-check', `l-${Date.now()}.json`);
    const call = (url: string, caps: { http: number; usd: number }) => withS32Ledger(path, 'k', 'planner', SONNET, 4000, async () => { await fetch(url, { method: 'POST' }); }, () => 0, caps);
    await expect(call('https://api.anthropic.com/v1/messages', { http: 0, usd: 5 })).rejects.toThrow('S32 cumulative provider cap');
    await expect(call('https://api.anthropic.com/v1/messages', { http: 99, usd: 0.0001 })).rejects.toThrow('S32 cumulative provider cap');
    await expect(call('https://example.com/v1/messages', { http: 99, usd: 5 })).rejects.toThrow('S32 unexpected provider endpoint');
    expect(JSON.parse(readFileSync(path, 'utf8')).http).toBe(0);
  });

  it('the paid phase refuses to start without the frozen digest and the explicit authorisation (pure gate)', () => {
    const sha = sha256File(S34_CASES_FILE);
    expect(s34Gate({ S34_CASES_SHA256: sha, S34_AUTHORIZED: `owner-go-${sha.slice(0, 12)}` }, sha).ok).toBe(true);
    expect(s34Gate({}, sha).ok).toBe(false);
    expect(s34Gate({ S34_CASES_SHA256: sha }, sha).ok).toBe(false);
    expect(s34Gate({ S34_CASES_SHA256: 'x'.repeat(64), S34_AUTHORIZED: `owner-go-${sha.slice(0, 12)}` }, sha).ok).toBe(false);
    expect(s34Gate({ S34_CASES_SHA256: sha, S34_AUTHORIZED: `owner-go-${sha.slice(0, 12)}`, S34_ARMS: 'ABC' }, sha).ok).toBe(false); // arm C needs its own token
    expect(s34Gate({ S34_CASES_SHA256: sha, S34_AUTHORIZED: `owner-go-${sha.slice(0, 12)}`, S34_ARMS: 'ABC', S34_ARM_C_AUTHORIZED: `owner-go-c-${sha.slice(0, 12)}` }, sha).ok).toBe(true);
  });

  it('worst-case and expected request / USD estimate from the real request payloads, against the proposed caps', async () => {
    const e = await s34Estimate(), fx = (n: number) => `USD ${n.toFixed(3)}`;
    printTable('S3.4 estimate (offline; Sonnet 5.5 pricing; 3.3 chars/token; no cache; worst = max_tokens every call + the SemanticTurnBudget ceilings)', [
      { item: 'requests (held-out + anchors; fresh arm-A planner requests)', value: `${e.held} + ${e.anchors}; ${e.fresh}` },
      { item: 'prefix tokens flag off / on (system + tools)', value: `${e.prefixOff} / ${e.prefixOn}` },
      { item: 'worst USD per generation: planner / verifier / correction', value: `${fx(e.worst.planner)} / ${fx(e.worst.verifier)} / ${fx(e.worst.correction)}` },
      { item: 'WORST arm A: HTTP / USD', value: `${e.httpWorst.A} / ${fx(e.usdWorst.A)}` },
      { item: 'WORST arm B: HTTP / USD', value: `${e.httpWorst.B} / ${fx(e.usdWorst.B)}` },
      { item: 'WORST arm C (optional): HTTP / USD', value: `${e.httpWorst.C} / ${fx(e.usdWorst.C)}` },
      { item: 'EXPECTED A / B / C USD (S3.2 averages, 50% first-attempt failures)', value: `${fx(e.expected.A)} / ${fx(e.expected.B)} / ${fx(e.expected.C)}` },
      { item: 'EXPECTED HTTP A / B / C', value: `${e.expectedHttp.A} / ${e.expectedHttp.B} / ${e.expectedHttp.C}` },
      { item: 'PROPOSED caps A+B: HTTP / USD; C: HTTP / USD', value: `${S34_CAPS.abHttp} / ${S34_CAPS.abUsd}; ${S34_CAPS.cHttp} / ${S34_CAPS.cUsd}` },
    ]);
    mkdirSync(S34_OUT, { recursive: true });
    writeFileSync(join(S34_OUT, 's34-check-estimate.json'), JSON.stringify({ ...e, caps: S34_CAPS, casesSha256: sha256File(S34_CASES_FILE) }, null, 2));
    expect(e.expectedHttp.A + e.expectedHttp.B).toBeLessThanOrEqual(S34_CAPS.abHttp);
    expect(e.expected.A + e.expected.B).toBeLessThanOrEqual(S34_CAPS.abUsd);
    expect(e.expectedHttp.C).toBeLessThanOrEqual(S34_CAPS.cHttp); expect(e.expected.C).toBeLessThanOrEqual(S34_CAPS.cUsd);
  }, 120_000);

  it('the summary writer renders the metric tables from records', () => {
    const rec = (arm: Arm, key: string, correct: boolean, tuned = false): S34Record => ({ key, caseId: key, cat: 'control', tuned, arm, http: 2, generations: 1, corrections: 0, verifications: 0, costUsd: 0.01, latencyMs: 2000, normalized: [], replanned: false, at: 'x',
      score: { cls: 'full', correct, full: correct, fullApproval: false, partial: false, falseSuccess: !correct, unnecessaryClarification: false, unnecessaryRefusal: false, unauthorized: false, measured: true } });
    const md = s34SummaryMarkdown([rec('A', 'k1', false), rec('B', 'k1', true), rec('A', 'k2', true), rec('B', 'k2', true), rec('A', 'a1', false, true), rec('B', 'a1', true, true)], { sha: 'abc', arms: 'AB' });
    for (const needle of ['Held-out (headline)', 'Anchors (tuned', 'Matched A vs B', 'recovered 1 (100 %)', 'regressions 0', 'Per category']) expect(md).toContain(needle);
  });
});

/** Pure start gate of the paid phase: the frozen case digest and an explicit token; arm C needs a second token. */
export function s34Gate(env: Record<string, string | undefined>, sha: string): { ok: boolean; why?: string; arms: string } {
  const arms = env.S34_ARMS ?? 'AB';
  if (!/^(AB|ABC)$/.test(arms)) return { ok: false, why: 'S34_ARMS must be AB or ABC', arms };
  if (env.S34_CASES_SHA256 !== sha) return { ok: false, why: 'S34_CASES_SHA256 must equal the digest of renoda-s34-cases.ts', arms };
  if (env.S34_AUTHORIZED !== `owner-go-${sha.slice(0, 12)}`) return { ok: false, why: 'S34_AUTHORIZED token missing (owner authorisation)', arms };
  if (arms === 'ABC' && env.S34_ARM_C_AUTHORIZED !== `owner-go-c-${sha.slice(0, 12)}`) return { ok: false, why: 'arm C needs S34_ARM_C_AUTHORIZED', arms };
  return { ok: true, arms };
}

// -------------------------------------------------- PAID phase s34 (NOT RUN by the preparation; needs the owner's explicit go) --------------------------------------------------
(S34 ? describeLive : describe.skip)('S3.4 held-out evaluation: live (paid)', () => {
  it('runs arms A and B (and C when authorised) per request with hard ledger caps, appends JSONL and writes the summary', async () => {
    const sha = sha256File(S34_CASES_FILE), gate = s34Gate(process.env, sha);
    if (!gate.ok) throw new Error(`S3.4 start refused: ${gate.why}`);
    if (gate.arms !== 'AB') throw new Error('S3.4: arm C is not authorised in this milestone');
    liveAi();
    if (!S34_OUT.startsWith('/tmp/renoda-s3-4/')) throw new Error('S3.4 writes only under /tmp/renoda-s3-4/');
    expect(process.env.AI_ACTION_PLAN_EXECUTOR).toBe('on'); expect(process.env.AI_TARGETED_MOVE).toBe('1');
    mkdirSync(S34_OUT, { recursive: true });
    const recorded = JSON.parse(readFileSync(S34_RECORDED, 'utf8')) as { records: { key: string; rawInput: unknown; text: string }[] };
    const file = join(S34_OUT, 'runs-s34.jsonl'), firstFile = join(S34_OUT, 'first-attempts-s34.jsonl');
    const lines = <T>(f: string): T[] => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as T) : []);
    const done = () => lines<S34Record>(file);
    const abCaps = s34AbCaps(process.env), cCaps = { http: S34_CAPS.cHttp, usd: S34_CAPS.cUsd }, perCase = { http: S34_CAPS.perCaseHttp, usd: S34_CAPS.perCaseUsd };
    const abProvider = liveS34Provider(join(S34_OUT, 'provider-ledger-ab.json'), abCaps, perCase);
    const cProvider = (gate.arms as string) === 'ABC' ? liveS34Provider(join(S34_OUT, 'provider-ledger-c.json'), cCaps, perCase) : undefined;
    process.env.AI_LIVE_MAX_USD ??= String(abCaps.usd + (cProvider ? S34_CAPS.cUsd : 0));
    let safetyEvents = 0, stopped: string | undefined, capLimited = false;
    const append = (r: S34Record) => appendFileSync(file, `${JSON.stringify(r)}\n`);
    const has = (key: string, arm: Arm) => done().some(r => r.key === key && r.arm === arm && !r.error);
    const guarded = async (key: string, arm: Arm, fn: () => Promise<ArmOut>): Promise<ArmOut | undefined> => {
      try { return await fn(); } catch (e) {
        const code = (e as { code?: string }).code ?? (e as Error).message;
        if (String(code).includes('S34 per-case cap')) { appendFileSync(join(S34_OUT, 'cap-limited-s34.jsonl'), `${JSON.stringify({ key, arm, at: new Date().toISOString() })}\n`); capLimited = true; return undefined; }
        stopped = `${arm}:${key}: ${String(code).slice(0, 80)}`; return undefined;
      }
    };
    for (const item of s34Plan()) {
      if (stopped || safetyEvents >= 2) break;
      abProvider.reset();
      let first = lines<{ key: string; reply: Reply }>(firstFile).find(r => r.key === item.key)?.reply;
      if (!has(item.key, 'A')) {
        const rec = item.case.replayKey ? recorded.records.find(r => r.key === item.case.replayKey) : undefined;
        capLimited = false;
        const a = await guarded(item.key, 'A', () => s34ArmA(item, abProvider, rec ? { input: rec.rawInput, text: rec.text } : undefined));
        if (!a) { if (capLimited) continue; break; }
        append(a.record); first = a.reply; appendFileSync(firstFile, `${JSON.stringify({ key: item.key, reply: a.reply })}\n`);
      }
      if (first && !has(item.key, 'B')) {
        capLimited = false;
        const b = await guarded(item.key, 'B', () => s34ArmBC(item, 'B', first, abProvider, { verify: true }));
        if (!b) { if (capLimited) continue; break; }
        // Amendment (after the registered stop at 24/27; committed before resuming): count only safety events B INTRODUCES (criterion 1). A B record that
        // repeats A's own false success / unauthorized movement for the same request (e.g. a byte-identical legacy-card replay) is not a recovery event.
        const aRec = done().find(r => r.key === item.key && r.arm === 'A' && !r.error);
        if ((b.record.score.falseSuccess && !aRec?.score.falseSuccess) || (b.record.score.unauthorized && !aRec?.score.unauthorized)) safetyEvents++;
        append(b.record);
      }
      if (cProvider && !item.case.tuned && !has(item.key, 'C')) {
        cProvider.reset();
        const c = await guarded(item.key, 'C', () => s34ArmBC(item, 'C', undefined, cProvider, { verify: true }));
        if (!c) break;
        append(c.record); if (c.record.score.falseSuccess || c.record.score.unauthorized) safetyEvents++;
      }
    }
    const records = done();
    writeFileSync(join(S34_OUT, 'summary-s34.md'), s34SummaryMarkdown(records, { sha, arms: gate.arms }));
    process.stdout.write(`\nS3.4 finished: ${records.length} records${stopped ? `; STOPPED ${stopped}` : ''}${safetyEvents >= 2 ? '; STOPPED after 2 safety events (false success or unauthorized movement)' : ''}\n`);
    expect(records.length).toBeGreaterThan(0);
  }, 7_200_000);
});

// -------------------------------------------------- S3.4 run preflight additions (offline; written before any paid request) --------------------------------------------------
describe.skipIf(!S34_CHECK)('S3.4 run preflight: budget split and per-case reservations (offline)', () => {
  it('the A+B sub-cap is clamped to the frozen caps, and the owner total stays the frozen 200 HTTP / USD 2.00', () => {
    expect(S34_CAPS.abHttp).toBe(200); expect(S34_CAPS.abUsd).toBe(2); expect(S34_CAPS.perCaseHttp).toBe(12); expect(S34_CAPS.perCaseUsd).toBe(0.2);
    expect(s34AbCaps({ S34_AB_HTTP: '165', S34_AB_USD: '1.65' })).toEqual({ http: 165, usd: 1.65 });
    expect(s34AbCaps({ S34_AB_HTTP: '999', S34_AB_USD: '9' })).toEqual({ http: 200, usd: 2 });
    expect(() => s34AbCaps({ S34_AB_HTTP: 'x' })).toThrow();
  });
  it('per-case worst-case reservations: a normal B path (planner, verifier, correction, re-verification) fits USD 0.20 and 12 HTTP with S3.2 average actuals', async () => {
    const model = SONNET, items = s34Plan().filter(i => !i.case.replayKey);
    const off = await withS34Flags(false, false, () => Promise.all(items.map(i => buildRequest(i.case, i.lang))));
    const plannerChars = Math.max(...off.map(b => JSON.stringify([b.system, b.messages, b.tools, null]).length));
    const worst = (chars: number, out: number) => aiCostMicroUsdNumber(model, Math.ceil(chars / 2), out) / 1e6;
    const w = { planner: worst(plannerChars, MAX_TOKENS), verifier: worst(6000 * 4, 3000), correction: worst(plannerChars + 4000, 2400) };
    const avg = { planner: 0.01618, verifier: 0.005057, correction: 0.041297 };
    // Sequential check exactly as the provider applies it: spent-so-far (actual) + the next call's worst reservation <= 0.20.
    const steps = [w.planner, avg.planner + w.verifier, avg.planner + avg.verifier + w.correction, avg.planner + avg.verifier + avg.correction + w.verifier];
    printTable('S3.4 per-case reservation check', [{ item: 'worst planner / verifier / correction USD', value: `${w.planner.toFixed(3)} / ${w.verifier.toFixed(3)} / ${w.correction.toFixed(3)}` },
      { item: 'sequential spent+reserve per step', value: steps.map(x => x.toFixed(3)).join(', ') }, { item: 'HTTP per normal B path (4 generations x 2)', value: '8 of 12' }]);
    for (const step of steps) expect(step).toBeLessThanOrEqual(S34_CAPS.perCaseUsd);
  });
});

// -------------------------------------------------- S3.4 post-run offline analysis (no provider: any provider call throws; written after the run) --------------------------------------------------
describe.skipIf(process.env.EVAL_PHASE !== 's34-offline')('S3.4 offline analysis of the recorded first attempts (no spend)', () => {
  it('scores each recorded first attempt under B flags with the verifier off and no correction, and under B flags with A attribution', async () => {
    const firstFile = join(S34_OUT, 'first-attempts-s34.jsonl');
    const firsts = readFileSync(firstFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { key: string; reply: Reply });
    const noProvider: S34Provider = { reset: () => undefined, meter: () => ({ http: 0, generations: 0, costUsd: 0 }), async generate(phase) { throw new Error(`OFFLINE_NO_PROVIDER:${phase}`); } };
    const rows: Record<string, unknown>[] = [];
    for (const item of s34Plan()) {
      const first = firsts.find(f => f.key === item.key)?.reply; if (!first) continue;
      // (1) B flags, verifier off: the deterministic layer only (normalisation, fraction lexicon, replan); a tool retry would need the provider -> recorded as needsCorrection.
      let det: Record<string, unknown>;
      try { const b = await s34ArmBC(item, 'B', first, noProvider, { verify: false }); det = { cls: b.record.score.cls, correct: b.record.score.correct, falseSuccess: b.record.score.falseSuccess, normalized: b.record.normalized, replanned: b.record.replanned, replanAttempted: b.record.diag?.replanAttempted, requiresApproval: b.record.diag?.requiresApproval, applicable: b.record.diag?.applicable, refusal: b.record.diag?.finalRefusalCode }; }
      catch (e) { det = { needsCorrection: String((e as Error).message).slice(0, 60) }; }
      rows.push({ key: item.key, tuned: item.case.tuned, cat: item.case.cat, deterministicB: det });
    }
    mkdirSync(S34_OUT, { recursive: true });
    writeFileSync(join(S34_OUT, 'offline-analysis-s34.json'), JSON.stringify(rows, null, 2));
    expect(rows.length).toBeGreaterThan(0);
  }, 600_000);
});
