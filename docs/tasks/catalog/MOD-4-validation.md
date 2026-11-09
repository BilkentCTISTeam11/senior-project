# MOD-4: Validation (2026-11-07)

**Branch:** `feature/mod-4`, built on `feature/mod-3b` (PR #83).
**Spec:** [MOD-4-entry-points.md](MOD-4-entry-points.md) rev 2.
**State:** local commit, not pushed.
**Implementation:** Claude sub-agents on Sonnet, medium effort. API, web and mobile ran in parallel, then a test agent ran Playwright.

## Content
### API
- `modular: {systemId, slug, name} | null` on the card, batch and detail product responses. It covers every surface:
  - list and search;
  - favorites, home, vendor pages, otherFromVendor;
  - the editor batch;
  - detail.
- **Query:** one batched, indexed query per page.
- **Flag off:** the query is skipped entirely.
- **Visibility:**
  - only ACTIVE systems are named;
  - only publicly visible products get a value; the editor batch returns `null` for withdrawn or unapproved products;
  - DRAFT/HIDDEN look identical to a non-modular product.

### Web
- **Product page:** an in-page block reads "Bu ürün *X* modüler serisinin parçası", with a Yapılandır button (`Trans`, 44 px). On phones only the button is repeated in the sticky bar, and the page padding is adjusted for it.
- **Badges:** "Modüler" on the shop and editor cards. In the editor the badge also requires `modularEnabled`.
- **Editor card tap:** the choice now comes from the card's `modular` field, so the tap makes no by-product request. This replaces the MOD-3b temporary flow. A stale card shows the not-found state.

### Mobile
- **Configure screen:** `product/[slug]/configure.tsx`, a WebView.
  - Trusted origin only, with the frame check.
  - It accepts only `ready`, `error` and `nav`; `nav` is limited to `placeCompose` and `/p/{slug}`, and `close` is ignored.
  - The slug and UUID are validated before the URL is built.
- **Product screen:** gets a Yapılandır button.
- **Bridge:** `mapWebPathToRoute` handles `placeCompose`.
- **`compose` threading:** `compose` is carried through:
  - all five new-room branches;
  - the auth gate `returnTo`;
  - the room chooser, which skips the GLB gate when `compose` is set;
  - the editor screen and `editorUrl`.
- **i18n:** `modular.*` strings in `src/i18n/locales`.

## Checks
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 0 errors (orchestrator) |
| API unit | 2178/2178 |
| API e2e: modular-systems, plus catalog, catalog-bundle, catalog-placement, product-family-collapse, modular-guard | 36 + 55 passed |
| Web vitest | 2299 passed; the 2 AI-07 failures from main are fixed by #82, which is merged into this branch (see below) |
| Mobile jest | 91 suites, 1357+ tests passed |
| Playwright `modular-entry` (new), mobile + desktop, `E2E_REQUIRE_MODULAR=1` | 8/8 |
| Playwright `modular-editor`, `modular-configurator`, `admin-modular` | 20 passed, 2 flag-off skips |
| eslint on changed files | clean |

The Playwright runs used an isolated stack on API 3301 and web 5474. It is stopped, the ports are free and the fixture is purged.

## Reviews
- **Architect (spec): APPROVE WITH CHANGES.** 4 major findings, all applied in rev 2:
  - the flag-off query skip;
  - stale cards;
  - `compose` on every new-room branch;
  - the auth gate.
- **Code/security (API + mobile): approve with 1 major.** The editor batch named systems for non-public products; this is fixed and has an e2e. The minor findings are applied:
  - GLB gate skip;
  - typed `modular`;
  - comments;
  - the `placementQuery` helper.
- **Web: APPROVE with minor fixes**, all applied:
  - phone padding;
  - the in-page block on phones;
  - the 44 px button;
  - `Trans`;
  - required/nullable types.
