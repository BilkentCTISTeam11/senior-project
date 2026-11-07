# AI-20a: existing-item suggestions, API stage and contract (spec, rev 2)

Status: rev 2 after the architect review (section 8 overrides the sections above where they differ). Branch `feature/ai-assistant`, after AI-20a0 (`32263e18`). Plan `AI-20-architect-agent-plan.md`
§2 with the owner answers §7 (they override §2/§5): D1 FULL_ROOM MOVE/SWAP/REMOVE, PICK_ONLY SWAP/REMOVE, PLACE_ONLY none; D2 hand-
placed items may get a REMOVE (off by default); **no suggestion cap**; **D3 reversed**: suggestion price changes count in the
proposal total and the budget check. Rules R1/R2: an existing item is never changed without the user approving that one row.
Web: `AI-20b-review-ui-spec.md`. Validation: AI-20c (`AI-20c-validation.md`).

## 1. Behaviour

After the proposal is finished and validated (unchanged pipeline), one best-effort Haiku call (`feature: 'existing'`) reads the
finished proposal and may return any number of suggestions about the room's existing items (`working.items`, the `e1..e40`
aliases the brief already uses). Code turns each into a concrete, validated change or drops it. The response carries the kept ones
as `existingSuggestions`. Nothing in `scene`, `aiItemIds`, `slots`, `band` or `addedTotalTry` changes: the proposal itself is
byte-identical to today with or without suggestions, so the layout replay gate is unaffected.

## 2. Eligibility (code, before the call; the model only sees eligible rows)

An existing item `e*` is eligible when all hold:
1. It is in `existing` (first 40 scene items; `e41+` stay invisible, as today).
2. **Rule 1 (no dependants):** no placed new item depends on it: it is not referenced by any relation of the kept solve
   (`itemReferences` over `best.solverInput.relations.items` where `item` is a placed new item), not the `parentItemId` of any item,
   not itself a guest (`parentItemId` set), not `scene.lighting.fixtureItemId` or a `lighting.fixtures[].itemId` of the proposal
   scene, and not hanging on a curtain rail (curtain categories `CURTAIN_CATEGORIES`).
3. Actions per item (and per mode, D1):
   - `REMOVE`: any eligible item (FULL_ROOM, PICK_ONLY). Hand-placed or AI-placed alike (D2).
   - `SWAP`: FLOOR-anchored items only in Step 1 (same pose, so the server trial is exact; WALL/CEILING/SURFACE swaps need the web's
     wall re-mount and stay for Step 2). FULL_ROOM, PICK_ONLY.
   - `MOVE`: FLOOR-anchored, non-rug items, FULL_ROOM only.
Rows carry `actions: [...]` so the model sees what is allowed. With no eligible item the call is skipped (no cost).

## 3. Model call (`stages/existing.ts`)

- Best effort exactly like AI-15 notes (`runner.runBestEffort`): own time floor `EXISTING_MIN_MS` 6 s, wall cap `EXISTING_CALL_MS`
  10 s, no retry, outside `maxCalls`, any failure = no suggestions, never fails the proposal. It runs **in parallel with notes**.
- **Cost cap stays $0.03.** `runBestEffort` changes from a `costLeft` check to the runner's `reserve`/`release` (the AI-17b in-flight
  accounting), so the two parallel best-effort calls cannot both pass on one ledger read. Worst case (1.5 × ~4.5k in + ≤4096 out at
  the Haiku price) ≈ $0.0027 + notes $0.0007: a proposal at its measured $0.003-0.006 stays far below $0.03, so no raise is needed.
- `maxTokens` (no count cap, owner): `clamp(768, 256 + 90 × eligibleRows, 4096)` (≈ 80 tokens per suggestion with its 120-char
  note; 40 rows → 3856). Typical input `2000 + 60 × (eligibleRows + newItems)`.
- Input (two-block message, untrusted block for anything user-derived): mode; parsed brief fields only (roomType, style, palette;
  never the user's text, as in notes); `roomSummary(room, { plan: true })`; zone ids with rects; eligible `e*` rows
  (`existingItemRow` + `actions`); the placed new items as `{ category, wall?, centreM, sizeM }` rows (no ids); the price band max
  and the money left in it (`band.max - addedTotal`) when there is a band.
- Static provider schema (no per-request enum; within the AI-04 limits: no oneOf/min/max/maxItems; 3 union params, 0 optional):

```jsonc
{ "suggestions": [ {
  "item": "e3",                                                  // string; unknown / ineligible aliases are dropped by code
  "action": "MOVE" | "SWAP" | "REMOVE",
  "reason": "STYLE" | "COLOUR" | "SIZE" | "FLOW" | "FUNCTION" | "DUPLICATE",
  "note": "string",                                              // display only: sanitised like notes, clamped to 120 chars
  "toWall": 2 | null,                                            // MOVE: integer wall index
  "toZone": "z-left" | ... | "z-centre" | null,                  // MOVE: one of the 9 fixed zone ids
  "swapCategory": "<CATEGORY_SLUGS>" | null                      // SWAP: same category when null
} ] }
```
- Prompt rules (frozen prefix, byte-pinned in a test): suggest only what clearly improves the room for the brief; most rooms need
  few or none; never more than one suggestion per item; a MOVE names a wall or a zone; a SWAP keeps the item's role (a sofa for a
  sofa); REMOVE for duplicates, items that block flow or clash with the style; "suggest; do not plan around it" (the new items
  were already placed around every existing item).
- Parser is tolerant per entry (bad entries are dropped and counted), throws only on a non-object top level.

## 4. Code: from model intent to a safe suggestion (`existing-suggestions.ts`, pure + ports)

Processed in model order, **one suggestion per item** (first wins), stopping when `timeLeftMs() < EXISTING_CODE_FLOOR_MS` (1.5 s).
`U` = the **union scene**: the proposal scene plus a ghost item for every kept MOVE target and every kept SWAP product (new ids
`sg-1..`, never returned). Every check below is against `U`, so the occupied space of the scene after ANY accepted subset is a
subset of `U` minus vacated poses.

1. **MOVE** (processed first, all MOVEs before any SWAP): one `LayoutRequest` for the item (same product/variant, `essential`),
   relation `{ item, against?: { wallIndex: toWall }, zone?: toZone }` (zones from `serverZones`), `scene: U`,
   `allowMoveManual: true` (an existing MANUAL item is never a request otherwise). Kept only when the item is placed, it moved
   > 0.3 m or > 15°, and `validateScene(U with the item at its target)` adds no BLOCK issue against `validateScene(U)`. The target
   then joins `U` as a ghost (its original stays in `U`).
2. **SWAP**: `candidatesFor({ category: swapCategory ?? item's category, kind: 'OBJECT', style: brief.style, priceMax })`, `limit
   3`, then once without the style filter when empty. A candidate is tried when it is not the current product and allows the FLOOR
   anchor. Trial: a ghost of Y at X's pose added to `U`; kept when no new BLOCK issue involves the ghost (`validateScene` of
   `U + ghost` vs `U`; the ghost's overlap with X itself is ignored). The first passing Y is kept and its ghost stays in `U`.
3. **REMOVE**: always frees space; rule 1 keeps it safe.
4. **Budget (D3, owner):** each suggestion has `priceDeltaTry`:
   - SWAP: `Y.price - oldUnitPrice`; REMOVE: `-oldUnitPrice`; MOVE: 0.
   - `oldUnitPrice` is the item's cost line in this design's cost summary (`evaluated.cost.lines`, variant delta included). An item
     with no cost line (deleted listing, `unpriced`) is not refunded: 0. The user's own scanned objects are room data
     (`room.capturedObjects`, never priced, FR-SCAN-10) and are never suggestion targets in Step 1, so they cost 0 by construction.
   - With a band, a suggestion is kept only while `addedTotal + Σ max(0, delta of kept)` stays ≤ `band.max` (the worst subset is
     "every price-raising suggestion accepted, no refund accepted"), so **every** subset the user can toggle stays within the band.
     The SWAP query's `priceMax` is `band.max - addedTotal - Σ kept positive deltas + oldUnitPrice`. Without a band: no ceiling.
5. **Final guard (defensive):** `validateScene` and `layoutUnreachableOpenings` of the "all accepted" merge and of each single
   suggestion applied alone must add no BLOCK issue / unreachable opening against the proposal scene; a failing suggestion is
   dropped (logged as a count). The exhaustive 2^n subset property is a test (§6), and the web re-checks every toggle (AI-20b).

## 5. Contract (`propose.types.ts`, additive, optional: old receipts parse)

```ts
existingSuggestions?: Array<{
  id: string;                                   // `x1..xN`, server-minted
  itemId: string;                               // the existing item's id (scene id, never an alias)
  action: 'MOVE' | 'SWAP' | 'REMOVE';
  reason: 'STYLE' | 'COLOUR' | 'SIZE' | 'FLOW' | 'FUNCTION' | 'DUPLICATE';
  note: string | null;                          // ≤ 120 chars, sanitised
  from: { productId: string; position: Vec3; rotationY: number };   // drift check on the web
  to?: { position: Vec3; rotationY: number };                       // MOVE (FLOOR, wallIndex unchanged/absent)
  swap?: { productId: string; variantId: null; unitPrice: number };  // SWAP
  priceDeltaTry: number;
}>                                              // no .max(): bounded by the token cap and the 40 eligible items
```
`existingSuggestions` is absent when the stage was skipped/off or kept nothing. Request DTO: `existingSuggestions?: boolean`
(default true; ignored in PLACE_ONLY). It enters `proposalInputHash` **only when false** (the AI-15 `locale` precedent), so every
default request hashes as before and old receipts still replay; no `v` bump. Usage rows get the `existing` stage.

`AcceptDto.applied` gains optional `suggestionsOffered` / `suggestionsAccepted` (ints 0..200) recorded in the `AI_ACCEPT` metadata;
`applied.totalTry` already is what the web applied (it now includes accepted suggestion deltas).

## 6. Tests

- Provider schema conformance (0 optional, 3 unions, no forbidden keyword); prefix pinned by hash; message never contains the
  user's brief text.
- Eligibility: relation target, parent/guest, fixture, curtain, rug/anchor action filters, PLACE_ONLY none, PICK_ONLY no MOVE.
- Parser: unknown alias, ineligible action, duplicate item, bad wall/zone → dropped and counted.
- MOVE: placed and moved → kept with `to`; not moved enough → dropped; target ghost blocks a second MOVE into the same spot.
- SWAP: overlapping candidate skipped, next one kept; price window from the band; delta.
- Budget: deltas, unpriced old item → 0 refund, the worst-subset band rule drops the suggestion that would cross it.
- **Subset property:** a fixture with 4 kept suggestions (2 MOVE, 1 SWAP, 1 REMOVE): all 16 subsets applied to the proposal scene
  add 0 BLOCK issues and 0 unreachable openings, and every subset total stays ≤ band.max.
- Pipeline: suggestions never change `scene`/`aiItemIds`/`band`/`addedTotalTry`; stage failure or timeout → no field; notes and
  existing run in parallel and both respect the cap (reservation); contract fixture of an old receipt without the field; hash
  unchanged for default requests and different for `existingSuggestions: false`.
- `layout-replay.ts e10e-* --gate` must pass (the solve is untouched); e9c0 informative.

## 7. Not in Step 1 (recorded)

`alternatives` "Başka öner" for a SWAP row (`suggestion:<id>`), WALL/CEILING swaps, moves of wall items, captured-object edits,
re-planning into space a REMOVE would free (agent, Step 2).

## 8. Rev 2: architect review (approve the direction, revise) and how it is addressed

1. **Unsafe WARNINGs count.** Overlaps and clearances are WARNINGs in `validateScene`; "bad" is now BLOCK **or** the solver's unsafe
   codes (`UNSAFE_CODES` in `existing-suggestions.ts`, a documented copy of the unexported `unsafeCodes` of `layout/solve.ts`; no
   scene-engine change, so no dist rebuild). Every ghost check is **absolute against the proposal scene P** (bad issues of `U + ghost`
   not already in P), the only excuse being a ghost overlapping its own original; plus the absolute reachability check on `U`. One
   suggestion per item is picked in model order before the MOVE → SWAP → REMOVE processing order. The final guard uses the same set.
2. **Rule 1 includes code group defaults:** `detectGroups` gets the kept solve's relation items (the same edges `groupDefaults`
   used), and every member and anchor of a group a new item joined is ineligible (an existing table with new chairs, a bed with
   new nightstands, a sofa with a new coffee table).
3. **Deadline:** the call starts only with `EXISTING_MIN_MS` 6 s + `EXISTING_CODE_RESERVE_MS` 5 s left and gets at most
   `min(10 s, left - 5 s)`; a MOVE solve starts only with `MOVE_SOLVE_MS` 4 s left (the solver budget is ~3 s; `solveLayoutWith` with a
   smaller budget is not exported, so time decides instead); a SWAP candidate query has a 2 s timeout; anything else needs 1.5 s.
   The proposal is therefore never pushed past deadline + grace by this stage.
4-6. Web items: in `AI-20b` rev 2.
7. **Locale:** the note is written in the request's notes language (`language`, as AI-15).
- `maxTokens` 120 per eligible row (`clamp(768, 256 + 120 n, 4096)`).
- Hash: `existingSuggestions: false` is hashed only outside PLACE_ONLY (where the flag changes nothing).
- Recorded: the worst-subset band rule is conservative (a SWAP that only fits together with an accepted REMOVE is not offered).
  `toWall` uses the `roomSummary` wall indices (`walls[].i`, the editor's wall index); the web does not name a wall for a MOVE (the
  row says "Yerini değiştir" and the 3D preview shows the target), so no numbering can disagree.

## 9. Code review (1 blocker, 5 should-fix) and fixes

1. **Blocker, deadline:** a SWAP starts only with `SWAP_NEEDS_MS` (2 × 2 s queries + 1 s dims + 0.5 s) left; every query and the dims
   read are bounded (`within`, `min(cap, left - 0.5 s)`); the whole stage is raced in the pipeline against `timeLeft + grace/2`
   (resolves to no suggestions). Test: a hanging candidate query ends in `NO_CANDIDATE` after the bounded waits.
2. The contract counts the note in code points (refine), like the server clamp; a list the contract refuses is dropped at save.
3. A snapshot over `MAX_SNAPSHOT_BYTES` is stored without `existingSuggestions` before `TOO_LARGE` is considered.
4. Reachability is compared with the proposal scene's own unreachable set (a pre-existing unreachable opening no longer vetoes).
5. Content-free log `AI_EXISTING_SUGGESTIONS` (offered, kept, dropped-by-reason, parse drops) and `AI_EXISTING_SUGGESTIONS_FAILED`.
- Nits: the final guard is time-bounded and grows the set in model order (drops the first suggestion that makes a problem); the MOVE
  ghost no longer carries a `wallIndex` (FLOOR items). Recorded: the server ghost keeps the item's `y`; the web swap re-derives `y`
  from the floor elevation (same on flat floors). Not added: a pipeline-level reservation-ordering test (the runner's `reserve` is
  the AI-17b code path with its own tests).
