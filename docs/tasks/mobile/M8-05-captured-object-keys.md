# M8-05 — Taxonomy keys on captured objects (additive schema, DTO, anchor-aware obstacles)

Status: open. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`. Runs after M8-03 is committed: it
uses the registry in `@keyif/scene-schema` (`taxonomy/`).

Read first:
- [M8-03-taxonomy-draft.md](M8-03-taxonomy-draft.md) §1.3 ("Captured-item record") and §3.1;
- [M8-03-taxonomy-constants.md](M8-03-taxonomy-constants.md) (the registry and its helpers);
- [M8-00-plan.md](M8-00-plan.md).

**Rules:**
- no new dependencies;
- no native changes and no Prisma migration (the room document is JSON);
- API e2e **only the isolated way** (DB `keyif_mobile_e2e`, Redis db 5, `docs/ops/mobile.md`);
- never start Metro or any server from this worktree;
- browser e2e only if the existing servers serve this worktree (they do not), so jest and vitest only;
- `/tmp/keyif-m8-05-*` paths;
- no `.expo` symlink or `.gitignore` edits;
- do not commit.

## Why
Captured objects carry RoomPlan's raw label today (`category: 'storage'`). Retyping (M8-06), colours (M8-08),
detection (M8-09) and product replacement need the canonical key, the anchor and where the item came from. The
walkway check also treats every captured box as a floor obstacle, including a wall-mounted TV or a wall cabinet.

**Scope note:** the editor-side M8 work is deferred (PR #18 closed). This task touches the contract, the API, the
mobile capture flow and the shared validation only. The web editor must keep working unchanged: it draws captured
objects as boxes and does not read `category`.

## Design

### Record (`CapturedObjectSchema`, additive, all optional)
| Field | Type | Meaning |
|---|---|---|
| `category` | string (existing) | **New data: a registry key** (`seating.corner_sofa`). Old documents keep their raw label (`sofa`). |
| `rawCategory` | string ≤ 40, optional | RoomPlan's (or later the detector's) label, lowercased, as today's `category`. |
| `attributes` | `Record<string, string>`, optional | RoomPlan attributes (`sofaType`, `chairType`, …), the same sanitized map as `meta.objects[i].attributes`. Limits: ≤ 8 entries; keys `^[a-zA-Z][a-zA-Z0-9]{0,31}$`; values `^[a-zA-Z0-9_]{1,32}$`. |
| `anchor` | `AnchorType`, optional | Where the item sits. Missing means "derive from the key" (below). |
| `source` | `'ROOMPLAN' \| 'DETECTOR' \| 'MANUAL'`, optional | How the item was found. Missing = ROOMPLAN for `source: CAPTURE` rooms. |

**Not in this task:**
- `colorHex` comes with M8-08, together with consent v3;
- confidence stays memory-only (`meta`), as in M8-04's privacy assertions;
- `userCorrected` keeps its meaning, and M8-06 sets it on retype.

### Reading any document: `toCaptureKey`
Add `toCaptureKey(category, attributes?)` to the taxonomy module:
- a registry key (`isCaptureKey`, through `resolveCaptureKey` for aliases and deprecated keys) gives that key;
- otherwise `roomPlanBaseKey(category, attributes)`, so legacy `sofa` gives `seating.sofa`, and garbage gives
  `unknown`.

The two legacy labels that are also keys (`storage`, `unknown`) mean the same thing either way.

Add `effectiveAnchor(object)`: `object.anchor ?? getCaptureKeyDef(toCaptureKey(object.category,
object.attributes)).defaultAnchor`.

### Anchor-aware obstacles (`packages/scene-engine/src/validation.ts`)
A captured object is a **floor obstacle** only when all three hold:
- it is `visible`;
- `effectiveAnchor(object) === 'FLOOR'`;
- its bottom `position.y` is below `CAPTURED_OBSTACLE_MAX_BOTTOM = 1.0` m. A box hanging higher, such as a
  wall cabinet RoomPlan calls storage, does not block walking.

Apply this one predicate to all three uses of `captured` (≈ 174):
- `CAPTURED_OVERLAP`;
- the clearance `neighbours`;
- the walkway obstacles.

WALL, CEILING and SURFACE items are not obstacles. Export the predicate (`isCapturedFloorObstacle`), so mobile and
web hints can reuse it later.

Behaviour change to note in the verification doc: legacy documents with a `television` (default anchor from the
registry) stop counting as an obstacle, and the TV unit under it still counts.

## What to build

### 1. Contract (`packages/scene-schema`)
- The four optional fields on `CapturedObjectSchema`, with the limits above. `SCHEMA_VERSION` does not change: the
  package says "additive only", and v1 documents stay valid.
- `CapturedObjectSourceSchema`, `toCaptureKey` and `effectiveAnchor`, exported.
- **Tests:**
  - a v1 document still parses;
  - a v1 document round-trips with the new fields;
  - the attribute limits;
  - `toCaptureKey` on every legacy label, on keys, on aliases and on garbage.

### 2. API (`apps/api`)
**`CapturedObjectInputDto`:**
- add `rawCategory?` (1–40), `attributes?` (object; validate the limits with a custom validator, the same style as
  `FiniteVec2Polygon`), `anchor?` (`IsIn` the four values) and `source?` (`IsIn` the three values);
- `category` stays a free string 1–40, so older app builds that send raw labels keep working;
- **one cross-field rule:** if `rawCategory` is present, `category` must be a registry key (`isCaptureKey`), else
  400 `VALIDATION_FAILED` with the usual shape. New builds always send both.

**`rooms.service.ts`:**
- copy the new fields through on capture (≈ 237);
- keep them through `shift` / update paths (≈ 263–325), which already spread objects, so verify.

**Other API work:**
- regenerate `@keyif/api-client`;
- the e2e (isolated) covers: legacy body accepted and stored unchanged; new body stored with all fields;
  `rawCategory` with a non-key `category` → 400; bad attributes → 400; unknown `anchor` / `source` → 400.

### 3. Mobile (`apps/mobile`)
**`normalizeCapture.ts`** (≈ 380–401), for each kept object:
- `category = roomPlanBaseKey(rawLower, attributes)`;
- `rawCategory = rawLower`;
- `attributes` = the sanitized map when present (v2 only);
- `anchor = getCaptureKeyDef(category).defaultAnchor`;
- `source = 'ROOMPLAN'`.

`meta.objects[i].attributes` stays as it is: M8-04 and the hints read it. The v1 and v2 golden fixtures update to
the new fields; keep the old expectations for counts and geometry.

**Every reader of the raw label switches to the key or `rawCategory`:**
- `scanHints.ts` (`'stairs'` ≈ 21, `'storage'` ≈ 44) compares `toCaptureKey(...)` with `structure.stairs` and the
  `storage` prefix (any `storage*`);
- `capture-review.tsx` ≈ 173/179 and `scan-summary.tsx` ≈ 50 show names through M8-03's `captureCategoryName`,
  with the same fallback to the raw label for unknown items;
- `summaryStorage.ts`, `flow.ts` and `store.ts`: check each use of `category` and keep counts identical. Grouping
  by kind in the review list is M8-06; here the list only shows the new names.

**Privacy:**
- the exact allowed body keys in `captureFlow.test.tsx` gain `rawCategory`, `attributes`, `anchor` and `source` on
  objects;
- `confidence`, `story`, `sourceId`, `openingEdited` and `meta` stay forbidden;
- add an assertion that `attributes` only ever holds the sanitized RoomPlan keys.

**Consent:** item types were already described as "furniture bounding boxes" plus category; the consent text does
not change in this task. M8-08 rewrites it to v3 and should name "item types and colours" explicitly. Add that
note to the M8-08 placeholder in `M8-qa-status.md`.

### 4. Web
No feature change. Run the editor tests that use captured objects (`capturedObjects.test.ts`,
`editor.store.test.ts`, `DimensionsTab.test.tsx`) and the typecheck. The extra fields must pass through save/load
untouched.

## Tests (summary)
- **scene-schema:** see §1.
- **scene-engine:**
  - a WALL TV, a CEILING lamp and a SURFACE vase are not obstacles;
  - a FLOOR box with bottom ≥ 1.0 m is not an obstacle;
  - a FLOOR sofa is an obstacle;
  - a legacy `storage` with no anchor is an obstacle;
  - a legacy `television` is not;
  - the existing walkway, overlap and clearance tests still pass.
- **API:** see §2.
- **Mobile:**
  - normalizer v1/v2 goldens;
  - `chair/swivel` → `office.chair` with `anchor` FLOOR;
  - `category` length always ≤ 40;
  - hints unchanged on the existing fixtures;
  - review and summary names in TR/EN;
  - the privacy allow-list.

## Verify
- Build order: `pnpm --filter @keyif/scene-schema build`, then `pnpm --filter @keyif/scene-engine build` (if
  consumers use its `dist`), then the rest.
- **scene-schema / scene-engine:** typecheck and tests.
- **API:** lint, typecheck, the isolated e2e (whole suite) and `api-client check`. Report the regenerated diff as
  expected, without committing.
- **Mobile:** eslint, typecheck, full jest and `expo export --platform ios|android|web` to
  `/tmp/keyif-m8-05-export`.
- **Web:** typecheck and the editor tests above.

Write `docs/tasks/mobile/M8-05-verification.md` with:
- the results;
- the obstacle behaviour change;
- the release order: the API before a mobile build that sends the new fields, because `forbidNonWhitelisted`
  rejects unknown keys.

## Architect review (must follow; overrides anything above)
1. **Obstacle predicate.** Legacy `sink` maps to `kitchen.sink` and `stove` to `appliances.hob`, and both are
   SURFACE-anchored, yet their RoomPlan boxes usually reach the floor. Use:

   ```ts
   visible && position.y < CAPTURED_OBSTACLE_MAX_BOTTOM /* 1.0 */
     && (effectiveAnchor === 'FLOOR' || position.y <= CAPTURED_FLOOR_TOUCH /* 0.15 */)
   ```

   - Apply it once where `captured` is built (`validation.ts` ≈ 174), so overlap, neighbours and walkway all follow
     it.
   - Tests: legacy `sink` and `stove` with bottom 0 are obstacles. A WALL TV and a SURFACE vase are not, with test
     boxes whose bottom is above 0.15 m.
2. **Do not send or store `attributes` in M8-05.**
   - Remove `attributes` from the schema, the DTO and the payload. They stay in `meta` and the summary, as today.
   - The consent text names only "walls, openings and furniture boxes" (`en.json` ≈ 921). The "plus category"
     claim in §3 is wrong; ignore it.
   - The key already carries the useful attribute information. Attributes may come with M8-08 and consent v3.
   - `captureFlow.test.tsx` ≈ 486 keeps forbidding `attributes`.
   - Add an **exact per-object key allow-list**: `category, rawCategory, width, depth, height, position, rotationY,
     visible, userCorrected, source`.
3. **No derived `anchor` at capture.** The normalizer leaves `anchor` out, and `effectiveAnchor` derives it on read.
   The schema and DTO keep the optional `anchor` field for later explicit rules or user actions (M8-06+).
4. **`toCaptureKey` order:**
   - if `isCaptureKey(c)`, `c` is an alias, or `c` contains `.` → `resolveCaptureKey(c)`;
   - otherwise → `roomPlanBaseKey(c.toLowerCase(), attrs)`.

   Test `washerdryer`.
5. **The API cross-field rule must be version-skew safe.** When `rawCategory` is present, accept if
   `category === 'unknown' || resolveCaptureKey(category) !== 'unknown'`, so a new child key from a newer app
   falls back to its prefix instead of a 400.
6. **One source of truth.**
   - Build `IsIn` values from `AnchorTypeSchema.options` and `CapturedObjectSourceSchema.options`.
   - Every DTO limit must be equal to or looser than the zod schema. Otherwise `RoomDocumentSchema.parse` in
     `buildDocument` (`rooms.service.ts` ≈ 318) throws a 500.
   - Record "never tighten these limits" in the verification doc: stored rooms are re-parsed on read
     (`rooms.service.ts` ≈ 156, 356; `designs.service.ts` ≈ 246).
7. **Update path e2e.** Capture with the new fields, PATCH the name and polygon, and assert the fields survive the
   shift. Keep the release order: API first.
8. **`scanHints` storage match** is `k === 'storage' || k.startsWith('storage.')`.
9. **Smaller items:**
   - `getCaptureKeyDef` uses a Map lookup;
   - a test checks that every registry key is ≤ 40 characters;
   - `rawCategory` gets `@Transform(({ obj, key }) => obj[key])`, against `enableImplicitConversion`;
   - `scan-summary.tsx` prefers `rawCategory` plus the summary attributes for names;
   - known limitation for the verification doc: old app builds show dotted keys raw;
   - the M8-08 note says consent v3 names "item types, details and colours".

## From the M8-03 code review (must follow)
10. **`storage` and `unknown` are both v1 labels and registry keys.** Records that have `rawCategory` are new data:
    treat their `category` as a key. Without `rawCategory`, it is a legacy label.
    - `toCaptureKey` and `captureCategoryName` take this into account. Accept an optional `rawCategory` argument,
      or take the object itself.
    - Then a v2 `storage` key never picks up a stale `storageType` from `meta` and shows "Raf".
    - Document that M8-06 must ignore or clear the RoomPlan attributes when a user retypes an item.
11. **Inputs are normalised** by the M8-03 helpers (`trim().toLowerCase()`). Detector labels in M8-09 go through
    `resolveCaptureKey`.
