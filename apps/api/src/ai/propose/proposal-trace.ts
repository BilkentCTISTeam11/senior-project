import { POPULATIONS, type RuleResult } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import type { RelationsParse } from './stages/relations';
import type { AiFeature, AiRequest, AiResult } from '../ai.types';

export interface StageTrace {
  operationId: string; index: number; feature: AiFeature; json: unknown;
  diagnostics?: Pick<RelationsParse, 'trimmed' | 'dropped' | 'repaired'> & {
    warnings: { code: 'SEATING_FACING_DROPPED_WITH_TV'; item: string }[];
  };
}
export interface ProposalTrace {
  operationId: string;
  phase: 'start' | 'hard-check' | 'finish' | 'error' | 'seating';
  mode?: string;
  permissions?: { allowMoveManual: boolean; pins: string[]; fixedIds: string[]; lockedIds: string[] };
  initialScene?: SceneDocument;
  finalScene?: SceneDocument;
  unplaced?: unknown;
  hardCheck?: unknown;
  failure?: string;
  /** AI-29 (env `AI_SEATING_GROUPS`): the seating-group decision, its fallback reason and the generator's candidate costs. */
  seating?: unknown;
  /** AI-31 (env `AI_DESIGN_RULES` not off, observer only): the design rules evaluated on the final layout; set on the 'hard-check' event. */
  rules?: RuleResult[];
  /** AI-32 Phase 1 (env `AI_DESIGN_RULES` not off): the functional quality gate's report of the final layout; set on the 'hard-check' event. */
  quality?: unknown;
  /** AI-33 Phase 2 (env `AI_RELATION_GRAPH=shadow`, observer only): the relation graph shadow (`GraphTrace`); set on the 'hard-check' event. */
  graph?: unknown;
  /**
   * AI-33 Phase 3 (env `AI_GLOBAL_LAYOUT_SCORE` shadow | experimental, observer only): the candidate pool's selection
   * (`LayoutScoreTrace` | `LayoutScoreFailure`, candidate-pool.ts); set on the 'hard-check' event.
   */
  layoutScore?: unknown;
  /**
   * S1.2: the comfortable-fallback records of a targeted move ({ itemId, kind, amount, direction?, overrode: dropped model hints });
   * set on the 'hard-check' event when the compatibility fallback added a movement clause. Observer only.
   */
  intentFallback?: unknown;
  /** S1.3: what the old compatibility fallback would have suggested for an item without a clause (diagnostic only, never applied). */
  suggestedIntent?: unknown;
  /**
   * S1.2.1: schema-valid vs semantically complete of a targeted move ({ schemaValid, complete, missing, recovery? }); set on the
   * 'hard-check' event for a targeted move. Observer only; a request that is not complete returned its scene unchanged.
   */
  semantic?: unknown;
  /** RD-3 (env `AI_STYLE_RANKING` shadow | on): per slot the ranked pick next to the plain price spread (ids and counts only); set on the 'hard-check' event. Observer only. */
  styleRanking?: unknown;
  /** RD-4 (env `AI_ROOM_COMPLETENESS=on`): what the core backfill added and skipped (category slugs and counts only); set on the 'hard-check' event. Observer only. */
  completeness?: unknown;
  /**
   * S1.4 (env `AI_TARGETED_EXECUTOR` shadow | on): `{ mode, eligible, winnerId, legacyId, outcome, ms, ... }` of the targeted executor; set on the
   * 'hard-check' event. Shadow records a comparison only; the result is the legacy path's. Observer only.
   */
  targetedExecutor?: unknown;
}

/** Capture geometry/structured answers, never request messages, reference photos, credentials or display prose.
 * Free-text fields are redacted rather than pretending to reliably recognise every person's name/address.
 */
export function captureSafe(value: unknown): unknown {
  const visit = (v: unknown, key = '', depth = 0, modelJson = false): unknown => {
    if (depth > 40) return '[DEPTH_LIMIT]';
    if (/^(?:summary|title|text|note|unmet|message|description|name|companyName|email|phone|address|rawCategory|label|caption|alt|prompt|brief)$/i.test(key)) return '[REDACTED_TEXT]';
    if (/(?:image|photo|base64|secret|token|password|authorization|apiKey|cookie|attachment)/i.test(key)) return '[REDACTED]';
    if (typeof v === 'string') {
      if (/(?:data:|https?:\/\/|sk-ant-|Bearer\s|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\+\d[\d ()-]{8,})/i.test(v)) return '[REDACTED]';
      // Invalid model outputs can contain unknown prose fields. Keep only structural fields/aliases in raw JSON.
      if (modelJson && !/^(?:.*Ids?|item|under|facing|above|onSurface|onWindow|category|categorySlug|kind|type|anchor|roomType|style|tone|warmth|accents|colours|surfaceTarget|lighting|choice|variant|reason|side|zone|predicate|priority|target|action|confidence)$/i.test(key)) return '[REDACTED_TEXT]';
      return v;
    }
    if (v === null || typeof v === 'number' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.map((item) => visit(item, key, depth + 1, modelJson));
    if (typeof v === 'object' && ('type' in v && ['image', 'base64'].includes(String(v.type)) || Object.entries(v).some(([k, item]) => /^(mediaType|media_type|mimeType)$/.test(k) && String(item).startsWith('image/')))) return '[REDACTED_IMAGE]';
    if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, visit(item, k, depth + 1, modelJson || k === 'json')]));
    return null;
  };
  return visit(value);
}

/** Observers receive detached data; a broken/mutating observer cannot change parsing or a proposal. */
export function notifyTrace<T>(observer: ((event: T) => void) | undefined, event: T): void {
  if (!observer) return;
  try { observer(structuredClone(event)); } catch { /* measurement never fails a proposal */ }
}

export function tracedAi(
  ai: { generate<T>(request: AiRequest<T>): Promise<AiResult<T>> },
  observer: ((event: StageTrace) => void) | undefined,
): typeof ai {
  if (!observer) return ai;
  let index = 0;
  return { generate: <T>(request: AiRequest<T>) => ai.generate({ ...request, parse: (json) => {
    const event: StageTrace = { operationId: request.operationId, index: ++index, feature: request.feature, json: structuredClone(json) };
    try {
      const parsed = request.parse(json);
      if ((request.feature === 'relations' || request.feature === 'layout-repair') && parsed && typeof parsed === 'object' && 'trimmed' in parsed && 'dropped' in parsed) {
        const result = parsed as unknown as RelationsParse;
        const warnings: NonNullable<StageTrace['diagnostics']>['warnings'] = [];
        // Read only the structural trusted rows already sent to A5. No extra model call or placement fallback.
        try {
          const block = request.messages[0]?.content[0];
          const data = block?.type === 'text' ? JSON.parse(block.text) : {};
          const rows = [...(data.items ?? []), ...(data.fixed ?? []), ...(data.part?.others ?? [])] as { alias?: string; category?: string }[];
          // B2 kept (not a registry population): the trace warns on a TV unit only (POPULATIONS.tvAny would add a bare televizyon).
          const tv = rows.some(r => r.category === 'tv-unitesi');
          if (tv) for (const trim of result.trimmed) {
            if (trim.fields.includes('facing') && rows.some(r => r.alias === trim.item && POPULATIONS.livingSeat4.includes(r.category ?? ''))
              && !warnings.some(w => w.item === trim.item)) warnings.push({ code: 'SEATING_FACING_DROPPED_WITH_TV', item: trim.item });
          }
        } catch { /* missing metadata cannot affect placement or parsing */ }
        event.diagnostics = { trimmed: result.trimmed, dropped: result.dropped, ...(result.repaired ? { repaired: result.repaired } : {}), warnings };
      }
      notifyTrace(observer, event);
      return parsed;
    } catch (error) {
      notifyTrace(observer, event); // Failed attempts still retain their raw structural response.
      throw error;
    }
  } }) };
}
