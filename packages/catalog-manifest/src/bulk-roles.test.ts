import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BULK_ROLES_SHA256, CategoryRolesSchema } from './index';
import { SEED_IMPORT_PINS } from './seed-import';

const dataFile = (name: string) => readFileSync(resolve(__dirname, '../data', name));
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// CV2-05f3a: the widened role table of the bulk run is committed next to, never instead of, the frozen repository table.
describe('CV2-05f3a committed bulk role table', () => {
  it('is byte-pinned and parses with the strict role schema', () => {
    expect(BULK_ROLES_SHA256).toBe(
      '4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54',
    );
    const raw = dataFile('category-roles-bulk-r1.json');
    expect(sha256(raw)).toBe(BULK_ROLES_SHA256);
    const roles = CategoryRolesSchema.parse(JSON.parse(raw.toString('utf8')));
    expect(Object.keys(roles)).toHaveLength(97);
    expect(roles['klima']!.mounts).toEqual(['wall', 'floor']);
    expect(roles['vazo-obje']!.mounts).toEqual(['surface', 'floor', 'wall']);
  });

  it('leaves the frozen repository table and the seed pins untouched', () => {
    expect(sha256(dataFile('category-roles.json'))).toBe(SEED_IMPORT_PINS.categoryRolesSha256);
    expect(SEED_IMPORT_PINS.categoryRolesSha256).toBe(
      '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9',
    );
    expect(BULK_ROLES_SHA256).not.toBe(SEED_IMPORT_PINS.categoryRolesSha256);
  });
});
