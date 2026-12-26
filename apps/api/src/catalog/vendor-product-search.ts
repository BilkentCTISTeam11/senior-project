import { Prisma } from '../generated/prisma/client';

export interface VendorProductSearch {
  vendorId: string;
  q: string;
  status?: string;
  page: number;
  pageSize: number;
}

/**
 * One vendor's own listings whose name contains every word of `q`, folded on both sides by the database's `tr_fold`
 * (ı/İ and ş/ğ/ü/ö/ç match their plain letters, as in the public search). Raw SQL because Prisma cannot call it.
 */
export function vendorProductSearchSql(s: VendorProductSearch): { ids: Prisma.Sql; count: Prisma.Sql } {
  // NFC first: a pasted decomposed "ş" (s + combining cedilla) would otherwise never match.
  const words = s.q.normalize('NFC').split(/\s+/).filter(Boolean);
  const conditions = [
    Prisma.sql`p.vendor_id = ${s.vendorId}`,
    Prisma.sql`p.deleted_at IS NULL`,
    ...(s.status ? [Prisma.sql`p.status::text = ${s.status}`] : []),
    ...words.map((word) => Prisma.sql`tr_fold(p.name) LIKE tr_fold(${`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}) ESCAPE '\\'`),
  ];
  const where = Prisma.join(conditions, ' AND ');
  return {
    ids: Prisma.sql`SELECT p.id FROM products p WHERE ${where} ORDER BY p.updated_at DESC, p.id LIMIT ${s.pageSize} OFFSET ${(s.page - 1) * s.pageSize}`,
    count: Prisma.sql`SELECT count(*)::int AS total FROM products p WHERE ${where}`,
  };
}
