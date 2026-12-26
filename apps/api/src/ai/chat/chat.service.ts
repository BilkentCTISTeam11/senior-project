import type { ContentBlock, ImageBlockParam, MessageParam, ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { decodeComposeDraft } from '@keyif/scene-schema';
import { COMPARATIVE_AMOUNTS, CanonicalDestinationSchema, destinationInconsistency, DISPLACEMENT_DIRECTIONS, DISPLACEMENT_FRAMES } from '@keyif/scene-engine';
import { AppConfigService } from '../../config/app-config.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AiClient, CHAT_RESPONSE_TOKENS, MAX_PROMPT_TOKENS, worstCaseCost } from '../ai.client';
import { AiHttpException } from '../ai-http';
import { AiError, AiChatCreditsError } from '../ai.errors';
import { AiLeaseService, type AiLease } from '../ai-lease.service';
import { AiUsageService } from '../ai-usage.service';
import { AiUserLimitsService } from '../ai-user-limits.service';
import type { AiChatResult } from '../ai.types';
import { ChatAccessService } from './chat-access.service';
import { isFatalToolError, isTurnLimit } from './fatal-error';
import { ChatError, type ChatEvent, type ChatMode, type ChatTier, type ProductCard, type StoreMap, type Placement, type Fit, type BudgetSplit, type InquiryDraft, type ModularConfiguration } from './chat.events';
import { type AnonymousChatDto, type ChatMessageDto } from './chat.dto';
import { chatSystem } from './chat.prompt';
import { ChatRouter } from './router';
import { ChatTools, untrustedData } from './tools';
import { ChatDelegate } from './delegate';
import { ChatCommerceTools } from './commerce-tools';
import { ChatVisualSearch } from './visual-search';
import { prepareChatImage } from './visual-images';
import { canonicalJson } from '../propose/input-hash';
import { InteractionContextSchema, type InteractionContext } from '../propose/interaction-context';
import { isPlanCardBlock, issuedPlanCardOf, startPlanCardAttempt, storePlanCard, type PlanCardAttempt } from '../propose/plan-card-integrity';
import { PlanProposalSchema } from '../propose/plan-proposal';
import { storedUserText, userRequestOfStored } from '../propose/user-turn';
import { semanticCorrectionEnabled, SemanticCorrectionTurn, SemanticTurnBudget, type TurnLedger } from './semantic-correction';
import { clarificationOf, recoveryParentOf, substitutedKinds, withSubstitution, type RecoverySink } from './recovery-turn';
import { priorTurnOf } from './prior-turn';
import { askedSinceResult, CUT_OFF, INCOMPLETE, LAYOUT_SCOPE_QUESTION, linksProduct, QUESTION_LIMIT, QUESTION_LIMIT_PROMPT, REFUSAL, withinQuestionLimit } from './question-limit';
import { userTextsOf } from './room-design';
import type { PriorTurn } from '../propose/target-resolver';
import { toolRecoveryEnabled } from '../propose/semantic-contract';
import { assessCard, semanticSceneOf, SEMANTIC_CLARIFY, SEMANTIC_CLARIFY_EN, SEMANTIC_RETRY, TOOL_RETRY, unavailableSemanticCheck } from './semantic-chat';
import { LayoutAlternativesService } from '../layout-alternatives/layout-alternatives.service';
import {
  isLayoutRequestBlock, layoutRequestCard, LAYOUT_REQUEST_PROMPT, LAYOUT_REQUEST_TOOL, LAYOUT_REQUEST_TOOL_DEFINITION, LAYOUT_REQUEST_TOOL_INPUT,
  LAYOUT_SCOPE_CLARIFY, storedLayoutRequestOf, type LayoutAlternativesRequestCard, type StoredLayoutRequest,
} from './layout-alternatives-request';

import { completeToolHistory, DETAIL_ROW_LIMIT, fitHistory, FETCH_ROW_LIMIT, omittedNote, usableRows } from './history-window';

/**
 * Per-turn tool loop cap (was 6: a few retried or chained searches ended the turn with "Bu konuşma uzadı"). Reaching it now
 * makes one last tool-free call that answers from what was found. The conversation itself has no turn or row cap any more:
 * only the newest turns reach the model (history-window.ts), so a long conversation continues.
 */
const TOOL_ROUNDS = 12;
/** Output allowance of the tool-free wrap-up call, on top of the turn's normal CHAT_RESPONSE_TOKENS (4000) budget. */
const WRAP_UP_TOKENS = 1500;
/** A tool round that would leave less than this much of the turn's 4000 output tokens triggers the wrap-up, so a long chain never ends on max_tokens. */
const WRAP_UP_FLOOR = 800;
const WRAP_UP_HINT = 'The tool-call budget for this turn is used up. Do not call any more tools. Answer now from what the tools already returned: say briefly what you found or did, what is still missing, and suggest one concrete next step for the user. Never claim an action happened if it only produced a pending card.';
const cardSchema = z.object({
  id: z.string().uuid(), slug: z.string(), name: z.string(), price: z.number(), currency: z.string(),
  vendor: z.string(), category: z.string(), dimsCm: z.object({ width: z.number(), depth: z.number(), height: z.number() }),
  colours: z.array(z.string()), styleTags: z.array(z.string()), image: z.string().nullable(),
});
const cutoff = () => new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
const blocks = (content: unknown): ContentBlock[] => Array.isArray(content) ? content as ContentBlock[] : [];
const textOf = (content: unknown) => blocks(content).filter((block) => block.type === 'text').map((block) => block.text).join('');
const json = (content: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(content)) as Prisma.InputJsonValue;
const reservation = (model: string) => worstCaseCost(model, MAX_PROMPT_TOKENS, CHAT_RESPONSE_TOKENS);

/**
 * Only a disconnect, a budget/credit/cost-cap refusal or a ChatError ends the turn. Any other tool failure (a worker
 * timeout, provider 5xx, invalid output, ...) is reported to the model as TOOL_FAILED so the paid turn can still answer.
 */
/** Rebuild only allowlisted product references, never raw tool results, thinking or signatures, for HTTP history. */
export function productsFromHistory(content: unknown): ProductCard[] {
  const out: ProductCard[] = [];
  for (const block of Array.isArray(content) ? content as Record<string, unknown>[] : []) {
    if (block.type !== 'tool_result' || typeof block.content !== 'string') continue;
    const match = /^<UNTRUSTED_DATA>\n([\s\S]*)\n<\/UNTRUSTED_DATA>$/.exec(block.content);
    if (!match) continue;
    try {
      const value = JSON.parse(match[1]!) as { items?: unknown[] };
      for (const candidate of Array.isArray(value.items) ? value.items : [value]) {
        const result = cardSchema.safeParse(candidate);
        if (result.success) out.push(result.data);
      }
    } catch { /* Historical invalid tool payloads are never rendered. */ }
  }
  return out.slice(0, 10);
}
/** Products the answer names, by product link (`/p/<slug>`, the prompt's form) or by id (older answers). */
export function referencedProducts(text: string, products: Iterable<ProductCard>): ProductCard[] {
  return [...products]
    .filter((product) => text.includes(product.id) || text.includes(`/p/${product.slug}`) || text.includes(`/p/${encodeURIComponent(product.slug)}`))
    .slice(0, 10);
}

const mapSchema = z.object({
  kind: z.literal('store_map'), vendorName: z.string(), vendorSlug: z.string(),
  locations: z.array(z.object({ id: z.string(), name: z.string(), address: z.string(), city: z.string(), district: z.string().nullable(), latitude: z.number(), longitude: z.number() })).max(10),
});
/** The last store map a turn's tool results carried, for HTTP history (allowlisted fields only). */
export function mapFromHistory(content: unknown): StoreMap | undefined {
  let found: StoreMap | undefined;
  for (const block of Array.isArray(content) ? content as Record<string, unknown>[] : []) {
    if (block.type !== 'tool_result' || typeof block.content !== 'string') continue;
    const match = /^<UNTRUSTED_DATA>\n([\s\S]*)\n<\/UNTRUSTED_DATA>$/.exec(block.content);
    if (!match) continue;
    try {
      const value = mapSchema.safeParse(JSON.parse(match[1]!));
      if (value.success) { const { kind: _kind, ...map } = value.data; found = map; }
    } catch { /* Historical invalid tool payloads are never rendered. */ }
  }
  return found;
}

const wallFinishPaintSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('product'), productId: z.string().uuid(), slug: z.string().max(200), name: z.string().max(160), vendor: z.string().max(160), image: z.string().nullable(), hex: z.string().regex(/^#[0-9a-f]{6}$/), key: z.string().min(1).max(80), deltaE: z.number().finite().nonnegative() }),
  z.object({ source: z.literal('library'), key: z.string().min(1).max(80), hex: z.string().regex(/^#[0-9a-f]{6}$/), deltaE: z.number().finite().nonnegative() }),
]);
const replaceCurrentSchema = z.object({ price: z.number().finite().nonnegative().optional(), currency: z.string().max(10).optional(),
  dimsCm: z.object({ width: z.number().finite().positive(), depth: z.number().finite().positive(), height: z.number().finite().positive() }).optional() });
const removeItemCardSchema = z.object({ itemId: z.string().min(1).max(128), name: z.string().max(160), image: z.string().nullable(), price: z.number().finite().nonnegative().optional() });
const destinationHintSchema = z.object({
  kind: z.enum(['closer', 'farther', 'near', 'displacement']), referenceId: z.string().min(1).max(128).optional(), direction: z.enum(DISPLACEMENT_DIRECTIONS).optional(),
  frame: z.enum(DISPLACEMENT_FRAMES).optional(), amount: z.enum(COMPARATIVE_AMOUNTS).optional(), distanceM: z.number().finite().positive().max(100).optional(),
}).strict();
const placementPayloadSchema = z.union([
  z.object({ kind: z.literal('place').optional(), designId: z.string().uuid(), note: z.string().max(200).optional(), products: z.array(cardSchema.extend({ quantity: z.number().int().min(2).max(12).optional() })).min(1).max(6) }),
  z.object({ kind: z.literal('rearrange'), designVersion: z.number().int().min(0).optional(), arrangeVariant: z.literal('different').optional(), designId: z.string().uuid(), products: z.array(cardSchema.extend({ quantity: z.number().int().min(2).max(12).optional() })).max(6), note: z.string().max(200).optional(), seatingIntent: z.enum(['auto', 'tv', 'conversation']).optional(), moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), moveReferenceItemId: z.string().min(1).max(128).optional(), moveReferenceItemIds: z.tuple([z.string().min(1).max(128), z.string().min(1).max(128)]).optional(), destinationHint: destinationHintSchema.optional(), canonicalDestination: z.array(CanonicalDestinationSchema.refine((clause) => !destinationInconsistency(clause))).min(1).max(2).optional(), userRequest: z.string().min(1).max(2000).optional(), extraConstraints: z.array(z.string().min(1).max(60)).min(1).max(4).optional(), keepItemIds: z.array(z.string().min(1).max(128)).min(1).max(8).optional(), planProposal: PlanProposalSchema.optional() }),
  z.object({ kind: z.literal('replace'), designId: z.string().uuid(), itemId: z.string().min(1).max(128), product: cardSchema, itemName: z.string().max(160).optional(), current: replaceCurrentSchema.optional() }),
  z.object({ kind: z.literal('remove'), designId: z.string().uuid(), items: z.array(removeItemCardSchema).min(1).max(8), alsoRemoved: z.array(removeItemCardSchema).max(40).optional(), saving: z.number().finite().positive().optional(), currency: z.string().max(10).optional() }),
  z.object({ kind: z.literal('wall_finish'), designId: z.string().uuid(), walls: z.array(z.number().int().min(1).max(40)).min(1).max(40), allWalls: z.boolean(), requestedHex: z.string().regex(/^#[0-9a-f]{6}$/).nullable(), paint: wallFinishPaintSchema }),
  z.object({ kind: z.literal('room_design'), designId: z.string().uuid(), designVersion: z.number().int().min(0), brief: z.string().min(1).max(2000), style: z.string().min(1).max(40).optional(), budgetMaxTry: z.number().int().positive().max(10_000_000).optional() }),
  z.object({ kind: z.literal('opening_product'), designId: z.string().uuid(), opening: z.object({ id: z.string().min(1).max(64), type: z.enum(['DOOR', 'WINDOW']), wallNumber: z.number().int().min(1).max(40).nullable(), widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive(), sillCm: z.number().finite().nonnegative() }),
    product: cardSchema, fit: z.enum(['fits', 'resize']), resizeTo: z.object({ widthCm: z.number().finite().positive(), heightCm: z.number().finite().positive() }).optional(), sillKeptCm: z.number().finite().nonnegative().optional(), sillSetCm: z.number().finite().nonnegative().optional(), replaces: z.string().max(160).optional() }),
]);
const designCardSchemas = {
  placement: z.union([
    z.object({ kind: z.literal('placement'), placement: placementPayloadSchema }),
    z.object({ kind: z.literal('placement'), designId: z.string().uuid(), products: z.array(cardSchema).min(1).max(6) }),
  ]),
  fit: z.object({ kind: z.literal('fit'), designId: z.string().uuid(), productId: z.string().uuid(), fits: z.boolean(), reasons: z.array(z.string().max(200)).max(10) }),
  inquiry: z.object({ kind: z.literal('inquiry'), productId: z.string().uuid(), productSlug: z.string().min(1).max(200), productName: z.string().max(160), vendorName: z.string().max(160), body: z.string().min(1).max(2000) }),
  modular: z.object({ kind: z.literal('modular'), systemId: z.string().uuid(), systemSlug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200), systemName: z.string().max(160), url: z.string().max(2500), summary: z.string().max(600) }).refine((card) => {
    const base = `/configure/${encodeURIComponent(card.systemSlug)}`;
    if (card.url === base) return true;
    if (!card.url.startsWith(`${base}?compose=`)) return false;
    const params = new URLSearchParams(card.url.slice(base.length + 1));
    if ([...params.keys()].length !== 1 || !params.has('compose')) return false;
    const decoded = decodeComposeDraft(params.get('compose')!);
    return decoded.ok && decoded.draft.s === card.systemId;
  }),
  budget: z.object({ kind: z.literal('budget'), budgetTry: z.number().finite().nonnegative(), rows: z.array(z.object({ category: z.string().max(120), shareTry: z.number().finite().nonnegative() })).max(20) }),
};
/** A turn keeps every inquiry draft its tools prepared, up to this many. */
const INQUIRY_CARD_LIMIT = 3;
type DesignCards = { placement?: Placement; fit?: Fit; budget?: BudgetSplit; inquiries?: InquiryDraft[]; modular?: ModularConfiguration; layoutAlternativesRequest?: LayoutAlternativesRequestCard };
const ONE_CARD_HINT = 'Only one change card per turn. Tell the user this change will be prepared next, after they apply the current card.';
/** A change card (the single placement slot) already exists in this turn. */
/** S1.4 / S3.1: what the tool learns about the turn: the user's own message and the stored chat message it came from (`source`, read back by the server). */
const turnOf = (ctx: { userRequest?: string; source?: { conversationId: string; messageId: string }; prior?: PriorTurn }): { userRequest?: string; source?: { conversationId: string; messageId: string }; prior?: PriorTurn } =>
  ({ ...(ctx.userRequest !== undefined ? { userRequest: ctx.userRequest } : {}), ...(ctx.source ? { source: ctx.source } : {}), ...(ctx.prior ? { prior: ctx.prior } : {}) });
const cardTaken = (cards: DesignCards) => cards.placement !== undefined;
/** Later single cards replace earlier ones; inquiry drafts accumulate. */
function mergeDesignCards(base: DesignCards, next: DesignCards): DesignCards {
  const inquiries = [...(base.inquiries ?? []), ...(next.inquiries ?? [])].slice(0, INQUIRY_CARD_LIMIT);
  return { ...base, ...next, ...(inquiries.length ? { inquiries } : {}) };
}
/** Replay structured cards only from validated tool results, never from generated text. */
export function designCardsFromHistory(content: unknown): DesignCards {
  const out: DesignCards = {};
  for (const block of Array.isArray(content) ? content as Record<string, unknown>[] : []) {
    if (block.type !== 'tool_result' || typeof block.content !== 'string' || block.is_error) continue;
    const match = /^<UNTRUSTED_DATA>\n([\s\S]*)\n<\/UNTRUSTED_DATA>$/.exec(block.content);
    if (!match) continue;
    try {
      const raw: unknown = JSON.parse(match[1]!);
      const placement = designCardSchemas.placement.safeParse(raw);
      const fit = designCardSchemas.fit.safeParse(raw);
      const budget = designCardSchemas.budget.safeParse(raw);
      const inquiry = designCardSchemas.inquiry.safeParse(raw);
      const modular = designCardSchemas.modular.safeParse(raw);
      if (placement.success) {
        if ('placement' in placement.data) {
          const card = placement.data.placement;
          // Coordinated plans are authorized by the terminal assistant message.
          if (!(card.kind === 'rearrange' && card.planProposal)) out.placement = card;
        }
        else { const { kind: _kind, ...value } = placement.data; out.placement = value; }
      }
      if (fit.success) { const { kind: _kind, ...value } = fit.data; out.fit = value; }
      if (inquiry.success && (out.inquiries?.length ?? 0) < INQUIRY_CARD_LIMIT) { const { kind: _kind, ...value } = inquiry.data; (out.inquiries ??= []).push(value); }
      if (modular.success) { const { kind: _kind, ...value } = modular.data; out.modular = value; }
      if (budget.success) { const { kind: _kind, ...value } = budget.data; out.budget = value; }
    } catch { /* Ignore malformed historical cards. */ }
  }
  return out;
}

export { completeToolHistory };

/** S1.3: the interaction context counts only for the open design it was recorded for (a different designId is ignored, never an error). */
export function interactionOf(dto: Pick<ChatMessageDto, 'designId' | 'interaction'>): InteractionContext | undefined {
  if (!dto.designId || !dto.interaction) return undefined;
  const parsed = InteractionContextSchema.safeParse(dto.interaction);
  return parsed.success && parsed.data.designId === dto.designId ? parsed.data : undefined;
}

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
/**
 * R-091: what one `requestKey` stands for. `interaction` is deliberately not part of it: it is live editor state that legitimately
 * changes between two attempts of the same message.
 */
export function chatInputHash(conversationId: string, dto: ChatMessageDto): string {
  return sha256(canonicalJson({
    conversationId, text: dto.text.trim(), mode: dto.mode ?? 'auto', designId: dto.designId ?? null,
    image: dto.image ? sha256(Buffer.from(dto.image.data, 'base64')) : null,
  }));
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChatAccessService,
    private readonly router: ChatRouter,
    private readonly tools: ChatTools,
    private readonly ai: AiClient,
    private readonly leases: AiLeaseService,
    private readonly limits: AiUserLimitsService,
    private readonly usage: AiUsageService,
    private readonly config: AppConfigService,
    private readonly delegate: ChatDelegate,
    private readonly commerce: ChatCommerceTools,
    private readonly visual: ChatVisualSearch,
    @Optional() private readonly layoutAlternatives?: LayoutAlternativesService,
  ) {}

  private configured() {
    if (!this.config.chat.enabled) throw new ChatError('CHAT_DISABLED');
    if (!this.config.ai.key.trim()) throw new ChatError('AI_NOT_CONFIGURED');
  }
  async owned(userId: string, id: string) {
    const row = await this.prisma.aiConversation.findFirst({ where: { id, userId, deletedAt: null, updatedAt: { gte: cutoff() } } });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Conversation not found.' });
    return row;
  }
  async status(userId: string) {
    const { monthlyCostCapMicroUsd: _cap, customer: _customer, ...status } = await this.access.status(userId);
    return { ...status, enabled: status.enabled && this.config.chat.enabled };
  }
  async create(userId: string) {
    if (!this.config.chat.enabled) throw new NotFoundException({ code: 'CHAT_DISABLED', message: 'Chat is disabled.' });
    return this.prisma.aiConversation.create({ data: { userId, title: 'Yeni konuşma' }, select: { id: true } });
  }
  async list(userId: string, page = 1) {
    const items = await this.prisma.aiConversation.findMany({
      where: { userId, deletedAt: null, updatedAt: { gte: cutoff() } }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * 20, take: 21, select: { id: true, title: true, createdAt: true, updatedAt: true },
    });
    return { items: items.slice(0, 20), page, hasMore: items.length > 20 };
  }
  async detail(userId: string, id: string) {
    const conversation = await this.owned(userId, id);
    // The newest rows, in order; a window that starts mid-turn begins at its first user message.
    const newest = await this.prisma.aiChatMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: DETAIL_ROW_LIMIT });
    const rows = newest.reverse();
    const firstTurn = rows.findIndex((row) => row.role === 'user' && blocks(row.content).some((block) => block.type === 'text'));
    rows.splice(0, Math.max(0, firstTurn));
    const products = new Map<string, ProductCard>();
    let pendingMap: StoreMap | undefined;
    let pendingDesignCards: DesignCards = {};
    let userMessageId: string | undefined;
    return { id, title: conversation.title, messages: rows.flatMap((row) => {
      for (const product of productsFromHistory(row.content)) products.set(product.id, product);
      pendingMap = mapFromHistory(row.content) ?? pendingMap;
      pendingDesignCards = mergeDesignCards(pendingDesignCards, designCardsFromHistory(row.content));
      // A tool round (an assistant row with tool_use) is private: its prose is scratch text that the live stream discarded
      // (reset_text), so a reload must not show it either, and it does not consume the pending map or cards.
      const terminalAssistant = row.role === 'assistant' && !blocks(row.content).some((block) => block.type === 'tool_use');
      if (row.role === 'assistant' && !terminalAssistant) return [];
      const text = textOf(row.content);
      if (!text) return [];
      if (row.role === 'user') userMessageId = row.id;
      // Only real user text and the final assistant text are exposed. A store map belongs to the first assistant answer
      // after the tool round that found it.
      const map = row.role === 'assistant' ? pendingMap : undefined;
      const designCards = terminalAssistant && !row.truncated && text !== REFUSAL ? pendingDesignCards : {};
      if (terminalAssistant && !row.truncated && text !== REFUSAL) {
        const plan = issuedPlanCardOf(row.content, row.id);
        const source = plan?.planProposal.source;
        if (plan && source?.conversationId === id && source.messageId === userMessageId) designCards.placement = plan;
        const layoutRequest = this.config.aiDesignAlternativesDev ? storedLayoutRequestOf(row.content) : undefined;
        if (layoutRequest && layoutRequest.userMessageId === userMessageId && row.createdAt >= cutoff()) {
          designCards.layoutAlternativesRequest = layoutRequestCard(row.id, layoutRequest);
        }
      }
      if (terminalAssistant) userMessageId = undefined;
      // Intermediate tool-use prose does not establish action success. Keep cards pending until a terminal answer;
      // refusal/truncation or the next real user turn drops them instead of resurrecting an unconfirmed action.
      if (terminalAssistant || row.role === 'user') pendingDesignCards = {};
      if (row.role === 'assistant') pendingMap = undefined;
      if (row.role === 'user') pendingMap = undefined;
      return [{ id: row.id, role: row.role, text, tier: row.tier, truncated: row.truncated, products: row.role === 'assistant' ? referencedProducts(text, products.values()) : [], ...(map ? { map } : {}), ...designCards, createdAt: row.createdAt }];
    }) };
  }
  async remove(userId: string, id: string) {
    const lease = await this.leases.acquire(`user:${userId}`);
    try {
      await this.owned(userId, id);
      await this.prisma.aiConversation.updateMany({ where: { id, userId, deletedAt: null }, data: { deletedAt: new Date() } });
    } finally { await lease.release(); }
  }

  async send(userId: string, id: string, dto: ChatMessageDto, emit: (event: ChatEvent) => void, signal: AbortSignal) {
    let lease: AiLease | undefined;
    /** Set once the turn's credits are charged (S6 §4.4); the refund rule needs it. */
    let charged: string | undefined;
    try {
      this.configured();
      const text = dto.text.trim();
      if (!text) throw new ChatError('CHAT_FAILED');
      lease = await this.leases.acquire(`user:${userId}`);
      // Recheck ownership under the lease; no stale deleted conversation may start a paid turn.
      const conversation = await this.owned(userId, id);
      if (dto.designId) await this.tools.assertDesignOwner(userId, dto.designId);
      const mode: ChatMode = dto.mode ?? 'auto';
      // R-091: a known key is a resend. A finished answer is replayed from storage; an unfinished one runs again under the same charge.
      const requestKey = dto.requestKey;
      const inputHash = requestKey ? chatInputHash(id, dto) : '';
      const previous = requestKey ? await this.prisma.aiChatRequest.findUnique({ where: { userId_requestKey: { userId, requestKey } } }) : null;
      if (previous && previous.inputHash !== inputHash) throw new ChatError('AI_IDEMPOTENCY_CONFLICT');
      if (previous?.answerMessageId && await this.replay(userId, id, previous.answerMessageId, emit, signal)) return;
      // Whether it is paid comes from the charge itself, never from the row: the server may have stopped between the two.
      const chargeStatus = previous ? await this.access.chargeStatus(userId, previous.operationId) : null;
      const status = chargeStatus === 'SPENT' ? await this.access.assertTurn(userId, mode, true) : await this.access.assertTurn(userId, mode);
      // Newest rows only; whole turns, with a crashed (unmatched tool_use) turn skipped instead of ending the conversation.
      const stored = (await this.prisma.aiChatMessage.findMany({ where: { conversationId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: FETCH_ROW_LIMIT })).reverse();
      const history = usableRows(stored.map((row) => ({ ...row, content: blocks(row.content).filter((block) => !isPlanCardBlock(block) && !isLayoutRequestBlock(block)) })));
      await this.limits.assertUserMonthlyBudget(userId, reservation(this.config.chat.fast), status.monthlyCostCapMicroUsd);
      // Image decoding (sharp) is CPU work, so it only runs once the credit, history and budget checks have passed.
      const image = await prepareChatImage(dto.image, dto.imageConsent);
      const storedText = storedUserText(text, Boolean(image));
      if (signal.aborted) throw new AiError('AI_ABORTED');
      // S6 §4.4: one credit charge per user message, after every turn check, under the lease. Router, tool rounds, delegate
      // and visual_search are included in it.
      // A refunded operation is never reused: `spend` would find it and give the turn away.
      const operationId = previous && chargeStatus !== 'REFUNDED' ? previous.operationId : `chat-${randomUUID()}`;
      if (requestKey && !previous) await this.prisma.aiChatRequest.create({ data: { userId, requestKey, conversationId: id, inputHash, operationId } });
      else if (previous && previous.operationId !== operationId) await this.prisma.aiChatRequest.update({ where: { id: previous.id }, data: { operationId, answerMessageId: null } });
      await this.access.charge(userId, mode, operationId);
      charged = operationId;
      let userMessageId: string | undefined;
      await this.prisma.$transaction(async (tx) => {
        const created = await tx.aiChatMessage.create({ data: { conversationId: id, role: 'user', content: [{ type: 'text', text: storedText }] }, select: { id: true } });
        userMessageId = created?.id;
        await tx.aiConversation.updateMany({ where: { id, userId, deletedAt: null }, data: { title: conversation.title === 'Yeni konuşma' ? text.slice(0, 80) : conversation.title, updatedAt: new Date() } });
      });
      // S3.3: with either recovery flag on, ONE ledger counts the routing call too (it precedes the loop). Both off: no ledger, the call is unchanged.
      const ledger: TurnLedger | undefined = semanticCorrectionEnabled() || toolRecoveryEnabled() ? new SemanticTurnBudget() : undefined;
      // The monthly cost cap was checked just above (before the charge) with a full-call reserve, which covers the classifier.
      const routeBudget = await this.access.turnBudgetMicroUsd(mode, operationId);
      const route = await this.router.choose({
        text, conversationLength: history.length, mode, status, userId, operationId, lease, signal, designId: dto.designId,
        hasImage: Boolean(image), maxCostMicroUsd: routeBudget,
        refreshBudget: () => this.access.turnBudgetMicroUsd(mode, operationId),
        ...(ledger ? { ledger } : {}),
      });
      emit({ event: 'tier', data: { tier: route.tier, model: route.model, reason: route.reason } });
      if (route.notice) emit({ event: 'notice', data: route.notice });
      // A real new user turn may change tier, tools or design context. Prior-turn signed thinking is optional and
      // bound to its original prefix; drop it here only. Current tool-loop thinking below stays byte-for-byte intact.
      const messages: MessageParam[] = history.flatMap((row) => {
        const content = blocks(row.content).filter((block) => block.type !== 'thinking' && block.type !== 'redacted_thinking');
        return row.role === 'assistant' && !content.length ? [] : [{ role: row.role as 'user' | 'assistant', content }];
      });
      messages.push({ role: 'user', content: [{ type: 'text', text: image ? `${text}\n[A consented photo is available for visual_search in this turn only. Use visual_search for style-based catalogue matches.]` : text }] });
      const prior = priorTurnOf(messages);
      await this.loop({
        userId, conversationId: id, operationId, tier: route.tier, toolTier: route.toolTier, model: route.model,
        messages, lease, emit, signal, designId: dto.designId, image, mode, monthlyCostCapMicroUsd: status.monthlyCostCapMicroUsd,
        ...(ledger ? { ledger } : {}), interaction: interactionOf(dto), userRequest: userRequestOfStored(storedText), ...(prior ? { prior } : {}),
        ...(userMessageId ? { source: { conversationId: id, messageId: userMessageId } } : {}),
        ...(requestKey ? { answered: async (answerMessageId: string) => { await this.prisma.aiChatRequest.updateMany({ where: { userId, requestKey }, data: { answerMessageId } }); } } : {}),
      });
    } catch (error) {
      // S6 §4.4: refund only a server-side failure before any billed provider call; a client abort is never refunded.
      if (charged && !signal.aborted) await this.access.refundUnbilled(userId, charged);
      if (!signal.aborted) emit(this.errorEvent(error));
    } finally { await lease?.release(); }
  }

  /**
   * R-091: send a finished answer again from storage, as the live stream ended it: no charge, provider call, new row or turn
   * check. Cards and products are the ones `detail` rebuilds. False when the message is no longer stored.
   */
  private async replay(userId: string, conversationId: string, messageId: string, emit: (event: ChatEvent) => void, signal: AbortSignal): Promise<boolean> {
    const row = await this.prisma.aiChatMessage.findFirst({ where: { id: messageId, conversationId } });
    const message = row ? (await this.detail(userId, conversationId)).messages.find((item) => item.id === messageId) : undefined;
    if (!row || !message) return false;
    emit({ event: 'tier', data: { tier: message.tier as ChatTier, model: row.model, reason: 'replay' } });
    if (message.text === REFUSAL) emit({ event: 'notice', data: { code: 'refusal' } });
    emit({ event: 'delta', data: { text: message.text } });
    emit({ event: 'products', data: { items: message.products } });
    if (message.placement) emit({ event: 'placement', data: message.placement });
    if (message.layoutAlternativesRequest) emit({ event: 'layout_alternatives_request', data: message.layoutAlternativesRequest });
    if (message.fit) emit({ event: 'fit', data: message.fit });
    if (message.budget) emit({ event: 'budget', data: message.budget });
    for (const inquiry of message.inquiries ?? []) emit({ event: 'inquiry', data: inquiry });
    if (message.modular) emit({ event: 'modular', data: message.modular });
    if (message.map?.locations.length) emit({ event: 'map', data: message.map });
    await this.finish({ userId, emit, signal }, messageId);
    return true;
  }

  /** Authenticated identity never comes from a tool argument. Anonymous history is ephemeral text only. */
  async anonymous(dto: AnonymousChatDto, emit: (event: ChatEvent) => void, signal: AbortSignal) {
    if (!this.config.chat.anonEnabled || !this.config.chat.enabled) throw new NotFoundException();
    try {
      this.configured();
      if (dto.image !== undefined || dto.imageConsent !== undefined) throw new ChatError('IMAGES_NOT_ALLOWED');
      if (dto.designId) throw new ChatError('NOT_FOUND');
      if (dto.mode && !['auto', 'fast'].includes(dto.mode)) throw new ChatError('CHAT_UPGRADE_REQUIRED', { requiredTier: dto.mode });
      if (!dto.text.trim()) throw new ChatError('CHAT_FAILED');
      const history = dto.history ?? [];
      if (history.length > 20 || history.some((row, index) => row.role !== (index % 2 ? 'assistant' : 'user')) || history.length % 2 !== 0) throw new ChatError('CHAT_FAILED');
      const messages: MessageParam[] = history.map((row) => ({ role: row.role, content: [{ type: 'text', text: row.text }] }));
      messages.push({ role: 'user', content: [{ type: 'text', text: dto.text.trim() }] });
      emit({ event: 'tier', data: { tier: 'fast', model: this.config.chat.fast, reason: 'anonymous' } });
      await this.loop({ operationId: `chat-anon-${randomUUID()}`, tier: 'fast', model: this.config.chat.fast, messages, emit, signal });
    } catch (error) { if (!signal.aborted) emit(this.errorEvent(error)); }
  }

  private async loop(ctx: {
    userId?: string; conversationId?: string; operationId: string; tier: ChatTier; toolTier?: ChatTier; model: string;
    messages: MessageParam[]; designId?: string; interaction?: InteractionContext; /** S1.4: the user's own message of this turn, verbatim (at most 2000 characters); reaches propose_rearrange. */ userRequest?: string; /** FIX-01 R3: the previous user message and the ITEM_AMBIGUOUS candidates it ended with (server-derived from the history). */ prior?: PriorTurn; /** S3.1: the stored user message of this turn; the plan card carries it so the server can read the user's own words back. */ source?: { conversationId: string; messageId: string }; image?: ImageBlockParam; /** S3.3: the per-turn ledger already carrying the routing call. */ ledger?: TurnLedger; lease?: AiLease; emit: (event: ChatEvent) => void; signal: AbortSignal;
    /** Signed-in turns: the chosen mode and the plan's monthly AI cost cap, for the per-call cost budget. */
    mode?: ChatMode; monthlyCostCapMicroUsd?: bigint;
    /** R-091: records the final answer of a keyed turn, so a resend replays it. */
    answered?: (messageId: string) => Promise<void>;
  }) {
    const products = new Map<string, ProductCard>();
    for (const message of ctx.messages) for (const product of productsFromHistory(message.content)) products.set(product.id, product);
    // GENEL-29: at most three clarifying questions until the assistant gives a result. Counted from the messages, so it holds for anonymous chats too.
    const asked = askedSinceResult(ctx.messages);
    let rounds = 0;
    let delegated = 0;
    let visualSearched = false;
    let outputTokens = 0;
    let turnMap: StoreMap | undefined;
    const turnCards: DesignCards = {};
    let pendingPlanCard: ReturnType<typeof storePlanCard>;
    let pendingLayoutRequest: StoredLayoutRequest | undefined;
    let layoutClarification = false;
    // The semantic retry can retain the first rejected attempt for the corrected card's provenance.
    let rejectedPlanAttempt: PlanCardAttempt | undefined;
    const canUseOwnerTools = Boolean(ctx.userId && (ctx.toolTier ?? ctx.tier) !== 'fast');
    const layoutDev = Boolean(this.config.aiDesignAlternativesDev && canUseOwnerTools);
    const canRequestLayout = Boolean(layoutDev && ctx.designId && ctx.source && this.layoutAlternatives && !ctx.image);
    // `verify`: the S3.2 semantic verifier runs (AI_SEMANTIC_CORRECTION). `recovery`: S3.3 tool-error recovery shares the same single retry (AI_TOOL_RECOVERY).
    const verifyOn = semanticCorrectionEnabled(), recoveryOn = toolRecoveryEnabled();
    const semantic = canUseOwnerTools && ctx.source && ctx.designId && (verifyOn || recoveryOn)
      ? { turn: new SemanticCorrectionTurn(), budget: ctx.ledger ?? new SemanticTurnBudget(), remembered: {}, verify: verifyOn, recovery: recoveryOn } : undefined;
    const normalizedBy = new Set<string>();
    // FIX-01 P2b.2: the typed codes that ended the turn (tool error first, then verifier failures), so the final question names the missing piece.
    const endedBy: string[] = [];
    /** The cards this turn already issued (verified plan card, layout request, tool cards, store map), sent with its final message. */
    const emitCards = (lastMessageId: string) => {
      const placement = pendingPlanCard ? issuedPlanCardOf([pendingPlanCard], lastMessageId) : turnCards.placement;
      if (placement) ctx.emit({ event: 'placement', data: placement });
      if (pendingLayoutRequest) ctx.emit({ event: 'layout_alternatives_request', data: layoutRequestCard(lastMessageId, pendingLayoutRequest) });
      if (turnCards.fit) ctx.emit({ event: 'fit', data: turnCards.fit });
      if (turnCards.budget) ctx.emit({ event: 'budget', data: turnCards.budget });
      for (const inquiry of turnCards.inquiries ?? []) ctx.emit({ event: 'inquiry', data: inquiry });
      if (turnCards.modular) ctx.emit({ event: 'modular', data: turnCards.modular });
      if (turnMap?.locations.length) ctx.emit({ event: 'map', data: turnMap });
    };
    /** The answer as the user may see it: questions over the limit are cut, and the client drops what it streamed. `cards`: the turn's cards go with it. */
    const settle = (text: string, streamed: boolean, cards = true): string => {
      const hasResult = linksProduct(text) || (cards && (Boolean(pendingPlanCard || pendingLayoutRequest || turnMap?.locations.length) || Object.keys(turnCards).length > 0));
      const shown = withinQuestionLimit(text, asked, hasResult);
      if (shown !== text) this.logger.log({ code: 'CHAT_QUESTION_LIMIT', asked });
      if (shown !== text && streamed) ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
      if (shown !== text || !streamed) ctx.emit({ event: 'delta', data: { text: shown } });
      return shown;
    };
    /** `keepCards`: the turn ends early (its cost ceiling is spent) but keeps what it already issued; the card under correction is never issued. */
    const clarify = async (keepCards = false) => {
      // Locale is not part of this chat DTO. Offer both concise versions instead of guessing the language.
      const named = clarificationOf(endedBy);
      ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
      const text = settle(named ? `${named.tr}\n\n${named.en}` : `${SEMANTIC_CLARIFY}\n\n${SEMANTIC_CLARIFY_EN}`, false, keepCards);
      if (semantic) semantic.budget.confirmations++;
      const id = keepCards
        ? await this.save(ctx, [{ type: 'text', text }, ...(pendingPlanCard ? [pendingPlanCard] : [])], undefined, false, 'assistant', pendingLayoutRequest)
        : await this.save(ctx, [{ type: 'text', text }], undefined, false);
      if (keepCards) emitCards(id);
      await this.finish(ctx, id);
    };
    // delegate / visual_search are dropped only while the semantic VERIFIER runs (it cannot verify their cards); tool recovery alone (on by default) keeps them.
    const canDelegate = canUseOwnerTools && !semantic?.verify;

    const publicTools = new Set(['search_products', 'get_product', 'compare_products', 'vendor_locations']);
    const catalogueTools = this.tools.definitionsFor(canUseOwnerTools ? ctx.userId : undefined).filter((tool) => canUseOwnerTools || publicTools.has(tool.name));
    // Same condition as the design tools above: without them the prompt says design changes need Balanced mode (O7).
    const system = chatSystem(canUseOwnerTools);
    const definitions = [...catalogueTools, ...(canUseOwnerTools ? this.commerce.definitions : []), ...(ctx.userId && ctx.image && !semantic?.verify ? [this.visual.definition] : []), ...(canDelegate ? [this.delegate.definition] : []),
      ...(canRequestLayout ? [LAYOUT_REQUEST_TOOL_DEFINITION] : [])];
    try { for (;;) {
      if (ctx.signal.aborted) throw new AiError('AI_ABORTED');
      // The cap is checked before the call: with the budget used up the model answers once more, without tools, from what it has.
      const wrapUp = rounds >= TOOL_ROUNDS || (rounds > 0 && CHAT_RESPONSE_TOKENS - outputTokens < WRAP_UP_FLOOR);
      const correctionRound = semantic?.turn.pending === true;
      if (semantic && ((correctionRound && wrapUp) || !semantic.budget.begin(correctionRound ? 'correction' : 'planner'))) {
        await clarify();
        return;
      }
      if (correctionRound) semantic?.turn.startCorrection();

      let partial = '';
      /** True once this round started a tool call: the prose it streamed is scratch text. */
      let toolRound = false;
      let result: AiChatResult;
      try {
        // S6: the turn is paid already; a round checks only the provider-cost limits: the monthly cap (AI_BUDGET_EXCEEDED),
        // then the turn ceiling (CHAT_TURN_LIMIT).
        let maxCostMicroUsd: bigint | undefined;
        if (ctx.userId && ctx.monthlyCostCapMicroUsd !== undefined) {
          await this.limits.assertUserMonthlyBudget(ctx.userId, reservation(ctx.model), ctx.monthlyCostCapMicroUsd);
          maxCostMicroUsd = await this.access.turnBudgetMicroUsd(ctx.mode ?? 'auto', ctx.operationId);
        }
        // Only the newest whole turns are sent; the stored conversation is never cut.
        const window = fitHistory(ctx.messages);
        const note = omittedNote(window);
        result = await this.ai.streamChat({
          feature: 'chat', model: ctx.model, userId: ctx.userId, operationId: ctx.operationId,
          stableSystemBlocks: system.length,
          system: [
            ...system,
            ...(note ? [{ type: 'text' as const, text: note }] : []),
            ...(ctx.designId ? [{ type: 'text' as const, text: `Verified open design context: ${ctx.designId}. Use this designId for design tools unless the user asks for another owned design.` }] : []),
            ...(canRequestLayout ? [{ type: 'text' as const, text: LAYOUT_REQUEST_PROMPT }] : []),
            ...(asked >= QUESTION_LIMIT ? [{ type: 'text' as const, text: QUESTION_LIMIT_PROMPT }] : []),
            ...(wrapUp ? [{ type: 'text' as const, text: WRAP_UP_HINT }] : []),
            ...(correctionRound ? [{ type: 'text' as const, text: semantic?.turn.toolScope ? TOOL_RETRY : SEMANTIC_RETRY }] : []),
          ], messages: window.messages, tools: definitions, effort: ctx.tier === 'fast' || wrapUp ? 'low' : 'medium',
          ...(wrapUp ? { toolChoice: 'none' as const } : {}),
          maxTokens: wrapUp ? WRAP_UP_TOKENS : Math.max(1, CHAT_RESPONSE_TOKENS - outputTokens), lease: ctx.lease, signal: ctx.signal, maxCostMicroUsd,
          ...(semantic ? { beforeProviderRequest: semantic.budget.providerRequest,
            maxCostMicroUsd: maxCostMicroUsd !== undefined && maxCostMicroUsd < semantic.budget.remaining ? maxCostMicroUsd : semantic.budget.remaining } : {}),
          onToolUse: () => { toolRound = true; },
          onText: (text) => { partial += text; if (!ctx.signal.aborted) ctx.emit({ event: 'delta', data: { text } }); },
        });
      } catch (error) {
        if (correctionRound && !ctx.signal.aborted && isTurnLimit(error)) {
          // S6 §4.4: the turn's cost ceiling is spent before the ONE correction call. End with the one-question clarification (the card under
          // correction is never issued, earlier cards stay); the turn did not fail, so nothing is refunded or reported as an error.
          this.logger.log({ code: 'CHAT_CORRECTION_TURN_LIMIT', rounds });
          await clarify(true);
          return;
        }
        if (error instanceof AiError && error.code === 'AI_REFUSAL') {
          this.logger.log({ code: 'CHAT_REFUSAL', category: 'provider' });
          ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
          ctx.emit({ event: 'notice', data: { code: 'refusal' } });
          ctx.emit({ event: 'delta', data: { text: REFUSAL } });
          const lastMessageId = await this.save(ctx, [{ type: 'text', text: REFUSAL }], undefined, false);
          await this.finish(ctx, lastMessageId);
          return;
        }
        if (wrapUp && !partial && !ctx.signal.aborted && !isFatalToolError(error)) {
          // The extra tool-free call failed (provider error): still end with a plain answer, never a failed turn. Budget, credit,
          // abort and chat errors stay fatal and propagate.
          this.logger.warn({ code: 'CHAT_WRAP_UP_FAILED', rounds });
          ctx.emit({ event: 'delta', data: { text: INCOMPLETE } });
          const lastMessageId = await this.save(ctx, [{ type: 'text', text: INCOMPLETE }], undefined, true);
          await this.finish(ctx, lastMessageId); return;
        }
        // Prose streamed in a round that was heading into a tool call is scratch text, never the visible truncated answer.
        const visible = toolRound ? '' : partial;
        if (visible || ctx.signal.aborted) {
          await this.save(ctx, [{ type: 'text', text: visible || CUT_OFF }], undefined, true);
        }
        throw error;
      }
      if (semantic) semantic.budget.costMicroUsd += result.costMicroUsd;
      outputTokens += result.usage.outputTokens;
      const reason = result.message.stop_reason;
      if (reason === 'refusal') { // Fake/alternate clients may return refusals instead of throwing.
        ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
        ctx.emit({ event: 'notice', data: { code: 'refusal' } });
        ctx.emit({ event: 'delta', data: { text: REFUSAL } });
        const lastMessageId = await this.save(ctx, [{ type: 'text', text: REFUSAL }], result, false);
        await this.finish(ctx, lastMessageId); return;
      }
      if (reason === 'max_tokens' || (!wrapUp && outputTokens >= CHAT_RESPONSE_TOKENS)) {
        ctx.emit({ event: 'notice', data: { code: 'max_tokens' } });
        const text = settle(textOf(result.message.content) || (wrapUp ? INCOMPLETE : 'Yanıt sınırına ulaştım. Daha kısa bir soruyla devam edebilirsiniz.'), Boolean(partial));
        const lastMessageId = await this.save(ctx, [{ type: 'text', text }], result, true);
        ctx.emit({ event: 'products', data: { items: referencedProducts(text, products.values()) } });
        await this.finish(ctx, lastMessageId); return;
      }
      if (!['end_turn', 'tool_use'].includes(reason ?? '')) throw new ChatError('CHAT_FAILED');
      const calls = result.message.content.filter((block) => block.type === 'tool_use');
      if (reason === 'tool_use' && calls.length) {
        if (wrapUp) {
          // The model ignored "no tools". End the turn with a plain partial answer, never an error or a "conversation too long" text.
          this.logger.warn({ code: 'CHAT_WRAP_UP_TOOL_CALL', rounds });
          ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
          ctx.emit({ event: 'delta', data: { text: INCOMPLETE } });
          const lastMessageId = await this.save(ctx, [{ type: 'text', text: INCOMPLETE }], result, true);
          await this.finish(ctx, lastMessageId); return;
        }
        // O1: prose the model streamed in a round that ends in tool_use is scratch text ("Now I'll look for ..."), not part of the
        // answer. The client discards what it showed (reset_text) and `detail` does not show tool_use rows. The stored and replayed
        // assistant message stays exactly as the provider returned it (thinking, text, tool_use): dropping the text block is
        // unverified against interleaved thinking and could make the provider reject every later request.
        if (partial.trim() || blocks(result.message.content).some((block) => block.type === 'text' && block.text.trim())) ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
        const toolRoundMessageId = await this.save(ctx, result.message.content, result, false);
        ctx.messages.push({ role: 'assistant', content: result.message.content });
        const results: ToolResultBlockParam[] = [];
        let fatalToolError: unknown;
        let semanticStop = false;
        let correctedCard = false;
        let examined = false;
        /** The turn's cost ceiling was spent before the verifier call: the clarification keeps the cards issued earlier in the turn. */
        let turnLimited = false;

        for (const call of calls) {
          const toolName = definitions.some((tool) => tool.name === call.name) ? call.name : 'unknown';
          ctx.emit({ event: 'tool', data: { name: toolName, status: 'started' } });
          let output: import('./tools').ChatToolResult;
          let sink: RecoverySink | undefined;
          try {
            if (ctx.signal.aborted || calls.length > 10 || fatalToolError) {
              output = { content: untrustedData({ error: 'TOOL_CANCELLED' }), is_error: true };
            } else if ((correctionRound && (call.name !== 'propose_rearrange' || examined))
                || (examined && (semanticStop || semantic?.turn.pending || call.name.startsWith('propose_')))) {
              output = { content: untrustedData({ error: 'SEMANTIC_ONE_CARD_PER_ROUND' }), is_error: true };
            } else if (semantic?.turn.cardsBlocked && call.name === 'propose_rearrange') {
              // S3.3: a failure that must not be retried (ambiguous, unsupported, infeasible, security): tell the user, no second card attempt.
              output = { content: untrustedData({ error: 'RECOVERY_NO_RETRY', hint: 'The previous error is final for this turn. Do not call propose_rearrange again; explain it to the user in one short sentence or ask the ONE question the error names.' }), is_error: true };
            } else if (toolName === 'unknown') {
              output = { content: untrustedData({ error: 'UNKNOWN_TOOL' }), is_error: true };
            } else if (call.name === LAYOUT_REQUEST_TOOL) {
              if (pendingLayoutRequest || pendingPlanCard || cardTaken(turnCards)) {
                output = { content: untrustedData({ error: 'ONE_CARD_PER_TURN', hint: ONE_CARD_HINT }), is_error: true };
              } else {
                const intent = LAYOUT_REQUEST_TOOL_INPUT.safeParse(call.input);
                if (canRequestLayout && intent.success) {
                  pendingLayoutRequest = await this.layoutAlternatives!.prepareChatRequest(ctx.userId!, ctx.designId!, ctx.source!, intent.data, ctx.interaction);
                }
                layoutClarification = !pendingLayoutRequest;
                output = pendingLayoutRequest
                  ? { content: untrustedData({ kind: 'layout_confirmation_pending', hint: 'Tell the user to confirm the scope in the editor before generating alternatives. No layout has been generated.' }) }
                  : { content: untrustedData({ error: 'LAYOUT_SCOPE_CLARIFICATION_REQUIRED', hint: LAYOUT_SCOPE_CLARIFY }), is_error: true };
              }
            } else if (call.name === 'visual_search') {
              if (!ctx.userId || !ctx.image || visualSearched) {
                output = { content: untrustedData({ error: 'IMAGE_REQUIRED' }), is_error: true };
              } else {
                visualSearched = true;
                output = await this.visual.execute(call.input, { userId: ctx.userId, operationId: ctx.operationId, lease: ctx.lease, signal: ctx.signal, mode: ctx.mode }, ctx.image);
              }
            } else if (this.commerce.definitions.some((tool) => tool.name === call.name)) {
              output = await this.commerce.execute(call.name, call.input, ctx.userId);
            } else if (call.name === 'delegate') {
              if (!canDelegate || !ctx.userId || delegated >= 2) {
                output = { content: untrustedData({ error: 'DELEGATE_UNAVAILABLE' }), is_error: true };
              } else {
                delegated += 1;
                output = await this.delegate.execute(call.input, { userId: ctx.userId, operationId: ctx.operationId, lease: ctx.lease, signal: ctx.signal, mode: ctx.mode });
              }
            } else if (call.name.startsWith('propose_') && (pendingLayoutRequest || pendingPlanCard || cardTaken(turnCards))) {
              // Y1: one change card per turn. The first card stays; this call is not executed.
              output = { content: untrustedData({ error: 'ONE_CARD_PER_TURN', hint: ONE_CARD_HINT }), is_error: true };
            } else {
              // The interaction context (S1.3) is an extra argument only when the turn carries one; the user's own message (S1.4) rides only with propose_rearrange (the one tool whose veto reads it).
              if (semantic?.recovery && call.name === 'propose_rearrange') sink = {};
              output = call.name === 'propose_room_design' ? await this.tools.execute(call.name, call.input, ctx.userId, ctx.interaction, { ...turnOf(ctx), userTexts: userTextsOf(ctx.messages) })
                : call.name === 'propose_rearrange' && ctx.userRequest !== undefined ? await this.tools.execute(call.name, call.input, ctx.userId, ctx.interaction, sink ? { ...turnOf(ctx), recovery: sink } : turnOf(ctx))
                : ctx.interaction ? await this.tools.execute(call.name, call.input, ctx.userId, ctx.interaction) : await this.tools.execute(call.name, call.input, ctx.userId);
            }
          } catch (error) {
            if (isFatalToolError(error)) fatalToolError = error;
            output = { content: untrustedData({ error: 'TOOL_FAILED' }), is_error: true };
          }
          if (layoutDev && output.placement?.kind === 'rearrange' && !output.placement.planProposal && !output.placement.moveItemIds?.length) {
            // The legacy unscoped card must never bypass the new whole-room confirmation while the dev flow is on.
            layoutClarification = true;
            output = { content: untrustedData({ error: 'LAYOUT_SCOPE_CONFIRMATION_REQUIRED', hint: canRequestLayout
              ? 'Use request_layout_alternatives for a whole-room request or ask which items should move.' : LAYOUT_SCOPE_CLARIFY }), is_error: true };
          }
          const placement = output.placement;
          const rearranged = placement?.kind === 'rearrange' ? placement : undefined;
          const candidate = rearranged?.planProposal;
          const planAttempt = candidate && ctx.userId && !output.is_error && toolName === 'propose_rearrange'
            && rearranged?.designVersion === candidate.designVersion
            ? startPlanCardAttempt(toolRoundMessageId, candidate, { ...turnOf(ctx), designId: rearranged?.designId })
            : undefined;
          for (const rewrite of sink?.normalized ?? []) normalizedBy.add(rewrite);
          if (semantic?.recovery && sink?.errorCode && output.is_error && !correctionRound && !examined && toolName === 'propose_rearrange') {
            // S3.3: a tool error on the FIRST attempt. tool_contract / semantic take the ONE shared retry (the typed error is the tool result the planner sees);
            // ambiguous / unsupported / infeasible / exhausted / security never retry; a retry without a server-derived scope is a clarification.
            examined = true;
            endedBy.push(sink.errorCode);
            const failed = semantic.turn.failTool(sink.errorCode, sink.scope, toolRoundMessageId);
            if (failed.kind === 'clarify') semanticStop = true;
          }
          if (semantic && (correctionRound || (toolName === 'propose_rearrange' && placement?.kind === 'rearrange' && !output.is_error))) {
            // Additional calls in the same tool batch cannot replace the card or create another retry.
            if (!examined && toolName === 'propose_rearrange') {
              examined = true;
              let decision: Awaited<ReturnType<SemanticCorrectionTurn['inspect']>> = { kind: 'clarify', failures: [] };
              const retriedFromToolError = Boolean(semantic.turn.toolScope);
              if (!output.is_error && placement?.kind === 'rearrange' && ctx.userId && ctx.userRequest
                  && ctx.designId === placement.designId && (!candidate || planAttempt)) {
                const originalRequest = ctx.userRequest;
                const ownerId = ctx.userId;
                try { decision = await semantic.turn.inspect(placement, toolRoundMessageId, async () => {
                  // recovery only: no verifier call, the tool's own validation is the authority. A corrected SINGLE (legacy) card also takes no verifier call: its scope
                  // integrity (inspect -> scopeIntegrity) is the check, and inspect closes the correction phase either way.
                  if (!semantic.verify || (correctionRound && !candidate)) return { verified: true, retryable: false, failures: [] };
                  const read = await this.tools.execute('get_my_design', { designId: placement.designId }, ownerId, ctx.interaction, { semanticRead: true });
                  const scene = read.is_error ? undefined : semanticSceneOf(read.content);
                  if (!scene) return unavailableSemanticCheck('SEMANTIC_CONTEXT_UNAVAILABLE');
                  return assessCard(originalRequest, placement, scene, async (request) => {
                    // S6: the turn is already paid; the verifier call is bounded by the turn's provider-cost ceiling and the monthly cap, like a tool round.
                    // A spent ceiling (CHAT_TURN_LIMIT) is not swallowed here: it reaches the inspect call below with its own code.
                    const turnLeft = ctx.monthlyCostCapMicroUsd === undefined ? undefined
                      : await this.access.turnBudgetMicroUsd(ctx.mode ?? 'auto', ctx.operationId);
                    const remaining = turnLeft !== undefined && turnLeft < semantic.budget.remaining ? turnLeft : semantic.budget.remaining;
                    if (remaining <= 0n || !semantic.budget.begin('verifier')) throw new Error('Semantic verification limit');
                    if (ctx.monthlyCostCapMicroUsd !== undefined) {
                      await this.limits.assertUserMonthlyBudget(ownerId, worstCaseCost(ctx.model, MAX_PROMPT_TOKENS, request.maxTokens ?? CHAT_RESPONSE_TOKENS), ctx.monthlyCostCapMicroUsd);
                    }
                    const verification = await this.ai.streamChat({
                      ...request, feature: 'chat', model: ctx.model, userId: ownerId, operationId: ctx.operationId, lease: ctx.lease,
                      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)]), maxCostMicroUsd: remaining,
                      beforeProviderRequest: semantic.budget.providerRequest,
                    }).catch((error: unknown) => {
                      // The verifier's own 20 s deadline aborts its signal: that is a timeout (an unavailable check), not the user's abort.
                      throw error instanceof AiError && error.code === 'AI_ABORTED' && !ctx.signal.aborted ? new AiError('AI_TIMEOUT') : error;
                    });
                    semantic.budget.costMicroUsd += verification.costMicroUsd;
                    return verification;
                  }, semantic.remembered);
                }); } catch (error) {
                  // Fatal errors are never masked as a semantic clarification. A spent turn ceiling ends the turn with the one-question
                  // clarification (the card is never issued unverified); the others (abort, monthly cap, global budget) end it with their own code.
                  if (!isFatalToolError(error)) throw error;
                  if (isTurnLimit(error) && !ctx.signal.aborted) {
                    this.logger.log({ code: 'CHAT_VERIFIER_TURN_LIMIT', rounds });
                    turnLimited = true;
                    decision = { kind: 'clarify', failures: [{ category: 'integration_conflict', code: 'CHAT_TURN_LIMIT' }] };
                  } else {
                    fatalToolError = error;
                    output = { content: untrustedData({ error: 'TOOL_FAILED' }), is_error: true };
                  }
                }
              }
              if (decision.kind === 'accept') {
                correctedCard = Boolean(decision.parentAttemptId && (rejectedPlanAttempt || retriedFromToolError));
                // A single card that swapped a destination kind for one the failed call's hint offered (beside -> near): the model must say so.
                const swapped = placement?.kind === 'rearrange' && retriedFromToolError ? substitutedKinds(semantic.turn.toolScope, placement) : [];
                if (swapped.length && semantic.turn.toolScope?.destKinds) output = { ...output, content: withSubstitution(output.content, semantic.turn.toolScope.destKinds, swapped) };
              } else if (output.is_error && decision.kind !== 'retry' && decision.failures.length === 0) {
                // A corrected call that came back as a tool ERROR with no inspection failures to name (it has no card to inspect) is never an EMPTY
                // clarification: the tool's real error reaches the model, and the code that ended the turn is the LATEST one. A non-error output that was
                // never inspected (no card checks ran) falls through to the fail-closed branch below and is never issued unverified.
                semanticStop = true; if (sink?.errorCode) endedBy.push(sink.errorCode);
              } else {
                endedBy.push(...decision.failures.map((failure) => failure.code));
                const retry = decision.kind === 'retry' && Boolean(planAttempt);
                if (retry) rejectedPlanAttempt = planAttempt;
                else semanticStop = true;
                output = { content: untrustedData({ error: retry ? 'SEMANTIC_CORRECTION_REQUIRED' : 'SEMANTIC_CLARIFICATION_REQUIRED',
                  failures: decision.failures.map(({ category, code, actionId, requirementId }) => ({ category, code, actionId, requirementId })) }), is_error: true };
              }
            }
          }

          if (candidate && !output.is_error) {
            const toolParent = planAttempt && !rejectedPlanAttempt && semantic?.turn.toolScope && semantic.turn.toolAttemptId
              ? recoveryParentOf(semantic.turn.toolScope, semantic.turn.toolAttemptId, planAttempt) : undefined;
            // S4.0: a verifier PASS adds no deterministic evidence and must not downgrade it. Only a card whose content came from a model correction
            // (a parent attempt) is stored as model-assessed; a first-attempt card keeps the deterministic attribution of its own numbers/directions
            // (still model_attributed wherever the deterministic rule cannot bind them). Corrected cards remain approval-gated (S3.3).
            const parentAttempt = rejectedPlanAttempt ?? toolParent;
            pendingPlanCard = planAttempt ? storePlanCard(planAttempt, rearranged?.note, parentAttempt, Boolean(semantic?.verify) && Boolean(parentAttempt)) : undefined;
            if (!pendingPlanCard) output = { content: untrustedData({ error: 'PLAN_CARD_NOT_ISSUED' }), is_error: true };
          }
          results.push({ type: 'tool_result', tool_use_id: call.id, content: output.content, ...(output.is_error ? { is_error: true } : {}) });
          for (const product of output.products ?? []) products.set(product.id, product);
          if (output.map) turnMap = output.map;
          if (ctx.userId && !output.is_error) {
            if (output.placement && !candidate) turnCards.placement = output.placement;
            if (output.fit) turnCards.fit = output.fit;
            if (output.budget) turnCards.budget = output.budget;
            if (output.inquiry) turnCards.inquiries = mergeDesignCards(turnCards, { inquiries: [output.inquiry] }).inquiries;
            if (output.modular) turnCards.modular = output.modular;
          }
          ctx.emit({ event: 'tool', data: { name: toolName, status: output.is_error ? 'error' : 'done' } });
        }
        await this.save(ctx, results, undefined, false, 'user');
        ctx.messages.push({ role: 'user', content: results });
        if (fatalToolError) throw fatalToolError;
        if (ctx.signal.aborted) {
          await this.save(ctx, [{ type: 'text', text: CUT_OFF }], undefined, true);
          return;
        }
        if (semanticStop || (correctionRound && !correctedCard)) { await clarify(turnLimited); return; }
        rounds += 1; continue;
      }
      if (correctionRound) { await clarify(); return; }
      if (calls.length) throw new ChatError('CHAT_FAILED');
      if (layoutClarification && !pendingLayoutRequest && !pendingPlanCard && !cardTaken(turnCards)) {
        ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
        const text = settle(`${LAYOUT_SCOPE_QUESTION.tr}\n\n${LAYOUT_SCOPE_QUESTION.en}`, false);
        const lastMessageId = await this.save(ctx, [{ type: 'text', text }], result, false);
        await this.finish(ctx, lastMessageId); return;
      }
      const written = textOf(result.message.content);
      if (!written.trim() && wrapUp) {
        ctx.emit({ event: 'notice', data: { code: 'reset_text' } });
        ctx.emit({ event: 'delta', data: { text: INCOMPLETE } });
        const lastMessageId = await this.save(ctx, [{ type: 'text', text: INCOMPLETE }], result, true);
        await this.finish(ctx, lastMessageId); return;
      }
      if (!written.trim()) throw new ChatError('CHAT_FAILED');
      const text = settle(written, Boolean(partial));
      const content = text === written ? result.message.content : [{ type: 'text', text }];
      const lastMessageId = await this.save(ctx, pendingPlanCard ? [...content, pendingPlanCard] : content, result, false, 'assistant', pendingLayoutRequest);
      ctx.emit({ event: 'products', data: { items: referencedProducts(text, products.values()) } });
      emitCards(lastMessageId);
      await this.finish(ctx, lastMessageId); return;
    } } finally {
      if (semantic) {
        const budget = semantic.budget;
        const ledger = await this.usage.operationUsage(ctx.operationId).catch(() => undefined);
        this.logger.log({ code: 'SEMANTIC_TURN_USAGE', plannerCalls: budget.planner, verifierCalls: budget.verifier,
          correctionCalls: budget.correction, routingCalls: budget.routing, httpRequests: budget.http, confirmationRequests: budget.confirmations,
          ...(normalizedBy.size ? { normalized: [...normalizedBy] } : {}), ...(semantic.turn.retryCategory ? { recoveryCategory: semantic.turn.retryCategory } : {}),
          costMicroUsd: (ledger?.costMicroUsd ?? budget.costMicroUsd).toString(), ms: Math.round(performance.now() - budget.started) });
      }
    }
  }

  private async save(ctx: { conversationId?: string; tier: ChatTier; model: string; operationId: string }, content: unknown, result: AiChatResult | undefined, truncated: boolean, role = 'assistant', layoutRequest?: StoredLayoutRequest) {
    if (!ctx.conversationId) return randomUUID();
    let measured = result;
    if (!measured && role === 'assistant') {
      // The streaming client accounts failures before throwing. Only the ledger's value-free last row is copied.
      try {
        const rows = (await this.usage.operationUsage(ctx.operationId)).rows;
        const last = rows.at(-1);
        if (last) measured = { usage: { inputTokens: last.inputTokens ?? 0, outputTokens: last.outputTokens ?? 0, cacheReadTokens: last.cacheReadTokens ?? 0, cacheWriteTokens: last.cacheWriteTokens ?? 0 }, costMicroUsd: last.costMicroUsd ?? 0n } as AiChatResult;
      } catch { /* Keep the partial text even when ledger inspection is unavailable. */ }
    }
    const cleanContent = Array.isArray(content) ? content.filter((block) => !isLayoutRequestBlock(block)) : content;
    const sealedContent = layoutRequest && Array.isArray(cleanContent) ? [...cleanContent, layoutRequest] : cleanContent;
    const row = await this.prisma.aiChatMessage.create({ data: {
      conversationId: ctx.conversationId, role, content: json(sealedContent), tier: ctx.tier, model: ctx.model, truncated,
      inputTokens: measured?.usage.inputTokens ?? 0, outputTokens: measured?.usage.outputTokens ?? 0,
      cacheReadTokens: measured?.usage.cacheReadTokens ?? 0, cacheWriteTokens: measured?.usage.cacheWriteTokens ?? 0,
      costMicroUsd: measured?.costMicroUsd ?? 0n,
    } });
    await this.prisma.aiConversation.updateMany({ where: { id: ctx.conversationId, deletedAt: null }, data: { updatedAt: new Date() } });
    return row.id;
  }
  private async finish(ctx: { userId?: string; emit: (event: ChatEvent) => void; signal: AbortSignal; answered?: (messageId: string) => Promise<void> }, messageId: string) {
    // Before the abort check: an answer completed just as the connection dropped is exactly what a resend must replay. Best effort:
    // without the note a resend runs again under the same charge, so a failed write never turns a delivered answer into an error.
    await ctx.answered?.(messageId).catch((error: unknown) => this.logger.warn({ code: 'CHAT_ANSWER_NOTE_FAILED', kind: (error as Error)?.constructor?.name }));
    if (ctx.signal.aborted) return;
    if (ctx.userId) {
      // S6: creditsLeft = the whole pool, creditsUsed = plan credits used this month.
      const status = await this.access.status(ctx.userId);
      ctx.emit({ event: 'usage', data: { creditsUsed: status.creditsUsed, creditsLeft: status.creditsLeft, dailyLeft: status.dailyLeft } });
    }
    ctx.emit({ event: 'done', data: { messageId } });
  }
  private errorEvent(error: unknown): ChatEvent {
    // Content-free diagnostics: class and code only, plus the provider's own cause message (no user text) so a CHAT_FAILED is traceable.
    if (!(error instanceof NotFoundException) && !(error instanceof AiChatCreditsError)) {
      const cause = (error as { cause?: unknown })?.cause;
      this.logger.warn({ code: 'CHAT_TURN_FAILED', kind: (error as Error)?.constructor?.name, errorCode: (error as { code?: string })?.code,
        cause: cause instanceof Error ? `${cause.constructor.name}: ${cause.message}`.slice(0, 300) : undefined,
        message: error instanceof Error && !(error instanceof ChatError) ? error.message.slice(0, 300) : undefined,
        at: error instanceof TypeError ? error.stack?.split('\n').slice(1, 5).map((line) => line.trim()).join(' | ') : undefined });
    }
    if (error instanceof AiHttpException && error.publicCode === 'AI_USER_BUDGET_EXCEEDED') return { event: 'error', data: { code: 'AI_BUDGET_EXCEEDED' } };
    // S6: AiChatCreditsError is the turn's provider-cost ceiling (the answer got too long), not the credit pool.
    if (error instanceof AiChatCreditsError) return { event: 'error', data: { code: 'CHAT_TURN_LIMIT' } };
    if (error instanceof NotFoundException) return { event: 'error', data: { code: 'NOT_FOUND' } };
    if (error instanceof ChatError) return { event: 'error', data: { code: error.code, ...error.details } } as ChatEvent;
    if (error instanceof AiError) {
      const code = error.code === 'AI_BUDGET_EXCEEDED' || error.code === 'AI_NOT_CONFIGURED' ? error.code
        : error.code === 'AI_INPUT_TOO_LARGE' ? 'CHAT_TOO_LONG'
        : error.code === 'AI_BUSY' ? 'CHAT_BUSY' : error.code === 'AI_RATE_LIMITED' ? 'CHAT_RATE_LIMITED' : error.code === 'AI_TIMEOUT' ? 'CHAT_TIMEOUT' : 'CHAT_FAILED';
      return { event: 'error', data: { code } };
    }
    return { event: 'error', data: { code: 'CHAT_FAILED' } };
  }
}
