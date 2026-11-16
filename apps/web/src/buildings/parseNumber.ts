/** Parses a typed decimal ("2,8" or "2.8"); null when it is not a finite number. */
export const parseNumber = (raw: string): number | null => {
  const text = raw.trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return null; // plain decimals only: no 1e3, 0x10, Infinity
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};
