# OC-36: the photo-to-3D pipeline goes live (`sc-5g` + `f4` + material library)

Status: in work, 2026-12-22. Nothing here has been applied to production. The deploy needs the owner's separate go.

Owner decisions: the products come out as wanted, take it out of test (2026-12-22); open to every vendor at once, because
credits are given out by the admin (2026-12-22); the whole material library goes to R2 (2026-12-22, through the coordinator).

## 1. What was found (branch at 541b611ee)

| # | Fact | Where |
|---|---|---|
| F1 | **No round is charged.** The credits port is bound to `NoCharge`, which allows everything and only logs | `photo-model.module.ts` |
| F2 | The scan-credit service exists: vendor row lock, idempotent key, refund. Its kinds are held by a DB CHECK without a photo-model kind | `vendor-scan-credits.service.ts`, migration `20261208170000` |
| F3 | Production refuses `sc-5g`; the vendor lists take UUIDs only, and empty means nobody | `env.schema.ts` |
| F4 | The API image has no forma language text, so DETAILED is silently not offered and vendors get FAST. The text is in the repo (`infra/vendor/forma/spec-0.4.6.txt`) with its licence and source | `photo-model.service.ts` `formaSpec` |
| F5 | Live lacks `S3_REVIEW_BUCKET`, `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD`, `MATERIAL_LIBRARY_VERSION` and every `PHOTO_MODEL_*`; `library_material` is empty | read-only look at names, 2026-12-22 |
| F6 | With 9 photos the image limits (made for about 5) end the round after the review and before the rebuild | recorded chair and armchair rounds |
| F7 | Of 3 approved live vendors, 1 has a plan with scan credits (200 a month); 2 are on `vendor_free` (0) | read-only count, 2026-12-22 |
| F8 | The object-capture consent text v3 is released, so the consent gate is open | `packages/legal` |

## 2. Decisions

**D1 Credits.** `ScanCreditsCharge` implements the port with `VendorScanCreditsService`, inside the caller's transaction. New
kinds `photo_model_fast` 10, `photo_model_detailed` 20, `photo_model_revision` 5 (the prices already in `charge.ts`; the first
correction stays free). One additive migration widens the CHECK. `NoCharge` stays for tests only. Refunds of a sweep are made
in vendor order, so two sweeps cannot lock vendors in opposite order.

**D2 Release.** Production accepts `sc-5g`, only with `f4`. `sc-5b` and `sc-5f` stay refused. The code default stays `sc-4f`.

**D3 Access.** `PHOTO_MODEL_VENDOR_IDS` and `PHOTO_MODEL_DETAILED_VENDOR_IDS` accept the single word `all`. Mixed with ids it
is refused at start. Empty stays nobody. Recommended live value: `all` for both; one id is the emergency fallback.

**D4 Forma text.** Mounted read-only from the checkout into `api`. It is not copied into the API image.

**D5 Library pack.** `matlib-pack` (test stack only) writes a folder: `pack.json` (every row with its licence fields, sha256 and
size of every map) and `maps/`. `matlib-load` runs from the API image through `infra/matlib-load.sh`: dry run by default;
`--yes` and the database name to write; every file hashed before the first write; objects written with `If-None-Match: *`; an
existing object must have the same hash; an existing row must be equal, else the load stops; nothing is updated or deleted; a
second run continues where the first stopped. Rows are written after their maps. Only `REVIEWED` rows of the pack may be pickable.

**D6 Which rows.** v1: the 39 reviewed rows and `leather.pearl` are pickable; `leather.even` is loaded, not pickable. v2: loaded
as `INGESTED`, never pickable, with `hidden` decided by a corrected rule. The round reads only `MATERIAL_LIBRARY_VERSION=v1`,
so v2 cannot change a model. The agent review of v2 and a general `variantOf` rule follow later and do not hold the go-live.

**D7 Masks: not live at first.** In the 11 recorded rounds with masks on, no region was refused or questioned by them, and in the four
rounds the owner approved they stopped early (`SLOW`). They did catch bad regions offline (53 against 35 of 68), so they are
worth adding later. Without `PERCEPTION_URL` no box is asked for and nothing fails. Code and weights of SAM 2.1 are Apache-2.0.

**D8 Image limits (`sc-5g` only).** The round's image limits count on top of its opening images above 8 (5 photos and 3 crops, what
they were made for): `extra = max(0, opening - 8)` is added to the nearly-full, hard, zoom and pass thresholds. The image data limit of
such a request rises to 20 MiB by an explicit request field, as `maxPromptTokens` does; other callers keep 12 MiB. The
"nearly full" line waits while a review's differences have no build yet, as the budget line does. The provider allows 600 images and 128 MB
a request (docs, 2026-12-22). Cost: about 0.25 to 0.30 USD more on a round that used to stop early; the round budget still holds.

**D9 Wrong boxes.** A pick that fails with photo regions is made once more without them; a finish that fails with patterns is made
once more without patterns. The build's own model stays the last resort.

**D10 Money ceilings.** Credits limit a vendor, so the vendor ceiling must not stop one who has credits. See 3.

## 3. Settings

Filled in with the measured numbers after the rehearsal.

## 4. Rehearsal

## 5. Runbook

## 6. Open points
