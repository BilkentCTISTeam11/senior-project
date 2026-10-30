# CV3-01a-2 — API and security review

Reviewer: independent AppSec/API reviewer (Claude sub-agent), 2026-10-30.
Scope: API side of `git diff 9a179dd..94cc423` on `feature/cv3-01a` against `CV3-01a-contracts.md` Parts B, D, E, F
and §9: `designs.service.ts`, `designs.controller.ts`, `dto/room.response.ts`, `sharing.service.ts`,
`env.schema.ts`, `.env.example`, `infra/.env.production.example`, regenerated `packages/api-client`,
`designs-capabilities.spec.ts`, `custom-furniture-guard.e2e.ts`, `docs/ops/deploy-ai-server.md`. Pure helpers they call
(`scene-schema/src/capabilities.ts`, `scene-engine/src/customFurniture.ts`, `sceneFilter.ts`) were read too.

## Verdict: APPROVE WITH CHANGES

In 01a, with the flag off in production and no template revisions (every changed configured module is refused with
422 `CONFIG_TEMPLATE_UNKNOWN`), no API path can create stored CV3 content, so nothing below can be exploited on
`main` today. The save/check order, header parsing, the 409 no-write behaviour, the flag default, the public-share
filter and the deploy notes are correct. Two MAJOR findings are logic flaws in the shared helpers: the
"changed CV3 content" diff (F1) and the §9 placement count (F2). They become exploitable as soon as stored CV3 content
exists (01b with templates and the flag on, or a later flag-off period). Fix them in 01a-2 (they are small and pure)
or make them a hard entry gate of 01b. Do not enable `CUSTOM_FURNITURE_ENABLED` in any shared environment until both
are fixed.

## What was verified (no finding)

- **Order in save** (`designs.service.ts:178-302`): version check, then `safeParse` (400 `SCENE_INVALID`, ≤10
  issues), then room match, then the capability guard over `req(stored) ∪ req(submitted)` (`:200`, `:366-376`, 409
  `SCENE_CAPABILITY_REQUIRED` `{details:{missing}}`), then the flag rule and `CONFIG_TEMPLATE_UNKNOWN` (`:201`,
  `:382-397`), then the surface and opening product checks, then the quota (`:267`), then `validateScene` (`:269`),
  then the write (`:282`). Both guards throw before any DB write. **check** (`:312-333`) switched to `safeParse` and
  runs the same two guards. This matches Part D/E.
- **Header parsing** (`capabilities.ts:24-27`, controller `:77`, `:90`): absent or empty means `[]`. Values are
  split on `,` and trimmed, and empty entries are dropped. Duplicates collapse in the `Set`. Unknown keys are kept and
  ignored, since only required keys are looked up. Node joins repeated `x-` headers with `, `, which the parser
  handles, and Node's 16 KiB header cap bounds the size. Keys are matched case-sensitively
  (`Custom-Furniture-V1` ≠ `custom-furniture-v1`; probe output below). That is acceptable for a machine key, but it
  should be documented (F6). Header names are lower-cased correctly for `@Headers`.
- **CORS**: `app.enableCors({ origin, credentials })` (`main.ts:23`) does not set `allowedHeaders`, so `cors`
  reflects `Access-Control-Request-Headers` and the custom header passes preflight.
- **Other client-scene write paths**: `POST /designs` writes `emptyScene` only. `duplicate` (`designs.service.ts:340`)
  and copy-invite `accept` (`sharing.service.ts:235`) are server-side raw copies, so no client field can be dropped.
  Spec Part D puts them out of scope; see F5 for the flag aspect. `sharing.views.ts` and messaging
  `designAttachment` (`messaging.service.ts:364`) only read. Room `remove` only soft-deletes designs. No AI module
  exists on this branch; the AI-apply path must adopt both guards when `keyif-ai` merges (already recorded in Part D).
  The mobile app never PUTs a scene (`apps/mobile/src/rooms/rooms.api.ts` only PATCH/duplicate/DELETE).
- **Public share** (`sharing.service.ts:126`): `filterSceneItems` drops unpublished items, their slot guests
  (repeated until stable) and runs left without items. A run is kept only when a retained item references it. Run
  geometry and `config.options` (owner-authored strings, ≤64 chars, ≤32 keys) are the owner's own shared content and
  are rendered through React escaping. I found no cross-user or unpublished-product exposure. The filtered scene
  still parses (e2e asserts it).
- **Error bodies**: `{statusCode, code, message, details}` through `HttpExceptionFilter`. Details hold only the
  caller's own ids, the missing keys or zod issues (paths and types). Nothing internal leaks.
- **Flag default and env**: `CUSTOM_FURNITURE_ENABLED: bool.default(false)` (`env.schema.ts`); `false` in
  `.env.example` and `infra/.env.production.example`. `GET /designs/:id` returns `features.customFurniture`
  (`DesignDetailResponse`, regenerated `openapi.json` and `schema.d.ts` agree).
- **Deploy order**: `docker-compose.prod.yml` makes `web` (Caddy, which also proxies the API) depend on `api:
  service_healthy`, so one `deploy.sh` run brings the API up first, as the new doc paragraph says. The
  rollback-floor text is accurate (an older API strips unknown scene fields and room `walls` on write).

## Findings

### F1 (MAJOR): the "new or changed CV3 content" diff can be gamed by reusing item ids or swapping the product

`scene-engine/src/customFurniture.ts:153-171`. `changedCustomFurniture` keys stored items by `id` and compares only
`[config, runId, slot]`. Two problems follow:

1. **Multiplicity is ignored.** Every submitted item that carries a stored item's id and the same CV3 fields counts
   as "unchanged", however many copies there are. `validateScene` has no duplicate-item-id rule
   (`grep DUPLICATE validation.ts`: only `RUN_DUPLICATE_ID`).
2. **`productId`/`variantId` are not part of the fingerprint.** A stored configured module can be turned into any
   catalogue product while the flag is off. Because `summarizeCost` skips items with `config`
   (`cost.ts:73`), that product is then also unpriced and missing from inquiry snapshots.

Probe (pure helpers, stored scene = 2 run modules + 1 slotted oven):

```
1a 200 copies of stored slot guest g0, any product | items 202 | changed 0 0 | placementCount 1 | CF BLOCKs none
1b 59 copies of stored module m1, any product      | items 60  | changed 0 0 | placementCount 1 | CF BLOCKs none
1c productId swap on m0 (flag off)                 | items 2   | changed 0 0 | placementCount 1 | CF BLOCKs none
```

Flag off, this smuggles new CV3 content past `FEATURE_DISABLED`. Flag on (01b), the copies also skip
`resolveConfig`/template validation if 01b validates only "changed" items. Together with F2 it is a quota bypass.

**Fix:**
- Make the fingerprint `stable([item.productId, item.variantId, item.config, item.runId, item.slot])`.
- Compare multisets: count each `(id, fingerprint)` in stored and in submitted, and report the submitted surplus as
  changed.
- Better still, add a `validateScene` BLOCK `ITEM_DUPLICATE_ID` (baseline-downgraded like the other C1 rules) so
  duplicate ids are refused everywhere. Several baselines (`previousAnchors`, `previousSurfaceBindings`, slot hosts)
  silently assume unique ids.
- Add unit cases 1a–1c above to `customFurniture.test.ts`, plus a service test that expects 422 `FEATURE_DISABLED`.

### F2 (MAJOR): the §9 placement count exempts any slotted or run-tagged item, unbounded and before validation

`scene-engine/src/customFurniture.ts:137-143`, used at `designs.service.ts:267` and `sharing.service.ts:231`.
`placementCount` makes every item with `slot` free, and every item with `runId` free (one placement per distinct run
id). It does not check that the host exists or is configured, that the slot key is unique per host, how many guests
a host has, or what the product is. Slot guests have no count limit at all; `RUN_ITEM_LIMIT` (60) counts `runId`
items only.

Probe 2 (flag on, stored scene with one configured module): 300 new slot guests (`productId: 'sofa'`) produce
`changed 300 / configured 0`, so they pass `assertCustomFurniture`. They give `placementCount 1` and **0** BLOCKs.
Once 01b lets a configured host exist, a free-plan user (15 placements) gets unlimited free placements of arbitrary
products. Slot guests are normal positioned items: collision rules apply, but nothing ties them to the host. Via F1
the same works today with the flag off against stored content.

Second effect: the quota assertion used to bound the item count before the expensive `evaluate` (catalogue
`findMany` plus pairwise `validateScene`) to the plan limit. Now `runId`-only junk items (probe 3: 500 items,
`placementCount 1`) reach `evaluate` on the flag-on path and are refused only afterwards. `check` never asserted the
quota, so this matches an existing exposure of `/check` rather than adding a new class. It still matters more once
the body limit grows (F4).

**Fix:**
- Count an item as free only if it is structurally valid. A run item needs `config` and a `runId` that names an
  existing run. A slot guest needs a single configured, non-slotted host and a `(hostItemId, key)` pair that is unique
  in the scene. Everything else counts as one placement. Compute this from the same helper that produces the BLOCK
  issues.
- Cap slot guests: per host at most the template's declared slots (in 01a, a constant such as 4), and in total by
  folding them into `RUN_ITEM_LIMIT` or adding `SLOT_ITEM_LIMIT`.
- Add a hard total item cap before `evaluate`, either `items: z.array(...).max(N)` in the schema (with N above the
  paid plan's worst case plus 60 modules plus slot cap) or an explicit pre-evaluate check in both `save` and `check`.
- 01b must also bind eligibility: a run module's product must be a template module, and a slot guest's product must
  be an appliance/sink category the host slot accepts. Record this in the 01b spec.
- Tests: free-plan save with 16 invalid slot guests → 403 `QUOTA_EXCEEDED` (or a BLOCK), and duplicate `(host, key)`
  → counted.

### F3 (MINOR, pre-existing but now load-bearing): the version check is not compare-and-set, so the capability guard can be raced

`designs.service.ts:178-184` reads `design.version`, and `:283-284` writes with `where: { id }` and
`version: { increment: 1 }`. Two concurrent saves on version N both pass, and the last one wins. The guard makes the
same time-of-check/time-of-use assumption. An old build (no header) and a new build of the same user in two tabs,
which is exactly the deploy-transition case, can both read a plain stored scene. The new tab writes a kitchen, and the
old tab's plain write then lands on top, losing the CV3 content the guard exists to protect.

**Fix:** write with `tx.design.updateMany({ where: { id, version: input.baseVersion, deletedAt: null }, data })`.
When `count === 0`, throw 409 `VERSION_CONFLICT`, then re-read the row for the response. Alternatively use Prisma's
non-unique `update({ where: { id, version: input.baseVersion } })` and map `P2025` to 409. Add an e2e test with two
parallel PUTs on the same `baseVersion` that expects one 200 and one 409.

### F4 (MINOR, decision needed, Part F): the worst-case body is 126,119 B, above Express's 100 kB (102,400 B)

`packages/scene-schema/src/payload.test.ts:57` (`it.fails`, passing as expected). The non-CV3 paid worst case is
already 85,211 B (83 % of the limit). Lowering the run-item cap cannot fix this, as the test comment notes.
Recommendation:

- **Limit:** a route-scoped JSON limit of **192 kB** (196,608 B; the measured worst case uses 64 % of it) for exactly
  `PUT /api/v1/designs/:id` and `POST /api/v1/designs/:id/check`. Keep 100 kB everywhere else. Change the payload
  test to `< 0.9 × 192 kB` and turn `it.fails` into `it`.
- **Wiring:** match on method and exact path (for example
  `^/api/v1/designs/[0-9a-f-]{36}(/check)?$`). Express 5 `app.use(path)` is a prefix match and would also cover
  `/duplicate`, `/shares` and so on. Register the parser before Nest's global parser: `NestFactory.create(…,
  { bodyParser: false })`, then the scoped `express.json({ limit: '192kb' })`, then
  `app.useBodyParser('json', { limit: '100kb' })` and `urlencoded`. body-parser skips once `req._body` is set. Put this
  in one shared `configureBodyParsers(app)` called from both `main.ts` and `test/helpers/app.ts` (like
  `configureRouting`), so e2e tests exercise the real limit. Add e2e cases: 150 kB → accepted, 200 kB → 413.
- **Security implications:**
  - Body parsing runs **before** `JwtAuthGuard` and the throttler guard, so unauthenticated callers can make the
    server parse up to 192 kB on these two paths. `JSON.parse` takes about 1–2 ms at that size, which is acceptable
    behind the Cloudflare/Caddy edge. A cheap pre-parse rejection of requests without an `Authorization` header on
    the scoped route removes most of it.
  - The real CPU cost is after parsing: zod plus `validateScene` with its pairwise checks over items. At 192 kB a
    body can carry about 700 minimal items, so the limit **must** ship together with the hard item cap from F2.
  - body-parser applies `limit` to the inflated size, so gzip bombs stay bounded (keep the default `inflate`).
  - Raising the limit also raises the cost of the unbounded strings in F7.
  - body-parser's `PayloadTooLargeError` is thrown in Express middleware, outside Nest's exception filter. Map it in
    a small error middleware to the standard body `{statusCode: 413, code: 'PAYLOAD_TOO_LARGE', message}`, and have the
    editor stop autosave on 413 rather than retrying. I did not reproduce the current 413 body shape, so verify it with
    the new e2e test.

### F5 (MINOR): copy-invite accept and duplicate propagate CV3 content regardless of the flag

`sharing.service.ts:228-249` and `designs.service.ts:340-352` copy the stored scene raw. With the flag off, a design
that contains CV3 content (once any exists) is copied into another account. On the 01a web build (no capability
declared) that copy is then permanently 409 on save, so the recipient gets a design they cannot edit. Nothing is lost
or exposed, and Part D deliberately excludes these paths. Still, "flag off" does not fully contain CV3 content.

**Fix (choose one and record it):**
- In `accept`, refuse with 422 `FEATURE_DISABLED` when `requiredSceneCapabilities(scene)` is non-empty and the flag
  is off.
- Or accept it explicitly in the spec, adding a note that the recipient needs a CV3-capable client.

### F6 (MINOR): OpenAPI omits the new error responses and the header's exact format

`designs.controller.ts:14-18`, `:69-93`. The `x-scene-capabilities` header is documented, which is good, but:

- The description does not say that keys are case-sensitive and that unknown keys are ignored.
- `PUT /designs/:id` and `POST /designs/:id/check` do not declare `409 SCENE_CAPABILITY_REQUIRED`
  (`details.missing: string[]`), `422 FEATURE_DISABLED` or `422 CONFIG_TEMPLATE_UNKNOWN` (`details.itemIds`).
- `check` does not declare `400 SCENE_INVALID`.

**Fix:** add `@ApiConflictResponse` / `@ApiUnprocessableEntityResponse` with a small `ErrorResponse` schema that has
the `code` enum, extend the header description, and regenerate `packages/api-client`.

### F7 (MINOR): unbounded id strings in the new schema fields

`scene-schema/src/index.ts`:

- `PlacedItemSlotSchema.hostItemId` is `z.string().min(1)` with no max.
- `KitchenRunSchema.corner.runId` is `z.string()` with no min and no max.
- `KitchenRunWallRefSchema.structureId` has no max.

`runId`, `wallId` and run `id` are capped at 64. Only the body limit bounds these, and that limit grows under F4.
**Fix:** `.min(1).max(64)` on all three. Pre-existing `PlacedItem.id` and `parentItemId` are uncapped too; capping
them at 64 is a cheap follow-up.

### F8 (MINOR): the rollback floor is documented but not enforced

`docs/ops/deploy-ai-server.md:109-115`. The text is correct. However, `infra/deploy.sh <previous tag>` will still
roll back below CV3-01a, and that silently strips scene fields and room `walls` on the next write.

**Fix:** have `deploy.sh` refuse a ref that is not a descendant of the CV3-01a merge commit, with
`git merge-base --is-ancestor <floor> <ref>` and an `--allow-below-floor` override. Also add a backup reminder
(section 5) to that paragraph.

## Test evidence (local only: DB `keyif_cv3_e2e`, Redis DB 10)

- `apps/api` unit tests: `Test Files 54 passed (54) · Tests 624 passed (624)`. `designs-capabilities.spec.ts` alone:
  11/11.
- `apps/api` typecheck (`tsc --noEmit -p tsconfig.json`): exit 0.
- `scene-schema` `payload.test.ts` + `customFurniture.test.ts`: `33 passed | 1 expected fail`. The expected fail is
  the 126 kB measurement. `scene-engine` `customFurniture.test.ts`: 14/14.
- E2E `test/custom-furniture-guard.e2e.ts`: `Tests 10 passed (10)`.
- E2E `rooms`, `captured-edits`, `catalog-placement`, `messaging`: all passed.
- E2E `sharing.e2e.ts`: 4 failures, all `429 Too Many Requests`, both in the batch and alone. The suite makes 12
  `/accept` calls against the in-memory `@Throttle` limit of 10/min (`sharing.controller.ts:123`). The test, the
  throttle and `rate-limit.module.ts` are untouched by this diff, so the failure is not caused by it. With
  `RATE_LIMIT_ENABLED=false` (local only): `Tests 14 passed (14)`. This includes the copy-invite quota tests, which
  now go through `placementCount`.
- Probes: pure-helper scripts in the session scratchpad (not committed) produced the F1/F2 outputs quoted above, and
  header parsing printed `undefined→[]`, `""→[]`, `" custom-furniture-v1 "→[custom-furniture-v1]`,
  `"Custom-Furniture-V1"→[Custom-Furniture-V1]` (no match),
  `"a,,custom-furniture-v1,custom-furniture-v1"→[a, custom-furniture-v1]`.
