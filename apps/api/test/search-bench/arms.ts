import type { ChatTools } from '../../src/ai/chat/tools';
import type { ArmResult, BenchQuery } from './metrics';
export const SEARCH_ARM_IDS = ['fts', 'fts-rewrite'] as const;
export interface SearchArm { id: string; search(q: BenchQuery): Promise<ArmResult> }
/** The production envelope currently uses literal \\n; also accept actual newlines. */
export function parseContent(content: string): { total?: number; widenedSearch?: string[]; error?: string } {
  const match = /^<UNTRUSTED_DATA>(?:\\n|\n)([\s\S]*?)(?:\\n|\n)<\/UNTRUSTED_DATA>$/.exec(content);
  if (!match) throw new Error('Invalid tool data envelope');
  return JSON.parse(match[1]!);
}
export function createArms(tools: Pick<ChatTools, 'execute'>): SearchArm[] {
  return SEARCH_ARM_IDS.map((id) => ({ id, async search(q) {
    try {
      const result = await tools.execute('search_products', id === 'fts-rewrite' ? { ...q.input, query: q.rewrite } : q.input);
      const data = parseContent(result.content);
      if (result.is_error) return { ids: [], total: 0, widened: [], error: data.error ?? 'TOOL_ERROR' };
      return { ids: (result.products ?? []).map((p) => p.id), total: data.total ?? 0, widened: data.widenedSearch ?? [] };
    } catch (error) { return { ids: [], total: 0, widened: [], error: error instanceof Error ? error.message : 'SEARCH_FAILED' }; }
  } }));
}
