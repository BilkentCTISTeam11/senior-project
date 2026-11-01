# AI-07 E10e-b independent review (API + web + prompt)

Scope: uncommitted tree on `feature/ai-assistant` at `6a281ea7` (`git diff`, 15 files), `AI-07-E10e-b-validation.md`, the
prefix texts and hashes in the scratchpad `e10eb/`. Requirements: `AI-07-E10-spec.md` 4.6.2 (revision 2) and 11c; re-review 2
in `AI-07-E10-spec-review.md`; owner decisions (named items are always mustHave and kept, no requested item is removed, the
fixed tr/en warning text).

Read-only review: no edits to code, no commits, no installs, no stash, no paid calls.

## Verdict

**Approve with one change before P2 (F1, Medium, prompt wording).** The code side matches the spec. The remaining findings
are Low or nits and can wait.

Reason for F1 before P2: P2 buys every brief once against the frozen prefix hash. Fixing the wording now costs $0. Fixing it
after P2 means buying the briefs again.

## What I checked (evidence)

- `vitest run src/ai` (api): 47 files, **881 passed**. `AiSheet.test.tsx` (web): **56 passed**.
- Prefix hashes. `sha256(prefix-before.txt)` = `f779baef…a937` and `sha256(prefix-after.txt)` = `9857e6cd…92f9`. Both match
  `hashes-*.json`. The live `briefPrefix()` hashes to `9857e6cd…92f9`, the same as the scratchpad text.
- `diff` of the two prefix texts has exactly two hunks: the new rule line and the EXAMPLE line.
- The prefix is static. Capacity values go into block 1 (`briefMessage`), never into the prefix, so the provider cache prefix
  is stable across rooms.
- Brief schema snapshot: `named` is a `boolean` in `properties` and in `required`. It adds no optional property and no union.
  The test still asserts 0 optional / 0 union, well inside the measured Haiku limits (≤ 10 optional, no oneOf, min/max/maxItems,
  union params ≤ 16).
- i18n: both locales parse with no duplicate keys. `editor.ai.warnings` is a new object and does not collide with
  `…validate.warnings` (a string under a different parent). The texts match the owner's wording exactly.
- Receipt schema: `warnings[].code` is `z.string()` (`propose.types.ts:94`), so it is unchanged.
- Secrets: the diff has no keys, tokens or env values.

## Findings

### F1. Medium (prompt): "named … is always planned" conflicts with "never plan a category the user already has"

`apps/api/src/ai/propose/stages/brief.ts:130` against `:128`.

The new rule says `named` is true for every object category the user "explicitly **names** or asks for", and that "a named item
is always planned". Rule `:128` says "Never plan a category the user already has in the room ("existing") or has pinned".

Two common briefs put these rules against each other:
- "Mevcut kanepemi koruyalım, yanına sehpa ve halı" names `kanepe`, which is in `existing`.
- "Televizyon istemiyorum" names `televizyon` in a negation.

"Names" is wider than "asks for". "Always planned" reads as the stronger instruction, so Haiku may plan a second sofa (or the
TV) and mark it `named: true`.

Before this change such a slot could still be cut. Now code turns it into `mustHave` (`slots.ts:104-107`), so it is protected
from:
- the `OVER_BUDGET` drop;
- the item-quota trim;
- the slot cap;
- the E9e density `keep`.

It also counts towards `ROOM_OVER_CAPACITY` (`capacity.ts:131`). `planSlots` drops pinned categories but not existing ones, so
nothing in code catches the duplicate.

**Fix (prompt, $0 before P2).** Narrow the trigger and defer to `:128`, for example:

> "named" is true for every object category the user explicitly asks to add (not one they already have in "existing" or
> "pinned", and not one they reject); a named item is always planned and is mustHave: true. Items you add on your own have
> named: false. …capacity sentence unchanged…

Then do the following:
- update the RULE constant in `stages.spec.ts:422`;
- re-take the prefix hashes;
- record the wording change against spec 4.6.2.2, which currently has the narrower risk verbatim.

This does not weaken the owner's decision. Items the user asks for stay `named`, `mustHave` and kept.

### F2. Low (API): `named` is not limited to objects in code

`apps/api/src/ai/propose/slots.ts:104`.

Q8 says `named` is for objects only. The prompt says "object category", but nothing stops Haiku from writing `named: true` on
`parke` or `boya` ("parke istiyorum"). Code then sets `mustHave: true` on a surface slot. That protects the surface in
`minimumTotal` and `OVER_BUDGET` and moves it up in the slot cap. The warning is unaffected, because it filters on `OBJECT`.

**Fix:** use `const named = !surface && (s as { named?: unknown }).named === true;`. It costs $0, needs no prefix change, and
keeps `named` precision and recall in P2 about objects only. Add one `slots.spec.ts` case.

### F3. Low (prompt): pinned items are not mentioned in the capacity sentence

`apps/api/src/ai/propose/stages/brief.ts:130`.

The warning counts pinned floor products (`capacity.ts:135`), and a pinned slot is `named` in code (`pinned.ts:26`). The
sentence tells the model "when the **named** items already reach it". The model never plans pinned categories (`:128`), so it
may not count them against `floorItems`, and in a room with pinned furniture it may add extras.

**Fix (optional, fold into F1's edit):** "when the named and pinned items already reach it". Report-only effect, because no
guard ships.

### F4. Low (API): `roomCapacity` now runs in every mode

`apps/api/src/ai/propose/pipeline.ts:349`.

Before this change it ran only in FULL_ROOM, inside `compactPlan`. It now also runs in PLACE_ONLY, which has no brief, no
warning and no tight trigger, so the raster estimate there is wasted work. It also adds a new, if unlikely, failure point on
odd polygons to a mode that never needed it.

**Fix:** use `const capacity = mode === 'PLACE_ONLY' ? null : roomCapacity(...)`, with the two FULL_ROOM uses non-null and
PICK_ONLY keeping the guide. Alternatively, accept this and note it in the validation.

### F5. Low (product question): the capacity guide also shapes PICK_ONLY briefs

`pipeline.ts:362`.

Block 1 carries `capacity` in PICK_ONLY. The validation says this is intended ("every mode with a brief"), and 4.6.2.2 does
not restrict it by mode. PICK_ONLY places nothing, though (re-review 2: "CRAMPED does not apply"), so the "add no floor-standing
extras" sentence trims a shopping list for a layout reason.

**Ask the owner or orchestrator:** omit `capacity` in PICK_ONLY. This is a block 1 change, so the prefix hash is untouched. If
the current behaviour is kept, state it in the spec.

### F6. Low (pre-existing, watch item): two paths still drop a named slot

These paths do not contradict decision 5, which is about capacity, but they are not "always kept":
- `yieldsToBed` (`pipeline.ts:238`, `:453`) drops a non-pinned `yatak-basligi` as `BED_HAS_HEADBOARD` when the band is
  exceeded and there is a bed, even when the headboard is `named`. Consider `&& !slot.named`, or record it as an accepted E9g
  residual.
- A4 selection may answer `none` for any slot (`NOT_SELECTED`), named included. This was already true for `mustHave`.

The item-quota and slot-cap trims of `mustHave` slots are plan limits (`maxNewItems`), which is expected.

Recommendation: list both in the P2 report's "named lost" attribution, so a named loss is not blamed on the solver.

### F7. Low (tests): three spec 4.6.2.5 cases are missing

`pipeline.spec.ts:2002-2045`.

- **PLACE_ONLY never fires** (the spec says "PLACE_ONLY or PICK_ONLY"). Only PICK_ONLY is tested. It is trivially true, since
  the `mode === 'FULL_ROOM'` guard applies and the plan is empty. A one-line PLACE_ONLY run with a pinned floor product would
  lock it.
- **A pinned floor product counts** toward the warning. No test pins anything.
- **"Otherwise plans are byte-identical"** (slots.spec). This is covered by the `e9e-* --expect-identical` 495/495 replay in
  the validation, not by a unit test. That is acceptable, but say so in the validation.

The existing tests do assert what they claim:
- the boundary at N = 9 is tested at 9 (no fire) and 10 (fire);
- optional extras do not count;
- named but not mustHave counts;
- `itemIds: []`;
- no `ROOM_FULL`;
- the sehpa request count is preserved;
- block 1 `capacity` is present, and the brief text is kept out of block 1;
- the EXAMPLE validates against the schema;
- `named` is required.

### F8. Nit (web): the line has no warning semantics

`apps/web/src/editor/sheets/AiReview.tsx:474`.

It is a plain `<p class="text-xs text-ink-500">`, the same pattern as the `repairSkipped` line. That fits the neutral wording
(R2-4) and renders together with the review, so no live region is needed. If the team wants it read as a warning, the following
options would announce it as one without visual change:
- a visually hidden prefix (`sr-only` "Uyarı:");
- `role="note"`.

Unknown codes are ignored: the test asserts that `SOME_FUTURE_CODE` never renders.

## Spec conformance summary

| Item (4.6.2 / 11c) | Status |
| --- | --- |
| Required `named: z.boolean()`, snapshot, 0 optional / 0 union | OK |
| Merge ORs `named`; pinned → named; cached brief without field → false | OK (`slots.ts:104,117`, `pinned.ts:26`) |
| `mustHave ||= named` before every downstream user (budget, `minimumTotal`, slot cap, quota, density `keep`, importance via `keep`) | OK, set in `planSlots`, the only place `PlanSlot.mustHave` is created for brief slots |
| EXAMPLE `named` (kanepe true, others false) and validates | OK |
| One prompt line, verbatim spec text, objects-only wording | OK as specified; F1/F3 wording risk |
| Block 1 `capacity {band, usableFloorM2, floorItems}`, server values only | OK |
| One capacity (frozen a = 2.5) for guide, warning, tight trigger | OK (`pipeline.ts:349`, used at `:362,:391,:394`) |
| Warning FULL_ROOM only, `named \|\| mustHave` + pinned floor, `>` N, `itemIds: []`, nothing removed | OK |
| Receipt schema unchanged | OK |
| Web line, tr/en texts, unknown codes ignored, both locales tested | OK |
| Mobile uses the same bundle | OK (no mobile change needed) |

## Review fixes (implementer, 2026-11-01)

- **F1 + F3: one prompt edit** of the same rule line, with the narrowed trigger and "named and pinned" in the capacity sentence:
  > - "named" is true for every object category the user explicitly asks to add (not one they already have in "existing" or
  > "pinned", and not one they reject); a named item is always planned and is mustHave: true. Items you add on your own have
  > named: false. "capacity.floorItems" is about how many floor-standing items the room holds comfortably; when the named and
  > pinned items already reach it, add no floor-standing extras of your own.
  - The RULE test is updated.
  - Final prefix sha256 `f02aa39e…c8be`. Against HEAD the prefix differs in exactly the rule line and the EXAMPLE line; the
    schema hash is unchanged.
  - The wording against spec 4.6.2.2 is recorded in the validation doc.
- **F2:** `named` is for objects only in code; slots.spec case added.
- **F4:** no `roomCapacity` in PLACE_ONLY.
- **F5 (orchestrator):** no `capacity` in PICK_ONLY block 1; tested.
- **F6:** `yieldsToBed` is unchanged (owner decision E9g). The P2 "named lost" attribution categories are listed in the
  validation doc: E9g headboard, A4 `none`, and the solver and the others.
- **F7:** new tests for a pinned floor product in the warning, PLACE_ONLY never warning, and PICK_ONLY without capacity.
  Byte-identity is covered by the `--expect-identical` replay.
- **F8:** `role="note"` on the web line.

Checks:
- api `vitest run src/ai`: 47 files, 883 passed; `tsc` clean.
- Web `AiSheet.test.tsx`: 56 passed; web `tsc` clean.
- `e9e-* --expect-identical`: 495/495.
