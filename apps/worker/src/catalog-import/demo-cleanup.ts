/**
 * CV2-05b-3 owner runbook helper (decision 2026-10-28): removes the objects of the ad-hoc demo products from the LOCAL
 * bucket before the real import. Irreversible, so it is deliberately narrow:
 *  - local profiles only, through the same store guard as the importer (loopback endpoint, profile bucket);
 *  - the ids come from a file (the ids saved from the database before the delete), each a canonical lower-case uuid,
 *    exactly the expected number of distinct ids;
 *  - it lists `products/<id>/` per id and refuses the WHOLE run, before the first delete, when any listed key is not
 *    `products/<that id>/(assets|images)/<file>`, or the object count is outside the expected window;
 *  - dry run by default; a real run needs `yes` and the exact object count seen in the dry run;
 *  - afterwards every prefix is listed again and must be empty.
 * The legacy products' keys are `products/<slug>/...` (not a uuid) and can never match an id prefix.
 */
import { DeleteObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { ObjectStore } from './target.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export interface DemoCleanupOptions {
  expectIds?: number;
  minObjects?: number;
  maxObjects?: number;
  yes: boolean;
  /** Required with `yes`: the object count the dry run printed. */
  expectObjects?: number;
}
export function parseIds(text: string, expect: number): string[] {
  const ids = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (ids.length !== expect || new Set(ids).size !== ids.length || ids.some((i) => !UUID.test(i)))
    throw new Error('cleanup_ids_invalid');
  return ids;
}
async function listPrefix(store: ObjectStore, id: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const page = await store.client.send(
      new ListObjectsV2Command({
        Bucket: store.bucket,
        Prefix: `products/${id}/`,
        ContinuationToken: token,
      }),
    );
    for (const o of page.Contents ?? []) keys.push(o.Key!);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return keys.sort();
}
export async function demoCleanup(
  store: ObjectStore,
  idsText: string,
  options: DemoCleanupOptions,
) {
  const ids = parseIds(idsText, options.expectIds ?? 267);
  const keys: string[] = [];
  for (const id of ids) {
    const shape = new RegExp(`^products/${id}/(assets|images)/[A-Za-z0-9._-]+$`);
    for (const key of await listPrefix(store, id)) {
      if (!shape.test(key)) throw new Error('cleanup_key_mismatch');
      keys.push(key);
    }
  }
  const min = options.minObjects ?? 900;
  const max = options.maxObjects ?? 1200;
  if (keys.length < min || keys.length > max) throw new Error('cleanup_count_unexpected');
  if (!options.yes) return { dryRun: true, ids: ids.length, objects: keys.length, deleted: 0 };
  if (options.expectObjects !== keys.length) throw new Error('cleanup_count_unexpected');
  for (const key of keys)
    await store.client.send(new DeleteObjectCommand({ Bucket: store.bucket, Key: key }));
  for (const id of ids)
    if ((await listPrefix(store, id)).length) throw new Error('cleanup_leftover');
  return { dryRun: false, ids: ids.length, objects: keys.length, deleted: keys.length };
}
