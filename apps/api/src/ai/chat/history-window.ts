import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';

/**
 * Long conversations never stop: only the newest part of the stored history is sent to the model. Whole user turns are the
 * unit (a turn = one real user text message plus every assistant/tool round it triggered), so every tool_use keeps its
 * tool_result and the first message is always a user message.
 */
/** Newest stored rows read for one conversation. Older rows stay in the table but never reach the model. */
export const FETCH_ROW_LIMIT = 600;
/** Rows the web client replays when it reopens a conversation (the newest ones). */
export const DETAIL_ROW_LIMIT = 1000;
/** Hard ceiling of a model request (ai.client allows 128); a turn of 12 tool rounds adds about 25 messages on top of the window. */
export const MODEL_MAX_MESSAGES = 100;
/**
 * About 45-55k tokens of history (tool results are JSON, 3 to 4 characters a token), under ai.client's 80k prompt-token cap
 * together with the system prompt and tool definitions.
 */
export const MODEL_MAX_CHARS = 160_000;
/**
 * The window's first kept turn moves in steps of this many turns once the history is over budget, so the cached prompt
 * prefix survives several consecutive turns instead of changing on every one.
 */
export const TURN_QUANTUM = 8;
const NOTE_REQUESTS = 12;
const NOTE_TEXT_CHARS = 140;

interface Row { role: string; content: unknown }

/** A real user turn starts at a user message that carries text (tool results are user messages without text). */
export const isTurnStart = (row: Row): boolean =>
  row.role === 'user' && Array.isArray(row.content) && (row.content as { type?: string }[]).some((block) => block?.type === 'text');

/** A crash must never cause unmatched tool_use blocks to be replayed or silently discarded. */
export function completeToolHistory(messages: readonly Row[]): boolean {
  let pending = new Set<string>();
  for (const message of messages) {
    const content = Array.isArray(message.content) ? message.content as Record<string, unknown>[] : [];
    if (content.some((block) => !['text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result'].includes(String(block.type)))) return false;
    const results = content.filter((block) => block.type === 'tool_result');
    if (pending.size) {
      if (message.role !== 'user' || results.length !== pending.size || content.length !== results.length) return false;
      const ids = new Set(results.map((block) => block.tool_use_id));
      if (ids.size !== pending.size || [...pending].some((id) => !ids.has(id))) return false;
      pending = new Set();
    } else if (results.length) return false;
    const calls = content.filter((block) => block.type === 'tool_use');
    if (calls.length) {
      if (message.role !== 'assistant' || calls.some((call) => typeof call.id !== 'string')) return false;
      pending = new Set(calls.map((call) => String(call.id)));
      if (pending.size !== calls.length) return false;
    }
  }
  return pending.size === 0;
}

/** Split stored rows into turns. Rows before the first user text (a window that started mid-turn) are dropped. */
export function splitTurns<T extends Row>(rows: readonly T[]): T[][] {
  const turns: T[][] = [];
  for (const row of rows) {
    if (isTurnStart(row)) turns.push([row]);
    else turns.at(-1)?.push(row);
  }
  return turns;
}

/**
 * The newest rows as complete turns. A turn that crashed half way (an unmatched tool_use) used to make the whole conversation
 * unusable; now only that turn is skipped.
 */
export function usableRows<T extends Row>(rows: readonly T[]): T[] {
  return splitTurns(rows).filter((turn) => completeToolHistory(turn)).flat();
}

const sizeOf = (message: MessageParam): number => {
  try { return JSON.stringify(message.content).length; } catch { return 0; }
};
const turnText = (message: MessageParam): string => {
  const content = Array.isArray(message.content) ? message.content : [];
  return content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(' ').replace(/\s+/g, ' ').trim();
};

export interface FittedHistory {
  messages: MessageParam[];
  /** How many whole turns were left out, and what the user asked in them (oldest first, shortened). */
  omittedTurns: number;
  omittedRequests: string[];
}

/**
 * Drops the oldest whole turns until the request fits `maxMessages` and `maxChars`. The current (last) turn is never dropped.
 * The cut is moved in steps of `quantum` turns when a step still fits, to keep the prompt cache prefix stable.
 */
export function fitHistory(messages: readonly MessageParam[], limits: { maxMessages?: number; maxChars?: number; quantum?: number } = {}): FittedHistory {
  const maxMessages = limits.maxMessages ?? MODEL_MAX_MESSAGES;
  const maxChars = limits.maxChars ?? MODEL_MAX_CHARS;
  const quantum = Math.max(1, limits.quantum ?? TURN_QUANTUM);
  const starts = messages.flatMap((message, index) => (isTurnStart(message) ? [index] : []));
  const first = starts[0] ?? 0;
  const sizes = messages.map(sizeOf);
  const fits = (from: number) => {
    let chars = 0;
    for (let i = from; i < messages.length; i += 1) chars += sizes[i]!;
    return messages.length - from <= maxMessages && chars <= maxChars;
  };
  if (!starts.length || (first === 0 && fits(0))) return { messages: [...messages], omittedTurns: 0, omittedRequests: [] };
  // Smallest cut that fits; the last turn always stays, even when it alone is over budget (the provider then says so).
  let cut = starts.findIndex((start) => fits(start));
  if (cut === -1) cut = starts.length - 1;
  if (cut % quantum !== 0) {
    const stepped = Math.ceil(cut / quantum) * quantum;
    if (stepped <= starts.length - 1 && fits(starts[stepped]!)) cut = stepped;
  }
  const from = starts[cut]!;
  if (from === 0) return { messages: [...messages], omittedTurns: 0, omittedRequests: [] };
  const omitted = starts.slice(0, cut).map((start) => turnText(messages[start]!)).filter(Boolean);
  return {
    messages: messages.slice(from), omittedTurns: cut,
    omittedRequests: omitted.slice(-NOTE_REQUESTS).map((text) => (text.length > NOTE_TEXT_CHARS ? `${text.slice(0, NOTE_TEXT_CHARS - 1)}…` : text)),
  };
}

/** The dynamic system block that tells the model what the trimmed part contained. Null when nothing was left out. */
export function omittedNote(fitted: Pick<FittedHistory, 'omittedTurns' | 'omittedRequests'>): string | null {
  if (!fitted.omittedTurns) return null;
  const requests = fitted.omittedRequests.map((text, index) => `${index + 1}. ${text}`).join('\n');
  return [
    `The first ${fitted.omittedTurns} turn(s) of this conversation were left out to keep the context short. Their answers and tool results are no longer available.`,
    requests ? `What the user asked in them, oldest first (most recent ${fitted.omittedRequests.length} shown):\n${requests}` : '',
    'Continue normally. If you need a detail from the omitted part, re-read it with a tool or ask the user.',
  ].filter(Boolean).join('\n');
}
