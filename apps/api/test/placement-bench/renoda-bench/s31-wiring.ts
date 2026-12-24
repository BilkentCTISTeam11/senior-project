import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { RoomDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { vi } from 'vitest';
import { ChatDesignTools, type ChatTurn } from '../../../src/ai/chat/design-tools';
import type { PlanProposal } from '../../../src/ai/propose/plan-proposal';
import type { DesignProposeDto } from '../../../src/ai/propose/propose.dto';
import { AiProposeService } from '../../../src/ai/propose/propose.service';
import { BASE_VERSION, DESIGN_ID, PRODUCTS, productDimsOf, roomDocumentOf, sceneOf, type PlanCase } from './plan-cases';
import { chatBinder } from './s31-chat-fixture';

/*
 * S3.1 WA wiring shared by s31-intent.spec.ts and s31-replay.spec.ts: the REAL ChatDesignTools and the REAL AiProposeService plan path with
 * fake ports (no provider, no database), wired exactly as s23-integration.spec.ts wires them. `sceneOf` may be transformed (a composition
 * member, a locked item) to build fixtures the plan cases do not have.
 */
export const OWNER = 'owner';
export const ON = { AI_TARGETED_MOVE: '1', AI_ACTION_PLAN_EXECUTOR: 'on' } as const;
// Owner decision 2026-12-09: these flags are ON when unset. The bench's "off" states are the KILL SWITCH ('off'), so an unlisted key is set to 'off', never deleted.
const ENV_KEYS = ['AI_TARGETED_MOVE', 'AI_ACTION_PLAN_EXECUTOR', 'AI_TARGETED_EXECUTOR'] as const;
export const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
export const setEnv = (values: Partial<Record<(typeof ENV_KEYS)[number], string>>) => {
  for (const k of ENV_KEYS) process.env[k] = values[k] !== undefined ? values[k] : 'off';
};
export const restoreEnv = () => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } };

export type FixtureCase = Pick<PlanCase, 'items' | 'room'>;
export type SceneTransform = (scene: SceneDocument) => SceneDocument;
export const d = (product: string) => ({ category: PRODUCTS[product]!.category, selector: 'only' });
export const disp = (direction: string, distanceM: number) => ({ kind: 'displacement', direction, distanceM });
export const decode = (content: string) => JSON.parse(content.split('\n')[1]!) as Record<string, unknown>;

export function chatTools(c: FixtureCase, transform: SceneTransform = (s) => s) {
  const scene = transform(sceneOf(c));
  const detail = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, name: 'Salon', itemCount: scene.items.length, scene, cost: { total: 0 } };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue({ dims: productDimsOf(), priced: new Map() }), propose: vi.fn(), save: vi.fn() };
  const room = RoomDocumentSchema.parse(roomDocumentOf(c.room));
  const prisma = { product: { findMany: vi.fn().mockResolvedValue([]) }, room: { findFirst: vi.fn().mockResolvedValue({ id: scene.roomId, name: 'Room', document: room }), findMany: vi.fn().mockResolvedValue([{ id: scene.roomId, name: 'Room', document: room, designs: [{ id: DESIGN_ID }] }]) } };
  return new ChatDesignTools(prisma as never, designs as never, { detailForAiById: vi.fn() } as never);
}

/** One propose_rearrange call through the real tool (flag on). `turn.source` is what chat.service would pass. */
export async function toolCall(c: FixtureCase, userRequest: string, input: Record<string, unknown>, opts: { transform?: SceneTransform; source?: ChatTurn['source'] } = {}) {
  setEnv(ON);
  return chatTools(c, opts.transform).execute('propose_rearrange', { designId: DESIGN_ID, note: userRequest.slice(0, 190), ...input }, OWNER, undefined, { userRequest, ...(opts.source ? { source: opts.source } : {}) });
}
export const planOf = (result: { placement?: unknown }) => structuredClone((result.placement as { planProposal: PlanProposal }).planProposal);

const OK_EVAL = async () => ({ validation: { ok: true, issues: [], clearances: [] }, cost: { currency: 'TRY', surfaceLines: [], lines: [], vendors: [], total: 0, itemCount: 0, unpriced: [] }, dims: productDimsOf() });
const binder = chatBinder(OWNER);
export function apiWorld(c: FixtureCase, transform: SceneTransform = (s) => s) {
  const scene = transform(sceneOf(c));
  const design = { id: DESIGN_ID, roomId: scene.roomId, version: BASE_VERSION, scene };
  const designs = {
    owned: vi.fn(async (userId: string) => { if (userId !== OWNER) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' }); return design; }),
    roomDocument: vi.fn(async () => roomDocumentOf(c.room)),
    evaluate: vi.fn(OK_EVAL), assertProductRules: vi.fn(async () => undefined),
  };
  const entitlements = {
    aiProposalReceipt: vi.fn(async () => null), assertUser: vi.fn(async () => undefined), assertPlacements: vi.fn(async () => undefined), placementHeadroom: vi.fn(async () => ({ perRoom: null, total: null, others: 0 })), assertAiPropose: vi.fn(),
    forUser: vi.fn(async () => ({ placementsPerDesign: { used: 0, limit: 15 }, credits: { total: 2 }, aiDailyAttempts: 10, aiMonthlyCostCapCents: 50 })),
    consumeAiProposal: vi.fn(async (_u: string, _c: unknown, snapshot: unknown) => ({ id: 'receipt-1', proposalJson: snapshot })),
  };
  const lease = { subject: 'user:u1', renew: vi.fn(), release: vi.fn(async () => undefined) };
  const pipeline = { run: vi.fn(async () => { throw new Error('the plan path must never run the S1 pipeline / a provider'); }) };
  const prisma = { aiProposalReceipt: { findUnique: vi.fn() }, interactionEvent: { create: vi.fn() }, aiChatMessage: binder.aiChatMessage };
  const service = new AiProposeService(
    designs as never, entitlements as never, { pinnedFor: vi.fn(async () => []) } as never, { acquire: vi.fn(async () => lease) } as never,
    { operationUsage: vi.fn(async () => ({ rows: [], calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicroUsd: 0n, durationMs: 0 })) } as never,
    { assertDailyOperations: vi.fn(async () => undefined), assertUserMonthlyBudget: vi.fn(async () => undefined) } as never,
    { styles: async () => ['modern'], categories: async () => ['lambader'] } as never, pipeline as never, prisma as never, { get: () => false } as never,
    { contextForRoom: vi.fn(async () => null) } as never,
  );
  return { service, designs, pipeline, scene };
}
export const dtoOf = (plan: PlanProposal): DesignProposeDto =>
  ({ requestKey: 'k-' + Math.random().toString(36).slice(2), baseVersion: BASE_VERSION, brief: 'plan', mode: 'PLACE_ONLY', allowMoveManual: true, plan: binder.bind(plan) }) as DesignProposeDto;
/** The card's planProposal through the real service plan path. Returns the response or the HTTP error code. */
export async function proposeCard(c: FixtureCase, plan: PlanProposal, transform?: SceneTransform) {
  setEnv(ON);
  const world = apiWorld(c, transform);
  try { return { out: await world.service.propose(OWNER, DESIGN_ID, dtoOf(plan)), world }; }
  catch (e) { const r = (e as { response?: { code?: string; details?: unknown } }).response; return { error: r?.code ?? String(e), details: r?.details, world }; }
}
