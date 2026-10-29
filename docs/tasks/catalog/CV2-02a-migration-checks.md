# CV2-02a migration checks (2026-10-22)

Evidence for the data migration `20261022101000_catalog_v2_tree` (spec CV2-02 §5.2, §10). The check
script is a local, destructive scratch tool and is **not** in the repo (it resets `keyif_catalog_e2e`
and reads the unpushed `feature/mobile-m8` branch); it was run from this worktree only.

## Scratch-DB checks (`keyif_catalog_e2e`, schema reset per scenario)

Inputs: main seed at `e1190a9` and `feature/mobile-m8` (git objects), minimal vendor/product fixtures
so foreign keys and triggers run. Final run after the code/security review fixes:

- (a) PASS — main 32-category tree → 113 categories, 17 roots; names, parents, sort order, depth and
  room types exact; 45 products keep their category ids and content versions; retired nodes gone.
- (b) PASS — M8 77-category tree → same result.
- (c) PASS — migration run twice on both trees: no change on the second run.
- (d) PASS — admin rename (tr/en) and non-empty own tags kept; an admin child of `mobilya` promoted to
  root with its subtree depth recomputed; a soft-deleted product keeps `mobilya` HIDDEN instead of
  deleted; category fields / placement rules on retired nodes keep them HIDDEN (no cascade loss);
  proxy meshes re-pointed to successors.
- Fail-closed PASS — a pre-existing `mutfak` under another parent aborts the migration (frozen parent
  mismatch); a recomputed depth > 2 aborts it; the implicit transaction rolls everything back.
- M8 order PASS — `prisma migrate deploy` applies ours, then M8's older `20261013150000` that was
  missing; the tree is unchanged by it.

## Test runs on the final tree

- API e2e on `keyif_catalog_e2e` (clean migrate + seed) with `REDIS_URL=redis://localhost:6379/6` and a
  temporary worker on the same stack: 22 files / 185 tests passed.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`: pass. `@keyif/api-client check`: pass once the regenerated
  files are staged (it diffs against the index).
- An e2e guard that refused any DB other than `keyif_catalog_e2e` was removed before these runs: CI uses
  DB `keyif` and Redis DB 0. Running e2e on the isolated stack is a convention of this worktree
  (AGENTS.md), not repo code.

## Local dev DB

`keyif_catalog` was rebuilt from an empty schema with the final migrations and seeded (113 categories,
17 roots, max depth 1). It holds seed data only.

## Before live (renoda.app)

Read-only preflight on a copy of the latest backup, results in the PR: rows whose slug is a new tree
slug but sits under another parent; fields, placement rules, products (incl. soft-deleted), proxy
meshes and non-seed children on `mobilya`, `masa-sandalye`, `calisma-odasi`; `max(depth)`. The
migration aborts on a parent mismatch or depth > 2, so a failed deploy leaves the tree unchanged.
