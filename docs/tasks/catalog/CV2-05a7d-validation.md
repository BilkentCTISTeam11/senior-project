# CV2-05a7d — validation record

## Step P (proposal pass) — ai-server, 2026-10-27 (orchestrator via owner SSH pane %31)

Prepared by a Claude Sonnet agent (`run-P.sh` sha `a30af238…8463`, inputs tarball `e405730b…6207`,
inputs list `cf089f04…f069`); script read in full by the orchestrator before running. Run in the
`catalog-inspect` tmux session, hardened image `sha256:84202a62…7ac`, `--network none`, read-only mounts;
K9 bundle `catalog-inspector-97861069c2161d38.cjs`, sha
`97861069c2161d3884cd7c8baf2023c43bc19357a924f41aa1bee1e919a03828` (commit
`9244e347f23f33927e2c61ee398b10104d866e5c`). `A09_RUN=20261027T131243Z`, output
`~/catalog-inspect/a09-20261027T131243Z/`.

Full supplement digests (computed from scp'd copies, prefix/suffix equal to the recorded values; verified
again by `a09-parse` pins): manifest `d9395105692e775d785671fd2a57dd9c60773100041810987cdd8ff675a81f6f`,
COMPLETED `4484829456ba153dbe70f625d0f70fe31b85f43e7262560e83791d7992eae6d9`.

| step | result |
|---|---|
| 6.1 parse | matches spec 2.4: 285 (216/36/33), 268/13/4, pins 5079, references 4799, supplement 15 replaced (14/1) |
| 6.2 pre-checks | clean: no link/multilink, no credential-like names, every find exit 0 |
| 6.3 descriptors | references 4799, failed 0; same counts; 15 replaced |
| 6.5 dry-run (r2 selection, no facts, no K1) | exit 2 as expected; selectedCount 267; `unrecognisedReasons` {}; `categoryRolesMatchesA` true; `mobileDerivationPending` 3 |
| selection diff | aOnly = abo:B073P1RDKL, abo:B0754K96NT, abo:B075HXBCKQ, abo:B075YLTF7Q, renoda-fixture:range-hood-island-steel-900 (the 5 r3 adds); bOnly = abo:B0754KHKCX, abo:B07B4Z9BS4, abo:B07WBYQQ8F; missingFromA [] |
| accepted | 268 (abo 213, fixture 27, sam3d 28); 263 selected under r2, 5 not selected |
| selected rows with blockers other than `category_override_unreviewed` | only abo:B0754KHKCX, abo:B07WBYQQ8F (mobile_not_produced, mount_anchor_missing), abo:B07B4Z9BS4 (owner_drop), renoda-sam3d:toaster-oven — all four are r3 drops |
| `category_override_unreviewed` | 30 rows, 27 selected under r2 → K1 overrides derived in F |
| gross-deviant selected rows | 0 → `proposeDeviationDrops` empty; Q1 stays FYI (no owner question) |

Output digests: `a09-parse.log` db62f514…bfd6, `descriptors/a09-verification.json` 01104472…aec,
`dry-run/report.json` fbb2d03c…dd1e (local copy under the session scratchpad `05a7d-P/back/`),
`manifests.json` fe083245…57e, `registry.json` 4fbb758c…3ad. P is informational, never acceptance.

## Step F (freeze selection revision 3) — local, 2026-10-27

Implemented by a Claude Sonnet agent in `feature/catalog-v2`; nothing committed or stashed, no server, database or
network access. Spec `CV2-05a7d-selection-freeze-dry-run.md` 1.1–1.6 with the architect findings F1–F15.

### Provenance of the freeze

| item                             | value                                                                                                                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P report (`dry-run/report.json`) | `fbb2d03ca64ab944ff6a7a78abc38f50ab5a090ab8d963bb263c03d2d9c3dd1e`                                                                                                                                             |
| P bundle                         | `97861069c2161d3884cd7c8baf2023c43bc19357a924f41aa1bee1e919a03828` (commit `9244e347…`)                                                                                                                        |
| `A09_RUN` of P                   | `20261027T131243Z`                                                                                                                                                                                             |
| r2 base                          | `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f`, revision `owner-inspection-20261025T052407Z`, 267 records (abo 212 / fixture 26 / sam3d 29); bytes copied unchanged, prettier-stable       |
| command                          | `node --import tsx src/catalog/freeze-r3.ts --report <P report> --a09-run 20261027T131243Z --bundle-sha256 <P bundle>` (run from `apps/worker`; re-running into a scratch directory gave byte-identical files) |

`freeze-r3.ts` verified before writing: report manifest/completed/supplement pins, `adapter.selection.sha256` = r2 sha,
equivalents pin, 15 replaced ids, `unrecognisedReasons` empty; id convention on all 285 rows; every r3 id is a report row
accepted by A; accepted 268, accepted in r2 263, accepted not in r2 5, `abo:B0857JPHNF` accepted and in r2,
`missingFromA` empty; difference check; deviation check on the r3 set.

Printed by the script: counts abo 212 / renoda-fixture 27 / renoda-sam3d 28, total 267; **`deviationDrops` 0 and
`deviationKept` empty** (`proposeDeviationDrops` on the r3 set returns no drops, so Q1 stays FYI).
Difference check: `aOnly` = abo:B073P1RDKL, abo:B0754K96NT, abo:B075HXBCKQ, abo:B075YLTF7Q,
renoda-fixture:range-hood-island-steel-900 (= the 5 adds); `bOnly` = abo:B0754KHKCX, abo:B07B4Z9BS4, abo:B07WBYQQ8F (all drops);
owner-only changes outside P's difference set: abo:B0857JPHNF, renoda-sam3d:toaster-oven (both listed).

### K1 category overrides

**30 rows**, all `winner: 'a'` (29 mechanical rows with reason `A-09 reviewed category <a>; B maps <b|none> (CV2-05a5 C6)`
plus the hand-written `basin-countertop-rect` → `lavabo`, which replaces its mechanical twin). 27 of the 30 are selected in
r2; the three tablo adds (`abo-B073P1RDKL`, `abo-B075HXBCKQ`, `abo-B075YLTF7Q`) are the rest. Ids (A's `sourceId`):
abo-B071NHTQ26, abo-B073P13J54, abo-B073P1RDKL, abo-B073P5QKCQ, abo-B073P648NJ, abo-B075HXBCKQ, abo-B075X5TN2K,
abo-B075YLTF7Q, abo-B075YMQC72, abo-B07B4MHTP5, abo-B07B4SC2KW, abo-B07B4YXNRL, abo-B07B8PXMQT, abo-B07BL5VTQX,
abo-B07DBGJ4KD, abo-B07DBHC39X, abo-B07H8V14K5, abo-B07HSK7YD9, abo-B07HYYJKMC, abo-B07HZ65LLW, abo-B07JM6H88P,
abo-B07JY3BQH7, abo-B07K7NYB8K, abo-B07P5LN3XK, abo-B07PQQRST8, abo-B07QHJPJFX, abo-B07TN1X4D2, abo-B084T7BP46,
abo-B08DW41H2G, basin-countertop-rect. Revision string in the file `r3-k1-a09-final-plus-05a7`.

### Files and SHA-256 (after prettier; `prettier --check` clean)

Data (`packages/catalog-manifest/data/`):

| file                                                               | sha256                                                                                                                                                   |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selection-r2.json`                                                | `036484754440a8826fe5ac442d4b50b7e6a0d5481b6bc2f057f012bbae779c2f`                                                                                       |
| `selection-r2-sources/category-roles.json`                         | `b7bfdd208608fc372193667d3b9544a22a2cb3e7578e21825862b57decf25f5b`                                                                                       |
| `selection-r2-sources/fixture-sources.json`                        | `071f4d4d80edd5f21b6d0cb1bef63865baaa6093d07aa01b0874089664c22e3e`                                                                                       |
| `selection-r2-sources/fixture-fixes.json`                          | `0b78d2bd49389a99701fecaf62633caeae59a5a55bb0bd458c74b2bde6029c16`                                                                                       |
| `selection-r3-changes.json`                                        | `5416bc26175ca8eca1d3b249bf6116462e18709647cee573c50b93be75f33919`                                                                                       |
| `selection-r3.json`                                                | `7e78ed6c3c40a8099bcc819c6781084a37376637a0f4fd3210faaa17b05dc9fc` (`A09_REVIEWED_PINS.selection.sha256`; written as `stableJson`, equal after prettier) |
| `category-overrides-r3.json`                                       | `7729cfe7fdfade471894a494fdf8a42dda877c28f2e3343041bd2d69c2242eba` (`A09_REVIEWED_PINS.categoryOverridesSha256`)                                         |
| `CV2-05a6-sam-equivalents.json` (unchanged, `docs/tasks/catalog/`) | `bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2` (`samEquivalentsSha256`)                                                              |

`selection-r2-sources/category-roles.json` matches `git show 6b15b65:packages/catalog-manifest/data/category-roles.json`.
Cited artifacts (K4, copied unchanged from r2): `catalog.json` `462385fd…cc3` equals `seed/catalog.json`; the current
`data/category-roles.json` is `7fdc8cb8…2e5b` (newer than the cited `b7bfdd20…`; expected `categoryRolesMatchesA == false`).

Code and docs (current bytes):

| file                                                            | sha256                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| `packages/catalog-manifest/src/r3-freeze.ts` (new)              | `4b953768bdb6ebe0e12feedf1e85a047dccf5b3c1861f382a3590f7e9c7490e6` |
| `packages/catalog-manifest/src/r3-freeze.test.ts` (new)         | `133d971fac4e98ad7bf952446a7fb07a0d068c01191a355c011fd7ddeb29b25b` |
| `packages/catalog-manifest/src/selection-r3.ts`                 | `e2a1e259fdbbbd9510324a2f873f17274a757b9f2ced17362cb9cc7939c9a8c1` |
| `packages/catalog-manifest/src/a09-adapter.ts`                  | `f0f551137599f4b13af3de0aad7b8cd3ffaafb5a0340139f9185a5c3bbcff27f` |
| `packages/catalog-manifest/src/index.ts`                        | `1dbf25bff4c5b5f1c076fcd5a5e1d950d2e349e841c45f28c3b24ce1da6ba94b` |
| `packages/catalog-manifest/src/a09.test.ts`                     | `b3eab38b7f884dfc8a2c826d6a48eb1b135bdd30401d44aacced8a84aa721888`  |
| `packages/catalog-manifest/src/selection-policy.ts`             | `de7968d1239da18e4f64161caad4e108b8d79af186ee7e05cdea599418f1982c` |
| `packages/catalog-manifest/src/fixture-policy.ts`               | `607d7d78b87c604c90998cd18a8379dfa6ad5ae656558038a874522cd7e865dc` |
| `apps/worker/src/catalog/a09-cli.ts`                            | `6b0f264c22c00b0927e6c29a0b39d0f67deaa3829b750ab46995c6e1230513f5` |
| `apps/worker/src/catalog/a09-cli.test.ts`                       | `4f91d73ba4fa9e1ef80232499ac66b2258a39c287dcb3c02827afbef7b508ed2` |
| `apps/worker/src/catalog/freeze-r3.ts` (new, not in the bundle) | `7b2cea4b8ba86aed973229a44c80ef71dfc3907f93ebedeae563e79df8bb69e4` |
| `docs/tasks/catalog/CV2-05a-ai-server-runbook.md`               | `9ec7feb66bd27334767f4e4d953d7f9f5c8999905c3d46cdd87a76926cf8ef62` |
| `docs/tasks/catalog/CV2-05a7d-selection-freeze-dry-run.md` (R2/R4 clarifications) | `a9835fbc1ffe82ee42b766c97ac78998b2b48f835bd4028e56f47dd1ab1643f2` |
| `docs/tasks/catalog/CV2-05a5-review-fixes.md` (K6 closed)       | `c79d764c17505b525c105d6c31ff4e17e6373f509de9885d2a3a2845b134fad6` |

(The shas of source files are informational snapshots at the end of step F; the data shas above are the pins. Pin the
committed bytes again with `git show HEAD:<path> | shasum -a 256` after the freeze commit.)

A's untracked files, not modified or committed, digests only (orchestrator decision): `docs/tasks/catalog/assets/abo-families.json`
`9c937870…62ec`, `abo-mapped.json` `0cfd7fb1…2da6`, `sam3d-sources.json` `6cc84520…e79a`, `seed-curated-abo.json`
`7bc36e98…d4b9`, and `CV2-03-assets-handoff.md` `e789b7ad066cd7026bfead76fa665e8d3db91fcab7fad263eb84087c54ef90ea`. The first four equal
the digests r2 cites (checked by the frozen-data test only when the files exist).

### Checks (all local, after the review fixes below)

| check | result |
|---|---|
| `pnpm -r --filter '!@keyif/web' build` | exit 0 |
| `pnpm -r --filter '!@keyif/web' typecheck` | exit 0 |
| `pnpm build` / `pnpm typecheck` (all) | exit 1 earlier, **only** `apps/web/src/editor/three/recessMaterials.test.ts(45,17)/(46,19) TS2532` (the other agent's untracked 09b1 WIP); no error in packages, worker, api or mobile |
| `pnpm lint` (`eslint . --max-warnings 0`) | exit 0 |
| `packages/catalog-manifest` vitest | 5 files, **201 tests** passed (`r3-freeze.test.ts`, pinned-loader case in `a09.test.ts`) |
| `apps/worker` vitest | 16 files, **178 tests** passed (`a09-cli.test.ts` 17) |
| `pnpm test` (all packages) | exit 0; passed per package: 13, 16, 201, 435, 431, 566, 178 (web included) |
| `prettier --check` on `packages/catalog-manifest/{data,src}` and `a09-cli*.ts`, `freeze-r3.ts` | clean |
| pins and frozen bytes after the fixes | unchanged: `selection-r3.json` `7e78ed6c…c9fc`, `category-overrides-r3.json` `7729cfe7…2eba`, `selection-r2.json` `03648475…c2f`, `selection-r3-changes.json` `5416bc26…3919`; a re-run of `freeze-r3.ts` into scratch is byte-identical |

### Independent review of step F (`CV2-05a7d-review-F.md`, ACCEPT WITH FIXES) and the fixes

| finding | fix |
|---|---|
| R1 | runbook 6.2 now captures every `find` exit code and prints `HIT` lines or a closing "6.2 clean" line, the same logic as `run-P.sh` |
| R2 | `r3DeviationDrops` uses the adapter's own `assignEquivalents` (extracted, shared) and A's slug for K1 rows; vacuous on the real P report (0 gross rows), so the S fixed-point check `proposeDeviationDrops(S.adapter).drops == []` stays mandatory (spec 1.3 item 4, 2.4) |
| R3 | all shas in this section recomputed from the final bytes |
| R4 | `mobileDerivationPending`: P report shows 3 accepted records with information `mobile_worker_derivation` / `MOBILE_DERIVATIVE_FAILED`: `renoda-sam3d:basin-pedestal`, `renoda-sam3d:coffee-machine-espresso`, `renoda-sam3d:toilet-close-coupled`, all selected in r3 and none dropped. The manifests are identical in S, so the S expectation is exactly **3** with these ids (spec 2.4 corrected; the earlier "1" was stale). The `mobile_not_produced` ids of P are not part of the count |
| R5 | frozen-data test pins the 8 cited artifacts as literals (path, kind, sha); the four A assets are separate `it.skipIf(file missing)` cases, so a skip shows in the vitest report |
| R6 | `runCli` test with the production pins and synthetic inputs expects `selection_pin_mismatch` and writes nothing |
| R7 | `verifyR3PNumbers` (id conventions, r3 counts vs pin, every r3 id accepted, 268/263/5, owner drop accepted and in r2, `missingFromA` empty) is pure and tested; `freeze-r3.ts` requires `--out-dir`, refuses to overwrite a file with other bytes, and parses report rows with a strict schema |
| R8 | runbook wording ("before reading any of the review inputs"); `freeze-r3.ts` runs `main()` only when it is the entry script (importing the emitted `dist` copy does nothing, checked); the Step P table is restored byte-for-byte to HEAD; the spec path list names `CV2-05a7d-validation.md` and the new test and adapter files |

## Step S (authoritative pass) — ai-server, 2026-10-27

Bundle `catalog-inspector-f5c6a8c816b14df1.cjs` (sha `f5c6a8c816b14df126b73bcf58f7e5b8d5de470288457d8dbe64c5ad953b78f7`),
built twice reproducibly from a detached worktree at `7756073`; inputs tarball `cb70c1aa…11e5`, list
`3353878d…2c22`. `run-S.sh` prepared by a Claude Sonnet agent, read by the orchestrator before running.

- First attempt `A09_RUN=20261027T135406Z`: 6.1 parse exit 0, but the summary checker failed to find the log —
  `A09_OUT` was only set inside guarded subshells. Orchestrator fix: one top-level line
  `A09_OUT="$HOME/catalog-inspect/a09-$A09_RUN"` (run-S.sh sha `a3bb0c34…0b98` → `70ed9a95…bfb`). Stopped run kept.
- Second attempt `A09_RUN=20261027T135455Z`: 6.1 PASS, unpack 0, 6.2 clean, 6.3 PASS, 6.4 inspect exit 2/2/2
  (fixtures/sam3d/abo, allowed) and PASS, **6.5 exit 2: not admissible.**
  - `selectedCount` 267, selection sha `7e78ed6c…`, `admitted` 261 of 285, `mobileDerivationPending` 3.
  - `seedBlockers` (6), all `category_role_mismatch` with A's flag `mount_policy_conflict`:
    - `abo:B07B4SCPPX`, `abo:B07B4YXNRL`, `abo:B07DBCFNFR`, `abo:B07QBQD99G`, `abo:B07QFRSM5D` — `yatak-basligi`
      (ABO free-standing headboards on legs); A mount `floor`, role table `mounts: ["wall"]`.
    - `abo:B07K7NYB8K` — `ayakkabilik-portmanto` ("étagère suspendue pour entrée", wall-hung); A mount `wall`,
      role table `mounts: ["floor"]`.
  - Checker expectation error: `aOnly` is `["abo:B0857JPHNF", "renoda-sam3d:toaster-oven"]`; A's own selected
    seed still lists toaster-oven (spec F5 already said the literal difference set cannot hold). Not a defect.
- Report `dry-run/report.json` copied to the session scratchpad `05a7d-S/back/`. Nothing frozen was edited.
  Next: owner decision on the six role mismatches, then a new committed revision and a new S run.

## Owner decision 2026-10-27 — six category_role_mismatch blockers

Owner: "kuralları genişlet, önerdiğin gibi olsun". Widen the category role table instead of dropping the
items: `yatak-basligi` mounts `["wall", "floor"]` (ABO free-standing headboards on legs), and
`ayakkabilik-portmanto` mounts `["floor", "wall"]` (wall-hung entry étagère). Default mounts stay as they
are (`wall` and `floor`). The selection stays at 267; the change goes through a new committed revision,
review, a rebuilt bundle/inputs where needed, and a new S run.


## Role widening — owner decision implemented locally (2026-10-27)

Implemented by Codex against HEAD `75425e0`; no commit/stash, server operation, migration/seed,
DB/storage write or authoritative S rerun. Independent Software Architect approved
`CV2-05a7d-role-widening.md` before implementation; independent Code Reviewer (including API/security
and web impact) returned **ACCEPT** on the completed diff. These are local implementation checks,
not a new real-data acceptance report.

### Current data, historical copies and existing DBs

- `yatak-basligi`: mounts `[wall, floor]`, default `wall`, carriesItems false; added floor origins
  bottom-centre for ABO/renoda-fixture/renoda-sam3d. Existing wall origins unchanged.
- `ayakkabilik-portmanto`: mounts `[floor, wall]`, default `floor`, carriesItems true; added wall origins
  back-centre for ABO and back-bottom for both Renoda sources. Existing floor origins unchanged.
- Current `seedPlacementRules` reads the live role table. Its createMany/skipDuplicates semantics
  already create widened rules on fresh/missing rows; seed remains create-only. No runtime seed
  behavior change was needed (the code comment now records the follow-on migration).
- `category-placement-v1.json` and `category-support-v1.json` are frozen historical migration inputs,
  not current seed sources. Their old single mounts intentionally remain, along with their
  generators and generated migration SQL. A new two-role snapshot `category-mount-widening-v1.json`
  and pure generator produce migration `20261027200000_catalog_mount_widening`.
- Existing DBs need that new migration later: it inserts absent rules or appends **only the newly
  approved anchor** on conflict. Existing admin default/fixture/capability/recess fields and extra
  anchors remain; an already-present anchor skips the update and timestamp. Missing/non-leaf
  categories are skipped with NOTICE. Pure regeneration/SQL-shape tests passed; **no PostgreSQL
  execution or rollback test was run**, and no database is claimed migrated.
- Later local application is restricted to catalogue DBs after SQL review. Any live application
  requires manual backup, owner's go and the normal main/deploy procedure. Do not replay or modify
  historical migrations. If a later rollback is needed, use a recorded pre-migration rule snapshot;
  blindly removing the anchor could erase an admin's pre-existing allowed placement.

### Pins and next authoritative run

A09_REVIEWED_PINS pins selection-r3/base counts, category overrides and equivalents, not current
category-roles bytes. `a09-inputs.ts` likewise pins only the K1/equivalent inputs. No pin-source edit
was necessary. The role table is a newly checksummed runtime input (`control/inputs/category-roles.json`);
`a09-cli` compares its raw SHA with A's historical category_roles artifact for the informational
`categoryRolesMatchesA` field. It is expected **false**, explicitly clarified in runbook §6.5 and
05a7d spec §2.4. Gate also computes its own stableJson(parsed roles) hash; do not confuse it with
raw-file SHA below.

Frozen r2 citations (including selection-r2-sources/*), selection-r3, category-overrides-r3,
selection-r3-changes and their pin sources remain byte-identical to HEAD. The historical
placement/support snapshots, generators and SQL were also compared to HEAD: all unchanged.
Do not repin A's historical input pack to match this change. Keep selection 267. The next S requires
a reviewed committed revision, rebuilt bundle/current input staging, fresh `inputs.sha256` and
new run ID; the six previous category_role_mismatch blockers are expected to disappear, but this
has **not** been proved on the server. No unrelated assets or CV2-03 surface-admission files were edited.

### Final executed local results

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/catalog-manifest test` | 5 files, 208 tests passed; all six S IDs fail role policy with their prior allowed-mount set and pass the real gate with the widened set (synthetic complete measured facts, not real asset inspection); added per-source origin/default/capability checks |
| `pnpm --filter @keyif/api exec vitest run prisma/seed/category-mount-widening.test.ts prisma/seed/category-placement.test.ts prisma/seed/category-support.test.ts src/catalog/catalog-seed.spec.ts` | 4 files, 26 tests passed; new snapshot/current-role agreement, targeted SQL regeneration/append/no-op preservation, unchanged historical snapshots/generators, current seed anchors |
| `pnpm --filter @keyif/web exec vitest run src/editor/editor.mount.test.ts src/editor/three/MountSwitch.test.tsx` | 2 files, 30 tests passed (existing mount-switch regression suites unchanged) |
| `pnpm build` | exit 0, all packages; existing Vite large-chunk advisory only |
| `pnpm typecheck` | exit 0, all packages including web E2E TypeScript |
| `pnpm lint` | exit 0, zero warnings |
| `pnpm test` | exit 0: api-client 13, scene-schema 16, catalog-manifest 208, scene-engine 435, API 435, web 580, worker 178, mobile 473 (40 suites), all passed |
| `git diff --check` | exit 0 |

Full-run logs: `/private/tmp/cv2-05a7d-role-widening-{build,typecheck,lint,test}.log`.
The SQL generator ran locally only and has no Prisma/environment/DB import. It writes only its new
migration file. No existing migration generator was run in write mode.

### SHA-256 of final changed/new implementation and spec files

The table intentionally excludes this validation document itself (no self-referential hash).

| File | SHA-256 |
| --- | --- |
| `packages/catalog-manifest/data/category-roles.json` | `2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9` |
| `packages/catalog-manifest/src/manifest.test.ts` | `5df7a08f7a8d045fc56ed5e51286501b1d6a3ecf8e3e8f6fdd611923aa28242a` |
| `apps/api/prisma/seed/catalog.ts` | `de6da06b280749a1d19916b41000e3faa502fd19894d6742690b4c0c6cde87a8` |
| `apps/api/prisma/seed/category-mount-widening-v1.json` | `cc5ec6a4bdf76c98339735dcbf8e2f2f708fa40a229b9fab77c6831eda7e545f` |
| `apps/api/prisma/seed/category-mount-widening.test.ts` | `06fdb8f8a4f00a1b45e529a0edde98adf0e2553d74442b6f8fe1ae487e8835ba` |
| `apps/api/prisma/scripts/genCategoryMountWidening.ts` | `012a285a8acb1c681a461091a45e885727645a24a5db59aa561bdccbf8d93c1b` |
| `apps/api/prisma/migrations/20261027200000_catalog_mount_widening/migration.sql` | `aac9e272af965e4922cf4cef32615153bab68512501e2dde90315a69d0e796a4` |
| `docs/tasks/catalog/CV2-05a7d-role-widening.md` | `bd06dff312c09d5d8eca2806c7866d214fa976d6952c8ed4f6336a92a2b0dd68` |
| `docs/tasks/catalog/CV2-05a7d-selection-freeze-dry-run.md` | `81712a60c8c4ee9b9ae9df44943fffa365be04a4d37356c32cb4a6b92ad791bd` |
| `docs/tasks/catalog/CV2-05a-ai-server-runbook.md` | `4413c58db4151047f1e472644257eb394757c1a16652b43f442c801ce3fb8929` |

## Step S re-run after the role widening — PASS (2026-10-27)

Same bundle `catalog-inspector-f5c6a8c816b14df1.cjs` (`f5c6a8c8…78f7`; no code change since `7756073`, the role table
is an input file and is not embedded). New inputs: `category-roles.json` from `de7a812`
(`2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9`), list `eb3d6897…91bb`, tarball
`a027ae05…bf33` (same 18 members as before). `run-S2.sh` (`ca6bfa94…d4a2`) differs from `run-S.sh` only in those
two literals, the corrected `aOnly` expectation (`abo:B0857JPHNF`, `renoda-sam3d:toaster-oven`) and the
`categoryRolesMatchesA` note. The orchestrator built the inputs and edits (Codex out of quota); bash -n and
shellcheck clean. The owner's SSH session dropped once before launch and was reconnected by the owner.

`A09_RUN=20261027T153706Z`: 6.1/6.3/6.4 PASS; **6.5 PASS, `S VERDICT: PASS`.** Orchestrator check of the scp copy
(`dry-run/report.json` `7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9`):
`seedAdmissible` true, selected 267 / admitted 267 (abo 212, fixture 27, sam3d 28), `seedBlockers` [], no blocker
on any selected row, `missingFromA` [], `bOnly` [], `aOnly` = B0857JPHNF + toaster-oven, `proposeDeviationDrops`
kept [], `mobileDerivationPending` 3 (basin-pedestal, coffee-machine-espresso, toilet-close-coupled),
`categoryRolesMatchesA` false (expected after widening). Info: `mount_overridden` floor → surface on
microwave-grill-25l and microwave-solo-20l (A's override, consistent with surface hosts).

05a7d is complete. Next: 05b–05e (seed gate, importer, R2 upload, live DB) per spec §3; push/PR timing with the owner.
