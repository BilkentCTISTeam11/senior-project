import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  aboStatus,
  assertSafeMetadata,
  assertSafeSourceUrl,
  FileToken,
  manifestRows,
  unsafeLocalText,
} from './descriptor-input.js';

describe('observed ABO processed status vocabulary', () => {
  it.each([
    ['ok', undefined, 'ok'],
    [
      'error',
      'Could not simplify asset to 25000 triangles without losing topology',
      'budget_failed',
    ],
    [
      'error',
      'Could not simplify asset to 50000 triangles without losing topology',
      'budget_failed',
    ],
    ['error', 'Could not simplify asset to 25000 triangles', 'unknown'],
    ['error', 'primary 5295000 bytes > budget', 'budget_failed'],
    ['error', 'Could not read model', 'unknown'],
    ['error', 'Could not simplify asset to 123 triangles', 'unknown'],
    ['error', 'private failure: primary 5295000 bytes > budget', 'unknown'],
    ['error', undefined, 'unknown'],
    ['review', undefined, 'unknown'],
    ['unknown', 'primary 5295000 bytes > budget', 'unknown'],
  ])('%s / %s becomes %s', (status, error, expected) => {
    expect(aboStatus(status!, error)).toBe(expected);
  });
});

describe('explicit JSONL manifest parsing', () => {
  const row = z
    .object({ name: FileToken, triangles: z.number().int().nonnegative() })
    .passthrough();
  const read = (text: string) => manifestRows(Buffer.from(text), row, (value) => value.name);

  it('sorts byte-exact identities and collapses identical duplicates, including reordered keys', () => {
    const text =
      '\r\n{"name":"z","triangles":12}\r\n{"name":"a","triangles":10}\n{"triangles":10,"name":"a"}\n';
    expect(read(text).map((value) => value.name)).toEqual(['a', 'z']);
  });

  it('rejects conflicting duplicates in all fields and invalid JSON without leaking input', () => {
    expect(() => read('{"name":"a","triangles":1}\n{"name":"a","triangles":2}')).toThrow(
      'conflicting_manifest_duplicate',
    );
    expect(() =>
      read('{"name":"a","triangles":1,"extra":1}\n{"name":"a","triangles":1,"extra":2}'),
    ).toThrow('conflicting_manifest_duplicate');
    expect(() => read('{"private":"/absolute/secret"')).toThrow(/^invalid_json$/);
  });

  it.each([
    '../asset',
    '/asset',
    'https://example.test/a',
    'a/b',
    'a\\b',
    '..',
    '.',
    'a\u0000b',
    'a#b',
  ])('rejects unsafe file token %s', (name) => {
    expect(FileToken.safeParse(name).success).toBe(false);
  });

  it('accepts only portable single-component tokens (S5)', () => {
    for (const name of ['B072ZLCB3M', 'washer-front-white', 'B072ZLCB3M-1.jpg', 'a_b.c'])
      expect(FileToken.parse(name)).toBe(name);
    for (const name of ['sandalye-ş', 'é', '-lead', '.hidden', 'a b', 'a+b', 'x'.repeat(257)])
      expect(FileToken.safeParse(name).success).toBe(false);
  });

  it('screens host-local path forms with one helper and checks remote source URLs (S6)', () => {
    for (const text of ['/abs', 'see ~/seed', 'C:\\x', 'c:/x', 'FILE:/x', 'a\\b', 'x (/tmp)'])
      expect(unsafeLocalText(text)).toBe(true);
    for (const text of ['doors/windows', 'front +Z (glTF)', 'https://example.test/a.jpg'])
      expect(unsafeLocalText(text)).toBe(false);
    expect(() => assertSafeMetadata({ nested: ['ok', { key: '/private' }] })).toThrow(
      'unsafe_source_metadata',
    );
    expect(() =>
      assertSafeSourceUrl('https://open-images-dataset.s3.amazonaws.com/a.jpg'),
    ).not.toThrow();
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.test/a.jpg',
      'http://localhost/a.jpg',
      'https://printer.local/a.jpg',
      'http://127.0.0.1/a.jpg',
      'http://[::1]/a.jpg',
      'https://user:pw@example.test/a.jpg',
      'not a url',
    ])
      expect(() => assertSafeSourceUrl(url)).toThrow('unsafe_source_metadata');
  });
});
