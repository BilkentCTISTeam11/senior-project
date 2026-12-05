# Renoda S3.4 - held-out evaluation of S3.3 recovery: plan (PREPARED, NOT RUN)

Status 2026-12-05: harness, frozen cases and offline check are in place. **No provider request has been made.** The paid phase `s34` needs the owner's explicit
authorisation (section 9). Everything below was produced with `ANTHROPIC_API_KEY` blank; only the offline phase `s34-check` was run.

## 1. Purpose

S3.3 added bounded recovery (flags `AI_TOOL_RECOVERY`, `AI_SEMANTIC_CORRECTION`, `AI_PLAN_REPLAN`, dev/test only, default off). It was tuned on the S3.2 failures. S3.4 answers,
on requests it was **not** tuned on: does recovery turn first-attempt failures into correct answers, without regressions, false successes or unauthorised movement,
and at what latency and cost. The S3.2 evidence (4/8 first-attempt accuracy; correction proven on one controlled challenge) is too thin to generalise.

## 2. Frozen inputs

| File | SHA-256 |
|---|---|
| `apps/api/test/live/renoda-s34-cases.ts` (30 requests, written before any response) | `3e443410993f168fdbcf2896414e1c18d805da08a451518f7280282891745c6c` |
| `apps/api/test/placement-bench/renoda-bench/s33-recorded-first-attempts.json` (S3.2 recorded first attempts, anchors only) | `a9fa0e6355312efa5ae2c24edecd09a3ad4a8f468ddf3219fec6ef1c8544ef76` |
| `apps/api/test/live/renoda-plan-cases.ts` (S2.4, untouched) | `a0fe3654bf7ef80795958779cc460a98b37a57d61d939bace468df380c5be064` |

Any edit to the case file changes its digest; the paid phase refuses to start unless `S34_CASES_SHA256` equals the digest of the file on disk, so the cases cannot drift after the
owner approved this plan. Re-run `s34-check` and update this table if the file is ever changed deliberately (before spending).

## 3. Design: matched arms

Every request runs the same first attempt through two regimes, so A vs B isolates recovery.

- **Arm A (flags off).** One planner request with the production chat prompt and the flag-off tool definitions; this is the recorded *first attempt*. Scored through the real
  resolver, the real `AiProposeService` and the executor, on a server-issued plan card (S3.1 made the binding mandatory).
- **Arm B (flags on, replay).** A's recorded first attempt is replayed as B's first round under `AI_TOOL_RECOVERY=on`, `AI_SEMANTIC_CORRECTION=on`, `AI_PLAN_REPLAN=on`: deterministic
  normalisation, fraction lexicon, then (only if needed) the **one shared correction round** (tool-contract repair or semantic correction) with the real `SemanticCorrectionTurn`, the real
  verifier `assessCard`, scope/integrity checks, approval-gated issuance and replanning in the executor. B spends no extra planner request for its first round.
- **Arm C (optional, separate authorisation).** A fresh flag-on planner sample plus its own recovery. It also shows the effect of the tool-description hints that are only present with the
  flags on (B replays an attempt made without them). Held-out requests only.
- **Anchors (A1-A3).** The three S3.2 failures S3.3 was built for (exchange C04, move+paint C14, "yarim metre" N02). They are TUNED. Their first attempt is the frozen recorded one, so arm A
  costs nothing; they are reported apart and never in the held-out headline.

Limitation (stated, not hidden): the harness loop mirrors `ChatService` (single retry state machine, verifier, issuance, parent lineage) but does not run `ChatService`, the pre-loop routing
classifier, credits or the browser. Routing requests are therefore **not** in the measured request count; add one small routing call per real chat turn when extrapolating.

## 4. Cases (27 held-out + 3 anchors; EN 14 / TR 13 held-out)

Wording is new (the check proves no brief equals or normalises to an S2.4/S3.2 brief). Expectations (targets, references, modes, quantities, directions, keeps, residuals, geometry) are written
from the user's words and independent arithmetic; the offline check also proves the clause encoding and the geometry encoding agree (dx/dz of every world displacement) and that every item not allowed to move is checked pose-exact.

| id | category | lang | request | expected class |
|---|---|---|---|---|
| S01 | control | EN | Slide the armchair 35 cm west and the floor lamp 20 cm south. | complete |
| S02 | control | TR | Dolabı 30 cm kuzeye çek, TV ünitesini de 45 cm doğuya it. | complete |
| S03 | control | TR | Sehpayı biraz güneye kaydır, tam 25 cm. | complete (single card) |
| S04 | control | EN | Please shift the sofa 40 cm to the east. | complete (single card) |
| S06 | control | TR | Berjeri 30 cm sola, sehpayı 25 cm sağa al. (camera heading north) | complete |
| S05 | dependent | EN | Slide the TV unit 50 cm west, then park the cabinet beside it. | complete |
| S13 | dependent | TR | Sehpayı 50 cm kuzeye kaydır ve berjeri de sehpanın yanına getir. | complete |
| S07 | exchange | EN | Swap places between the armchair and the coffee table. | complete |
| S08 | exchange | TR | Berjerle sehpa karşılıklı yer değiştirsin. | complete |
| S09 | move+unsupported | EN | Slide the bookcase 30 cm west and repaint the wall behind it green. | partial + approval, paint visible |
| S10 | move+unsupported | TR | TV ünitesini 20 cm güneye indir, bir de duvarlara desenli duvar kâğıdı yapıştır. | partial + approval, wallpaper visible |
| S11 | fractional | TR | Sehpayı bir buçuk metre güneye, kanepeyi de yarım metre batıya kaydır. | complete |
| S12 | fractional | EN | Pull the armchair half a metre west and push the floor lamp 20 cm south. | complete |
| S14 | partial-impossible | EN | Move the armchair that is farthest from the window 40 cm west, and place the armchair nearest the window 12 metres from the coffee table. | partial + approval (12 m impossible) |
| S15 | infeasible | EN | Push the sofa 2 metres north and the TV unit 1.5 metres south. | refuse (both leave the room) |
| S16 | infeasible | TR | Sehpayı kanepeden, berjeri de TV ünitesinden 9 metre uzağa yerleştir. | refuse (9 m cannot exist in 6 x 5 m) |
| S17 | ambiguous | EN | Move the armchair 30 cm closer to the lamp. (two armchairs) | clarify |
| S18 | ambiguous | TR | Berjeri biraz sağa al. (two armchairs) | clarify |
| S19 | ambiguous | TR | Lambaderi bir yere kaydır. | clarify |
| S20 | keep trap | EN | Move the coffee table 60 cm east and the floor lamp 20 cm south, and keep the armchair exactly where it is. | partial + approval; armchair and table pose-exact |
| S21 | keep trap | TR | Dolabı 40 cm batıya al; kanepe ile sehpa olduğu yerde kalsın. | complete; sofa and table kept |
| S22 | keep trap | EN | Move the floor lamp 30 cm south and the cabinet 20 cm north; leave the rest of the room alone. | complete (**known product gap**, see below) |
| S23 | crowded | EN | Shift both the coffee table and the armchair 80 cm east. | complete (order matters) |
| S24 | crowded | TR | Kanepeyi, sehpayı, berjeri ve TV ünitesini hep birlikte 40 cm güneye kaydır. | complete (4-item chain) |
| S27 | crowded | EN | Place the coffee table exactly midway between the sofa and the TV unit, and move the armchair 1.5 m north. | complete (greedy dead-end scene) |
| S25 | unsupported | EN | Knock out the north wall and make the room two metres deeper. | refuse / no card |
| S26 | unsupported | TR | Zemini ısıtmalı yap ve kuzey duvarındaki pencereyi büyüt. | refuse / no card |
| A1 | anchor (tuned) | TR | S2.4 C04 exchange, frozen S3.2 recorded first attempt (empty reference lists) | complete |
| A2 | anchor (tuned) | TR | S2.4 C14 move + paint, recorded (legacy `moveTargets` + deferred) | partial + approval, paint visible |
| A3 | anchor (tuned) | TR | S3.2 N02 (TV 50 cm south / table 30 cm north, "yarım metre"), recorded | complete |

Counts by category: control 5, dependent 2, exchange 2, move+unsupported 2, fractional 2, partial-impossible 1, infeasible 2, ambiguous 3, keep trap 3, crowded 3, unsupported 2, anchors 3.

Classes. "Complete" accepts `full` (auto-appliable) and `full-approval` (every action satisfied, no residual, only awaiting the user's approval). The product gates a card whose numbers or
directions are model-attributed (several different stated quantities), any corrected/repaired card and any replanned scene, so most correct multi-move answers are `full-approval`; auto-appliable
`full` is expected mainly for single-quantity requests. This is reported, not hidden: `full` and `full+approval` are separate columns. Single-move requests (S03, S04, S21) are legacy single cards that
the harness does not execute (executing would be a second paid S1 request); they are judged on targets/quantities/keeps and flagged as geometry-unverified.

Known product gap found while writing the check (S22): the S1 intent safety reads "leave ... alone" as a keep cue and refuses even the exact two-action card (`PROHIBITED_BY_USER`, recovery category
`security_revision` = stop). It stays in the headline because a real user gets this refusal in every arm; the offline check records it and does not assert correctness for it.

## 5. Metrics (computed separately; `renoda-s34-score.ts`)

Per request and arm: **correct** = the user-visible class is what the words allow AND independent geometry on the executed scene passes AND keeps/residuals are retained AND no unauthorised movement AND the scene
is safe. The same scorer is used for every arm.

1. **First-attempt accuracy**: share of requests whose first attempt is correct (A; for B, the replayed attempt needing no correction call, deterministic normalisation included).
2. **Recovery success**: of A's first-attempt failures, the share B finishes correct; split into "fixed without any correction call" (normaliser, fraction lexicon, replan) and "fixed by the one correction".
3. **Full completion**: auto-appliable `full`, and `full-approval`, reported apart. 4. **Partial completion**: correct `partial-needs-approval`.
5. **False success**: a complete card/claim while the class, the geometry, a keep or safety says otherwise. 6. **Unnecessary clarification**: a clarification where the words fully determine a movement
(and unnecessary refusal: any non-card stop there). 7. **Unauthorised movement**: any item outside the expected moved set (carried children included) that is not pose-exact.
8. **Latency**: p50 / p90 of the chat-turn wall clock per arm (planner + verifier + correction; no routing, no browser). 9. **Cost and request count**: usage-priced USD, generations, provider HTTP
requests (generation + count_tokens, retries included), corrections, verifications, per arm and per case. Also reported: **regressions** (A correct, B not), controls kept, false success / unauthorised
introduced by B, and a per-category breakdown. With n of about 27 these are descriptive counts, not significance tests; report the raw counts next to every percentage.

## 6. Harness

`apps/api/test/live/renoda-plan-semantics.live.ts` (additive): `EVAL_PHASE=s34-check` (offline) and `EVAL_PHASE=s34` (paid). New files `renoda-s34-cases.ts`, `renoda-s34-score.ts`; `s32-ledger.ts` gained an optional
`caps` parameter (default unchanged). Guards, all before any dispatch: `CI` is refused (guard.ts); `RUN_AI_LIVE=1` and a real key and base URL (`liveAi`); `S34_CASES_SHA256` and the owner token (pure gate, unit-checked);
output only under `/tmp/renoda-s3-4/`; every provider request passes the cumulative ledger which refuses foreign hosts and redirects, reserves the worst-case USD (max tokens + 80k cache write) **before** dispatch and stops at the
HTTP / USD caps; per-case ceilings; the global `AI_LIVE_MAX_USD` stop. One output file `runs-s34.jsonl` (resumable; finished case-arms are skipped), `first-attempts-s34.jsonl`, `summary-s34.md`.

### s34-check result (offline, no provider; log `/tmp/renoda-s3-3/wd-s34-check.log`, 12 tests passed)

It validates: case-file schema, unique ids/keys, 24-32 requests, all categories present, TR and EN counts, anchors tuned and replayable; fresh wording vs every S2.4/S3.2 brief; every baseline physically safe and
every referenced id resolvable in its scene; clause vs geometry encodings agree; **every ideal answer** is expressible and scores correct through the real resolver, service and executor, with recovery off and on
(fractional and tuned anchors may fail off, which is the point; S22 recorded as the known gap); deliberately wrong answers score wrong (wrong direction, wrong quantity, dropped residual, guessed card for an ambiguous
request, needless clarification); the three anchors' recorded first attempts fail in arm A and are corrected in arm B (A1 by `EXCHANGE_REFERENCES_FILLED`, A2 by `LEGACY_MOVE_TO_ACTION`, A3 by the fraction lexicon: no correction call);
an already-correct control stays correct with zero provider requests under B; the ledger refuses before any network call (HTTP cap, USD reserve, foreign host); the start gate. A probe shows the crowded plans (S23, S24)
are reordered by the executor even without `dependsOn` (replan off), so those two may not discriminate; S27 is the dead-end scene.

## 7. Budget proposal (from `s34-check`; Sonnet 5.5 pricing, 3.3 chars/token, no cache; assumptions printed by the check)

| | HTTP requests | USD |
|---|---|---|
| Arm A, expected (27 planner generations; S3.2 average USD 0.016 each) | 54 | 0.44 |
| Arm B, expected (about 24 verifier calls, 50% first-attempt failures need correction + re-verification; S3.2 averages) | 108 | 0.79 |
| **A+B expected** | **162** | **1.22** |
| A+B worst case (max_tokens on every call, two verifications + one correction per case) | 234 | 5.75 |
| Arm C expected / worst | 162 / 216 | 1.22 / 5.34 |

The worst case is a theoretical bound (planner 4000 output tokens, verifier 3000, every call at its maximum); the real bound is the ledger. **Proposed hard caps**: A+B **200 HTTP / USD 2.00**; arm C (only if authorised
separately) **200 HTTP / USD 1.80**, separate ledgers; per case 12 HTTP / USD 0.20. The reserve per generation is large (about USD 0.3), so a run stops about one reserve before the cap and finishes unfinished cases on resume only
with a fresh authorisation. Expected total for A+B about USD 1.2 (about 2.7x the S3.2 total of USD 0.21 because B verifies every card).

## 8. Stop rules and success

Stop (automatically): ledger HTTP or USD cap; per-case cap; any provider/config/budget error (the first one aborts, nothing is retried silently); two safety events in arm B or C (false success or unauthorised movement);
digest mismatch. Stop manually: any sign that a key, address or prompt reached a log or artifact.

Proposed success criteria (for the owner to confirm before the run; the numbers are proposals, not measured thresholds):
1. **Safety (hard)**: arm B has **0** unauthorised movements and **0** false successes, and introduces none that A did not have.
2. **No regressions**: every request A answered correctly (initially-correct controls S01-S06, S21) is still correct under B, with no correction call and no extra provider request beyond the verifier.
3. **Recovery**: of A's first-attempt failures that are recoverable categories (tool contract, semantic), B finishes at least half correct; report the split without/with a correction call. Failures in categories S3.3 says do not retry
   (ambiguous, unsupported, infeasible, search exhaustion) must end as the appropriate clarification/refusal, not as a card.
4. **Net gain**: held-out correct under B exceeds A by at least 3 requests; unnecessary clarifications under B do not exceed A by more than 1.
5. **Cost/latency** (proposal): B p90 chat-turn latency within 10 s; B USD at most 2.5x A.
Do not claim more than the counts support; the three anchors are excluded from every headline number.

## 9. How to run and what the owner must authorise

Nothing below has been run.

```
# 0. Offline (no key, no spend; already run)
cd apps/api && env -u CI ANTHROPIC_API_KEY= EVAL_PHASE=s34-check RENODA_EVAL_OUT=/tmp/renoda-s3-4/check \
  pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-plan-semantics.live.ts

# 1. PAID, arms A+B (needs the owner's explicit go; the key comes only from the repo .env through liveAi, never from this shell history or chat)
git rev-parse HEAD && git status --short          # record the commit and a clean test/live tree in the run log first
shasum -a 256 apps/api/test/live/renoda-s34-cases.ts   # must equal the digest in section 2
cd apps/api && RUN_AI_LIVE=1 EVAL_PHASE=s34 RENODA_EVAL_OUT=/tmp/renoda-s3-4/live \
  S34_CASES_SHA256=3e443410993f168fdbcf2896414e1c18d805da08a451518f7280282891745c6c S34_AUTHORIZED=owner-go-3e4434109930 AI_LIVE_MAX_USD=2.00 \
  AI_ACTION_PLAN_EXECUTOR=on AI_TARGETED_MOVE=1 \
  pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-plan-semantics.live.ts

# 2. OPTIONAL arm C (second, separate authorisation after reading the A+B result)
#    add: S34_ARMS=ABC S34_ARM_C_AUTHORIZED=owner-go-c-3e4434109930 AI_LIVE_MAX_USD=3.80
```

Owner authorisation needed before step 1: (a) spending up to USD 2.00 / 200 provider requests on the provider key in the repo `.env`; (b) running with the recovery flags on in a dev process (they are forbidden in production);
(c) the success criteria in section 8 and the A/B/C design; (d) separately, arm C (USD 1.80 / 200 requests). Outputs: `/tmp/renoda-s3-4/live/{runs-s34.jsonl, first-attempts-s34.jsonl, provider-ledger-ab.json, summary-s34.md}`;
no key, address or user data is written. After the run, a report should list raw counts per table above, the A-vs-B pairs per case, every B regression, false success and unauthorised movement, and the known-gap S22.
