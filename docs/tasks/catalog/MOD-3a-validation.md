# MOD-3a: Validation (2026-11-07)

**Branch:** `feature/mod-3a`, built on `feature/mod-2`. MOD-2 is now on live main 93820f1a.
**Spec:** [MOD-3-configurator.md](MOD-3-configurator.md) rev 2, Part 3a, with the review notes in §4a.
**State:** local commit, not pushed.
**Implementation:** Claude sub-agents on Sonnet (medium effort): one engine/schema agent, one web agent and one test agent.

## Content
- **scene-schema:** the `?compose=` codec.
  - Exports `COMPOSE_PARAM_MAX` (2048), `ComposeDraft` / `ComposeDraftSchema`, `encodeComposeDraft` (parses before encoding) and `decodeComposeDraft`.
  - Decoding applies the cap first, then base64url and strict UTF-8 in pure TS (no `atob`/`TextDecoder`, so it is safe on Hermes), then a strict zod parse.
- **scene-engine:**
  - `compositionFromChain` is the one rebuild path. It returns `dropped` and `fallbacks`, and refuses with `ambiguous` (two-sided join candidates; the documented left-to-right RIGHT preference is the only convention), `no-attach`, `empty`, `unknown-finish`, `max-modules` or `unmapped-module`.
  - `compositionToChain(comp, rev)` lists the chain left to right, or returns null for a broken chain.
  - `compositionDimensions` gives the overall W × D, and the legs only for a two-run L.
- **web:**
  - `apps/web/src/configurator/*`: the configurator store, `ModularConfigurator` (presets, group/module finish, add/remove with dry-run candidates, price, dimensions, issues, accessibility) and `ModularPreviewCanvas`.
  - The canvas uses the shared `components/catalog/glbMembers.tsx`, which the MOD-2 preview also uses now.
  - Routes `/configure/:systemSlug` and `/embed/configure/:systemSlug`. They handle `?from=` (redirecting to the owning system), `?compose=`, `?lng=`, `?host=` and PerfMeter.
  - "Odaya yerleştir" goes to `/rooms?place=…&compose=…`. RoomsPage carries `compose` into the editor URL; the editor consumes it in 3b.
- **e2e:**
  - `modular-configurator.spec.ts`, plus the `modularAuth.ts` helper: a 429 is retried and a skip happens only when the fixture is missing (`E2E_REQUIRE_MODULAR=1` turns a skip into a failure).
  - The fixture `modular-bagley.sql` is extended and stays guarded to `_e2e`.

## Checks
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 0 errors (orchestrator) |
| scene-schema / scene-engine vitest | 236 / 1205 (orchestrator) |
| Web vitest, whole suite, default timeouts | 1812 passed, 1 skipped (orchestrator) |
| Playwright `admin-modular` + `modular-configurator`, mobile + desktop, `E2E_REQUIRE_MODULAR=1` | 8/8, three back-to-back runs |
| Playwright flag-off | 2/2 |
| eslint on changed files | clean |

- **Stack:** an isolated stack on API 3301 / web 5474 (DB `keyif_mod_e2e`, Redis 13). It is stopped, the ports are verified free, and the fixture is purged.
- **CI:** Playwright is not run in CI; `ci.yml` runs only the API e2e.

## Reviews
- **Code (engine/codec): APPROVE WITH CHANGES** (2 major, 4 minor, 2 nits), all applied:
  - two-sided ambiguity;
  - contiguous legs, L only;
  - a G round-trip test;
  - `compositionToChain` returns null for a broken chain;
  - `fallbacks`;
  - pure-TS codec;
  - encode parses first;
  - extra tests.
- **Web: APPROVE WITH FIXES** (2 major, 4 minor, nits).
  - **Major 1, native app:** recorded for MOD-4 (MOD-3 §4a). The app has no configurator screen yet and does not handle `nav`.
  - **Major 2, silent e2e skip:** fixed.
  - **Minor and nits applied:**
    - `?from=` redirect;
    - `aria-pressed`;
    - focus after add/remove;
    - listener cleanup;
    - guest test;
    - the shared chain order.
- **Security: PASS** (3 low). PerfMeter was confirmed to report local metrics only. The editor re-validates `compose` in 3b.
