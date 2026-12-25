# GENEL-04: vendor documents and appeal files leave the public bucket

- Status: implemented on `fix/genel-satici-belge`, not merged; the live move of old files is Ulaş's (see "On live")
- ClickUp: z8tj1j8tgh (R-027, P0, KVKK)
- Area: `apps/api`, a small part of `apps/web`, `docs/ops`

## Problem

Vendors upload a tax certificate, signature circular and the authorised person's ID (V02), and files with an appeal (V30).
Both upload routes write to the asset bucket `S3_BUCKET`, which is public on live through its custom domain. The API never
returned a public address, but everyone who learns the object key can open the file without signing in, for ever, and the
5-minute link the API does return contains that key. Appeal files were also stored with
`Cache-Control: public, max-age=31536000, immutable`, so a CDN may keep a copy. Opening an appeal file as an admin left
no audit record, the answers of the appeal actions (review, accept, reject) carried the stored entries with key and public
address, and a failed object deletion was swallowed and never retried.

## Decisions

1. **Where.** New files go to the private bucket (`PrivateStorageService`, `S3_PRIVATE_BUCKET`) under
   `vendor-files/<vendorId>/<documents|appeals>/<time>-<random>.<ext>`, `private, no-store`. Without a private bucket the
   upload answers 503 `PRIVATE_STORAGE_OFF`, as the professional proof documents do; nothing is stored publicly instead.
2. **How they are read: a presigned link of 300 s, not an API stream.** It is what the repo does for every private file a
   person opens (professional documents, detector models) and what the web already expects, so the API contract does not
   change. The link names the private bucket, which has no public address, and dies after five minutes.
3. **Old files are recognised by the form of the stored key** (`vendors/<vendorId>/<documents|appeals>/<file>`). Each old
   key has one fixed private key, `…/m-<hash of the old key>.<ext>`. The hash matters: a link to the private copy must not
   let anybody work out the old address while the original still exists. Rows are not rewritten.
4. **Opening an old file** copies it to its private key if that has not happened yet and links to the copy. The original and
   the row stay as they are; only the move command deletes originals. A key of any other form is answered 404.
5. **Who.** Vendor side unchanged: the account owner only. Admin side: the roles of the controller (`vendors`; for appeals
   also `moderation`, which decides them) but not read-only roles (ANALYST), as for professional documents (PRO-V1-1).
6. **Audit.** `appeal.document_view` is new (actor, appeal, document number, time); `vendor.document_view` existed. The link
   is made first: an opening that could not happen leaves no record. File names never go into the record.
7. **Deletion** (completed by `GENEL-23-vendor-upload-lost-answer.md`). Removing a document deletes the private object after the row. An old file's original is deleted inside the
   transaction: if that fails, the row stays, the vendor sees an error and can try again.
8. **Retry.** `VendorFilesSweep` follows the repo's sweeps (in-process timer, hourly, `runOnce` in tests): it lists
   `vendor-files/` and deletes every object no row points at, once it has had no row for a day (counted by the
   running API; a restart starts the wait again). This covers a failed deletion, a deleted appeal, vendor or account (rows go by cascade) and an upload that failed
   half-way. More than 50 objects without a row, or more of them than objects with one, looks like a wrong, empty or restored
   database, so it then deletes nothing and logs an error; the command below clears them on purpose. It never touches the asset bucket: originals from before this change
   whose row is gone are the command's (`--delete-unreferenced`).
9. **The move** is a command, `vendor-files-move`, with the guards of `purge-user`: no `.env` is read, the database and both
   buckets are named and compared, a remote store needs `--allow-remote`, dry run without `--yes`, counts only.
   Files no row points at (documents the vendor already deleted) are reported and deleted only with `--delete-unreferenced`.
10. **Appeal files under concurrency.** Adding and removing now lock the appeal row. Two uploads at once used to lose one
    entry, which left a file nobody could see or delete.

## Files

- `apps/api/src/storage/vendor-files.ts` (keys, copy with check), `vendor-files.service.ts`, `vendor-files.sweep.ts`,
  `storage.module.ts`, `storage.service.ts` and `private-storage.service.ts` (one bounded read each)
- `apps/api/src/scripts/vendor-files-move.ts`, `apps/api/package.json` (`vendor-files:move`)
- `apps/api/src/vendor/vendor-documents.controller.ts`, `vendor-appeals.controller.ts`
- `apps/api/src/admin/admin-vendor-review.controller.ts`, `admin-vendor-appeals.controller.ts`
- `apps/web`: `VendorDocumentsCard.tsx`, `VendorAppealPage.tsx` (say when a removal failed), `i18n/locales/{tr,en}.json`
- `docs/ops/vendor-documents-private.md`, `docs/ops/deploy-ai-server.md`, `.env.example`

## Acceptance criteria

1. A new vendor document or appeal file is in the private bucket and not in the asset bucket; its address in the asset bucket
   answers an error; its headers are `private, no-store`.
2. The owner and a deciding admin open it; another vendor, a team member who is not the owner, a customer, a guest and an
   ANALYST do not. The link expires after at most 300 s.
3. Every admin opening of either kind leaves one audit record without a file name, e-mail or phone.
4. A file stored before this change opens for the same people through a link that contains neither the asset bucket nor the old
   key.
5. The move: a dry run changes nothing; a run copies, compares the bytes, then deletes the original; a second run finds
   nothing; a copy that differs keeps its original and the run exits 1; the output has no key, name or id.
6. After deleting a document, and after deleting a vendor and running the sweep, the listing of both buckets is empty for that
   vendor; a deletion that failed is finished by the next sweep.
7. PDF, JPEG and PNG by content, 5 MB at most; HTML and SVG are refused whatever they are called.

## Not touched

Prisma schema and migrations, OpenAPI, `packages/api-client`, `AdminVendorsPage.tsx`, `account-deletion.service.ts` (all in
#288 now). Account deletion still refuses vendor accounts (409), so no account deletion in the product reaches these files
today; when vendor offboarding is built, the cascade and the sweep already cover them. Raw photos and 3D models are reported
separately.

## On live (Ulaş)

`docs/ops/vendor-documents-private.md`: check that the private bucket is configured **before** the deploy, take a backup, deploy,
dry run, move, purge the Cloudflare cache, dry run again.
