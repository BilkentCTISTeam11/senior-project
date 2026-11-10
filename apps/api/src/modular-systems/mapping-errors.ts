/**
 * MOD-1b: the database refusals of the modular mapping triggers, found in a Prisma / driver-adapter error graph (the
 * same walk as `familyConstraintViolation`). Trigger messages start with their constraint name, so a refusal is found
 * by its `constraint` field or by that prefix; nothing else is matched, and callers never echo SQL text.
 */
const MAPPING_CONSTRAINT = /^modular_mapping_[a-z_]+$/;
const MAPPING_PREFIX = /\b(modular_mapping_[a-z_]+):/;
const PARTIAL_UNIQUE = /\b(modular_system_products_(?:product|variant)_uniq)\b/;

function nodesOf(error: unknown): Record<string, unknown>[] {
  const seen = new Set<object>();
  const queue: unknown[] = [error];
  const out: Record<string, unknown>[] = [];
  while (queue.length > 0 && seen.size < 12) {
    const node = queue.shift();
    if (typeof node !== 'object' || node === null || seen.has(node)) continue;
    seen.add(node);
    const e = node as Record<string, unknown>;
    out.push(e);
    const meta = e.meta;
    queue.push(e.cause, e.driverAdapterError, e.originalError, typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).driverAdapterError : undefined);
  }
  return out;
}

const textsOf = (e: Record<string, unknown>): string[] =>
  [e.originalMessage, e.message, e.meta && typeof e.meta === 'object' ? JSON.stringify(e.meta) : undefined].filter((t): t is string => typeof t === 'string');

/** The `modular_mapping_*` trigger constraint an error names, or null. */
export function modularMappingViolation(error: unknown): string | null {
  for (const e of nodesOf(error)) {
    if (typeof e.constraint === 'string' && MAPPING_CONSTRAINT.test(e.constraint)) return e.constraint;
    for (const text of textsOf(e)) {
      const hit = MAPPING_PREFIX.exec(text);
      if (hit) return hit[1]!;
    }
  }
  return null;
}

/** One of the two partial uniques of `modular_system_products`, or null. */
export function modularPartialUniqueViolation(error: unknown): string | null {
  for (const e of nodesOf(error)) {
    if (typeof e.constraint === 'string' && PARTIAL_UNIQUE.test(e.constraint)) return e.constraint;
    for (const text of textsOf(e)) {
      const hit = PARTIAL_UNIQUE.exec(text);
      if (hit) return hit[1]!;
    }
  }
  return null;
}

/** A Postgres deadlock (40P01) anywhere in the error graph. */
export function isDeadlock(error: unknown): boolean {
  return nodesOf(error).some(
    (e) => e.code === '40P01' || e.originalCode === '40P01' || textsOf(e).some((t) => /deadlock detected|\b40P01\b/.test(t)),
  );
}
