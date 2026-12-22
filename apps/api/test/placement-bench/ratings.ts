import { readFileSync } from 'node:fs';

/**
 * AI-31 section 8: the ratings file written by the sketch sheet and read by arms*.ts.
 *
 *   { version, runId, ratings: { [sceneId]: 'direct-use' | 'small-fix' | 'unusable' },
 *     reasons?: { [sceneId]: { text: string; ruleIds?: string[] } } }
 *
 * `reasons` is an optional sibling map. `ratings` and its readers (arms*.ts read `ratings.ratings ?? ratings`) are unchanged.
 * A reason with no rule id is a candidate for AI-31-rule-candidates.md (see `reasonsWithoutRule`).
 */
export interface RatingReason { text: string; ruleIds?: string[] }
export interface RatingsFile { version?: number; runId?: string; ratings: Record<string, string>; reasons?: Record<string, RatingReason> }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Tolerant reader: accepts the legacy flat map, a file without `reasons`, and drops malformed reason entries instead of throwing. */
export function parseRatings(raw: unknown): { ratings: Record<string, string>; reasons: Record<string, RatingReason> } {
  const file = isRecord(raw) ? raw : {};
  const source = isRecord(file.ratings) ? file.ratings : file;
  const ratings: Record<string, string> = {};
  for (const [id, value] of Object.entries(source)) if (typeof value === 'string' && !['version', 'runId'].includes(id)) ratings[id] = value;
  const reasons: Record<string, RatingReason> = {};
  if (isRecord(file.reasons)) {
    for (const [id, value] of Object.entries(file.reasons)) {
      if (!isRecord(value) || typeof value.text !== 'string' || !value.text.trim()) continue;
      const ruleIds = Array.isArray(value.ruleIds) ? value.ruleIds.filter((r): r is string => typeof r === 'string' && r.trim() !== '').map((r) => r.trim()) : [];
      reasons[id] = { text: value.text.trim(), ...(ruleIds.length ? { ruleIds } : {}) };
    }
  }
  return { ratings, reasons };
}
export function readRatings(path: string): ReturnType<typeof parseRatings> {
  return parseRatings(JSON.parse(readFileSync(path, 'utf8')));
}
/** Scene ids whose reason names no rule: the input for AI-31-rule-candidates.md. */
export const reasonsWithoutRule = (reasons: Record<string, RatingReason>): string[] => Object.entries(reasons).filter(([, r]) => !r.ruleIds?.length).map(([id]) => id);
