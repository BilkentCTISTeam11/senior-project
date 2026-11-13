import { ZodError } from 'zod';
import { DROP_CODES, RELATION_KEYS, RelationsUnusableError } from './propose/stages/relations';

/**
 * Privacy-safe description of why a model answer failed our parse. It carries ONLY schema-side facts: the issue path (array indices
 * as `*`, any non-identifier key as `?`), the zod issue code and, for a bound, its kind. Never a received value, an enum option,
 * a zod message, the model text, the prompt or user input.
 */

/** The fixed messages our own stage parsers throw (selection and relations). Anything else is reported as `custom`. */
export const PARSE_FAILURE_MESSAGES: ReadonlySet<string> = new Set([
  // stages/selection.ts
  'slot set mismatch', 'unknown or duplicate slot', 'alias outside the slot list', 'variant outside the candidate',
  // stages/relations.ts
  'unknown item alias', 'unknown reference alias', 'unknown opening alias', 'unknown zone', 'unknown wall', 'relations unusable',
]);

/**
 * OC-04 04b: a schema-less (plain-JSON) capture answer held no readable JSON object (`jsonOf` returned null). Value-free like the
 * rest of this closed list: it says only that no object was found, never what the text was.
 */
export const NO_JSON_OBJECT_ISSUE = '$:no_json_object';

/** At most this many issues are reported for one failure (the rest are counted as `+N`). */
export const MAX_REPORTED_ISSUES = 12;

const SAFE_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

function pathOf(path: readonly PropertyKey[]): string {
  if (path.length === 0) return '$';
  return path.map((key) => (typeof key === 'number' ? '*' : typeof key === 'string' && SAFE_KEY.test(key) ? key : '?')).join('.');
}

function describeIssue(issue: ZodError['issues'][number]): string {
  const base = `${pathOf(issue.path)}:${issue.code}`;
  if (issue.code === 'too_big' || issue.code === 'too_small') {
    // `origin` is the schema kind of the bound (array, string, number, ...): a closed zod enum, never data.
    const origin = typeof issue.origin === 'string' && SAFE_KEY.test(issue.origin) ? issue.origin : '?';
    return `${base}:${origin}`;
  }
  return base;
}

const capped = (all: string[]): string[] =>
  all.length > MAX_REPORTED_ISSUES ? [...all.slice(0, MAX_REPORTED_ISSUES), `+${all.length - MAX_REPORTED_ISSUES}`] : all;

/** The closed vocabulary of `RelationsUnusableError.codes`, checked again here so nothing else can reach a log. */
const RELATION_CODE = new RegExp(`^(trim:(${RELATION_KEYS.join('|')}):(${DROP_CODES.join('|')})|trim:\\?:SHAPE|drop:(${DROP_CODES.join('|')})|forgotten)$`);

/**
 * Compact, de-duplicated issue list for a parse failure (`$:json_syntax`, `$:message:<fixed>`, `$:custom` or zod issues). An unusable
 * relations answer adds what the parser discarded as `$:relations:<code>` (AI-07 E10c).
 */
export function parseFailureIssues(error: unknown): string[] {
  if (error instanceof ZodError) return capped([...new Set(error.issues.map(describeIssue))]);
  // JSON.parse messages can quote the model text, so only the kind is kept.
  if (error instanceof SyntaxError) return ['$:json_syntax'];
  if (error instanceof RelationsUnusableError && error.message === 'relations unusable') {
    const codes = [...new Set(error.codes.map((c) => (RELATION_CODE.test(c) ? c : '?')))];
    return capped([`$:message:${error.message}`, ...codes.map((c) => `$:relations:${c}`)]);
  }
  if (error instanceof Error && PARSE_FAILURE_MESSAGES.has(error.message)) return [`$:message:${error.message}`];
  return ['$:custom'];
}
