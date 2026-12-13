import { describe, expect, it } from 'vitest';
import { trFold, trFoldContains } from './tr-fold';

describe('trFold (Turkish case folding for search)', () => {
  it('folds upper-case Turkish letters to the same form as the lower-case spelling', () => {
    expect(trFold('ÇINAR')).toBe(trFold('Çınar'));
    expect(trFold('IĞDIR')).toBe(trFold('Iğdır'));
    expect(trFold('İZMİR')).toBe(trFold('İzmir'));
    expect(trFold('ŞÜKRÜ ÖZ')).toBe('şükrü öz');
  });

  it('escapes LIKE wildcards in the needle', () => {
    expect(trFoldContains('a%b_c\\')).toBe('%a\\%b\\_c\\\\%');
  });
});
