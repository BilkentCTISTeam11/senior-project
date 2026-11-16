# CV3-05a5d API and security review

Scope: commits 0f96a67f, 8755f695, 68c8b994 on `feature/cv3-01a`. Read-only review; nothing was run against a DB.
Checks run: `tsc --noEmit` (apps/api) clean; vitest `src/rooms src/sharing src/messaging src/ai/propose` 42 files / 825 tests pass. DB e2e not run (done elsewhere).

## Verdict

**Approve, no Blocking or Major findings.** The design intent holds on every path I could trace: the API never opts in to the estimate, nothing price-like from the scene reaches a vendor, the public share cannot compute it, and the strict DTO is real. The static guard is a good tripwire but not a sound control against a deliberate or careless bypass; there are four minor hardening items (M1 to M4) that should be fixed before CV3-07 adds a server estimate, because that is when the guard starts to matter.

## Answers to the six questions

### 1. Guard spec: `apps/api/src/rooms/cost-estimate.guard.spec.ts`

It is a reasonable tripwire (whole-file scan, balanced-paren argument parser, call-site allowlist of exactly three files, options argument pinned to absent or `{ runLines }`). It is **not** a sound control; it can be bypassed by accident. All three bypasses below were reproduced with a scratch node script using the spec's own regexes.

- Alias import (minor M1, CWE-693). `import { summarizeCost as sc } from ...; sc(s, p, r, t, d, { estimate: card })`. The import is removed by the regex before the "other uses" check, `callArguments` only matches the literal `summarizeCost(`, so zero calls are scanned and the "other uses" list is empty. Reproduced: flagged uses `[]`, calls matched `0`. The file is already in the known-callers list only if it was one of the three; a new file doing this fails the allowlist test, but an alias added inside one of the three existing files passes silently. (spec line 78 import strip, line 29 call regex.)
- Comment stripper eats code (minor M2). `stripComments` line 24 treats `//` preceded by any char other than `:`, quote, backtick or backslash as a comment. `const u = "a//b"; summarizeCost(..., { estimate: card })` becomes `const u = "a` and the rest of the line, including the call, is invisible. Same for `/*` inside a string literal (eats to the next `*/`). Also regex literals containing quotes confuse the `quote` tracking in `callArguments`. A proper fix is to tokenise with the TypeScript compiler API (`ts.createSourceFile`) and walk `CallExpression`s and `ImportSpecifier`s; that removes all string/comment/alias ambiguity.
- Word-boundary regexes miss compound names (minor M3). Both the per-caller check and the layers check use `\bestimate\b|\bcardVersion\b`. `kitchenEstimate`, `priceEstimate`, `estimates`, `estimated` do not match (reproduced: false for `kitchenEstimate` and `estimates`). Use `/estimate/i` without boundaries (the comment stripper already removes prose), or keep the boundary and add the camelCase variants.
- Coverage limit (informational). It watches only files that contain the literal `summarizeCost`. A future server estimate (CV3-07) will call `referencePrice` directly, which the guard does not mention at all; the guard must be extended to `referencePrice`/`RateCardV1` imports from `@keyif/scene-engine` when CV3-07 lands, with an explicit allowlist for the estimate endpoint only. Also only `src/**/*.ts` is scanned (`.js`, `.mts`, scripts outside `src` are not); acceptable today.
- Brittleness: the known-call-site list is an exact equality, so a legitimate new caller fails with a clear message (good, forces review). The `args.length <= 6` bound and the `^\{\s*runLines(:\s*[\w.]+)?\s*\}$` regex reject spreads and ternaries, which is the intended strictness; the cost is a rewrite if an option is legitimately added.

### 2. Payload e2e coverage (`apps/api/test/kitchen-runs.e2e.ts`, new tests at ~572 to 615)

Covers: save response, check response, GET, share create response, public share GET, inquiry open response, and the stored `Message.attachedSummary` rows for the design. `hasKey` is a correct recursive own-key search over arrays and objects, so depth is covered.

Gaps (minor M4):
- It only searches for the exact keys `estimate` and `cardVersion`. A renamed or restructured field (`estimates`, `indicativePrice`, `low/mid/high`, `referencePrice`) passes. A stronger assertion is an allowlisted key set / `toStrictEqual` shape for the cost object, or also searching for `low`/`mid`/`high` together with `lines`.
- Read paths not hit: `GET /inquiries/:id` (thread read, which reads the same stored column so low risk), designs list, `POST /inquiries/:id/messages` re-attach (messaging.service.ts:236 builds a new snapshot through the same `designAttachment`, same code path).
- The scene is `partsScene(d)` plus an ordinary chair; I did not verify that the inquiry vendor is one that actually owns a line (the stored-rows assertion is `length > 0`, which is fine for the presence check).
- The "inside the scene" test accepts `200` or `400` (`if (inner.status === 200) ... else expect 400`). Both outcomes are safe, but the test cannot fail for the wrong reason; pin the expected status (200 today, since `SceneDocumentSchema` is non-strict) so a later change to strict is a deliberate decision.

### 3. Smuggling price-like data in the scene

Traced `SceneDocumentSchema` (packages/scene-schema/src/index.ts:564 to 610) and the save path (`designs.service.ts:291` `safeParse`, and the stored value is the parsed output `toWrite`, line 371).

- Unknown keys at scene top level and on `PlacedItem` (index.ts:320, non-strict zod object) are stripped by parse, and the stored row is the parsed output, so an `estimate` there never persists (this is what the e2e verifies).
- `PlacedItem.config` is `.strict()` (index.ts:307): any extra key is a 400. `PlacedItem.slot`, `KitchenRun`, `configTemplates` and the modular schemas are strict too.
- `config.options` is a record of `ConfigOptionKeySchema` (`^[a-zA-Z][a-zA-Z0-9_]{0,31}$`, reserved keys refused) to string(<=64) | finite number | boolean, max 32 per module. A client can therefore store `options: { priceTry: 1 }` or `{ note: "62000 TL" }`. This is persisted. It is not vendor-visible: the inquiry snapshot (`messaging.service.ts:361 to 389`) is built only from server-computed `cost.lines`, `vendors`, `surfaceLines` (catalogue name, variant name, DB unit price), `designName`, `roomName`, `version`. No scene field other than the two names is copied into it.
- Free text a client controls and a vendor sees: `design.name` (<=80, `SaveDesignDto`) and `room.name`, plus the inquiry `body`. A customer can name a design "Mutfak 1 TL" and the vendor will see that string in the snapshot header. This is a customer-written label next to a server-computed total (the total is `vendors[0].subtotal`, from DB prices); it is not a fake system price and is inherent to messaging. Not a finding beyond a possible UI note that the vendor total is authoritative.
- Answer to "can a client make a vendor-facing inquiry summary show a fake price": **No** for any numeric price field. Prices come from `priced` (catalog DB). The only influence is quantity (placing more items) and the free-text names above.
- Forward note for CV3-07: `referencePrice` reads client-controlled numbers from `config.options` (door/drawer counts, `MAX_COUNT = 100`, runs/lengths). When the server computes an estimate it must use `ConfigOptionValue` already validated against the template revision, and cap items; current bounds below look adequate.

### 4. Public share and the estimate

`useCostSummary` (apps/web/src/editor/sheets/CostSheet.tsx:17 to 32) returns `publicCost` first (`if (publicCost) return publicCost;`), before any `costOf`. `SharePage.tsx:55` sets `publicCost: design.cost` (the server cost, estimate-free). `KitchenEstimateChip` and `KitchenEstimateGroup` both read `cost.estimate`, which is absent on the public cost; the group also requires `customFurniture`. So the public share neither computes nor shows it. A UI test covers it (KitchenEstimate.ui.test.tsx "absent ... on a stored/public cost").

Minor (m5): the protection is a single early return keyed on `publicCost` truthiness, with no explicit `readOnly`/share check. If a future change loads a share without `publicCost`, `customFurnitureEnabled` is true for shares (SharePage.tsx:67) and the estimate would then compute from the share's scene. Add `&& !readOnly` or a dedicated `isPublicShare` flag to the `costOf(... estimate)` argument for defence in depth. (The estimate is public reference data and derived from a scene the viewer can already see, so impact is low; the design rule is still "not on public shares".)

### 5. Strict DTO

Yes. `apps/api/src/main.ts:32 to 37` sets `whitelist: true, forbidNonWhitelisted: true, transform: true` as a global pipe, and `test/helpers/app.ts:41 to 47` uses identical options so the e2e exercises the same behaviour. `PUT /designs/:id` uses `SaveDesignDto` (controller line 121) and `POST /designs/:id/check` uses `CheckDesignDto` (line 134) via `@Body()`; no per-route override. `designs.save-dto.spec.ts` duplicates the options literally rather than importing a shared constant (minor m6: drift risk; export one `STRICT_VALIDATION_OPTIONS` from `main.ts`'s module or a common file and use it in `main.ts`, the helper and the spec). Note class-validator does not recurse into `scene` (`@IsObject()` only), so nested handling relies on Zod as analysed in section 3.

### 6. `referencePrice` bounds (re-check)

`packages/scene-engine/src/runs/referencePrice.ts`: counts are limited by `MAX_COUNT = 100` and `Number.isSafeInteger` (lines 75 to 78); non-finite input throws `RangeError` (line 182); lengths round once to integer mm; rate card values are bounded by `Kurus = int 0..1e9` and `spreadBp 0..10000` (rateCard.ts:13, 55); config sizes are capped by `CONFIG_DIMENSION_MAX`; options per module <=32; kitchenRuns <=8; body limit 192 KiB (`DESIGN_BODY_LIMIT`). Work is O(items x options) within that body limit; no DoS vector seen. The API does not run `referencePrice` today, so there is no server exposure yet.

## Findings

Blocking: none.

Major: none.

Minor:
- M1 (CWE-693, protection mechanism failure): guard misses an aliased import of `summarizeCost`; `cost-estimate.guard.spec.ts:78` and `:29`. Scenario: a dev writes `import { summarizeCost as sc }` in `messaging.service.ts` and passes `{ estimate: card }`; every guard test stays green and inquiries leak an estimate. Fix: parse with the TypeScript compiler API.
- M2 (CWE-693): `stripComments` removes code after `//` or `/*` inside a string (`:24`). Scenario: `const base = "a//b"; summarizeCost(..., { estimate })` is invisible. Same fix.
- M3 (CWE-693): `\bestimate\b` does not match `kitchenEstimate`, `estimates`, `priceEstimate` (`:67`, `:77`, `:85`). Scenario: a response DTO adds `kitchenEstimate` and the layers test passes. Fix: match without word boundaries.
- M4: e2e `hasKey` pins only two exact key names, and the in-scene test accepts both 200 and 400 (`kitchen-runs.e2e.ts` ~572 and ~600). Scenario: a rename to `estimates` ships green. Fix: assert an allowlisted shape for the cost object and pin the status.
- m5: public-share safety rests on `publicCost` being set (`CostSheet.tsx:28`), no `readOnly` guard on the estimate argument at `:30`.
- m6: validation-pipe options are duplicated in `main.ts`, `test/helpers/app.ts` and `designs.save-dto.spec.ts` (drift risk).
- m7 (informational, CWE-20 adjacent): customer-controlled `design.name`/`room.name` and `config.options` values are persisted and the names are shown to the vendor in the snapshot header; they cannot alter any computed price. Consider a one-line UI note that the vendor sees only server-computed totals.
- m8 (forward-looking, before CV3-07): extend the guard to `referencePrice`/`RateCardV1` imports in the API with an allowlist for the estimate endpoint, and add an explicit server rule that the estimate response is owner-only and never persisted.

## As fixed (2026-11-07)

- **M1+M2 fixed.** `cost-estimate.guard.spec.ts` is rewritten on the TypeScript compiler API (`ts.createSourceFile`). It resolves aliased imports (`import { summarizeCost as sc }`), namespace and element-access calls (`eng.summarizeCost`, `eng['summarizeCost']`), destructuring and re-exports (all flagged as stray uses), checks each call's options argument as an AST node (absent, or an object literal whose only property is `runLines`; spreads refused), and is unaffected by `//` or `/*` inside strings. Scanner tests reproduce each earlier bypass.
- **M3 fixed.** Estimate-like names are matched broadly and case-insensitively (`/estimate|cardversion|ratecard/i`) on identifiers, property names, quoted keys and element-access strings, in every file that mentions `summarizeCost` and in the rooms, sharing and messaging layers and `budget.ts`. Prose in comments and string values is ignored by construction.
- **M4 fixed.** The e2e payload search uses the same broad pattern (plus `referencePrice`) on key names at any depth, for the save, check, GET, share, public share and inquiry responses and the stored snapshot. The in-scene test pins the exact status: **200**. `SceneDocumentSchema` is a non-strict object, so the unknown key is stripped; the stored scene and the response carry no estimate-like key. A move to a strict scene schema must change this on purpose.
- **m5.** Fixed on the web side (web review M1): the card is gated on `!readOnly`.
- **m6 fixed.** `STRICT_VALIDATION_OPTIONS` (`src/common/validation-options.ts`) is the one pipe policy for `main.ts`, the e2e app helper and the DTO spec.
- **m8 fixed.** The guard now fails on any API use of `referencePrice`, `ReferencePrice*`, `RateCardV1`, `tierRate` or the reference card, except an explicit allow-list: `config-lines/config-lines.service.ts` and `config-lines/seed/line-seed.ts`, for `RENODA_REFERENCE_CARD_V1` and `lineOptionsPriceIssues` only. CV3-07 adds its own allow-list entry for the estimate endpoint.
- **m7.** Note only, no change: the customer-written design and room names reach the vendor in the inquiry header next to the server-computed total.
