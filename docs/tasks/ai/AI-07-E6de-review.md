# AI-07 E6d + E6e — independent code and security review

Date: 2026-10-30. Reviewer: independent Code Reviewer sub-agent (Claude). Scope: the uncommitted working tree on
`feature/ai-assistant` over HEAD `1c304c08` (all changes are E6d/E6e), against `AI-07-E6-spec.md` sections E6d, E6e and
"Review resolution" (M4, S1, S6) and `AI-07-E6-spec-review.md`. No file other than this one was edited; no paid call.

## Verdict

**Approve with minor changes.** No blocker. The 4-step colour query order matches S1 exactly, `wish.matched` is derived from
the chosen product (honest after a budget downgrade), the cause comes only from the last colour-free query, the brief provider
schema stays 0 union / 0 optional with no `maxItems` (snapshot), and `unmet` is sanitised, allow-listed, clamped, rendered as
React text only, never re-sent to a prompt, and replays/back-parses correctly. Findings below are suggestions and nits.

## Checks run (evidence)

- `pnpm --config.verify-deps-before-run=false --filter @keyif/api exec vitest run src/ai` → 40 files, **659 passed**.
- `pnpm --config.verify-deps-before-run=false --filter @keyif/web exec vitest run src/editor/ai src/editor/sheets` → 11 files, **152 passed**.
- `tsc --noEmit` in `apps/api` and `apps/web` (tsconfig.app.json): no errors.

## Implementer choices — judgement

| Choice | Verdict |
| --- | --- |
| `wish` only on surface slots that got a product | Accept. The contract describes the chosen product; an empty slot already shows in "Yerleşmeyenler" with its cause. |
| Empty slot without cause when the 5 s phase ends before any colour-free query | Accept; consistent with "a colour query says nothing about the category". Untested (finding 3). |
| Surface room-type retry uses the normal 8-candidate limit | Accept; surfaces keep the strict window, so the relaxed pool + nearest-to-budget sort has nothing to choose from. Tested (`ctx.limit === 8`). |
| `unmetDropped` counts filter drops only | Accept; see finding 5 for the double count with `notesDropped`. |
| Web guard drops malformed `wish`/`unmet` via `.optional().catch(undefined)` without nulling the proposal | Accept; correct tolerance for display-only fields, tested. |
| Cast fix in `ai.api.test.ts` (`as unknown as`) | Accept; test-only, no behaviour change. |
| `world.ts` fixture honours the colour filter (`p.colours && $colour` overlap) | Accept; mirrors `products.service.ts:103`, needed for the green/no-green tests. |

## Findings

1. **Suggestion — candidate-phase wall time is higher than the spec's "+1 DB query".** `pipeline.ts:433` (step 1) and
   `candidate-query.service.ts:136-140`. Every *empty* `candidatesFor` runs `anyAtAnyPrice` and, when `CATEGORY_EMPTY` with a
   roomType, a second count; so a wish slot whose colour query is empty costs the list query + 1–2 counts before step 3, and
   the worst case (steps 1–4 all empty) is 4 list queries + up to 7 counts, sequential per slot. With concurrency 4 inside one
   5 s phase this can push later slots past the deadline (they become `NO_MATCH` without cause). Nothing is wrong functionally;
   measure the candidate-phase duration in the "brief v2" eval (and the API log) and, if it bites, let step 1/2 skip the
   `PRICE_WINDOW` count (only `hiddenByRoomType` is needed from a colour query).

2. **Suggestion — the "unmatched" copy over-claims.** `tr.json:3359`, `en.json:3361`: "katalogda yok, en yakını seçildi".
   (a) Step 1 is also empty when green products exist but are outside the strict price window (`PRICE_WINDOW`) or hidden by
   the room type with the step-2 retry out of window, so "katalogda yok" can be false; (b) no code picks the *closest colour* —
   the selection model chooses by palette/style from the colour-free list. Suggest "İstenen renkte (yeşil) uygun ürün
   bulunamadı, başka renk seçildi" / "No suitable product in the requested colour (green); another colour was chosen". The
   text is spec-mandated, so this is an owner/spec decision, not a code defect. Related: the chip shows the mapped vocabulary
   word (`COLOUR_VOCABULARY` has no kırmızı/pembe/mor/sarı/turuncu/lacivert), so "pembe duvar" may be shown as
   "İstenen renk: mercan" — acceptable, but worth knowing for the phone test.

3. **Suggestion — test gaps for the colour branch.** `pipeline.spec.ts` (new E6d block) covers order 1→4, first-non-empty,
   step-2 hit, no-green fallback, downgrade honesty, `ROOM_TYPE`/`PRICE_WINDOW` causes and `CATEGORY_EMPTY` — good. Missing:
   (a) the deadline path at `pipeline.ts:439-440` (fake clock past the deadline after step 1 → slot empty, `reason NO_MATCH`,
   no `cause`); (b) step 1 empty as `PRICE_WINDOW` (green exists but too dear) → step 2 skipped, step 3 used, `matched: false`.
   Both are cheap with the existing fake `candidatesFor` pattern.

4. **Nit — `ROOM_TYPE` when the retry was unusable, not empty.** `pipeline.ts:457`: when the roomType retry returns
   `emptyReason: 'NO_USABLE_ASSET' | 'NO_FIT'` (products exist without the roomType but none is usable), the slot is reported
   `NO_MATCH` + `ROOM_TYPE` ("bu oda tipi için ürün yok"). Spec-literal ("else `ROOM_TYPE`"), slightly misleading; consider
   carrying the retry's `emptyReason` in that case. Low impact.

5. **Nit — double counting of unmet drops.** `sanitize.ts:41` and `sanitize.ts:71`: a contact-like `unmet` entry increments
   both `notesDropped` (inside `safeNote`) and `unmetDropped`. Counters only, no text leaks; either accept and document it, or
   call `displayText` + `hasContactLike` directly in `unmetOf`. Entries beyond the fifth are not counted (fine, matches "filter
   drops only").

6. **Nit — `meetsWish` can under-report.** `pipeline.ts:819` uses `candidateOf(pick).colour`, which `clampTags` caps at
   8 tags (`candidate-query.service.ts:69-70`), while the DB filter matches the full `p.colours` array. A product with the
   wished colour as its 9th+ tag would be found by step 1 yet reported `matched: false`. Errs on the honest side; the fold
   (`NFKC` + `tr-TR` lower-case) is more lenient than the DB's exact overlap, which is also the safe direction.

7. **Nit — UTF-16 vs code-point length.** `brief.ts:42` `z.string().max(60)` counts UTF-16 units while the provider's
   `maxLength` 60 counts code points, so an entry of 31–60 astral letters (e.g. CJK Ext-B) passes the provider and fails zod,
   costing the brief retry. Same pre-existing behaviour as `summary`; the response side (`propose.types.ts:84`) is then safe
   because only ≤60-unit entries reach `unmetOf`. No change needed now; note for the E6 eval if A1 retries appear.

8. **Nit — rollback compatibility.** `propose.types.ts:71,84`: the response/stored schemas are `.strict()`; a server rolled
   back to before E6d would fail `StoredProposalSchema.parse` on receipts containing `wish`/`unmet` (replay error, `accept` 404,
   alternatives refused). Same pattern as earlier additive fields (`target`, `cause`); forward compatibility (old receipts on
   the new server) is correct and tested (`propose.service.spec.ts`, `ai.api.test.ts`). Mention in the deploy note only.

## Security and privacy (E6e)

- Source: model output from the user's own brief → `unmetOf` (`sanitize.ts:63-78`): `safeNote` (NFKC, control/format chars
  removed, 60 code-point clamp, URL/e-mail/domain/handle/phone refused) → allowlist `/^[\p{L}\p{N}][\p{L}\p{N} ,.'()&/-]{0,59}$/u`
  (no `<>"`:@`) → fold-dedupe → planned-category removal → first 5. Response schema re-checks `.max(60)`/`.max(5)` before storing.
- Rendering: `AiReview.tsx:370` clamps again (5 × 60) and renders `<li>{wishText}</li>` text nodes; test proves `<b>x</b>` is
  literal. `wish.colours` are closed-vocabulary values interpolated through `t()` into text nodes. No `dangerouslySetInnerHTML`.
- Second-order injection: `unmet` is read only in `respond` (`pipeline.ts:863`); the parsed brief object is never serialised
  into a later stage (selection gets only `style`/`palette` and server `wishColours`); test asserts no later request contains
  the text. `wishColours` in selection block 1 are enum values, so block 1 stays server data.
- Residual (accepted by spec S6): `.` and `/` are allowed, so a bare domain with a TLD outside the `DOMAIN` list (e.g.
  `ornek.de`) can survive; it is self-directed and shown only to its author. Personal names survive by design.
- Privacy note: `AI-00-plan.md` "Gizlilik / saklanan veriler (AI-07 E6e)" is present, accurate (receipt keeps `summary.title`
  and `unmet`, never re-prompted, names not filtered, AI-11 must restate). Eval keeps only `unmetCount`.

## Contract

API adds optional `slots[].wish` (`colours ≤ 2`) and top-level `unmet` (≤ 5 × ≤ 60) plus `UNPLACED_CAUSES += ROOM_TYPE`; web
types/guard mirror them as optional, unknown causes render without text, and old receipts parse on both sides. `planSlots`
clamps colours to 2 (`slots.ts:34`) consistent with the response bound. Brief provider schema: `colours` enum array and `unmet`
string array without `maxItems`, both required — 0 union / 0 optional asserted by `stages.spec.ts:14-17`.
