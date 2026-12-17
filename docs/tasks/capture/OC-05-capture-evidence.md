# OC-05 — Capture evidence: the photos kept beside a scan

Status: revision 2 after a security architect's review (2026-11-13; two blockers and nine major findings in
revision 1, all taken in). Not built. Umbrella: [OC-00-plan.md](OC-00-plan.md) (owner decision 2: 8–12 downscaled
frames with every scan, private storage, deleted on approval or after 30 days; privacy rule: consent line, EXIF
stripped, private storage, timed deletion). Branch `feature/object-capture`.

## Goal

A vendor's phone can hand the API up to 12 photos (or video frames) that belong to a scan. The API downsizes them,
strips their metadata, stores them in a bucket that is **not publicly readable**, and deletes them when the model is
approved or after 30 days. Later items read them: the pre-check and the judge (OC-08), the review screens (OC-09).
The photo route's own photo sets (OC-10) reuse this store but are specified there. This item builds the store, not
its readers.

What "private" means here, exactly: no public URL, no public bucket policy, and a key of its own that only the API
process holds. (The account-wide storage token that the API and the worker share today can also read every bucket
of the account; narrowing that token is the owner's, outside this item.)

## Verified code (checked by the review on 2026-11-13)

| Location | Today |
| --- | --- |
| `apps/api/src/assets/vendor-assets.controller.ts` 150–198 | `POST vendor/products/:productId/assets/upload`: one field, `file` (≤ 60 MB, multer memory storage), a raw object, an `Asset3D` row, a job. `allocateVersion` (318–324) works under the product lock. Make-current (243–259) requires `VALIDATED`: it cannot promote a scan. |
| `apps/worker/src/db.ts`; `apps/api/src/catalog/vendor-products.controller.ts` 319–321 | A repair child is its own `Asset3D` row (`repairSourceAssetId` set, also `TIER3_VENDOR_SCAN`), reviewed and approved on its own. |
| `apps/api/src/assets/object-promotion.ts` 6–10, 35–42; `apps/api/src/admin/admin-assets.controller.ts` 117–158 | Approve locks the product, then the asset, in one transaction, and touches no storage. Reject (224–238) likewise. |
| `apps/mobile/modules/capabilities/ios/ObjectReconstruction.swift` 99; `ObjectCaptureStore.swift` 55 | The phone deletes the captured images right after reconstruction; they are HEIC/HEIF files. |
| `apps/api/src/storage/storage.service.ts`; `apps/worker/src/storage.ts` | One S3 client and one key pair per process, one public bucket `S3_BUCKET`. A second bucket `S3_REVIEW_BUCKET` (read from `process.env` at call time; tests stub it there) holds scan-repair previews under a strict key pattern. `delete` swallows errors and logs the key. |
| `docs/ops/deploy-ai-server.md` 45–51, 207–209; `infra/docker-compose.prod.yml` | In production the asset bucket is public through its domain. The storage token is account-wide. `api` and `worker` load the same env file. One `api` container. Backups are database dumps only; no bucket is backed up. The backups bucket has a lifecycle rule and a lock rule. |
| `sharp` 0.35.4 (installed) | Decodes JPEG, PNG, WebP and AVIF; **not HEIC** ("Unsupported compression"). `rotate()` + resize + JPEG re-encode leaves no EXIF, GPS, ICC, XMP or comment segment (verified by running). No call site sets `limitInputPixels`: an 800 kB interlaced 16 000 × 16 000 PNG peaked near 1 GB of memory in this pipeline; the API is sized at about 0.5 GB. |
| Consent | `UserConsent` rows per user with `ConsentType` (PRIVACY, CAPTURE, CAMERA, MARKETING), a required and a latest text version (`apps/api/src/users/consent.ts`), read by clients from `GET /users/me`; withdrawal is customer-only today. Nothing covers vendors' product photos. |
| Guards | A cross-tenant `productId` answers 404; a suspended or rejected vendor is refused by the guard, also for deletes; a soft-deleted product answers 404 to its owner. |
| Scheduling | None in the API. Migrations: `prisma/migrations/YYYYMMDDHHMMSS_name/`, a reviewed rollback under `prisma/rollbacks/`, `test:migration-chain`; partial indexes are raw SQL kept out of `schema.prisma`. A real-database lock test exists (`apps/api/test/promotion-locks.db-check.ts`), as does an upload e2e (`test/vendor-model-requests.e2e.ts`). |

## Design

### 1. Where the photos live

A bucket of their own: `S3_EVIDENCE_BUCKET`, API only (the worker never reads evidence and gets no setting), with
credentials of its own: `S3_EVIDENCE_ACCESS_KEY_ID` and `S3_EVIDENCE_SECRET_ACCESS_KEY` (a token that can read and
write this bucket and nothing else; the endpoint and region are the existing ones). The API builds a second S3
client for it. All three settings are given together or not at all; given, the key must differ from the main one.
Without them evidence is off. (The owner agreed on 2026-11-13 to create the bucket and the token; revision 2 had
the dedicated token as optional.)

- Keys are fixed by the row: `evidence/<evidenceId>/00.jpg` … `11.jpg`. The storage methods `putEvidence`,
  `getEvidence`, `deleteEvidence` take an evidence id and a frame number, build the key themselves and accept
  nothing else. `deleteEvidence` throws on failure and treats a missing object as done; it never logs a key or a
  link.
- The setting is validated at boot (empty means off) and must differ from `S3_BUCKET` and `S3_REVIEW_BUCKET`.
- **Boot probe:** when the setting is present the API writes a small probe object and tries to fetch it without
  credentials through `ASSET_PUBLIC_URL` and through the storage endpoint. If either answers 200, evidence is
  switched off for this process and an error is logged: a bucket named by mistake that is public must not receive
  photos.
- Off (unset, or the probe failed): the endpoint answers 503 `EVIDENCE_STORAGE_UNAVAILABLE`. Evidence is never
  written to another bucket.

### 2. The row

New model `CaptureEvidence` (`capture_evidence`):

| Field | |
| --- | --- |
| `id` | uuid |
| `vendorId`, `productId`, `assetId` | `assetId` is the **root** scan (`repairSourceAssetId IS NULL`), required; all three `onDelete: SetNull`, so the row outlives them until its objects are gone |
| `uploadedById` | the user who uploaded and consented |
| `frameCount`, `frames` | `frames` is JSON `[{ width, height, bytes, sha256 }]` in key order; no keys are stored (they follow from the id) |
| `consentVersion` | the text version accepted |
| `createdAt`, `expiresAt` | both from the database clock in one statement; `expiresAt` = `createdAt` + 30 days, or earlier |
| `purgeLeaseUntil`, `purgeAttemptAt` | the sweep's claim and its last try |
| `purgedAt` | when the objects were deleted; the row stays as a record with `frames` emptied |

Raw-SQL partial indexes: `(expires_at) WHERE purged_at IS NULL`, `(product_id) WHERE purged_at IS NULL`; plus
`(asset_id)`. The rollback refuses to run while unpurged rows exist.

### 3. Consent

Through the existing mechanism, not a number of its own:

- `ConsentType` gains `OBJECT_CAPTURE` with a required and a latest version in `consent.ts`; clients read them
  from `GET /users/me` like the others.
- The upload carries `consentVersion`; it must be within required … latest (a build that shows an older but still
  accepted text keeps working). The upload writes or refreshes the user's `UserConsent` row in its transaction and
  copies the version to the evidence row.
- Withdrawing this consent expires every unpurged set that user uploaded. The service method is built here; the
  vendor-facing way to withdraw (today's endpoint is customer-only) belongs to OC-06 with the consent screen.
- The wording of the text is the owner's to approve in OC-06. It has to state at least: the purpose (checking and
  completing the 3D model), that photos may show the premises and people in them, the 30-day and on-approval
  deletion, and that the photos are sent to an AI provider (Anthropic) for analysis. How a photographed third
  person gets a set deleted is a question for the owner's privacy notice, not for this code; the code gives admins
  the means (below).

### 4. Uploading

`POST vendor/products/:productId/capture-evidence` (vendor role, approved vendors, product owned, OBJECT products;
the guards of the asset upload).

- A separate endpoint, not more fields on the scan upload (a deviation from OC-00's "in the existing multipart",
  for memory: that request already holds a 60 MB file, and multer's size limit is per file).
- Multipart limits in the interceptor: `frames` 1–12 files, each ≤ 4 MB; `fields`, `fieldSize` and `parts` bounded.
  Clients downscale before sending (a phone original is often larger than 4 MB) and convert HEIC to JPEG.
- Fields: `assetId` (required), `consentVersion`.
- Frames are processed one at a time: read `metadata()` first and accept only JPEG, PNG, WebP or AVIF (anything
  else, HEIC included, is 400 `IMAGE_FORMAT`); `sharp(buffer, { failOn: 'error', limitInputPixels: 64_000_000 })`,
  `rotate()`, resize to fit 1 280 px, JPEG quality 85. A frame that fails is 400 `IMAGE_INVALID` for the whole
  request.
- Order of writes, so that no object ever exists without a row:
  1. In one transaction under the product lock, then the asset lock (the order approve uses): re-check that the
     asset is this product's root `TIER3_VENDOR_SCAN` scan in `PENDING`, `CONVERTING`, `VALIDATING`, `ADMIN_REVIEW`,
     `REJECTED` or `FAILED` (not `VALIDATED`); expire any earlier set of that asset (one live set per asset); refuse
     with 409 `EVIDENCE_LIMIT` at 20 unexpired sets for the product; write the consent; insert the row with
     `frameCount` and empty `frames`.
  2. Write the objects.
  3. Fill `frames`. If step 2 or 3 fails, set `expiresAt` to now: the sweep removes whatever was written.
- Response: 201 `{ id, frames: n, expiresAt }`. No key, no link.
- Throttle 10 a minute.

`DELETE vendor/capture-evidence/:id`: the vendor withdraws a set (it expires at once; repeating it is 204). Looked
up by `(id, vendorId)`, with the vendor guard set to allow suspended vendors and deleted products, so that a vendor
can always remove their photos.

`CaptureEvidenceService.expireByAdmin(id, adminId)`: expires a set and writes an audit record. No admin endpoint
yet (OC-09); the method exists so that a deletion request can be served.

### 5. Deleting

One path deletes objects: the **sweep**. Everything else sets `expiresAt` to now.

- **Approval.** Approving an asset expires the evidence of its root (`asset.repairSourceAssetId ?? asset.id`),
  inside the approve transaction. So approving a repaired child deletes the photos of the scan it came from.
- **Rejection** does not delete: the vendor is told what to re-shoot and the frames explain why. They go at 30 days.
- **The sweep** (an injectable in the API with a timer, also run once at start, never overlapping itself, off when
  the bucket is off): in a short transaction claim up to 50 rows that are due — `expiresAt <= now()`, or the
  vendor or product is gone or soft-deleted — and not purged, oldest attempt first, by setting `purgeLeaseUntil`;
  outside the transaction delete the fixed keys `00` … `11` of each; then set `purgedAt` and empty `frames`. Repeat
  until a batch comes back empty. A row whose deletion fails keeps its place in the queue behind the others. One
  aggregated error line is logged while any row is more than a day overdue (a count, no ids).
- **The backstop the code cannot give** is in Owner actions: a lifecycle rule on the bucket.
- An expired set is gone for every reader at once: `forAsset` and `readFrames` treat `expiresAt <= now()` as
  absent, whether or not the sweep has run.

### 6. Reading (for later items)

`CaptureEvidenceService.forAsset(assetId)` and `readFrames(id)` (buffers, for the API's own Claude calls). No
endpoint returns frames or links in this item; whether review screens get links or a proxy is OC-09's.

## As built (2026-11-13)

Migration `20261113120000_capture_evidence` (table, the consent type `OBJECT_CAPTURE`, partial indexes, database
CHECKs; a rollback that refuses while unpurged rows exist). Module `apps/api/src/capture-evidence/`, storage in
`apps/api/src/storage/evidence-storage.service.ts`.

Beyond the design above, to close gaps found while building:

- A scan whose repair child is already approved refuses uploads too.
- The row is inserted with a ten-minute lease that the upload clears when it ends, so that the sweep cannot purge
  a set that is still being written; object writes stop after five minutes.
- The sweep also takes rows whose vendor, product or asset is gone, and rows of soft-deleted products. It runs at
  start and every 15 minutes (the design said 10).
- A set is readable only when all its frames are recorded; `readFrames` checks each frame's hash.
- Expiry can only move earlier.
- The evidence client keeps its bucket and key in private fields and has no method that takes a bucket or a key;
  the main storage service refuses the `evidence/` prefix.
- `GET /users/me` gains `objectCaptureConsent: { required, latest }` beside the existing consent fields.
- The boot probe does not block the start: evidence answers 503 until the probe has passed. It cannot test a
  bucket's public development URL (the API does not know it): that stays the owner's check.

Verified against a real database (a throwaway one, dropped afterwards): the migration forward, the drift check,
the rollback and its refusals, the migration chain, and ten sweep and race checks (two sweeps over 75 rows take
each row once; an upload racing an approval, in both orders; an expired set is unreadable while its object still
exists). Not run: the end-to-end upload test, which needs the shared local services; the same multipart cases run
through real HTTP in a unit test.

One existing test was edited: `prisma/seed/category-soft-host-v2.test.ts` required its migration to be the last
one for ever; it now requires it to sort after the migrations it builds on.

Still open: `infra/docker-compose.prod.yml` needs an env file that only the `api` service loads for the evidence
key (done with OC-02, which changes that file); the vendor's way to withdraw consent (OC-06).

## Security review and what changed (2026-11-13)

Held up under attack, much of it on a real database: tenancy and the lock order (uploads racing approvals, eight
uploads on one asset, thirty on one product), confidentiality of keys, links and bytes, the stripped output,
consent, the migration and its rollback. Found and fixed:

- **Memory.** One 1.3 kB AVIF of 64 megapixels cost 2.2 GB to decode; ten concurrent requests reached 3–4 GB.
  Now: **JPEG only** (this replaces "JPEG, PNG, WebP or AVIF" above), at most 25 megapixels, no progressive JPEG,
  all checked on the header; one decode at a time in the process (a request waits at most 10 s, then 503
  `EVIDENCE_BUSY`); 2 MB a file (not 4). A 25-megapixel baseline JPEG costs about 42 MB to decode, measured in a
  fresh process. The API container also gets a memory limit (with OC-02's compose change).
- **Deleting does not depend on the start-up check.** A process whose check did not pass used to start no sweep at
  all. Now the sweep runs whenever the settings exist and deletes in every state; writes need the check, which is
  repeated on every sweep tick until it decides.
- **Timeouts.** The storage client had none that took effect; one hung call stopped the sweep for good. Every call
  now fails within a bound; tested against a server that never answers.
- **What the start-up check shows.** It follows redirects and counts only a clean 401, 403 or 404 as "not readable
  there"; a 200 closes writes until a restart; anything else leaves writes off and is tried again. It also reads
  at the addresses in the new optional `S3_EVIDENCE_PROBE_URLS` (the bucket's r2.dev URL, a custom domain).
  Passing means "no anonymous read was possible at the addresses the API knows", **not** "the bucket is private":
  that remains the owner's setting in Cloudflare.
- Smaller: readers apply the sweep's whole "due" rule (a soft-deleted product's set is unreadable at once); a
  killed upload's partial set is swept when its lease lapses; evidence-off answers before reading the body, the
  asset is checked before decoding, vendor status and membership are read again under the lock; the 201 states the
  stored expiry or the request is 409 `EVIDENCE_EXPIRED`; the sweep stops on shutdown and caps a run.

Open questions and limits after the review:
- Approval expires the sets of the approved scan (and of the scan a repaired child came from). Sets of other,
  earlier scans of the same product stay until their 30 days. Left so, because another scan of the product may
  still be in review; the owner may prefer "all of the product's sets".
- The database checks (`pnpm --filter @keyif/api test:capture-evidence-db:reviewed`, 15 cases) are run by hand
  against a throwaway database, like the repository's other `:reviewed` checks; CI does not run them.
- The end-to-end upload test is still not run.
- If R2 answers an anonymous read at its S3 endpoint with a status other than 401, 403 or 404, writes stay off in
  production: look at the first start-up log line after the deploy.

## Owner actions at deploy (evidence stays off in production until they are done)

1. A new private R2 bucket with no public domain and no public development URL; its name as
   `S3_EVIDENCE_BUCKET`.
2. A lifecycle rule on it: delete objects under `evidence/` after 31 days; **no** lock rule. This is the only limit
   that holds while the API is down or a row was lost (a database restored from yesterday's dump forgets today's
   rows, not today's objects).
3. An R2 API token of its own: object read and write, this bucket only. Its key pair goes into an env file that
   only the `api` container loads (as the backups have theirs), as `S3_EVIDENCE_ACCESS_KEY_ID` and
   `S3_EVIDENCE_SECRET_ACCESS_KEY`. The worker, which runs Blender on vendor files, never holds it.

## Out of scope

- The public bucket's exposure of raw scans, model-request photos and vendor documents (`deploy-ai-server.md`). Not
  made worse, not fixed here. **Flagged to the owner.**
- Photo-route sets without a scan (OC-10), the `againstWall` hint (OC-06), links or a proxy for frames (OC-09).
- Phone and browser changes, consent wording and the vendor's withdrawal screen (OC-06), any Claude call.
- The copy of the photos at the AI provider: OC-08 must state what is sent and for how long it is kept there.

## Tests and checks

- Unit tests of the service and controller with fakes: guards (another vendor's product, SURFACE product,
  unapproved vendor); consent missing, too old, too new; asset of another product, a repair child, an approved
  asset; replacement of an earlier set; the product limit; objects never written before the row; a failed object
  write leaves an expired row; 503 when off; nothing ever written to another bucket; no key or link in any
  response, log call or audit record.
- An e2e in the style of `test/vendor-model-requests.e2e.ts` for what only the interceptor enforces: 0 and 13
  frames, a 5 MB frame, too many parts.
- Real `sharp` tests: a JPEG with EXIF GPS and orientation 6 comes out upright, ≤ 1 280 px, with no metadata
  segment; an interlaced PNG above the pixel limit is refused without decoding; a HEIC file is `IMAGE_FORMAT`; a
  truncated JPEG is `IMAGE_INVALID`.
- Storage: the fixed key builder; the bucket must differ from the other two and its key from the main key; the
  three settings together or not at all; the evidence client is never used for another bucket and the main client
  never for this one; the boot probe switches evidence off when the anonymous fetch answers 200.
- Approve: of a root expires its evidence; of a repair child expires the root's; reject does not.
- DELETE: own set, another vendor's (404), repeated, by a suspended vendor, for a deleted product.
- The sweep, as a `*.db-check.ts` against a real database: deletes objects then marks the row; a failing delete
  leaves the row and does not block others; two sweeps at once do not take the same row; a row whose product was
  deleted is taken; an expired but unpurged set is unreadable; an upload racing an approval ends with no live set
  on the approved asset.
- Migration: forward, the reviewed rollback (refuses with unpurged rows), `test:migration-chain`.
- `pnpm --filter @keyif/api test`, `typecheck`, eslint on the touched folders.

## Acceptance

- The checks pass. Existing scan upload, model-request and scan-repair preview behaviour is unchanged.
- A report: files changed, the migration's name, what ran against a real database and what did not.
- No commit, no push, no migration against any database but this worktree's own.

## Risks

- Deletion depends on a timer in one process. The lifecycle rule is the backstop; without it a stopped sweep keeps
  photos indefinitely and only a log line says so.
- A rejected scan's frames stay up to 30 days: the owner's rule.
- Consent records what a client reported the user accepted.
- Until the bucket exists in production the feature is off there, and OC-08's pre-check and judge have nothing to
  look at.

## First live deploy (2026-11-14)

Deployed with `473e6d4c`. The migration ran (table `capture_evidence`, empty), the routes are mapped, and the
start-up check wrote and deleted its object in the owner's R2 bucket `renoda-evidence` with the bucket's own token.
Writes nevertheless stayed off: Cloudflare R2's S3 endpoint answers a request without credentials with **400**
`InvalidArgument: Authorization`, not 403, and the check counted only 401, 403 and 404 as closed (it was built
against MinIO). The asset domain answered a clean 404. No client uploads evidence yet, so nothing was lost.

Fixed after the deploy: a 400 whose body is that error document counts as closed (`UNSIGNED_REFUSED` in
`evidence-storage.service.ts`); any other 400, the same document on another status, and the document hidden behind
two kilobytes of padding stay `unverified`. It takes effect with the next deploy. The upload route's OpenAPI summary
now names what the code accepts (baseline JPEG, 2 MB, 25 megapixels).
