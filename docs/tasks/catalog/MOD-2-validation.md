# MOD-2: Validation (2026-11-07)

Branch `feature/mod-2`, from live `main` 5ac7be73 (MOD-1b deployed). Spec:
[MOD-2-admin-authoring.md](MOD-2-admin-authoring.md) rev 2. The commit is local; nothing is pushed.

Implementation: Claude sub-agents on Sonnet (medium effort), owner policy of 2026-11-07. The API/engine and web parts
ran in parallel, followed by a test agent.

## Content
- **Engine:** `defaultConnectors(type, {w, d}, profile)` is exported from `compositions.ts`; the test kit uses it.
- **API**, all admin reads behind `@Roles(ADMIN) @AdminAreas('catalog')` and a shared `@Throttle`:
  - `GET /admin/modular-systems/:id/candidates?q&page`:
    - takes vendor and category subtree from the system;
    - the recursive CTE uses `UNION` with a depth guard;
    - a whitespace-only `q` is refused;
    - returns a page object.
  - Detail mapping rows gain price, thumbnail and GLB URLs, built from one shared media select with the public read.
  - `GET /admin/modular-systems/:id/revisions/:rev` works for any status.
  - The list carries `vendorName`.
- **Web:**
  - `/admin/modular-systems` (list, new, detail) with Genel / Modüller / Eşleme / Doğrula tabs.
  - **Modüller:** form ↔ JSON editing; nudge on z only.
  - **Eşleme:**
    - client-side validation and footprint pre-check;
    - a change set that sends only changes and rebases after a 409; it survives tab switches and asks before leaving the page;
    - a candidate picker with focus management.
  - **Doğrula:** one canvas at a time, with texture-aware disposal per URL.
  - ANALYST is read-only and sees the validate notice.
  - Texts in tr/en: `admin.modular.*` and `admin.errors.MODULAR_*`.
- **E2E:** `apps/web/e2e/admin-modular.spec.ts` with `fixtures/modular-bagley.sql`.
  - The fixture is guarded to `_e2e` databases: `ON_ERROR_STOP`, a `\if`/`\quit` guard, and a re-check inside the DO blocks.
  - The ANALYST user has its own test password.
  - The fixture is idempotent and supports purge.

## Environment
- DB `keyif_mod_e2e`, Redis DB 13.
- Isolated dev stack for Playwright only on API 3301 and web 5474, with `MODULAR_ENABLED=true` set on the command line only. The stack was stopped afterwards; the ports are verified free and the fixture is purged.

## Checks
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 0 errors (orchestrator re-run) |
| scene-engine vitest | 1183/1183 (orchestrator) |
| API unit | 861/861 (orchestrator) |
| API e2e modular-systems | 27/27 |
| Web vitest, whole suite, default timeouts | 1747 passed, 1 skipped (orchestrator) |
| Playwright admin-modular (mobile + desktop) | 4/4, run twice after the final fixes |
| eslint on changed files | clean |
| api-client check | clean |

## Reviews
- **Code/API: APPROVE** (1 major, 5 minor, 3 nits). All applied:
  - throttle on every admin read;
  - cycle-safe CTE;
  - blank `q` refused;
  - OpenAPI integer/uuid;
  - shared media select;
  - e2e gaps filled (child category, DRAFT/INACTIVE candidates, non-VALIDATED assets excluded).
- **Web: no blockers** (2 major, 8 minor, 2 nits). All applied:
  - chain and nudge inputs;
  - pending mapping kept across tabs, with a leave guard;
  - tests for GeneralTab, Bundan başla, the pages and canvas disposal, plus reason codes read from the server source;
  - texture disposal;
  - ANALYST deep link;
  - touch targets and focus;
  - aria labels;
  - narrower invalidation;
  - no-scroll checks on every screen.
- **Security: PASS** (2 medium, 4 low).
  - **Fixed:** the fixture guard and the ANALYST hash (medium); the CTE cycle, throttle and blank `q` (low).
  - **Checked:** no path lets a vendor set a `glbUrl`. Only the worker writes asset URLs, from the platform store base (`apps/worker/src/pipeline.ts`).
