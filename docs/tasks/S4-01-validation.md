# S4-01 — Validation (2026-12-08)

Branch `feature/s4-vendor-host` on local `origin/main` `0f1eebb4d`. Spec: `S4-01-demo-vendor.md`. Nothing pushed or
deployed; no live, staging or `keyif_mobile*` database touched.

## Reviews

- Architect review of the spec: approve with changes; the changes are §7 of the spec.
- Independent security review and code review of the implementation: no Critical/High; all Medium/Low findings and
  the code-review suggestions fixed (script allowlist for local `keyif_sN` databases and a local S3 endpoint only,
  create-only owner, JwtAuthGuard also covers members without `vendorId`, refresh only maps "not found" to 401, reset
  in one transaction with refresh tokens revoked, rerun restores product state, digest canonicalisation).

## Unit, typecheck, lint

- API typecheck, web typecheck, mobile typecheck: clean. ESLint `--max-warnings 0` on touched files: clean.
- `pnpm --filter @keyif/api test`: all pass except `src/ai/ai.client.stream.spec.ts` (3) and
  `src/ai/propose/solver-differential.spec.ts` (3), which fail the same way without these changes.
- Web vendor folders: pass, including `VendorPlanHidden.test.tsx`.

## API e2e (isolated: `keyif_s4_e2e`, Redis DB 12, `keyif-s4-e2e` buckets, `KEYIF_E2E_REQUIRE_ISOLATED=1`)

- `demo-vendors.e2e.ts` (incl. the panel slug): 2/2 pass.
- Full suite: 92/114 files pass on the branch. Of the 22 failing files:
  - `vendor-access`, `vendor-application-plan`: caused by the new `planHidden` field; assertions updated
    (6d32c6cb0), both 8/8 pass.
  - `kitchen-runs`, `config-lines-storage`, `config-line-seed`: pinned to `keyif_cv3_e2e` ("This suite runs on
    keyif_cv3_e2e only").
  - The other 17 (`homes`, `capture`, `homes-capture`, `home-designs`, `buildings`, `homes-merge`, `sharing`,
    `default-spots`, `custom-furniture-guard`, `rooms`, `interior-wall-openings`, `assets`, `room-edit-guard`,
    `area-outline`, `admin-moderation`, `room-capture-validation`, `home-designs-apply`) were rerun one by one on the
    branch and on the base commit `0f1eebb4d` (separate worktree, same env): **identical failure counts on both**
    (mostly 429 rate limits from the copied dev `.env`, worker/timeouts). Not caused by S4-01.

## Seed script (`keyif_s4` / `keyif-s4`)

- Guards refuse a mismatched `--expect-database`/`--expect-bucket` and `NODE_ENV=production` (dry runs, nothing
  written); later guards also refuse non-local hosts and non `keyif_sN` names (unit tested).
- Dry run, real run, second real run: demo rows unchanged by the second run, sha256
  `ed9184be963c04343aa150ebdc63535740f4ba2230b2c1f3e38acc8f54c240a7`. 18 products, 18 assets, 18 rendered images,
  3 customers, 3 designs, 3 threads, 8 messages (1 thread unread).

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
- Kenney models face −Z while the editor treats +Z as the front (renders use a 180° turn); pre-existing for the seed
  products as well, not changed here.
