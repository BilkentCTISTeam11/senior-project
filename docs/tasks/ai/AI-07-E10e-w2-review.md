# AI-07 E10e-w2 — independent review

Date: 2026-11-01. Reviewer: independent sub-agent (read-only, $0, no API calls). Target: uncommitted w2 on `feature/ai-assistant`
(HEAD `09330ada`):
- `apps/api/src/ai/propose/stages/brief.ts:136` (door/window prompt sentence);
- `apps/api/src/ai/propose/stages/stages.spec.ts:48-51` (prefix hash pin);
- untracked `apps/api/test/live/eval/opening-probe.live.ts` (paid probe, already run);
- evidence: `AI-07-E10e-w-validation.md` §6 (current prompt) and §7 (w2).

**Verdict: APPROVE (no High, no Medium-blocking).** 0 High, 2 Medium (product-risk notes, not code defects), 6 Low. w2 meets
the review-F2 gate as recorded; the raw `calls.jsonl` was re-counted here and matches §7 exactly.

## Checks run by the reviewer

| check | result |
| --- | --- |
| `vitest run src/ai/propose/stages` | 1 file, 64 passed |
| `tsc --noEmit -p tsconfig.json` (includes `test/**`, so the probe type-checks) | exit 0 |
| Re-count of `scratchpad/e10ew2-probe/calls.jsonl` (python, local) | 42 rows; original pos named 12/12, held-out pos 12/12; negatives named 0/12 + 0/6, 0 opening slots of any kind on negatives; 0 non-brief calls; 42/42 parsed; 0 omitted openings; cost 18 405 µUSD; `meta.json` prefix `04041b19…`, `aborted: null` |
| Same-text comparison §6 vs §7 raw (n1–n4 non-opening slots) | named slots identical (`calisma-masasi`, `ayakkabilik-portmanto`, `perde`+`stor`, the five b07 items); unnamed extras vary within run-to-run noise (e.g. `spot` ↔ `duvar-aplik`, `perde` on n4 1/3 in both arms) |

## 1. Prompt sentence (`brief.ts:136`)

Read against the whole prefix (`brief.ts:127-155`).

- **Consistency with `named` (`:134`).** The `named` line still says "explicitly asks to **add**"; the new line widens this for
  openings only ("replace, renew, change or add … and then set named: true"). No contradiction: the specific line refines the
  general one, and `kapi`/`pencere` are printed as `object` so both lines apply. The `named: true` instruction is stated twice
  for openings (once generally, once here); acceptable redundancy that is exactly what fixed the p2/p4 misses.
- **"existing" (`:132`).** "Never plan a category the user already has in the room ("existing")" refers to the `existing`
  data key (scene items). Room openings are not in `existing` (they are in `room` walls' `openings`), and the new sentence
  says explicitly that these categories *replace* the room's doors/windows, which removes the ambiguity the old "add" wording
  had. The unquoted word "existing" in the new sentence is a different sense from the quoted key; see L1.
- **"pinned".** Unaffected: a pinned door is its own `p<i>` slot and its brief category is skipped (spec §1.2 item 2).
- **PICK_ONLY (`:144`).** Same prompt, same rule; no mode-specific wording needed. Not probed (L5).
- **Non-opening slots.** The sentence names only `kapi`/`pencere`. Curtains/blinds were not suppressed (n3 named `perde`+`stor`
  3/3; n4 still adds an unnamed `perde` 1/3 as in §6). No evidence of spill-over in the small sample.
- **Injection angle.** The sentence is a constant in the trusted prefix; nothing is interpolated. The only lever it gives the
  untrusted brief is "ask for a door → get a door slot", which is the intended product behaviour and is bounded by
  `MAX_OPENING_SLOTS`, the item quota and the price band. No new surface.
- **Style.** Matches the other rule lines (imperative, slug in parentheses, two short sentences after a definition). The quoted
  example phrases from spec §1.3 were deliberately left out so the probe texts are not in the prompt: good for evidence validity.
  "(in Turkish or English)" is the only language hint in the prefix; harmless.

### Findings

**M1 (Medium, product risk — owner decision, not a code fix). Broad renovation wording is undefined.**
`brief.ts:136`. Scenario: "tüm odayı yenile", "komple tadilat", "her şeyi baştan yap", "kapılar dahil her şeyi değiştir".
The sentence contains the verb "renew", so Haiku may read a whole-room "yenile" as an explicit door/window request and set
`named: true` (doors and windows enter the plan, are priced via `enforceBudget`/`minimumTotal`, and take budget share), or it may
not (silently omitted under w1). Neither direction was measured: all 18 negatives and 24 positives name or avoid the opening
explicitly. Only the last example ("kapılar dahil") is unambiguously a request under the owner's 2026-11-01 rule. Fix options
(owner picks): (a) accept and leave undefined; (b) add one clause "a general request to renew the whole room is not a door or
window request" (another prefix change and probe); (c) the opposite clause. Whichever, add 2-3 such texts to the next paid probe.

**M2 (Medium, product risk). "add a door or window" promises something the server cannot do.**
`brief.ts:136` + `slots.ts:197-205`. The server only expands to the room's existing openings. "salona bir pencere daha ekle"
(add one more window) in a room with a window yields a *replacement* product on the existing window; in a room without one the
slot is dropped as `NO_MATCH` (visible as unplaced). The first sentence ("replace the room's existing doors or windows") frames it
correctly, so the model behaviour is fine; the risk is user expectation. Fix: none needed in the prompt now; note in the
product/UX backlog (a new opening is an editor action, not a product proposal) or route "add one more window" to `unmet`.

**L1 (Low). Two senses of "existing" in the prefix.** `brief.ts:132` quotes `"existing"` as the data key; `:136` uses existing
in the plain sense. Haiku resolved it correctly in 24/24 positives. Optional wording if the prefix changes again anyway:
"replace the doors or windows already in the room's walls".

## 2. Probe script (`test/live/eval/opening-probe.live.ts`)

**Safety — passes.**
- Gating: the file matches only `vitest.ai-live.config.ts` (`include: test/live/**/*.live.ts`); `vitest.config.ts` includes
  `src/**` and `prisma/**` only. `guard.ts` throws at import when `CI` is set (the probe imports it first, `:1`). The suite is
  `describe.skipIf(!ENABLED)` with `ENABLED = RUN_AI_LIVE=1 && RUN_AI_OPENING_PROBE=1 && AI_PROBE_OUT` (`:35`), so even a
  deliberate `test:ai-live` run of the other live files skips it.
- Key: obtained only through `liveAi()` (`:68`), which asserts presence and the real base URL without printing; only
  `ai.model` is read and asserted. `config` goes into `AiClient` unchanged. Nothing from config is written.
- Cost: cap read via `liveMaxUsd()` and asserted ≤ 0.15 (`:72-73`); per-call pre-check `spent + WORST_CALL_USD > cap` (`:89`);
  the pipeline's own per-proposal projection (`stage-runner.ts:129`) still applies; all non-brief provider calls throw
  `EvalStop` before reaching the provider (`:96`) and the candidate port returns empty, so only A1 is paid. Recount: 0 non-brief
  calls.
- Out dir: refuses an existing directory (`:75`) and writes only `calls.jsonl` + `meta.json`.
- Recorded data: slot fields, token counts and cost; the error is reduced to `reason ?? code ?? name` (`:120-121`), never
  `message`. `printTable` gets ids, fixed labels and slot codes only. The brief texts are in `meta.json` (`texts`), which is
  fine: they are fixed eval texts in the repo, not user data.
- Prefix pin (`:40`, `:71`): the run refuses a prefix other than the one the evidence is about. Good.

**Correctness — passes.** `namedOpening = openings.some(named)` per call is the gate unit of spec §5.3 ("an opening slot with
`named`" per repeat). `keptOpeningSlots`/`omittedOpenings` come from the real `planSlots` with `NAMED_ONLY` default, so the
"0 omitted" claim is computed, not inferred. `brief` is overwritten if A1 were retried, so the last parsed brief is recorded,
which is the one the pipeline used.

**L2 (Low). The gate is counted outside the script.** `:146` asserts only `aborted === null`; positive/negative tallies were
derived by hand/python. Fix: add one `printTable('gate', …)` row and a `gate` object in `meta.json` (per set: positives named /
total, negatives named / total, negatives with any opening slot), optionally `expect`-ing the §5.3 thresholds so a future re-run
fails loudly.

**L3 (Low). `WORST_CALL_USD = 0.006` is tight and its comment understates the prompt.** `:37-38` says "2 x ~4k input"; the
measured prefix is ~7k tokens (7 035 cache-write). At the repo rates (`ai-pricing.ts:7`, 0.1/0.5/0.125 µUSD per input/output/
cache-write token) an uncached double attempt is 2 × (7.5k × 0.125 + 4096 × 0.5) ≈ 5 970 µUSD, i.e. just under 0.006. Any
growth of the prefix or `firstMaxTokens` makes the pre-check optimistic (the stage runner's per-proposal cap still bounds a
single proposal). Fix: 0.008 and an accurate comment, or derive it from `aiCostMicroUsd` with the brief stage's maxTokens.

**L4 (Low). Spend is not added to the guard's shared spend file.** The probe keeps its own `spentUsd` and never calls
`recordLiveSpend`, so if it is run in one invocation together with other live files, the shared `AI_LIVE_MAX_USD` stop does not
see its spend (and vice versa). Gating makes that unlikely. Fix: call `recordLiveSpend(ledger.costMicroUsd)` after each call (it
throws at the cap, which fits), or document "run this file alone". Also add the file to `LIVE_FILES` in
`src/vitest-config.spec.ts:12-13` so the include-exclusion test covers it by name.

**Fit to commit as eval tooling: yes, with L2-L4 as optional polish.** Two doc nits: the header command (`:26-27`) shows
`AI_LIVE_MAX_USD=0.10` and omits `env -u CI`, while §7 ran with 0.15 and `env -u CI ... vitest run --config ...`; and the file is
now w2-only (the §6 current-prompt arm cannot be re-run from it without editing `W2_PREFIX_SHA`), which the header says but
`AI-07-E10e-w-validation.md` §7 could state explicitly.

## 3. Evidence quality

What the evidence supports: on the original texts the lift is attributable to w2 (§6 7/12 → §7 12/12 on identical texts,
model, room and band; p2 1/3 → 3/3, p4 0/3 → 3/3). Zero false positives over 18 negative calls, and zero opening slots of any
kind on negatives. 24/24 positives gives a 95% Wilson lower bound of about 0.86 on positive recall; 0/18 negatives an upper bound
of about 0.18 on the false-named rate. Per text, 3/3 only bounds recall at about 0.44. Temperature is the client default (none
set), i.e. the same as production.

**L5 (Low). Held-out set limits** (record in validation §7 "Caveat"):
- written by the same author after the sentence; 3 of 4 held-out positives use "değiştir"/"değiştirelim" (the prompt's
  "change"), h3 uses "swap … new". No held-out "yenile" or "yeni kapı" wording, no plural "kapıları", no indirect wording
  ("kapı çok eski, bir şey yapalım"), no long mixed brief (furniture + door), no misspelling/ASCII ("kapiyi degistir");
- no negation negatives ("kapıya dokunma, sadece mobilya", "pencereleri değiştirme") and no M1 renovation texts;
- no current-prompt control on the held-out set, so held-out success is not attributable to w2 by itself (only consistency);
- 13 of 14 texts on `living-room`, one band, FULL_ROOM only (PICK_ONLY uses the same prefix but was not probed); h1 "banyo" ran
  on `living-room` and r1 then planned bathroom fixtures (`klozet`, `dusakabin` …) in a living room — a confound already noted;
- one run on one day; prefix caching on (does not change outputs).

**L6 (Low, observation). Opening-only requests tend to produce opening-only plans.** In §7, p2 planned 0-1 other slots
(§6: 2-4), h1 r2/r3 and h3 r2 planned none. In FULL_ROOM "pencereleri yenile" therefore yields mostly just windows. This is
plausibly what the user meant, but it is a visible behaviour shift worth one line in the validation doc; sample is too small to
call it a regression.

**Not measured (accepted cost of w2, already in §7):** the non-opening behaviour of the full e10e brief set under the new prefix
(all cached briefs miss). The n1-n4 same-text comparison above is the only $0 evidence and shows no change in named slots.

## Summary of findings

| id | sev | where | one line |
| --- | --- | --- | --- |
| M1 | Medium | `brief.ts:136` | whole-room "yenile" wording undefined for doors/windows; owner decides, add texts to next probe |
| M2 | Medium | `brief.ts:136`, `slots.ts:197-205` | "add a window" can only replace an existing window's product; UX note |
| L1 | Low | `brief.ts:132,136` | two senses of "existing" |
| L2 | Low | `opening-probe.live.ts:146` | gate tallied outside the script |
| L3 | Low | `opening-probe.live.ts:37-38` | worst-call estimate tight, comment says 4k input |
| L4 | Low | `opening-probe.live.ts:89-125`, `vitest-config.spec.ts:12` | no `recordLiveSpend`; file not in `LIVE_FILES` |
| L5 | Low | validation §7 | held-out set limits (verbs, negation, renovation, control, rooms, modes) |
| L6 | Low | validation §7 | opening-only requests give near-empty plans |
