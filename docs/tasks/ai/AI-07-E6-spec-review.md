# AI-07 E6 spec review (architecture, read-only)

Reviewed: `docs/tasks/ai/AI-07-E6-spec.md` (untracked) against `feature/ai-assistant` at `477e8b7`. I checked the code paths the spec cites: `apps/api/src/ai/propose/**`, `candidate-query.*`, `provider-schema.ts`, `rooms/rooms.service.ts`, `packages/scene-engine/src/{layout/**,validation.ts,curtainRails.ts,openingProducts.ts}`, `apps/web/src/editor/{editor.store.ts,ai/mergeProposal.ts,sheets/StyleSheets.tsx,sheets/AiApplied.tsx}` and the eval fixture. I treat the owner decision of 2026-10-30 (suggest the nearest size, change it only after approval) and the orchestrator defaults under "Open questions" as given, except where a finding below changes one of them (Q6).

**Verdict: approve with changes.** The direction is sound. Code places what code knows. Wishes are closed-vocabulary where possible. Opening geometry changes only through the existing optimistic room PATCH, after explicit approval. Every schema change stays inside the measured Haiku limits. Six points must change before implementation. The most important is M1: the "two curtains become left and right panels" premise of E6c does not hold for the solver's candidate order or for the catalogue's curtain widths, so the E6c hard-probe targets cannot be met as written. The other five fix gaps that would either hide model failures (M3, M4) or leave partial-failure and accounting holes (M2, M5, M6).

## Verified claims (no change needed)

| Spec claim | Code | Result |
| --- | --- | --- |
| One bad relation fails the whole A5 answer | `relations.ts:61-72` throws on the first alias/duplicate problem; `pipeline.ts:491-497` throws on `LayoutRelationsSchema` | Confirmed |
| `onWindow` yields exactly one candidate (window centre) | `candidates.ts:291-318` | Confirmed |
| CEILING + `above` yields only the host centre | `candidates.ts:361-377` (one point, `rotations(preferred)`) | Confirmed |
| Curtains on a rail always warn `WALL_ITEM_DETACHED` | `curtainOnRail` centre at `CURTAIN_RAIL_STANDOFF` = 0.22 m (`curtainRails.ts:10,71-83`); WALL check expects `depth/2 ± 0.05` (`validation.ts:477-506`) | Confirmed |
| Solver commits `candidate.rail` into the trial scene | `solve.ts:630-632, 688-690` | Confirmed |
| Window default 1.2 x 1.2; tolerance ±0.05 | `room-plan.normalize.ts:86`, `openingProducts.ts:14,57-66`, `candidate-query.service.ts:259-262` | Confirmed |
| `hiddenByRoomType` is kind-agnostic; the E5 retry is object-only | `candidate-query.service.ts:132-141`, `pipeline.ts:133-137, 368-374` | Confirmed |
| `maxLength` reaches the provider; `maxItems`/`minimum`/`maximum` are stripped and zod enforces them | `provider-schema.ts:36-39, 103, 116-118` | Confirmed (this matters for M4) |
| Brief 0/0, relations and repair 1 union / 10 optional | `stages.spec.ts:14-34` | Confirmed. E6b leaves the relations schema unchanged. E6d/E6e add only required enum or array fields to the brief. E6g adds a required enum to the room plan. Selection changes only its message, not its schema. All parts stay within the limits. |
| Room PATCH: owner-only, `baseUpdatedAt` checked twice (pre-read and conditional `updateMany`) | `rooms.service.ts:193-197, 286-290` | Confirmed |

Line-reference errors (nit, fix in passing): `stages/brief.ts` has 122 lines. `BriefSlotSchema` is at `:9-15`, `makeBriefSchema` at `:17-33`, `briefPrefix` at `:80-106`. The spec cites `:219-243` and `:288-312`. `safeNote` is at `sanitize.ts:36-44`, not `:199-210`.

## Must-fix (blocking)

### M1. E6c: two curtains on one window do not become left/right panels; capacity must come from product width
- Code: the solver evaluates candidates in yield order. A score whose first four terms are zero is "perfect" and stops the search (`solve.ts:77, 649-653`). `relationCentre` returns `undefined` for `onWindow` (`scoring.ts:39-61`), so every `onWindow` candidate has residual 0. The first one yielded, the window centre, therefore wins for the first curtain. The solver's volume check rejects curtain-on-curtain overlap: `ITEM_OVERLAP` is in `unsafeCodes` (`solve.ts:51-59`), and `layout-volume` applies to every anchor (`solve.ts:325-367, 466-476`). A rail is the window width plus 2 x 0.15 m (`railForWindow`). The fixture's `perde` products are 1.43 to 1.69 m wide (`catalogue.fixture.json`, the `perde` rows).
- Why: with the centre panel placed first, a start-aligned second panel only clears it when `w <= L/3`. Even with optimal start/end placement, two panels need `2w <= L`. For a 1.2 m window (L = 1.5) and a 1.4 m window (L = 1.7), no catalogue curtain pair fits. Only windows of about 2.6 m or wider would take two. So the spec's statement "When the curtain is wider than half the rail the end candidates overlap" is wrong (the limit is a third with centre-first ordering). The E6c hard-probe targets ("`h1` ... both curtains placed") cannot be met, and the Q6 default "clamp to 2 x windowCount" keeps producing `BLOCKED` curtains.
- Change:
  - (a) E6c2 decides the count per window after selection, from the chosen product: `capacity(window) = 2 * w <= rail.length + 1e-6 ? 2 : 1`.
  - (b) Curtain instances beyond capacity are not sent to the solver. They are reported once as unplaced with an honest reason. Reuse `QUOTA_ITEMS` or add a code in `UNPLACED_CODES`, but do not use `BLOCKED`.
  - (c) For a pair, give the solver an explicit, internal-only alignment instead of relying on candidate order: `LayoutRelation.onWindowAlign?: 'centre' | 'start' | 'end'`. This goes into the scene-engine schema only, never into `RelationA5` or the provider schema. `candidates.ts` then yields only that alignment, or yields it first.
  - (d) Change the Q6 default to "one per window unless two fit", and rewrite the E6c targets as "every window with a planned curtain gets one; pairs only where `2w <= L`".
  - (e) The scene-engine test "two curtains, one window" must use product and window widths that satisfy `2w <= L`, and add a case where they do not.

### M2. E6c2 leaves four pipeline paths undefined for code-placed items
- Code: `pipeline.ts:290` calls `arrangeAndSolve` whenever `instances.length > 0`. `RelationsOutput` requires `min(1)` relations (`relations.ts:32`). `needsRepair` and `repairLines` iterate every unplaced item (`pipeline.ts:526-527, 602-616`). Neutralisation sets `{ item }` for any relation error (`:553-561`). `planSlots` checks `hasWindow` over `roomOpenings(room)`, which includes `structureOpenings` (`slots.ts:110`, `openingProducts.ts:23-27`). The solver and the relation check accept `onWindow` only for `room.openings` (`candidates.ts:292-296`, `layout/relations.ts:179-181` `NO_WINDOW`).
- Change, written into E6c2:
  - (a) When no A5 item remains (a proposal of only curtains and spots), skip the relations call entirely and solve with the code relations. A call with `items: []` cannot satisfy `min(1)`.
  - (b) Code-placed instances never count toward `needsRepair` and never appear in `failing` or `related`. Otherwise an unplaceable second curtain triggers a paid repair call that cannot help.
  - (c) The window set is `room.openings` with type `WINDOW`, in the same order everywhere. `planSlots`'s `NO_WINDOW` rule and the count clamp must use that same set. A room whose only window is in an interior wall then gets `NO_WINDOW`, not a curtain with an invalid `onWindow`.
  - (d) State whether `moved` instances (`PLACE_ONLY` with `allowMoveManual`, `slotId: 'moved'`) of these categories are code-placed. Recommendation: yes, by category. Add a test.
  - (e) If a code relation still produces a relation error, the item stays unplaced with that error. It is not neutralised to `{ item }`, which would hang a curtain on an arbitrary wall with no rail and get `CURTAIN_NOT_ON_RAIL`.

### M3. E6b tolerance can still hide a failed answer, and `relationDropRate` cannot be computed reliably from the response
- Code: `relationsParserTolerant` step 7 counts `kept` = relations not dropped. Respond-side warnings are capped (`pipeline.ts:680`, plus the spec's limit of 20 ids). A dropped relation with `item: null` has no request id.
- Why: an answer whose every relation keeps its `item` but loses every operator to `UNKNOWN_REF` would pass the 50% check while carrying no model intent. The spec's metric would then report `trimmed`, but the proposal is effectively code-only, and the retry the old policy would have bought is skipped. Separately, the harness metric (E6a `relations`) misses three things: unknown-item drops (no id), items the model forgot (no warning at all), and anything beyond 20 ids. Its denominator (`aiItemIds` + unplaced with `itemId`) also includes code-placed items after E6c, so the guard dilutes exactly when it should be strict.
- Change:
  - (a) `usable` = relations that are not dropped **and** still carry at least one of the model's non-`item` fields after trimming. A relation the model itself sent as `{ item }` counts as usable. The threshold applies to `usable / sets.items.size`.
  - (b) Reorder steps 4 and 5. Apply operator/anchor compatibility first, then conflict priority, so a non-curtain with `onWindow` + `above` keeps its valid `above`.
  - (c) The pipeline records `relationStats = { a5Items, dropped, trimmed, forgotten, nullItemDrops }` as counts. Expose them to the harness without changing the strict response: an optional observer on the pipeline ports, or a field in the stage-cost row the harness already reads. Do not derive them from `warnings`. `relationDropRate = (dropped + trimmed + forgotten) / a5Items`.
  - (d) The `<= 0.10` guard is defined on that rate. The E6c report states that its denominator shrinks, so values before and after E6c are not compared directly.

### M4. Stripped array bounds make `colours` and `unmet` new whole-brief failure points
- Code: `maxItems` is stripped for the provider and enforced only by zod (`provider-schema.ts:36-39`). A brief that fails zod uses the single retry, and a second failure means `RETRIES_EXHAUSTED`. The existing `palette.accents .max(3)` already carries this risk.
- Why: `colours: z.array(...).max(2)` on up to 20 slots, and `unmet: .max(5)`, are unconstrained for the model. A third colour on one slot, or a sixth unmet wish, would fail the whole brief. That is the same all-or-nothing defect E6b removes from A5, introduced into A1.
- Change: no `.max()` on these two arrays in the zod schema. The server clamps: first 2 colours per slot in `planSlots`, first 5 entries in `unmetOf`. This keeps the provider schema identical, and the snapshot shows the same 0/0. `maxLength(60)` on the `unmet` strings stays, because the provider receives and enforces it. Tests: "3 colours accepted, 2 kept"; "6 unmet accepted, 5 shown". Replace "rejects three colours" in E6d's test list.

### M5. E6f approval flow: idempotency, a single commit, and honest side effects
- Code: `setOpeningProduct` is its own `commit` (`editor.store.ts:2601-2615`). The rail actions are separate commits (`:2481-2510`). The room PATCH is owner-scoped (`rooms.service.ts:194`; a non-owner gets 404). On a scanned room, any document change sets `captureStatus: 'PENDING'` and enqueues capture checks (`rooms.service.ts:281-311`; `captureFingerprint` covers the whole document). Nothing validates a door/window product against its opening after a resize: `productFitsOpening` is used only in the picker and the candidate query.
- Change:
  - (a) Step 1 also accepts an opening that already has the `to` size and offset (within 1 mm). It then skips the PATCH and only sets the product. Otherwise a PATCH that succeeded before a later failure (network, app closed) leaves the suggestion refused forever as "Oda değişti".
  - (b) Product and rail change are one undo step through one new store action (for example `fitOpeningProduct(openingId, product, railPatch?)`), not `setOpeningProduct` plus a second commit. The AI lock rules must allow it in the applied state; add a test.
  - (c) Map 404 like 409 (refresh, then "öneri artık geçerli değil"). Show the card only when the `['room', roomId]` query resolved for this user.
  - (d) The card text states two things. First, other designs of the room are **not checked**: their items are not validated against the wider window, and a door/window product already fitted there to this opening stays even if it no longer fits. Second, on a scanned room the change triggers the usual room re-check badge. Test both texts.
  - (e) Rail re-fit: match any rail on that wall whose span covers the old opening, not only ids with the `layout-rail:` prefix. A user-made rail over the old 1.2 m window is just as short.

### M6. Eval: non-inferiority must not compound across parts
- Why: E6b, E6c and E6f each accept a drop of up to `-2·σΔ(32)` against "the current accepted run" on the same brief cache. Three accepted parts can therefore lose about 6σ in total with no gate firing.
- Change: in addition to the per-part rule, every part before the brief-v2 rebaseline must also meet `Δ scoreAdj >= -2·σΔ(32)` against the E5 accepted run (the pre-E6 anchor). After the rebaseline, the same check applies against the brief-v2 baseline. `report.md` prints both deltas.

## Should-fix

- **S1 (E6d query order and honesty).** Write the sequence out: strict + colour → retry without roomType + colour → strict without colour → retry without roomType and without colour. Take the first non-empty result. Compute the final `cause` from the last colour-free query: `emptyCause` from a colour query says nothing about the category. Derive `wish.matched` from the chosen product's colour tags rather than from which query ran. This survives budget downgrades. After a "başka öner" swap, either hide the chip or recompute it, because alternatives ignore the wish.
- **S2 (`RESIZE_SUGGESTED` is not a cause).** `UNPLACED_CAUSES` is documented as "why a NO_MATCH slot found nothing" (`propose.types.ts:19-20`) and feeds `unplacedCauseHistogram`. Keep `reason: 'NO_FIT'` without a cause. The web joins `openingResizes[]` by `slotId`. This keeps the cause enum about catalogue absence.
- **S3 (E6f suggestion validity).** At proposal time, also run the structure check the PATCH will run: the opening must not sit behind a column or interior wall (`STRUCTURE_INVALID`). Then the user is never offered a change the server refuses. Mark the suggestion as variant-free in the contract, or carry `variantId`.
- **S4 (E6b repair patch).** In the repair, a patch entry that is trimmed to `{ item }` must not replace the model's earlier relation for that item; drop it. Neutralising by zod issue path must map `['items', i]` through `built.relations.items[i].item`, because `translate` skips `notAllowed` items, so the index is not the instance index.
- **S5 (E6c1 validation bounds).** For a curtain on a rail, check `d` against `[CURTAIN_RAIL_STANDOFF - tol, CURTAIN_RAIL_STANDOFF + tol]`, and keep `WALL_PENETRATION` when `CURTAIN_RAIL_STANDOFF - depth/2 < -tol`. Do not use `[depth/2 - tol, STANDOFF + tol]`: a curtain hanging at the standoff is otherwise only half-specified.
- **S6 (E6e privacy note).** `unmet` is derived user text stored in the receipt for the receipt's lifetime. The contact filter does not remove personal names ("annemin piyanosu"). This is acceptable as self-directed data and has the same footprint as `summary.title`, but record it in the AI privacy notes. When AI-11 images arrive, `unmet` may also derive from image content.
- **S7 (spot zones).** The zones are halves and quadrants of the bounding box (`room-summary.ts:34-48`). In an L-room, only the rectangles that fit inside the polygon remain. With fewer zones than spots, round-robin puts two spots in one zone, which the centre-out grid separates. Add a test for an L-room with 4 spots and fewer than 4 zones.
- **S8 (hard probes).** With `repeat=2` on 3 cells, a target such as "0 of 6 failing" is a smoke check, not a statistic. Say so, and never use hard-probe numbers in the acceptance math.

## Nits

- N1: Fix the line references (`brief.ts`, `sanitize.ts`) listed above.
- N2: The E6c2 prefix sentence "Items not listed in "items" are placed by the server" conflicts with the existing line "curtains use onWindow on a window" (`relations.ts:81`). Drop "curtains use onWindow" from that line in the same change, so the model is not told about an operator it can never use for an item it never sees.
- N3: In E6g, keep `OPENING_DEFAULT_SIZE` for doors and openings and add `OPENING_STANDARD_SIZE` for windows only, as the spec says. Make sure the web notice map has both keys.

## Order and split

The order E6a → E6b → E6c1 → E6c2 → E6d+E6e → E6f is right. E6g can run in parallel after E6a. E6c2 depends on E6b's parser (`sets.items` without code-placed aliases) and on M3's stats. E6f-web can start against `contract-fixture.ts` once E6f-api lands. Security review is needed for E6e (display path) and E6f (room PATCH from the AI panel); a web reviewer is needed for E6d/e/f.
