import type { SceneDocument } from '@keyif/scene-schema';
import type { AiFeature, AiRequest, AiResult } from '../ai.types';

export interface StageTrace { operationId: string; index: number; feature: AiFeature; json: unknown }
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
    notifyTrace(observer, { operationId: request.operationId, index: ++index, feature: request.feature, json });
    return request.parse(json);
  } }) };
}
