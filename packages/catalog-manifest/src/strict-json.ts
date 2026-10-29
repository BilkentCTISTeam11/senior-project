/**
 * CV2-05a5 S5/S8: JSON parsing that rejects duplicate object keys (A's parser does; `JSON.parse`
 * silently keeps the last) and bounds nesting depth before any value is used.
 */
export const MAX_JSON_DEPTH = 64;

/** Nesting depth of a parsed value (scalars 0, `{}`/`[]` 1). */
export function jsonDepth(value: unknown): number {
  let max = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [item, depth] = stack.pop()!;
    if (item && typeof item === 'object') {
      max = Math.max(max, depth + 1);
      for (const child of Object.values(item)) stack.push([child, depth + 1]);
    }
  }
  return max;
}

/**
 * Parses one JSON text; `invalid_json`, `duplicate_json_key` (compared after escape decoding) or
 * `json_too_deep` on failure. The key scan runs only on text `JSON.parse` already accepted.
 */
export function parseStrictJson(text: string, maxDepth = MAX_JSON_DEPTH): unknown {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('invalid_json');
  }
  const stack: (Set<string> | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      let k = j + 1;
      while (k < text.length && /\s/.test(text[k]!)) k++;
      const keys = stack[stack.length - 1];
      if (text[k] === ':' && keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (keys.has(key)) throw new Error('duplicate_json_key');
        keys.add(key);
      }
      i = j;
    } else if (c === '{' || c === '[') {
      stack.push(c === '{' ? new Set() : null);
      if (stack.length > maxDepth) throw new Error('json_too_deep');
    } else if (c === '}' || c === ']') stack.pop();
  }
  return value;
}
