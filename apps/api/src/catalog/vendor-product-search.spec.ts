import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { STRICT_VALIDATION_OPTIONS } from '../common/validation-options';
import { VendorProductQueryDto } from './dto/vendor-product.dto';
import { vendorProductSearchSql } from './vendor-product-search';

const search = (over: Partial<Parameters<typeof vendorProductSearchSql>[0]> = {}) =>
  vendorProductSearchSql({ vendorId: 'v1', q: 'koltuk', page: 1, pageSize: 30, ...over });

describe('vendor product search SQL', () => {
  it('asks only for this vendor\'s live rows, in both the page and the count', () => {
    for (const sql of Object.values(search())) {
      expect(sql.sql).toContain('p.vendor_id = ? AND p.deleted_at IS NULL');
      expect(sql.values[0]).toBe('v1');
    }
  });

  it('wants every word, folded on both sides by tr_fold', () => {
    const { count } = search({ q: '  Kırmızı   koltuk ' });
    expect(count.sql.match(/tr_fold\(p\.name\) LIKE tr_fold\(\?\)/g)).toHaveLength(2);
    expect(count.values).toEqual(['v1', '%Kırmızı%', '%koltuk%']);
  });

  it('takes LIKE wildcards literally and composes decomposed letters', () => {
    expect(search({ q: '100%_\\' }).count.values[1]).toBe('%100\\%\\_\\\\%');
    expect(search({ q: 's\u0327ık' }).count.values[1]).toBe('%şık%');
  });

  it('keeps the status chip and pages the matches', () => {
    const { ids, count } = search({ status: 'ACTIVE', page: 3, pageSize: 10 });
    expect(count.values).toEqual(['v1', 'ACTIVE', '%koltuk%']);
    expect(ids.values.slice(-2)).toEqual([10, 20]);
  });
});

describe('vendor product query q', () => {
  const pipe = new ValidationPipe(STRICT_VALIDATION_OPTIONS);
  const parse = (query: Record<string, unknown>) => pipe.transform(query, { type: 'query', metatype: VendorProductQueryDto });

  it('is trimmed; blank means no filter', async () => {
    expect((await parse({ q: '  masa  ' })).q).toBe('masa');
    expect((await parse({ q: '   ' })).q).toBe('');
  });

  it('is at most 120 characters', async () => {
    await expect(parse({ q: 'a'.repeat(121) })).rejects.toThrow();
  });
});
