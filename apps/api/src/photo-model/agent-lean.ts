/**
 * OC-29 D and E (spec §7): the pure parts of the lean cost rules (`PHOTO_MODEL_COST_MODE=lean`, prompt version `sc-4c`).
 *
 *  - D, effort. The agent's conversation keeps one top-level effort (its tier's), so its cache is never invalidated; the
 *    level is lowered inside the conversation by a per-message effort change stored on a user message
 *    (`StoredMessage.effort`). It only ever lowers: the docs say lowering this way is reliable and raising works best for large
 *    jumps, and the level must be set before the model chooses its tool, so "high for measure, low for zooms" cannot be told
 *    apart in advance. High until the round's first build result (seeing, zooming, measuring and the first build), medium
 *    after it (retries, the check, verifying zooms, rebuilds), low once the agent is told to finish or a review lists no
 *    difference. The reviewer's own conversation runs at medium throughout.
 *  - E, the build phase of a COMPLEX round: the first message of a new conversation (on Sonnet) seeded from the Opus
 *    conversation that measured: the overview photos, a capped number of its zooms, the facts of its opening message and the
 *    accepted table. The tools (with the helpers' signatures in `build`'s description) and the system prompt are the same.
 *
 * Pure: no storage, no clock, no model call.
 */
import type { AiConverseEffort } from '../ai/ai.types';
import { LEAN_TEXT } from './agent-prompts';
import type { ImageRef, StoredMessage, StoredResultPart, StoredUserBlock } from './agent-transcript';
import { zoomLabelOf } from './agent-gates';

const RANK: Readonly<Record<AiConverseEffort, number>> = { low: 0, medium: 1, high: 2 };

/** D: the level after the round's first build result, and once the agent is told to finish. */
export const AGENT_LEAN_AFTER_BUILD: AiConverseEffort = 'medium';
export const AGENT_LEAN_FINISHING: AiConverseEffort = 'low';
/** D: the reviewer's effort: one fixed top-level level for its own conversation (COMPLEX's reviewer was high, the others medium). */
export const AGENT_LEAN_REVIEWER_EFFORT = 'medium' as const;
/** E: the most zooms of the Opus conversation the build phase's first message carries (the newest of each part first). */
export const AGENT_LEAN_SEED_ZOOMS = 12;

/** D: the level the conversation's next reply runs at: the newest stored effort, or the conversation's top-level one. */
export function effortInEffect(messages: readonly StoredMessage[], topLevel: AiConverseEffort): AiConverseEffort {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === 'user' && message.effort !== undefined) return message.effort;
  }
  return topLevel;
}

/** D: what a committed turn says about the next reply. */
export interface LeanTurn {
  /** The conversation has a build result (the worker's report, a failure or a timeout), this turn's included. */
  built: boolean;
  /** This turn's message tells the agent to finish (the E4 line, the budget line, "conversation nearly full"). */
  finishing: boolean;
  /** This turn answers a check whose review lists no difference. */
  reviewClean: boolean;
}

/** D: the level the next reply should run at (see the file's comment). */
export const leanTurnEffort = (turn: LeanTurn): AiConverseEffort => (turn.finishing || turn.reviewClean ? AGENT_LEAN_FINISHING : turn.built ? AGENT_LEAN_AFTER_BUILD : 'high');

/** D: the effort to store on the turn's message: the wanted level when it is lower than the one in effect, else none. */
export const effortChange = (current: AiConverseEffort, wanted: AiConverseEffort): AiConverseEffort | null => (RANK[wanted] < RANK[current] ? wanted : null);

/**
 * D: the turn's message with its effort change. A change placed after a user turn of only `tool_result` blocks waits for the
 * next user turn with new input (model-migration.md, "Per-message effort"), so a message without a text block of its own gets
 * one short line.
 */
export function withEffort(content: readonly StoredUserBlock[], effort: AiConverseEffort): { role: 'user'; content: StoredUserBlock[]; effort: AiConverseEffort } {
  const hasText = content.some((block) => block.type === 'text');
  return { role: 'user', content: hasText ? [...content] : [...content, { type: 'text', text: LEAN_TEXT.turnInput }], effort };
}

// ------------------------------------------------------------------------------------------------------------- E: the seed

/** E: one answered zoom of a conversation: its crop, the line under it and the part the agent gave it. */
export interface SeedZoom {
  ref: Extract<ImageRef, { kind: 'zoom' }>;
  text: string;
  part: string | null;
}

/** E: the answered zooms of a conversation (a crop in a zoom's tool result that is not an error), oldest first. */
export function conversationZooms(messages: readonly StoredMessage[]): SeedZoom[] {
  const zooms: SeedZoom[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'assistant') continue;
    const results = messages[index + 1];
    if (!results || results.role !== 'user') continue;
    for (const block of message.content) {
      if (block.type !== 'tool_use' || block.name !== 'zoom') continue;
      const result = results.content.find((entry) => entry.type === 'tool_result' && entry.tool_use_id === block.id);
      if (!result || result.type !== 'tool_result' || result.is_error) continue;
      const image = result.content.find((part): part is Extract<StoredResultPart, { type: 'image' }> => part.type === 'image');
      if (!image || image.ref.kind !== 'zoom') continue;
      const text = result.content.filter((part): part is Extract<StoredResultPart, { type: 'text' }> => part.type === 'text').map((part) => part.text).join('\n');
      zooms.push({ ref: image.ref, text, part: zoomLabelOf(block.input) });
    }
  }
  return zooms;
}

/** E: the zooms a seed carries: the newest of each part first, then the newest of the rest, at most `cap`, in the order they were made. */
export function seedZooms(zooms: readonly SeedZoom[], cap = AGENT_LEAN_SEED_ZOOMS): SeedZoom[] {
  const picked = new Set<number>();
  const parts = new Set<string>();
  for (let index = zooms.length - 1; index >= 0 && picked.size < cap; index--) {
    const part = zooms[index]!.part?.toLowerCase() ?? null;
    if (part === null || parts.has(part)) continue;
    parts.add(part);
    picked.add(index);
  }
  for (let index = zooms.length - 1; index >= 0 && picked.size < cap; index--) picked.add(index);
  return [...picked].sort((a, b) => a - b).map((index) => zooms[index]!);
}

/**
 * E: the build phase's first message: the overview photos (the Opus conversation's first message without its text), the
 * picked zooms with their parts and lines, then one text: what this conversation is, the opening's facts (size, the vendor's
 * hint and exact colours, without its "Begin."), the accepted table and where to start. The conversation's fixed cache
 * breakpoint is on its last image, so the first call caches all of it but the text.
 */
export function buildPhaseSeed(opening: readonly StoredUserBlock[], zooms: readonly SeedZoom[], table: string): StoredUserBlock[] | null {
  const facts = opening.at(-1);
  const photos = opening.slice(0, -1);
  if (!facts || facts.type !== 'text' || photos.length === 0 || !photos.every((block) => block.type === 'text' || (block.type === 'image' && block.ref.kind === 'photo'))) return null;
  const content: StoredUserBlock[] = photos.map((block) => (block.type === 'image' ? { type: 'image', ref: block.ref } : block));
  for (const zoom of zooms) content.push({ type: 'text', text: LEAN_TEXT.seedZoom(zoom.part) }, { type: 'image', ref: zoom.ref }, ...(zoom.text === '' ? [] : [{ type: 'text' as const, text: zoom.text }]));
  const last = content.map((block) => block.type).lastIndexOf('image');
  content[last] = { ...(content[last] as Extract<StoredUserBlock, { type: 'image' }>), fixed: true };
  content.push({ type: 'text', text: LEAN_TEXT.seed(zooms.length, facts.text.replace(/\s*Begin\.\s*$/, ''), table) });
  return content;
}
