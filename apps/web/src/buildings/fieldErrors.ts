import { isApiError } from '../api/client';

export interface ValidationSplit {
  /** The API's own message(s) per form field (joined when a field has several), keyed by the form's field name. */
  fields: Record<string, string>;
  /** Messages that name no field of the form. */
  rest: string[];
}

/**
 * A 400 from the global ValidationPipe arrives as `{ code: 'VALIDATION_FAILED', details: string[] }`, each message starting with the
 * property path (`bbNo must be …`, `placement.bx must …`, `property x should not exist`). `map` takes API property paths to form
 * field names; a nested path (`mappings.0.homeLevelId`) belongs to its parent key when the map has one. Null when the error is not
 * that shape, so the caller shows its general error.
 */
export function splitValidation(error: unknown, map: Record<string, string>): ValidationSplit | null {
  if (!isApiError(error) || error.statusCode !== 400 || error.code !== 'VALIDATION_FAILED') return null;
  const messages = Array.isArray(error.details) ? error.details.filter((m): m is string => typeof m === 'string' && m.length > 0) : [];
  if (messages.length === 0) return null;
  const grouped: Record<string, string[]> = {};
  const rest: string[] = [];
  for (const message of messages) {
    const path = message.split(' ', 1)[0]!;
    const key = Object.keys(map).find((k) => path === k || path.startsWith(`${k}.`));
    if (key === undefined) rest.push(message);
    else (grouped[map[key]!] ??= []).push(message);
  }
  return { fields: Object.fromEntries(Object.entries(grouped).map(([field, list]) => [field, list.join('. ')])), rest };
}
