import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { itemDims, profileHash, validateDesignPreferenceProfile, type ProductDims } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { z } from 'zod';
import { providerSchema } from '../provider-schema';
import { analyseBrief } from '../propose/intent-safety';
import { mentionsCategory, resolveTargets } from '../propose/target-resolver';

export const LAYOUT_REQUEST_TOOL = 'request_layout_alternatives';
const quote = z.string().min(1).max(4000);
const balanceSchema = z.enum(['symmetric', 'asymmetric']);
export type LayoutBalance = z.infer<typeof balanceSchema>;
export const LAYOUT_REQUEST_TOOL_INPUT = z.strictObject({
  scope: z.enum(['whole-room', 'targeted', 'ambiguous']),
  scopeQuote: quote,
  keepTargets: z.array(z.strictObject({ category: z.string().trim().min(1).max(60), selector: z.enum(['only', 'all']), quote })).max(8),
  unsupported: z.array(quote).max(8),
  preference: z.strictObject({ balance: balanceSchema, quote }).nullable(),
});
export type LayoutRequestIntent = z.infer<typeof LAYOUT_REQUEST_TOOL_INPUT>;

export const LAYOUT_REQUEST_TOOL_DEFINITION: Tool = {
  name: LAYOUT_REQUEST_TOOL,
  description: 'Prepare a scope review card for general furniture alternatives for the current whole room. Copy scopeQuote and every keep, preference and unsupported quote verbatim from the latest user message. The quotes together must account for that message. Use catalogue category from get_my_design and a selector for each keep. Set preference to null unless explicit. List every unsupported requirement (including finishes and specific destinations). Mark targeted or ambiguous scope when appropriate and continue to use the existing targeted tool for specific moves. This tool never generates or applies a layout.',
  strict: true,
  input_schema: providerSchema(LAYOUT_REQUEST_TOOL_INPUT).schema as Tool['input_schema'],
};
export const LAYOUT_REQUEST_PROMPT = 'For general whole-room furniture alternatives, use request_layout_alternatives. This overrides the generic propose_rearrange guidance for whole-room requests only. Explicit editor scope confirmation is required before generating. Keep using propose_rearrange with its targeted or coordinated fields for specific moves. Copy original quotes and disclose unsupported parts. If scope or a protected item is unclear, ask a short question and do not broaden the request.';
export const LAYOUT_SCOPE_CLARIFY = 'Ask one short question about the scope, protected items or unsupported requirements. Do not issue a whole-room change or retry by dropping conditions.';

const BLOCK = 'renoda_layout_alternatives_request';
const itemIds = z.array(z.string().min(1).max(128)).max(64);
const requestSchema = z.strictObject({
  type: z.literal(BLOCK), version: z.literal(1), designId: z.string().uuid(), baseVersion: z.number().int().nonnegative(),
  baselineDigest: z.string().regex(/^[0-9a-f]{64}$/), userMessageId: z.string().uuid(), requestText: quote,
  intent: LAYOUT_REQUEST_TOOL_INPUT, selectedItemIds: itemIds, protectedItemIds: itemIds,
});
export type StoredLayoutRequest = z.infer<typeof requestSchema>;

export interface LayoutAlternativesRequestCard {
  requestId: string;
  designId: string;
  baseVersion: number;
  scope: 'whole-room';
  requestText: string;
  protectedItemIds: string[];
  preferences?: { balance: LayoutBalance };
}

export function isLayoutRequestBlock(block: unknown): boolean {
  return typeof block === 'object' && block !== null && 'type' in block && block.type === BLOCK;
}

export function storedLayoutRequestOf(content: unknown): StoredLayoutRequest | undefined {
  if (!Array.isArray(content) || content.some((block) => block?.type === 'tool_use')) return;
  if (!content.some((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())) return;
  const requests = content.filter(isLayoutRequestBlock);
  if (requests.length !== 1) return;
  const parsed = requestSchema.safeParse(requests[0]);
  return parsed.success ? parsed.data : undefined;
}

export function buildLayoutRequest(input: Omit<StoredLayoutRequest, 'type' | 'version'>): StoredLayoutRequest | undefined {
  const parsed = requestSchema.safeParse({ type: BLOCK, version: 1, ...input });
  return parsed.success ? parsed.data : undefined;
}

export function layoutRequestCard(requestId: string, request: StoredLayoutRequest): LayoutAlternativesRequestCard {
  return {
    requestId, designId: request.designId, baseVersion: request.baseVersion, scope: 'whole-room',
    requestText: request.requestText, protectedItemIds: request.protectedItemIds,
    ...(request.intent.preference ? { preferences: { balance: request.intent.preference.balance } } : {}),
  };
}

/** Check quote coverage by original character spans. Each claim accounts for its portion of the actual message. */
function accountsFor(text: string, phrases: readonly string[]): boolean {
  const covered = new Uint8Array(text.length);
  for (const phrase of new Set(phrases)) {
    const start = text.indexOf(phrase);
    if (!phrase.trim() || start < 0 || covered.subarray(start, start + phrase.length).some(Boolean)) return false;
    covered.fill(1, start, start + phrase.length);
  }
  return Array.from(text.split('').filter((_, i) => !covered[i]).join('')).every((character) => /[\p{P}\s]/u.test(character));
}

const plain = (text: string) => text.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const SCOPE_VERB = /^(?:(?:oda(?:yi)?|bunu|the room|it)\s+)?(?:toparla|duzenle|duzelt|derle topla|yerlesim(?:i)? (?:oner|goster|degistir)|tidy(?: it)?(?: up)?|rearrange|re-?organi[sz]e)(?:\s+(?:the room|it|please|lutfen))?$/;
const STATE_ONLY = /^(?:(?:oda|the room|it|room)\s+(?:(?:looks?|feels?|seems?|is)\s+)?)?(?:(?:cok|biraz|fazla|very|too|so|a bit)\s+)?(?:daginik|karisik|kalabalik|sikisik|duzensiz|messy|cluttered|crowded|cramped|untidy)(?:\s+(?:gorunuyor|duruyor))?$/;
/** Exactly one pure state description (no verb of action) plus one whole-room verb from the allowlist, in either order. */
function stateAndSceneVerb(text: string): boolean {
  const parts = text.split(',').map(plain);
  if (parts.length !== 2) return false;
  const [a, b] = parts as [string, string];
  return (STATE_ONLY.test(a) && SCOPE_VERB.test(b)) || (SCOPE_VERB.test(a) && STATE_ONLY.test(b));
}

/** Existing movement and reference checks only veto claims. Authorization comes from the later scope confirmation. */
export function resolveLayoutRequest(
  intent: LayoutRequestIntent, text: string, room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>,
  selectedItemIds: readonly string[],
): string[] | undefined {
  // FIX-01 P2b.3: the model often copies the WHOLE message as the scope quote ("Show other layouts but keep the sofa") and the keep quote again inside it.
  // The keep quote is cut out of the scope quote (so the quotes no longer overlap and the scope is judged without the protected item); a dangling
  // connective ("but", "ama") is not part of the scope. Anything specific that remains is still refused below.
  const keepQuotes = [...new Set(intent.keepTargets.map(({ quote }) => quote))];
  let scopeCover = intent.scopeQuote;
  for (const keep of keepQuotes) { const at = scopeCover.indexOf(keep); if (at >= 0) scopeCover = scopeCover.slice(0, at) + scopeCover.slice(at + keep.length); }
  scopeCover = scopeCover.trim();
  const scopeText = scopeCover === intent.scopeQuote ? scopeCover : scopeCover.replace(/[\s,;:.-]*(?:ama|fakat|ancak|ve|ya da|but|and|while|yet)[\s,;:.-]*$/iu, '').trim();
  if (!scopeText) return;
  if (intent.scope !== 'whole-room' || intent.unsupported.length || !accountsFor(text,
    [scopeCover, ...keepQuotes, ...(intent.preference ? [intent.preference.quote] : [])])) return;

  const scope = analyseBrief(scopeText);
  const categoryOf = (item: PlacedItem) => itemDims(item, products)?.categorySlug;
  const sceneCategories = [...new Set(scene.items.map(categoryOf))];
  const containsItem = (quote: string) => sceneCategories.some((category) => category && mentionsCategory(quote, category));
  // Specific movements, destinations or extra clauses may not enter the generic room scope.
  // FIX-01 P2b.3: two clauses are one plain request only as "<state description>, <whole-room verb>" ("Oda çok dağınık görünüyor, toparla"). Any other second
  // clause may carry an action nobody listed (paint, add a rug, a budget), so it keeps asking.
  const plainComma = scope.clauses.length === 2 && stateAndSceneVerb(scopeText);
  if ((scope.clauses.length > 1 && !plainComma) || scope.numeric || scope.keep || scope.keepRest || scope.negated
      || scope.positives.length || containsItem(scopeText)) return;

  if (intent.preference) {
    const evidence = analyseBrief(intent.preference.quote);
    if (evidence.clauses.length !== 1 || evidence.keep || evidence.keepRest || evidence.negated || evidence.numeric
        || evidence.positives.length || containsItem(intent.preference.quote)) return;
  }
  if (intent.keepTargets.length && sceneCategories.includes(undefined)) return;

  const items = new Set(scene.items.map(({ id }) => id));
  if (selectedItemIds.some((id) => !items.has(id))) return;
  const protectedIds = new Set(selectedItemIds);
  for (const target of intent.keepTargets) {
    const evidence = analyseBrief(target.quote);
    if (!evidence.keep || evidence.keepRest || evidence.unscoped.length || evidence.numeric || evidence.positives.length
        || evidence.prohibitions.some(({ kind }) => kind !== 'noMove') || !mentionsCategory(target.quote, target.category)) return;
    const targetsInQuote = intent.keepTargets.filter(({ quote }) => quote === target.quote);
    if (sceneCategories.some((category) => category && mentionsCategory(target.quote, category)
      && !targetsInQuote.some((keep) => keep.category === category))) return;
    const resolved = resolveTargets({ room, items: scene.items, categoryOf },
      [target], { groupCue: { userRequest: target.quote } });
    if (!resolved.ok) return;
    for (const id of resolved.itemIds) protectedIds.add(id);
  }
  return [...protectedIds].sort();
}

export function chatLayoutProfile(userId: string, requestId: string, request: StoredLayoutRequest, balance: LayoutBalance, createdAt: Date) {
  const result = validateDesignPreferenceProfile({
    version: 'preference-profile-v1', ownerId: userId, revision: 1,
    balance: { provenance: 'explicit', value: balance, source: request.userMessageId, at: createdAt.toISOString() },
  });
  if (!result.ok) throw new Error('Invalid request-level layout preference');
  return { profile: result.profile, ref: { id: requestId, revision: result.profile.revision, hash: profileHash(result.profile) } };
}
