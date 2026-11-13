import type { TFunction } from 'i18next';

/** Every tool name the chat API can announce in a `tool` SSE event (apps/api/src/ai/chat/*-tools.ts, delegate, visual-search). */
export const CHAT_TOOL_NAMES = [
  'search_products',
  'get_product',
  'compare_products',
  'vendor_locations',
  'get_my_rooms',
  'get_my_design',
  'check_fit',
  'propose_placement',
  'propose_rearrange',
  'propose_replace',
  'propose_wall_finish',
  'propose_opening_product',
  'propose_remove',
  'plan_budget',
  'delegate',
  'draft_inquiry',
  'configure_modular',
  'visual_search',
] as const;

const STATES = ['started', 'done', 'error'] as const;
export type ChatToolState = (typeof STATES)[number];

/** A friendly chip label for a tool; an unknown tool or a missing translation gets the generic step label, never the key. */
export function toolLabel(t: TFunction, name: string): string {
  const fallback = t('assistant.toolFallback', { defaultValue: 'Design step' });
  if (!/^[a-z][a-z0-9_]*$/.test(name)) return fallback;
  return t(`assistant.tools.${name}`, { defaultValue: fallback });
}

/** The status word beside a tool chip ("Working" / "Done" / "No result"); never a raw key. */
export function toolStatusLabel(t: TFunction, state: string): string {
  const known = (STATES as readonly string[]).includes(state) ? state : 'started';
  return t(`assistant.toolStatus.${known}`, { defaultValue: known === 'done' ? 'Done' : known === 'error' ? 'No result' : 'Working' });
}
