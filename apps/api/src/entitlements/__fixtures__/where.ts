/**
 * Test helper: evaluate the subset of a Prisma `where` that the subscription filter uses (AND, OR, NOT, equality, null,
 * gt / gte / lte / not, one nested relation), with SQL's rule that a comparison with NULL is false.
 */
export function matchesWhere(row: object, where: object): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'AND') return (expected as object[]).every((w) => matchesWhere(row, w));
    if (key === 'OR') return (expected as object[]).some((w) => matchesWhere(row, w));
    if (key === 'NOT') return !matchesWhere(row, expected as object);
    const value = (row as Record<string, unknown>)[key];
    if (expected === null || typeof expected !== 'object' || expected instanceof Date) return value === expected;
    const operators = Object.entries(expected as Record<string, unknown>);
    if (!operators.every(([name]) => ['gt', 'gte', 'lte', 'not'].includes(name))) return matchesWhere(value as object, expected);
    return operators.every(([name, operand]) => {
      if (value === null || value === undefined) return false;
      if (name === 'not') return value !== operand;
      const [a, b] = [Number(value), Number(operand)];
      return name === 'gt' ? a > b : name === 'gte' ? a >= b : a <= b;
    });
  });
}
