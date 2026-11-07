# MOD-3b: Validation (2026-11-07)

Branch `feature/mod-3b`, built on `feature/mod-3a` (PR #79). Spec: [MOD-3-configurator.md](MOD-3-configurator.md) rev 2,
Part 3b, plus §4a. Owner decision D11: groups are placed without a ghost. The work is committed locally and not pushed.

**Implementation:** Claude sub-agents on Sonnet (medium effort):
- engine/API;
- editor store;
- editor UI;
- test.

## Content
### Engine (`compositions.ts`)
- `moveComposition`, and `rotateComposition`, which pivots on the mean of the member centres and is exactly invertible.
- `clampComposition`: snaps within 0.12 m and works on the AABB. It is used only for move/drop, setRoom and new placement, never for reconfigure.
- `applyCompositionLayout`: the only writer of member transforms. Guests get the rigid transform.
- `rederiveCompositionY`: changes y only.
- `findCompositionSpot`: capped at 2000 candidates.

### API
- `GET /designs/:id/modular-catalogue`:
  - owner-only and flag-gated, `private, no-store`;
  - returns exactly the provider's load of the stored scene;
  - `safeParse`, so a bad stored scene gives an empty result;
  - `visibleProductIds` is narrowed to the modular products.
- `GET /modular-systems/by-id/:id`: public, ACTIVE only. The 404 cannot be told apart from an unknown id.
- The provider applies the `published_rev` filter to ACTIVE systems too.

### Editor
- **Capability and parity:**
  - the editor declares `modular-v1`;
  - the modular catalogue and baseline feed `validateScene`;
  - when the editor accepts a group's products, they are added to the visible set.
- **Guard:** one `compositionOf` guard runs over every mutator in §3.2:
  - routed to the group: move/drag/cancel and rotate;
  - refused: height, drop, duplicate, replace and anchor;
  - finish changes go through `setModuleFinish`, with a filtered picker;
  - delete offers two choices: "Modülü çıkar" or "Kanepeyi sil";
  - load re-derives y only, and setRoom re-clamps;
  - the selection carries the group.
- **Actions:**
  - `addComposition`: finds a free spot, clamps, lays out in one commit, and applies the local BLOCK before quota;
  - reconfigure keeps the anchor, with `CONFIRM_GUESTS`;
  - Dağıt checks the quota first;
  - Kanepeyi sil;
  - ±15° rotate and a 5 cm nudge (repeat-safe).
- **UI:**
  - the `'modular'` sheet unmounts the Viewport and saves/restores the camera pose (not in walkthrough);
  - shortcuts are suspended while it is open, and Escape works after a canvas click;
  - group toolbar with 44 px targets, and a read-only fallback that shows only Dağıt/Kaldır;
  - catalogue tap → modal choice "Tek ürün ekle / Yapılandır". It is a temporary entry, marked `MOD-4 replaces this`, and caches 404s.
- **`?compose=` in the editor:** it is decoded and opens the sheet prefilled. It never adds anything; the `place` product is skipped when `compose` is present. There is a by-id fallback.

## Checks
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 0 errors (orchestrator) |
| scene-schema / scene-engine vitest | 237 / 1298 (orchestrator) |
| API unit | 875 (orchestrator) |
| API e2e modular-guard + modular-systems | 47 passed |
| Web vitest, whole suite | 1959 passed, 1 skipped (orchestrator) |
| Playwright `modular-editor` (mobile + desktop, `E2E_REQUIRE_MODULAR=1`) | 12/12, run twice, including the second-group-on-a-saved-design case |
| Playwright `admin-modular` + `modular-configurator` | 8 passed, 2 flag-off skips |
| eslint on changed files | clean |

- **Not run here:** `room-edit-guard.e2e` "capture geometry". It needs the capture worker; CI's live stack runs it.
- **Playwright stack:** isolated on 3301/5474. It was stopped, the ports are free and the fixture is purged.

## Reviews
- **Code/API: approve with fixes.** 2 major and several minor findings, all applied:
  - invertible rotation;
  - a clamp test that a fitting group stays unmoved;
  - the spot cap and stronger tests;
  - `safeParse`;
  - the narrowed visible set.
- **Web/editor: NEEDS WORK → fixed.** 1 blocking, 3 major and 7 minor findings, all applied.
  - **Blocking:** a false `MEMBER_MISSING` for a new group next to a stored group is fixed and covered by tests, including in Playwright.
  - **Major:** the catalogue choice modal, Escape focus and the walkthrough pose are fixed.
  - **Guard completeness:** no hole was found.
- **Security: no medium or higher.** The low findings are applied:
  - ACTIVE `published_rev` filter;
  - `safeParse`;
  - narrowed `visibleProductIds`;
  - regression tests for IDOR, by-id 404 equality and flag-off member changes.
- **Accepted:**
  - a copy invite carries pins of a HIDDEN system (MOD-1b §6.2). The read is bounded by `published_rev`.
- **App bug found by e2e:** the `compose` handoff also placed the `place` product. It is fixed in `usePlaceProduct.ts`, and the test is no longer pinned as failing.
