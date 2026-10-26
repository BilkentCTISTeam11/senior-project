type RawReviver = (this: object, key: string, value: unknown) => unknown;

// JSON.parse's reviver sees only the last occurrence of a key. Visit entries from
// the raw text before assigning them so a reviver can detect every occurrence.
export function parseRawJson(raw: string, reviver: RawReviver): unknown {
  JSON.parse(raw); // Validate JSON syntax before walking its tokens.
  const tokens = raw.match(/"(?:\\.|[^"\\])*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}[\]:,]/g)!;
  let at = 0;
  const take = () => tokens[at++]!;
  function value(): unknown {
    const token = take();
    if (token === '{') {
      const holder: Record<string, unknown> = Object.create(null);
      while (tokens[at] !== '}') {
        const key = JSON.parse(take()) as string;
        take(); // colon
        holder[key] = reviver.call(holder, key, value());
        if (tokens[at] !== ',') break;
        take();
      }
      take(); // closing brace
      return holder;
    }
    if (token === '[') {
      const holder: unknown[] = [];
      while (tokens[at] !== ']') {
        holder.push(reviver.call(holder, String(holder.length), value()));
        if (tokens[at] !== ',') break;
        take();
      }
      take(); // closing bracket
      return holder;
    }
    return JSON.parse(token);
  }
  return reviver.call({}, '', value());
}

export function parseWithoutDuplicateKeys(raw: string) {
  const seen = new WeakMap<object, Set<string>>();
  return parseRawJson(raw, function (key, value) {
    const keys = seen.get(this) ?? new Set<string>();
    if (keys.has(key)) throw new SyntaxError(`Duplicate JSON key: ${key}`);
    keys.add(key);
    seen.set(this, keys);
    return value;
  });
}
