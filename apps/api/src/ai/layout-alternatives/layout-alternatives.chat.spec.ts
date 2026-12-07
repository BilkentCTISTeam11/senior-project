import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { sceneDigestOf } from '../propose/action-plan';
import { canonicalJson } from '../propose/input-hash';
import type { LayoutRequestIntent } from '../chat/layout-alternatives-request';
import type { InteractionContext } from '../propose/interaction-context';
import { BASE_SCENE, DESIGN_ID, makeWorld, OTHER_DESIGN_ID, OTHER_USER, poolStandIn, USER } from './__fixtures__/alternatives-world';

const CONVERSATION = '00000000-0000-4000-8000-0000000000c1';
const USER_MESSAGE = '00000000-0000-4000-8000-0000000000c2';
const REQUEST = '00000000-0000-4000-8000-0000000000c3';
const intent: LayoutRequestIntent = {
  scope: 'whole-room', scopeQuote: 'Suggest layout alternatives for this room.',
  keepTargets: [{ category: 'lambader', selector: 'only', quote: 'Keep the lamp where it is.' }],
  unsupported: [], preference: { balance: 'symmetric', quote: 'I prefer a symmetric layout.' },
};
const instruction = [intent.scopeQuote, intent.keepTargets[0]!.quote, intent.preference!.quote].join(' ');
const confirmation = { chatRequestId: REQUEST, confirmedScope: 'whole-room', confirmedBalance: 'symmetric' } as const;
const source = { conversationId: CONVERSATION, messageId: USER_MESSAGE };
const text = (value: string) => ({ type: 'text', text: value });

function setup(message = instruction) {
  const runner = poolStandIn();
  const alternatives = vi.spyOn(runner, 'alternatives');
  const verify = vi.spyOn(runner, 'verify');
  const world = makeWorld('open', runner);
  const time = new Date();
  const userRow = { id: USER_MESSAGE, conversationId: CONVERSATION, role: 'user', createdAt: time, content: [text(message)] };
  const assistantRow = { id: REQUEST, conversationId: CONVERSATION, role: 'assistant', truncated: false, createdAt: time, content: [text('Confirm scope in the editor.')] as unknown[] };
  const rows = [userRow, assistantRow];
  const conversation = { userId: USER as string, deletedAt: null as Date | null };
  Object.assign(world.prisma, { aiChatMessage: { findFirst: async ({ where }: {
    where: { id: string; conversationId?: string; role: string; truncated?: boolean; conversation: { userId: string; deletedAt?: null }; createdAt?: { gte: Date } };
  }) => rows.find((row) => row.id === where.id && row.role === where.role && (!where.createdAt || row.createdAt >= where.createdAt.gte)
    && (where.conversationId === undefined || row.conversationId === where.conversationId)
    && (where.truncated === undefined || ('truncated' in row && row.truncated === where.truncated))
    && where.conversation.userId === conversation.userId && (where.conversation.deletedAt === undefined || conversation.deletedAt === null)) },
  });
  const issue = async (claims = intent, interaction?: InteractionContext) => {
    const stored = await world.service.prepareChatRequest(USER, DESIGN_ID, source, claims, interaction);
    if (stored) assistantRow.content.push(stored);
    return stored;
  };
  return { ...world, alternatives, verify, issue, rows, userRow, assistantRow, conversation };
}

it('generates only on explicit confirmation and reconstructs chat scope and preference at approve', async () => {
  const h = setup();
  expect(await h.issue()).toMatchObject({
    type: 'renoda_layout_alternatives_request', userMessageId: USER_MESSAGE, designId: DESIGN_ID, baseVersion: 3,
    baselineDigest: sceneDigestOf(BASE_SCENE), protectedItemIds: ['lamp'], requestText: instruction, intent,
  });
  expect(h.alternatives).not.toHaveBeenCalled();
  const created = await h.service.create(USER, DESIGN_ID, confirmation);
  expect(created).toMatchObject({ proposalId: REQUEST, preset: 'chat', profile: { id: REQUEST, revision: 1 }, baseVersion: 3 });
  expect(h.alternatives).toHaveBeenCalledOnce();
  const [input] = h.alternatives.mock.calls[0]!;
  expect(input.constraints).toMatchObject({ protectedObjectIds: ['lamp'], baseRevision: '3' });
  expect(input.constraints.movementScopeIds).not.toContain('lamp');
  expect(input.constraints).not.toHaveProperty('requiredRoutes');
  expect(input.verifyOptions?.policy).toBe('s4.5');
  expect(input.profile).toMatchObject({ ownerId: USER, balance: { provenance: 'explicit', source: USER_MESSAGE, value: 'symmetric' } });
  expect((await h.service.create(USER, DESIGN_ID, confirmation)).proposalId).toBe(REQUEST);
  await expect(h.service.create(USER, DESIGN_ID, { chatRequestId: REQUEST, confirmedScope: 'whole-room' }))
    .rejects.toMatchObject({ response: { code: 'ALT_CHAT_CONFIRMATION_MISMATCH' } });
  expect(h.alternatives).toHaveBeenCalledOnce();

  const candidate = created.alternatives[0]!;
  expect(candidate.applicable).toBe(true);
  expect(candidate.scene.items.find(({ id }) => id === 'lamp')).toEqual(BASE_SCENE.items.find(({ id }) => id === 'lamp'));
  const proposal = h.prisma.rows[0]!;
  const original = proposal.constraintsJson;
  proposal.constraintsJson = { ...input.constraints, protectedObjectIds: [], movementScopeIds: [...input.constraints.movementScopeIds, 'lamp'] };
  proposal.constraintsDigest = createHash('sha256').update(canonicalJson(proposal.constraintsJson)).digest('hex');
  await expect(h.service.approve(USER, DESIGN_ID, REQUEST, candidate.candidateId)).rejects.toMatchObject({ response: { code: 'ALT_STALE' } });
  expect(h.verify).not.toHaveBeenCalled();
  proposal.constraintsJson = original;
  proposal.constraintsDigest = createHash('sha256').update(canonicalJson(original)).digest('hex');

  const originalKnowledge = proposal.knowledgeJson;
  proposal.preset = 'free';
  proposal.knowledgeJson = {};
  await expect(h.service.approve(USER, DESIGN_ID, REQUEST, candidate.candidateId))
    .rejects.toMatchObject({ response: { code: 'ALT_TAMPERED', details: { what: 'chat-source' } } });
  proposal.preset = 'chat';
  proposal.knowledgeJson = originalKnowledge;

  const approved = await h.service.approve(USER, DESIGN_ID, REQUEST, candidate.candidateId);
  expect(h.verify.mock.calls[0]![0].constraints).toEqual(input.constraints);
  expect(approved.design.scene).toEqual(candidate.scene);
  expect(h.prisma.events).toHaveLength(1);
  expect((await h.service.undo(USER, DESIGN_ID, REQUEST)).design.scene).toEqual(BASE_SCENE);
}, 60_000);

it.each([
  { scopeQuote: 'Move the coffee table by the sofa.' },
  { scopeQuote: 'Move it.' },
  { scopeQuote: 'Suggest room alternatives and paint the walls.' },
  { scopeQuote: 'Suggest room alternatives.', ignored: 'Paint the walls green.' },
  { scopeQuote: 'Suggest room alternatives.', ignored: 'Keep everything where it is.' },
  { scopeQuote: 'Suggest room alternatives.', ignored: 'I prefer symmetrical. I prefer asymmetrical.' },
  { scopeQuote: 'Suggest room alternatives.', unsupported: ['Make the walls green.'] },
])('does not let the model widen or discard %j', async ({ scopeQuote, ignored, unsupported = [] }) => {
  const h = setup([scopeQuote, ignored, ...unsupported].filter(Boolean).join(' '));
  expect(await h.issue({ scope: 'whole-room', scopeQuote, keepTargets: [], unsupported, preference: null })).toBeUndefined();
  await expect(h.service.create(USER, DESIGN_ID, confirmation)).rejects.toMatchObject({ response: { code: 'ALT_CHAT_REQUEST_NOT_FOUND' } });
  expect(h.alternatives).not.toHaveBeenCalled();
});

it.each(['unconfirmed', 'wrong-owner', 'wrong-design', 'stale-version', 'stale-scene', 'deleted-chat', 'forged-keeps'])(
  'refuses %s before the generator', async (kind) => {
    const h = setup();
    const request = (await h.issue())!;
    let input: { chatRequestId: string; confirmedScope?: string; confirmedBalance?: 'symmetric' } = confirmation;
    let code = 'ALT_CHAT_REQUEST_NOT_FOUND';
    if (kind === 'unconfirmed') { input = { chatRequestId: REQUEST }; code = 'VALIDATION_FAILED'; }
    if (kind === 'wrong-owner') h.conversation.userId = OTHER_USER;
    if (kind === 'wrong-design') request.designId = OTHER_DESIGN_ID;
    if (kind === 'stale-version') { h.designs.design.version += 1; code = 'ALT_STALE'; }
    if (kind === 'stale-scene') { h.designs.design.scene = { ...BASE_SCENE, items: BASE_SCENE.items.slice(1) }; code = 'ALT_STALE'; }
    if (kind === 'deleted-chat') h.conversation.deletedAt = new Date();
    if (kind === 'forged-keeps') { request.protectedItemIds = []; code = 'ALT_STALE'; }
    await expect(h.service.create(USER, DESIGN_ID, input)).rejects.toMatchObject({ response: { code } });
    expect(h.alternatives).not.toHaveBeenCalled();
  },
);

it('protects every selected scene item and an indirect support, and fails on stale editor selections', async () => {
  const h = setup('Bu salon için yerleşim önerileri sun.');
  const claims: LayoutRequestIntent = { scope: 'whole-room', scopeQuote: h.userRow.content[0]!.text, keepTargets: [], unsupported: [], preference: null };
  const support = BASE_SCENE.items.find(({ id }) => id === 'unit')!;
  const screen = { ...support, id: 'supported-screen', anchor: 'SURFACE' as const, parentItemId: support.id };
  h.designs.design.scene = { ...BASE_SCENE, items: [...BASE_SCENE.items, screen] };
  const interaction = { designId: DESIGN_ID, designVersion: 3, selectedItemIds: ['supported-screen', 'coffee'], operations: [] };
  expect(await h.issue(claims, { ...interaction, designVersion: 2 })).toBeUndefined();
  const request = await h.issue(claims, interaction);
  expect(request).toMatchObject({ protectedItemIds: ['coffee', 'supported-screen'], intent: { preference: null } });
  await h.service.create(USER, DESIGN_ID, { chatRequestId: REQUEST, confirmedScope: 'whole-room' });
  const [input] = h.alternatives.mock.calls[0]!;
  expect(input.constraints.protectedObjectIds).toEqual(expect.arrayContaining(['coffee', 'supported-screen', 'unit']));
  expect(input.constraints.movementScopeIds).not.toContain('unit');
  expect(input.profile).toBeUndefined();
}, 60_000);
