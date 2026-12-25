import { FileBucket, Prisma } from '../generated/prisma/client';
import { findUnreferenced, PRIVATE_VENDOR_FILE, referencedVendorFileKeys } from '../storage/vendor-files';

/**
 * Files that still have to go (docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md). This list alone decides what may be recorded and deleted.
 * WHOEVER ADDS A COLUMN OR A JSON FIELD THAT NAMES SUCH A FILE EXTENDS `isNamed` IN THE SAME PR, with a fixture of its own in
 * test/pending-file-deletions.e2e.ts, also when the entry exists already: the test there only notices an entry that has none at all.
 * Another kind of file needs one entry here and its fixtures, and no migration.
 */
export type FileKind = {
  bucket: FileBucket;
  /** Does a row still name this key, or a key in this folder? Literal comparisons only, never LIKE: a key may hold `_`. */
  isNamed(tx: Prisma.TransactionClient, target: string): Promise<boolean>;
} & ({ folder: RegExp; file?: RegExp } | { folder?: RegExp; file: RegExp }); // anchored at both ends; only a folder target is ever listed

export const FILE_KINDS: readonly FileKind[] = [
  {
    // PRO-V1-5, PRO-V1-8, PRO-V1-7b and PRO-V1-24: a project's folder (`presentationPrefix`) with its presentation files, product photos, renders
    // and the pictures of its moodboard.
    bucket: FileBucket.PUBLIC,
    folder: /^presentations\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]{22}\/$/,
    file: /^presentations\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]{22}\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.(webp|svg)$/,
    async isNamed(tx, target) {
      // A snapshot stores full addresses, so the key is looked for anywhere in its text.
      const rows = await tx.$queryRaw<{ named: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM external_products WHERE starts_with(photo_key, ${target}))
            OR EXISTS (SELECT 1 FROM project_renders WHERE starts_with(image_key, ${target}) OR starts_with(thumb_key, ${target}))
            OR EXISTS (SELECT 1 FROM moodboard_items WHERE starts_with(photo_key, ${target}))
            OR EXISTS (SELECT 1 FROM project_presentations WHERE strpos(snapshot::text, ${target}) > 0) AS named`;
      return rows[0]!.named;
    },
  },
  {
    // GENEL-21: one proof document of a professional (`ProfessionalService.uploadDocument`). No folder: the account deletion clears it.
    bucket: FileBucket.PRIVATE,
    file: /^professionals\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/documents\/[0-9a-z]{8,9}-[0-9a-f]{12}\.(pdf|jpg|png)$/,
    isNamed: async (tx, target) => (await tx.professionalDocument.count({ where: { key: target } })) > 0,
  },
  {
    // GENEL-23: one document or appeal file of a vendor. Asked as VendorFilesSweep asks: a row with an old key names its private copy.
    // The second part of the key is the vendor whose rows name it.
    bucket: FileBucket.PRIVATE,
    file: PRIVATE_VENDOR_FILE,
    isNamed: async (tx, target) => findUnreferenced([target], await referencedVendorFileKeys(tx, target.split('/')[1]), Date.now(), 0).length === 0,
  },
];

/** The entries that allow this target, or none. */
export const kindsAllowing = (bucket: FileBucket, target: string, kinds: readonly FileKind[] = FILE_KINDS): FileKind[] =>
  kinds.filter((k) => k.bucket === bucket && (target.endsWith('/') ? k.folder : k.file)?.test(target));

/**
 * Records files that have to go, in the caller's own transaction. Throws, without naming the target and before anything is written, for
 * one that the list above does not allow. A target that is already recorded keeps its date; the update that changes nothing waits for
 * the daily job when it holds that record (`DO NOTHING` would not).
 */
export async function addPendingFileDeletions(tx: Prisma.TransactionClient, bucket: FileBucket, targets: readonly string[]): Promise<void> {
  if (targets.length === 0) return;
  if (targets.some((target) => kindsAllowing(bucket, target).length === 0)) throw new Error('A pending file deletion outside the allow-list was refused.');
  const rows = [...new Set(targets)].sort().map((target) => Prisma.sql`(${bucket}::"FileBucket", ${target}, statement_timestamp() AT TIME ZONE 'UTC')`);
  await tx.$executeRaw`
    INSERT INTO pending_file_deletions (bucket, target, created_at) VALUES ${Prisma.join(rows)}
    ON CONFLICT (bucket, target) DO UPDATE SET created_at = pending_file_deletions.created_at`;
}
