# Pending file deletions: what a deletion could not remove is deleted later

ClickUp: [v1-7](https://app.clickup.com/t/z8tj1j61xb), parent "İç mimar Pro paketi" (z8tj1j61x2). Branch `feat/pending-file-deletions`, from current `main` once v1-25 is merged.
Builds on `PRO-V1-5` (presentation files) and `PRO-V1-8` (product photos). Used by `PRO-V1-7b-batch-render.md`.

Status: **built and reviewed, waiting for merge.** The photo copies of PRO-V1-8 part 2 are connected, with their tests. One PR, one migration, no flag, no API contract change.

## 1. Rule and acceptance

When files of a project have to go and storage fails, their place is recorded, and the existing daily job deletes them until they are gone.

- **B1:** a project, a product photo that is deleted, replaced or removed, a photo upload and a publish leave no file behind for good; the one exception is in section 3.
- **B2:** nothing that a row still names is ever deleted.
- **B3:** account deletion does not need these records: it clears the account's own folder and has its own retry. It works with records left and with an empty table.
- **B4:** answers of the API are the same whether storage worked or not.

## 2. Data

Migration `20261224115000_pending_file_deletions`, expand only, one table. A reviewed rollback of the same name in `prisma/rollbacks/` drops it and removes the migration's own `_prisma_migrations` row, as the one of PRO-V1-8 does.

```prisma
enum FileBucket {
  PUBLIC
  PRIVATE
}

/// Files that still have to go. Treat every record as account data and never log a target.
model PendingFileDeletion {
  bucket    FileBucket
  /// A folder (ends in `/`) or one object key.
  target    String
  createdAt DateTime   @default(now()) @map("created_at")

  @@id([bucket, target])
  @@index([createdAt])
  @@map("pending_file_deletions")
}
```

**This task writes `PUBLIC` records only.** The column is there so that files in private storage can use the same table later.

**The database checks the general shape only:** at least two path segments, no empty segment, no leading slash, no `..`, no control character, at most 512 characters; one slash at the end is allowed.

**The code decides what may be deleted.** `pending-file-deletions.ts` has one allow-list. An entry is one kind of file:

```ts
type FileKind = {
  bucket: FileBucket;
  /** Does a row still name this key, or a key in this folder? Required, so a new kind cannot forget it. */
  isNamed(tx: Prisma.TransactionClient, target: string): Promise<boolean>;
} & ({ folder: RegExp; file?: RegExp } | { folder?: RegExp; file: RegExp }); // anchored at both ends; only a folder target is ever listed
```

The only entry of this task is the project folder of PRO-V1-5 and PRO-V1-8, in the public bucket:

```
folder  ^presentations/[A-Za-z0-9_-]{22}/[A-Za-z0-9_-]{22}/$
file    ^presentations/[A-Za-z0-9_-]{22}/[A-Za-z0-9_-]{22}/[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,64}\.(webp|svg)$
```

- An account's whole folder and all of `presentations/` match neither. The file pattern was compared with every key the code builds: `<uuid>/render-<n>.webp`, `<uuid>/plan-<n>.svg`, `<uuid>/product-<n>.webp`, `product-photos/<uuid>.webp`, and
  `renders/<uuid>.webp` with `renders/<uuid>-s.webp` of PRO-V1-7b.
- `isNamed` looks at `external_products.photo_key` and at `project_presentations.snapshot::text`, because a snapshot stores full addresses. **The comparison is literal:** `strpos(…, target) > 0`, and `starts_with(photo_key, target)` for a folder; never `LIKE`,
  where `_` in a key would match any character. PRO-V1-7b adds the stored renders to this entry.
- If several entries of a bucket allow a target, all of them are asked, and one yes keeps the file.
- **Whoever adds a column or a JSON field that names such a file extends `isNamed` in the same PR.**
- **Another kind of file needs one reviewed entry and no migration.** The job's storage calls (`listKeys`, `deleteStrict`) work on the public bucket; the task that adds the first private kind connects them for the private one
  (done in `GENEL-21`, a professional's documents: private records use the private storage, and wait while it is off).

**One function adds records:** `addPendingFileDeletions(tx, bucket, targets)`. It takes the caller's Prisma transaction client, so the record is written in the caller's own transaction. A target that no entry of its bucket allows is refused: it throws,
without the target in the message, before anything is written. A target that is already recorded keeps its date: `ON CONFLICT DO UPDATE SET created_at = pending_file_deletions.created_at`. The update changes nothing, but it waits for the job when that has the record locked
(section 4); `DO NOTHING` would not.

**Personal data:** Every record is account data: it is never logged, and it goes when its files are gone.

## 3. Writing a record

| Case | In the transaction | After the commit |
| --- | --- | --- |
| Project deleted | the project's folder | the folder is cleared at once, best effort; **the record stays** for the job (section 4) |
| Product with a photo deleted; photo removed | the old key | the file is deleted at once; if that worked, the record is removed |
| Photo replaced | the old key, together with the new `photoKey` | the same |

`ProjectsService.remove` has a transaction since v1-25; the record goes into it. `ExternalProductsService.remove` gets one. Its statement stays one `DELETE … RETURNING`, because that waits for an upload that holds the row.

**New files, in a photo upload and in a publish.** No storage call is made inside a transaction. The best-effort records below are written in a transaction of their own.
Within one request a key is written once and the transaction that names the files runs once; writes may run side by side, and all of them have ended before anything is deleted or recorded.
When a request stores or deletes a photo or a file of a publish, it waits at most 30 s for each storage call, as the job does (section 4). A write that ran out of time counts as failed; a delete that ran out of time leaves its record, or is recorded then.

1. **A `put` or a copy that itself failed or ran out of time:** the write may still arrive. Its key is deleted at once **and always recorded, even when that delete worked.** This includes a product photo that a successful publish left out (`copyPhotos`).
2. **Files that were stored, and nothing names them:** the request failed before the transaction, or with a **known refusal**, which is an `HttpException` that our own code throws inside the transaction callback (row or project gone, limit reached). They are deleted
   at once; a key whose delete failed is recorded.
3. **Everything else,** including a timeout of the transaction and an error after the commit while the answer is built: the row may exist. The request deletes nothing. It records the keys, and the job decides: it deletes a file only when no row names it.

All deletes in these services use `deleteStrict`, whose failure can be seen, and never `delete`.

**The one exception to B1:** if the database is away when a best-effort record is written, or the process stops during the request, nothing remembers the file. It then goes with its project or account.

## 4. The daily job

A step after the accounts in `AccountDeletionService.sweepHardDeletes`, under the same lock (one process at a time). The step has its own `try`: it cannot change the result of the account steps.

- It pages through **all** records, oldest first (`created_at`, then `bucket` and `target`), and stops when its time budget of 10 minutes is used up. The next run starts after the last record that was handled, or at the oldest when there is none after it. The place is kept in memory; after a restart it is the oldest.
- Each record on its own: a failure keeps the record and does not stop the next one. **Each storage call is waited for at most 30 s;** then the record counts as failed.
- **Before any storage call** the job finds the entry of the record's bucket that allows the target. Without one the record is skipped and counted, and it stays. So a `PRIVATE` record is skipped until its kind exists.
- **Only records at least one hour old are finished,** so that no commit and no upload is still under way.
- **Is it still named?** The job asks the entry's `isNamed`. **If a row names it, only the record is removed.** The question and this removal are one transaction that locks the record (`FOR UPDATE`), so a request
  that records the same key meanwhile waits and then adds it again. Storage is called after that transaction. If the question cannot be answered, the record waits for the next run.
- **Folder:** list, then `deleteStrict` for each object. The record goes when the folder was found empty.
- **Key:** `deleteStrict`, then the record goes.
- **Logs:** counts and the kind of an error, never a key (`deleted`, `kept`, `failed`, `unknown`, and how many are older than 7 days, the last one as an error line).
- Safe to repeat and safe beside requests: ids and keys are never used again.

**A partial restore by hand** (single projects from a backup): remove the folder records of the restored projects before the API starts. The question above protects the files that restored rows name; the hand step does not depend on it.

**Where:** a service in `ProjectsModule`, which exports it. `AccountDeletionService` calls it in one line, through `ProjectsService.finishFileDeletions`, as it does for the project files of an account.

## 5. Tests (first)

- **Unit and e2e, storage fails and then works:** a deleted project; a photo that is replaced, removed, or deleted with its product; a failed publish. After the job nothing is left, and the table is empty (each record after its hour).
- The process stops between the commit and the delete: the job finishes it.
- **A write that arrives late,** one test each for the `put` of a photo, the `put` of a publish, the copy of a publish that fails, and the photo that a successful publish left out: the call fails, the delete works, the object appears afterwards. The key is recorded,
  and the job removes the object.
- **Known refusal or not:** each refusal of our own code deletes at once. A lost answer of the transaction, its timeout, and an error while the answer is built after the commit delete nothing: the row's files are still there, also after the job, which removes only
  the records. The same error without a commit: the job removes the files.
- A recorded key that a product photo or a presentation names: only the record goes.
- A file that lands during a project deletion goes with the job.
- Other projects' and other accounts' files stay.
- **Allow-list:** a target outside the patterns is refused by `addPendingFileDeletions`, and skipped and counted by the job when it is in the table all the same: a prefix, a suffix, a line break, an empty tag, an account's whole folder, and a good target with the other bucket.
  Storage is not called. The general shape is refused by the database: leading slash, `..`, empty segment, one segment, too long.
- **A table-driven test walks the whole allow-list.** It fails for an entry without a fixture in which a row names a file and, when the entry has a folder, a file in that folder. For each fixture `isNamed` says yes, and no once the row is gone. A key that differs only where the
  other has `_` is not named. Two entries that allow the same target: one yes keeps the file.
- **The lock:** a request that records a key while the job removes its record waits, and the record is there afterwards.
- A storage call that never answers counts as failed after 30 s; the run after a used-up budget starts behind the last handled record, and at the oldest after the end.
- **`addPendingFileDeletions` in a transaction that rolls back** leaves no record; a target that is recorded twice is one record with its first date.
- A folder record whose project's rows exist: the files stay and the record goes.
- A record that keeps failing does not stop the next one or an account; the time budget ends the step; account deletion with records left and with an empty table; no target in the logs.
- `test:migration-chain`, the rollback on a filled table, `api-client check` (no change expected).

## 6. Files

`apps/api/prisma/{schema.prisma,migrations,rollbacks}`; `apps/api/src/projects/` (new `pending-file-deletions.*`; `projects.service.ts`, `external-products.service.ts`, `presentations.service.ts` for section 3, `projects.module.ts`);
`apps/api/src/users/account-deletion.service.ts` (one line); `apps/api/test/`.

**Not touched:** `apps/api/src/storage`, `presentation.snapshot.ts`, the web apps, the API contract.

**Order:** after v1-25 (schema). Part 2 of PRO-V1-8 was merged first, so this PR connects the copies of `copyPhotos` to section 3, with both tests for copies. **Back:** roll the API back, then the rollback script, after a backup.
Files that were still recorded then go when their account is deleted.
