import { DEFAULT_STYLE_VOCABULARY } from '../propose/vocabulary';

/**
 * RD-1: `propose_room_design`, the chat tool that hands a WHOLE-room request ("japandi bir salon tasarla") to the editor's
 * "Odayı tasarla" (FULL_ROOM) review. Behind env AI_CHAT_ROOM_DESIGN (off by default); off, the tool is not advertised and the
 * system prompt is byte-identical to before.
 */
export const roomDesignEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => (env.AI_CHAT_ROOM_DESIGN ?? '').trim().toLowerCase() === 'on';

/** Longest brief the card carries (the FULL_ROOM brief limit). */
export const ROOM_BRIEF_MAX = 2000;
/** The photo hint the chat service appends to the current user message; server text, never the user's. */
const PHOTO_HINT = /\n?\[A consented photo is available for visual_search in this turn only\.[^\]]*\]/g;
const IMAGE_MARKER = /\n?\[Fotoğraf eklendi; saklanmadı\.\]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** The text blocks of a user message `content`; tool_result (and every other) block is ignored. Plain string content counts as one text. */
export function userTextOf(message: { role: string; content: unknown }): string {
  if (message.role !== 'user') return '';
  const content = message.content;
  const parts = typeof content === 'string' ? [content] : Array.isArray(content)
    ? content.flatMap((b) => (typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? [(b as { text: string }).text] : []))
    : [];
  return parts.join('\n').replace(PHOTO_HINT, '').replace(IMAGE_MARKER, '').replace(CONTROL, ' ').trim();
}

/** True for a user message that carries a PENDING change card issued by a propose_* tool (a successful tool_result with a pending placement). */
function issuedCard(message: { role: string; content: unknown }): boolean {
  if (message.role !== 'user' || !Array.isArray(message.content)) return false;
  return message.content.some((b) => {
    const block = b as { type?: unknown; is_error?: unknown; content?: unknown };
    return block?.type === 'tool_result' && !block.is_error && typeof block.content === 'string' && /"kind":"placement"/.test(block.content) && /"pending":true/.test(block.content);
  });
}

/**
 * The user's own text messages, CHRONOLOGICAL (oldest first), since the last change card issued in a PREVIOUS assistant turn (or the
 * conversation start), including the current turn. Only role user and type text blocks: never tool results, never assistant text.
 * The current turn starts at the last user text message; a card issued inside it does not cut the scope.
 */
export function userTextsOf(messages: readonly { role: string; content: unknown }[]): string[] {
  let current = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) if (userTextOf(messages[i]!)) { current = i; break; }
  let from = 0;
  for (let i = current - 1; i >= 0; i--) if (issuedCard(messages[i]!)) { from = i + 1; break; }
  const out: string[] = [];
  for (let i = from; i < messages.length; i++) {
    const text = userTextOf(messages[i]!);
    if (text) out.push(text);
  }
  return out;
}

/** Closed values only: a style of the curated vocabulary. */
export const ROOM_STYLES: readonly [string, ...string[]] = DEFAULT_STYLE_VOCABULARY;

/** The largest budget the card carries (the editor's price band limit). */
export const ROOM_BUDGET_MAX = 10_000_000;

/**
 * The FULL_ROOM brief, built by the SERVER from the user's own messages (oldest first; the OLDEST are dropped when over
 * ROOM_BRIEF_MAX, the current one is always kept, cut at its end only if alone it is too long) plus "Stil: <style>" and
 * "Bütçe: en çok <n> TL" lines from closed values. Body + tail is never longer than ROOM_BRIEF_MAX. Undefined without user text.
 */
export function buildRoomBrief(userTexts: readonly string[], style?: string, budgetMaxTry?: number): string | undefined {
  const texts = userTexts.map((t) => t.trim()).filter(Boolean);
  if (!texts.length) return undefined;
  const tail = [style ? `Stil: ${style}` : '', budgetMaxTry ? `Bütçe: en çok ${budgetMaxTry} TL` : ''].filter(Boolean).join('\n');
  const room = Math.max(1, ROOM_BRIEF_MAX - (tail ? tail.length + 1 : 0));
  const kept: string[] = [];
  let used = 0;
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i]!;
    const cost = text.length + (kept.length ? 1 : 0);
    if (used + cost > room) { if (!kept.length) kept.unshift(text.slice(0, room).trim()); break; }
    kept.unshift(text); used += cost;
  }
  return [...kept, ...(tail ? [tail] : [])].join('\n').slice(0, ROOM_BRIEF_MAX);
}
