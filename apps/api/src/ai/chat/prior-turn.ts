import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import type { PriorTurn } from '../propose/target-resolver';
import { userRequestOfStored } from '../propose/user-turn';

const MAX = 2000;
const PREFIX = '<UNTRUSTED_DATA>\n', SUFFIX = '\n</UNTRUSTED_DATA>';
type Block = { type?: string; text?: string; content?: unknown; is_error?: boolean; id?: string; name?: string; tool_use_id?: string };
const blocksOf = (message: MessageParam): Block[] => (Array.isArray(message.content) ? (message.content as Block[]) : []);
const isUserText = (message: MessageParam) => message.role === 'user' && blocksOf(message).some((b) => b.type === 'text' && typeof b.text === 'string' && b.text.trim());

/** The candidate ids (and category) of an ITEM_AMBIGUOUS tool result, or undefined when the block is anything else. */
function ambiguousOf(block: { content?: unknown }): { ids: string[]; category?: string } | undefined {
  const raw = typeof block.content === 'string' ? block.content : undefined;
  if (!raw?.startsWith(PREFIX) || !raw.endsWith(SUFFIX)) return undefined;
  try {
    const data = JSON.parse(raw.slice(PREFIX.length, -SUFFIX.length)) as { error?: unknown; category?: unknown; candidates?: { itemId?: unknown }[] };
    if (data.error !== 'ITEM_AMBIGUOUS' || !Array.isArray(data.candidates)) return undefined;
    const ids = data.candidates.map((c) => c.itemId).filter((id): id is string => typeof id === 'string');
    return ids.length === data.candidates.length && ids.length > 1 ? { ids, ...(typeof data.category === 'string' ? { category: data.category.trim().toLowerCase() } : {}) } : undefined;
  } catch { return undefined; }
}

/**
 * FIX-01 R3: what the PREVIOUS user turn left behind, read from the conversation the chat service already holds: the previous user message and, when
 * the last tool result of that turn was an ITEM_AMBIGUOUS, its candidate ids. `messages` ends with the CURRENT user message. The server derives this;
 * the model never supplies it.
 */
export function priorTurnOf(messages: readonly MessageParam[]): PriorTurn | undefined {
  const current = messages.length - 1;
  let previous = -1;
  for (let i = current - 1; i >= 0; i--) if (isUserText(messages[i]!)) { previous = i; break; }
  if (previous < 0) return undefined;
  const text = userRequestOfStored(blocksOf(messages[previous]!).filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ').slice(0, MAX));
  let ambiguous: { ids: string[]; category?: string } | undefined;
  // The newest tool result between the two user messages decides: an ambiguity the user has already moved past (a later result) no longer counts.
  // It must come from a MOVE tool (the paired tool_use is propose_rearrange), never e.g. propose_remove.
  const toolNames = new Map<string, string>();
  for (let i = previous + 1; i < current; i++) for (const block of blocksOf(messages[i]!)) if (block.type === 'tool_use' && block.id && block.name) toolNames.set(block.id, block.name);
  outer: for (let i = current - 1; i > previous; i--) {
    for (const block of [...blocksOf(messages[i]!)].reverse()) {
      if (block.type !== 'tool_result') continue;
      if (block.tool_use_id && toolNames.get(block.tool_use_id) === 'propose_rearrange') ambiguous = ambiguousOf(block);
      break outer;
    }
  }
  // the items a propose_rearrange CARD of that turn moved (FIX-02)
  const movedIds = new Set<string>();
  for (let i = previous + 1; i < current; i++) for (const block of blocksOf(messages[i]!)) {
    const raw = block.type === 'tool_result' && typeof block.content === 'string' && !block.is_error ? block.content : undefined;
    if (!raw?.startsWith(PREFIX) || !raw.endsWith(SUFFIX) || !(block.tool_use_id && toolNames.get(block.tool_use_id) === 'propose_rearrange')) continue;
    try { const data = JSON.parse(raw.slice(PREFIX.length, -SUFFIX.length)) as { placement?: { moveItemIds?: unknown; planProposal?: { actions?: { targetId?: unknown }[] } } }; if (Array.isArray(data.placement?.moveItemIds)) for (const id of data.placement!.moveItemIds) if (typeof id === 'string') movedIds.add(id); for (const a of data.placement?.planProposal?.actions ?? []) if (typeof a.targetId === 'string') movedIds.add(a.targetId); } catch { /* not a card */ }
  }
  return text || ambiguous ? { ...(text ? { userRequest: text } : {}), ...(movedIds.size ? { movedIds: [...movedIds] } : {}), ...(ambiguous ? { ambiguousIds: ambiguous.ids, ...(ambiguous.category ? { ambiguousCategory: ambiguous.category } : {}) } : {}) } : undefined;
}
