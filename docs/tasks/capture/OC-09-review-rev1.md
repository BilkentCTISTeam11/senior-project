# OC-09 rev 1: architect review

Reviewed 2026-11-14 at `bc84cea6` (the spec cites `766b7ad0`; the working tree is clean, so the "uncommitted work in
`capture-evidence`" the spec mentions has landed). Read only: no code run, no server, no database, no browser. Every
finding below is from reading the cited files.

**Verdict: approve with changes.** No path was found by which the vendor projection leaks a score, flaw, note, limit
or model name. Two design points must change before their parts start (B1, B2); the rest are corrections to parts.

## Part 0: is the admin model viewer broken today?

**Yes. It has been broken since `15111cec` ("Address PR #12 review findings", 2026-10-08, an ancestor of
`origin/main`), so it is broken on the live site too.**

- `GET admin/assets/:id` drops `glbUrl` and `mobileGlbUrl` and returns `previewUrl`, a 300 s presigned link
  (`apps/api/src/admin/admin-assets.controller.ts:237-246`). The comment says why: the worker publishes `glbUrl`
  before a human has approved the model. An API test pins it (`apps/api/src/assets/asset-object-boundaries.spec.ts:238`).
- `assetReviewResponse` (`apps/api/src/assets/vendor-assets.controller.ts:75-79`) only removes `repairMetadata` and
  adds `repairReview`. It does not put `glbUrl` back.
- The web client returns the parsed JSON as it is (`apps/web/src/api/client.ts:119-134`); `useAssetDetail` casts it to
  `AssetDetail` (`apps/web/src/admin/products.api.ts:187-188`), whose `glbUrl: string | null` (`:91`) is a
  hand-written type that no longer matches the route.
- The page reads `a.glbUrl` (`apps/web/src/pages/admin/AdminModelDetailPage.tsx:88-90`). It is `undefined` at run
  time, so every version shows `admin.models.noGlb` ("Bu sürüm için GLB yok.").
- `previewUrl` has never been read by the web: `git log -S previewUrl -- apps/web/src packages` is empty. `15111cec`
  changed two API controllers and, in the web, only `api/client.ts`.
- It stayed hidden because the page's test fixture is hand-written with `glbUrl: null`
  (`AdminModelDetailPage.recess.test.tsx:44`).

Fix on the **web** side (the API's behaviour is deliberate): `AssetDetail.previewUrl`, the viewer reads it, a test
with the route's real field names. Same commit, same cause: `ProductDetail.model.glbUrl` (`admin/products.api.ts:66`)
against `previewUrl` (`admin-products.controller.ts:209`); no page reads it today, so only the type is wrong.

Not verified: that a presigned GET on the S3 endpoint passes the bucket's CORS rule in production (drei's `useGLTF`
fetches the file). The rule is applied from `CORS_ORIGINS` (`docs/ops/deploy-ai-server.md:44-47`), so it should; it
has never been exercised by this page.

## Blockers

### B1. Polling the detail route swaps every signed link (D2 polling, D3, part 0)

- Evidence: each `GET admin/assets/:id` signs a new `previewUrl` (`admin-assets.controller.ts:242`) and twelve new
  render links (`vendor-assets.controller.ts:59-63`). D2 refetches that route every 5 s while a judgement is pending.
  `ModelCanvas` loads by `url` (`components/catalog/ModelCanvas.tsx:7`), so once part 0 is fixed the 3D viewer
  reloads the model every 5 s, and every `<img>` gets a new `src` and downloads again. D3's "refetch the detail when
  an image fails" does the same to the eleven images that had not failed.
- Fix: links are held by identity, not taken from each response. `ReviewImage` keeps its first link and takes a new
  one only after a load error or when its own 300 s have passed; the viewer keeps `previewUrl` per
  `asset.id + updatedAt`. Add a test: two responses with different links for the same asset cause no second load.
  Until that exists, W5 ships without polling (a "Refresh" link is enough).

### B2. "Scan anyway" is split between the page and the app (D5, W4, M1)

- Evidence: the page's button posts `scan` (`VendorModelPage.tsx:165-170`); the app adds its own "3D tara" button on
  every product path, the model page included (`apps/mobile/src/panel/VendorPanelRoute.tsx:20-30`), and both end in
  `openProductScan` (`:12-14`). With W4 alone, two buttons on one screen start the same scan and only one asks. The
  owner's rule ("the scan button stays and asks for a confirm") is then not met. When M1 lands the web path asks
  twice unless the message says it already asked, which the spec does not design (`embed/protocol.ts:97`).
- Also: nothing produces a stored pre-check today. The switch is off, the phone does not call the route (no
  `capture-precheck` in `apps/mobile/src`), and the browser POST is W9. W4 would show nothing with real data.
- Fix: one confirm, in the app, where both entries meet (the start of `/vendor-scan` reads the stored pre-check).
  The page keeps posting `scan` unchanged. Drop the web confirm and `ConfirmDialog` from W2 and W4; W4 becomes the
  read-only pre-check card and moves behind the first producer (OC-06f or W9). If the owner wants the web confirm
  anyway, add `confirmed: true` to the `scan` message in both protocol copies first.

## Major

| # | Section | Finding and evidence | Fix |
| --- | --- | --- | --- |
| M1 | D8, Shared | The shared `BeforeAfterViewer` renders view names and alt texts, but the view labels are placed under `admin.models.ai.view.*`, which "must never be reused on a vendor page". OC-10a parts 12 and 13 use the viewer on vendor pages. The grep test covers "vendor components" only, not `components/capture/`. | View labels under a neutral namespace (`captureReview.view.*`). The grep test covers `pages/vendor`, `vendor/` and `components/capture/`. |
| M2 | D5, D8 | Only advice sentences are dropped when a text is missing (`captureAdviceText`, `captureAdvice.ts:242`). Band, route, blocker, slot and part labels go through plain `t()`, and i18next prints the key when it is missing (`i18n/index.ts:11-25` has no missing-key handler). | One web helper that returns null unless `i18n.exists(key)`, used by the chip, route, blockers and slots; a test with an instance that lacks one key of each kind. `test-i18n.ts:12` falls back to `en` while production falls back to `tr` (`index.ts:17`), so that test builds its own instance. |
| M3 | D8, M1 (phone) | The source of truth for 39 texts in two apps is a table in this document. Nothing keeps web and phone on one wording. | One `tr` and one `en` JSON in a shared package, merged by both clients under `captureAdvice`; the owner approves one file. If that is refused, a test in each client compares against the other's file. |
| M4 | D5, D6 | The vendor reads "tips are being prepared" with no end. `PENDING` is sent while any row waits (`judge-projection.ts:82-93`), and a row can wait until the next UTC month (vendor ceiling, OC-08 failures table). Polling stops after 10 minutes and the line stays. | After the bound the line changes to one that promises nothing ("Tips are not ready yet; they appear here when they are"), no reason given. Anchor the bound to the version's `createdAt`, not to when the page opened. |
| M5 | D2 row 1 | With no row the admin reads "No AI note for this version", but a root waiting up to 20 minutes for its repair child has no row and will get one (OC-08 claim step 2). The admin projection has no `expected` (`judge-projection.ts:138-141`). A1 fixes it but is deferred. | Until A1: "No AI note yet". Pull A1's `EXPECTED` forward or reuse the vendor's `expected` rule. Also give a `DONE` result with `score: null` (`judge-projection.ts:107`) a state. |
| M6 | D2 list, Q1 | A score column in the queue lets an admin pick or skim by number before seeing a model, even without sorting (rule 11). Q1 option (c), sort lowest first, contradicts the spec's own "no sorting" and its Out of scope. | Build the list column as state words only until Q1 is answered. Remove option (c), or say it needs rule 11 revisited. |
| M7 | D4, A2, Q2 | "Catalog area" admits `ANALYST` (reads every area, changes nothing), `MODERATOR` and `VENDOR_OPS` (`admin-access.ts:14-20`, `:35-40`). The consent text names "authorised people of the Renoda team who review the models" (`object_capture/en/v1.md:12`). Audit is left optional, and "first look" has no stated mechanism. | Frames only for roles that may decide in catalog. The card is closed by default; "Show photos" is a `POST …/evidence/:evidenceId/view` that writes the audit row (a non-safe method, so read-only roles are refused by the existing guard), and the frame GET applies the same role rule. Audit is part of the design, not an option. Put the role scope into Q2. |
| M8 | D4 | Frames stay in the page after the set dies. Approval expires the set inside its transaction (OC-05 §5), yet the blob URLs are revoked only on unmount. | Revoke and clear on a successful decision and whenever a refetch no longer lists the set. A 404 on any frame switches the whole card to "No photos are kept". |
| M9 | D7, part 10 | Claims with no test: "every target at least 44 × 44 px" while the page's own scan button is `size="sm"`, 36 px (`components/ui/Button.tsx:23`, `VendorModelPage.tsx:167`); 44 px is not the AA criterion (2.5.8 asks 24 px); "holds from 320 px" against part 10's 360 × 640. Part 10 is manual and waits for the owner. | State the target for new controls only and one width (360). Automate what can be: keyboard and focus tests per component, one Playwright spec at 360 × 640 with mocked routes asserting no horizontal overflow (`apps/web/e2e` exists). An axe check needs a new dev dependency: ask first. |
| M10 | Parts | W5 is more than a day (types, eight states, result block, re-judge, polling, disclaimer, list column, about 40 keys and their test). W2 carries a dialog only W4 uses. W6 builds `{ apiPath }` with no consumer and no helper: `api()` parses every body as JSON (`client.ts:119-120`). | W5a card, states, disclaimer, keys. W5b re-judge and polling, after B1. W5c list column, after Q1. `ConfirmDialog` leaves W2. W6 ships `{ url }` only; `{ apiPath }` and a blob helper come with W7. |

## Minor

1. **Fact error (Not verified, Shared).** The web client authenticates with a bearer token from the auth store; the
   cookie is used only for refresh (`client.ts:1-5`, `:99-105`). So a plain `<img>` to an API path cannot work
   anywhere. It is settled, not "not tried". Inside the app the host refreshes the token (`client.ts:61-62`).
2. **Content security policy.** There is none: Caddy sets only `nosniff`, `Referrer-Policy` and `X-Frame-Options`
   (`infra/Caddyfile:25-29`), and `index.html` has no meta policy. Presigned images are not blocked today. If a
   policy is added later, `img-src` and `connect-src` need the storage endpoint. The webview's
   `onShouldStartLoadWithRequest` governs navigation, not image loads (`PanelWebView.tsx:128-129`); not run.
3. **A2 and the OC-05 boundary.** A proxy fits: OC-05 left "links or a proxy" to OC-09 (`OC-05-capture-evidence.md:144-145`,
   `:231`) and the evidence client has no presign, so a proxy is the only option that does not widen it. A2 needs a
   single-frame read (`readFrames` reads the whole set, `capture-evidence.service.ts:305-317`), and the class
   comment and the OC-05 test "no image bytes in any response" must be amended in the same change. Add
   `Content-Length`, `Cross-Origin-Resource-Policy: same-origin`, no `ETag`; a stated throttle (12 frames load at
   once). OC-10a D8 also proxies images to vendors: one shared response helper for both.
4. **A2 against other work.** `capture-evidence` is clean now, but OC-10a parts 7 and 10 will change it (purge, the
   approval seam at `evidence-purpose.ts:13-21`). A2 as a new controller file plus one service method.
5. **Thumbnails** are the full 1280 px frames; there is no smaller rendition. Say so, and load them only after
   "Show photos" (M7).
6. **Vendor page error state.** `assets.isError` replaces the whole page (`VendorModelPage.tsx:135`); ten more
   minutes of polling make a failed background refetch more likely to do that. Use `isError && !data`. No back-off
   is specified: 10 s, then 30 s after two minutes; the default `retry: 1` stays (`main.tsx:14`).
7. **Q3 and the API.** Vendor routes already send `repairReview` with previews and analysis counts on every poll
   (`vendor-assets.controller.ts:135-143`). If the owner answers "admins only", hiding it in the page is not enough,
   and the spec's Out of scope forbids changing what the API sends a vendor. Name the follow-up.
8. **`USE_PHOTO_ROUTE` and `route.PHOTO`** tell a vendor to use a route that is open only for the owner's own vendor
   (OC-10a owner answers, G1). Q5 covers the dialog only. Add the sentences to Q5.
9. **Sentences.** `ADD_CLOSEUP` ("Bu bölümün…") and `RESHOOT_SIDE_PASS` ("o tarafından") point at a part that may be
   null (`judge-projection.ts:41`). The part is appended after the full stop ("…çekin. (kulp)"). The label quoted by
   `AGAINST_WALL_USE_FIXED_MODE` is not in `apps/mobile/src/i18n/locales/tr.json`. For the owner's reading.
10. **Release gate for the Turkish.** "Needs the owner's reading before release" has no mechanism. Tie it to the
    step that turns `CAPTURE_JUDGE_ENABLED` or `CAPTURE_PRECHECK_ENABLED` on for vendors, as a checklist line.
11. **Photo-model tier.** The AI card's sentence for `TIER3_PHOTO_MODEL` cannot be typed or tested before OC-10a
    part 10 adds the tier (`admin/products.api.ts:79`). Move the sentence to part 10. The `versions` list on the
    detail never carries `aiReview`: say so as a rule (rule 21).
12. **One chip, two meanings.** `CaptureBandChip` shows a band from the judge's score (scans) and from code checks
    (OC-10a D5). The admin's "Vendor sees: Good" should name which.
13. **Collisions on pages.** OC-10a part 10 edits `AdminModelDetailPage.tsx` and both tier unions; part 11 edits the
    vendor model page. Put each new card in its own file with a one-line mount, and land W5a before part 10.
14. **Dialog.** No dialog exists under `components/ui` (confirmed). If one is still built, the native `<dialog>`
    with `showModal()` gives the focus trap and Escape without hand-written code.
15. **Citations.** The spec's line numbers still hold at `bc84cea6` where checked. `review-keys.ts` is in
    `apps/api/src/storage/` (the spec gives no folder).
16. **Outside OC-09, for the record.** The vendor asset routes spread the whole `Asset3D` row
    (`vendor-assets.controller.ts:135-139`), including `rawObjectKey` and `glbObjectKey`, which the admin route
    removes. Not an AI field, the vendor's own data, already shipped.

## Checked and found sound

- **Rule 12, vendor projection.** `vendorAiReview` rebuilds every value from the code lists
  (`judge-projection.ts:36-45`, `:82-93`); the vendor pre-check holds codes and booleans only
  (`precheck-rules.ts:137-158`). The judge's error bodies exist only on the admin route
  (`capture-judge.service.ts:91-119`). The spec's props-type rule and leak test are right. Not read: `AiErrorFilter`
  bodies on the pre-check POST (W9 only).
- **Rule 11.** `DecisionBar` unchanged, nothing prefilled, no shortcut, plain number, the disclaimer in the card.
- **Polling and switched-off features.** The pre-check GET has no gate (`capture-precheck.controller.ts:151-160`);
  the admin list and detail never answer 503; `CAPTURE_JUDGE_OFF` is mapped.
- **Counts.** 15 + 7 + 3 + 3 + 5 + 6 = 39 keys (`captureAdvice.ts:160-169`).
- **Liveness and consent at read time.** `LIVE_EVIDENCE` (`evidence-sql.ts:19-22`) covers expiry, withdrawal and
  deletion; consent withdrawal expires the sets in its own transaction (`capture-evidence.service.ts:284-288`).

## Which owner question blocks which part

| Question | Blocks | Does not block |
| --- | --- | --- |
| 1 score display | W5c (list column) only | the detail card: (a) and (b) are the same there |
| 2 photos and audit | A2, W7 (add the role scope, M7) | everything else |
| 3 vendor before/after | nothing now | W6 (admin only either way) |
| 4 Turkish tone | release to vendors | W1's code and test |
| 5 "scan anyway" | W4's warning and confirm, with B2 and minor 8 | W3 |
| 6 browser pre-check | W9, A5 | everything else |

Missing from the list: where the confirm lives (B2); which admin roles may see shoot photos (M7).

## Safe to start now

- **Part 0**, web side.
- **W1**, as draft texts, once M3 (where the texts live) is decided.
- **W2** without `ConfirmDialog`, with M2's helper.
- **W3**, with M4 and minor 6.
- **W5a** (card, states, disclaimer, keys), no polling, no list column, with M5's wording.
- **W6** with `{ url }` only and B1's link holder.

Not yet: W4 (B2, Q5, no producer), W5b (after B1), W5c (Q1), A1 to A5, W7 to W9, M1 (phone), part 10.
