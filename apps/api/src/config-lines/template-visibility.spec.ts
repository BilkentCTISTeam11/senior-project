import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseRevisionPairs } from './config-lines.controller';
import { placeable, type PlaceableRow } from './template-visibility';

/** CV3-01b §3.3 allow-list and the §5 revisions query parser (01b-2 reviews S2, S7, S8). */
const row = (vendor: PlaceableRow['vendor'], lineStatus?: string, extra: Partial<PlaceableRow> = {}): PlaceableRow => ({
  status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor,
  configTemplate: lineStatus ? { line: { status: lineStatus } } : null, ...extra,
});
const platform = { status: 'SUSPENDED', platform: { vendorId: 'p' } };
const approved = { status: 'APPROVED', platform: null };

describe('placeable (§3.3)', () => {
  it.each([
    ['platform owner, ACTIVE line', row(platform, 'ACTIVE'), true],
    ['platform owner, HIDDEN line', row(platform, 'HIDDEN'), false],
    ['platform owner, DRAFT line', row(platform, 'DRAFT'), false],
    ['platform owner, not a template', row(platform), false],
    ['approved vendor, ACTIVE line', row(approved, 'ACTIVE'), true],
    // Review S7: a vendor-owned line that is not ACTIVE is never placeable, whatever the owner's status.
    ['approved vendor, HIDDEN line', row(approved, 'HIDDEN'), false],
    ['approved vendor, DRAFT line', row(approved, 'DRAFT'), false],
    ['approved vendor, ordinary product', row(approved), true],
    ['suspended ordinary vendor', row({ status: 'SUSPENDED', platform: null }), false],
    ['platform owner, ACTIVE line, taken down', row(platform, 'ACTIVE', { takenDownAt: new Date() }), false],
    ['platform owner, ACTIVE line, INACTIVE product', row(platform, 'ACTIVE', { status: 'INACTIVE' }), false],
  ])('%s', (_label, p, expected) => {
    expect(placeable(p)).toBe(expected);
  });
});

describe('parseRevisionPairs (§5)', () => {
  const id = '01900000-0000-7000-8000-000000000001';
  const code = (raw: unknown) => {
    try {
      parseRevisionPairs(raw);
      return 'OK';
    } catch (e) {
      return e instanceof BadRequestException ? (e.getResponse() as { code: string }).code : String(e);
    }
  };
  it('parses, lower-cases and deduplicates pairs; missing or empty is none', () => {
    expect(parseRevisionPairs(`${id}:1, ${id.toUpperCase()}:1,${id}:999999999`)).toEqual([{ productId: id, rev: 1 }, { productId: id, rev: 999999999 }]);
    expect(parseRevisionPairs(undefined)).toEqual([]);
    expect(parseRevisionPairs('')).toEqual([]);
  });
  it('a repeated or non-string parameter is 400 PAIRS_INVALID, never a TypeError (review S2)', () => {
    expect(code([`${id}:1`, `${id}:1`])).toBe('PAIRS_INVALID');
    expect(code({ a: '1' })).toBe('PAIRS_INVALID');
    expect(code(`${id}:0`)).toBe('PAIRS_INVALID');
    expect(code(`${id}:1000000000`)).toBe('PAIRS_INVALID');
    expect(code(Array.from({ length: 101 }, (_, i) => `${id}:${i + 1}`).join(','))).toBe('PAIRS_INVALID');
  });
});
