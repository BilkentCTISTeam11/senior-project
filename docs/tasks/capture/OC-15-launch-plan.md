# OC-15 launch plan: a model out of every in-app capture by 2026-12-25 (draft)

Date 2026-12-13. Status: draft, revision 1, for the architect review. HEAD a881cefd2.

**Source.** The owner (2026-12-13): the senior-project presentation is on 2026-12-25 and the capture opens to vendors on
the live site the same day. "Önemli olan bir şekilde ürün çıkması, son kalitede ürün beklemiyorum. Ben sadece flow'un
düzgün bir şekilde çalışacağından emin olmak istiyorum." He approved this plan's direction ("onaylıyorum").

## 0. Rules that apply

- Workflow (`OC-14-wp0-spec.md` §0): verify, spec, architect review, implement, review, checks, local commit. No push,
  PR or deploy without the owner's go. Live changes only through `main` + `infra/deploy.sh origin/main` after a backup.
- One spec per part below. Each part is reviewable on its own.
- No new paid service. The photo model is the existing OC-10a route (Claude, already budgeted by env caps).

## 1. What the Gate A captures showed (2026-12-12, `~/work/capture-spike-data/gate-a-notes.md`)

Evidence: the three pulled bundles (sha256 05f3badd…), events.jsonl and the test-stack API log.

| Capture | What broke | Evidence |
|---|---|---|
| Chair (template four_leg_chair) | Skeleton `too_few_aligned`: only frame 0 has a pose | mode set to `turn` (`action mode:turn`), two "Turned it" taps (quarter right, t 17777 and 17807); frames 1–4 `productYaw: null` |
| Sofa (no template) | No mask on any still → no AI call, no auto shutter; no model after Finish | 6 frames `mask: null`; no `ai_request`; template-optional spec answer e (no card, no submit) |
| Coffee table (no template) | Masks on 4/10 stills; auto shutter never fired; no model after Finish | frames 3,6,7,8 masked; every still `auto: false`; 4 guide calls ok |

So the flow breaks in three places: the mode switch (a stray "Turned it" ruins the poses), the mask (no mask stops the
AI and the auto shutter), and the end (a no-template capture yields nothing).

## 2. Facts the plan builds on (Explore report, file:line at a881cefd2)

- **Photo model (OC-10a) exists end to end, web only.** `POST /vendor/products/:id/photo-set` (fields `photos`,
  `slots`; 3–12 photos; baseline JPEG ≤ 2 MB, ≤ 25 MP; slots FRONT, DIAGONAL_LEFT, DIAGONAL_RIGHT, SIDE, BACK, CLOSEUP;
  FRONT + one diagonal + SIDE required) → `POST …/photo-model` (needs the product's declared size) → poll
  `GET …/photo-model` (READY/FAILED/…) → `GET …/versions/:id/glb`, `POST …/versions/:id/accept` (tier
  TIER3_PHOTO_MODEL). Gates: `PHOTO_MODEL_ENABLED`, `PHOTO_MODEL_VENDOR_IDS`, budgets, review/evidence buckets,
  OBJECT_CAPTURE consent v2 grantable. Limits: 3 runs per product and 10 per vendor per day.
  (`product-photo-set.controller.ts:127,183-252`, `photo-model.controller.ts:273-344,426,457`, `env.schema.ts:266-280`.)
- **The mobile app never calls it.** "Scan a product in 3D" is Apple Object Capture (USDZ upload).
- **Guided stills are 4032×3024 JPEG q0.9 (~3.7 MB)** and never reach JS: `listProductDepthCaptureFiles` lists only
  depth/conf (`ProductDepthCaptureStore.swift:804-827`). Resizing exists in JS (`photos.ts:48-65`, expo-image-manipulator).
- **Mask.** Each still's mask is Vision under the projected box centre (`ProductDepthCapture.swift:332-347`). AI guide
  needs `hasMask` (`guidedController.ts:1308-1311`), recognise too (1428–1441). Auto shutter needs pick + box + a fresh
  live mask with margin ≥ 0.03 (`guidance.ts:180,220-245`).
- **Modes.** Default `both` (`guidedController.ts:380`); walk-only = start with `captureMode: 'walk'`, `modeChosen` true
  (chips and "Turned it" then never show: 659, 678–705).

## 3. The parts

### P1. Walk only (small, JS + one start option)

The product never moves; the vendor walks around it. Start every capture in `walk`, hide the mode chips and the turn
lines. Native turn code stays (parked detector D) but is never armed. Resume of an old turn/both draft: resumes as walk.
Fixes the chair failure class. Owner decision needed (§5 a).

### P2. Every capture ends in a model (the core)

After Finish (template or not), the phone sends the stills to the existing photo model and shows its result.

- **Native:** a new read-only function returns the file URIs of a finished capture's view stills (index, face, sharpness,
  path), never depth/conf/masks. Only for the capture's owner hash, as today's listing.
- **JS:** pick 3–12 stills (sharpest per face), map face → slot (front→FRONT, three_quarter left/right→DIAGONAL_*,
  left/right→SIDE (one SIDE first), back→BACK, extras→CLOSEUP), resize to ≤ 2048 px baseline JPEG ≤ 2 MB, upload the
  photo set (`replace=true`), start the photo model with the declared size (the form's typed size; required), poll, show
  status + GLB preview, "Kabul et" → accept. Missing slots (e.g. no side) → ask for one more still before upload.
- **Templated captures** also go this way; the skeleton call stays as today but no longer blocks the result.
- **Server:** no change expected; to verify: the size requirement, the slot rules and the day limits with phone input.

### P3. No mask, still a capture

- When no mask arrives for a view, the line says to step back until the whole product is in the frame (approved
  wording to be drafted, rule 22).
- The AI guide/recognise may send a downscaled whole still when there is no mask (server prompt unchanged; to verify the
  server accepts an uncropped image).
- Auto shutter without a mask: out of scope for the launch; the manual shutter stays (the table capture worked that way).

### P4. Live launch

- Deploy (PR to `main`, backup, `infra/deploy.sh origin/main`), owner's go.
- Live env: `PHOTO_MODEL_ENABLED`, `PHOTO_MODEL_VENDOR_IDS` (which vendors), budgets, review/evidence buckets,
  `PRODUCT_DEPTH_CAPTURE_API_ENABLED`.
- OBJECT_CAPTURE consent text v2 released in production (legal approval: owner).
- iOS distribution to vendors: Apple Developer Program + TestFlight (owner).

## 4. Order and dates

| Dates | Work |
|---|---|
| 13–14 Dec | This plan reviewed; P1 spec + build; P2 spec |
| 14–18 Dec | P2 build (native + JS), P3; host tests; test-stack device test |
| 18–20 Dec | Owner device test end to end on the test stack (sofa, table, chair) |
| 21–22 Dec | PR, backup, live deploy, live env, TestFlight build |
| 23–24 Dec | Live test with the owner's vendor account, then open to the listed vendors; buffer |
| 25 Dec | Presentation (fallback: the test stack) |

## 5. Open questions for the owner

a. Walk only for the launch: the vendor must not move the product during a capture. Turn handling comes back after.
b. Every capture goes to the photo model (about 1.5–6 USD per product, cap `PHOTO_MODEL_PRODUCT_BUDGET_USD` 6; 3 runs
   per product and 10 per vendor per day). Which vendors at launch, and the monthly cap?
c. Consent text v2 legal approval and its release date in production.
d. Apple Developer Program / TestFlight: exists or to be opened.

## 6. Risks

- Photo model quality from phone stills is unknown; mitigated by the owner's goal ("bir şekilde ürün çıkması").
- Apple TestFlight review time; mitigated by starting P4's account step now.
- Live consent text: without it the photo model refuses (503 PHOTO_MODEL_CONSENT_TEXT_UNRELEASED); no workaround.

## 7. Architect review of revision 1 (2026-12-13): not approved for the live launch; P1–P3 approvable with changes, test stack only

Checked by me: `origin/main` lacks `product-photo-set.controller.ts`; the branch is 342 commits ahead and main 1069
commits ahead of the 2026-11-16 merge base; every OBJECT_CAPTURE text in `packages/legal/index.json` is `draft: true`,
`effectiveAt: null`; `env.schema.ts:363` refuses `PRODUCT_CAPTURE_AI_TEST_ENABLED` in production.

Blockers:
1. The photo model is not on live. Launch = merge and deploy all of OC-05…OC-14 (794 files, ~170k lines, 10 migrations)
   against a main that moved ~2.4k files. Needs its own part, started now.
2. Consent text v2 cannot be granted in production (drafts; lawyer TODOs; sha256 bundled in the app, so the final text
   must be fixed before the TestFlight build). Missing: the CLO cross-border condition (KVKK standard contract with
   Anthropic, Board notification within 5 business days; `OC-12-clo-opinion.md` §2, §4 c).
3. Guided stills as model input are not clearly covered by v2 (v2 covers photos uploaded for "Modelimi oluştur"; scan
   photos only for checks/advice; CLO §1(c) keyframes-to-Claude for vendors NO-GO; `privacy/tr/v1.md:23`). Owner/lawyer
   must confirm that "the vendor reviews chosen stills, then taps upload" counts as uploaded product photos.
4. The guided capture has no product; `POST …/photo-model` reads the product's size (`photo-model.service.ts:216-220`).
   P2 must pick/create an OBJECT product and write its size first.
5. No diagonal slot source (manifest faces have no three_quarter; no AI face on live). Fix: a slot picker on a
   post-capture grid (also answers 3).
6. AI guide/recognise are refused in production: the live flow has no AI and must be device-tested that way.
7. P3 "send the whole still with no mask" breaks CLO (c) (cropped, no people). Dropped.
8. The guided screen is gated to test builds (`EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE`, unreleased sentence flags,
   recorder on the same flag). A vendor build needs its own gate, the owner's reading of the sentences, recorder off.
9. A run does not end at READY: WAITING_ANSWER questions, accept rules (`accept-rules.ts:135-139`), admin review after
   accept. Mobile needs that UI or a handoff to the web page; an admin must review on 23–25 Dec.

Should-fix: consent gate on `productPhotos` before the capture; keep `PRODUCT_DEPTH_CAPTURE_API_ENABLED` off on live and
show no card; native listing keeps owner/finished/BUSY checks and deletes resized copies; re-capture errors
(`PHOTO_MODEL_IN_REVIEW`, day limit); resume forces walk; resize verified on device.

Reviewer's order: merge part + legal track + Apple account start today; P1, P2 on the test stack 13–18 Dec; freeze
text and sentences 18–20 Dec, then TestFlight; the presentation runs on the test stack; live only if blockers 1–3 close.

## 8. Owner answers (2026-12-13)

1. Legal: "biz zaten avukatla çalışıyoruz, sıkıntı yok." The lawyer owns the consent text and the KVKK side.
2. Stills as model input: the lawyer accepted "the vendor reviews the chosen stills, then taps upload"; the KVKK text is
   written by the lawyer. ("Sen orayı düşünme.") Engineering still needs the final text in `@keyif/legal` (draft off,
   effectiveAt set) before the TestFlight build.
3. Walk only: **no**. "Satıcı nasıl rahat ediyorsa öyle çekmeli ve buna göre ürün çıkmalı." P1 is replaced: the photo
   model needs only photos and slots, not poses, so a turned product or a stray "Turned it" no longer blocks the result.
   The mode question may go (not ask), but turning stays allowed.
4. Product names from the owner: M07 wardrobe = Atlas, M27 corner sofa = Alfa, M29 chair = Serenity (confirmed).

## 9. P0: bring origin/main in (dry run 2026-12-13, isolated worktree, aborted, nothing kept)

- Now 344 commits ahead / 1126 behind (base 21117212f). `git merge --no-ff origin/main`: **40 conflicted files**,
  2,627 paths merge cleanly. No delete/rename conflicts; `packages/legal`, `infra/deploy.sh`,
  `docker-compose.prod.yml` merge cleanly.
- Hard ones: `apps/api/src/ai/ai.client.ts` (our `CaptureReserves` vs main's shared budget ledger / `worstCaseCost`;
  a design merge), `env.schema.ts` (+spec), `apps/web/src/router.tsx` (main moved routes to `routes/`), worker
  `convert.ts`/`main.ts`/`repair/render.ts`, mobile `PanelWebView`/`usePanelBridge`/`_layout`, `web.Dockerfile`.
  Generated (`openapi.json`, `schema.d.ts`, `pnpm-lock.yaml`) are regenerated; i18n and `schema.prisma` are appends.
- Migrations: ours 10 (2026-11-14…16) sort before 45+ of main's already applied on live → rename ours after
  20261212160000 before merging (they were applied only to test databases), then main's migration-chain CI.
- Main gives the blender service a GPU device (`BLENDER_GPU_DEVICE`); live needs the NVIDIA toolkit or the off switch.
- Estimate (from reading, no build run): 3.5–5 working days incl. typecheck/test fixes. Main keeps moving (other teams
  deploy `main`), so the merge lands as late as possible and is re-run then; the owner pushes from the Mac.

## 10. Owner answers: cost and payments (2026-12-13, later)

- Vendor-build sentences: the owner accepted all 206 on the proofreading page → `PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED`
  true (61822dd27).
- Monthly cost cap: no global USD cap; each photo-model run is limited by the vendor's scan credits. Origin/main already
  has them (`billing/vendor-scan-credits.service.ts`, `VENDOR_SCAN_COSTS`: 10 credits per product scan, carried 3 months;
  Satıcı Pro 200/month, Business 700/month; the free/application plans grant none). Our branch's photo model spends
  no credits today (only 3 runs/product and 10/vendor/day). **Task after the P0 merge:** charge a photo-model run against
  vendor scan credits (spec + architect review; refund on a failed run, reuse the existing charge/refund paths).
- Payments: verified on origin/main that no plan checkout exists (`PAYMENTS_ENABLED=true` is refused in production,
  plan switch is admin-only via `admin-vendors.controller.ts` → `switchVendorPlan`; iyzico is sandbox-only and for buyer
  orders). Checkout is out of scope for 25 Dec.
- Launch credits: the owner assigns Pro or Business to each approved vendor from the admin panel (no new code).
- Apple Developer: the owner is opening an individual account (no company yet). Selling plans inside the iOS app
  would bring Apple's in-app purchase rules; plan sales stay on the web. Revisit when checkout is specified.
- Native C3 on the owner's Mac (2026-12-13, bundle oc15-61822dd27, sha verified): `run-host-tests.sh productcapture`
  exit 0 with `-warnings-as-errors`; ProductCaptureMathTests OK (includes the C3 stills/upload/metadata/header checks),
  ProductCaptureCostTests OK (p50 1.29 ms); ProductCaptureReplayTests skipped (`KEYIF_PRODUCT_REPLAY` unset). Log:
  Mac `~/oc-pull/oc15-61822dd27-productcapture.log`.
- Test stack checked for the device test: API 3300 and web 5473 answer 200; `PHOTO_MODEL_ENABLED=true`, budget 3 USD per
  product, the test vendor is APPROVED and in `PHOTO_MODEL_VENDOR_IDS`; drafts are grantable outside production.
