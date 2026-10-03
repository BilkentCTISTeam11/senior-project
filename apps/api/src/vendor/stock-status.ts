export type StockStatus = 'UNTRACKED' | 'OUT' | 'CRITICAL' | 'LIMIT' | 'OK';

/** V14 badge rules: 0 = Tükendi, below the minimum = Kritik, exactly at it = Sınırda, above = Normal. */
export function stockStatus(stock: number | null, minStock: number | null): StockStatus {
  if (stock === null) return 'UNTRACKED';
  if (stock === 0) return 'OUT';
  if (minStock === null) return 'OK';
  if (stock < minStock) return 'CRITICAL';
  if (stock === minStock) return 'LIMIT';
  return 'OK';
}
