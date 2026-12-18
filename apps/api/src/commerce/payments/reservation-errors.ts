const stockError = /commerce_(?:product_stock_reserved|variant_stock_reserved|reserved_stock_delete)|^Commerce inventory is reserved$/;

/** Match only the named stock constraints, including the wrapped Postgres driver errors. */
export function isCommerceReservationConflict(error: unknown) {
  const queue: unknown[] = [error];
  const seen = new Set<object>();
  while (queue.length && seen.size < 12) {
    const next = queue.shift();
    if (typeof next !== 'object' || !next || seen.has(next)) continue;
    seen.add(next);
    const node = next as Record<string, unknown>;
    if ([node.message, node.originalMessage, node.constraint].some((value) => typeof value === 'string' && stockError.test(value))) {
      return true;
    }
    queue.push(node.meta, node.cause, node.driverAdapterError, node.originalError);
  }
  return false;
}
