import { beforeEach, expect, it } from 'vitest';
import {
  catalogEntryKey,
  catalogQueryKey,
  readCatalogNav,
  readCatalogScroll,
  resetCatalogMemory,
  writeCatalogNav,
  writeCatalogScroll,
} from './catalogMemory';

beforeEach(() => resetCatalogMemory());

it('keys navigation per entry point: rail branch in add mode, anchor and branch in replace mode (60-D)', () => {
  expect(catalogEntryKey('add', undefined, undefined)).toBe('add:*');
  expect(catalogEntryKey('add', 'lighting', 'WALL')).toBe('add:lighting');
  expect(catalogEntryKey('replace', undefined, 'WALL')).toBe('replace-all:WALL:*');
  expect(catalogEntryKey('replace', 'seating', 'FLOOR')).toBe('replace-all:FLOOR:seating');
});

it('keys scroll memory per exact query, independent of undefined fields', () => {
  expect(catalogQueryKey({ q: undefined, category: 'decor', pageSize: 40 })).toBe(catalogQueryKey({ category: 'decor', pageSize: 40 }));
  expect(catalogQueryKey({ category: 'decor', mountable: true })).not.toBe(catalogQueryKey({ category: 'decor' }));
});

it('stores and resets both maps', () => {
  writeCatalogNav('add:*', { slug: 'decor', q: 'vazo', mountableOnly: true });
  writeCatalogScroll('k', { anchorId: 'p', offset: -4, scrollTop: 300, pages: 2 });
  expect(readCatalogNav('add:*')).toEqual({ slug: 'decor', q: 'vazo', mountableOnly: true });
  expect(readCatalogScroll('k')?.pages).toBe(2);
  resetCatalogMemory();
  expect(readCatalogNav('add:*')).toBeUndefined();
  expect(readCatalogScroll('k')).toBeUndefined();
});
