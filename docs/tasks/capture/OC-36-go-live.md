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
size of every map) and `objects/`. `library-load` runs from the API image through `infra/library-load.sh`: dry run by default;
`--yes` and the database name to write; every file hashed before the first write; objects written with `If-None-Match: *`; an
existing object must have the same hash; an existing row must be equal, else the load stops; nothing is deleted, and only review fields change, with `--update-review`; a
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

**D11 Admin credits.** `POST /admin/vendors/:id/credits/grants` and `/take-backs`, `GET /admin/vendors/:id/credits`: the money
admins only, a fresh proof of identity (`STEP_UP`), 1 to 1,000 a time, a reason, an idempotency key, the vendor lock, and an
audit entry in the same transaction. Granted credits never expire and are spent after the plan's; a refund goes back to the
grant it came from; only unspent granted credits can be taken back.

**D12 What a vendor's own act gives back (both reviews).** Other photos, a deleted product, a withdrawn set or consent follow the
cancel rule of 2026-12-14: credits come back only when no paid call was made. Failures of ours, an admin's end, a set that lived
its 30 days and a round held by a money ceiling are always given back.

**D13 No charge without room.** A start or a correction asks the money ceilings first and is refused with 503 `PHOTO_MODEL_PAUSED`
before anything is charged when the next call would not fit. A ceiling reached inside a round makes it wait; a cancel is then refunded.

**D14 A vendor's day.** A new round waits for the next UTC day, with 503 `PHOTO_MODEL_PAUSED` and before any charge, when three of the
vendor's rounds failed today after a paid call (`photo_model_round_failures`, kept a week), or when today's cost, the reserves of its
rounds under way and this round's reserve (3.20 USD first, 1.60 correction) pass `PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD`. A round under way
is never stopped. At 10 USD: about 4 detailed models one after another at 1.8 USD, 3 at once. Rounds that wait (for an answer or for
a monthly ceiling) hold their reserve too, over midnight as well.

**D15 Phone.** A run goes on without the app: the form lists the runs of this phone's five newest uploads and of the picked product, reads
them again every 15 s while one is being made and when the app comes back, and "Aç" follows one to the model. With too few credits
the shoot and the upload go on and only the start waits, except when the photos would end a run that is still live.

## 3. Settings

Names in `infra/.env.production`. "Now" was read on 2026-12-22.

| Setting | Now | Proposed | Why |
|---|---|---|---|
| `AI_MONTHLY_BUDGET_USD` | 100 | 200 | holds the two below |
| `AI_CHAT_MONTHLY_BUDGET_USD` | 60 | 60 | unchanged |
| `AI_CAPTURE_MONTHLY_BUDGET_USD` | 50 | 120 | builds and the judge |
| `AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD` | missing | 110 | about 60 detailed models at 1.8 USD |
| `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` | 5 | 40 | about 22 detailed models: more than 440 credits a month |
| `PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD` | missing | 10 | D14; proposed, not yet the owner's word; 0 = none, below 3.20 no detailed model starts |
| `S3_REVIEW_BUCKET` | missing | `renoda-review` | renders and drafts; the live asset key lists, writes, reads and deletes there (coordinator's test, 2026-12-22) |
| `MATERIAL_LIBRARY_VERSION` | missing | `v1` | the 40 reviewed rows |
| `PHOTO_MODEL_ENABLED`, `PHOTO_MODEL_DETAILED_ENABLED` | missing | `true` | |
| `PHOTO_MODEL_VENDOR_IDS`, `PHOTO_MODEL_DETAILED_VENDOR_IDS` | missing | `all` | one vendor id each in an emergency |
| `PHOTO_MODEL_DETAILED_PROMPT_VERSION`, `PHOTO_MODEL_FINISH_VERSION` | missing | `sc-5g`, `f4` | the approved pipeline |
| `STEP_UP` | `enforce` | `enforce` | money actions of an admin need a sign-in or password of the last 5 minutes |

The monthly ceilings were approved on 2026-12-22. The exact lines for `infra/.env.production`; none is secret:

```bash
# change these four lines that are already there
AI_MONTHLY_BUDGET_USD=200
AI_CHAT_MONTHLY_BUDGET_USD=60
AI_CAPTURE_MONTHLY_BUDGET_USD=120
AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD=40
# add these
AI_CAPTURE_BUILD_MONTHLY_BUDGET_USD=110
S3_REVIEW_BUCKET=renoda-review
MATERIAL_LIBRARY_VERSION=v1
PHOTO_MODEL_ENABLED=true
PHOTO_MODEL_VENDOR_IDS=all
PHOTO_MODEL_DETAILED_ENABLED=true
PHOTO_MODEL_DETAILED_VENDOR_IDS=all
PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5g
PHOTO_MODEL_FINISH_VERSION=f4
PHOTO_MODEL_VENDOR_DAILY_BUDGET_USD=10
PHOTO_MODEL_COMPLEX_LONG_CALLS=true
```

Nothing else is missing. The forma spec needs no line: `infra/docker-compose.prod.yml` sets `PHOTO_MODEL_FORMA_SPEC_PATH` and mounts
`infra/vendor/forma/spec-0.4.6.txt`, which comes with the repository at deploy. The photo bucket and its key are already in
`infra/.env.evidence` (`S3_EVIDENCE_*`), and `ANTHROPIC_API_KEY`, `SCULPT_RUNNER_TOKEN` and `BLENDER_RUNNER_TOKEN` in `infra/.env.production`
(names checked, values not read).

Measured cost of one detailed model: 0.5 to 1.9 USD (armchair 1.81; test products 0.51, 0.57, 0.85), plus 0.25 to 0.30 with D8.

## 4. Rehearsal

2026-12-22, on the ai-server, away from live: own containers, database, buckets and ports, a network without a way out, and a stub
that answers with saved model replies. No paid call. Final image `654c33a7b`; the live images of the day for the sidecars and the old build.

| Step | Result |
|---|---|
| Old build, then the new one with everything off | migration applied over the old schema, healthy in about 4 s, starts 503 |
| Library | v1 and v2 dry run, write, second run writes nothing, wrong sha256 refused; v2 took 63 s to local storage at 200 a second |
| Vendor with 0 credits on a plan without credits | start 403 `VENDOR_SCAN_CREDITS_EXHAUSTED`; vendor and moderator cannot give credits |
| Admin gives 40, repeats the key, takes 50, takes 40 | given once; 409 with 40 available; taken |
| Failed round | charged 20, given back 20 |
| Two starts at once | one accepted |
| Whole round | 9 photos, builds, reviewer's verdict with 6 differences, rebuild, `finish`, pick from the library, render: READY in 346 s with instant replies; the GLB (1.16 MB, 11 meshes, 2 textures) opened and its renders looked at: right shape, velvet and lacquer |
| No room under a ceiling | start 503 `PHOTO_MODEL_PAUSED`, nothing charged, no run |
| Off switch in the middle of a round | no AI call while off, credits kept, the round went on to READY after the switch came back |
| Free correction | charged 0; it ended `DRAFT_UNUSABLE` because the saved replies do not fit a correction; the first version stayed. A successful one: second rehearsal below |
| Rollback | old build with the new settings refuses to start and names them; without them it is healthy on the new schema and answers 503 |
| Step 9 queries | no round in progress; no charge without a model |

Second rehearsal, the same day, on a stack made the same way (images of `078e5b5f5` and `08cbab562`), with saved replies written for corrections:

| Step | Result |
|---|---|
| 12 photos, 22.5 MB in one request, through Caddy with the live `infra/Caddyfile.tunnel` | 201 in about 0.4 s on the browser host and on the phone host |
| Free correction with 0 credits | charged 0, version 2 READY in 178 s, with the thinner front feet that were asked for |
| Second correction with 0 credits, then with 5 | 403 and nothing charged; then charged 5, balance 0, version 3 READY in 180 s |

Not rehearsed: R2 itself, Cloudflare's own upload limit (the request is 22.5 MB, at most about 24 MB), the web pages and the phone against
this stack. The pause of D14 was tested against a real PostgreSQL (73 checks), not in the stack.

Known red on this machine, on `origin/main` too (`9614b57bf`, run in its own checkout): the same 7 API tests in `photo-model-builder.spec.ts` (1),
`photo-model.runner.spec.ts` (1) and `photo-model.runner.frame.spec.ts` (5), all because a worker thread cannot load a `.ts` file here; and the lint error
`no-useless-assignment` on `unfitted` in `apps/api/src/photo-model/agent-loop.ts` (line 1632 there, 1702 here).

## 5. Runbook

The owner runs every step. `c` is the compose helper of `docs/ops/deploy-ai-server.md`, from `/srv/renoda/app` with `IMAGE_TAG` exported.

**Before**
1. The credit sentences and the waiting time are released (`VENDOR_CREDIT_SENTENCES_RELEASED`, approved 2026-12-22). Ship the new phone
   build too; an older build shows neither the price nor a readable refusal.
2. The bucket `renoda-review` exists. Check once in Cloudflare that it has no custom domain and that its r2.dev address is off.
3. Bring the branch to GitHub from the Mac (the server's key is read-only):
   ```bash
   # server
   cd /home/ulas/work/object-capture && git bundle create ~/oc36.bundle origin/main..feature/oc33-run56 && git bundle verify ~/oc36.bundle
   # Mac, in a clone of the repository
   scp ulas@ai-server:oc36.bundle . && git fetch origin && git fetch oc36.bundle feature/oc33-run56:feature/oc36-go-live
   git push origin feature/oc36-go-live && gh pr create --base main --head feature/oc36-go-live
   ```
   Merge after CI is green.

**Deploy, everything still off**

4. Note the running tag for a rollback (2026-12-22: `93df150f650b`) and take the manual backup with a restore check:
   `docs/tasks/catalog/CV2-05h-ops-runbook.md` 1.3 and 1.4.
5. Leave the photo-model lines out of `infra/.env.production`, then `infra/deploy.sh origin/main`. It applies two additive
   migrations (`20261222120000_vendor_credit_grants`, `20261222150000_photo_model_round_failures`). The `migrate` step downloads Prisma's engine, so the server needs the internet.
6. Load the library, a dry run before each write (v2 takes about 10 minutes; a stopped run is repeated):
   ```bash
   P=/home/ulas/work/oc27-tmp
   infra/library-load.sh $P/library-pack-v1 79c6dc176ceb2107c21d3cd060a69464b087fa431d0b3859409c24bcb6b4545d         # then again with --yes
   infra/library-load.sh $P/library-pack-v2 2b2f159ec59168affb1fee88750b6f75a3bbdb4687e48a9b99dd3f806998e55f         # then again with --yes
   ```
   Expected: v1 41 rows and 108 objects (6.3 MB); v2 2,872 rows and 11,540 objects (912 MB).

**Switch on**

7. Put the block of section 3 into `infra/.env.production` and run `infra/deploy.sh origin/main` again.
8. Verify: `c logs api` has no `forma` warning and no `Photo model enabled but idle`; the admin page of a vendor shows Krediler; give 20
   credits to one vendor; that vendor sees price and balance, uploads photos and starts; the balance drops by 20; the model is READY after
   9 to 28 minutes and looks right; the AI use of the product stays between 0.5 and 2 USD.

**Emergency off:** `PHOTO_MODEL_ENABLED=false` and `infra/deploy.sh origin/main`. No start is taken and no paid call is made; a round in
progress waits with its credits and goes on when the switch is back.

**Rollback to the old build**

9. The old build does not know `sc-5g` or `all` and never gives credits back, so:
   1. wait until no round is in progress (starts cannot be closed while rounds go on, so pick a quiet hour):
      `SELECT id, status, step FROM photo_model_runs WHERE status IN ('PENDING','RUNNING','WAITING_WORKER','WAITING_BUDGET');`
   2. remove the photo-model lines from `infra/.env.production`, or the old API refuses to start;
   3. `infra/deploy.sh 93df150f650b`. The migrations stay; the old build runs on them.
   4. list charges whose round made nothing, and give those credits back by hand once the new build is back:
      ```sql
      SELECT s.vendor_id, s.kind, s.amount, r.id AS run_id, r.status, r.failure_code
      FROM vendor_scan_spends s JOIN photo_model_runs r ON s.operation_key LIKE 'pm-' || r.id || '-%'
      WHERE s.kind LIKE 'photo_model_%' AND s.status = 'SPENT' AND NOT EXISTS (
        SELECT 1 FROM photo_model_versions v WHERE v.run_id = r.id AND v.status = 'READY' AND s.operation_key = 'pm-' || r.id || '-' || v.round_id);
      ```
      Rows ended by the vendor (`CANCELLED_BY_VENDOR`, `SET_REPLACED`, `PRODUCT_GONE`, `CONSENT_WITHDRAWN`) may be right as they are (D12).

## 6. Open points

- **Sentences not yet approved** (`PHOTO_MODEL_LATER_SENTENCES_RELEASED`, false; the vendor reads the older line meanwhile). Phone, when a start is
  refused: "Model hazırlama şu anda duraklatıldı. Daha sonra yeniden dene.", "Bu ürün için süren bir model çalışması var.",
  "Fotoğraflar şu anda yükleniyor. Yükleme bitince yeniden dene."; until then a line with a code. Web and phone, under "Detaylı":
  "10–30 dakika sürer; oyma, kavis ve profilleri de çizer."; until then "Biraz daha uzun sürer; …".
- **FAST** keeps "birkaç dakika": its time was not measured. FAST rounds of added photos are free (up to 6).
- **Phone:** nobody is told by push or e-mail when a model is ready. The phone was tested with unit tests only, not on a device.
- **Two checkouts of one product** and a photo replacement at the same moment can deadlock; one then gets a 503 and must upload again.
- **Loader:** its container holds the app's database user and asset token.
- **Materials screen:** `GET /vendor/materials` is ready, the screen is not. v2 rows are not AI-pickable: the agent review and the
  general `variantOf` rule are not done.
- **Consent:** the AI disclosure (`ai/tr/v1` 3.6) and the seller annex (2.4, art. 6) speak of checking models, not of building them from photos.

## 7. First live round (2026-12-22) and OC-38

An office chair from the owner's phone (10 photos, tier COMPLEX) ended `DRAFT_UNUSABLE` after six minutes and 0.83 USD; the credits came
back. Opus ran into the 16 000-token limit twice in a row before its first `measure`. The paid tests had `PHOTO_MODEL_COMPLEX_LONG_CALLS`
on (20 000 tokens, 300 s); section 3 had left it out. It is set on the live server since that evening.

OC-38 (`sc-5g` only): three cut-off answers in a row are allowed instead of one. After the first the agent is told to decide one step and
start with the main bodies; after the second its next call runs at low effort; a kept answer starts the count again. Older versions are
unchanged. Checked with scripted answers only, not yet with a paid round.

## 8. Second release (OC-37, OC-39, OC-40), 2026-12-22

Owner's approval of 2026-12-22 covers the OC-37 sentences and mails, the OC-39 fixes, the OC-40 labels and the deploy. Order:

1. Merge to `main`; no photo-model run may be under way.
2. Manual database backup (one new table, `photo_model_notices`; expand only, the old build runs with it).
3. Live settings: `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5h` (each photo's view named to the agent), `PHOTO_MODEL_VENDOR_MAIL=true`.
4. `infra/deploy.sh origin/main`; then the panel's product list, one model page and the start-up log.
5. The phone build comes later, after the review findings of OC-40 are fixed. An older app works with this server.

Back: the old build does not know `sc-5h`: set `sc-5g` again before going back. Runs started under `sc-5h` meanwhile must be over.
