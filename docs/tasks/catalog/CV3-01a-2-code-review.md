# CV3-01a-2 — Independent code review

Scope: `git diff 9a179dd..94cc423` (5 commits: fb3243b, 59aaff7, c3ee9f5, 17e9557, 94cc423) against
[CV3-01a-contracts.md](CV3-01a-contracts.md) Parts B (§4), C (§5), D (§6), E (§7), F (§8), §9 and §11.
Reviewer: independent code-review sub-agent, 2026-10-30. Read-only except this file.

## Verdict: APPROVE WITH CHANGES

With the flag off (the default everywhere) the change is safe: the schema is additive, legacy scenes parse
unchanged, the capability guard runs in the order the spec gives, `check` uses `safeParse`, the web declares an
empty capability set and stops autosave on 409, and every size read I could find in the engine and editor goes
through `itemDims` / `effectiveProduct` / `itemRootGeometry`. Three contract-level gaps (F1–F3) should be closed
before 01a is accepted, because 01b/03 will build on these exact functions. None of them can be triggered in
production today: the flag is off, no template exists (422 `CONFIG_TEMPLATE_UNKNOWN`), and the web cannot save CV3
content (empty `SUPPORTED_SCENE_CAPABILITIES` → 409).

### Checks run by the reviewer (real output)

| Command | Result |
|---|---|
| `packages/scene-schema: npx vitest run` | 12 files, 181 passed, 1 expected fail (the `it.fails` payload test) |
| `packages/scene-engine: npx vitest run` | 41 files, 677 passed |
| `apps/web: npx vitest run` (full suite) | 109 files, 1074 passed, 1 skipped |
| `apps/api: npx vitest run src/rooms/designs-capabilities.spec.ts` | 11 passed |
| `tsc --noEmit` in `apps/web` and `packages/scene-engine` | clean (no output) |
| Payload measurement (temporary copy of `payload.test.ts`, removed after) | worst case **126,119 B**; without CV3 **85,211 B**; with runs only **88,139 B** |
| zod 4.6.1 probe: `z.record(key, z.number()).safeParse(JSON.parse('{"__proto__":1,"a":2}'))` | `success: true`, keys `["a"]`: zod silently drops `__proto__`, so the `z.custom().pipe()` pre-check is needed and correct |

Not run: `apps/api/test/custom-furniture-guard.e2e.ts` (needs the isolated DB stack).

### What is good

- `effectiveProduct` returns the same object when there is no config (`itemDims.ts:31-42`), so memoised selectors
  and `useEditorStore` subscriptions stay stable. This was thought through properly.
- The `__proto__` handling is correct and the reason is documented (zod drops the key silently; verified above).
  `constructor` / `prototype` are caught by the key refine; `Object.hasOwn` in `resolveConfig` closes the
  inherited-key path as well (`config.ts:74`, with a test).
- The guard order in `save` and `check` matches §6: parse → room → capabilities over stored ∪ submitted → flag →
  quota → `validateScene` (`designs.service.ts:185-201`, `:313-331`). The header transport keeps old APIs safe.
- Run-owned items are skipped in `reprojectWallItems`, `repairDetachedWallItems` and `pinFixedItems`
  (`wallReproject.ts:168`, `:264`; `mountRules.ts:114`). That is the right default before 03.
- The payload test is honest: `it.fails` records a real 126 kB measurement and does not hide it.
- `changedCustomFurniture` compares with key-sorted JSON, so the comparison does not depend on key order.

## Findings

### F1 (MAJOR) Part F is not resolved: the worst-case body is over the limit, and a route-scoped parser has a Nest trap

Evidence: `packages/scene-schema/src/payload.test.ts:56-58` (`it.fails`); the measurement is 126,119 B against
Express's 100 kB default (`apps/api/src/main.ts` sets no limit). Today's paid-plan worst case without CV3 is
already 85 kB, so lowering `RUN_ITEM_LIMIT` cannot fix it (8 runs alone reach 88 kB). §8 says 01a must decide.

Recommendation: **256 kB (262,144 B) for JSON bodies under `/api/v1/designs` only**; keep 100 kB everywhere else.
126 kB is 48% of that. The rest leaves room for slotted appliances once they are capped (F2: about 60 × 250 B =
15 kB), CV2-04/CV2-10 scene fields, and float noise. Validation cost stays bounded: about 800 items at most.

Where and how (`apps/api/src/main.ts`):

```ts
import { json, urlencoded } from 'express';
export const DESIGN_BODY_LIMIT = 256 * 1024; // shared with payload.test.ts (move to a small constants module)

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
// before configureRouting / listen:
app.use('/api/v1/designs', json({ limit: DESIGN_BODY_LIMIT }));
app.use(json({ limit: '100kb' }));
app.use(urlencoded({ extended: true, limit: '100kb' }));
```

Use `bodyParser: false` with explicit global parsers. Do **not** just add one path-scoped `express.json()`.
Nest 12's `ExpressAdapter.registerParserMiddleware` skips its own global parser when any layer's handler is named
`jsonParser` (`node_modules/.../@nestjs/platform-express/adapters/express-adapter.js:232-241`, `isMiddlewareApplied`
at `:391-396`). A path-scoped `express.json()` is named `jsonParser`, so every other route would lose JSON parsing.
The second parser is skipped for design requests because body-parser returns early when `req._body` is set.
Nothing in the API uses `rawBody` today (I checked), so explicit parsers lose nothing.

Tests: turn `it.fails` into `it` and assert `< 0.9 × DESIGN_BODY_LIMIT` with slotted appliances in the fixture;
an e2e test where a 130 kB `PUT /designs/:id` is accepted, a 300 kB one is 413, and a 101 kB body on a non-design
route is still 413 while a small one parses. Also check the shape of the 413 response (body-parser errors happen
before Nest's filter) and map 413 to a clear message in the web save error path. The Caddyfile sets no
`request_body` limit, so nothing upstream needs changing.

### F2 (MAJOR) Slotted items are free and have no cap, so the placement quota can be bypassed (implementer choice 5)

Evidence: `placementCount` excludes every item with `slot` (`customFurniture.ts:110-117`). `rawIssues` caps only
run-owned items (`:79-85`), and `SceneDocumentSchema.items` has no `.max` (`scene-schema/src/index.ts:518`).
`SLOT_HOST_INVALID` checks only that the host exists, is configured and is not slotted. Nothing limits how many
guests one host has, or what kind of product a guest is. Once a configured host can be saved (01b + flag), a
free-plan client calling the API directly can add any number of ordinary products with
`slot: {hostItemId: <module>, key: 'x'}`, and none of them count. F1's larger body limit makes this worse.

Fix in 01a (so the contract is right before 01b):
- count slotted items in the custom-item cap. Either rename the counter (e.g. `customItemCount` = run-owned ∪
  slotted, still code `RUN_ITEM_LIMIT`) or add a `SLOT_LIMIT`;
- add a BLOCK when two guests share one `(hostItemId, key)` (e.g. reason `slot-occupied` under
  `SLOT_HOST_INVALID`);
- record for 01b: `key` must be a slot the host's template revision declares, and the guest's category must fit
  the slot (appliance or sink).

The §9 owner decision ("slotted appliances are free") still holds; the cap is what keeps it bounded.

### F3 (MAJOR) A configured item's config survives a product swap and is then treated as unchanged (implementer choices 2 and 7)

Evidence:
- `changedCustomFurniture` keys an item by `[config, runId, slot]` only (`customFurniture.ts:126`), not by
  `productId`.
- `replaceItem` builds `next = { ...item, productId: product.id, ... }` (`editor.store.ts:2185-2192`), so it keeps
  `config`, `runId` and `slot`. `swapFamilyMember` goes through it or through `remountForSwap`.
- `replaceItem` also places a wall item with the **new product's catalogue size** (`geometricSize(product)`,
  `:2155`, `wallMountPoint` `:2169`). After the commit, the kept config defines the size, so the position no
  longer matches the size.

Effect: a module's config (a `templateRev` of template A) moves onto product B, and the server sees "unchanged
CV3 content". It skips `FEATURE_DISABLED` with the flag off, and from 01b it would skip template resolution. A
run-owned item swapped this way stays in the run as a different product.

Choice 2 (moving a configured item is not a change) is correct. The change key just needs the product too.

Fix:
- `customFieldsOf = (item) => stable([item.productId, item.config, item.runId, item.slot])`, with a test:
  same config, different `productId` → changed.
- In the editor, `replaceItem`, `swapFamilyMember` and `remountForSwap`/`setItemAnchor` refuse items with
  `config`, `runId` or `slot` (a new reason key such as `editor.customFurniture.swapRefused`) until 03 defines a
  configured swap. Do not strip the fields silently: a run-owned module must not quietly leave its run. Add tests.

### F4 (MINOR) `features` drops out of the design query cache after the first save

Evidence: only `get` returns `features` (`designs.service.ts:120-131`). `useSaveDesign.onSuccess` writes the save
response (a `DesignSaveResult` without `features`) over the `['design', id]` cache (`editor.api.ts:183`). From
05a, anything reading `design.features.customFurniture` from that query sees `undefined` after the first autosave.
Fix: return `features` from `save` as well (make `DesignSaveResult` carry it, or have `save` return `DesignDetail`),
or merge in `onSuccess` (`setQueryData(key, (prev) => ({ ...prev, ...data }))`). Add a test.

### F5 (MINOR) The editor validates without the custom-furniture baseline (implementer choice 4)

Evidence: `validateEditorScene` passes `previousAnchors` and `previousSurfaceBindings` but not
`previousCustomFurniture` (`editor.store.ts:592-606`). A stored scene that already has e.g. a `RUN_UNKNOWN` shows
a BLOCK badge in the editor, while the server only warns and saves. That is harmless in 01a (the web cannot save
CV3 scenes), but 03 would find it the hard way. The store already has the pattern: add `customFurnitureBaseline`
set in `load` / `markSaved` next to `validationBaseline` (`:188`, `:1491`) and pass it through. It is about five
lines; I recommend doing it now, not deferring it.

### F6 (MINOR) `filterSceneItems` leaves dangling corner references (implementer choice 11)

Evidence: `sceneFilter.ts:20-22` drops emptied runs but keeps `corner.runId` on the surviving run that points at a
dropped one. The doc comment (`:1-4`) promises "without leaving dangling custom-furniture references". The public
share is not validated, so nothing breaks today, but 03's corner rendering would get a reference that resolves to
nothing. Fix: after filtering, remove `corner` from runs whose `corner.runId` is gone, and add a test. Leaving the
lighting references dangling is acceptable: the old raw filter already did that, and lighting is not CV3 content.

### F7 (MINOR) Configured items render the template GLB at its own size while plan and collision use the config (implementer choice 8)

Evidence: `PlacedItemMesh.tsx:126-128` chooses the GLB from `currentValidatedAsset` / `asset`.
`effectiveProduct` keeps `glbUrl` and clears only the bounds, so a 0.9 m module draws a 0.6 m model inside a 0.9 m
selection and collision box. Not reachable in 01a. A one-line guard makes it consistent until 02 builds the
geometry: when `props.item.config` is set, use `glbUrl = null`, so the proxy box at the configured size is drawn.

### F8 (MINOR) The guard test is weaker than it looks

Evidence: `itemDims.guard.test.ts:16`, `:20-49`, `:71`.
- It counts per file, so a new size read can replace a removed allowed read and the count still matches.
- The regex misses `products[x?.productId ?? '']`. `FloorPlanView.tsx:55` is such a read: a name only, so it is
  harmless, but it is not seen. It also misses local-variable and destructured keys (`products[pid]`) and
  `.find((p) => p.id === item.productId)`.
- Any line that contains `effectiveProduct(` is exempt in full, so a second lookup on the same line is hidden.
- `ROOTS` leaves out `apps/api`, `apps/mobile` and `apps/worker`. The server reads sizes only through
  `validateScene` today, but nothing keeps it that way.

Fix: allow-list by `file + trimmed line text`, not by count. Widen the key regex to something like
`/\[[^\]]*\bproductId\b[^\]]*\]/`. Exempt only the match inside the `effectiveProduct(...)` call. Add `apps/api/src`
to `ROOTS`.

### F9 (MINOR) The parity test does not cover two of the surfaces §5 lists

Evidence: `itemDims.parity.test.tsx` covers the 2D plan, editor validation and the height control.
`itemDims.test.ts` covers `validateScene`, `wallMountPoint`, pinning, surface support and lights. The measurement
overlay (`SpacingLines` outline, `MeasurementOverlay.tsx:193`) and the editor recess selectors (`recessGuestIdsOf`,
`selectRecessPreview`) have no 0.6 m vs 0.9 m case. Add both.

### F10 (MINOR) An outdated build finds out only after the user has edited

Evidence: `EditorPage.tsx:69-92`. The 409 path is correct (autosave stops, further saves are refused, and there is
a reload button that really reloads, `EditorShell.tsx:195-199`). But an old cached bundle that opens a CV3 design
lets the user edit, and those edits are lost on reload. Suggestion: at load, if
`requiredSceneCapabilities(scene)` is not a subset of `SUPPORTED_SCENE_CAPABILITIES`, open read-only and show the
same "Uygulama güncellendi, sayfayı yenileyin" notice. Optional for 01a; useful before 03 ships.

### F11 (MINOR) `resolveConfig` details

Evidence: `config.ts:47`, `:54-58`.
- A `standard` size is accepted before the range check, so a standard size outside `[min, max]` passes.
  Either check the range first, or have 01b validate revisions so that `standard ⊂ [min, max]`.
- The `EPSILON = 1e-6` comment says "millimetre-level"; 1e-6 m is 1 µm. Fix the comment, or use 5e-4 if
  millimetre tolerance is the intent.
- A declared option with no `default` that the config leaves out is neither rejected nor filled. 01b should
  decide whether such options are required.
- `revision.productId` is never compared with the item's product. Document that the caller must match them, or
  take `productId` as a parameter.

### F12 (MINOR, nit) The cost total is quietly short for configured items

Evidence: `cost.ts:72-73`. Configured items are left out of `lines`, `vendors` **and** `unpriced`, so the total is
low with no sign of it. This follows the spec ("01b adds `configuredLines`") and is unreachable in 01a. It is
recorded so 01b does not ship configured modules without `configuredLines` or an `unpriced` entry.

## Implementer's flagged choices: summary

| # | Choice | Judgement |
|---|---|---|
| 2 | Moving a configured item is not a change | Agree, but the change key must include `productId` (F3). |
| 4 | Web does not pass the stored baseline | Acceptable in 01a; cheap to fix now (F5). |
| 5 | Slotted items uncounted, no cap | Not acceptable as the contract: quota bypass (F2). |
| 7 | `replaceItem` / family swap keep config/runId/slot | Not acceptable: refuse the swap for CV3 items (F3). |
| 8 | Template GLB unscaled, proxies/plan at config size | Acceptable short-term; render the proxy when `config` is set (F7). |
| 11 | `filterSceneItems` leaves corner/lighting refs | Fix corners (F6); lighting is pre-existing, accept. |
| Part F | 126 kB vs 100 kB | Use a route-scoped 256 kB limit via `bodyParser: false` + explicit parsers (F1). |

## Next steps

Fix F1–F3 (each with the tests named above), preferably F4–F6 too, since each is a few lines. Then turn
`it.fails` into `it` and re-run the four suites plus the guard e2e on the isolated stack. F7–F12 can be done in
01a or carried into 01b/02/03 as explicit tasks.
