# Vendor documents and appeal files: private storage

Spec: [GENEL-04](../tasks/GENEL-04-vendor-documents-private.md). Vendor verification documents (tax certificate, signature
circular, ID) and appeal files are stored in the private bucket under `vendor-files/`. The API hands them out only as links that
stop working after five minutes. Files uploaded before this change were stored in the public asset bucket under
`vendors/<id>/documents/` and `vendors/<id>/appeals/`; the command below moves them.

Until the move has run, an old file still opens for the vendor and the team (the API copies it to the private bucket first), but
its original stays reachable for anybody who knows the old address.

## Before the deploy

`S3_PRIVATE_BUCKET`, `S3_PRIVATE_ACCESS_KEY_ID` and `S3_PRIVATE_SECRET_ACCESS_KEY` must be set in `infra/.env.production`
([deploy-ai-server.md](deploy-ai-server.md) section 1, step 3). Check the running API first: `GET /api/v1/health` must report
`privateStorage: on`. Without the bucket, uploads and links of these documents answer 503 `PRIVATE_STORAGE_OFF`.

## The move (once, after the deploy)

Only with the owner's go. Take the manual database backup first ("Manual backup" in deploy-ai-server.md section 5). The command
does not change the database, and it deletes an original only after its copy was read back and is the same, byte for byte.

```bash
cd /srv/renoda/app
c() { docker compose -f infra/docker-compose.prod.yml -f infra/docker-compose.tunnel.yml --env-file infra/.env.production "$@"; }
MOVE() { c exec -T api node /app/api/dist/scripts/vendor-files-move.js \
  --expect-database keyif --expect-bucket renoda-demo --expect-private-bucket renoda-private --allow-remote "$@"; }
```

It runs inside the running `api` container, so with the deployed release. Do not use `c run`: it builds a new image from the checkout.

1. **Dry run:** `MOVE`. It prints counts only and changes nothing. A refusal, or rows "with an unknown key", means stop and ask.
2. **Move:** `MOVE --yes`. Exit code 0 means every old file that belongs to a document was moved. Otherwise run it again; files
   "kept because the copy differs" keep their original and need a look.
3. **Files no row points at** are documents that a vendor removed but whose file stayed. After looking at the count:
   `MOVE --yes --delete-unreferenced`.
4. **Purge the Cloudflare cache** of `assets.renoda.app` (Caching, Configuration, Purge Everything). Old appeal files were stored
   with a one-year public cache header, so Cloudflare can still serve a file after it was deleted from the bucket. Old document
   addresses can be cached too when a cache rule ignores the header.
5. **Check:** `MOVE` again must report 0 old files to move and 0 no row points at. Open one document as an admin.

It is safe to stop the command and to run it again. A release from before GENEL-04 cannot open files that were moved or uploaded
after it, so do not roll back past it.

## Locally

```bash
DATABASE_URL=... S3_ENDPOINT=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... S3_PRIVATE_BUCKET=... \
  pnpm --filter @keyif/api vendor-files:move -- --expect-database NAME --expect-bucket NAME --expect-private-bucket NAME
```

No `.env` file is read. A storage address that is not this machine is refused without `--allow-remote`.

## Clean-up that runs by itself

A file that a removal or a refused upload could not delete is recorded, and the daily job deletes it
([GENEL-23](../tasks/GENEL-23-vendor-upload-lost-answer.md), log `file_deletions.swept`, counts only). This does not depend on how many files there are.

Every hour the API looks for objects under `vendor-files/` that no document or appeal points at, and deletes one after it has been so
for 24 hours without a restart (`vendor_files.swept`, counts only). This removes the files of a deleted vendor or account, and any file without a record.
It compares the bucket with the database it is connected to, so **two databases must never share one private bucket**, and after
restoring an older dump the files uploaded since then count as leftovers. If more than 50 files have no row, or more than
have one, it deletes nothing and logs `vendor_files.sweep_refused` as an error. Check the database first; only when it is the
right and complete one and the line still comes a day later, clear them with `--delete-unreferenced`. Look for this log line an hour or more after each deploy
(the first run is one hour after the start): on a store with very few
documents a single file without a row also stops here. It may be a recorded one that the daily job has not deleted yet, so look again
after a day. Only when the line is still there, use `--delete-unreferenced`: a file without a row must not stay.
