# TOUCH-01 Phone double-tap zoom and input focus zoom (site-wide)

Status: approved by the owner 2026-11-10; first PR of the phone-touch series. Branch `fix/phone-touch-zoom` from `origin/main` 7e86d9a3.

## Problem

On phones (iOS Safari first) two things make the whole web app feel broken:

1. Double-tapping anywhere zooms the page, so quick repeated taps (steppers, toggles, list rows) zoom instead of acting.
2. iOS Safari zooms the page when a text field with a computed font size below 16px receives focus, and does not zoom back out on blur. The zoomed page then scrolls sideways and the layout looks cut off.

## Decision constraints

- Owner decision 2026-10-28 (`docs/tasks/catalog/CV2-13-mobile-editor-gestures.md`, "Owner answers"): page zoom is locked only inside the editor; catalogue and product pages keep two-finger pinch zoom (accessibility). So the viewport meta must not get `maximum-scale` or `user-scalable=no`.
- Owner approval 2026-11-10: double-tap zoom off on every screen, pinch stays on catalogue/product pages; every text input, select and textarea at least 16px on phones.
- Open PR #104 (`feature/editor-mobile-gestures`) adds an editor-only lock via `html[data-editor-lock]` in `styles.css`, including an input font rule under `pointer: coarse`. The rules here stay generic and lower in specificity than `html[data-editor-lock] *`, so the later merge of `styles.css` is trivial.

## Audit evidence (read-only audit of origin/main 7e86d9a3)

- Viewport meta `width=device-width, initial-scale=1.0, viewport-fit=cover` (`apps/web/index.html:5`) is correct and stays.
- No `touch-action` anywhere except canvases and the editor; `styles.css:51-59` only sets height and background.
- Inputs below 16px: `components/catalog/SearchBar.tsx:105` (`text-[15px]`, `sm:` `text-sm`; `SearchPage` autoFocus :82), `components/ui/Field.tsx` shared `control` 15px (also :43 :174 :243 :274), `admin/styles.ts:16-17` `adminControl` `text-sm`, `admin/modular/ModulesTab.tsx:37` 13px, `SearchPage.tsx:204,219`, `ThreadPage.tsx:187,257`, `VendorConversation.tsx:163`, `ChipsInput.tsx:71`, `AssetRecessControls.tsx:37`, many `pages/vendor/*` inputs (VendorStockPage 156/317, VendorInboxPage 56/62, VendorInquiriesPage 122, VendorProductReviewsPage 139/152, VendorReviewsPage 220, VendorReviewDetailPage 206, VendorAppealPage 218, VendorStoreRatingPage 156, VendorSettingsPage 321, Vendor3dSupportPage 202/282, VendorInquiryDetailPage 245, VendorImportPage 281, VendorReviewAnalyticsPage 55), `vendor/components` AnalyticsParts.tsx:41, VendorDocumentsCard.tsx:70, ReviewParts.tsx:218,248.
- About 200 `<input|textarea|select>` elements exist, with sizes from 10px to 15px set through Tailwind utilities, so fixing component by component would miss future fields.

## Changes

1. `apps/web/src/styles.css`
   - In `@layer base`: `* { touch-action: manipulation; }` (removes double-tap zoom, keeps pan and pinch; set on every element because the property is not inherited and a nested scroll container or sheet is its own touch-action region); `html { -webkit-tap-highlight-color: transparent; }`; `button, [role='button'] { -webkit-touch-callout: none; }` (not on content links or images, so long-press save/copy keeps working there). Utilities such as `touch-none` (canvases), inline styles and the editor lock still win.
   - Unlayered (so it beats Tailwind utilities, which live in a layer, without `!important`):
     `@media (pointer: coarse) { input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=color],[type=submit],[type=button],[type=reset],[type=image],[type=hidden],[data-keep-font]), textarea:not([data-keep-font]), select:not([data-keep-font]) { font-size: max(16px, 1rem); } }`.
     Every text field on a touch screen is exactly 16px (`rem`, not `em`: `em` resolves against the parent, so it would shrink a 24px field and inflate inside a 20px parent). A larger field such as `text-2xl` is therefore also set to 16px unless it carries `data-keep-font` (then it keeps its own size and must be 16px or more itself). No such field exists in the app today. Specificity (0,1,1) is below `html[data-editor-lock] *` (PR #104).
2. `components/ui/Field.tsx` `control` and `components/catalog/SearchBar.tsx` default size: `text-base` (16px) so desktop and phone agree on the shared components. The compact `sm` SearchBar keeps `text-sm` on desktop only; phones get 16px from the media rule.
3. Not changed: viewport meta, canvases (`touch-none`), checkbox/radio/range/file/color inputs.

## Layout risk and check

Compact fields (h-9/h-10 admin and vendor inputs, `ChipsInput` inline input, `VendorConversation` message row) were sized for 13-15px text. 16px text in a 36px box still fits (line height about 24px), but widths of inline inputs may clip. Screenshots at 390px of the audited pages confirm; any clipping is fixed in the component, not by lowering the font.

## Acceptance

- Computed `touch-action` is `manipulation` on `html`, `body`, `#root`, a descendant of each page and an element inside a scrollable container; `touch-none` and inline `touch-action` still win; the viewport meta is unchanged.
- Every visible `input` (text-like), `textarea` and `select` has computed `font-size >= 16px` on a 390px touch viewport, on public, auth, vendor and admin routes, including an injected field styled `text-[10px]` (proves the rule beats utilities).
- Desktop (fine pointer) font sizes are unchanged for compact fields; `data-keep-font` fields and button-like input types keep their own size on touch.
- No horizontal overflow or clipped input/button text on the audited pages at 390px.

## Tests

- Playwright `apps/web/e2e/touch-zoom.spec.ts` with `apps/web/playwright.touch.config.ts` (own Vite dev server on port 5374, override with `TOUCH_WEB_PORT`; ports 5274/3101 were in use by another worktree's stack): projects `mobile-chromium` (Pixel 7), `iphone-webkit` (iPhone 15 profile, WebKit is installed) and `desktop` (fine pointer, proves compact fields keep their size). The default `playwright.config.ts` ignores this spec. API calls are answered by `page.route` mocks, so no database, API or scratch DB is needed. Routes: home, search, a product page, login, register/user, forgot-password, vendor stock/inbox/settings and admin products/modular-systems/new with a mocked session; each waits for a route-specific element, then asserts `touch-action: manipulation` on html/body/#root and a descendant, the unchanged viewport meta, no crashed page, no horizontal overflow on touch projects and, on every page that has fields in the mock, at least one field and computed font size >= 16px for each. Extra cases: `touch-action` on an element inside a scrollable container plus `touch-none`/inline winning; injected 10px/12px/13px fields, a `text-2xl` field (16px, 24px with `data-keep-font`) and skipped input types. `-webkit-touch-callout` is not exposed by `getComputedStyle` or the CSSOM in the test browsers, so that single rule is covered by review and the manual iPhone check below. `TOUCH_SHOTS=<dir>` writes a full-page screenshot per route (taken last: a Chromium full-page capture drops the touch emulation).
- Existing web unit tests, lint and typecheck.

## Later PRs (not in this change)

- Scroll lock for overlays (bottom sheets, dialogs) so the page behind does not scroll.
- App-internal zoom lock for panel WebViews and the embedded configurator (approved by the owner; scheduled after PR #104 merges because it reuses #104's `useEditorGestureLock`).
- Mobile app WebView props.
- Safe-area handling in landscape.
- Stepper hit areas (44px).

## Notes and follow-ups

- PR #104 (editor lock) has its own `pointer: coarse` font rule under `html[data-editor-lock]`. It duplicates the generic rule here; whichever PR merges second removes one copy (keep the generic one).
- CI does not run the web Playwright suite (`.github/workflows/ci.yml` around line 124), so this spec is run locally. Adding a web Playwright job (or this config alone) to CI is a follow-up.
- Manual iPhone Safari checks before merge: double-tap on the page body, inside a scrollable sheet or panel, and on a product card must not zoom; focusing a text field (search, login, a vendor field) must not zoom; two-finger pinch must still zoom on catalogue and product pages; long-press on a product image still offers the system menu.
