# AI-07 E10e-b validation: `named`, the one brief prompt change, block-1 capacity, `ROOM_OVER_CAPACITY`

Spec: `AI-07-E10-spec.md` revision 2:
- 4.6.2;
- section 11c R2-4, R2-5 and R2-7;
- Q21-Q23.

Base: `feature/ai-assistant` `6a281ea7` (E10e-c committed); the work is uncommitted. Implementation: Claude sub-agent.

What was not done: no paid call (P2 is separate), no `pnpm install`, no `git stash`, no commit. Nothing under `out/` was written;
the replays write to the scratchpad.

## Changes

1. **Brief schema** (`stages/brief.ts`). `BriefSlotSchema` gains a required `named: z.boolean()`.
   - The provider schema stays at **0 optional and 0 union parameters**. The `stages.spec.ts` assertion is unchanged, against
     the measured limits of 10 optional and 0 union parameters (`provider-schema.ts`).
   - The snapshot was updated deliberately. Its only diff is the `named` property and its entry in `required` (below).
2. **The one prompt change** (`briefPrefix`): one new rule line after the count/priority/mustHave rule, and the EXAMPLE gains
   `named` (`kanepe` true, `hali` and `parke` false). Exact diff of the rendered prefix:

   ```diff
   @@ line 5 @@
    - "count" is the number of identical items (1 to 8). "priority" is 1 to 5, 5 = essential. "mustHave" marks what the room cannot do without.
   +- "named" is true for every object category the user explicitly names or asks for; a named item is always planned and is mustHave: true. Items you add on your own have named: false. "capacity.floorItems" is about how many floor-standing items the room holds comfortably; when the named items already reach it, add no floor-standing extras of your own.
   @@ EXAMPLE OUTPUT @@
   -..."slots":[{"category":"kanepe",...,"mustHave":true,"colours":[]},{"category":"hali",...,"mustHave":false,"colours":[]},{"category":"parke",...,"mustHave":false,"colours":[]}]...
   +..."slots":[{"category":"kanepe",...,"mustHave":true,"named":true,"colours":[]},{"category":"hali",...,"mustHave":false,"named":false,"colours":[]},{"category":"parke",...,"mustHave":false,"named":false,"colours":[]}]...
   ```

   - The prefix contains no capacity number. N is per room and travels in block 1, so the model never sees a constant `a`.
   - Prefix sha256: `f779baef…a937` → `9857e6cd…92f9`. Provider schema hash: `d605d910…34cc` → `39f3481d…4f9e`.
   - `diff` of the old and new prefix text shows exactly these two hunks.
3. **Block 1** (`briefMessage`). It gains `capacity: { band, usableFloorM2, floorItems }`.
   - The values come from `roomCapacity(room, working, dims)` with the **frozen** `CAPACITY_RULE` a = 2.5 (R2-5). The provisional
     2.0 no longer exists in code.
   - They are server values only; the untrusted block is unchanged.
   - The pipeline computes one `capacity` per proposal and uses it for:
     - the guide, in FULL_ROOM and PICK_ONLY (every mode with a brief);
     - the warning;
     - the E10e-c tight trigger (before, `compactPlan` computed it again).
4. **Brief cache key.** The cache key is built from the prefix hash, the schema hash and the messages. All three change, so
   every brief is bought again in P2, as planned (P2 adds new cache files; the frozen index is untouched).
5. **`named` in the plan** (`slots.ts`, `pinned.ts`).
   - `PlanSlot.named` (required).
   - A brief slot without the field (cached briefs, the frozen index) reads `false`.
   - Code enforces **`mustHave ||= named`**. So `minimumTotal`, the `OVER_BUDGET` order, the slot cap, the item quota and the E9e
     density `keep` never treat a named item as optional.
   - The merge ORs `named`. Pinned slots are `named: true`.
6. **Warning `ROOM_OVER_CAPACITY`** (`capacity.ts` `requestedFloorItems`, `pipeline.ts` `respond`).
   - FULL_ROOM only.
   - It fires when the requested floor-object instances exceed `capacity.floorItems`:
     - requested = OBJECT slots that are not openings, named or must-have, in a `FLOOR_OBJECT_CATEGORIES` category;
     - plus one per pinned floor product.
   - The entry is `{ code, itemIds: [] }`. No new fields are added (Q23); the receipt's `warnings[].code` is already a free
     string.
   - Nothing is removed for it (Q22).
7. **Web** (`AiReview.tsx`).
   - One neutral line (`data-testid="ai-over-capacity"`) beside the `REPAIR_SKIPPED` line, from
     `editor.ai.warnings.ROOM_OVER_CAPACITY`.
   - tr: "Oda bu kadar eşya için küçük; yerleşim kalabalık görünebilir."
   - en: "This room is small for this many items; the layout may feel crowded." (R2-4)
   - Unknown codes stay silent.
   - `apps/mobile` has no AI review code of its own; it uses the same WebView bundle (R2-7).

## Tests

- **`stages.spec.ts`.**
  - Brief snapshot updated (`named`), and 0 optional / 0 union still asserted.
  - New tests:
    - `named` is required and a boolean (missing → reject, `'yes'` → reject);
    - the prefix contains the rule exactly once and is byte-stable;
    - the **EXAMPLE parsed out of the prefix validates against the brief schema**, with `named` true for `kanepe` only;
    - block 1 carries `capacity`, no brief text enters block 1, and without `capacity` block 1 is unchanged.
  - Fixtures gained `named`.
- **`slots.spec.ts`** (new tests):
  - `named` merges by OR and implies `mustHave`;
  - a brief without the field reads `named: false` and keeps `mustHave` as written;
  - a pinned slot is `named` and `mustHave`.
- **`pipeline.spec.ts`** (new tests, living room: 22.5 m² usable, N = 9):
  - Firing:
    - 1 + 8 requested = 9 does not fire;
    - 1 + 8 + 1 = 10 fires, with `itemIds: []`;
    - with the 8 coffee tables optional, 1 + 1 does not fire;
    - with them named and not must-have, it fires (named ⇒ mustHave).
  - It removes nothing: all 8 coffee-table instances are requests or solver results, and there is no `ROOM_FULL`.
  - PICK_ONLY never fires, and its block 1 carries `capacity.floorItems` = 9.
  - Test brief fixtures (`briefOut`, the eval `support.ts`, `contract-fixture.ts`, and the slot helpers) gained `named: false`.
- **Web `AiSheet.test.tsx`** (2 new tests):
  - with `ROOM_OVER_CAPACITY` and an unknown `SOME_FUTURE_CODE`: the one line renders, the unknown code is ignored, and both
    locales carry the exact texts;
  - without the warning, no line renders.

**Runs.**
- api `vitest run src/ai`: **47 files, 881 passed** (871 before).
- api `tsc --noEmit` (including `test/`) is clean.
- Web `AiSheet.test.tsx`: **56 passed**.
- Web `tsc -p tsconfig.app.json --noEmit` is clean.

**$0 checks.**
- **Prefix and cache key.** The prefix and the provider schema each changed once (hashes above). The rendered-prefix diff is
  exactly the one rule line plus the EXAMPLE line, so every cache key changes. No provider call was made.
- **EXAMPLE.** It validates against the brief schema (test above).
- **Frozen-index replays unchanged.** `planSlots` on cached briefs reads `named: false`, so `mustHave` is unchanged.
  - `e9e-* --gate --expect-identical`: 495/495, exit 0.
  - `e9c0-* --density --importance --gate`: exit 0. The E9e density drop is 4 inputs / 4 instances, and the essential trades
    are 2, as before.

## Deviations and notes

1. **The warning counts pinned floor products once each**, by category from `input.pinned`, as spec 4.6.2.4 says. The eval pins
   nothing.
2. **`requestedFloorItems` reads `mustHave || named`.** After `planSlots` it is the same as `mustHave`; `named` is kept explicit
   for callers outside `planSlots`.
3. **Q21 (core optional floor extras per band, before and after) is not reported here.** It needs P2's new briefs. The "before"
   side is in `AI-07-E10e-a-validation.md` (brief-cache audit), and the P2 report computes the "after".
4. **Prompt wording** is the spec's 4.6.2.2 text verbatim, as one rule line in the rules list.

## Review fixes (`AI-07-E10e-b-review.md`, approve with one change before P2)

**F1 + F3 — one prompt edit.** It changes the same rule line as above; no other prefix text changes. The final line is:

```
- "named" is true for every object category the user explicitly asks to add (not one they already have in "existing" or "pinned", and not one they reject); a named item is always planned and is mustHave: true. Items you add on your own have named: false. "capacity.floorItems" is about how many floor-standing items the room holds comfortably; when the named and pinned items already reach it, add no floor-standing extras of your own.
```

**Wording against spec 4.6.2.2.** The spec text is verbatim except for two edits:
- "explicitly names or asks for" becomes "explicitly asks to add (not one they already have in "existing" or "pinned", and not
  one they reject)". This is F1: a named category must not contradict the rule "never plan a category the user already has"
  or a negation such as "televizyon istemiyorum".
- "when the named items already reach it" becomes "when the named and pinned items already reach it". This is F3: the
  warning counts pinned floor products.

**Hashes.**
- HEAD (`6a281ea7`) prefix sha256: `f779baef…a937`.
- First E10e-b wording: `9857e6cd…92f9`.
- **Final: `f02aa39e…c8be`.**

The final prefix differs from HEAD in exactly the two hunks (the rule line and the EXAMPLE line). The provider schema is
unchanged by the review edit (`39f3481d…4f9e`, 0 optional and 0 union parameters).

**Other fixes.**
- **F2.** `named` is for objects only in code: `named = !surface && named === true`. A surface slot marked `named` keeps
  `mustHave` as the model wrote it. Test added.
- **F4.** No `roomCapacity` in PLACE_ONLY; the capacity is `null` there.
- **F5 (orchestrator decision).** PICK_ONLY block 1 carries **no** `capacity`; FULL_ROOM block 1 carries it. This is a block-1
  change only, so the prefix is unaffected. Tested.
- **F6.** The owner's E9g decision stays: a separate headboard next to a bed is skipped even if named; `yieldsToBed` is
  unchanged. **The P2 report attributes every "named lost" item** to one of:
  - (a) E9g headboard: `BED_HAS_HEADBOARD`, a non-pinned `yatak-basligi` beside a bed;
  - (b) A4 selection `none`: `NOT_SELECTED`;
  - (c) the solver and the others: E10b trades, `NO_FIT`, and plan limits from the item quota and slot cap (`QUOTA_ITEMS`,
    `TOO_MANY_SLOTS`).

  So no named loss is blamed on the solver when it came from (a) or (b).
- **F7.** New tests:
  - a pinned floor product counts toward the warning (9 → 10 with a pinned TV unit);
  - PLACE_ONLY never warns and makes no brief call;
  - PICK_ONLY never warns and has no capacity in block 1;
  - FULL_ROOM block 1 equals `{ band: '18-26', usableFloorM2: 22.5, floorItems: 9 }`.

  "Otherwise plans are byte-identical" is covered by the `e9e-* --expect-identical` replay (495/495), not by a unit test.
- **F8.** The web line has `role="note"`.

**Checks.**
- api `vitest run src/ai`: 47 files, **883 passed**.
- api `tsc` is clean.
- Web `AiSheet.test.tsx`: 56 passed.
- Web `tsc -p tsconfig.app.json` is clean.
- `e9e-* --gate --expect-identical`: 495/495, exit 0.

## Files

- Changed (api):
  - `apps/api/src/ai/propose/stages/brief.ts`
  - `apps/api/src/ai/propose/stages/__snapshots__/stages.spec.ts.snap`
  - `apps/api/src/ai/propose/stages/stages.spec.ts`
  - `apps/api/src/ai/propose/slots.ts`
  - `apps/api/src/ai/propose/slots.spec.ts`
  - `apps/api/src/ai/propose/pinned.ts`
  - `apps/api/src/ai/propose/capacity.ts`
  - `apps/api/src/ai/propose/pipeline.ts`
  - `apps/api/src/ai/propose/pipeline.spec.ts`
  - `apps/api/src/ai/propose/__fixtures__/contract-fixture.ts`
  - `apps/api/src/ai/eval/support.ts`
- Changed (web):
  - `apps/web/src/editor/sheets/AiReview.tsx`
  - `apps/web/src/editor/sheets/AiSheet.test.tsx`
  - `apps/web/src/i18n/locales/tr.json`
  - `apps/web/src/i18n/locales/en.json`
- New: this file.
- Scratchpad: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10eb/`
  - `prefix-before.txt` and `prefix-after.txt`;
  - `hashes-*.json`;
  - the `gate*` replays.
