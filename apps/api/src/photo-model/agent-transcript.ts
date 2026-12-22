/**
 * OC-17 part A2 (spec §5.3): the conversation of a DETAILED round as it is stored, one object per sequence number.
 *
 *  - Images are held BY REFERENCE, never as bytes: an overview photo of the set, a zoom (its region and the crop's
 *    sha256), a preview of a build (the worker's own file). The runner resolves them to bytes before each call
 *    (`resolveMessages`), so an object is tens of kB and nothing photo-derived lies in the review prefix.
 *  - Assistant messages hold the provider's blocks exactly as they came (thinking blocks and their signatures included);
 *    nothing here edits one.
 *  - An object is written once, under a name only its writer holds (the paid call's id, or a nonce of the writing claim),
 *    and counts only when the row's compare-and-set on `work.seq` and `work.transcriptSha` took it (`WorkGuard`).
 *
 * Pure: no storage, no clock, no model call.
 */
import { createHash } from 'node:crypto';
import type { AiConverseMessage, AiConverseUserBlock, AiProviderBlock } from '../ai/ai.types';
import { PHOTO_MODEL_PREVIEW_VIEWS, PHOTO_MODEL_RUN_ID, type PhotoModelPreviewView } from './storage-keys';

export const TRANSCRIPT_VERSION = 1;
/** The word a transcript object takes in place of a tool-use id when it follows none (spec §3: "A2 chooses it"). */
/**
 * OC-29 E (lean): `handoff` names the build phase's first transcript, and the Opus conversation written again when it is undone.
 * OC-30 step 6 (`sc-5f`): `crops` names the first message written once more with the product crops, before anything was sent.
 * OC-29 decision 2 (lean): `rereview` names the first transcript of an Opus review after a Sonnet one.
 */
export const TRANSCRIPT_WORDS = { start: 'start', continue: 'continue', cutOff: 'cutoff', prune: 'prune', handoff: 'handoff', rereview: 'rereview', crops: 'crops' } as const;

export type ImageRef =
  | { kind: 'photo'; i: number }
  | { kind: 'zoom'; photo: number; x0: number; y0: number; x1: number; y1: number; sha: string }
  /** `round`: part A5, a preview of the base version's build, made in an earlier round of the run (absent: this round's). */
  | { kind: 'preview'; build: number; wait: string; tries: number; view: PhotoModelPreviewView; round?: string }
  /**
   * OC-27 D (§5.0h, `sc-4e`): a build's outline over photo `photo`, re-drawn on every resolve from the stored photo, the build's
   * `out.glb` and the camera it carries ([yaw, pitch, roll in degrees, focal in image units, x, y, z mm]): never stored (it is
   * photo-derived); a different sha is a cache miss and a changed prefix (OC-31, the loop's `dropThinking`), as for a zoom.
   */
  | { kind: 'overlay'; build: number; wait: string; tries: number; photo: number; cam: number[]; sha: string };

export type StoredResultPart = { type: 'text'; text: string } | { type: 'image'; ref: ImageRef };
export type StoredUserBlock =
  | { type: 'text'; text: string }
  /** `fixed`: the conversation's one fixed cache breakpoint (the last overview photo). */
  | { type: 'image'; ref: ImageRef; fixed?: true }
  | { type: 'tool_result'; tool_use_id: string; content: StoredResultPart[]; is_error?: true };
export type StoredMessage = { role: 'user'; content: StoredUserBlock[] } | { role: 'assistant'; content: AiProviderBlock[] };

export interface Transcript {
  v: typeof TRANSCRIPT_VERSION;
  seq: number;
  messages: StoredMessage[];
}

export interface ToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const int = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const TOOL_USE_ID = /^[0-9A-Za-z_]{1,64}$/;
const PROVIDER_TYPES: readonly string[] = ['text', 'thinking', 'redacted_thinking', 'tool_use'];

function isImageRef(value: unknown): value is ImageRef {
  if (!isRecord(value)) return false;
  if (value.kind === 'photo') return int(value.i, 0, 63);
  if (value.kind === 'zoom') {
    return int(value.photo, 0, 63) && [value.x0, value.y0, value.x1, value.y1].every((side) => int(side, 0, 100_000)) && typeof value.sha === 'string' && /^[0-9a-f]{64}$/.test(value.sha);
  }
  if (value.kind === 'preview') {
    return int(value.build, 1, 64) && typeof value.wait === 'string' && /^[0-9a-z]{1,16}$/.test(value.wait) && int(value.tries, 1, 2)
      && (PHOTO_MODEL_PREVIEW_VIEWS as readonly unknown[]).includes(value.view) && (value.round === undefined || (typeof value.round === 'string' && PHOTO_MODEL_RUN_ID.test(value.round)));
  }
  if (value.kind === 'overlay') {
    return int(value.build, 1, 64) && typeof value.wait === 'string' && /^[0-9a-z]{1,16}$/.test(value.wait) && int(value.tries, 1, 2) && int(value.photo, 0, 63)
      && Array.isArray(value.cam) && value.cam.length === 7 && value.cam.every((n) => typeof n === 'number' && Number.isFinite(n)) && typeof value.sha === 'string' && /^[0-9a-f]{64}$/.test(value.sha);
  }
  return false;
}

function isStoredUserBlock(block: unknown): block is StoredUserBlock {
  if (!isRecord(block)) return false;
  if (block.type === 'text') return typeof block.text === 'string' && block.text.length > 0;
  if (block.type === 'image') return isImageRef(block.ref) && (block.fixed === undefined || block.fixed === true);
  if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string' || !TOOL_USE_ID.test(block.tool_use_id)) return false;
  if (block.is_error !== undefined && block.is_error !== true) return false;
  return Array.isArray(block.content) && block.content.length > 0 && block.content.every((part) =>
    isRecord(part) && (part.type === 'text' ? typeof part.text === 'string' && part.text.length > 0 : part.type === 'image' && isImageRef(part.ref)));
}

function isAssistantBlock(block: unknown): block is AiProviderBlock {
  if (!isRecord(block) || typeof block.type !== 'string' || !PROVIDER_TYPES.includes(block.type)) return false;
  if (block.type === 'tool_use') return typeof block.id === 'string' && TOOL_USE_ID.test(block.id) && typeof block.name === 'string' && isRecord(block.input);
  return true;
}

/** The bytes a transcript is stored as, and their sha256 (what `work.transcriptSha` holds). */
export function encodeTranscript(transcript: Transcript): { bytes: Buffer; sha256: string } {
  const bytes = Buffer.from(JSON.stringify(transcript), 'utf8');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * A stored transcript, read back: only when its bytes hash to `sha256` (the row's), it is of this version and of
 * sequence `seq`, starts with a user message, alternates, and every block is one this file writes. Null for anything else
 * (an orphan of another claim, a cut object): the round then fails as INTERRUPTED, it never guesses.
 */
export function decodeTranscript(bytes: Uint8Array, expected: { seq: number; sha256: string }): Transcript | null {
  if (createHash('sha256').update(bytes).digest('hex') !== expected.sha256) return null;
  let value: unknown;
  try { value = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return null; }
  if (!isRecord(value) || value.v !== TRANSCRIPT_VERSION || value.seq !== expected.seq || !Array.isArray(value.messages) || value.messages.length < 1) return null;
  for (const [index, message] of (value.messages as unknown[]).entries()) {
    if (!isRecord(message) || !Array.isArray(message.content) || message.content.length < 1) return null;
    const role = index % 2 === 0 ? 'user' : 'assistant';
    if (message.role !== role) return null;
    if (!message.content.every(role === 'user' ? isStoredUserBlock : isAssistantBlock)) return null;
  }
  return value as unknown as Transcript;
}

/** The tool uses of an assistant message, in its order. */
export function toolUsesOf(content: readonly AiProviderBlock[]): ToolUse[] {
  return content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id as string, name: String(block.name), input: block.input as Record<string, unknown> }] : []));
}

/** The text of an assistant message (the reviewer's final answer). */
export function textOf(content: readonly AiProviderBlock[]): string {
  return content.flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('');
}

/** The tool uses that still wait for their results: those of the last message when it is the assistant's; null when the last message is the user's. */
export function pendingToolUses(transcript: Transcript): ToolUse[] | null {
  const last = transcript.messages.at(-1)!;
  return last.role === 'assistant' ? toolUsesOf(last.content) : null;
}

export const nextTranscript = (transcript: Transcript, message: StoredMessage): Transcript =>
  ({ v: TRANSCRIPT_VERSION, seq: transcript.seq + 1, messages: [...transcript.messages, message] });

/** The same conversation with `text` added to its last user message (a truncated answer is not appended; the agent is told). */
export function withUserNote(transcript: Transcript, text: string): Transcript {
  const messages = [...transcript.messages];
  const last = messages.at(-1)!;
  if (last.role !== 'user') throw new Error('agent transcript: a note is added to a user message');
  messages[messages.length - 1] = { role: 'user', content: [...last.content, { type: 'text', text }] };
  return { v: TRANSCRIPT_VERSION, seq: transcript.seq + 1, messages };
}

// ------------------------------------------------------------------------------------------------------------- pruning

/** How many images a conversation holds: the overviews and those inside tool results. */
export function imageCount(messages: readonly StoredMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const block of message.content) {
      if (block.type === 'image') count += 1;
      else if (block.type === 'tool_result') count += block.content.filter((part) => part.type === 'image').length;
    }
  }
  return count;
}

const removedText = (ref: ImageRef): string => (ref.kind === 'preview'
  ? `[preview ${ref.view} of build ${ref.build} removed to save space; build again to see it]`
  : ref.kind === 'zoom' ? `[zoom of photo ${ref.photo}, x ${ref.x0}..${ref.x1}, y ${ref.y0}..${ref.y1} removed to save space; zoom again if needed]`
    : ref.kind === 'overlay' ? `[outline of build ${ref.build} over photo ${ref.photo} not shown here]` : '[image removed]');

/**
 * Spec §5.2 "Pruning": the conversation with the images of its OLDEST tool results replaced by a line of text, `remove` of
 * them at most. Overview photos and assistant blocks are never touched; the images of the newest user message are kept
 * (the agent has not seen them yet). Returns the new messages and how many images went.
 */
export function pruneImages(messages: readonly StoredMessage[], remove: number): { messages: StoredMessage[]; removed: number } {
  let left = Math.max(0, remove);
  let removed = 0;
  const out = messages.map((message, index): StoredMessage => {
    if (message.role !== 'user' || left === 0 || index === messages.length - 1) return message;
    const before = removed;
    const content = message.content.map((block): StoredUserBlock => {
      if (block.type !== 'tool_result' || left === 0 || !block.content.some((part) => part.type === 'image')) return block;
      const parts = block.content.map((part): StoredResultPart => {
        if (part.type !== 'image' || left === 0) return part;
        left -= 1;
        removed += 1;
        return { type: 'text', text: removedText(part.ref) };
      });
      return { ...block, content: parts };
    });
    // A message nothing was taken from is the stored object itself.
    return removed === before ? message : { role: 'user', content };
  });
  return { messages: out, removed };
}

/**
 * Not called (OC-27 `sc-4b` review of step 2): it edits earlier assistant turns, against this module's rule, and an edit of an
 * earlier turn invalidates every later thinking block (the provider's history check: HTTP 400 where it is enforced). Kept,
 * with its unit test, should a later version stub sources in a way the provider allows.
 *
 * OC-27 `sc-4b` (architect review, the prompt ceiling): the conversation with the code of superseded builds replaced by a
 * short stub. `stubs` maps a `build` tool use's id to its stub (the loop gives one only for a build whose source is stored
 * under the round's `b<k>/` and that a later build replaced). Its language, its responses and every other block stay as
 * they are; the newest message is never touched; a message nothing was taken from is the stored object itself. Returns how
 * many sources went and how many characters of code they held.
 */
export function pruneBuildSources(messages: readonly StoredMessage[], stubs: ReadonlyMap<string, string>): { messages: StoredMessage[]; removed: number; chars: number } {
  let removed = 0;
  let chars = 0;
  const out = messages.map((message, index): StoredMessage => {
    if (message.role !== 'assistant' || index === messages.length - 1) return message;
    let changed = false;
    const content = message.content.map((block) => {
      const stub = block.type === 'tool_use' && block.name === 'build' && typeof block.id === 'string' ? stubs.get(block.id) : undefined;
      const input = block.input as Record<string, unknown> | undefined;
      if (stub === undefined || !input || typeof input.code !== 'string' || input.code === stub) return block;
      changed = true;
      removed += 1;
      chars += input.code.length - stub.length;
      return { ...block, input: { ...input, code: stub } };
    });
    return changed ? { role: 'assistant', content } : message;
  });
  return { messages: out, removed, chars: Math.max(0, chars) };
}

// ----------------------------------------------------------------------------------------------------------- resolving

export type ResolvedImage = { mediaType: 'image/jpeg' | 'image/png'; data: string };
/** The bytes of a referenced image, as base64; null when it is no longer there (a line of text takes its place). */
export type ImageResolver = (ref: ImageRef) => Promise<ResolvedImage | null>;

/**
 * The conversation as `AiClient.converse` takes it: every reference resolved to bytes, and the cache breakpoints set as
 * F0 set them: the fixed one on the last overview photo, and a moving one on the last block of the newest user message
 * once the conversation has more than its first message. Assistant messages are the stored objects themselves.
 */
export async function resolveMessages(messages: readonly StoredMessage[], resolve: ImageResolver): Promise<{ messages: AiConverseMessage[]; images: number; imageDataChars: number }> {
  let images = 0;
  let imageDataChars = 0;
  const out: AiConverseMessage[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === 'assistant') {
      out.push({ role: 'assistant', content: message.content });
      continue;
    }
    const content: AiConverseUserBlock[] = [];
    for (const block of message.content) {
      if (block.type === 'text') content.push({ type: 'text', text: block.text });
      else if (block.type === 'image') {
        const image = await resolve(block.ref);
        if (!image) {
          content.push({ type: 'text', text: removedText(block.ref) });
          continue;
        }
        images += 1;
        imageDataChars += image.data.length;
        content.push({ type: 'image', ...image, ...(block.fixed ? { cache: true as const } : {}) });
      } else {
        const parts: ({ type: 'text'; text: string } | ({ type: 'image' } & ResolvedImage))[] = [];
        for (const part of block.content) {
          if (part.type === 'text') {
            parts.push(part);
            continue;
          }
          const image = await resolve(part.ref);
          if (!image) {
            parts.push({ type: 'text', text: removedText(part.ref) });
            continue;
          }
          images += 1;
          imageDataChars += image.data.length;
          parts.push({ type: 'image', ...image });
        }
        content.push({ type: 'tool_result', tool_use_id: block.tool_use_id, content: parts, ...(block.is_error ? { is_error: true } : {}) });
      }
    }
    if (index > 0 && index === messages.length - 1 && content.length > 0) {
      const last = content[content.length - 1]!;
      content[content.length - 1] = { ...last, cache: true };
    }
    out.push({ role: 'user', content });
  }
  return { messages: out, images, imageDataChars };
}

/**
 * The invariant the provider holds a conversation to (a request that breaks it is refused, AI_PROVIDER_REQUEST, and the
 * round ends with what it has): the user message after an assistant message that used tools answers EVERY tool use exactly
 * once, with nothing left over, the results first. True for a conversation that keeps it.
 */
export function toolResultsComplete(messages: readonly StoredMessage[]): boolean {
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    const results = message.content.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : []));
    const before = index > 0 ? messages[index - 1]! : null;
    const uses = before && before.role === 'assistant' ? toolUsesOf(before.content).map((use) => use.id) : [];
    if (results.length !== uses.length || new Set(results).size !== results.length || !uses.every((id) => results.includes(id))) return false;
    const firstOther = message.content.findIndex((block) => block.type !== 'tool_result');
    if (firstOther !== -1 && message.content.slice(firstOther).some((block) => block.type === 'tool_result')) return false;
  }
  return true;
}
