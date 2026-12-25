# GENEL-23: a vendor's document is not deleted when the answer of its upload is lost

Follow-up of `GENEL-04` (ClickUp z8tj1j8tgh) and `GENEL-21`. Branch `fix/genel-satici-yukleme`, from `main` 0bd6232b2. Status: implemented, not merged.

## Goal

A vendor's verification document or appeal file is never deleted while its row exists. A file without a row still goes away in the end: both are
personal data (KVKK). A refusal by our own code still removes the file at once.

## Cause

Both upload routes store the file, write the row in a transaction, and delete the file on **any** error. When the commit worked but its answer was
lost, the row stays and its file is gone: the link leads nowhere, and the tax certificate or the evidence is lost.

Removing has the same fault for a file from before GENEL-04 that was not moved yet: its original is deleted inside the transaction. If the
transaction then fails, the row stays and the only copy is gone.

## Decision

Two ways were weighed for the unclear cases:

| | Leave them to `VendorFilesSweep` | An entry in the table for files that still have to go |
| --- | --- | --- |
| Finds the file by | comparing the whole bucket with the rows | the record of this one file |
| Small store | **it can stay for ever:** with more files without a row than with one, the sweep deletes nothing (1 file, 0 rows is enough) | goes with the first daily job after an hour |
| Restart | the 24-hour wait starts again, so frequent deploys put it off | no effect |
| Leaves behind | whatever the sweep refuses | a file whose record could not be written either (database away); the sweep is still there for it |
| Cost | no code | one entry, no migration |

**The table, with the sweep unchanged behind it.**

1. **One entry in `FILE_KINDS`:** private bucket, single files, the same pattern that `parseVendorFileKey` uses for a private key. Two patterns could drift
   apart, and a removal whose key is refused could never succeed.
2. **`isNamed` asks what the sweep asks** (`referencedVendorFileKeys`: `vendor_documents.key` and the JSON of `vendor_appeals.documents`), so there is one
   list of the places that hold such a key. The job reads only the rows of the vendor in the key, the sweep all of them. A row with an old key names its private copy. No other place holds one: the audit log holds the id or
   the number of a document, the decision history is built from the appeal rows, and links are never stored.
3. **Uploads** go through `withNewFiles`. A refusal deletes the file at once, or records it; an error that does not say whether the row was written only
   records it, and the job asks; a write that failed is deleted and recorded, since it may still arrive.
4. **Removals** record the private file in the transaction and delete it after the commit (`deleteNow`), so a failed delete or a lost answer no longer
   depends on the sweep.
5. **An old original** is still deleted inside the transaction, and a failure still answers 503 and keeps the row (GENEL-04, decision 7). New: its private
   copy is made first, as opening it does, and **before** the transaction, so no row is locked during a copy; a copy that fails answers the same 503. After
   a rollback the row opens through that copy. The transaction reads the row again and acts only on what it holds then: an old file that was not the one
   copied (the list of an appeal moved meanwhile) answers 503 too, and trying again works. A delete that is slower than the transaction may take (5 s)
   answers 500; the row stays and opens. Without private storage an old file cannot be removed
   (503 `PRIVATE_STORAGE_OFF`, as uploading and opening answer); before, the only copy was deleted unprotected.
6. **The record of an old file stays after its removal.** The key of its private copy is fixed, so another removal or an opening that began earlier can
   still write it after the delete. The daily job deletes the key again, an hour or more later. New keys are written once, so their record goes at once.
7. **Answers do not change** otherwise. Logs hold counts and the kind of an error.

## Files

`apps/api/src/projects/pending-file-deletions.ts`, `pending-file-deletions.service.ts` (one optional setting of `deleteNow`); `apps/api/src/storage/vendor-files.ts`, `vendor-files.service.ts`; `apps/api/src/vendor/vendor-documents.controller.ts`,
`vendor-appeals.controller.ts`, `vendor.module.ts`; tests beside them, `apps/api/test/vendor-files-private.e2e.ts`, `pending-file-deletions.e2e.ts`; `docs/ops/vendor-documents-private.md`, `GENEL-04-vendor-documents-private.md` (one pointer).

Not touched: the other callers of `pending-file-deletions.service.ts`, `vendor-files.sweep.ts`, `vendor-files-move.ts`, migrations, the Prisma schema, OpenAPI, the API client, the web apps.

## Acceptance criteria

For a document and for an appeal file:

1. Upload, commit done and answer lost: the file stays, also after the daily job, and opens.
2. Upload, commit not done: the file is recorded and the job deletes it.
3. Upload refused after the file was stored: the file goes at once; when that fails it is recorded and the job deletes it.
4. Storage fails during the upload: no row; a write that arrives later goes with the job.
5. Removal with storage failing, or with a lost answer: the file is recorded and the job deletes it; the other files stay.
6. Removal of an old file whose transaction fails after the original was deleted: the row stays and the document still opens.
7. A copy of an old file that is written after its removal goes with the job, whether another removal or an opening wrote it.
8. The copy is made without a lock on the row; when it fails the answer is 503 `DOCUMENT_DELETE_FAILED` and nothing changed.
9. Private storage off: an upload answers 503 and leaves no record; removing a new file works and its record waits.

## Limits and follow-ups (not in this change)

- A process that stops between storing the file and its row leaves no record; only the sweep finds that file, with its limit for small stores.
- Files of a vendor whose rows go by cascade are not recorded either; the sweep finds them, with the same limit.
- After a lost answer the vendor sees an error. Uploading again adds a second entry, which can be removed. Removing an appeal file again names it by its place in
  the list, so a repeated request can remove the next one; that needs a stable id in the API contract.
