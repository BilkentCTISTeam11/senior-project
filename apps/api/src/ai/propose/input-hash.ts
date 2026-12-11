import { DEFAULT_AI_MODE } from '../../billing/catalogue';
import { createHash } from 'node:crypto';

/** JSON with object keys sorted at every depth; `undefined` members are dropped like `JSON.stringify` does. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface ProposalHashInput {
  /** AI-24: ordered SHA-256 digests of re-encoded images; never image bytes/base64. */
  imageDigests?: readonly string[];
  designId: string;
  baseVersion: number;
  /** The scene the client sent, or null when the request means "the saved scene". */
  scene: unknown;
  brief: string;
  /** AI-14 F8: null = no budget. A request with a band hashes exactly as before. */
  priceBand: { min: number; max: number } | null;
  mode: string;
  allowMoveManual: boolean;
  pinned: readonly string[];
  /** AI-15: the notes language; `tr` (the default) hashes exactly as before, so earlier receipts still replay. */
  locale?: 'tr' | 'en';
  /** AI-20a: existing-item suggestions; on (the default) hashes exactly as before, so earlier receipts still replay. */
  existingSuggestions?: boolean;
  /** AI-29: a non-default seating intent (flag on, rearrange); absent or auto hashes exactly as before. */
  seatingIntent?: 'auto' | 'tv' | 'conversation';
  /** AI-29: a targeted rearrange (the items that may move); absent hashes exactly as before. */
  moveItemIds?: readonly string[];
  /** AI-29: the fixed item a targeted move goes next to; absent hashes exactly as before. */
  arrangeVariant?: 'different';
  moveReferenceItemId?: string;
  /** S1.2.1: the two fixed items of a between request (hashed sorted); absent hashes exactly as before. */
  moveReferenceItemIds?: readonly string[];
  /** S1.3: the structured destination of a follow-up (canonical object); absent hashes exactly as before. */
  destinationHint?: { kind: string; referenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number };
  /** S1.4: the canonical destination clauses exactly as the DTO carried them (canonical JSON); absent hashes exactly as before. */
  canonicalDestination?: readonly object[];
  /** S1.4: the user's own chat message (verbatim as sent); absent hashes exactly as before. */
  userRequest?: string;
  /** S1.4: constraints the model could not express as a clause; absent hashes exactly as before. */
  extraConstraints?: readonly string[];
  /** S1.3: objects the user forbade moving (hashed sorted); absent or empty hashes exactly as before. */
  keepItemIds?: readonly string[];
  /** S1.2: the camera heading of a view-relative targeted move (rounded to 1e-3); absent hashes exactly as before. */
  viewHeadingRad?: number;
  /** S2.3: the coordinated multi-action plan proposal exactly as the DTO carried it (canonical JSON); absent hashes exactly as before. */
  plan?: object;
  /**
   * S6 §4.4: the AI mode sets the credit price, so a replay can never return a proposal charged at another price. The default
   * (`auto`, also what an omitted field means) hashes exactly as before, so pre-S6 receipts still replay.
   */
  aiMode?: string;
  /** RD-3: the "another option" nonce of a FULL_ROOM request; absent hashes exactly as before. */
  variation?: string;
}

/**
 * SHA-256 hex of the canonical request, built from the DTO only, never from a database row: the stored design version is
 * not an input (every save, autosave included, increments it), so a lost-response retry after an autosave still replays.
 */
export function proposalInputHash(input: ProposalHashInput): string {
  if (input.imageDigests?.some((digest) => !/^[a-f0-9]{64}$/.test(digest))) throw new Error('Invalid image digest');
  const body = {
    v: 2,
    ...(input.imageDigests?.length ? { imageDigests: [...input.imageDigests] } : {}),
    designId: input.designId,
    baseVersion: input.baseVersion,
    scene: input.scene ?? null,
    brief: input.brief,
    priceBand: input.priceBand ? { min: input.priceBand.min, max: input.priceBand.max } : null,
    mode: input.mode,
    allowMoveManual: input.allowMoveManual,
    pinned: [...input.pinned].sort(),
    ...(input.locale && input.locale !== 'tr' ? { locale: input.locale } : {}),
    ...(input.existingSuggestions === false ? { existingSuggestions: false } : {}),
    ...(input.arrangeVariant ? { arrangeVariant: input.arrangeVariant } : {}),
    ...(input.seatingIntent && input.seatingIntent !== 'auto' ? { seatingIntent: input.seatingIntent } : {}),
    ...(input.moveItemIds?.length ? { moveItemIds: [...input.moveItemIds].sort() } : {}),
    ...(input.moveItemIds?.length && input.moveReferenceItemId ? { moveReferenceItemId: input.moveReferenceItemId } : {}),
    ...(input.moveItemIds?.length && input.moveReferenceItemIds?.length === 2 ? { moveReferenceItemIds: [...input.moveReferenceItemIds].sort() } : {}),
    ...(input.moveItemIds?.length && input.destinationHint ? { destinationHint: input.destinationHint } : {}),
    ...(input.moveItemIds?.length && input.canonicalDestination?.length ? { canonicalDestination: [...input.canonicalDestination] } : {}),
    ...(input.moveItemIds?.length && input.userRequest ? { userRequest: input.userRequest } : {}),
    ...(input.moveItemIds?.length && input.extraConstraints?.length ? { extraConstraints: [...input.extraConstraints] } : {}),
    ...(input.moveItemIds?.length && input.keepItemIds?.length ? { keepItemIds: [...input.keepItemIds].sort() } : {}),
    ...(input.moveItemIds?.length && input.viewHeadingRad !== undefined ? { viewHeadingRad: Math.round(input.viewHeadingRad * 1000) / 1000 } : {}),
    ...(input.plan ? { plan: input.plan, ...(input.viewHeadingRad !== undefined ? { viewHeadingRad: Math.round(input.viewHeadingRad * 1000) / 1000 } : {}) } : {}),
    ...(input.aiMode && input.aiMode !== DEFAULT_AI_MODE ? { aiMode: input.aiMode } : {}),
    ...(input.variation ? { variation: input.variation } : {}),
  };
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
