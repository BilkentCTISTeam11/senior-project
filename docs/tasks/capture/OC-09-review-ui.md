# OC-09 — Review UI: the AI note for admins, advice for vendors

Status: spec rev 1 (2026-11-14), not yet reviewed by an architect. Nothing built. Depends on OC-08 (08b-1, 08b-2 and
08c are built in the API), OC-07 (repair renders) and OC-05 (evidence). Web only (`apps/web`); the API additions it
needs are listed as their own parts; the same locale task for the phone is named for OC-06 (`apps/mobile` is another
agent's). Shares three components with OC-10a parts 11 to 13 (see "Shared with OC-10a").

## Goal

Plan item OC-09 (`OC-00-plan.md` §10): "Admin and vendor review UI (score, note, before/after)". The API already
judges scans, stores pre-checks and makes repair renders; no screen shows any of it.

1. **Admin detail:** the AI note of a scan (score, band, flaws, note, model and prompt version, when judged,
   failures), the repair's before and after renders, the evidence frames that are still live, the product's pre-check
   history, and a sentence on the page that the AI note decides nothing. Approve and reject stay as they are.
2. **Vendor:** advice sentences in the vendor's language, the band only when the server sends one, the stored
   pre-check with its route proposal, and the "scan anyway" confirm. Nothing else.
3. **Locale:** `tr` and `en` for every key of the shared list, with a test that calls `missingCaptureAdviceKeys`.
4. Empty, pending, failed and switched-off states for all of the above.
5. Accessibility and a phone-width layout: vendor pages (and the admin panel) also run in the app's webview.

## Rules carried in (`OC-00-plan.md` §2)

- **Decision 5:** every model goes to an admin with an AI score, a short note and before/after images.
- **Rule 11:** an AI judgement never rejects or decides. The page must not let it look as if it did (see D1).
- **Rule 12:** vendors see advice and a three-step band, never the score, flaws, note, limits or model.
- **Rule 19:** no invented detail; a failed check never ships silently. Here: a failed or skipped judgement, a missing
  render and an expired evidence set are each said on the admin page; an unknown code is left out, never replaced by
  another sentence.
- **Rule 21:** the referee's score does not rank or gate versions. Here: no sorting, filtering or colouring by score,
  and no score at all on photo-model versions.
- **Owner answers (OC-08, 2026-11-14):** the band's limits stay empty until about 50 scans are compared, so vendors
  see advice only for now; a scan blocker is a warning with a "scan anyway" confirm and never disables scanning.

## What the code gives us today (verified 2026-11-14, lines as of `766b7ad0`)

API, routes that exist:

- `GET admin/assets` (`admin-assets.controller.ts:93-127`) and `GET admin/assets/:id` (`:206-248`) carry `aiReview`
  (the admin projection, one query per page, `:122`, `:243`) and `repairReview`. `POST admin/assets/:id/judge`
  (`:129-134`) enrols an `ADMIN` row; its errors (`capture-judge.service.ts:91-119`): 503 `CAPTURE_JUDGE_OFF`
  (`details.gate`), 409 `JUDGE_NOT_ELIGIBLE` (`details.reason`: `LINEAGE_PROCESSING`, a skip reason or
  `EVIDENCE_GONE`), 409 `JUDGEMENT_PENDING`, 429 `JUDGE_LIMIT`. Approve (`:136`) and reject (`:250`) read no judgement.
- Admin `aiReview` (`judge-projection.ts:121-136`): the newest row's `status` (`PENDING`, `DONE`, `SKIPPED`,
  `FAILED`), `trigger`, `skipReason` (`ASSET_DECIDED`, `NOT_REVIEWABLE`, `EVIDENCE_GONE`, `SUPERSEDED`,
  `judge-rules.ts:107`), `failureCode`, `attempts`, `waiting` (`BUDGET`, `OFF` or null), `nextAttemptAt`,
  `requestedAt`, `finishedAt`, and `result`: the newest `DONE` row (`:104-119`) with `score`, `layout`, `detail`,
  `materials`, `band` (what the vendor sees now, or null), `flaws` (`{ code, view, severity }`), `advice`, `noteTr`,
  `model`, `promptVersion`, `finishedAt`. `result` may be older than the newest row. **It is null when the asset has
  no row** (`:141`): the response does not say why (judge off, no evidence, no renders, not a scan).
- Vendor `aiReview` on `GET vendor/products/:productId/assets` and `…/:assetId`
  (`vendor-assets.controller.ts:131-144`, `:223-241`): null, `{ status: 'PENDING' }`, or
  `{ status: 'DONE', advice, band? }` (`judge-projection.ts:27`, `:82-93`); null once an admin decided the lineage.
  The same responses carry `repairedAssetId`, `repairedAssetStatus` and `repairReview`.
- `repairReview` (`vendor-assets.controller.ts:49-73`), for admins and the owning vendor: `sourceAssetId`, `state`,
  five analysis fields, and `previews.before` / `previews.after`: six entries each
  (`{ view, width, height, contentType, url }`), the URL presigned for **300 s** (`:62`). Views are `front`, `back`,
  `left`, `right`, `top`, `bottom` at **256 px** (`review-keys.ts:7-11`; the worker's manifest schema fixes 256,
  `apps/worker/src/repair/contracts.ts:31`; OC-08's "512 px in production" is not built). A phase without a valid
  manifest or without the review bucket is simply absent.
- `StorageService.getReviewObject` (`storage.service.ts:198`) is the judge's in-process read and is "never sent to a
  client"; clients get review renders only through `presignReviewGet` (`:182`).
- Pre-check: `POST vendor/products/:productId/capture-precheck` (`capture-precheck.controller.ts:100`) and `GET` on
  the same path (`:151`, the newest stored answer, no model call, no consent check, works while the switch is off).
  Vendor JSON (`precheck-rules.ts:137-158`): `id`, `createdAt`, `source`, `route`, `scanWarning`, `blockers`, `size`
  (`OK`, `MISMATCH`, `UNKNOWN`), `advice` (`{ code, params: {} }`), `photos.slots`, `photos.missingFromThese`. The
  POST needs the caller's current `OBJECT_CAPTURE` consent and baseline JPEGs of at most 2 MB; while off it answers
  503 `CAPTURE_PRECHECK_UNAVAILABLE` before the body is read (`:69-78`).
- Shared list `packages/scene-schema/src/captureAdvice.ts`: 15 advice codes (`:68-76`), 7 parts (`:80`), 3 bands
  (`:95`), 3 routes (`:101`), 5 scan blockers (`:117`), 6 photo slots (`:124`); `captureAdviceKeys()` (`:160`, 39
  keys under `captureAdvice.`), `missingCaptureAdviceKeys(has)` (`:172`), `captureAdviceListOf` (`:196`),
  `captureRouteOf`, `captureScanBlockersOf`, `capturePhotoSlotsOf` (`:217-221`), `captureReviewBandOf` (`:224`),
  `captureAdviceText(value, translate, exists?)` (`:242`: unknown code or missing sentence gives null; a part is added
  in brackets). Flaw codes (`:13-26`), views and severities are there too; their texts are "an admin's, under OC-09's
  own keys" (`:157`).

API, routes that do **not** exist:

- **Evidence frames for an admin.** `forAsset` (`capture-evidence.service.ts:294`) and `readFrames` (`:305`) are
  in-process only; the service "never" hands out "a link or image bytes" (`:68`); `expireByAdmin` (`:265`) has no
  caller. OC-05 §6 left "links or a proxy" to this spec. The consent text names "authorised people of the Renoda team
  who review the models" among those who see the photos (`packages/legal/documents/object_capture/en/v1.md`).
- **Pre-check history.** `CapturePrecheckStore` has `insert` and `latest` only (`precheck-store.ts:54`); no admin
  route reads `capture_prechecks`.
- **Why an asset has no judgement** (above), and **which render shows the product's real front**: the views follow
  the file's axes, so on a repaired child "front" can show the back panel (`OC-08-results.md`); a child's before is
  rendered from the scan as it arrived and its after from the aligned model, so the two differ by the turn
  (`OC-07-scan-repair-v2.md`, "Previews"). The yaw is in the stored analysis and metrics (`contracts.ts:47`, `:70`);
  `repairReviewMetadata` does not expose it.

Web:

- **No screen reads `aiReview`, `repairReview` or a pre-check**; no `captureAdvice` key exists in either locale.
- Admin detail `pages/admin/AdminModelDetailPage.tsx`: a two-column grid (viewer; report and recess card, `:66-72`),
  then `DecisionBar` (`:183-239`): a note field, Approve (one click, bound to `updatedAt`), Reject through
  `DecisionModal`. Types in `admin/products.api.ts`: `AssetRow` (`:76`), `AssetDetail` (`:87`), `useAssetDetail`
  (`:187`, no polling), `useAssetDecision` (`:228`). The list `AdminModelsPage.tsx` `ReviewQueue` has no AI column.
- **Found, not run:** the detail route removes `glbUrl` and returns `previewUrl` (`admin-assets.controller.ts:241-245`),
  the page's viewer reads `a.glbUrl` (`AdminModelDetailPage.tsx:88`) and nothing in `apps/web/src` reads
  `previewUrl`. If that is what happens at run time the admin sees "no model" for every version. Part 0 checks it.
- Vendor model page `pages/vendor/VendorModelPage.tsx` ("3D model lifecycle"): five steps (`lifecycleOf`, `:35`),
  preview, validation rows, the `Lock` box (`:421`), history. Inside the app it shows "Scan with phone", which posts
  `{ type: 'scan', productId }` to the host (`:165-170`, `embed/protocol.ts:97`). `VendorAsset`
  (`vendor/products.api.ts:188`) has no `aiReview`; `useVendorAssets` polls every 2.5 s only while a version is
  `PENDING`, `CONVERTING` or `VALIDATING` (`:15`, `:337-345`), so it stops before a judgement arrives.
- The vendor product page links to the model page (`VendorProductEditPage.tsx:1366`); `Vendor3dSupportPage.tsx` is the
  form that asks the team for a model.
- i18n: `i18n/index.ts` (i18next, `tr` and `en` from `i18n/locales/*.json`, fallback `tr`). Parity is tested per area,
  not globally: `i18n/familyLocales.test.ts` is the pattern (same keys, no empty text, same placeholders).
  `test-i18n.ts` gives component tests a real instance.
- Dialogs: `admin/components/ConfirmModal.tsx` and `DecisionModal.tsx` read the admin read-only context; there is no
  dialog under `components/ui` for vendor pages.
- Phone: the app shows `/vendor/*` pages in `VendorPanelWebView` (`apps/mobile/src/panel/VendorPanelRoute.tsx:20-30`),
  which adds its own native "3D tara" button in the app bar on product pages and handles the page's `scan` message
  (`openProductScan`, `:12-14`). The native status screen does not read `aiReview` yet (OC-06c-4 is not built).

## Design

### D1. The AI note decides nothing, and the page says so

- The AI card on the admin detail opens with one sentence, always visible, not a tooltip:
  `admin.models.ai.disclaimer` (tr: "Bu not yapay zekânın görüşüdür; hiçbir şeye karar vermez. Onay ve ret sizin
  kararınızdır." / en: "This note is the AI's opinion and decides nothing. Approving or rejecting is your decision.").
  The decision bar's buttons point to it with `aria-describedby`.
- `DecisionBar` is not changed: same buttons, same order, same enabled state in every AI state (pending, failed, low
  score). Nothing from a judgement is copied into the reject reason or the note field. No "approve" shortcut is added
  inside the AI card (decision 5's one-click approval is the existing Approve button).
- The score is a plain number: no red or green, no threshold, no sorting or filtering by it (there are no limits to
  colour by while `CAPTURE_JUDGE_BAND_LIMITS` is empty, and one call can be 7 points off its median). The card says
  so in a second line: `admin.models.ai.scoreHint`.
- A photo model (`TIER3_PHOTO_MODEL`, OC-10a part 10) never shows a score (rule 21); see "Shared with OC-10a".

### D2. Admin detail: the AI card

A new `AdminCard` "AI note" in the right column above the report. It renders from `aiReview` alone:

| `aiReview` | Shown |
| --- | --- |
| field absent (older API) or `null` | "No AI note for this version." With part A1: the reason (judge off, not a scan, no photos kept, no renders, still processing, already decided) |
| `PENDING`, `waiting: null` | "Being judged" with `requestedAt`; `role="status"`; the page polls (below) |
| `PENDING`, `waiting: 'BUDGET'` | "Waiting: budget", with `nextAttemptAt` when set. No polling |
| `PENDING`, `waiting: 'OFF'` | "Waiting: the AI judge is switched off or not set up." No polling |
| `DONE` | the result block |
| `SKIPPED` | "Not judged: <reason>" from `admin.models.ai.skip.<skipReason>` |
| `FAILED` | "The judgement failed" with `failureCode` as written (monospace) and `attempts`; the re-judge button |
| any state with `result` older than the newest row | the result block under a line "From <result.finishedAt>; a newer judgement is waiting / failed / was skipped" |

Result block: score with the three part scores (layout, detail, materials) as "72 / 100"; the band as "Vendor sees:
<band>" or "Vendor sees: advice only" when `band` is null; flaws as a list (`admin.models.ai.flaw.<CODE>`, severity
word, view name; choosing a flaw selects that view in D3's viewer); the advice as the vendor reads it (the shared
advice list, D5); `noteTr` as plain text in an element with `lang="tr"` (never as HTML or Markdown; it is model
output); a footer line with `model`, `promptVersion`, `trigger` and `finishedAt`.

- A flaw, skip reason or view the build does not know is left out (flaws) or printed as its code (skip reason,
  failure code): an admin may see raw codes, a vendor never does.
- **Re-judge** button inside `AdminWrite`: `POST admin/assets/:id/judge`, then the detail is refetched. Its errors map
  to four sentences (`CAPTURE_JUDGE_OFF`, `JUDGE_NOT_ELIGIBLE` with the reason code, `JUDGEMENT_PENDING`,
  `JUDGE_LIMIT`); anything else is the page's generic error. Hidden unless the asset is in `ADMIN_REVIEW`.
- **Polling:** `useAssetDetail` refetches every 5 s only while `aiReview.status === 'PENDING'` and `waiting === null`,
  for at most 5 minutes after the page opened or the button was pressed; then a "Refresh" link.
- **List:** `ReviewQueue` gets one column "AI": the score, or a short state word (waiting, failed, none). No sort.

### D3. Before and after

One viewer component (shared, see below) under the two-column grid, full width:

- Input: one or two panes, each a label and up to six `{ view, url }`. For a repair child: "Before repair" and "After
  repair" from `repairReview.previews`. For a root with only a before manifest: one pane, "Renders of the scan". No
  manifest: a line "No renders for this version" with the cause when known (no review storage, rejected by
  validation), never an empty box.
- Six view buttons (a radio group); both panes show the same view. Side by side from 640 px, stacked below. No
  drag-to-compare slider: before and after are rendered in different frames (the turn), so a slider would suggest a
  pixel alignment that is not there, and it has no keyboard equivalent worth building.
- A caption under the viewer until part A4 exists: "Views follow the file's axes. On a repaired model 'front' can show
  the back, and before and after can be turned against each other." With A4 the buttons carry the real names.
- The presigned links live 300 s. The detail query is refetched when an image fails to load and when the tab becomes
  visible again after more than 4 minutes; a second failure shows "The render could not be loaded" with a retry.
- Images are 256 px and are shown at their size up to 2×, never stretched to the column.
- The vendor does **not** get this viewer (goal 2: "nothing else"), although the vendor routes already return
  `repairReview`. Open question 3.

### D4. Evidence frames and pre-check history (admin; both need an API part)

- **Evidence (needs A2).** A card "Photos from the shoot": for each live set of the lineage's root, its date, expiry
  date, frame count and a thumbnail strip; a click opens the frame at full size (at most 1280 px) in the same dialog
  pattern as the confirm. A set whose consent version is below the one the judge requires is marked "not sent to the
  AI". No live set: "No photos are kept for this scan (not consented, withdrawn, expired or deleted after approval)."
  Evidence storage off: "Photo storage is switched off." The bytes come through the API (A2), fetched with the
  session's credentials into a blob URL that is revoked on unmount; no link to storage ever reaches the page. Frames
  can show people and rooms: no download button, `private, no-store`, and the alt text never describes content
  ("Photo 3 of 9 from the shoot").
- **Pre-check history (needs A3).** A table of the product's last 20 pre-checks, newest first: when, source (photos
  or first scan frames), the model's route, the proposal after the blocker rule, blockers, conditions, the photo
  slots, the size verdict against the size declared now with the stored ratio, complexity, reflective, prompt version
  and model. Empty: "No pre-check was run for this product." An admin may see the ratio and the model name; rule 12
  binds only the vendor's view.
- Without A2 or A3 the matching card is not rendered at all. The web part must not fake either from other data.

### D5. Vendor: advice, band, pre-check

All on the existing model page; no new route.

**Advice card** (right column, under the `Lock` box, for the selected version):

| Vendor `aiReview` | Shown |
| --- | --- |
| absent or `null` | nothing: no card, no heading (the judge is off, nothing is expected, or an admin has decided) |
| `PENDING` | "Tips for this scan are being prepared." (`role="status"`) |
| `DONE`, at least one sentence | the band chip if a band was sent, the sentences as a list, and "These are tips. Our team reviews your model and decides." |
| `DONE`, no sentence (none sent, or none this build knows) | the band chip if sent, and "No tips for this scan." |

- Sentences come only from `captureAdviceText(entry, t, i18n.exists)`. Nothing is read from the response except
  `status`, `advice` and `band`, each through the shared parsers; the component's props type has no other field, and
  a test feeds it a response with a score, flaws and a note and asserts none of them is in the DOM.
- The band chip appears only when `captureReviewBandOf(aiReview.band)` is not null. It is text with an icon; colour is
  an addition. It never appears in the history list and nothing is sorted by it.
- `useVendorAssets` also polls (every 10 s, for at most 10 minutes after the page opened) while any version's
  `aiReview.status` is `PENDING`. After that the "being prepared" line stays and the page says nothing more; a
  judgement that waits for budget can take hours and the vendor is not told why.
- `USE_PHOTO_ROUTE` is a sentence only. When OC-10a part 11 exists, the advice list's optional `action` slot turns it
  into the link to the photo route; OC-09 passes none.

**Pre-check card** (above the lifecycle steps, for OBJECT products):

- Reads `GET …/capture-precheck` once. `precheck: null`: no card. A failed request: no card and no error (a pre-check
  never blocks anything).
- Shows, in this order: the route sentence (`captureAdvice.route.<ROUTE>`); when `scanWarning`, a warning box with
  the blocker sentences (`captureAdvice.blocker.<B>`); the advice sentences (`CHECK_SIZE` and `PHOTO_NOT_FRONTAL`
  arrive as advice, so `size` itself is not printed); when `missingFromThese` is not empty, "Not in the checked
  photos:" with the slot labels, the slots of one group joined by "or"; and "Checked on <date>". Unknown routes,
  blockers and slots are left out by the shared parsers; if the route itself is unknown the card is not shown.
- **Scan anyway.** While the stored pre-check has `scanWarning: true`, pressing "Scan with phone" (it exists only
  inside the app) opens a confirm: title "A scan is unlikely to work for this product", the blocker sentences, and
  two buttons: "Scan anyway" (posts the `scan` message as today) and "Cancel". The scan button is never disabled or
  hidden because of a pre-check; without a stored pre-check, or when it could not be read, it behaves as today. Which
  alternative the dialog offers before the photo route exists is open question 5.
- The app's own "3D tara" button in the native app bar does not pass through the page and so shows no confirm. That
  is the phone's task (M1 below), not something the page can do.
- Running a new pre-check from the browser (the POST) is **not** in the first parts: it needs the consent step on the
  web (none exists) and a JPEG re-encode in the browser, both of which OC-10a part 11 builds for the photo set. It is
  part W9, after those. Until then a stored pre-check comes from the phone (OC-06f) or from the photo-set flow.

### D6. States, in one place

| Situation | Admin | Vendor |
| --- | --- | --- |
| judge off (`CAPTURE_JUDGE_ENABLED=false`, no budget, no review bucket) | "No AI note" (with A1: why); a waiting row says "switched off or not set up" | no card |
| judge on, nothing judged yet | "Being judged", polling | "Tips are being prepared" |
| judged | result block | advice, band if sent |
| failed, skipped | code and reason, re-judge | no card once the API sends null; "being prepared" while it still sends `PENDING` |
| waiting for budget | "Waiting: budget" and the next attempt | "being prepared", no reason |
| no renders | "No renders for this version" | — |
| evidence gone | "No photos are kept" | — |
| pre-check off | history shows what was stored | stored card if any; W9's button answers "The check is not available now" |
| band limits empty | "Vendor sees: advice only" | no chip |
| asset approved or rejected by an admin | last result stays visible, marked with its date | no card (the API sends null) |

### D7. Accessibility and phone width

- Targets: WCAG 2.2 AA. Every interactive target is at least 44 × 44 px on vendor pages; no state is told by colour
  alone (band, severity and warnings have text and an icon); contrast is taken from the existing tokens.
- Layout holds from 320 px without horizontal scrolling: cards are one column below 1024 px (as the page is today),
  the viewer stacks below 640 px, the admin history table becomes stacked rows below 640 px, the frame strip scrolls
  inside its own box with visible focus.
- Semantics: advice is a `<ul>`; pending lines are `role="status"`; the scan warning is `role="alert"` only when it
  appears after a user action, otherwise a labelled region; view buttons are a radio group with arrow keys; every
  render has an alt text built from pane and view ("After repair, left view").
- The confirm is a real dialog: `role="dialog"`, `aria-modal`, labelled by its title, focus moves to "Cancel" on open,
  is trapped, returns to the scan button on close, Escape closes. It is a new `components/ui/ConfirmDialog.tsx`
  (the admin modals depend on the admin context); the admin modals are not touched.
- `noteTr` carries `lang="tr"`; dates use the page's locale; `prefers-reduced-motion` is respected (no animation is
  added).
- The webview shows the same pages: nothing here uses hover-only affordances, file downloads or new windows.

### D8. Locale

Vendor-facing keys are exactly `captureAdviceKeys()`, top-level namespace `captureAdvice` in
`apps/web/src/i18n/locales/tr.json` and `en.json`. Proposed texts (the owner approves the Turkish; open question 4):

| Key | tr | en |
| --- | --- | --- |
| `RESHOOT_MORE_LIGHT` | Ürünü daha aydınlık bir ortamda yeniden çekin. | Shoot the product again with more light. |
| `RESHOOT_SOFTER_LIGHT` | Sert ışık parlama ve gölge bırakmış; daha yumuşak, yayılmış ışıkta yeniden çekin. | Hard light left glare and shadows; shoot again in softer, diffuse light. |
| `RESHOOT_SIDE_PASS` | Bir yüz eksik kalmış; ürünün o tarafından da geçerek yeniden çekin. | One side is missing; shoot again and pass along that side too. |
| `RESHOOT_SLOWER` | Görüntü bulanık; telefonu daha yavaş hareket ettirerek yeniden çekin. | The images are blurred; shoot again moving the phone more slowly. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; ürünün çevresini boşaltıp yeniden çekin. | The floor, the wall or nearby items got into the model; clear the space around the product and shoot again. |
| `REMOVE_ITEMS_ON_PRODUCT` | Ürünün üstündeki eşyaları kaldırın. | Remove the items on the product. |
| `ADD_CLOSEUP` | Bu bölümün yakın çekim fotoğrafını ekleyin. | Add a close-up photo of this part. |
| `USE_PHOTO_ROUTE` | Bu ürün için telefonla tarama yerine fotoğraftan model yolunu kullanın. | For this product, build the model from photos instead of scanning with the phone. |
| `MORE_LIGHT` | Ortam karanlık; ışığı artırın. | The room is dark; add light. |
| `LEFT_SIDE_DARK` | Ürünün sol tarafı karanlık; o tarafı aydınlatın. | The left side of the product is dark; light that side. |
| `RIGHT_SIDE_DARK` | Ürünün sağ tarafı karanlık; o tarafı aydınlatın. | The right side of the product is dark; light that side. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürün duvara dayalı; taramada "sabit ürün" modunu seçin. | The product stands against a wall; choose the "fixed product" mode when scanning. |
| `CLEAR_SURROUNDINGS` | Ürünün çevresini boşaltın. | Clear the space around the product. |
| `CHECK_SIZE` | Girdiğiniz ölçüler fotoğraftaki oranlara uymuyor; genişlik, derinlik ve yüksekliği kontrol edin. | The size you entered does not match the proportions in the photo; check the width, depth and height. |
| `PHOTO_NOT_FRONTAL` | İlk fotoğraf ürünün ön yüzünü tam karşıdan göstermiyor; ölçü karşılaştırılamadı. Ön yüzü tam karşıdan çekin. | The first photo is not a straight view of the front, so the size could not be compared. Shoot the front straight on. |
| `part.HANDLE` … `part.FRONT` | kulp, ayak, kenar, yüzey, arka, üst, ön | handle, leg, edge, surface, back, top, front |
| `band.RESHOOT` | Yeniden çekim önerilir | Re-shoot recommended |
| `band.NEEDS_WORK` | Geliştirilebilir | Needs work |
| `band.GOOD` | İyi | Good |
| `route.SCAN` | Bu ürün telefonla taranabilir. | This product can be scanned with the phone. |
| `route.PHOTO` | Bu ürün için fotoğraftan model önerilir. | For this product a model from photos is recommended. |
| `route.EITHER` | Bu ürün telefonla taranabilir veya fotoğraftan modellenebilir. | This product can be scanned with the phone or modelled from photos. |
| `blocker.THIN_PARTS` | İnce parçalar (çubuk, tel, ince ayak) taramada kaybolur. | Thin parts (rods, wire, slim legs) are lost in a scan. |
| `blocker.SEE_THROUGH` | Arkası görünen örgü veya delikli yüzeyler taranamaz. | See-through weave or perforated surfaces cannot be scanned. |
| `blocker.MIRROR` | Ayna yüzeyler taramayı bozar. | Mirror surfaces break a scan. |
| `blocker.CHROME` | Krom ve parlak metal yüzeyler taramayı bozar. | Chrome and polished metal break a scan. |
| `blocker.HIGH_GLOSS` | Çok parlak (lake) yüzeyler taramayı bozar. | High-gloss (lacquer) surfaces break a scan. |
| `slot.FRONT` … `slot.CLOSEUP` | Ön, Sol çapraz, Sağ çapraz, Yan, Arka, Yakın çekim | Front, Left diagonal, Right diagonal, Side, Back, Close-up |

- No sentence holds a number, a placeholder, the words "puan" / "score", a model name or a limit.
- The card's own texts (heading, pending, empty, the "tips, our team decides" line, the confirm) are under
  `vendorModel.ai.*` and `vendorModel.precheck.*`.
- Admin-only texts are under `admin.models.ai.*`: the disclaimer and hint, states, `flaw.<CODE>` for the 12 flaw
  codes, `severity.minor|major`, `view.<view>` for the six views, `skip.<reason>` for the four skip reasons,
  `waiting.BUDGET|OFF`, the four re-judge errors, the evidence and pre-check card texts. They must never be reused on
  a vendor page; a test greps the vendor components for `admin.models.ai`.
- **The phone (M1, OC-06c-4 and 06f, not this spec's code):** the same 39 keys in
  `apps/mobile/src/i18n/locales/tr.json` and `en.json`, with the same test through `missingCaptureAdviceKeys`. The
  table above is the source for both clients so that a vendor reads one wording.

## Shared with OC-10a (parts 11 to 13)

OC-09 builds three components in `apps/web/src/components/capture/` and OC-10a uses them; neither item waits for the
other, and whichever lands first creates the folder.

| Component | Props (all data `unknown`, parsed inside) | OC-09 uses it for | OC-10a uses it for |
| --- | --- | --- | --- |
| `CaptureAdviceList` | `advice`, optional `action(code)` slot, optional `emptyText` | the vendor advice card, the pre-check card, the admin's "advice as the vendor reads it" | part 11: what the photo set lacks and close-up requests that arrive as advice codes; part 12: advice beside a version |
| `CaptureBandChip` | `band` | the vendor card, "Vendor sees" on the admin card | parts 12 and 13: the band a version's checks give (D5 of OC-10a: the same three values, derived from checks, not from a score) |
| `BeforeAfterViewer` | `panes: { label, images: { view, source }[] }[]`, `selectedView`, `onSelectView`, optional `overlay(pane, view)` | before and after repair | part 12: photo beside render with the marking layer passed as `overlay` (the marking itself is OC-10a's); part 13: old version beside new |

- `source` is `{ url }` (presigned, scan repair) or `{ apiPath }` (bytes through the API with credentials, as
  OC-10a D8 requires for vendor reads and A2 for evidence). One small `ReviewImage` handles both, with the alt text,
  the expiry retry and the load-failure state.
- Slot labels (`captureAdvice.slot.*`) are in the locale from part W1 on, so part 11 adds no key for them.
- Not shared: OC-10a's check flags and questions have their own code list and texts (OC-10a D5, D7), and its compare
  view, marking, history and accept are its own. OC-09 adds no screen for photo-model runs.
- The admin detail of a photo model (OC-10a part 10) is the same page. OC-09 lays the page out as sections (viewer,
  AI card, review images, evidence, pre-check history, decision), so part 10 adds its run section and passes its
  version renders to the same viewer. For that tier the AI card shows "Photo models get no AI note" until OC-10a's
  open question 3 is answered; OC-09 does not touch the tier unions (OC-10a part 10 owns them).

## Parts

Each is a day or less. "Now" means the API it reads exists in `766b7ad0`. API parts wait until the agents now working
in `apps/api` have landed; none of them is needed for W1 to W6.

| # | Part | Start |
| --- | --- | --- |
| 0 | Check the admin viewer against the detail route (`glbUrl` / `previewUrl`, see "Found, not run"); fix on the side that is wrong, with a test of the page against the route's real shape | **now** |
| W1 | `captureAdvice.*` in `tr` and `en` (table above) and `i18n/captureAdviceLocales.test.ts` | **now**; the Turkish needs the owner's reading before release |
| W2 | `components/capture/`: `CaptureAdviceList`, `CaptureBandChip`, their tests; `components/ui/ConfirmDialog` | **now**, after W1 |
| W3 | Vendor advice card: `VendorAsset.aiReview`, the card and its four states, polling | **now**, after W2 |
| W4 | Vendor pre-check card (GET) and the "scan anyway" confirm | **now**, after W2 |
| W5 | Admin AI card: types, state table, result block, re-judge, polling, the disclaimer, the list column, `admin.models.ai.*` keys with their coverage test | **now** |
| W6 | `BeforeAfterViewer` and `ReviewImage`; the admin before/after section with the axes caption | **now** |
| A1 | API: `aiReviewInfo` on `GET admin/assets/:id`: the judge's gate and, when there is no row, why (`NOT_A_SCAN`, `NO_EVIDENCE`, `NO_RENDERS`, `PROCESSING`, `DECIDED`, or `EXPECTED`), from the rules the enrolment already uses. Then the card's "why" lines | after the API agents land |
| A2 | API: `GET admin/assets/:id/evidence` (live sets of the root: id, dates, consent version, whether the judge may use it, per-frame width, height, bytes) and `GET admin/assets/:id/evidence/:evidenceId/frames/:index` (JPEG bytes, sha checked, live checked before and after the read as `readFrames` does, `Cache-Control: private, no-store`, catalog area, throttled; audit per open question 2). OpenAPI regenerated | after the API agents land (they are in `capture-evidence`) |
| W7 | Admin evidence card on A2 | needs A2, W6 |
| A3 | API: `GET admin/products/:productId/capture-prechecks?limit=20` with an admin projection of the stored rows (D4) and `CapturePrecheckStore.list` | after the API agents land |
| W8 | Admin pre-check history card on A3 | needs A3 |
| A4 | API and worker: say which render shows the product's front and how far before is turned against after (from the stored yaw), as `repairReview.frame`; then real view names in the viewer. Needs a look by whoever owns OC-07: this spec has not derived the mapping | needs an OC-07 owner's answer |
| A5 | API: `available` beside `precheck` in the pre-check GET (the gate), so W9's button can be hidden instead of failing | with W9 |
| W9 | Vendor: run a pre-check from the browser (two photos, re-encode, consent step, the error sentences) | needs OC-10a part 11's re-encode and a web consent step, and A5 |
| M1 | Phone (OC-06, another agent): the 39 keys and the parity test in `apps/mobile`; advice on the status screen (06c-4); a confirm on the native "3D tara" button when the stored pre-check has `scanWarning` | theirs; W1's table is the input |
| 10 | Manual pass at 360 × 640 in the app's webview and with a screen reader on the three new vendor surfaces and the admin page; findings fixed | needs W3 to W6 and a running dev stack (the owner's go) |

No migration. No new setting. No model call is added by any part.

## Tests

- **Locale (W1):** for `tr` and `en`, `missingCaptureAdviceKeys((key) => non-blank string at key)` is `[]`; both
  locales have the same keys under `captureAdvice`; no value holds `{{`, a digit, "puan" or "score". A second test
  walks `CAPTURE_FLAW_CODES`, the views, severities and the four skip reasons against `admin.models.ai.*`.
- **Advice list (W2):** known codes give their sentences in order; a part is added in brackets; an unknown code, an
  entry without a code and a non-array give nothing; with a locale that lacks one key the entry is left out and no
  key text, "failed validation" or fallback sentence appears.
- **Band chip:** renders for the three values, nothing for null, absent, a number or an unknown string.
- **Vendor advice card (W3):** the four states; a response carrying `score`, `flaws`, `noteTr`, `model`,
  `promptVersion` renders none of them (the leak test); polling is on only while a version is in progress or its
  review is `PENDING`, and stops after the bound.
- **Pre-check card (W4):** null gives no card; a failed GET gives no card and no alert; `scanWarning` shows blockers
  and makes the scan button open the dialog; "Scan anyway" posts exactly today's message; "Cancel" posts nothing;
  with no pre-check the button posts at once (today's `VendorModelPage.scan.test.tsx` cases stay green); the button
  is never disabled; dialog focus and Escape.
- **Admin card (W5):** every row of D2's table from a fixture; an older `result` under a newer failed row is marked;
  the four re-judge errors; the approve and reject controls are identical (same DOM, same enabled state) with and
  without a judgement, with a score of 5 and of 95; nothing in the reject modal is prefilled.
- **Viewer (W6):** one pane and two panes; arrow keys move the view; alt texts; an image error refetches once and
  then shows the failure; no pane without images is drawn.
- **API parts:** A2: a frame of an expired, withdrawn or other product's set is 404; a non-admin is 403; the response
  is `no-store`; no key or bucket name is in any body. A3: rows of another product never appear. A1: each reason
  from a fixture lineage. Vendor routes are unchanged by all three (the existing projection tests stay).
- Not automated: the phone-width and screen-reader pass (part 10).

## Out of scope

- The judge, the pre-check and their prompts (OC-08); the leave check (08d); any change to what the API sends a vendor.
- Auto-approval, auto-rejection, sorting or filtering the review queue by score, mail or push about advice.
- The photo-model compare view, marking, questions, history and accept (OC-10a parts 11 to 13) and the judge choosing
  between a scan and a photo model (OC-11).
- The native screens (OC-06): status screen advice, the pre-check screen, the app bar's scan button.
- Rendering review views at 512 px (OC-08 results; the worker and `REVIEW_RENDER_SIZE` are still 256).
- The four worker rejection codes without a translation (OC-08 "What the code gives us"): they are `assetIssues.*`,
  not advice.
- An admin action to delete a scan's photos (`expireByAdmin` exists without a route).

## Not verified

- Nothing was run: no dev server, database or browser. All facts above are from reading the code at `766b7ad0` plus
  the uncommitted work of other agents in `apps/api/src/capture-evidence`, which may still change line numbers there.
- The `glbUrl` / `previewUrl` mismatch (part 0) is read from both files, not seen in a browser.
- How the embedded panel authenticates image requests. The web client uses cookies (`api/client.ts`,
  `credentials: 'include'`); whether a plain `<img>` to an API path works inside the app's webview was not tried,
  which is why `ReviewImage` fetches through the client.
- Whether the presigned review links load inside the webview (another origin) and under the page's content security
  policy.
- The mapping from the stored yaw to "which view is the front" (A4), and whether every repair child stores a yaw.
- The exact label of the fixed-product mode in the app, which `AGAINST_WALL_USE_FIXED_MODE` quotes.
- Real judgements: only the four synthetic cases of `OC-08-results.md` exist, so the result block's lengths (note up
  to 400 characters, flaw counts) are from the schema, not from data.
- Contrast of the existing colour tokens against AA; the 44 px target on the existing page's buttons (some are 36 px).

## Open questions for the owner

1. **How the admin sees the score.** (a) The number with its three part scores, plain, with the line that one call
   can be several points off; in the list as a number, no sorting (proposed). (b) Words only on the list ("judged",
   "waiting"), the number on the detail alone. (c) As (a) plus sorting the queue by score, lowest first.
2. **Shoot photos on the admin page.** (a) Shown as thumbnails through the API, and each admin's first look at a set
   is written to the audit log (proposed). (b) Shown, without an audit line. (c) Not shown in this item: the admin
   judges from the renders and the AI note only.
3. **Does the vendor see the repair's before and after?** The vendor routes already send them. (a) No, admins only
   (proposed: this spec's "nothing else"). (b) The after images only, so the vendor sees what will be published.
   (c) Both, as the admin sees them.
4. **Tone of the Turkish sentences.** (a) Direct and short, as in the table ("…yeniden çekin.") (proposed).
   (b) Softer, as a suggestion ("…yeniden çekmenizi öneririz."). (c) Direct for pre-check sentences, softer for a
   judgement's advice.
5. **What "scan anyway" offers beside it until the photo route exists.** (a) Only "Scan anyway" and "Cancel", with the
   sentence that photos are the better way for this product (proposed). (b) A second button to the 3D support form
   (ask the team for a model). (c) Hide the pre-check card and the confirm until OC-10a part 11 ships.
6. **Running a pre-check in the browser.** (a) Not in OC-09: the page shows the stored result; a new check comes from
   the phone or with OC-10a's photo upload (proposed, part W9 stays last). (b) Build it now with its own consent step
   on the web, about two more days. (c) Never on the web; the phone only.

## Owner answers (2026-11-14)

1. **Admin score:** a plain number with the three part scores and a "can be several points off" line, in the list
   too; no sorting, no colour.
2. **Shoot photos on the admin page:** shown as thumbnails through the API; each admin's first look at a set is
   written to the audit log.
3. **Repair before/after for the vendor:** the vendor sees both (this changes the spec's proposal of admins only).
4. **Tone of the Turkish advice:** short and direct, polite plural ("…yeniden çekin.").
5. Not asked, orchestrator's choice (the simpler, reversible option): "scan anyway" offers only "Scan anyway" and
   "Cancel" until the photo route exists; running a pre-check from the browser is not part of OC-09.
