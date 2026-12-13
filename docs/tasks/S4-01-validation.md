# S4-01 — Validation (2026-12-08)

Branch `feature/s4-vendor-host` on local `origin/main` `0f1eebb4d`. Spec: `S4-01-demo-vendor.md`. Nothing pushed or
deployed; no live, staging or `keyif_mobile*` database touched.

## Reviews

- Architect review of the spec: approve with changes; the changes are §7 of the spec.
- Independent security review and code review of the implementation: no Critical/High; all Medium/Low findings and
  the code-review suggestions fixed (script allowlist for local `keyif_sN` databases and a local S3 endpoint only,
  create-only owner, JwtAuthGuard also covers members without `vendorId`, refresh only maps "not found" to 401, reset
  in one transaction with refresh tokens revoked, rerun restores product state, digest canonicalisation).

## Unit, typecheck, lint (HEAD of the branch)

- Root `pnpm lint` and `pnpm typecheck`: exit 0.
- Root `pnpm test` stopped at `@keyif/scene-engine`: `itemDims.guard.test.ts` pointed at the old location of a line
  the snapshot extraction moved (fixed in 820d66549, 2/2 pass); the other scene-engine failures were timing budgets
  under load (load average up to 54 from other sessions) and pass with `PERF_BUDGET_SCALE=4`.
- Remaining packages run separately (`--no-bail`): every web, worker and API file that failed under load passes when
  rerun at low load (web 14 files / 425 tests, worker 9 / 272, API `rooms.frame-profile` 34), except:
  - `src/ai/ai.client.stream.spec.ts` (3) and `src/ai/propose/solver-differential.spec.ts` (3): environment (the
    solver worker cannot load `.ts` here; the local SSE test gets `AI_UNAVAILABLE`). The branch has no diff under
    `apps/api/src/ai`. Not verified on the base commit.
- Mobile: 10 suites (stairs, capture) failed with timeouts while the server load was 194 from other sessions; the
  branch changes one mobile test fixture (`vendorOverview.test.tsx`), which passes 18/18. The 10 suites were not
  rerun at low load.

## API e2e (isolated: `keyif_s4_e2e`, Redis DB 12, `keyif-s4-e2e` buckets, `KEYIF_E2E_REQUIRE_ISOLATED=1`)

- First full run used the copied dev `.env`: 92/114 files passed. The failures had three causes:
  - `vendor-access`, `vendor-application-plan`: the new `planHidden` field; assertions updated (6d32c6cb0).
  - `kitchen-runs`, `config-lines-storage`, `config-line-seed`: pinned to `keyif_cv3_e2e`, not runnable here.
  - The other 17: the dev environment, not CI's. The same files failed with identical counts on the base commit
    `0f1eebb4d` (separate worktree, same env). CI runs e2e with `RATE_LIMIT_ENABLED=false`, `MAIL_PROVIDER=noop`
    and plan limits `PLAN_FREE_USER_ROOMS=1`, `PLAN_FREE_USER_DESIGNS=1`, `PLAN_FREE_USER_PLACEMENTS=50`,
    `PLAN_FREE_VENDOR_LISTINGS=10` (`.github/workflows/ci.yml`); the dev `.env` gave 429s and different plan quotas.
- Rerun on the branch with CI's settings and `keyif_s4_e2e` recreated and seeded under them: `homes` 57,
  `capture` 50, `homes-capture` 40, `home-designs` 26, `buildings` 24, `homes-merge` 23, `sharing` 16,
  `default-spots` 6, `custom-furniture-guard` 14, `rooms` 14, `interior-wall-openings` 14, `area-outline` 10,
  `home-designs-apply` 15, `vendor-access` 8, `vendor-application-plan` 8, `demo-vendors` 2: **all pass**.
- Still failing, worker-dependent (no worker process here; same on the base commit): `assets` (4, 30 s timeouts
  waiting for the worker), `room-capture-validation` (6, "Capture worker did not finish"), `admin-moderation` (1,
  GLB delivery timeout), `room-edit-guard` (1, capture revision). CI must gate these.

## Seed script (`keyif_s4` / `keyif-s4`)

- Guards refuse a mismatched `--expect-database`/`--expect-bucket` and `NODE_ENV=production` (dry runs, nothing
  written); later guards also refuse non-local hosts and non `keyif_sN` names (unit tested).
- First-run (create) path at the final code: the 4 demo users were deleted from `keyif_s4` (cascading the store and
  sample data), then two runs with the owner password from the private creds file: run 1 created everything,
  run 2 left the demo rows unchanged (sha256 `a1ed9d35fc2b6c988ca87647fee7dc82dd1a64f4e1102cc40bedce729a2e91e1`).
  18 products, 18 assets, 18 rendered images, 5 opening specs, 3 curtain specs, 3 customers, 3 designs, 3 threads,
  8 messages (1 thread unread). A later run after the review fixes was again unchanged.

## Panel screenshots (dev API 3204 + web 5304, signed in as the demo owner)

Home, products, product form, inquiries, inquiry detail with the attached design, inbox, settings, and `/vendor/plan`
(redirects to `/vendor`). No plan name or price on any of them; "Örnek" visible on the customer screens; the
customers' `.invalid` e-mail is not shown (the panel keeps customer contact private); product images load (0 broken).
The home card shows the listing count `18 / 200` (a quota, not the plan name). The door/window product forms show
empty "net geçiş" fields (same as the seed doors); a furniture product is the better V3 subject.

## Production-mode smoke

API built and started with `NODE_ENV=production` on port 3255 against `keyif_s4_smoke` (a template copy of `keyif_s4`,
dropped afterwards), `SURFACE_ENFORCEMENT=off`. Surfaces sent as explicit `X-Renoda-Surface` headers.

| check | result |
| --- | --- |
| demo owner sign-in on `partner` | 200 |
| sign-in on `all`, no header, `consumer`, `app`, `admin` | 401 each |
| partner token on `/vendor/me`: `partner` / `all` / `consumer` / `app` / no header | 200 / 401 / 401 / 401 / 401 |
| partner token on `/inquiries/unread-count` with `all` | 401 |
| `/vendor/me` on partner | `APPROVED`, `planHidden: true` |
| `/vendor/plan` | `planHidden: true`, `plans: []` |
| `POST /vendor/me/plan` | 403 `PLAN_CHANGE_NOT_ALLOWED` |
| panel sees its products / inbox | 18 products; 3 threads, 1 unread |
| refresh on `all`, then the same token on `partner` | 401, then 200 (token not burnt) |
| sample customer sign-in | 401 |

Public reads, with one seed vendor renamed in the throwaway copy to a non-demo slug/e-mail (`smoke-kontrol`) so the
checks have a visible control:

| check | control | demo store |
| --- | --- | --- |
| `/vendors/:slug` | 200 | 404 |
| `/products/ornek-lina-uclu-kanepe` | n/a | 404 |
| `/products` list (20 items) / search "kanepe" / "Lina" | control products listed | 0 demo items |
| `/map/locations` | listed | absent |
| `/seo/sitemap.xml` (`SEO_INDEXING=true`, 26 URLs) | present | absent |
| `/home` | n/a | no `ornek-` |

Not checked here: the SEO HTML pages (`/seo/pages/*` answer 503 `SPA_SHELL_UNAVAILABLE` without the web container,
for the control too); they use the same `PUBLIC_*` predicate.

## Known limits

- The API answers still carry the plan name/code (`/vendor/me`, `/vendor/products`, `currentPlanCode`); only the
  vendor panel hides them. S6's plan screens must keep honouring `planHidden`.
- Live: the account can sign in only once `PARTNER_HOST` is set (partner cut-over, z8tj1j60fj). Running the seed on
  staging/live needs the owner's go, a backup and a follow-up spec (the script refuses non-local targets today).
- `infra/Caddyfile` (unused, baked into the web image) got `header_up X-Renoda-Surface all`; not validated with
  `caddy validate` (no caddy binary on this host).

## S5 rebase validation

The local S4 branch is based on `b47b96c47` (PR #220). Independent architecture and code reviews accepted the S5
resolution and the demo-only +Z GLBs. The final code review prompted a pre-write check for existing display-only
provenance. The seed also rechecks every seeded product before it is used for the sample designs.

- Confirmed migration `20261208120000_s5_test_listing_flags` in `keyif_s4` and `keyif_s4_e2e`. Two consecutive
  seeds on `keyif_s4` and `keyif-s4` had identical demo row digests, zero S3 uploads and zero display-only
  products out of 18. `renoda-ornek-magaza` has `is_test = true`.
- Reseeding the corrected GLBs uploaded nine objects with new keys. The renderer's nine JPEGs match the existing
  product images at the pixel level. A final seed checked the existing products' provenance, reported zero of 18
  display-only and uploaded no objects. Before and after digest `7e5169b06ef7224a487c6a4325de1d7ba3187d982b144c0e5b6390386c02d2dd`.
- Final checks ran under `flock /tmp/renoda-heavy.lock`. Root lint and typecheck passed using the host's pnpm 12.8.1
  with the installed workspace dependencies. Vitest used `--maxWorkers=2`.
- Targeted API unit tests (`src/common src/auth src/messaging src/rooms src/catalog prisma/dev`) passed (84 files, 1,278 tests).
  Web vendor and route unit tests passed (15 files, 132 tests). Scene-engine `itemDims.guard.test.ts` passed (2 tests).
- API e2e passed (4 files, 26 tests, `demo-vendors`, `display-only`, `vendor-access`, `vendor-application-plan`). The
  targets were the local `keyif_s4_e2e` database, `keyif-s4-e2e` and `keyif-s4-e2e-private` buckets and Valkey
  DB 10. Used the CI settings from the API e2e section above.
- Playwright with one worker checked the local partner panel on 3204/5304 with the actual `isTest` account.
  `/vendor/me` returned `APPROVED` and `planHidden: true`. All 18 product images loaded and the corrected sofa
  GLB rendered. The inbox showed three sample threads, the inquiry detail displayed the design, and
  `/vendor/plan` redirected to `/vendor`. For each of the three demo designs, a temporary customer replied to an
  existing-thread fixture with the design attached. All three POSTs returned 201 with respectively 5, 4 and 5 quoted
  products. The fixture was removed. Screenshots are in `/tmp/renoda-s4-panel-Ei5CvN/`.
