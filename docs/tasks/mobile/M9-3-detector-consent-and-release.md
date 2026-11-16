# M9-3: detector consent, privacy notice, account deletion, and the Release gate

Status: **draft rev 3** (2026-11-10). Rev 3 adds a fourth, separate, optional `TRAINING` consent (owner decision
2026-11-10, Q7): §0 G-7, §1 D14, §2 T8/L13, §3, §4, §7, §8, §9, §10, §13. Rev 2: Rev 2 applies the independent privacy review (APPROVE WITH CHANGES: BLOCK 1–3,
SHOULD 4–14, NIT 15–17). It also applies the owner's decision "bunları da ekleyelim": the privacy page, account deletion
and server purge on withdrawal are now phases of M9-3 (§6–§8). No code is changed by this document.

The Turkish drafts are in `M9-3-consent-texts-tr.md`. **Every legal statement is a draft for a lawyer. None of it is
legal advice.**

Owner instruction (2026-11-10, `M9-2-home-capture-detector-spec.md:37-40`): "prepare the documents the legal review
needs, have them accepted in the app, then move the home/room object detector to the Release build."

Order enforced:
1. documents (T1–T8);
2. lawyer;
3. **T1 published at `/privacy`**;
4. consent screens;
5. Release.

Consent does not settle the weights question (§5.3).

## 0. What the code does today (verified 2026-11-10)
- **Consent store.** The model is `UserConsent {type, grantedAt, withdrawnAt, textVersion}`
  (`apps/api/prisma/schema.prisma:178-189`), with types `PRIVACY | CAPTURE | CAMERA | MARKETING` (`:171-176`).
  - Rows **cascade-delete with the user** (`:186`).
  - `text_version` was added as nullable (`migrations/20261011120000_consent_text_version/migration.sql:1`).
- **Versions.**
  - CAPTURE requires v2 (`apps/api/src/users/consent.ts:3`); the latest is v3, and colours need v3 (`:12-13`).
  - `isCurrentConsent` means "not withdrawn and version ≥ required" (`:8-10`).
- **Grant.** CAPTURE is recorded only inside the room POST (`rooms/rooms.service.ts:214-235`). Colours have their own
  version check there (`:228-231`).
- **Read.** `/me` returns `consents[]` and `consentRequirements: {CAPTURE}` (`users/users.controller.ts:61-62,127-133`;
  `users/dto/me.response.ts:16-25`).
- **Withdraw.** `POST /users/me/consents/capture/withdraw` only sets `withdrawnAt` (`users.controller.ts:146-156`).
  The **phone** then purges raw scans and crop sidecars (`mobile/src/capture/rawScans.ts:89-114` →
  `RoomScanStore.swift:235-254`). This is client-driven: it runs when a signed-in app renders `/me`.
- **Phone UI.**
  - Consent text `capture.tsx:135` and checkbox `:168-174`.
  - Change list `:50-55,131-132`.
  - Settings `settings/index.tsx:22-43`.
  - Pinned text version `mobile/src/i18n/index.ts:11-12`.
- **Registration.** PRIVACY is stored with **no text version** (`auth/auth.service.ts:91-94,119,202,279`). The DTO says
  "KVKK privacy notice accepted" (`auth/dto/auth.dto.ts:36-39`).
- **Generated 3D models (M9-1c).**
  - A captured object may carry `generatedModel {key, source, fit}`. The key is `gen/<uuid>/<uuid>.glb`, served from
    `ASSET_PUBLIC_URL + key`, so it sits **in the public asset bucket** (`packages/scene-schema/src/index.ts:112-121`;
    `rooms.service.ts:1022-1035`).
  - The trial writes them with `tools/m9-match gen place` (local DB + MinIO, `tools/m9-match/README.md:87`).
- **Audit.** `AdminAuditLog` is append-only and has **no FK to users** (`schema.prisma:1818-1832`). Its writer is
  admin-only, with an `actorId` (`apps/api/src/audit/audit.service.ts:9-40`).
- **Gaps:**
  - **G-1.** `/privacy` is a placeholder (`apps/web/src/router.tsx:220`). The phone links to it
    (`account/PrivacyConsent.tsx:19`, "KVKK aydınlatma metnini", `mobile tr.json:85`). The web checkbox says "okudum ve
    kabul ediyorum" (`apps/web/src/i18n/locales/tr.json:178`).
  - **G-2.** There is no account deletion (`object-crops.service.ts:221-222`). The app says "write to support"
    (`mobile tr.json:721`).
  - **G-3.** CAPTURE withdrawal does not purge server crops. The sweep covers 30 days, deleted rooms and accounts, and a
    removed flag (`object-crops.service.ts:241-255`; `admin-users.controller.ts:333`).
  - **G-4.** The CAPTURE v3 text says images "saklanmaz ve gönderilmez" (`mobile tr.json:1105`). That is untrue for
    crop accounts under the test waiver (`M9-00-plan.md:462-466`).
  - **G-5.** **No purge path reaches generated models.**
    - `purgeUser` and `purgeRoom` match only `CROP_KEY = ^u/…/rooms/…/crops/` (`object-crops.service.ts:20,207-226`).
    - Room delete is a soft delete, plus a crop purge only (`rooms.service.ts:675-688`).
    - `gen/…glb` objects and `generatedModel` fields survive every trigger.
  - **G-6.** There is no age gate at registration (`auth.dto.ts`, `PrivacyConsent.tsx`).
  - **G-7 (new).** There is no training consent and **no training store yet**. Nothing in the app, API or `tools/` may
    feed user data into a training set until §3.5 and the §7 hook exist.

## 1. Data inventory
| # | Data | Kept where | Leaves phone? | Retention | Deleted by | Source |
|---|---|---|---|---|---|---|
| D1 | Camera frames, depth maps | memory, one consumer call | **never** | none | n/a | `M9-1d-roomplan-first-detector-spec.md:306-308`; `M9-2…:583-589` |
| D2 | Votes, clusters, depth scalars, world points | raw-scan `detector` block / home `detector-<i>.json` (native-only) | no (single-room raw scan is shareable) | 14 days | prune, delete, withdrawal (client-driven) | `M9-1d…:306-320`; `RoomScanStore.swift:12`; `M9-2…:359-363` |
| D3 | **Camera poses**, intrinsics, live snapshots | as D2 | as D2 | 14 days | as D2 | `M9-1a-2-security-review.md:33-35`; `M9-1d…:309-311,320`; `M9-2…:631-634` |
| D4 | Detector/manual boxes (M9-7b S2: and their capture-quality numbers: best score, observation count, per-axis size status, where the yaw came from, a wall-relative bottom height; numbers about a box only, no image, pose or session coordinate. Boxes and these numbers stay after a DETECTOR withdrawal, pending lawyer L7) | server room document | yes | room lifetime | room delete; account deletion (§8) | `scene-schema/src/index.ts:101`; `room.dto.ts:353` |
| D5 | Colour codes | server room | yes | room lifetime | room delete; `saveColors:false` | `rooms.service.ts:228-231` |
| D6 | **Crops** (MATCH ≤ 8×200 KB, GEN ≤ 4×1 MB per object) | phone `object-crops/…` or `<session>/crops/`; private R2 `u/<user>/rooms/<room>/crops/` | yes, flagged | phone 14 days; server 30 days | room delete, flag removal, sweep, script; phone withdrawal | `object-crops.ts:4-20,29-31`; `RoomCropStore.swift:6-8`; `object-crops.service.ts:207-255` |
| D7 | GEN metadata: pose + intrinsics per view | next to D6 | yes | as D6 | as D6 | `RoomCropGen.swift:73-100`; `M9-2…:635` |
| D8 | Crops at **fal.ai** (USA) | fal storage and queue | yes, abroad | inputs 7 days, **not deletable**; outputs and payloads "where the API allows" | `gen purge` | `m9_match/gen/fal.py:25,119-128`; `gen/cli.py:212,222` |
| D9 | Model weights (not personal data) | R2 → phone `Application Support/detector` | downloaded | until flag removal or sign-out | `clearDetectorModel` | `detectorModel.ts:92-98`; `M9-1a-2-security-review.md:26-28` |
| D10 | Home trajectory, derivable from placements + D7 | server | derived | as D6 | as D6 | `M9-2…:637-640` |
| **D11** | **Generated GLB** and `generatedModel` field | public asset bucket `gen/<uuid>/<uuid>.glb` (unguessable but public URL) + room document | yes | **undefined today** | **none today (G-5)** | `scene-schema/src/index.ts:112-121`; `rooms.service.ts:1022-1035` |
| D12 | **Operator-local copies**: crops downloaded for MATCH/GEN, MATCH scores and reports, fal outputs, ledgers | the operator's Mac (`tools/m9-match` data dir) and the ai-server | n/a | **undefined today** | manual | `tools/m9-match/README.md:5,85-89` |
| **D14** | **Training sets** (future): per item, a raw item (photo, scan, crop, pose) copied from D2/D3/D6/D7 plus `user_hash` and consent version; trained models (not personal data in themselves, but see L13) | the ai-server, the owner's own GPU machine in Turkey | no (no third-party provider is used for training) | while `TRAINING` is active; raw items removed on withdrawal or account deletion; **models kept** | the §7 training-set hook (**does not exist yet**) | §3.5 |
| D13 | **Backups and logs**: DB backups (manual, before live data changes), any R2 versioning, Cloudflare edge/request logs, API request logs, signed-URL access logs | ai-server, backup media, Cloudflare | yes (Cloudflare) | **[to set]** | expiry | `AGENTS.md` (manual backup rule); `infra/Caddyfile.tunnel:1-11` |

**Who sees crops (fixes BLOCK 1):**
- the user, in the app;
- **Renoda operators** running MATCH and GEN in `tools/m9-match`, for quality checks;
- **fal.ai**, for GEN;
- infrastructure: Cloudflare R2 as the store, and the ai-server operator.

T1 and T3 now say this.

**Incidental content in D6, D8 and D11:** people, faces, children, screens, documents, photos, mail, religious or medical
items (`M9-2…:641-645`). There is no blur pass.

**Minimisation (SHOULD 12).**
- The per-view **pose upload (D7)** is challenged. GEN needs it only to fit the generated mesh into the box.
- Proposal: upload only the azimuth bin plus a pose relative to the object, never a world pose. That breaks D10.
- The architect decides; T3 is written for the current behaviour.
- **A face blur or a per-crop review step** is a precondition before anyone beyond the team (Q1-b).

**Processors and transfers** (verify each; see L5 and L10):
- **Cloudflare**: the tunnel terminates TLS (`infra/Caddyfile.tunnel:1-4`), and R2 holds D6, D7, D9 and D11
  (`private-storage.service.ts:59`). The location is not verified.
- **fal.ai** (USA): D8.
- **The ai-server**: application host and operator (`infra/docker-compose.prod.yml:4`).
- **Anthropic** (AI assistant, `ai/ai.client.ts:1`) and the mail provider are for the general notice; not checked.

## 2. Documents (`M9-3-consent-texts-tr.md`)
Each carries "TASLAK — avukat onayı gerekir" and an id `<TYPE>:v<n>:<locale>`.
- **T1.** KVKK aydınlatma metni, published at `/privacy` (§6).
- **T2.** DETECTOR consent.
- **T3.** OBJECT_PHOTOS consent (store, upload, operator review).
- **T3b.** **OBJECT_PHOTOS_GEN consent** (the fal.ai transfer abroad; SHOULD 4).
- **T4.** Scan-start notice.
- **T5.** Withdrawal texts.
- **T6.** CAPTURE v4.
- **T7.** Account deletion texts.
- **T8 (new).** **TRAINING consent** (fourth, separate, optional; use of scans and object photos to train Renoda's own
  models; plain statement that already trained models are kept).

**English (NIT 17):**
- Each text has an English rendering in `en.json`, with its own sha256 entry `(type, version, 'en')`.
- The Turkish text is the legally binding one; the lawyer confirms.
- A version bump changes both locales together.

**Legal-basis sketch (not a conclusion):**
- D4 manual boxes and D5 colours: contract (5/2-c).
- D2–D4 detector: proposed açık rıza (T2); 5/2-c or 5/2-f could fit (L2).
- D6, D7, D10 and operator review: açık rıza (T3).
- D14 training sets: açık rıza (T8), separate and optional. Whether explicit consent is required, or another basis could
  fit, is open (L13).
- D8 and D11 generation via fal.ai: açık rıza (T3b) plus an Art. 9 transfer basis.
  - Law 7499 (in force 1 June 2024, as I understand it) allows: adequacy; safeguards such as standard contracts notified
    to the Board; or narrow exceptions, with explicit consent for occasional transfers only.
  - **I am not sure of the current secondary rules (L5).**

**Lawyer questions:**
- **L1.** Who is the controller? VERBİS registration or exemption?
- **L2.** Is açık rıza needed for D2–D4? Is one screen with separate controls acceptable?
- **L3.** Incidental third parties and children: is a notice enough, or are blur and review required before customers?
- **L4.** Can objects make D6 special-category data (Art. 6)?
- **L5.** What is the Art. 9 basis for fal.ai and Cloudflare? Is SCC notification needed, and by when? Is a separate
  consent for the transfer right?
- **L6.** fal inputs cannot be deleted for 7 days after a withdrawal. Is disclosing that acceptable?
- **L7.** Are the retention periods right: 14 / 30 days, room lifetime, D11, D12, D13? Must detector boxes go on
  withdrawal?
- **L8.** "okudum" instead of "kabul ediyorum"? What should happen to existing PRIVACY rows with no version (§6.3)?
- **L9.** What is the deletion deadline, and how long may consent evidence be kept after deletion (§8.3)?
- **L10.** Is a DPA needed per processor?
- **L11 (new).** There is no age gate. Is a minimum age or age declaration needed? How should minors' data be handled?
- **L13 (new).** Training consent (T8):
  - What is the legal basis, and is explicit consent (açık rıza) required, or could another basis fit?
  - May Renoda keep **already trained models** after a TRAINING withdrawal or account deletion, given they cannot be
    "untrained"? Is the T8/T1 wording ("silinmez ve yeniden eğitilmez") acceptable?
  - What anonymisation standard would let items be kept instead of deleted? Home interiors are hard to anonymise
    (faces, family photos, documents, floor plans). Until the lawyer confirms a method, nothing is kept.
  - Minors: how are minors' data handled in training (L11)?
- **L12 (new).** T1 rights list: is the Art. 11 duty to notify third parties of corrections and deletions correctly
  described? Does the right to object to an adverse result of automated analysis apply to detection and matching?

## 3. Consent model
### 3.1 Types and versions
- **New types** (four), each a separate row and separately withdrawable:
  - `DETECTOR`;
  - `OBJECT_PHOTOS`, which requires DETECTOR;
  - `OBJECT_PHOTOS_GEN`, which requires OBJECT_PHOTOS;
  - `TRAINING` (new, fourth): **optional, never a condition of using the app, and independent** of the other three (no
    prerequisite; declining changes nothing else). See §3.5.
- **`consent.ts`** becomes per-type tables:
  - `CONSENT_REQUIRED = {CAPTURE:2, DETECTOR:1, OBJECT_PHOTOS:1, OBJECT_PHOTOS_GEN:1, TRAINING:1}`;
  - `CONSENT_LATEST`, with CAPTURE at 4;
  - both behind one DI token. `CAPTURE_CONSENT_REQUIRED_VERSION` stays as an alias.
- **Re-consent rule (SHOULD 7):**
  - A **material** text change raises `required` to the new version. Every user with an older active row then gets
    `CONSENT_REQUIRED` and is asked again.
  - A non-material edit raises only `latest`.
  - The lawyer and owner classify each change. The PR states it.
  - Tests inject `required` (not `latest`) through the DI token, as `consent.ts:1-3` does.
- **Evidence columns** (additive): `text_sha256`, `locale`, `client`.
  - The phone sends the sha256 of the rendered string.
  - The API checks it against a server table `(type, version, locale) → sha256`. An unknown hash is a 400.

### 3.2 API outline
- **Migration:** `ALTER TYPE "ConsentType" ADD VALUE` ×4, plus the evidence columns, plus `consent_evidence` (§8.3).
  Dev and e2e first; live only on the owner's go.
- **`POST /users/me/consents/:type`** for `DETECTOR | OBJECT_PHOTOS | OBJECT_PHOTOS_GEN | TRAINING`.
  - Body: `{textVersion, textSha256, locale}`.
  - Guards: `@CustomerOnly`, throttled per user.
  - Errors (NIT 15):
    - 400 `VALIDATION_FAILED` for a bad version or hash;
    - 409 `CONSENT_PREREQUISITE` when a prerequisite is missing;
    - 403 `DETECTOR_DISABLED` without `ROOM_DETECTOR` while test-only (Q1).
  - Idempotent.
  - Writes a `consent_evidence` event (§8.3).
- **`POST /users/me/consents/:type/withdraw`** generalises `users.controller.ts:146-156`. It cascades to dependent types,
  writes evidence, and runs the server purge of §7.
  - It returns **`202 {purge: 'done' | 'pending'}`**: `pending` when a bucket delete failed and the sweep will retry
    (SHOULD 8).
  - The old capture path stays as an alias.
- **Gates (enforced):**
  - `DetectorAccountGate` (`detector-account-gate.ts:20-34`) gains a consent requirement:
    - the model endpoint needs DETECTOR;
    - crop PUT, list and delete need OBJECT_PHOTOS. Delete is always allowed for the owner (`object-crops.service.ts:65`);
    - a GEN-kind crop PUT needs OBJECT_PHOTOS_GEN;
    - **TRAINING gates nothing in the app**: no endpoint is refused without it. It gates only the training pipeline
      (§3.5).
  - Missing consent returns **403** `DETECTOR_CONSENT_REQUIRED` / `CROPS_CONSENT_REQUIRED`.
  - These are re-read on every call.
  - **Only these two are real server guarantees.**
- **Tripwire, not a guarantee (SHOULD 5):**
  - `createCapture` rejects `source:'DETECTOR'` boxes without DETECTOR consent (400), like the colour check
    (`rooms.service.ts:228-231`).
  - A modified client can still send the same boxes as `MANUAL`.
  - This catches our own client's bugs and nothing more. The M9-2 B2 retry handles it on the phone.
- **`/me`:** `consentRequirements` gains the four types (additive).

### 3.3 Phone flow
- **Single-room capture (M9, `app/rooms/capture.tsx`)**, for `ROOM_DETECTOR` accounts:
  - optional cards below the CAPTURE block: T2, then T3 once DETECTOR is current, then T3b once T3 is current;
  - a **separate fourth card (T8, TRAINING)**, shown on its own and never as a step or condition of the other cards; a
    user may grant it without or with any of the others;
  - each card has its own "İzin ver" / "Şimdi değil";
  - **declining means scanning without the detector, crops or GEN** (`capture.ts:51-53`);
  - accepting calls the grant endpoint, then `syncDetectorModel` (`detectorModel.ts:92`);
  - **the cards are shown only once `/privacy` serves T1** (BLOCK 3): a build constant and an e2e check.
- **Home capture (P3):** the same component.
  - P3 replaces its `__DEV__` gate (`renoda-roomplan/apps/mobile/src/capture/capture.ts:38,49,55`) with
    `readiness !== 'off' && current('DETECTOR')`.
  - Crops also need `HOME_OBJECT_CROPS` and OBJECT_PHOTOS. GEN also needs OBJECT_PHOTOS_GEN.
- **T4** is shown before every detector scan. It is not stored.
- **Client gates:**
  - `syncDetectorModel` clears the model without DETECTOR (`detectorModel.ts:96`);
  - `objectCropUpload` (`:74`) needs OBJECT_PHOTOS, and GEN needs OBJECT_PHOTOS_GEN;
  - native gets `crops:false` otherwise.
- **Settings:** a row per type (four, TRAINING included), showing the date and "İzni geri çek" (T5).
  - The **phone purge is client-driven** (SHOULD 9), like `usePurgeWithdrawnRoomScans` (`rawScans.ts:89-114`, 5-minute
    skew).
  - It runs on the next signed-in launch on that phone. A phone that is never opened again keeps local files until the
    14-day prune (`RoomScanStore.swift:12`) runs at the next app start.
  - T5 says so. The server side (§7) does not depend on the phone.

### 3.4 CAPTURE v4
- T6 says that recognition and photos are separate optional consents. This fixes G-4.
- **Required stays at 2.** v3 users never get crops without OBJECT_PHOTOS, so v3 stays true for them. Non-material
  under §3.1, pending the lawyer.

### 3.5 TRAINING consent (new, owner decision 2026-11-10)
- **Type and evidence:** `TRAINING` is versioned (`TRAINING:v1:tr`, plus `en`) with a text sha256, and is granted and
  withdrawn like the others in §3.2 (same endpoints, evidence columns and `consent_evidence` events).
- **Optional by construction:** it is never required to use the app. No screen, endpoint or feature is blocked, reduced
  or slowed when it is missing or declined. A decline is not stored as a negative record; the card just stays closed.
- **Only data collected while TRAINING was active** may enter a training set. The pipeline compares the item's
  collection time with the consent interval `[grantedAt, withdrawnAt)` for the current version, and skips anything
  collected earlier or later. A new material version (§3.1) needs a fresh grant before new items count.
- **Per item, the set records** the `user_hash` (the same HMAC as §8.3, so it can be purged by user without storing an
  id) and the **consent version** (and text sha256) under which it was collected. No name, email, IP or device id.
- **Where training happens:** only on the ai-server, the owner's own GPU machine in Turkey. **No third-party provider
  (fal.ai or other) receives user data for training.** A later version of T8 and T1 would have to say so and ask again.
  This is separate from GEN (§1 D8), which uses fal.ai for generation only, with its own consent.
- **On TRAINING withdrawal or account deletion:**
  - raw items (photos, scans, crops, poses) are removed from the training sets and from storage (§7 hook);
  - **models already trained are kept.** T1, T8, T5 and T7 say this plainly. Nothing promises removal from a trained
    model (L13);
  - an item may be kept only if it is truly anonymised, and **only after the lawyer confirms the method** (L13). Home
    interiors are hard to anonymise: faces, family photos, documents and floor plans. Default: delete, keep nothing.
- **The training store does not exist yet.** It is a **future hook** the training pipeline must implement before it
  uses any user data (§7). Until then, TRAINING can be collected as a consent record only and nothing reads user data
  for training.

## 4. Withdrawal and purge cascade (summary; implementation in §7, §8)
| Trigger | Phone (client-driven) | Server |
|---|---|---|
| OBJECT_PHOTOS_GEN withdrawn | stop GEN | D11 GLBs + `generatedModel` removed; operator D12 GEN files deleted; fal outputs purged; fal inputs expire in ≤ 7 days |
| OBJECT_PHOTOS withdrawn | crop folders | the GEN row above + all D6/D7 crops; operator D12 MATCH files |
| DETECTOR withdrawn | the above + model + detector blocks/sidecars | the above; detector boxes stay (Q4) |
| TRAINING withdrawn | none (consent only) | raw items of that user removed from training sets and their storage (**future hook**, §7); **trained models kept**; nothing else changes |
| CAPTURE withdrawn | raw scans + crop sidecars (today) | **new:** as OBJECT_PHOTOS |
| Flag removed | model at next `/me` | as OBJECT_PHOTOS (today: crops only) |
| Room delete | — | crops (today) **+ D11 of that room** |
| Account deletion | sign-out wipe (§8) | everything (§8), **including training-set removal (future hook); trained models kept** |

## 5. Release gate and model weights
### 5.1 Today
- **Single room:** the detector is compiled into Release, and the model is a **runtime download** for flagged accounts
  (`detectorModel.ts:92-108`, `capture.ts:49-53`, `M9-1a-detector-production.md:203-257`). That is option C of
  M9-2 §5.4.
- **Bundling:** `DetectorReleaseGuard.sh:3-17` forbids bundled weights in any `*Release*` configuration
  (`DetectorReleaseGuardTests.py:24-34`).
- **Home:** gated on `__DEV__` (roomplan `capture.ts:38,49,55`; `homeCapture.ts:143`).

### 5.2 New rule: "never without the current consent version"
- **Bundling stays forbidden.** The guard and its test are unchanged.
- **Jest `startCapture`:**
  - `detector` goes to native only with readiness on **and** DETECTOR current;
  - `crops` only with OBJECT_PHOTOS;
  - GEN only with OBJECT_PHOTOS_GEN;
  - cases: withdrawn, outdated, missing, with `__DEV__=false`.
  - This is the guard. The brittle static check for "one detector expression" is dropped (SHOULD 14).
- **API e2e:** 403 without consent on the model endpoint and on crop PUTs; 400 on DETECTOR boxes (tripwire); success
  after the grant; the purge after withdrawal.
- **P3:** the home Release guard asserts that no `__DEV__`-only detector branch remains after its flip.

### 5.3 Weights: consent does not decide this
| Option | Exposure | Fit |
|---|---|---|
| **C. Runtime download (exists)** | flagged, consenting accounts; extractable from their cache | **Recommended**: built and reviewed (`M9-1a-2-security-review.md:8-35`) |
| B. `ReleaseInternal` bundle | every TestFlight binary | not needed |
| App Store bundle | anyone unpacking the IPA | **rejected** while `INTERNAL_TEST_ONLY` |

- **Licence:** the weights are `licenceStatus = INTERNAL_TEST_ONLY`, and the training-data review (grey-licence teacher
  labels, CC BY-SA, decision 16.4) is open (`M9-1a-detector-production.md:25-27,165,200-202,371`). Shipping beyond the
  team needs it `CLEARED`. User consent does not cure a training-data licence problem.
- **App Review:** I am not sure how guideline 2.5.2 treats a downloaded Core ML model. Disclose it in the review notes.

## 6. Phase 3P: privacy policy page (owner scope, BLOCK 3)
### 6.1 Web
- **New** `apps/web/src/pages/legal/PrivacyPage.tsx`, routed at `privacy`. It replaces the placeholder at
  `router.tsx:220`.
  - It is public (no auth) and also mounted outside the app shell, so the phone can open it without signing in.
  - It also serves `/privacy/v/:version` for old versions.
- **Content source:** `packages/legal/` (new; workspace package, no runtime deps). It holds
  `documents/privacy/tr/v1.md`, `en/v1.md` and `index.json` with `{type:'PRIVACY', version, locale, sha256, effectiveAt}`.
  - The page renders the Markdown with the web app's existing renderer, or a minimal headings/lists/links renderer if
    none exists. Not checked.
  - Version and effective date are shown at the top.
- **The same package** also holds T2–T7, so the API hash table (§3.1) is generated from it with one source. A test
  fails if a phone i18n string's sha256 differs from the package.

### 6.2 API and phone
- **`GET /legal/documents/:type/current?locale=`** (public) returns `{version, sha256, url}`. `/me` gains
  `consentRequirements.PRIVACY`.
- **Phone:** `PrivacyConsent.tsx:19` opens `${WEB_URL}/privacy?locale=<lang>`, and the consent cards link to the same
  page.
- **Registration:**
  - wording "KVKK aydınlatma metnini okudum" (L8);
  - the request sends `privacyVersion`;
  - the PRIVACY row stores `textVersion` and `text_sha256` (`auth.service.ts:91-94,119,202,279`).

### 6.3 Existing PRIVACY rows (no version)
- They are **acknowledgements of a notice that did not exist**.
- Proposal, for the lawyer (L8):
  - treat them as version 0;
  - after T1 is published, show a one-time "Aydınlatma metni yayımlandı / güncellendi" sheet at next sign-in;
  - record the view as a PRIVACY v1 row.
- It does not block use: it is information, not consent.

### 6.4 Tests
- Web: the route renders without auth, and the versioned URL works.
- Package: the hash index matches the files.
- API: the documents endpoint returns the current version.
- Registration: the row gets version and hash.
- Phone: the link uses the locale; the sheet appears once for version-0 users.

## 7. Phase 3W: server purge on withdrawal (owner scope; fixes G-3, G-5)
- **`apps/api/src/capture/object-crops.service.ts`:**
  - `purgeUser(userId, {kinds})` gains a `GEN` kind;
  - new `purgeGenerated(userId, roomId?)` for D11:
    - lists the user's rooms, removes each `capturedObjects[].generatedModel`;
    - deletes `gen/…glb` from the **asset** bucket;
    - only for keys referenced by that user's rooms (`GENERATED_MODEL_KEY`, `scene-schema/src/index.ts:117`), and
      only where no other user's room references the same key;
  - the order is objects first, then the document fields, then the rows, as `purgeScope` does
    (`object-crops.service.ts:188-205`);
  - room delete (`rooms.service.ts:687`) also calls `purgeGenerated(userId, roomId)`.
- **The sweep** (`:246-253`) gains these conditions:
  - no current OBJECT_PHOTOS;
  - no current CAPTURE;
  - GEN-kind crops without OBJECT_PHOTOS_GEN;
  - a D11 pass for deleted rooms and accounts.
- **Withdraw endpoints** (§3.2) call the purge in the request and return `202 {purge}`.
  - The DETECTOR → OBJECT_PHOTOS → GEN cascade is the dependency order.
  - CAPTURE withdrawal (`users.controller.ts:146-156`) now calls the OBJECT_PHOTOS purge.
- **Training-set removal (new; future hook, D14):**
  - **The training store does not exist yet.** Define the interface now: `purgeTrainingItems(userHash, {reason})`, to be
    implemented by the training pipeline **before it uses any user data**. It deletes the user's raw items (photos,
    scans, crops, poses) from the training sets and their storage on the ai-server, returns `done | pending`, and writes
    a `training_purge_*` event.
  - Triggers: TRAINING withdrawal, account deletion (§8.1), and, proposed, any §7 purge of the source item (crop,
    room, GEN withdrawal), so a training copy never outlives its source (L13).
  - **Trained models are kept**; no retraining is promised. Anonymised items may be kept only after the lawyer confirms
    the method (L13).
  - Until the hook exists, the pipeline must not ingest user data. A test or CI check on the training entry point
    asserts that ingestion fails closed without the hook and without an active TRAINING row.
  - Like the operator purge below, the API records a request event and the ai-server runbook requires the purge within
    **[7] days**.
- **Operator side (D8, D12):**
  - `tools/m9-match` gains `purge-user --user <id> --yes`:
    - deletes local MATCH/GEN data for the user's rooms;
    - runs `gen purge` for fal outputs and payloads (`gen/cli.py:203-222`);
    - writes a ledger line.
  - The API records a `purge_request` event in `consent_evidence`. The operator runbook (in `deploy-ai-server.md`)
    requires running it within **[7] days**.
  - Proposed operator-local retention: **30 days**, the same as server crops (L7).
- **Tests:**
  - e2e per trigger: bucket objects and rows are gone, `generatedModel` is cleared, and a shared GLB key survives;
  - a failed delete returns `pending` and the next sweep finishes the job;
  - a Python test for `purge-user` on a temporary data dir (no network: the fal client is mocked).

## 8. Phase 3D: account deletion (owner scope; fixes G-2)
### 8.1 API
- **`DELETE /users/me`** (`@CustomerOnly`; vendor users are refused with 409 until vendor offboarding exists).
  - Body: `{password}`, or a re-auth token for social sign-in.
  - It returns 202.
- **Order:**
  1. Revoke refresh tokens and sessions.
  2. Write a `consent_evidence` `account_deleted` event.
  3. Run the §7 purges: crops (all kinds), D11, **the training-set removal hook (D14, future; trained models kept)**,
     and the operator purge request.
  4. Soft-delete rooms, designs, homes and favourites, with the room-delete side effects.
  5. Anonymise the user (email → `deleted-<uuid>@invalid`, name cleared, `deletedAt` set).
  6. A job hard-deletes after **[30] days** (`mobile tr.json:721` promises 30). The cascade then removes
     `user_consents` (`schema.prisma:186`).
- The flow is idempotent and resumable: each step is marked in a `account_deletions` row.

### 8.2 Clients
- **Phone:**
  - Settings "Hesabı sil" (today `mobile tr.json:720-721` points to support) opens a T7 sheet, re-auth, and the call;
  - then sign-out, which runs `clearDetectorModel`, `RoomScanStore.deleteAll(owner, nil)` (`RoomScanStore.swift:235-254`),
    the home `deleteAll`, and the crop folders.
- **Web:** the same on `SettingsPage.tsx`.

### 8.3 Consent evidence (SHOULD 6)
- **New table** `consent_evidence`, append-only, **no FK to users**. It is not the admin audit log, whose writer needs
  an admin `actorId` (`audit.service.ts:9-40`).
- Columns:
  - `user_hash` (HMAC-SHA256 of the user id with a server secret);
  - `type`, `version`, `text_sha256`, `locale`;
  - `event` (`grant | withdraw | purge_done | purge_pending | purge_request | training_purge_request | training_purge_done | training_purge_pending | account_deleted`);
  - `at`.
- No email, name, IP or device id.
- Retention **[10 years?]** (L9). It proves consent after the row cascade-deletes.
- Written in the same transaction as each grant, withdraw and deletion step.

### 8.4 Tests
- e2e: delete removes or anonymises every listed table; crops and GLBs are gone; refresh fails; the evidence survives
  with no PII.
- Hard-delete job after N days.
- Re-registering with the same email works.
- Phone: the local wipe runs.
- Web: the flow, with an a11y check.

## 9. Phasing
- **3a.** This spec + architect + privacy re-review + T1–T7 → **lawyer** (external, blocking).
- **3P.** The privacy page (§6). It must be **live before any consent card ships**.
- **3W.** Server purge on withdrawal + D11 (§7).
- **3D.** Account deletion (§8).
- **3b.** Consent API (§3.2), which depends on the 3W purge functions.
- **3c.** Mobile single-room consent flow, settings, T4, client gates, Jest guard (§3.3, §5.2).
  - M9-1f B2: the client OBJECT_PHOTOS withdrawal purge must also remove the surface-lane crop folders (manifest rows with `lane: "surface"`, same sidecar `object-crops/<owner>/<scan>/`). Lane thumbnails are phone-only and never reach the server purge. `readSurfaceCrop` already refuses to read them without a current OBJECT_PHOTOS.
- **3h.** P3 home placement and gate flip.
- **3t.** Training consent and training-set purge (§3.5, §7): the `TRAINING` type, T8 card and settings row, and the
  `purgeTrainingItems` interface. The training store itself is built with the training pipeline, which may not use
  user data before the hook is implemented.
- **3e.** Release/TestFlight for flagged testers, via `main` + `infra/deploy.sh origin/main` with a backup and the
  owner's go.
- **3P, 3W, 3D and 3b** can be built during 3a, but texts and hashes go in only after the lawyer approves.
- **Later:** non-flagged users. This needs the weights `CLEARED`, a blur/review step, the minimisation decision
  (pose upload), the age rule (L11), and a production GEN service.

## 10. Owner questions (max 7)
- **Q1. Release first for:** (a) flagged test accounts with consent *(rec.)*; (b) all users, opt-in.
- **Q2. Consents:** (a) three separate ones, detector / photos / fal transfer *(rec.)*; (b) one combined; (c) inside
  CAPTURE v4.
- **Q3. Weights:** (a) runtime download *(rec.)*; (b) internal configuration; (c) App Store bundle.
- **Q4. Detector boxes after a DETECTOR withdrawal:** (a) stay *(rec., pending L7)*; (b) deleted.

**Owner answers 2026-11-14 (M9 window, multiple choice):** Q3 = (a) runtime download. Q4 = (a) boxes stay, to be confirmed by the lawyer (L7). 3t (TRAINING consent screen and settings row) is built only after the lawyer review; 3c is built now with the draft texts, flag off, no Release.
- **Q5. Controller and lawyer:** (a) a company (name, MERSİS); (b) a sole trader; (c) not founded yet. And who is the
  lawyer?
- **Q6. fal.ai during the test phase:** (a) continue for the team with T3b + the lawyer's basis *(rec.)*; (b) pause GEN
  until the lawyer answers; (c) MATCH only.
- **Q7. Training consent:** (a) a separate optional consent *(chosen)*; (b) inside the other consents; (c) none.

**Owner answers (2026-11-10, M9 window):** Q1 (a) flagged test accounts with consent. Q2 (a) three separate consents.
Q5 (b) the owner as a sole trader is the data controller (name, address and contact are placeholders in the texts until he
fills them in; the lawyer is still to be named). Q6 (a) fal.ai continues for team test accounts only, with T3b. Q3 and Q4
not asked yet; working defaults are the recommendations (runtime download; boxes stay after withdrawal, pending L7).
**Q7 training consent: (a) separate optional consent** (2026-11-10).
This is a fourth, separate,
optional consent (`TRAINING`, T8): never a condition of using the app, only data collected while it was active enters
a training set, raw items are removed on withdrawal or account deletion, trained models are kept, training only on the
owner's own GPU machine in Turkey.

## 11. Acceptance tests (summary; per-phase tests in §6.4, §7, §8.4)
1. **Migrations** apply on empty and dev-copy DBs, and old rows read the same.
2. **Grant:** stores version, hash and locale; repeats are idempotent; 400 / 409 / 403 as in §3.2.
3. **Withdraw:**
   - the cascade order holds;
   - 202 `done` or `pending`;
   - the server purge covers D6, D7 and D11, and requests the operator purge;
   - CAPTURE withdrawal purges.
4. **Gates:** model download and crop PUT are refused without consent, re-read per call; the DETECTOR-box tripwire fires.
5. **Phone:**
   - declining still lets the user scan;
   - accepting downloads the model;
   - withdrawing clears local data on the next launch;
   - T4 shows;
   - tr/en work with VoiceOver;
   - the cards are hidden while `/privacy` is a placeholder.
6. **Guards:** `DetectorReleaseGuardTests.py` is unchanged and green; the Jest consent tests are green.
7. **Device:** a Release build, local then TestFlight, on the owner's phone, with evidence.
8. **Training consent:**
   - TRAINING grants and withdrawals store version, hash and locale, are independent of the other three types, and
     block nothing when missing;
   - training ingestion fails closed without an active TRAINING row and without the §7 hook;
   - a test item records `user_hash` and consent version, and an item collected before the grant is rejected;
   - the §7 hook interface is called on TRAINING withdrawal and account deletion (fake store in tests).
9. **Texts:** every shipped string's sha256 equals the `packages/legal` index, which equals the lawyer-approved text.

## 12. Reviewers
- Architect: the spec, plus the minimisation call.
- Privacy: re-review of rev 2.
- Security: gates, purges, evidence, deletion.
- API: migrations, endpoints, e2e.
- Mobile/a11y: flow, settings, deletion.
- Web: the privacy page and deletion.
- P3: the home flip.
- **External lawyer:** T1–T8 and L1–L13. **Nothing ships before the lawyer's written approval.**

## 13. ClickUp tasks (one per phase)
1. **M9-3a Legal document pack and lawyer review**: hand T1–T8 and L1–L13 to the lawyer, collect written approval,
   freeze the texts in `packages/legal`. It blocks every text going live.
2. **M9-3P Privacy policy page (/privacy)**: a versioned T1 on the web, public and linked from phone and registration.
   Records the PRIVACY version and hash, plus the one-time notice for old rows.
3. **M9-3W Server purge on withdrawal and generated models**: crops and GEN GLBs are purged on CAPTURE/OBJECT_PHOTOS/
   GEN withdrawal, room delete and flag removal. Adds the sweep conditions and the operator `purge-user` with a runbook.
4. **M9-3D Account deletion**: `DELETE /users/me` plus phone and web flows. Full cascade (crops, GLBs, rooms, tokens),
   a 30-day hard delete, and PII-free consent evidence.
5. **M9-3b Detector consent API**: DETECTOR / OBJECT_PHOTOS / OBJECT_PHOTOS_GEN types, grant and withdraw endpoints,
   hash checks. Gates the model download and crop PUT; adds the detector-box tripwire.
6. **M9-3c Phone consent flow (single room)**: the three optional cards (the fourth, TRAINING card is M9-3t), the T4 notice, settings withdrawal and client
   gates. Jest guard on `startCapture`; scanning continues on decline.
7. **M9-3h Home capture consent and gate flip (P3)**: the P3 window places the cards in home capture. Replaces the
   `__DEV__` detector gate with readiness + consent.
8. **M9-3t Training consent and training-set purge**: the `TRAINING` consent type (versioned, hashed, grant/withdraw),
   T8 card and settings row, optional and independent of the other consents, and the `purgeTrainingItems` hook
   called on TRAINING withdrawal and account deletion (trained models kept). The training store and pipeline must
   implement the hook before using any user data. Depends on 3b and 3W; lawyer question L13.
9. **M9-3e Detector in Release/TestFlight**: deploy migrations and API with the owner's go and a backup; build a Release/
   TestFlight for flagged testers. Device evidence on the owner's phone.

## 14. Not verified
- The R2 location, R2 versioning, and the Cloudflare and fal DPAs.
- How crops reach `tools/m9-match`, and where its data dir and the fal outputs live.
- Whether production writes any `gen/` GLB yet (the trial is local).
- Whether the web has a Markdown renderer.
- Anthropic's scope and the mail provider.
- Whether any training store or pipeline code exists (none was found); where training data would live on the
  ai-server; the training-set format and how items are linked to their sources.
- The 2024 Art. 9 secondary rules, VERBİS thresholds, App Review 2.5.2, and the evidence retention period.
