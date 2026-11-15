# OC-09 — Review UI: the AI note for admins, advice and repair images for vendors

Status: spec rev 2 (2026-11-14), after the architect review of rev 1 (`OC-09-review-rev1.md`, "approve with
changes"; what it changed is in "Review outcome") and the owner's answers of the same day (at the end). Nothing of
OC-09 is built; part 0 (the admin viewer's link) is being fixed by a web agent now. Depends on OC-08 (08b-1, 08b-2,
08c built in the API), OC-07 (repair renders) and OC-05 (evidence). Web (`apps/web`), one shared-package part, and
API parts listed on their own; the phone's tasks are named for OC-06 (`apps/mobile` is another agent's). Shares
three components with OC-10a parts 11 to 13.

## Goal

Plan item OC-09 (`OC-00-plan.md` §10): "Admin and vendor review UI (score, note, before/after)". The API judges
scans, stores pre-checks and makes repair renders; no screen shows any of it.

1. **Admin detail:** the AI note of a scan (score, band, flaws, note, model and prompt version, when judged,
   failures), the repair's before and after renders, the shoot photos that are still live, the product's pre-check
   history, and a sentence on the page that the AI note decides nothing. Approve and reject stay as they are.
2. **Vendor:** advice sentences in the vendor's language, the band only when the server sends one, the repair's
   before and after (owner answer 3), and the stored pre-check with its route proposal. Never a score, flaw, note,
   limit or model.
3. **Locale:** one `tr` and one `en` text per key of the shared list, kept once for both clients, with the test that
   calls `missingCaptureAdviceKeys`.
4. Empty, pending, failed and switched-off states for all of the above.
5. Accessibility and a phone-width layout: vendor pages (and the admin panel) also run in the app's webview.

## Rules carried in (`OC-00-plan.md` §2)

- **Decision 5:** every model goes to an admin with an AI score, a short note and before/after images.
- **Rule 11:** an AI judgement never rejects or decides.
- **Rule 12:** vendors see advice and a three-step band, never the score, flaws, note, limits or model.
- **Rule 19:** a failed check never ships silently: a failed or skipped judgement, a missing render and an expired
  photo set are each said on the admin page; an unknown code is left out, never replaced by another sentence.
- **Rule 21:** the referee's score does not rank or gate versions: no sorting, filtering or colouring by score; the
  detail's version list never carries a judgement; photo-model versions have no score.
- **Owner answers (OC-08, 2026-11-14):** the band's limits stay empty until about 50 scans are compared; a scan
  blocker is a warning with a "scan anyway" confirm and never disables scanning.

## What the code gives us today (verified 2026-11-14; lines re-checked at `bc84cea6`)

API, routes that exist:

- `GET admin/assets` (`apps/api/src/admin/admin-assets.controller.ts:93-127`) and `GET admin/assets/:id`
  (`:206-248`) carry `aiReview` and `repairReview`. The detail drops `glbUrl` and returns `previewUrl`, signed anew on
  every call (`:237-246`). `POST admin/assets/:id/judge` (`:129-134`); its errors
  (`capture-ai/capture-judge.service.ts:91-119`): 503 `CAPTURE_JUDGE_OFF`, 409 `JUDGE_NOT_ELIGIBLE`
  (`details.reason`), 409 `JUDGEMENT_PENDING`, 429 `JUDGE_LIMIT`. Approve (`:136`) and reject (`:250`) read no
  judgement.
- Admin `aiReview` (`capture-ai/judge-projection.ts:121-136`): the newest row's `status` (`PENDING`, `DONE`,
  `SKIPPED`, `FAILED`), `trigger`, `skipReason`, `failureCode`, `attempts`, `waiting` (`BUDGET`, `OFF`, null),
  `nextAttemptAt`, `requestedAt`, `finishedAt`, and `result` (`:104-119`): the newest `DONE` row with `score`,
  `layout`, `detail`, `materials` (each may be null), `band`, `flaws`, `advice`, `noteTr`, `model`, `promptVersion`,
  `finishedAt`. **Null when the asset has no row** (`:138-141`), with no "one is expected": a root that waits up to
  20 minutes for its repair child has no row and will get one.
- Vendor `aiReview` on the vendor asset routes (`assets/vendor-assets.controller.ts:131-144`, `:223-241`): null,
  `{ status: 'PENDING' }`, or `{ status: 'DONE', advice, band? }` (`judge-projection.ts:27`, `:82-93`). `PENDING` is
  sent while any row waits, which can last until the next UTC month. An advice entry's part may be absent (`:41`).
- `repairReview` (`vendor-assets.controller.ts:49-73`), **for admins and for the owning vendor**: `previews.before` /
  `previews.after`, six entries each (`{ view, width, height, contentType, url }`), every URL signed anew for 300 s
  on each response (`:59-63`). Views `front`, `back`, `left`, `right`, `top`, `bottom` at 256 px
  (`apps/api/src/storage/review-keys.ts:7-11`; `apps/worker/src/repair/contracts.ts:31`). A phase without a valid
  manifest or without the review bucket is absent. The views follow the file's axes: on a repaired child "front" can
  show the back panel, and before and after can be turned against each other (`OC-08-results.md`,
  `OC-07-scan-repair-v2.md` "Previews"); the stored yaw (`contracts.ts:47`, `:70`) is not exposed.
- Pre-check: `POST` and `GET vendor/products/:productId/capture-precheck`
  (`capture-ai/capture-precheck.controller.ts:100`, `:151-160`; the GET has no gate and no consent check). Vendor JSON
  (`capture-ai/precheck-rules.ts:137-158`): `route`, `scanWarning`, `blockers`, `size`, `advice`, `photos`.
  **Nothing produces a stored pre-check today:** the switch is off, `apps/mobile/src` never calls the route, and the
  web has no upload for it.
- Shared list `packages/scene-schema/src/captureAdvice.ts`: 15 + 7 + 3 + 3 + 5 + 6 = 39 keys
  (`captureAdviceKeys`, `:160`), `missingCaptureAdviceKeys` (`:172`), the `…Of` parsers (`:187-226`),
  `captureAdviceText` (`:242`), which drops an entry whose sentence is missing and appends a part as
  "`sentence (part)`". Only advice sentences get that protection: band, route, blocker, slot and part labels have key
  builders only.

API, routes that do **not** exist:

- **Shoot photos for an admin.** `forAsset` and `readFrames` are in-process (`capture-evidence.service.ts:294`,
  `:305-317`; `readFrames` reads the whole set); the class says it never hands out "a link or image bytes" (`:68`);
  the evidence storage client has no presign. OC-05 left "links or a proxy" to this spec
  (`OC-05-capture-evidence.md:144-145`). The consent text names "authorised people of the Renoda team who review the
  models" (`packages/legal/documents/object_capture/en/v1.md:12`).
- **Pre-check history** (`precheck-store.ts:54` has `latest` only) and **which render is the real front**.

Admin roles (`apps/api/src/admin/admin-access.ts:14-40`): the `catalog` area admits `SUPER_ADMIN`, `MODERATOR`,
`VENDOR_OPS` and `ANALYST`; `ANALYST` is read-only (any non-safe method is refused). Those who may approve or reject
a model are therefore `SUPER_ADMIN`, `MODERATOR` and `VENDOR_OPS`.

Web:

- No screen reads `aiReview`, `repairReview` or a pre-check; no `captureAdvice` key exists in either locale.
- The client sends a bearer token from the auth store; the cookie is only for refresh (`api/client.ts:1-5`,
  `:99-105`), and `api()` parses every body as JSON (`:119-120`). So an `<img>` cannot load an API path, anywhere.
  There is no content security policy (`infra/Caddyfile:25-29`), so presigned images are not blocked today.
- Admin detail `pages/admin/AdminModelDetailPage.tsx`: viewer, report, recess card, `DecisionBar` (`:183-239`).
  `useAssetDetail` (`admin/products.api.ts:187`) does not poll. **The viewer reads `a.glbUrl`, which the route has
  not sent since `15111cec`: every version shows "no model"** (review, part 0; being fixed, with a holder that keeps
  the first link per `asset.id + updatedAt`).
- Vendor model page `pages/vendor/VendorModelPage.tsx`: `assets.isError` replaces the whole page (`:135`); "Scan with
  phone" inside the app posts `{ type: 'scan', productId }` (`:165-170`); the button is `size="sm"`, 36 px
  (`components/ui/Button.tsx:23`). `useVendorAssets` polls every 2.5 s only while a version is processing
  (`vendor/products.api.ts:15`, `:337-345`); queries retry once (`main.tsx:14`).
- i18n: `i18n/index.ts` (fallback `tr`, no missing-key handler, so a missing key prints the key);
  `test-i18n.ts` falls back to `en`. Parity is tested per area (`i18n/familyLocales.test.ts`). Playwright specs exist
  in `apps/web/e2e`. No dialog under `components/ui`.
- Phone: both scan entries (the page's `scan` message and the app bar's own "3D tara") end in `openProductScan`
  (`apps/mobile/src/panel/VendorPanelRoute.tsx:12-14`, `:20-30`), which opens `/vendor-scan`
  (`src/app/vendor-scan/index.tsx` → `objectCapture/ScanScreen.tsx`). Mobile's i18n is the same shape
  (`src/i18n/index.ts`). Both clients consume `@keyif/scene-schema` from its `dist` (tsup, one entry).

## Design

### D1. The AI note decides nothing, and the page says so

- The AI card opens with one always-visible sentence, `admin.models.ai.disclaimer` (tr: "Bu not yapay zekânın
  görüşüdür; hiçbir şeye karar vermez. Onay ve ret sizin kararınızdır." / en: "This note is the AI's opinion and
  decides nothing. Approving or rejecting is your decision."). The decision buttons point to it with
  `aria-describedby`.
- `DecisionBar` is not changed: same buttons, order and enabled state in every AI state. Nothing from a judgement is
  copied into the reject reason or the note field. No approve shortcut inside the AI card.
- **The score (owner answer 1)** is a plain number with the three part scores and the line
  `admin.models.ai.scoreHint` ("One judgement can be several points off"), on the detail and as a number in the list.
  No colour, no threshold, no sorting, no filtering, on either. A test renders the decision controls at score 5, 95
  and without a judgement and asserts identical DOM and enabled state.
- The `versions` list on the detail never shows a judgement (the route does not send one per version; the page must
  not add it).

### D2. Admin detail: the AI card

A card in its own file (`pages/admin/model/AiNoteCard.tsx`), mounted with one line in the right column.

| `aiReview` | Shown |
| --- | --- |
| absent or `null` | "No AI note yet." With A1: "one is expected" or the reason there will be none |
| `PENDING`, `waiting: null` | "Being judged" with `requestedAt`; `role="status"` |
| `PENDING`, `waiting: 'BUDGET'` | "Waiting: budget", with `nextAttemptAt` when set |
| `PENDING`, `waiting: 'OFF'` | "Waiting: the AI judge is switched off or not set up." |
| `DONE` | the result block |
| `DONE` with `score: null` | the result block with "No score" in place of the number; flaws, advice and note as sent |
| `SKIPPED` | "Not judged: <reason>" (`admin.models.ai.skip.<skipReason>`) |
| `FAILED` | "The judgement failed", `failureCode` as written, `attempts` |
| a `result` older than the newest row | the result block under "From <date>; a newer judgement is waiting / failed / was skipped" |

Result block: the score and part scores as "72 / 100"; "Vendor sees (from this score): <band>" or "Vendor sees:
advice only"; flaws (`admin.models.ai.flaw.<CODE>`, severity, the view's label; choosing one selects that view in
the viewer); the advice as the vendor reads it; `noteTr` as plain text with `lang="tr"`; a footer with `model`,
`promptVersion`, `trigger`, `finishedAt`. An unknown flaw is left out; an unknown skip reason or failure code is
printed as its code (admins only).

- **W5a ships without polling:** a "Refresh" link refetches the detail.
- **Re-judge and polling (W5b)** come after the link holder exists (below): the button (inside `AdminWrite`, only in
  `ADMIN_REVIEW`) posts and refetches; four error sentences; the detail refetches every 5 s while `PENDING` with
  `waiting: null`, for at most 5 minutes after the press or the page opening.
- **List (W5c):** one column "AI": the score as a number, or a state word (being judged, waiting, failed, none). No
  sort control, no filter, no colour.

### D3. Signed links are held by identity

Every response signs new links (`previewUrl`, twelve render links). A refetch must not reload a model or an image.

- Part 0 builds the holder for `previewUrl`: the first link per `asset.id + updatedAt` is kept. `ReviewImage` uses
  **that holder**, not a second mechanism, keyed by `asset.id + updatedAt + phase + view`: it keeps its first link and
  takes the newest one only after a load error or when its own 300 s have passed. No refetch is triggered by one
  image's error; the image takes the link the next response brings, and after a second failure shows "The image
  could not be loaded" with a retry that refetches.
- Test: two responses with different links for the same asset cause no second load of the model or of any image.
- This is a precondition of W5b (admin polling) and of the vendor viewer, whose list already polls.

### D4. Before and after (admin and vendor)

`BeforeAfterViewer` in `components/capture/`, used on both pages (owner answer 3).

- Input: one or two panes, each a label and up to six `{ view, source }`. A repair child: "Before repair" and "After
  repair" from `repairReview.previews`. Six view buttons (a radio group); both panes show the same view. Side by side
  from 640 px, stacked below. No drag-to-compare slider (before and after are rendered in different frames).
- **All of its texts are neutral:** `captureReview.view.<view>`, `captureReview.pane.before|after|renders`,
  `captureReview.axesNote`, `captureReview.loadFailed`. Nothing in `components/capture/` reads `admin.*`.
- Caption until A4: "Views follow the file's axes. On a repaired model 'front' can show the back, and before and after
  can be turned against each other."
- Images are 256 px, shown at their size up to 2×.
- **Admin:** full width under the grid. A root with only a before manifest: one pane, "Renders of the scan". No
  manifest: "No renders for this version" (never an empty box).
- **Vendor:** a section under the preview for the selected version, **only when it has both phases** (a repaired
  version); otherwise nothing is drawn and nothing is said. The vendor sees the images and the caption, no flaw
  marks, no analysis numbers. (Whether a vendor also sees the single-pane renders of an unrepaired scan: open
  question 3.)

### D5. Shoot photos and pre-check history (admin; both need an API part)

**Shoot photos (owner answer 2; A2, W7).**

- The card is **closed by default** and shows metadata only: per live set its date, expiry date, frame count, whether
  the AI may use it (consent version), and whether this admin has opened it.
- "Show photos" is `POST admin/assets/:id/evidence/:evidenceId/view`. It writes the audit row `evidence.view` (actor,
  set, asset, product) the first time this admin opens this set and returns the frame list; later presses write
  nothing. Being a non-safe method, it is refused for read-only roles by the existing guard.
- A frame is `GET admin/assets/:id/evidence/:evidenceId/frames/:index`. It applies the same role rule explicitly
  (roles in `READ_ONLY_ROLES` are refused although it is a GET) and answers 403 `EVIDENCE_VIEW_REQUIRED` unless this
  admin's `evidence.view` row for the set exists. So the photos are visible only to `SUPER_ADMIN`, `MODERATOR` and
  `VENDOR_OPS`, the roles that may decide on a model, and never without the audit row. A read-only admin sees the
  metadata and "Your role cannot view shoot photos".
- There is no smaller rendition: a "thumbnail" is the stored frame (at most 1280 px) drawn small. Frames load only
  after "Show photos", four at a time. A click opens one at full size in a native `<dialog>` (`showModal()` gives the
  focus trap and Escape).
- Bytes come through the API into blob URLs (`ReviewImage` with `{ apiPath }` and a small `apiBlob()` helper beside
  `api()`). They are revoked and the card cleared on unmount, **on a successful approve or reject** (approval expires
  the set in its transaction), and whenever a refetch no longer lists the set. A 404 on any frame switches the whole
  card to "No photos are kept for this scan".
- No download button; alt texts never describe content ("Photo 3 of 9 from the shoot").
- No live set: "No photos are kept for this scan (not consented, withdrawn, expired or deleted after approval)."
  Storage off: "Photo storage is switched off."

**Pre-check history (A3, W8).** The product's last 20 pre-checks, newest first: when, source, the model's route, the
proposal after the blocker rule, blockers, conditions, photo slots, the size verdict against the size declared now
with the stored ratio, complexity, reflective, prompt version, model. Stacked rows below 640 px. Empty: "No
pre-check was run for this product."

Without A2 or A3 the matching card is not rendered.

### D6. Vendor: advice, band, pre-check

**Advice card** (`pages/vendor/model/AiAdviceCard.tsx`, one-line mount under the `Lock` box):

| Vendor `aiReview` | Shown |
| --- | --- |
| absent or `null` | nothing |
| `PENDING`, within the bound | "Tips for this scan are being prepared." (`role="status"`) |
| `PENDING`, after the bound | "Tips are not ready yet." It promises nothing and gives no reason (review of `c41f0ff0`: a `PENDING` row can start late or never run) |
| `DONE`, at least one sentence | the band chip if sent, the sentences, and "These are tips. Our team reviews your model and decides." |
| `DONE`, no sentence | the band chip if sent, and "No tips for this scan." |

- The props type holds only `status`, `advice`, `band`, each read through the shared parsers. Leak test: a response
  with `score`, `flaws`, `noteTr`, `model`, `promptVersion` renders none of them.
- **Polling (as built, after the review of `c41f0ff0`):** only the model page asks for it (`useVendorAssets(id, { tips:
  true })`; the product edit page and the 3D support page do not poll for tips). While any version's review is
  `PENDING`, by the age of the youngest such version: every 10 s in its first two minutes, every 30 s until 30 minutes
  (20 minutes of waiting for a repair child, plus the call), then every 5 minutes for as long as it stays `PENDING`.
  The pace depends on the versions alone, not on when the page was opened. A hidden tab does not poll, and the list is
  refetched when the tab becomes visible again. The default single retry stays.
- **Clock (left as it is):** the bound compares the browser's clock with the server's `createdAt`. A wrong clock moves
  the moment the line changes from "being prepared" to "not ready yet" and the polling pace; it cannot hide or invent
  tips. The server does not send its time on this route.
- **Error state:** the page-replacing error becomes `isError && !data`; a failed background refetch leaves the page
  as it was.
- `USE_PHOTO_ROUTE` is a sentence only (its wording: open question 1); OC-10a part 11 may pass the advice list an
  `action` for it.

**Pre-check card (W4), read-only.** `GET …/capture-precheck` once; null or a failed request: no card, no error. It
shows the route sentence, the blocker sentences in a warning box when `scanWarning`, the advice sentences, "Not in
the checked photos:" with slot labels when `missingFromThese` is not empty, and the date. It has no button and no
dialog. It is built only when something produces a stored pre-check (OC-06f on the phone, or the first flow that
calls the POST); until then it would show nothing with real data.

**"Scan anyway" is asked once, in the app (review B2).** The page keeps posting `scan` exactly as today; the web has
no confirm and no `ConfirmDialog`. The confirm lives at the start of `/vendor-scan`, where the page's message and
the app bar's "3D tara" meet (task M1b below). It offers "Scan anyway" and "Cancel" only (owner answer 5). The scan
button on the page is never disabled or hidden because of a pre-check.

Running a pre-check from the browser is not part of OC-09 (owner answer 5).

### D7. A missing text never prints a key

One web helper, `captureText(key)`: the text when `i18n.exists(key)` and it is not blank, else null. The band chip,
route sentence, blocker sentences, slot labels and part labels go through it; a null drops that element (for the
route: the whole card). Advice sentences go through `captureAdviceText` with `i18n.exists`. The test builds its own
i18n instance (fallback `tr`, as production) that lacks one key of each kind and asserts that no text containing
`captureAdvice.` or `captureReview.` reaches the DOM.

### D8. The 39 texts live once, in `@keyif/scene-schema`

- `packages/scene-schema/src/captureAdviceTexts.tr.json` and `.en.json`, in the nested shape the keys imply
  (`{ "RESHOOT_MORE_LIGHT": "…", "part": { "HANDLE": "…" }, "band": {…}, "route": {…}, "blocker": {…}, "slot": {…} }`),
  exported from the index as `CAPTURE_ADVICE_TEXTS = { tr, en }`. The owner approves one file.
- **Why there and not a new package:** the code list, the key builders and the test helper are already in this
  package and all three apps depend on it. tsup inlines an imported JSON into `dist/index.js` and `index.cjs`
  (`resolveJsonModule` is on in `tsconfig.base.json`), so **Vite and Metro need nothing**: both resolve the package
  to its `dist` as today, and no `exports` subpath is added (Metro's handling of subpaths was not checked). The API
  carries about 4 kB of text it does not read. A new package would need five `package.json` edits, a build-order
  entry and the same tsup setup for no gain. Rejected alternative: a table in this document with a cross-client test.
- **Each client merges at init:** `resources.tr.translation.captureAdvice = CAPTURE_ADVICE_TEXTS.tr` (and `en`), in
  `apps/web/src/i18n/index.ts`, `apps/web/src/test-i18n.ts` and `apps/mobile/src/i18n/index.ts`. The clients' own
  JSON files hold no `captureAdvice` key.
- **Tests.** In the package (`captureAdvice.test.ts`): for both files `missingCaptureAdviceKeys` is `[]`, no key
  outside `captureAdviceKeys()` exists, the two files have the same keys, and no value is blank or holds `{{`, a
  digit, "puan", "score" or a model name. In each client: one test that its real i18n instance has no missing key
  (`missingCaptureAdviceKeys((key) => i18n.exists(key))`) in `tr` and `en`, and that its local locale files have no
  `captureAdvice` entry.
- **The part is shown as a label, not after the full stop.** The package gains
  `captureAdviceParts(value, translate, exists?) → { sentence, part | null } | null` (additive;
  `captureAdviceText` stays). The web list renders the part as a small label after the sentence ("Bölüm: kulp").
- **Release gate:** the step that turns `CAPTURE_JUDGE_ENABLED` or `CAPTURE_PRECHECK_ENABLED` on for vendors gets a
  checklist line in `docs/ops`: "the owner has read `captureAdviceTexts.tr.json` at this commit".

Texts (owner answer 4: short, direct, polite plural). Sentences for codes that may come without a part no longer
point at one, and no sentence quotes a label of the app:

| Key | tr | en |
| --- | --- | --- |
| `RESHOOT_MORE_LIGHT` | Ürünü daha aydınlık bir ortamda yeniden çekin. | Shoot the product again with more light. |
| `RESHOOT_SOFTER_LIGHT` | Sert ışık parlama ve gölge bırakmış; daha yumuşak ışıkta yeniden çekin. | Hard light left glare and shadows; shoot again in softer light. |
| `RESHOOT_SIDE_PASS` | Eksik kalan yüzü de görecek şekilde yeniden çekin. | Shoot again so that the missing side is seen too. |
| `RESHOOT_SLOWER` | Görüntü bulanık; telefonu daha yavaş hareket ettirerek yeniden çekin. | The images are blurred; shoot again moving the phone more slowly. |
| `RESHOOT_CLEAR_SURROUNDINGS` | Zemin, duvar veya yandaki eşyalar modele karışmış; ürünün çevresini boşaltıp yeniden çekin. | The floor, the wall or nearby items got into the model; clear the space around the product and shoot again. |
| `REMOVE_ITEMS_ON_PRODUCT` | Ürünün üstündeki eşyaları kaldırın. | Remove the items on the product. |
| `ADD_CLOSEUP` | Yakın çekim fotoğraf ekleyin. | Add a close-up photo. |
| `USE_PHOTO_ROUTE` | (open question 1) | (open question 1) |
| `MORE_LIGHT` | Ortam karanlık; ışığı artırın. | The room is dark; add light. |
| `LEFT_SIDE_DARK` | Ürünün sol tarafı karanlık; o tarafı aydınlatın. | The left side of the product is dark; light that side. |
| `RIGHT_SIDE_DARK` | Ürünün sağ tarafı karanlık; o tarafı aydınlatın. | The right side of the product is dark; light that side. |
| `AGAINST_WALL_USE_FIXED_MODE` | Ürün duvara dayalı; taramaya başlarken bunu belirtin. | The product stands against a wall; say so when you start the scan. |
| `CLEAR_SURROUNDINGS` | Ürünün çevresini boşaltın. | Clear the space around the product. |
| `CHECK_SIZE` | Girdiğiniz ölçüler fotoğraftaki oranlara uymuyor; genişlik, derinlik ve yüksekliği kontrol edin. | The size you entered does not match the proportions in the photo; check the width, depth and height. |
| `PHOTO_NOT_FRONTAL` | İlk fotoğraf ön yüzü tam karşıdan göstermiyor; ölçü karşılaştırılamadı. Ön yüzü tam karşıdan çekin. | The first photo is not a straight view of the front, so the size could not be compared. Shoot the front straight on. |
| `part.HANDLE` … `part.FRONT` | kulp, ayak, kenar, yüzey, arka, üst, ön | handle, leg, edge, surface, back, top, front |
| `band.RESHOOT`, `NEEDS_WORK`, `GOOD` | Yeniden çekim önerilir; Geliştirilebilir; İyi | Re-shoot recommended; Needs work; Good |
| `route.SCAN` | Bu ürün telefonla taranabilir. | This product can be scanned with the phone. |
| `route.PHOTO` | (open question 1) | (open question 1) |
| `route.EITHER` | Bu ürün telefonla taranabilir veya fotoğraftan modellenebilir. | This product can be scanned with the phone or modelled from photos. |
| `blocker.THIN_PARTS` | İnce parçalar (çubuk, tel, ince ayak) taramada kaybolur. | Thin parts (rods, wire, slim legs) are lost in a scan. |
| `blocker.SEE_THROUGH` | Arkası görünen örgü veya delikli yüzeyler taranamaz. | See-through weave or perforated surfaces cannot be scanned. |
| `blocker.MIRROR` | Ayna yüzeyler taramayı bozar. | Mirror surfaces break a scan. |
| `blocker.CHROME` | Krom ve parlak metal yüzeyler taramayı bozar. | Chrome and polished metal break a scan. |
| `blocker.HIGH_GLOSS` | Çok parlak (lake) yüzeyler taramayı bozar. | High-gloss (lacquer) surfaces break a scan. |
| `slot.FRONT` … `slot.CLOSEUP` | Ön, Sol çapraz, Sağ çapraz, Yan, Arka, Yakın çekim | Front, Left diagonal, Right diagonal, Side, Back, Close-up |

Other namespaces, in the web's own locale files: `captureReview.*` (neutral: viewer views, panes, caption, load
failure), `vendorModel.ai.*` and `vendorModel.precheck.*` (the vendor cards), `admin.models.ai.*` (admin only: the
disclaimer and hint, states, 12 flaws, 2 severities, 4 skip reasons, waiting, re-judge errors, the photo and
pre-check cards). A test greps `pages/vendor`, `vendor/` and `components/capture/` for `admin.` keys and finds none.

### D9. States, in one place

| Situation | Admin | Vendor |
| --- | --- | --- |
| judge off | "No AI note yet" (A1: why); a waiting row says "switched off or not set up" | no advice card |
| expected, no row yet | "No AI note yet" (A1: "one is expected") | "Tips are being prepared" |
| judged | result block | advice, band if sent |
| failed, skipped | code and reason, re-judge (W5b) | no card once the API sends null |
| waiting long (budget) | "Waiting: budget", next attempt | "being prepared", then "not ready yet", no reason |
| no renders / one phase only | "No renders" / one pane | no viewer |
| photos gone | "No photos are kept" | — |
| read-only admin | metadata, "Your role cannot view shoot photos"; no re-judge | — |
| pre-check never run | "No pre-check was run" | no card |
| band limits empty | "Vendor sees: advice only" | no chip |
| decided by an admin | last result with its date; photo card cleared | no advice card; the viewer stays while the route sends previews |

### D10. Accessibility and phone width

- **New controls** on vendor pages are at least 44 px high. That is this spec's own target (WCAG 2.2 AA asks 24 px in
  2.5.8); existing 36 px buttons are not changed here. No state is told by colour alone.
- **One width is claimed and tested: 360 px**, no horizontal overflow.
- Advice is a `<ul>`; pending lines are `role="status"`; the view buttons are a radio group with arrow keys; every
  render has an alt text from pane and view; `noteTr` carries `lang="tr"`; no animation is added.
- Automated: keyboard and focus tests per component (viewer radio group, the photo `<dialog>`), and one Playwright
  spec at 360 × 640 with mocked routes over the vendor model page and the admin detail, asserting no horizontal
  overflow and the reading order of the new cards. An axe check needs a new dev dependency (open question 2).
- A screen-reader pass in the app's webview stays manual (part 10).

## Shared with OC-10a (parts 11 to 13)

Components in `apps/web/src/components/capture/`; whichever item lands first creates the folder.

| Component | Props (data `unknown`, parsed inside) | OC-09 | OC-10a |
| --- | --- | --- | --- |
| `CaptureAdviceList` | `advice`, optional `action(code)`, optional `emptyText` | vendor advice card, pre-check card, the admin's "as the vendor reads it" | part 11: missing views and close-up requests that arrive as advice codes; part 12: advice beside a version |
| `CaptureBandChip` | `band` | vendor card; the admin line names the source ("from this score") | parts 12, 13: the band its checks give; its admin line says "from the checks" |
| `BeforeAfterViewer`, `ReviewImage` | `panes`, `selectedView`, `onSelectView`, optional `overlay(pane, view)`; `source: { url } \| { apiPath }` | repair before/after on both pages; shoot photos through `{ apiPath }` | part 12: photo beside render, marking passed as `overlay`; part 13: old beside new; its proxied vendor images through `{ apiPath }` |

- `{ url }` ships with W6; `{ apiPath }` and `apiBlob()` ship with W7 (their first consumer). If OC-10a part 12 needs
  them first, it builds them to this description.
- A2's response helper for private image bytes (`Content-Length`, `Cache-Control: private, no-store`,
  `Cross-Origin-Resource-Policy: same-origin`, no `ETag`) lives in `apps/api/src/common/` and is the one OC-10a D8's
  vendor proxy uses.
- Slot labels are in the shared texts from S1 on.
- Not shared: OC-10a's check flags, questions, marking, history and accept.
- **Page collisions:** OC-10a part 10 edits `AdminModelDetailPage.tsx` and both tier unions; part 11 edits the vendor
  model page. Every OC-09 card is its own file with a one-line mount, and **W5a lands before part 10**. The AI
  card's sentence for `TIER3_PHOTO_MODEL` belongs to part 10 (the tier does not exist before it); until then the
  card renders from `aiReview` alone, which is null for that tier.

## Tasks for the phone (OC-06's agent; nothing here is built by OC-09)

- **M1a. Texts.** After S1: merge `CAPTURE_ADVICE_TEXTS` in `apps/mobile/src/i18n/index.ts`; a test in
  `apps/mobile/src/__tests__/` that `missingCaptureAdviceKeys((key) => i18n.exists(key))` is `[]` in `tr` and `en`
  and that `src/i18n/locales/*.json` hold no `captureAdvice` key.
- **M1b. The one "scan anyway" confirm.** In `apps/mobile/src/objectCapture/ScanScreen.tsx` (`ScanFlow`), at the two
  places a product becomes the scan's product (the `productId` parameter, `:322-331`, and a pick from the list,
  `:336`), before the consent step and the tips: read `GET /vendor/products/:productId/capture-precheck` (a new
  `objectCapture/precheck.api.ts`, 2 s timeout). When `precheck.scanWarning === true`, show a step with the title
  `objectCapture.scanWarning.title` ("Bu ürün için tarama büyük olasılıkla işe yaramaz"), the sentences of
  `captureScanBlockersOf(precheck.blockers)` from the shared texts, and two buttons: `scanAnyway` ("Yine de tara")
  continues as today, `cancel` ("Vazgeç") goes back. Null, an error, a timeout or an unknown shape: continue without
  asking. Both entries (`openProductScan` from the page's `scan` message and from the app bar,
  `panel/VendorPanelRoute.tsx:12-30`) and the vendor overview's entry pass through it. The `scan` message and both
  protocol copies stay as they are. Tests beside `__tests__/objectCaptureScreens.test.tsx`: warning shown, "Yine de
  tara" reaches the tips, "Vazgeç" leaves, a failed GET does not block.
- **M1c. Advice on the status screen** (OC-06c-4), with `captureAdviceParts`.

## Parts

Each is a day or less. Order: 0, S1, then W2 / W5a / W6 in parallel; W5a before OC-10a part 10.

| # | Part | Start |
| --- | --- | --- |
| 0 | Admin viewer reads `previewUrl`; the link holder per `asset.id + updatedAt`; a test with the route's real field names; `ProductDetail.model` type | **in progress** (web agent) |
| S1 | `@keyif/scene-schema`: the two JSON files, `CAPTURE_ADVICE_TEXTS`, `captureAdviceParts`, the package tests; web merges at init with its instance test | **can start now** (draft texts; `USE_PHOTO_ROUTE` and `route.PHOTO` need question 1 before release) |
| W5a | Admin AI card in its own file: types, the state table, result block, disclaimer, "Refresh", `admin.models.ai.*` keys and their coverage test, the identical-controls test. No polling, no re-judge, no list column | **can start now**; must land before OC-10a part 10 |
| W2 | `components/capture/`: `CaptureAdviceList`, `CaptureBandChip`, `captureText` helper, their tests with the missing-key instance | needs S1 |
| W6 | `BeforeAfterViewer` and `ReviewImage` (`{ url }` only) on part 0's holder; `captureReview.*` keys; the admin before/after section | needs part 0 |
| W3 | Vendor advice card in its own file: `VendorAsset.aiReview`, five states, polling by version age with back-off, `isError && !data` | needs W2 |
| W6v | Vendor before/after section (both phases only), the no-reload test under the vendor list's polling, the `admin.`-key grep test | needs W6 |
| W5c | Admin list column: score as a number or a state word; test that no sort or filter control exists | needs W5a |
| W5b | Re-judge button with its four errors; polling of the detail | needs W5a, part 0's holder, W6 (so no image reloads) |
| A1 | API: `aiReviewInfo` on `GET admin/assets/:id`: `EXPECTED` (the vendor's `expected` rule), or why none (`OFF`, `NOT_A_SCAN`, `NO_EVIDENCE`, `NO_RENDERS`, `PROCESSING`, `DECIDED`); then the card's lines | **can start now** (`capture-ai` and the admin controller are clean) |
| A2 | API: a new `admin-asset-evidence.controller.ts` (metadata GET, the audited `view` POST, the frame GET with the role and audit rule, throttle 60 a minute per user), one service method that reads a single frame with the live check before and after, the shared private-image response helper; the class comment and OC-05's "no image bytes in any response" test amended in the same change; OpenAPI regenerated | **can start now**; touches `capture-evidence` in one method only (OC-10a parts 7 and 10 will also edit that folder) |
| W7 | Admin photo card: closed by default, "Show photos", `{ apiPath }` and `apiBlob()`, the `<dialog>`, clearing on decision, refetch and 404 | needs A2, W6 |
| A3 | API: `GET admin/products/:productId/capture-prechecks?limit=20`, admin projection, `CapturePrecheckStore.list` | **can start now** |
| W8 | Admin pre-check history card | needs A3 |
| E1 | Playwright spec at 360 × 640 with mocked routes (vendor model page, admin detail): no horizontal overflow, order of the new cards | needs W3, W5a, W6v |
| W4 | Vendor pre-check card, read-only | needs a producer of stored pre-checks (OC-06f, or the first flow that calls the POST) |
| A4 | API and worker: which render is the product's front and the turn between before and after, as `repairReview.frame`; real view names | needs an answer from whoever owns OC-07 (the mapping is not derived here) |
| M1a–c | The phone's three tasks above | OC-06's agent; M1a needs S1; M1b can start now |
| 10 | Manual screen-reader pass in the app's webview; findings fixed | needs W3, W6v, W7 and a running stack (the owner's go) |

No migration, no new setting, no model call. A2 adds one audit action (`evidence.view`).

## Tests

- **Texts (S1):** as in D8, in the package and once per client.
- **Advice list, band chip, `captureText` (W2):** known codes in order; the part as a label; unknown codes, entries
  without a code and non-arrays give nothing; with an instance that lacks one advice sentence, one band, one route,
  one blocker, one slot and one part, nothing containing a key is rendered.
- **Vendor advice card (W3):** the five states; the leak test; polling on only while a review is `PENDING` and the
  version is younger than 30 minutes, 10 s then 30 s; a failed background refetch keeps the page.
- **Admin card (W5a):** every row of D2's table, including `score: null` and an older result under a newer failed
  row; the decision controls identical at score 5, 95 and with no judgement; nothing prefilled in the reject modal.
  **W5c:** the column shows a number or a word; no sortable header, no filter, no colour class derived from the
  score. **W5b:** the four errors; polling stops at the bound.
- **Viewer and links (W6, W6v):** one and two panes; arrow keys; alt texts; two responses with different links cause
  no second image load; an error takes the next link once, then shows the failure; on the vendor page no viewer for
  one phase; no `admin.` key under `pages/vendor`, `vendor/`, `components/capture/`.
- **A2:** a read-only role is refused on the POST and on the frame GET; a frame without this admin's view row is 403;
  the audit row is written once per admin and set; a frame of an expired, withdrawn or other asset's set is 404; the
  response is `no-store` with no key or bucket name; the vendor routes are unchanged. **W7:** nothing loads before
  "Show photos"; blobs are revoked on decision, on a refetch without the set and on a 404.
- **A1, A3:** each reason from a fixture lineage; rows of another product never appear.
- **E1:** as described. Not automated: part 10.

## Out of scope

- The judge, the pre-check and their prompts; the leave check; any change to what the API sends a vendor.
- Auto-approval, auto-rejection, sorting or filtering the queue by score, mail or push about advice.
- A web confirm for "scan anyway", a `ConfirmDialog`, and running a pre-check from the browser (rev 1's W9 and A5).
- OC-10a's compare view, marking, questions, history and accept; OC-11.
- The native screens (the tasks M1a to M1c are OC-06's).
- Review renders at 512 px; the four worker rejection codes without a translation; an admin action to delete a
  scan's photos.

## Follow-up finding outside OC-09

The vendor asset routes spread the whole `Asset3D` row into the response
(`apps/api/src/assets/vendor-assets.controller.ts:135-139` for the list, `:237-240` for one version; also the upload,
parametric and make-current answers at `:193`, `:220`, `:266`), so `rawObjectKey` and `glbObjectKey` reach the
vendor, while the admin detail removes them (`admin-assets.controller.ts:241`). It is the vendor's own data and
already shipped; it should get its own small change (an explicit projection) and is not touched here.

## Not verified

- Nothing was run: no dev server, database or browser.
- The name and exact interface of part 0's link holder (it is being written); D3 describes what `ReviewImage` needs
  from it.
- That tsup inlines the two JSON files in both output formats with this repo's config (it is esbuild's default; the
  build was not run), and how Metro treats `exports` subpaths (avoided for that reason).
- That a presigned GET passes the bucket's CORS rule in production, and that presigned images load inside the app's
  webview.
- Whether the audit table can answer "has this admin a view row for this set" cheaply for twelve frame requests; A2
  may answer it from the POST's result held in a short-lived server cache if not.
- The mapping from the stored yaw to the real front (A4), and whether every repair child stores a yaw.
- Real judgements: only the four synthetic cases of `OC-08-results.md` exist.
- Contrast of the existing colour tokens.

## Review outcome (rev 1 → rev 2)

Every finding was checked against the cited code at `bc84cea6` before it was taken.

| Finding | Outcome |
| --- | --- |
| Part 0 | confirmed; fixed on the web side by another agent; this spec depends on its holder |
| B1 signed links swapped by polling | accepted → D3; W5a ships without polling, W5b and W6v wait for the holder |
| B2 confirm split between page and app | accepted → one confirm in the app (M1b), the page unchanged, `ConfirmDialog` dropped, W4 read-only behind a producer |
| M1 neutral labels | accepted, and mandatory since the vendor now gets the viewer → `captureReview.*`, the wider grep test |
| M2 missing keys print the key | accepted → D7 |
| M3 one source for the texts | accepted → D8, in `@keyif/scene-schema` |
| M4 endless "being prepared" | accepted → second line after the bound; the bound is the version's age. One change: 30 minutes, not 10, because a root legitimately waits 20 minutes for its child before it is judged |
| M5 "no AI note" while one is expected | accepted → "No AI note yet", A1 can start now, `score: null` has a state |
| M6 state words only in the list | **rejected by the owner's decision** (answer 1: the number in the list too, knowing it is advisory). Kept as mitigation: no sorting, no filtering, no colour, the fixed "decides nothing" sentence, the identical-controls test, and a test that the list has no sort or filter control. Rev 1's option (c) (sort by score) is removed |
| M7 roles and audit for shoot photos | accepted in full → D5. One addition: the frame GET also requires the admin's own view row, so the audit cannot be skipped by calling the GET directly |
| M8 frames outlive the set | accepted → D5 |
| M9 untested accessibility claims | accepted → D10, part E1. The 44 px figure stays as this spec's own target for new controls, stated as such |
| M10 part sizes | accepted → W5a, W5b, W5c; W6 with `{ url }` only; `{ apiPath }` with W7 |
| Minor 1 bearer token | accepted; the fact is corrected (an `<img>` to the API cannot work) |
| Minor 2 no content security policy | accepted; removed from "Not verified" |
| Minor 3, 4, 5 A2's shape | accepted → part A2, D5 |
| Minor 6 error state and back-off | accepted → D6 |
| Minor 7 follow-up if "admins only" | no longer applies: the owner chose that vendors see both |
| Minor 8 sentences naming the photo route | accepted → open question 1 |
| Minor 9 sentences and the part | accepted: the two sentences no longer point at a part, the part is a label (`captureAdviceParts`), and no sentence quotes an app label |
| Minor 10 release gate | accepted → D8 |
| Minor 11 photo-model tier sentence | accepted → moved to OC-10a part 10; the versions-list rule is in D1 |
| Minor 12 one chip, two sources | accepted → the admin line names the source |
| Minor 13 page collisions | accepted → own files, one-line mounts, W5a first |
| Minor 14 native `<dialog>` | accepted for the photo view (the only dialog left) |
| Minor 15 citations | accepted; folders added |
| Minor 16 object keys on vendor routes | outside OC-09 → "Follow-up finding" |

## Open questions for the owner

1. **What `USE_PHOTO_ROUTE` and `route.PHOTO` say while the photo route is open only for your own store.**
   (a) A sentence that names no route in the app: "Bu ürün telefonla taramaya uygun değil; fotoğraflarıyla model
   için ekibimize başvurun." / "This product does not suit a phone scan; ask our team for a model from its photos."
   (the 3D support form exists) (proposed). (b) Name the route now: "Bu ürün için fotoğraftan model önerilir.", and
   accept that most vendors cannot use it yet. (c) Hide both for vendors who do not have the route: needs a flag
   from the API and a day more.
2. **An automated accessibility check.** (a) None beyond the keyboard tests and the 360 px Playwright spec, plus the
   manual pass (proposed). (b) Add `@axe-core/playwright` as a dev dependency and run it in that spec. (c) Decide
   after the manual pass shows what was missed.
3. **A scan that needed no repair.** Your answer covers a repair's before and after. For an unrepaired scan the admin
   sees one pane, "Renders of the scan". (a) The vendor sees nothing there: the 3D preview already shows the model
   (proposed). (b) The vendor sees that one pane too.

## Owner answers (2026-11-14)

1. **Admin score:** a plain number with the three part scores and a "can be several points off" line, in the list
   too; no sorting, no colour.
2. **Shoot photos on the admin page:** shown as thumbnails through the API; each admin's first look at a set is
   written to the audit log.
3. **Repair before/after for the vendor:** the vendor sees both (this changes the spec's proposal of admins only).
4. **Tone of the Turkish advice:** short and direct, polite plural ("…yeniden çekin.").
5. Not asked, orchestrator's choice (the simpler, reversible option): "scan anyway" offers only "Scan anyway" and
   "Cancel" until the photo route exists; running a pre-check from the browser is not part of OC-09.

## Orchestrator's choices on the rev 2 questions (2026-11-15; reversible, the owner reads the Turkish texts before release)

1. `USE_PHOTO_ROUTE` / `route.PHOTO`: a sentence that names no route in the app and points to the team (option a),
   until the photo route opens beyond the owner's store.
2. No automated accessibility dependency; keyboard tests, the 360 px Playwright spec and the manual pass (option a).
3. A scan that needed no repair: the vendor sees no extra pane (option a).

## As built (M1a-c, phone, 2026-11-15; not committed)

- **M1a.** `apps/mobile/src/i18n/index.ts` merges `CAPTURE_ADVICE_TEXTS.tr` / `.en` under `captureAdvice` at init;
  the locale files hold no `captureAdvice` key. `__tests__/captureAdviceTexts.test.ts`: `missingCaptureAdviceKeys` is
  `[]` for `tr` and for `en`, read per language with `getResource` (a plain `i18n.exists` would pass a missing `en`
  key through the `tr` fallback) and with `exists(key, { lng })`; the shared sentences come out unchanged; the locale
  files have no `captureAdvice` entry.
- **M1b.** `objectCapture/precheck.api.ts` `loadScanWarning(productId)`: `GET …/capture-precheck`, 2 s timeout with
  abort, never throws. The route answers `{ precheck: … | null }`; a warning only for `precheck.scanWarning === true`,
  blockers through `captureScanBlockersOf`. In `ScanFlow` both entries (the `productId` parameter and a pick from the
  list) go through one `enterProduct`; while the read runs the step stays the picker and the pressed Select shows
  busy (no extra step, so focus moves once). A new step `scanWarning` (AppBar title
  `objectCapture.scanWarning.title`, the shared blocker sentences, "Yine de tara" and `common.cancel` "Vazgeç") comes
  before the consent step and the tips. "Yine de tara" goes to the tips; "Vazgeç" and Back go to the picker, as Back
  from the tips does. Back during the read leaves the screen and drops the late answer; a blur drops it too. The
  warning stands with its title and buttons when no blocker is known to this build.
- **M1c.** `ScanAsset.aiReview` is read only through `objectCapture/aiReview.ts` (`status`, known advice, known band).
  `pollScanAsset` gained `keepPolling`; the status screen keeps polling past `ADMIN_REVIEW` while `aiReview` is
  `PENDING`, within the existing 10-minute limit. A card "Tips for this scan": pending line, then "not ready yet" once
  polling has stopped (the model's own timeout line is shown only while the model itself is still processing); the
  band's shared label; each sentence via `captureAdviceParts` with the part as a separate label ("Bölüm: …"); "No
  tips" only when the server sent an empty list; the "our team decides" line beside any tip or band. Nothing for
  null, absent or unknown shapes.
- **Differences from the spec text:** the vendor overview's entry pushes `/vendor-scan` without a product and so
  reaches the warning through the picker; `panel/VendorPanelRoute.tsx` needed no change. The repair child is not
  followed (06d-4 is not built), so the screen reads the root's `aiReview` only. The phone's existing copy uses "sen".
  Owner decision (OC-00 rule 25 (c)): the advice card's own sentences use the polite plural like the shared advice, so
  `objectCapture.advice.decides` is "Bunlar öneridir. Modelinizi ekibimiz inceler ve kararı ekibimiz verir."; the other
  `advice.*` lines have no "sen" form. The rest of the phone stays "sen", the scan warning's button "Yine de tara"
  included (an approved button label, not a card sentence). "Vazgeç" on the scan warning returns to the product list.
- **M1d. The leave check on the status screen** (OC-06c-3, OC-08d). `objectCapture/leaveCheck.api.ts`: once the
  evidence upload of the shown asset answered 201 (`useEvidenceOutbox` gives `sent`), `POST
  …/capture-leave-check { assetId }`, once per asset in an app session, 60 s timeout with abort, never throws. Shown
  only for `readable: true`, through `captureAdviceListOf` and `captureAdviceParts`, in a second card with the same
  title, part labels and "decides" line as M1c (no band, no "none" line). An error of any kind, a timeout, an
  unreadable answer or an empty list shows nothing; unknown codes are left out; Done is never held.
