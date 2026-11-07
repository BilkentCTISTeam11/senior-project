# MOD-1b: Validation (2026-11-04)

Branch `feature/mod-1b` on top of `feature/mod-1a` (PR #70). Spec: [MOD-1b-tables-api.md](MOD-1b-tables-api.md)
rev 2.2. The commit is local and nothing is pushed.

## Content
- **Migration** `20261104140000_mod_modular_systems`:
  - tables `modular_systems`, `modular_system_revs` and `modular_system_products`, with TEXT ids;
  - every named CHECK and the partial uniques, plus a `variant_id` index;
  - the guards: revision immutability, identity, rev-forward, status path, delete, and `published_rev` forward;
  - the deferred mapping consistency triggers: product, variant, category reparent, one system per product, NULL/variant mix, soft-deleted target;
  - row locks with `FOR NO KEY UPDATE` on the product and `FOR SHARE` on its category chain and variant;
  - `search_path` pinned in every trigger function.
- **Reviewed rollback:** hide in its own committed step; orphan refusal with a session-only force switch; triggers dropped before their functions; `lock_timeout` set.
- **Admin API** (`/admin/modular-systems`), with `@Roles(ADMIN) @AdminAreas('catalog')`:
  - CAS on `contentVersion`, and `baseRev` for revisions;
  - pre-validation with `{index, reason}`, skipping unchanged rows;
  - delete before insert, with writes sorted by product;
  - ACTIVE preconditions and invariants;
  - audit row in the same transaction.
- **Public reads:**
  - `by-product` and `:slug`: no login needed, gated by the flag and ACTIVE status, explicit select, private cache, throttled;
  - `revisions?pairs=` (login, ≤ 16): revisions of non-ACTIVE systems only up to `published_rev`.
- **`DbModularCatalogProvider`** replaces the empty binding. A non-ACTIVE system is loaded only for stored pins up to `published_rev`, and no `currentRev` leaks for it.
- **Share:** composition records of non-ACTIVE systems are dropped.
- **Errors:** a product write refused by a mapping trigger returns 409 `PRODUCT_MODULAR_MAPPED`; a deadlock returns 409 `MODULAR_MAPPING_CONFLICT`.

## Environment
- E2E DB `keyif_mod_e2e`, Redis DB 13, bucket `keyif-mod` (owner-approved).
- Migration-chain runs use disposable `chain_<hex>` DBs.
- The rollback was run on `keyif_mod_e2e` and the migration redeployed; `migrate status` is clean and `migrate diff` is empty.

## Checks (implementer, then orchestrator re-run)
| Check | Result |
|---|---|
| `pnpm -r typecheck` | 0 errors |
| scene-engine vitest | 1021/1021 |
| API unit | 836/836 |
| `test:migration-chain` | S1, S2, S3 (163 cases), S4, S5, S6 pass; S2b skips itself |
| E2E modular-systems + modular-guard, no rate-limit override | 35/35 (orchestrator re-run) |
| E2E modular-systems, rooms, sharing, custom-furniture-guard, config-templates (rate-limit override) | 67/67 |
| Web vitest | 1303 passed, 1 skipped |
| eslint on changed files | clean |
| Perf smoke (7,500 synthetic products, bulk update) | ~430 ms with trigger vs ~437 ms without; local only (`MOD_PERF_SMOKE`, off in CI) |

## Reviews
- **Code/API/DB: APPROVE WITH CHANGES** (1 major, 5 minor, 4 nits). All applied:
  - mapping-trigger refusals of product writes returned 500; they now return 409;
  - the reparent and variant-move races;
  - the deadlock;
  - unpublished revisions;
  - re-validation of unchanged rows;
  - the missing index;
  - the rollback;
  - the register throttle in e2e;
  - the perf-smoke robustness.
- **Security: APPROVE** (2 low, 3 info).
  - LOW-1, the leak of revisions written while HIDDEN, is fixed with `published_rev`.
  - LOW-2, a copy invite carrying a HIDDEN pin, is accepted and recorded in spec §6.2.
  - INFO: `search_path` pinned; the ANALYST refusal on `validate` is documented.
- The `itemDims` guard allow-list gained two admin footprint reads in `modular-systems.service.ts`. These are catalogue rows checked against nominal footprints, not item sizing, so MOD-00 F1 still holds.
