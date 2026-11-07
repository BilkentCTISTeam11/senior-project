# AI-07 E10a2 independent review (code + security)

Reviewer: independent Claude reviewer sub-agent, 2026-10-31. Scope: the uncommitted E10a2 changes on `feature/ai-assistant`
(base `f8e49bcd`): `apps/api/test/live/eval/{brief-index.ts, brief-index.manifest.json, cramped-proxy.ts, cramped-crosstab.ts,
eval-shard.sh, judge-history/}`, changed `layout-replay.ts`, `density-sim.ts`, `density-calibrate.ts`,
`apps/api/src/ai/eval/eval-layout.spec.ts`, and `AI-07-E10-replay.md` / `AI-07-E10a2-validation.md`. Requirements: `AI-07-E10-spec.md`
4.3 with sections 3, 5, 6, 11; `AI-07-E10-spec-review.md` findings 6, 7, 9, 11, 13, 14. Read-only: no edit outside this file, no
commit, no install, no paid call; replays wrote only to the scratchpad.

## Verdict

**Approve with changes.** No blocker. The frozen index, `--importance` reconstruction, reversed check and cross-tab do what the
spec asks, and every gate number in the validation doc reproduces. One Medium finding (1) should be fixed before E10b, because
E10b is the first part whose candidate arm can trade or yield and the gate accounting would then hide a lost essential. The rest
are Low/nit hardening and test gaps.

## Evidence (re-run by the reviewer)

| check | result |
| --- | --- |
| `vitest run src/ai` (`--config.verify-deps-before-run=false`) | 44 files, 784 tests passed |
| `brief-index.ts --check` | 1412 files, list sha256 `21c33eb1…6f0c`, missing 0 / changed 0 / unlisted 0, exit 0 |
| `layout-replay e9c0-ta e9c0-tb e9c0-v e9c0-hs --importance --density --reversed-check --gate` | exact 415 / ambiguous 82 / none 0; reversed 497/497; placedDrops 0; yieldDrops 0, essentialTrades 0; 36 inputs with trades; dist sha256 `0cbe47eb17ba6dd8`; exit 0 |
| `layout-replay e9e-* --importance --reversed-check --gate --expect-identical` | 495/495 byte-identical and deterministic, reversed 495/495, exact 413 / ambiguous 82 / none 0, headboards 71; exit 0 |
| `density-calibrate --hard e9c0-hs --judge-history --judge-inbox …` | 294 renders (98/98/98), 47 CRAMPED; 324/324 rebuilt renders equal to the judged text; E8 test-retest 0.918, kappa 0.701; registered `walkwayWidthM < 0.8 or useZoneIntrusions > 0`, BA 0.799 (TP 41, FP 68, FN 6, TN 179: recall 41/47 = 0.872, specificity 179/247 = 0.725, mean 0.799 — correct); no other proxy in the full table exceeds 0.799 (next: intrusion > 0 at 0.755) |
| `relationErrors` order check (scratch script over `e9c0-*`) | 2 `INVALID_INPUT` results (`88d3add362af`, `bfe78b55fb74`); forward vs reversed differ only in `requestIndex`/`relationIndex`; with indices mapped to the request/relation item ids both are equal |
| `judge-history/{e9,e9e}` vs orchestrator originals | `key.json` and all 20 outbox batches per round byte-identical (`cmp`, `diff -rq`) |
| `bash -n eval-shard.sh` | ok (the script's exit paths were not executed; the auto-mode classifier refused that call) |

## Security

- **`eval-shard.sh`**: prints no secret; the DB URL lives in a variable and is never echoed; `ANTHROPIC_API_KEY` is unset in the
  child so dotenv's value wins; run id `[A-Za-z0-9._-]`, no leading dot, so `..`, `/` and empty ids are refused before any path is
  built; the only writes are `mkdir -p "$LOG_DIR"` and the `<runId>.log` redirect (nothing under `out/` is touched; the
  `out/<runId>` existence check is spec 5.1). Hardening points in findings 4 and 5.
- **`judge-history/`**: `key.json` holds `rubric`, `seed`, `opaque` (`kind`, `run`, `cellKey` sha256, `pairId`
  `brief|template|repeat`, `duplicate`, anchor `known` scores), `batches`, `arms`, `cells`; outbox entries hold `id`, four scores,
  `issues`, a short Turkish `comment` about a synthetic render, and `batch`. A grep for key/token/password/URL/e-mail/home-path
  patterns over both rounds and the manifest found nothing. Note: the two rounds share one `key.json` (identical seed and opaque
  ids); that is how the rounds were run, not an E10a2 defect.
- **`brief-index.manifest.json`**: only cache file names (64-hex) and sha256 values. No content.

## Findings

### 1. Medium — `tradesOf` can exclude a lost **essential** from the placed-drop gate

`apps/api/test/live/eval/layout-replay.ts:293-295`, consumed at `:458`.

```ts
const yields = lost.filter((id) => roomFull.has(id));
const essentialTrades = cc[0]! > cb[0]! ? lost.filter((id) => !roomFull.has(id)) : [];
```

`essentialTrades` takes *every* lost non-`ROOM_FULL` item when the candidate's essential count rises, including lost essentials
(for example, the candidate drops essential A and gains essentials B and C). `yieldDrops` takes every lost item the candidate
reports as `ROOM_FULL`, including an essential one. Spec 4.3.5 describes "items given up in a kept trade that placed more
essentials", and 3.2/3.3 say a kept trade never loses an essential (`keepsEssentials`) and an essential is never yieldable. The
replay compares across arms (captured vs working tree), not the solver's own first/retry, so it cannot assume those invariants
held. If an E10b/E10d bug loses an essential, the gate subtracts it and passes. `essentialDrops` only catches it when the brief
category disappears completely and is not gated.

**Fix:** restrict both lists to non-essential items (`imp.get(id)?.essential === false`), add a row field such as
`essentialLost` (essential items the baseline placed and the candidate does not, excluding `excluded`), keep those in
`placedDrops`, and make `gateFailures` fail when it is non-empty with importance. Test: a candidate that drops one essential and
places two others keeps the lost essential out of `essentialTrades`, and the gate flags it. Same idea for a synthetic essential
reported as `ROOM_FULL`.

### 2. Low — `canonicalResult` throws away the relation-error attribution instead of mapping it

`layout-replay.ts:321-328`. Dropping `requestIndex`/`relationIndex` makes the comparison order-independent, and the reviewer
confirmed the two real cases differ only by index. But the projection also loses the difference between an attributed and an
unattributed error (`requestIndex === null` makes `solve.ts:794-803` fail every request) and which relation item carries the
error. Today the `unplaced` reasons still reveal the null case, so nothing is hidden on this corpus. The comparison is still
weaker than it needs to be.

**Fix:** pass the input to `canonicalResult` and map `requestIndex` → `input.requests[i].itemId` and `relationIndex` →
`relations.items[i].item`, keeping `null`. Both e9c0 cases stay equal under this mapping (verified). Add a unit test with an
`INVALID_INPUT` input and its reversal: equal canonically, and still different when one error's code or attributed id changes.

### 3. Low — a manifest's `dir` and file names are not validated

`brief-index.ts:95-104`, `density-sim.ts` `frozenBriefIndex`/`BriefIndex` (`join(dir, name)`). `readBriefManifest` checks count,
sort order and list hash but not `dir === 'brief-cache'` or the names. A `--brief-manifest` file with `dir: '../..'` or a name
containing `/` or `..` would make the replay read files outside the cache. The list hash does not stop this, because the attacker
writes the hash too. The risk is small (local tool, operator-supplied file), but the check costs one line.

**Fix:** in `readBriefManifest`, require `m.dir === 'brief-cache'` and every name to match `/^[0-9a-f]{64}\.json$/` (true for all
1412 entries), and every sha256 to match `/^[0-9a-f]{64}$/`.

### 4. Low — `eval-shard.sh` checks a relative `AI_EVAL_OUT` against the wrong directory

`eval-shard.sh:27-28` resolves `OUT_ROOT` before `cd "$API_DIR"` (`:44`), but `out-dir.ts` resolves `AI_EVAL_OUT` against the
node process cwd, which is `apps/api`. With a relative `AI_EVAL_OUT`, the spec 5.1 "must not exist" check looks in the caller's cwd
while the run resumes into `apps/api/<AI_EVAL_OUT>/<runId>`, so an existing run directory can slip past the check.

**Fix:** `cd "$API_DIR"` first and then compute `OUT_ROOT`, or refuse a non-absolute `AI_EVAL_OUT`
(`case "$OUT_ROOT" in /*) ;; *) exit 1 ;; esac`).

### 5. Low — `eval-shard.sh`: DB credentials on a command line; a header comment is inaccurate

`eval-shard.sh:45`. `AI_EVAL_DATABASE_URL="$DB"` is an argument to `env`, so the URL, including the local DB password, is
briefly visible in `ps` to other local users (this was inherited from the original script). The header (`:6-8`) says the key
comes only from the repo-root `.env`, but `guard.ts:31` loads `apps/api/.env` first, and dotenv does not override, so that file
would win if it existed. It does not exist today.

**Fix:** `export AI_EVAL_DATABASE_URL="$DB"` (and the other variables) before `exec caffeinate -i env -u CI -u ANTHROPIC_API_KEY
pnpm …`, so the values travel in the environment rather than in argv. Reword the comment to "from the `.env` files `guard.ts`
loads (`apps/api/.env`, then the repo root)". Optionally `umask 077` before writing the log when it falls back to `/tmp`.

### 6. Low — a cross-tab fidelity mismatch is only printed; registration still happens

`cramped-crosstab.ts:120`, `:159-160`, `:214`. When `--judge-inbox` is given and a rebuilt render differs from the text the judge
saw, the scene being scored is not the scene that was tagged. The tool prints `x/y` but still registers a proxy. The 324/324
result makes this moot for the recorded registration, but a later re-run (for example after a renderer or solver change) would
register silently.

**Fix:** when any `verified === false`, set `registration.proxy = null` with a rule text naming the mismatching ids. Also print
the count of renders whose inbox file was missing (today they become `null` and are not mentioned).

### 7. Low — method notes on the cross-tab (no leakage found)

The three registration candidates are exactly the pre-declared E10d trigger forms, with walkway fixed at `YIELD_OPTIONS.walkwayM`
0.8. The other families are report-only, and the winner would not change if they were eligible (0.799 is the table maximum).
Duplicates are excluded from scoring, and round 1's candidate is excluded. Nothing selected here feeds a threshold that a later
gate is tuned on. Three caveats belong in `AI-07-E10-replay.md`:
- The pooled 294 renders count the 98 E8 scenes twice (two tags each, identical proxy values), so E8 scenes carry double weight.
  The per-arm-group BAs (0.816 / 0.804 / 0.770) show the result is not driven by that. Reporting one scene-level BA (round 2 only:
  98 E8 + 98 candidate) would make the number cleaner.
- Round 3's "CRAMPED vs the registered proxy" on `e9c0-hs` is in-sample for the E8 arm, which is the data the proxy was chosen
  on. Report the held-out `e9c0-v` agreement separately.
- E10d's gate ("registered proxy −30%") measures the mechanism's own trigger. The replay doc already says acceptance stays with
  the judge; keep it that way.

### 8. Low — test gaps against the stated claims

`eval-layout.spec.ts` (new describe):
- No test covers the `relationErrors` normalisation (deviation 1), neither that it equalises a reversed `INVALID_INPUT` nor that a
  real difference still shows (see finding 2).
- No test covers `metaOf`'s ambiguous merge (max priority, OR of must-have, `match: 'ambiguous'`), which the spec relies on as
  "conservative" for `--importance`. Two briefs with the same slot list and different priority/must-have would cover it.
- `tradesOf` lacks the lost-essential-with-net-gain case (finding 1).
- `fillImportance` has no pinned-slot (`p…`) case.

The existing assertions do check what their names claim. In particular, the `fillImportance` test compares against the fields the
real `translate` sent, which is a strong check.

### 9. Nit — pinned detection is slot-id only

`density-sim.ts:163`. The pipeline's `keep` and the E9g headboard exemption (`userPinned`) also count a pinned product
(`pinnedProductId`) on an `s…` slot; the reconstruction only sees `p…` slot ids. With eval `pinned: []` this has no effect.
Add a one-line comment, or read `pinnedProductId` if the capture carries it.

### 10. Nit — hashes are taken over UTF-8-decoded text, not bytes

`brief-index.ts:85` and the `BriefIndex` check (`sha256(text)`). Invalid UTF-8 sequences collapse to U+FFFD, so two different byte
contents could hash the same. This is harmless for JSON written by the eval, but hashing `readFileSync(file)` (a Buffer) is the
usual meaning of "file sha256". Changing it would change every manifest hash, so either change it now (regenerate the manifest
before commit) or document the definition.

## Checked and fine

- Frozen index: only allowed files are loaded, each sha-checked; an unlisted or corrupt file is ignored; a missing or changed
  allowed file throws. `--density`, `--importance` and `density-calibrate` all default to the committed manifest. The hash is in
  the report and in `replay.json`.
- `--importance`: refused on a `captured` corpus; the two flags exclude each other (CLI and API). Moved → 5/true. A headboard with
  a `yatak` among requests or scene (and not pinned) → 0/false, matching the pipeline's `yields`. A `none` match fills nothing.
  Unfilled requests are counted. The input is not mutated. Coverage reproduces 415/82/0 (`e9c0`) and 413/82/0 (`e9e`). The 6
  `e9c0-hs` headboard inputs are listed. The ambiguous merge (max priority, OR must-have) leans toward "more important",
  which is conservative for a never-trade rule.
- Metrics: `essentialPlacedShare` uses the importance reference for both arms; `evalEssentialCoverage` uses the full input's
  requested categories; solver `ROOM_FULL` is counted apart from the pre-A5 drop (`excluded`). `yieldDrops` and `essentialTrades`
  are disjoint and are subsets of the non-excluded lost items, so nothing is subtracted twice.
- `--reversed-check` reverses requests, relation items and the product map, as `noLoss.test.ts` does, and rebuilds the input fresh
  (the density simulation included). Placed positions and `search` are still compared exactly.
- Without importance, rows carry empty `yieldDrops`/`essentialTrades`, so the gate is unchanged (existing gate test passes).

## Review fixes (implementation sub-agent, 2026-10-31)

All findings applied (9 and 10 documented only, manifest not regenerated). Still uncommitted; no install, stash, paid call, `out/`
write or `judge-history/` change (`diff -rq` against the orchestrator originals: identical).

1. **Medium, fixed.** `tradesOf` (`layout-replay.ts`): `yieldDrops` and `essentialTrades` hold only non-essential items
   (`importanceOf(ref).essential === false`); new `essentialLost` (essentials the baseline places and the candidate does not,
   E9e drop excluded) per row and as summary list; never subtracted in `placedDrops`; `gateFailures` adds
   `N inputs lose an essential item against the baseline: …` when non-empty (rows without importance carry none). Report line
   `essentials lost`. Tests: candidate drops essential TV unit and places two essential sofas → `essentialTrades []`,
   `essentialLost ['tv-unitesi']`; an essential reported `ROOM_FULL` → `yieldDrops []`, `essentialLost`; `placedDrops` keeps a
   2-item loss with an essential lost; the gate message.
   **Consequence:** `e9c0-* --importance --density --reversed-check --gate` now **fails (exit non-zero)** on 4 inputs where the
   working-tree E9 solver loses an essential the captured E8 result placed: b14|home-office|3 `kanepe`, b10|bedroom-small|2,
   b10|home-office|1, b10|home-office|2 `gardirop` (the same cells `essentialDrops` already listed, ungated; c19's
   `yatak-basligi` is 0/false under `--importance`, so it is not essential). This is the E8→E9 difference, not E10 code (the
   solver ignores the fields; without `--importance` the gate is unchanged and passes). For E10b the comparison is against the
   no-importance arm (spec 4.4 gate), where these are not losses; the orchestrator decides whether the captured-baseline gate
   on `e9c0-*` with `--importance` should stay strict.
2. **Fixed.** `canonicalResult(result, input)` maps `requestIndex` → `input.requests[i].itemId` and `relationIndex` →
   `relations.items[i].item`, null kept, then sorts. Test: an `INVALID_INPUT` input (an unknown `facing`) and its reversal are
   raw-different and canonically equal; changing one error's code, its request attribution or nulling it still differs.
3. **Fixed.** `readBriefManifest` requires `dir === 'brief-cache'`, names `^[0-9a-f]{64}\.json$`, sha256 `^[0-9a-f]{64}$`
   (all 1412 committed entries pass; `--check` ok). Test: `dir: '../..'`, `../secret.json`, `sub/x.json`, `a.json` refused.
4. **Fixed.** `eval-shard.sh` `cd`s to `apps/api` before computing `OUT_ROOT`, and a relative `AI_EVAL_OUT` is resolved against
   `apps/api` (as `out-dir.ts` in the eval process). Checked: absolute and relative `AI_EVAL_OUT` both exit 3 on `e9e-hs`.
5. **Fixed.** Every value is `export`ed before `exec caffeinate -i env -u CI -u ANTHROPIC_API_KEY pnpm …` (no URL in argv);
   `DB` unset after export; `umask 077` before the log dir/log; header now says the key comes from the `.env` files
   `guard.ts` loads (`apps/api/.env`, then the repo root; first holding it wins).
6. **Fixed.** `crampedCrossTab` registers nothing (`proxy: null`, rule `refused: N rebuilt renders differ … <round/id>`) on any
   mismatch, and prints the count of renders without an inbox file in the checked rounds. Test with synthetic renders
   (`renderCrossTab` exported). Re-run: 324/324 equal, 0 without an inbox file, registration unchanged (0.799).
7. **Done.** Method notes added to `AI-07-E10-replay.md`, including the scene-level round-2-only balanced accuracy of the
   registered proxy: **0.787** (196 renders, TP 25, FP 43, FN 5, TN 123).
8. **Done.** New tests: relationErrors normalisation (2), `metaOf` ambiguous merge (two briefs with the same slots, TV unit
   p2/false vs p4/true → `ambiguous`, slot 4/true, every request essential), lost-essential-with-net-gain and essential
   `ROOM_FULL` (1), `fillImportance` pinned slot (`p1`, must-have false → essential; a pinned headboard does not yield), cross-tab
   refusal (finding 6).
9. **Documented** (comment in `fillImportance`): pinned detection by slot id only; a pinned product on an `s…` slot is not in
   the capture; the eval pins nothing.
10. **Documented** (`fileSha256` doc comment): the manifest hashes are sha256 of the UTF-8-decoded text, equal to the byte hash
    for the valid-UTF-8 JSON the eval writes; kept so the committed manifest stays valid.

Re-run after the fixes:

| check | result |
| --- | --- |
| api `vitest run src/ai` | 44 files, **786 passed** (`eval-layout.spec.ts` 17 → 19) |
| api `tsc --noEmit` | clean |
| `brief-index.ts --check` | 1412, `21c33eb1…6f0c`, missing 0 / changed 0 / unlisted 0 |
| `e9e-* --gate --expect-identical` | 495/495 identical, deterministic, exit 0 |
| `e9e-* --importance --reversed-check --gate --expect-identical` | 495/495 identical, reversed 495/495, 413/82/0, essentials lost 0, exit 0 |
| `e9c0-* --importance --density --reversed-check --gate` | 415/82/0, reversed 497/497, placedDrops 0, yield 0, essential trades 0, **essentials lost 4 → gate FAILED** (see 1) |
| `density-calibrate --hard e9c0-hs --judge-history --judge-inbox …` | 324/324, 0 missing, registered `walkwayWidthM < 0.8 or useZoneIntrusions > 0`, BA 0.799 |
