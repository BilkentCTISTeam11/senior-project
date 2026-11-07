# AI-07 E10a2 validation: frozen brief index, replay importance flags, metrics, CRAMPED cross-tab

Spec: `AI-07-E10-spec.md` 4.3 (with sections 3, 5, 6, 7, 11; review `AI-07-E10-spec-review.md` findings 6, 7, 8, 9, 11, 13,
Q6, Q7, Q11). Base `feature/ai-assistant` `f8e49bcd` (E10a1); uncommitted at the time of writing. Implementation: Claude
sub-agent. No paid call, no `pnpm install`, no DB access; nothing under `apps/api/test/live/eval/out/` was written; the
`judge-history/` contents were only read.

## Changes

1. **Frozen brief index (4.3.1, finding 7).** New `test/live/eval/brief-index.ts` (manifest build / read / check CLI) and the
   committed `brief-index.manifest.json`: the 1412 current `out/brief-cache` files, sorted, each with its sha256, and
   `listSha256 = sha256("<name> <sha256>\n" per file)` = `21c33eb100fc90cfa4f9d83a56c37543aa14dcbca920d4b42b73f413edc26f0c`.
   `readBriefManifest` checks count, sorted unique names and the list hash. `BriefIndex(dir, allow?)` (`density-sim.ts`)
   loads only the allowed files, throws when an allowed file is missing or its sha256 changed, ignores unlisted files; without
   `allow` it is the old behaviour. `frozenBriefIndex()` is the default for `layout-replay --density/--importance` and for
   `density-calibrate.ts`; `--brief-manifest <file>` names another manifest. The hash is printed and written to `replay.json`
   (`briefIndex`). `brief-index.ts --check` verifies the cache (now: 1412 files, missing 0, changed 0, unlisted 0).
2. **`--importance` / `--strip-importance` (4.3.2, Q7, finding 13).** New `fillImportance(capture, input, meta)` in
   `density-sim.ts`: per request its slot's `priority` and `essential = mustHave` (a pinned slot `p…` is essential, as
   `inst.keep`); a request whose id is a scene item (moved) gets 5/true; a `yatak-basligi` request (not pinned) while the
   requests or scene hold a `yatak` gets 0/false (E9g `yields`); a `none` match fills nothing; a request whose slot the plan does
   not know stays without fields (counted as `unfilled`). `--importance` is refused on a `captured` corpus;
   `stripImportance` removes the fields (E9 arm of a v2 corpus); the two flags exclude each other. Coverage line: inputs
   exact / ambiguous / none, requests from slot / moved / headboards / unfilled, and the headboard inputs listed.
3. **`--reversed-check` (4.3.3, finding 11):** `reversedInput` (requests, relation items and product map reversed, as
   `noLoss.test.ts`) and `canonicalResult` (placed, unplaced and scene items sorted by id); a difference fails `--gate`.
4. **Metrics (4.3.4), both arms, per split and `all`:** `essentialPlacedShare`, `evalEssentialCoverage` (brief essentials
   among the requested categories of the full input, placed at least once), solver `roomFullSolver`, `search.displaceRetry` and
   `search.yielded` histograms (read now, absent until E10b/E10d), the registered CRAMPED proxy count; per input the trades
   (`tradesOf`, labelled `-category(pN[,e])` / `+…`, using `counts`) and a lost/gained category histogram.
5. **Placed-drop gate (4.3.5, finding 6):** `placedDrops` subtracts per row `yieldDrops` (baseline-placed items the candidate
   reports as solver `ROOM_FULL`) and `essentialTrades` (baseline-placed items given up when the candidate places more
   essentials); both are listed by cell in the summary and report. They are filled only when the input has importance, so the
   gate is unchanged without it (the existing gate test still passes).
6. **CRAMPED cross-tab (4.3.6, finding 9, Q11):** new `cramped-proxy.ts` (proxy families, thresholds, the registered proxy) and
   `cramped-crosstab.ts`; `density-calibrate.ts --judge-history [dir] [--judge-inbox e9=<dir>,e9e=<dir>]` reads
   `judge-history/{e9,e9e}` (key.json + outbox), rebuilds only round 1/2 baseline (captured E8) and round 2 candidate (working
   tree + density drop), and prints bins, precision/recall per threshold, per-arm trigger forms, test-retest and the
   registration. Registration recorded in `AI-07-E10-replay.md`.
7. **Judge history (decision 2026-10-31):** `apps/api/test/live/eval/judge-history/{e9,e9e}/` (key.json + 20 outbox batches
   each) is included unmodified; `key.json` of both rounds is byte-identical to the orchestrator's original
   (`scratchpad/judge-e9{,e}/judge/key.json`). For the security review: key.json holds opaque ids, arm names, cell keys (sha256),
   pair ids (`brief|template|repeat`), batch lists and the anchor scores; the outbox holds scores, issue tags and short Turkish
   judge comments about the synthetic renders (no user data, no key).
8. **Shard runner:** `apps/api/test/live/eval/eval-shard.sh`, from the orchestrator scratchpad script. Read first: it held no
   secret and printed none (it derived the eval DB URL from `.env` into a variable only). Changes: repo paths derived from the
   script location; run id validated (`[A-Za-z0-9._-]`, no leading dot); **pre-check that `<AI_EVAL_OUT or out>/<runId>` does
   not exist (exit 3; spec 5.1)**; aborts when the `keyif_ai_eval` URL cannot be derived; `ANTHROPIC_API_KEY` is removed from
   the child environment so the key comes only from `.env` (dotenv never overrides a set variable); `AI_EVAL_REUSE_BRIEF` is
   passed through explicitly; log to `$AI_EVAL_LOG_DIR/<runId>.log` (default `$TMPDIR`) instead of the hard-coded scratchpad.
   Checked without running an eval: `bash -n` ok; `eval-shard.sh e9e-hs c04` exits 3 (directory exists); `../x` exits 1.

## Tests

- `pnpm --filter @keyif/api exec vitest run src/ai`: **44 files, 784 tests passed**. `eval-layout.spec.ts` 12 → 17 (+5,
  new describe "AI-07 E10a2 replay tooling"):
  - frozen index: loads only allowed files, ignores an unlisted (even corrupt) one, refuses a changed or missing allowed file;
    a manifest whose list hash does not match is refused;
  - `metaOf` + `fillImportance` on a scripted capture: match `exact`, and the rebuilt fields equal exactly the fields the
    pipeline's `translate` sent (5/true sofa, 4/true TV unit); headboard beside a bed 0/false, without a bed its slot values;
    a moved scene item 5/true; a `none` match fills nothing; the input is not mutated;
  - `--importance` on a v1/none corpus: coverage exact 2, still byte-identical, `essentialPlacedShare` 1 over 4 essential
    requests, `evalEssentialCoverage` 1, hash in `replay.json`, coverage line in `report.md`; refused on a captured corpus;
    `--strip-importance` on a v2 corpus is byte-identical with mode `stripped` and keeps the captured reference for metrics;
    the two flags together are refused;
  - canonical reversed comparison (reordered placed/unplaced equal, a removed item differs), replay `reversed` 1/1, gate
    message on a difference;
  - placed-drop accounting: synthetic yield (`ROOM_FULL`) → `yieldDrops`; synthetic essential trade (+sofa essential, −optional
    TV unit) → `essentialTrades` and counts[0] + 1; the reverse is no essential trade; `placedDrops` leaves out a 3-item loss
    covered by 2 yields or 2 essential trades, keeps it with 1; summary and report list both by cell.
- `tsc --noEmit` `@keyif/api` (includes `test/**`): clean. `packages/scene-engine` not touched (no scene-engine test or tsc run
  needed); dist rebuilt with `pnpm --filter @keyif/scene-engine build` before the replays: sha256 `0cbe47eb17ba6dd8`, no stale
  warning.

## $0 gates

All replays: `pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts … --out <scratchpad>/<name>`.

| replay | result |
| --- | --- |
| `e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical` (standing gate 4.8) | 495/495 byte-identical, 495/495 deterministic, moved 0, exit 0 |
| same `--importance --reversed-check --gate --expect-identical` | 495/495 byte-identical, deterministic 495/495, reversed canonical-identical 495/495, exit 0 |
| `e9c0-ta e9c0-tb e9c0-v e9c0-hs --importance --density --reversed-check --gate` | coverage **415 exact / 82 ambiguous / 0 none** (frozen index), reversed 497/497, placedDrops 0; exit 0 before the review fixes, **gate fails after them** on 4 E8→E9 essential losses (`essentialLost`, review finding 1; see `AI-07-E10a2-review.md` "Review fixes") |
| `e9c0-* --density --reversed-check --gate` (E9 arm, no importance) | reversed 497/497, exit 0; every row's candidate placed/quality/identity equals the `--importance` arm (0 of 497 differ: the solver ignores the fields) |

Coverage `e9e-*` (reported per 4.3 gate): 413 exact / 82 ambiguous / 0 none; requests 3055 from slot, 0 moved, 71 headboards
0/false, 0 unfilled. `e9c0-*`: 3094 from slot, 0 moved, 72 headboards, 0 unfilled. Headboard inputs on the hard suite: **6 on
`e9c0-hs`** (c19 reps 1-3, c35 reps 1-3), as Q7 expects; 6 on `e9e-hs` (same briefs). The other headboard inputs are core cells
of b10, b11, b16, b20, b24 (and b02 once on `e9c0`).

New metrics, `e9c0-* --importance --density` (baseline = captured E8 result, candidate = working-tree E9 solver):

| split | inputs | essentialPlacedShare b → c (n) | evalEssentialCoverage b → c (n) | solver ROOM_FULL | CRAMPED proxy b → c |
| --- | --- | --- | --- | --- | --- |
| hard | 99 | .938 → .946 (336) | .905 → .925 (452) | 0 / 0 | 41 → 27 |
| train | 271 | .964 → .965 (865) | .962 → .968 (758) | 0 / 0 | 99 → 74 |
| validation | 127 | .988 → .990 (606) | .987 → .984 (377) | 0 / 0 | 41 → 24 |
| all | 497 | .967 → .970 (1807) | .951 → .960 (1587) | 0 / 0 | 181 → 125 |

`displaceRetry` / `yielded`: absent in every arm (as expected before E10b/E10d). Trades: 36 inputs (lost gardirop 4,
yatak-basligi 3, hali 1, kanepe 1, perde 1; gained perde 20, komodin 4, gardirop 3, hali 2, …); `yieldDrops` 0,
`essentialTrades` 0. `e9e-*` with `--importance`: hard .958 / .956, train .969 / .974, validation .990 / .987, all .974 (1798) /
.972 (1565), CRAMPED proxy 131 (both arms identical, as required).

## CRAMPED cross-tab result

`density-calibrate.ts --hard e9c0-hs --judge-history --judge-inbox e9=…/judge-e9/judge/inbox,e9e=…/judge-e9e/judge/inbox`:
294 renders (round 1 E8 98, round 2 E8 98, round 2 E9 candidate 98), 47 CRAMPED; round 1 candidate left out. Rebuilt renders
byte-equal to the judged texts: **324/324**. E8 test-retest across rounds: agreement 0.918, kappa 0.701.

Best separation: **`walkwayWidthM < 0.8 or useZoneIntrusions > 0`, balanced accuracy 0.799** (precision 0.376, recall 0.872;
TP 41, FP 68, FN 6, TN 179). Alone: `useZoneIntrusions > 0` 0.755 (P .571, R .596), `walkwayWidthM < 0.8` 0.661 (P .313,
R .553). Density proxies are weaker: pre-solve estimate > 0.35 0.701, post-solve `densityRatio > 0.3` 0.682 (all room types
have the DEFAULT cap 0.65, so `densityRatio − cap` is the same family shifted). CRAMPED rate rises with intrusions (0: 8%, 1:
41%, 2: 78%) and peaks at walkway 0.7-0.8 (43%). Registered (≥ 0.6, no Q11 fallback needed) in `AI-07-E10-replay.md` and
`REGISTERED_CRAMPED_PROXY`.

## Deviations and notes

1. **Canonical comparison also normalises `relationErrors`.** The first `--reversed-check` on `e9c0-*` found 1/497 differing
   input (b14|dining-room|2, cell `88d3add362af`, with and without `--importance`/`--density`): an `INVALID_INPUT` result
   (relation validation failed, nothing placed) whose `relationErrors` carry `requestIndex` / `relationIndex`, positions in the
   arrays the reversal permutes. `canonicalResult` compares them as `{ code, itemId }` sorted. Not a solver order dependence;
   afterwards 497/497.
2. `AI-07-E10-replay.md` did not exist; created with only the proxy registration section (the spend record of section 5 is the
   orchestrator's to add).
3. `--importance` on a corpus also run with `--density`: the density simulation runs on the filled input (fields carried
   through its request copies). The baseline arm's essentials use the same reconstructed reference.
4. The cross-tab registration chooses among the three E10d trigger forms with the walkway fixed at 0.8 m (`YIELD_OPTIONS`);
   other thresholds are reported for information only.
5. `--judge-inbox` points at the original inboxes in the orchestrator scratchpad (not committed, they contain the renders);
   without it the cross-tab still runs and skips the fidelity line.
6. Manifest file is 229 KB (1412 × two hashes, one file per line).

## Files

- New: `apps/api/test/live/eval/brief-index.ts`, `brief-index.manifest.json`, `cramped-proxy.ts`, `cramped-crosstab.ts`,
  `eval-shard.sh`, `judge-history/{e9,e9e}/` (unmodified), `docs/tasks/ai/AI-07-E10-replay.md`, this file.
- Changed: `apps/api/test/live/eval/layout-replay.ts`, `density-sim.ts`, `density-calibrate.ts`,
  `apps/api/src/ai/eval/eval-layout.spec.ts`.

## Review fixes

`AI-07-E10a2-review.md` (approve with changes): findings 1-8 applied, 9-10 documented; details and re-run numbers in its
"Review fixes" section. Tests now 786 (`eval-layout.spec.ts` 19). The e9e gates pass unchanged; the `e9c0-*` `--importance`
gate now fails on 4 inputs where the E9 solver loses an essential against the captured E8 result (b14|home-office|3 `kanepe`;
b10|bedroom-small|2, b10|home-office|1, b10|home-office|2 `gardirop`), which the stricter essential accounting is meant to
surface; decision on keeping it strict for captured-baseline replays is the orchestrator's.

## Orchestrator decision (2026-10-31)

The e9c0 `--importance` gate stays strict: `essentialLost` against the captured E8 baseline fails the gate. The 4 inputs it
names today (b14|home-office|3 `kanepe`; b10|bedroom-small|2, b10|home-office|1, b10|home-office|2 `gardirop`) are E9
residuals and become E10b's named targets; E10b must recover them (or explain each) and must add none against the
no-importance arm.
