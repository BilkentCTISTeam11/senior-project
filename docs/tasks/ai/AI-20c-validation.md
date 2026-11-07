# AI-20c validation (AI-20a0 counts, AI-20a existing-item suggestions API, AI-20b review UI)

Date 2026-11-03. Branch `feature/ai-assistant`, base `25690b71`. Specs: `AI-20a0-counts-spec.md` (rev 2), `AI-20a-existing-suggestions-spec.md`
(rev 2 + code review §9), `AI-20b-review-ui-spec.md` (rev 2 + code review §8). Scene-engine source and dist are unchanged (no rebuild).

## Commits

| commit | part |
|---|---|
| `32263e18` | AI-20a0: slot counts 1..16, merge overflow reported, an existing category planned again only for more |
| `ae925c79` | AI-20a: `existing` stage, rules 1-5, contract, hash, DTO (API) |
| `dc2b23ed` | AI-20b: suggestion rows, merge, single undo, guard, totals (web) |
| `5e33c7b6` | AI-20c: furnished-room eval cells, outcome counts |

(`a95a72bc` in between is the concurrent AI-13e mobile commit, not part of this work.)

## Reviews

- AI-20a0: architect (approve with changes: overflow rows after the room checks, not for curtains/openings; replay scan; narrower
  prompt; drop the coffee-table example) and code review (approve; example "no dining table"). All addressed.
- AI-20a/b: architect (unsafe WARNINGs, absolute checks vs the proposal scene, group defaults in rule 1, deadline, web guard, per-row
  swap failure, apply bookkeeping, locale) and API code review (1 blocker: SWAP path could pass deadline + grace; note length in code
  points; snapshot size; pre-existing unreachable opening; drop logging) and web code review (walkway guard, applied count, hover
  cleanup, failed-swap row, a11y). All addressed; recorded residuals are in the specs.

## Tests (final HEAD)

- api `vitest run`: **117 files / 1780 passed**; `tsc --noEmit` clean. (eval harness specs: 11 files / 49 passed.)
- web `vitest run`: **108 files / 1286 passed, 1 skipped**; `typecheck` (`tsc -b` + e2e) clean. Playwright: one new mobile case in
  `e2e/ai-panel.spec.ts`, typechecked, **not run** (it needs the dev API and a DB; AI-06 precedent).
- scene-engine `vitest run --testTimeout=300000`: **53 files / 936 passed**; `tsc --noEmit` clean.
- Subset property: `existing-suggestions.spec.ts` applies all 2^3 subsets of a MOVE+SWAP+REMOVE set and all subsets of two MOVEs
  into one zone: 0 new BLOCK/unsafe issues, 0 newly unreachable openings.

## $0 replay

| run | gate | byte-identical | deterministic | moved > 0.5 m | essentials lost | placed (capture -> now) |
|---|---|---|---|---|---|---|
| baseline (HEAD `25690b71`) `e10e-ta/tb/v/hs --gate` | pass | 266/486 | 486/486 | 117 | 0 | 3008 -> 3011 |
| after AI-20a0 | pass | 266/486 | 486/486 | 117 | 0 | 3008 -> 3011 |
| final | **pass** | 266/486 | 486/486 | 117 | 0 | 3008 -> 3011 |
| e9c0-ta/tb/v/hs (informative) | - | 22/497 | 497/497 | 952 | - | 2992 -> 3018 |

Identical to the AI-19 final numbers: the solve is untouched. Brief-cache scan (AI-20a0 review 3): 3 of 1964 cached briefs merge a
category above 8 (to 10); none is in the frozen `brief-index.manifest.json`, so the density/importance arms are unchanged.

## Live runs (Haiku `claude-haiku-5-5`, `keyif_ai_eval`, `eval-shard.sh`, key only via `test/live/guard.ts`, cap $0.10 per run)

| run | room / brief | existing items | new placed | stages | suggestions offered (kept) | spend |
|---|---|---|---|---|---|---|
| `ai20-dining` | c27 empty, "10 kişilik yemek masası ve 10 sandalye ..." | 0 | **table + 10 chairs** (AI-19: 8), vitrin, konsol, avize, halı | 4 calls | - | $0.004518 |
| `ai20-f-h4` | ai19-h4a result, same h4 brief again (the "19 + 2" case) | 16 | ayakkabılık (2 NO_MATCH, 2 HOST_MISSING) | 5 (existing 3.5 s) | 1 (1): REMOVE rug, "geçişi zorlaştırabilir", -19 200 TRY | $0.003352 |
| `ai20-f-dining` | ai19-dining result, "Mevcut yemek masasına 2 sandalye daha ekle; ..." | 13 | **exactly 2 chairs** | 5 | 0 (no log line in this build) | $0.002046 |
| `ai20-f-dining2` | same, with the empty-outcome log | 13 | 2 chairs | 5 | 0: eligible 3, model answered with none | $0.002127 |
| `ai20-f-bedroom` | ai19-bedroom result, "Yatak odamı daha modern ve ferah yap." | 8 | şifonyer, puf (no existing category repeated) | 5 | 2 (1): SWAP rug for a lighter one +12 350 TRY; a MOVE dropped `TOO_SMALL` | $0.001751 |
| `ai20-f-neg` | ai19-dining result, "8 kişilik masa istiyorum." | 13 | **a second dining table + 4 chairs** | 5 | 0 | $0.002152 |

**Total live spend $0.015946** (limit $1). The existing call cost $0.0003-0.0006 and took 2.5-3.5 s in parallel with the notes; whole
proposals stayed at $0.0018-0.0045. The furnished cells report `totalsMatch: false` in the harness gates: the eval's re-evaluation sums
the whole scene while `band.proposalTotal` is the new items only (the harness assumes an empty room; not a product issue).

Metrics: existing category re-planned without being asked: 0 of 3 (h4, bedroom, dining-for-more planned exactly the 2 chairs asked);
the negative cell planned a second table (see open issue 1). Counts > 8 without a number from the user: 0 (c27 gave "10").
Subset violations: 0 (single suggestions live; exhaustive in the unit tests).

## Owner-visible behaviour

- A brief may ask for up to 16 identical items (10-12 dining chairs, two tables); more than 16 of one kind is listed as "ürün sınırı".
- "Mevcut masaya 2 sandalye daha ekle" adds exactly the missing chairs; restyling never adds more of what the room already has.
- After a FULL_ROOM / PICK_ONLY proposal, a new group "Mevcut eşyalar için öneriler" may appear: move, swap or remove suggestions
  about items already in the room (hand-placed too), each with a reason and a short note, **all off by default**. Turning one on shows
  it in the 3D preview and changes the total ("Bunun ±₺X kadarı mevcut eşya değişikliği"; a removal subtracts the item's price, the
  over-budget line counts it). Apply puts new items and approved changes in one step; one "Geri al" undoes both.
- Rows are disabled with a reason when the item changed since the request (or the whole design drifted), the product is gone or the
  swap no longer fits; a suggestion that would overlap or narrow a walkway disables "Uygula" with a message.

## Phone check (owner)

The phone API (`renoda:editor-ai-assistant %90`, `nest start --watch` in this worktree) reloaded itself on the source changes (last
restart 16:11, health 200); no scene-engine rebuild is needed. The web (5783) serves the new UI via Vite. Steps:
1. Open the design that already has the 19 items; run the same FULL_ROOM brief. Expect the same kind of new items plus a
   "Mevcut eşyalar için öneriler" group (possibly empty: most rooms need few or none), every switch off.
2. Turn one suggestion on: the preview changes (moved / swapped / removed item), the footer shows the existing-item line, the total
   moves by the row's amount. Turn it off: everything back.
3. Apply with one suggestion on: the toast names "1 mevcut eşya değişikliği"; "Geri al" once restores the scene before the apply
   (new items and the change together).
4. Move an existing item by hand while the review is open (or reopen a resumed review after editing): the suggestion rows show
   "değişti" and cannot be turned on.
5. Dining: "Mevcut yemek masasına 2 sandalye daha ekle" on a furnished dining room adds 2 chairs; "10 kişilik masa ve 10 sandalye" in
   an empty room places 10 chairs.

## Open issues

1. **"8 kişilik masa istiyorum" in a room that has a table** planned a second table and 4 chairs. The prompt allows "an additional or
   larger table"; the user's intent (replace vs add) is ambiguous. Owner decision: should such a brief suggest a SWAP of the existing
   table instead (Step 2 agent), or add a table as now?
2. **Few suggestions in furnished rooms.** Rule 1 (with group defaults) makes every existing member of a group a new item joined
   ineligible; in the dining room only 3 of 13 items were eligible. Safe by construction; the agent (Step 2) can re-propose around
   approved removals.
3. Not in Step 1 (recorded in the spec): "Başka öner" for a SWAP row, WALL/CEILING swaps, moving wall items, captured objects.
4. Playwright case not run here; the furnished cells' harness gate `totalsMatch` assumes an empty room (eval-only).
5. AI-15 notes truncated once at 768 tokens in `ai20-dining` (pre-existing, notes only).
