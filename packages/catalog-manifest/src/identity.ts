import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ArtifactSchema, IdSchema, SourceSchema, type CatalogRecord } from './schema';

export const byteCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const sha256 = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
/** Stable object key order and byte ordering, never locale-sensitive. No file I/O. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => byteCompare(a, b))
              .map(([k, x]) => [k, sort(x)]),
          )
        : v;
  return JSON.stringify(sort(value), null, 2) + '\n';
}
export const RegistrySchema = z.strictObject({
  schemaVersion: z.literal(1),
  revision: IdSchema,
  artifact: ArtifactSchema,
  families: z.array(
    z.strictObject({
      source: SourceSchema,
      familyKey: IdSchema,
      originalKey: IdSchema,
      members: z.array(IdSchema).min(1),
      aliases: z.array(IdSchema),
    }),
  ),
});
export type FamilyRegistry = z.infer<typeof RegistrySchema>;
/** Initial assignment is recorded; later adapters consume this frozen registry, not recomputed grouping names. */
export function createAboRegistry(
  families: Record<string, string[]>,
  revision: string,
  artifact: z.infer<typeof ArtifactSchema>,
): FamilyRegistry {
  const keys = new Set<string>();
  const members = new Set<string>();
  const opaque = new Set<string>();
  const result = Object.entries(families)
    .map(([originalKey, values]) => {
      const key = originalKey.normalize('NFC');
      if (!key || Buffer.byteLength(key) > 128 || keys.has(key) || !values.length)
        throw new Error('Invalid/colliding NFC family key');
      keys.add(key);
      for (const id of values) {
        if (members.has(id)) throw new Error('Model belongs to multiple families');
        members.add(id);
      }
      const familyKey = `abo:family:${sha256(key).slice(0, 32)}`;
      if (opaque.has(familyKey)) throw new Error('Opaque registry collision');
      opaque.add(familyKey);
      return {
        source: 'abo' as const,
        familyKey,
        originalKey,
        members: [...values].sort(byteCompare),
        aliases: key === originalKey ? [] : [key],
      };
    })
    .sort((a, b) => byteCompare(a.familyKey, b.familyKey));
  return RegistrySchema.parse({ schemaVersion: 1, revision, artifact, families: result });
}
export function indexRegistry(input: FamilyRegistry): Map<string, string> {
  const registry = RegistrySchema.parse(input);
  const result = new Map<string, string>();
  const families = new Set<string>();
  const keys = new Map<string, string>();
  for (const row of registry.families) {
    if (!new RegExp(`^${row.source}:family:[a-f0-9]{32}$`).test(row.familyKey))
      throw new Error('Invalid family identity');
    if (families.has(row.familyKey)) throw new Error('Duplicate family identity');
    families.add(row.familyKey);
    for (const key of [row.originalKey, ...row.aliases]) {
      if (Buffer.byteLength(key.normalize('NFC')) > 128) throw new Error('Family key too long');
      const id = `${row.source}:${key.normalize('NFC')}`;
      if (keys.has(id) && keys.get(id) !== row.familyKey) throw new Error('Family alias collision');
      keys.set(id, row.familyKey);
    }
    for (const member of row.members) {
      const key = `${row.source}:${member}`;
      if (result.has(key)) throw new Error('Model belongs to multiple families');
      result.set(key, row.familyKey);
    }
  }
  return result;
}
export function planIdentity(record: CatalogRecord) {
  return {
    productKey: record.familyKey,
    modelKey: `${record.source}:model:${record.modelId}`,
    imageKeys: record.images.map((image) => `${record.source}:image:${image.sha256}`),
  };
}
