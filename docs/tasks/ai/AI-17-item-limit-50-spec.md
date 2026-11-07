# AI-17: AI proposal item ceiling 50

Status: implemented 2026-11-03 (rev 2 + AI-17b rev 2): d91e5388, f080463a, 35be530b, 43bbaee6, 918969b1, d9e91f2c, e90f091c.
Validation: `AI-17-validation.md`.
Owner decision (2026-11-03): "ürün sınırını arttır. 15 çok az. Zaten o sınırı gerek duyarsa aşacak. Ondan dolayı fazla
olmasında fayda var. Sınırı 50 yap." A proposal may add up to 50 new items. 50 is a ceiling, not a target: the model plans
only what the room and the brief need.

## 1. Where "15" comes from (verified 2026-11-03)

| Source | Value | Effect |
|---|---|---|
| Eval harness `test/live/eval/run-cell.ts:29` `MAX_NEW_ITEMS` | 15 | Every eval/validation run (AI-07 … AI-16, incl. h4) plans with 15. AI-14/15/16 validation reports h4 slots trimmed as `QUOTA_ITEMS` "at maxNewItems 15"; AI-16 open issue 4 left "15 vs 18-20" to the owner. This is the 15 the owner saw. |
| `origin/main` `bootstrap/plans.ts:40` free plan default | 15 | Live free plan today (unless the live `.env` overrides). This branch's migration `20261030120000_free_plan_limits` sets `placement_quota = 100` (owner decision, commit `1f1c9c7b`, not on main yet). |
| Local root `.env` `PLAN_FREE_USER_PLACEMENTS=15` | 15 | Dev DB `keyif` has `user_free.placement_quota = 15`. Not the phone stack. |
| Phone stack (API :3710, DB `keyif_ai_phone`, env read via `ps`, read-only transaction) | 100 / 200 | `user_free` 100, premium 200. **Not** limiting at 15. |

Phone evidence (latest receipt, 2026-11-02 16:33, user_free, FULL_ROOM, h4-like open-plan brief): 21 slots → 17 placed
items, 7 kitchen slots `NO_MATCH/CATEGORY_EMPTY`, 1 slot (`ayakkabilik-portmanto`) `TOO_MANY_SLOTS` (the 20-slot cap),
no `QUOTA_ITEMS`. Calls: brief 1307 in / 1397 out 5.9 s; selection 5554 / 2349 10.0 s; relations 2619 / 2986 **25.0 s**;
total 40.9 s, $0.0056 (cold cache). Snapshot 17.6 KB.

Today's effective chain in production (branch): the model is told `maxNewItems` = plan remaining (100 or 200), the code
then trims to `MAX_BRIEF_ITEMS` 30 (`slots.ts:10,289`) and `MAX_BRIEF_SLOTS` 20. So the brief prompt and the code
disagree; this spec makes them one number.

## 2. Every limit between a brief and 50 new items

| # | Limit | Where | Today | Stops 50? | Change |
|---|---|---|---|---|---|
| L1 | Plan `placementQuota` (business rule; also limits manual placement: `PUT /designs` `design.place`, web `usePlaceProduct`, `CatalogSheet`) | `entitlements.service.ts:105,134`, `propose.service.ts:95-96`, `finalChecks` | free 100, premium 200 (branch + phone); **main/live free 15** | Only on live main until this branch's migration deploys | **None.** No plan change needed: 100/200 ≥ 50. The AI ceiling is combined with it by `min`. See D1. |
| L2 | `MAX_BRIEF_ITEMS` item budget of `planSlots` (`QUOTA_ITEMS`) | `slots.ts:10,289` | 30 | **Yes** | Replace with `AI_MAX_NEW_ITEMS = 50` |
| L3 | "30-item cap" in the reservation check | `propose.service.ts:103` | `min(maxNewItems, 30)` | No (only feeds `moved + newItems > 64`, and `moved` is 0 outside PLACE_ONLY) | Use the same constant; 0 + 50 ≤ 64 |
| L4 | `TOO_MANY_ITEMS` 64 / relations parser `max: 64` / `RelationsOutput.max(64)` | `propose.service.ts:104`, `relations.ts:33`, `pipeline.ts:1005` | 64 | No (50 + pinned ≤ 64 since pinned count is subtracted from the item budget) | None |
| L5 | `MAX_BRIEF_SLOTS` (`TOO_MANY_SLOTS`) | `slots.ts:15` | 20 | **Effectively yes**: 20 slots average ~1.5 items/slot ≈ 25-30 items; the phone run already hit it | 20 → 30 (D2) |
| L6 | `MAX_EXPANDED_SLOTS` (after door/window expansion) | `slots.ts:16` | 40 | Only with L5 raised (30 + 2×6 openings) | 40 → 50 if D2 |
| L7 | Slot `count` 1..8 (schema literal, merge clamp) | `brief.ts:12`, `slots.ts:231` | 8 | No | None |
| L8 | Room capacity guide (`capacity.floorItems` = usable m² / 2.5, sent to the brief) and density cap 0.65 (`ROOM_FULL`) | `capacity.ts:86,102`, `density.ts:19` | room-sized | No; these are what keeps "ceiling, not target" honest in small rooms | None |
| L9 | Token caps | `ai.types.ts:7` (`relations` 6144), `pipeline.ts:847` (selection 4096/6144), `pipeline.ts:1012` (relations 4096/6144) | see left | **Yes (relations)**. Relations output scales with the A5 item count: eval fit ≈ 150 output tokens/item, phone ≈ 270/item. 50 items ≈ 7.5k-13.5k tokens > 6144 cap → `RETRIES_EXHAUSTED` | Scale relations `maxTokens` with the item count (§3.3); selection only if D2 |
| L10 | Haiku structured-output limits (16 union params, ≤10 optional props, no `maxItems/minimum/maximum`) | memory of 2026-10-29 measurements | n/a | No. They limit schema shape, not array length; no schema changes here | None |
| L11 | Candidate phase (`candidatePhaseMs` 5 s, concurrency 4, per slot, not per item) | `pipeline.ts:141,762`, `stage-runner.ts:44` | eval median 51 ms | No (scales with slots; 30 slots ≈ +50%) | None |
| L12 | Solver | `scene-engine/layout/solve.ts:946` (256 items), shared `LAYOUT_LIMITS` budget, perf test 64 items < 15 s | bounded | No; time is bounded by the budget. E10e p95 0.85 s at 15 items | None (watch `SEARCH_LIMIT` unplaced in validation) |
| L13 | Propose deadline 60 s (+2 s grace), `stageMinMs` 10 s, `repairMinMs` 20 s | `stage-runner.ts:44` | 60 s | **Yes** at the top end (§4) | 60 → 80 s (D3) |
| L14 | Client timeout 90 s / busy max 120 s (web store, also the mobile WebView) | `apps/web/src/editor/ai/ai.store.ts:54,58` | 90 s | With D3 | 90 → 98 s |
| L15 | Cloudflare Tunnel in front of live (`infra/docker-compose.tunnel.yml`): origin response timeout ~100 s (HTTP 524) | infra | ~100 s | Hard ceiling for the whole request | Do not exceed: deadline 80 + grace 2 + solve (≤ 15 s worst) + finalize < 100 s |
| L16 | Per-proposal cost cap `PROPOSE_COST_CAP_MICRO_USD` 20,000 (= monthly-budget reservation and eval `PER_CELL_RESERVE_USD`) | `stage-runner.ts:44-46`, `propose.service.ts:129`, `eval/spend.ts:6` | $0.02 | **Yes for the relations truncation retry at ~50 items** (§3.4) | $0.02 → $0.03 (D4) |
| L17 | Snapshot size `MAX_SNAPSHOT_BYTES` 240 KB | `propose.service.ts:23` | ~1 KB/item | No (50 new + existing ≈ 60-110 KB) | None |
| L18 | Save validation (`PUT /designs`: `design.place` + product rules → `PLACEMENT_BLOCKED`/quota) | designs service, `finalChecks` in pipeline | plan quota | No while L1 ≥ existing + 50; otherwise the item budget already uses plan remaining | None |
| L19 | Web/mobile review UI | `AiReview.tsx` (rows per slot, item ids within a slot; unmet ≤5, notes ≤4, warnings ≤3) | slot-bounded | No (list length follows slots, not items; the sheet scrolls) | i18n text only (§3.6) |
| L20 | Notes call (`NOTES_MIN_MS` 6 s, best effort) | `stage-runner.ts:40-41` | | Skipped more often near the deadline; never fails a proposal | None |

## 3. Changes

### 3.1 One AI ceiling, combined with the plan (D1)
- New `export const AI_MAX_NEW_ITEMS = 50` in `apps/api/src/ai/propose/slots.ts` (replaces `MAX_BRIEF_ITEMS`; keep a
  deprecated alias only if a test imports it).
- `propose.service.ts`: `const planLeft = limit === null ? null : Math.max(0, limit - working.items.length);`
  `const maxNewItems = planLeft === null ? AI_MAX_NEW_ITEMS : Math.min(planLeft, AI_MAX_NEW_ITEMS);`
  `PipelineInput.maxNewItems` becomes a `number` (never null from the service; keep `number | null` in the type for
  the eval/fixtures if simpler). The model now sees the real ceiling (≤ 50), not 100/200.
- `newItems` (L3): `dto.mode === 'PLACE_ONLY' ? pinnedIds.length : maxNewItems` (no separate 30).
- `planSlots`: `itemBudget = Math.min(AI_MAX_NEW_ITEMS, input.maxNewItems ?? AI_MAX_NEW_ITEMS)` (unchanged logic).
- The plan quota stays the business rule for saving and manual placement; the AI never raises it.

### 3.2 Brief prompt: ceiling, not target
`briefPrefix()` line `brief.ts:176` becomes:
`- "maxNewItems" is an upper limit, not a goal: plan only what this room and the user's wishes need; most rooms need far fewer. Keep "slots" to what the price band can fund (when there is one); fewer, better choices beat a long list. Never exceed maxNewItems object items in total.`
This changes the cached prefix (prompt cache cold once; eval brief cache keys change, see §5). Snapshot in
`stages/__snapshots__` updated. No other prompt changes.

### 3.3 Relations tokens scale with the item count
- `AI_TOKEN_CAPS.relations` 6144 → 16384 (verify the model's max output ≥ 16384 in the claude-api reference before
  coding; Haiku-class models allow far more).
- `pipeline.ts:1012`: `n = a5Instances.length`;
  `firstMaxTokens = clamp(4096, 1024 + 256·n, 12288)`, `retryMaxTokens = clamp(6144, ⌈1.5·first⌉, 16384)`,
  `typicalInputTokens = clamp(3200, 1600 + 120·n, 8000)`. For n ≤ 12 the values equal today's (4096/6144/3200), so
  small and medium proposals are byte-identical requests.
- Repair (`RepairOutput.max(12)`, 2048/3072) unchanged.
- If D2 (30 slots): selection `firstMaxTokens` 4096 → `clamp(4096, 1024 + 160·slots, 6144)`, retry and
  `AI_TOKEN_CAPS.selection` 6144 → 8192, `typicalInputTokens` 5600 → `clamp(5600, 300·slots, 9000)`.

### 3.4 Cost cap (D4)
Worst case at 50 A5 items, cold cache: brief ≈ 1.8k µUSD, selection ≈ 1.8-2.7k, relations first call truncated at
12288 ≈ 0.6k + 6.1k, then the runner checks `spent (~11k) + worstCase(8000·1.5 in, 16384 out) (~9.4k) ≈ 20.4k` > 20k,
so the retry would fail as `COST_CAP` instead of running. Raise `costCapMicroUsd` 20,000 → 30,000. Side effects:
the user monthly-budget reservation per proposal rises to $0.03 (free cap $0.50: still 16 reservations > 10 allowance;
premium $2.00 vs 30/day attempts: unchanged in practice); the eval reserves $0.03 per cell.

### 3.5 Deadline (D3)
`deadlineMs` 60,000 → 80,000; web `CLIENT_TIMEOUT_MS` 90,000 → 98,000 (comment: Cloudflare 100 s);
`BUSY_MAX_MS` unchanged. `stageMinMs`, `repairMinMs`, notes limits unchanged. Lease TTL 120 s with renewal: unchanged.

### 3.6 Text
- `tr.json`/`en.json` `QUOTA_ITEMS`: "Plan ürün sınırı nedeniyle çıkarıldı" → "Ürün sınırı nedeniyle çıkarıldı" /
  "Left out because of the item limit" (the AI ceiling, not only the plan, can cause it now).
- Mobile has no own strings for this (WebView).

### 3.7 Eval harness
- `run-cell.ts`: `MAX_NEW_ITEMS = Number(process.env.AI_EVAL_MAX_NEW_ITEMS ?? AI_MAX_NEW_ITEMS)` (default 50; set 15 to
  reproduce/replay pre-AI-17 captures, whose `keyParts.maxNewItems` is 15). `density-sim.ts` and
  `opening-probe.live.ts` import it unchanged. `ai-propose.live.ts` and the contract fixture keep 15 (they test
  behaviour, not the ceiling) unless a test needs 50.

## 4. Cost and time estimate (15 vs 50)

Basis: 4,088 eval cells (`test/live/eval/out/*/cells.jsonl`, relations success rows) and the phone ledger above.
Relations ≈ 3.1 s + 0.64 s/item (eval) and $0.00033 + $0.000083/item; phone throughput was about half the eval's
(120 vs ~235 output tok/s). Brief and selection scale with slots (capped), not items.

| | ~15 items (today, eval h4 class) | ~30 items (20 slots, likely common big room) | 50 items (top end, 30 slots) |
|---|---|---|---|
| Cost / proposal | $0.003 cached … $0.0056 cold (phone, 17 items) | ≈ $0.005-0.008 | ≈ $0.008-0.012 typical; ≤ $0.03 cap |
| Relations stage | 6-14 s (eval median-p95), 25 s (phone) | 22-45 s | 35 s (eval rate) … 60-110 s (phone rate) |
| Whole proposal | 15-41 s | 30-60 s | 50-80 s; on a slow-provider day the relations call alone can exceed the deadline → `WALL_TIME` |

Most rooms will not reach 50: capacity (usable m² / 2.5 floor items), the density cap and the brief's own restraint
stay. A 25 m² salon holds ~10 floor items; 50 needs a large open-plan room with many lamps/accessories.

**Risk:** the single relations call is the bottleneck. If the validation probe (§6) shows relations > 45 s or a
`WALL_TIME`/truncation at the top end, follow up with AI-17b: split A5 into two parallel calls by zone/group when
n > 20 (each gets the full alias list for references, places only its own items). Not part of this change.

## 5. Tests

- `slots.spec.ts`: item budget 50 (51 object items → one `QUOTA_ITEMS`); null plan → 50; plan remaining 12 → 12; slot
  cap 30 / expanded 50 if D2 (31st slot → `TOO_MANY_SLOTS`).
- `propose.service.spec.ts`: `maxNewItems` passed to the pipeline = `min(plan remaining, 50)`, plan null → 50, plan
  remaining 0 still refused by `design.place`; PLACE_ONLY `TOO_MANY_ITEMS` unchanged.
- `pipeline.spec.ts`/`stages.spec.ts`: relations `maxTokens` 4096 for n ≤ 12, 12288/16384 for n = 50; retry stays
  ≤ `AI_TOKEN_CAPS.relations`; `ai.client` refuses above the cap (existing test, new value).
- `deadline.spec.ts`/stage-runner: default deadline 80 s; cost cap 30,000 with the 50-item worst case allowing the retry.
- Brief prefix snapshot updated (one rule line).
- Web: `ai.store` timeout constant test; i18n key text.
- `pnpm --filter api test`, `typecheck`, web unit tests, API e2e on `keyif_ai_e2e` (AI propose suite only, fake provider).

## 6. Validation

1. **$0 replay**: re-plan every captured brief of the `e10e-*`/`ai14-*`/`ai16-*` runs with `planSlots(maxNewItems 50)`
   (density-sim style, captured brief, no provider): count slots/items that were `QUOTA_ITEMS`/`TOO_MANY_SLOTS` at 15/20
   and now survive; distribution of planned items per cell. Captured briefs were produced under "maxNewItems 15", so
   this is a lower bound for what the model would plan with 50.
2. **$0 layout replay** (`layout-replay.ts`) on the e9c0/e10e corpus: no regression (layout code unchanged; sanity only).
3. **One live h4 run** (`AI_EVAL_MAX_NEW_ITEMS=50`, new prefix, cold brief): expected spend $0.005-0.008. Note: the
   harness reserves the per-proposal cap before a cell, so with D4 the run cap must be **$0.03** (actual spend stays
   ≈ $0.01 or less); with D4 rejected, $0.02 as before. Record: planned slots/items, `QUOTA_ITEMS`/`TOO_MANY_SLOTS`,
   per-stage tokens and ms, relations `maxTokens` used, latency, placed/unplaced, quality gates.
4. Optional (owner OK needed, ≤ $0.02): one "big room, everything" probe to see the top end (relations time at 35-50
   items). Without it the 50-item end stays an estimate.
5. Phone check on the running stack (:3710) only after the owner restarts it with the new build; this spec does not
   restart it or write to `keyif_ai_phone`.

## 7. Decision points for the owner

- **D1 (recommended, no plan change):** AI ceiling 50 as its own constant, combined as `min(plan remaining, 50)`. The
  plan quota (free 100 / premium 200 on this branch) is untouched and still limits manual placement and saving.
  **Live note:** main/live free plan is 15 today; it becomes 100 only when this branch's migration deploys (already
  decided 2026-10-30). Until then a live free user gets at most 15 regardless of AI-17.
- **D2:** slot cap 20 → 30 (and expanded 40 → 50). Without it, 50 is practically unreachable (~25-30 items); with it,
  selection costs ~+50% at the top end. Recommended: yes.
- **D3:** deadline 60 → 80 s, client 90 → 98 s (bounded by Cloudflare's 100 s). Recommended: yes; otherwise large
  proposals fail with `WALL_TIME`.
- **D4:** per-proposal cost cap $0.02 → $0.03 (also the monthly reservation and the eval per-cell reserve).
  Recommended: yes; typical cost stays ~$0.01.
- **D5:** the h4 live validation needs a $0.03 run cap under D4 (spend ≈ $0.01); optional big-room probe ≤ $0.02.
- Local dev `.env` still has `PLAN_FREE_USER_PLACEMENTS=15` (dev DB `keyif`); `.env.example` and the production
  example say 100. Updating the local `.env` is housekeeping, not part of the commit.

## Rev 2: architect review resolution (2026-11-03) — overrides the sections above

Verdict: approve with required changes. Adopted D1–D5 plus:
1. SDK per-request timeout follows the caller's `timeoutMs` (ai.client.ts:36,107,222); 30 s only as default. Test: 45 s
   call inside an 80 s deadline is not cut. Check SDK non-streaming guards for large max_tokens.
2. Solve reserve (~8 s): relations starts only with `left ≥ stageMinMs + solveReserveMs` and gets `left − solveReserveMs`;
   pair-retarget solve skipped when less than the reserve is left.
3. AI-17b in scope as its own commit: n > 20 → parallel relations chunks ≤ 20 grouped by zone/slot, pairs (seat–TV,
   table–chairs, bed–nightstands) kept together; each chunk sees all aliases, places only its own items; runner: one
   up-front cost reservation for all chunks, chunk group = one stage for maxCalls, truncation retry per chunk at most once,
   a failed chunk → bare items via translate default while usable share ≥ a5MinUsableShare, observe sums chunks, eval
   captures each chunk. Relations token scaling then unnecessary (chunks stay ≤ 6144). Short spec section + architect
   pass on the runner changes before implementing.
4. Keep D3 (80 s, web 98 s) and D4 ($0.03) with a code comment: 80 + grace 2 + solve reserve < 100 s Cloudflare;
   pre-pipeline time counts against the deadline.
5. Selection: firstMaxTokens clamp(4096, 1024+170·slots, 6144), retry 8192, AI_TOKEN_CAPS.selection 8192,
   typicalInputTokens clamp(5600, 1000+400·slots, 13000).
6. Notes: item slice 40 → 64, typicalInputTokens scales with items.
7. Validation: mandatory big-room "everything" probe (≤ $0.03, cold) besides h4; record per-chunk relations time,
   WALL_TIME/AI_TIMEOUT, repair skips, non-floor item counts at 15 vs 50 (no accessory padding); gate: 50-item proposal
   < 85 s server time; run caps account for the $0.03 per-cell reserve.
8. Spec text: L21 SDK 30 s, L22 notes slice, L8 capacity limits floor items only, L14 mobile propose uses WebView fetch,
   h4 baseline not comparable with AI-16, null-limit `newItems` fix.
Commit order: (1) SDK timeout + solve reserve, (2) limits/prompt/i18n/eval env, (3) selection tokens, notes slice, cost
cap, deadline/client timeout, (4) AI-17b chunks, (5) validation docs. Phone check after the API on :3710 reloads.

## AI-17b: relations chunks (design for Rev 2 item 3; implemented in 43bbaee6, 918969b1, d9e91f2c, e90f091c)

Status: design draft 2026-11-03, after commits d91e5388 (SDK timeout, solve reserve), f080463a (limits 50/30/50, prompt,
i18n, eval env), 35be530b (selection tokens, notes 64, cap $0.03, deadline 80 s / client 98 s). Relations tokens stay at
4096/6144 (§3.3 is dropped): every chunk is ≤ 20 items.

### B1. When and how many
- `n` = A5 instances (`a5Instances.length`). `n ≤ CHUNK_MAX_ITEMS` (20): today's single call, byte-identical request (same
  prefix, message, tokens, parser). `n > 20`: `k = min(4, ceil(n / 20))` chunks (50 → 3, the 64-item PLACE_ONLY ceiling → 4),
  target size `ceil(n / k)` (50 → 17/17/16), hard maximum 20 per chunk.
- Grouping is pure, deterministic code over the instance list (slot order, then instance), so a replay sees the same chunks.

### B2. Grouping rule (pairs kept together)
1. A slot's instances never split (count ≤ 8).
2. Clusters (new table `RELATION_CLUSTERS`, category → cluster, not the vocabulary parents: `sehpa` is under `masalar` but
   belongs with the seats):
   - living: kanepe, moduler-kanepe, koltuk, berjer, puf, armut-koltuk, set, sehpa, yan-sehpa, tv-unitesi
   - dining: yemek-masasi, sandalye, tabure (only when a yemek-masasi or bar is planned; else unclustered)
   - sleeping: yatak, yatak-basligi, komodin, gardirop, sifonyer, makyaj-masasi
   - work: calisma-masasi, calisma-koltugu, kitaplik (kitaplik only when a calisma-masasi is planned)
   - kitchen: the beyaz-esya categories
   - hali joins the first present of living → dining → sleeping (it goes `under` their items).
3. Pairs that must share a chunk even when their cluster is split: every seat with every tv-unitesi (AI-16 seat-TV rule);
   yemek-masasi with all sandalye; yatak with komodin and yatak-basligi; calisma-masasi with calisma-koltugu; hali with the
   items of the group it lies under. A cluster > target is split only at slot boundaries outside these pairs.
4. Packing: clusters largest first into the emptiest chunk (first-fit decreasing); then the unclustered slots (lighting,
   decor, storage, electronics, ...) in slot order into the emptiest chunk. An `onSurface`/`above` host is not needed in the
   same chunk (see B3), so satellites need no host rule.

### B3. Prompt per chunk
- Same `relationsPrefix` (unchanged, so the cached prefix is shared by all chunks and by n ≤ 20 proposals; no hash change).
- Message: today's blocks, but `task: 'arrange-part'`, `items` = the chunk's rows only, plus `others`: the rows of the other
  chunks' items (alias, category, sizeM only; no anchors) and a fixed trusted line `partRule`: "others are placed by another
  request at the same time: you may name their aliases in facing, beside, under, onSurface, above or centeredOn, but never
  return a relation whose item is one of them." Room, zones, fixed, style and the user brief block unchanged.
- Parser per chunk: `relationsParserTolerant` with `items` = chunk aliases (an `others` alias returned as `item` is dropped as
  an unknown item, as today), `refs` = all A5 aliases + fixed, `minUsableShare = a5MinUsableShare(chunk size)`,
  `max: 64`. `conformRelations`/`translate` unchanged; the chunk results are concatenated into one `byItem` map (aliases are
  disjoint across chunks, so no merge conflicts).
- Tokens per chunk: first 4096, retry 6144 (as today), `typicalInputTokens = clamp(3200, 2600 + 60·chunkItems + 20·others,
  5200)`, `reserveMs` = the solve reserve.

### B4. StageRunner: `runGroup(specs, { reserveMs })`
- Up-front checks (all before any chunk starts): not cancelled; `calls < maxCalls` (the whole group counts as ONE call
  against `maxCalls`, so 5 still means brief, selection, relations, repair + one retry); `left ≥ stageMinMs + reserveMs`
  (else `WALL_TIME`); **one cost reservation for all chunks**: `spent + Σ worstCase(typical_i, first_i) ≤ cap` (else
  `COST_CAP`). 3 chunks ≈ 3 × 3.55k µUSD, inside the $0.03 cap after a cold brief and a 30-slot selection.
- New runner state `inFlightMicroUsd`: the worst cases of calls that have started but whose ledger row is not written yet.
  Every cost check (run, runGroup, chunk retry, canRepair, runBestEffort) uses `spent + inFlight`, so parallel chunks cannot
  each pass the cap on a stale ledger.
- Chunks run in parallel, each with `signal(left − reserveMs)` / `timeoutMs = left − reserveMs`, joined with a group
  AbortController.
- Per-chunk retry: on `AI_INVALID_OUTPUT` or `AI_MAX_TOKENS` a chunk retries at most once (truncation: `retryMaxTokens`,
  effort low). Chunk retries do not use the proposal's single `retryUsed` and do not count against `maxCalls`; each needs
  `left ≥ stageMinMs + reserveMs` and `spent + inFlight + worstCase(retry) ≤ cap`, otherwise the chunk is failed (not the
  proposal). Worst case: brief + selection + 3 chunks + 3 chunk retries + repair + the proposal retry = 10 provider calls,
  all inside the cost cap and the deadline.
- Failed chunk: a chunk whose retry also failed (invalid/truncated), or whose retry was refused for time or cost, returns
  null. Its items get no relation, so `translate` defaults them to bare (server placement), as for a forgotten item today.
  Accepted only while the usable share over ALL n items (`usableRelations` summed over the successful chunks) is
  ≥ `a5MinUsableShare(n)`; otherwise the proposal fails `RETRIES_EXHAUSTED` as today. All chunks failed → `RETRIES_EXHAUSTED`.
- Errors that are not chunk-local fail the proposal and abort the sibling chunks: `AI_ABORTED`/deadline → `WALL_TIME`;
  refusal, auth, rate limit, budget, provider/unavailable errors → rethrown as today. `AI_TIMEOUT` before the reserve
  (slow provider) is chunk-local → failed chunk.
- Late answers: a chunk answer that arrives past `deadline + grace` is discarded like today (proposal `WALL_TIME`).
- Lease/monthly budget: all chunks share the proposal's caller-owned lease (the client only renews it; no per-call
  acquire). The client's monthly-budget check is per call, so the documented overshoot bound becomes "concurrent users ×
  up to 4 worst-case calls" (comment update in `ai.client.ts`).

### B5. Pipeline, observe, eval
- `arrangeAndSolve`: `n ≤ 20` path unchanged. `n > 20`: build chunks (B2), run `runner.runGroup`, merge the parses
  (`relations`, `dropped`, `trimmed`, `forgotten` concatenated; `nullItemDrops`, `bare` summed); failed-chunk items are added
  to `forgotten` so the response's relation log and `relationLog.forgotten` stay honest. The repair round is unchanged (one
  call over all items, max 12 relations), as are the neutral round and the solve reserve.
- `observe.relations`: the summed stats plus an optional `chunks: { items, outcome: 'ok' | 'retried' | 'failed', ms,
  maxTokens }[]` (absent when unchunked, so existing cells/aggregates read the same); `belowFloor` over all n items.
- Eval: `RelationsRecorder` keeps the chunk list; `cellRelations` gains `chunks`, `failedChunks`, `maxChunkMs`. The ledger now
  has k `relations` rows per proposal, so `score.ts` must count "retried" as `rows > chunks` for relations (today: any
  feature with two rows) and report relations wall time as the max chunk duration (parallel), not the sum. Per-chunk
  requests are captured (feature, chunk index, maxTokens, tokens, ms, outcome) in the cell for the AI-17 validation
  (per-chunk relations time). Brief cache unaffected; layout capture unaffected (it is the solver input).

### B6. Tests
- Grouping (pure): 50 items → 3 chunks ≤ 20, sizes balanced; seat + TV, table + chairs, bed + nightstands, rug + its group
  always share a chunk; a slot never splits; deterministic order; n = 20 → no chunking; 64 → 4 chunks.
- Message: chunk `items` only its rows, `others` the rest, prefix byte-identical to unchunked (hash pin unchanged); n ≤ 20
  request byte-identical to today (snapshot of one request).
- Parser: an `others` alias as `item` dropped; cross-chunk references kept.
- Runner `runGroup`: one up-front reservation (refuses `COST_CAP` when Σ worst cases do not fit; starts nothing); counts one
  call against `maxCalls`; parallel start with `timeoutMs = left − reserve`; per-chunk retry once with 6144 and effort low,
  independent of `retryUsed`; a retry refused for cost/time → failed chunk; inFlight blocks a parallel over-spend;
  failed chunk with usable share ≥ floor → bare items, proposal continues; below floor → `RETRIES_EXHAUSTED`; a refusal in
  one chunk aborts the others and surfaces; deadline abort → `WALL_TIME`; late answer discarded.
- Pipeline: 50-item proposal over `FakeAi` makes 3 relations calls, merges them, solves once, repair/neutral unchanged;
  a failed chunk's items appear in `relationLog.forgotten` and are placed bare; observe sums + `chunks`.
- Eval: `cellRelations`/`score` with k rows (retry flag, max-ms wall time); replay of an unchunked capture unchanged.

### AI-17b rev 2: architect review resolution (2026-11-03) — overrides the AI-17b section where they differ

Verdict: approve with required changes; all adopted. Answers: chunk retries outside retryUsed/maxCalls OK with a hard
`maxProviderCalls` ceiling (10) asserted in the runner and chunk retries recorded separately in observe; own-timer expiry
or AI_TIMEOUT of a chunk = failed chunk (no retry) subject to the group floor, WALL_TIME only on cancel / hard deadline /
late answer; part rule in the trusted message block (`task: 'arrange'` + `part: { rule, others }`, constant rule, others
rows carry anchor, prefix unchanged + hash pin test); repair also gets reserveMs = solveReserveMs and canRepair requires
repairMinMs + reserve (unchunked path too).
Required: (1) deterministic pre-solve cross-chunk cycle breaker over dependenciesOf edges (drop higher-chunk edge, code
CONFLICT; tests beside/onSurface); (2) clusters derived from scene-engine LAYOUT_KIND_SLUGS / groups.ts roles via an
exported helper (e.g. `groupTypesOf`) + small API supplement; CATEGORY_TREE coverage test; include televizyon,
toplanti-masasi, misafir-sandalyesi, ranza/cocuk-karyolasi/besik, avize-sarkit, bar-arabasi; drop `set`; (3) runGroup
signal = AbortSignal.any([chunk timer, group]), abort reason recorded, first non-local error surfaced, allSettled join;
(4) timeout classification as above; (5) repair reserve; (6) packing tie-breaks (slot index, alias; lowest chunk index),
k grows to 4, oversize closures split at slot boundaries (seat–TV first, then rug), recorded in observe; shuffled-input
determinism test; (7) foreign-item drops counted separately, not against usability; (8) inFlight released after settle,
ai.client.ts overshoot comment (×3/×4, aborted-but-billed gap, cold prefix writes); (9) eval: CHUNK_MAX_ITEMS in
config-hash, retried/truncated/wall time from observe chunks[], env override of the chunk threshold for an A/B at n≈21–30.
Check org RPM/OTPM headroom before the live probe; record any 429s.
