/**
 * OC-29 E (spec §7): the pure parts of the lean cost rules (`PHOTO_MODEL_COST_MODE=lean`, prompt version `sc-4c`).
 *
 *  - E, the build phase of a COMPLEX round: the first message of a new conversation (on Sonnet) seeded from the Opus
 *    conversation that measured: the overview photos, a capped number of its zooms, the facts of its opening message and the
 *    accepted table (`seedTableText`: rows, scales, profiles with their points, what acceptance asked). The tools (with the
 *    helpers' signatures in `build`'s description) and the system prompt are the same.
 *  - D (effort) has no state of its own since the architect review: each conversation runs at one fixed top-level effort
 *    chosen when it starts (`leanAgentTier`, `leanReviewerTier` in `agent-tier.ts`).
 *
 * Pure: no storage, no clock, no model call.
 */
import { LEAN_TEXT, TEXT } from './agent-prompts';
import type { ImageRef, StoredMessage, StoredResultPart, StoredUserBlock } from './agent-transcript';
import { zoomLabelOf } from './agent-gates';

/** E: the most zooms of the Opus conversation the build phase's first message carries (the newest of each part first). */
export const AGENT_LEAN_SEED_ZOOMS = 12;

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
 * E: the build phase's first message: the overview photos (the Opus conversation's first message without its texts), the
 * picked zooms with their parts and lines, then one text: what this conversation is, the opening's facts (size, the vendor's
 * hint and exact colours, without its "Begin."), the accepted table (`table`, `seedTableText`) and where to start. The
 * conversation's fixed cache breakpoint is on its last image, so the first call caches all of it but the text.
 *
 * The opening's facts are its text that ends with "Begin." (`agentOpeningText`), found by that, not by position: a first call
 * that was cut off appends a note to the same message (`withUserNote`, `TEXT.cutOff`), and the notes are left out. Null when
 * the message is not a first round's opening: no facts, no photo, or a block that is neither a photo, its label nor a note.
 */
export function buildPhaseSeed(opening: readonly StoredUserBlock[], zooms: readonly SeedZoom[], table: string): StoredUserBlock[] | null {
  const kept = opening.filter((block) => !(block.type === 'text' && block.text === TEXT.cutOff));
  const at = kept.findLastIndex((block) => block.type === 'text' && /\bBegin\.\s*$/.test(block.text));
  const facts = kept[at];
  const photos = kept.slice(0, Math.max(0, at));
  if (!facts || facts.type !== 'text' || at !== kept.length - 1 || !photos.some((block) => block.type === 'image')
    || !photos.every((block) => block.type === 'text' || (block.type === 'image' && block.ref.kind === 'photo'))) return null;
  const content: StoredUserBlock[] = photos.map((block) => (block.type === 'image' ? { type: 'image', ref: block.ref } : block));
  for (const zoom of zooms) content.push({ type: 'text', text: LEAN_TEXT.seedZoom(zoom.part) }, { type: 'image', ref: zoom.ref }, ...(zoom.text === '' ? [] : [{ type: 'text' as const, text: zoom.text }]));
  const last = content.map((block) => block.type).lastIndexOf('image');
  content[last] = { ...(content[last] as Extract<StoredUserBlock, { type: 'image' }>), fixed: true };
  content.push({ type: 'text', text: LEAN_TEXT.seed(zooms.length, facts.text.replace(/\s*Begin\.\s*$/, ''), table) });
  return content;
}
