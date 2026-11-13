# CV2-25 architect review 2 (spec rev 3, commit fd5923e5)

Reviewer: independent architect sub-agent, read-only, 2026-11-13. Reviews [CV2-25-skirting-presets.md](CV2-25-skirting-presets.md) rev 3 after the
[first review](CV2-25-architect-review.md) (REVISE, 8 must-fix).

## Verdict: APPROVE WITH CHANGES

All 8 must-fix items of review 1 are applied and the rev 3 owner decisions (D1-D5) are carried through consistently. The claims about existing code are
true (exceptions in section A). No blocker for starting 25a1 (schema, capability, resolver, AI guard, server). Six changes are required inside steps
(F1-F6), two of them before the step that depends on them starts (F2 before 25a2, F1 in 25a1 because it fixes the schema shape).

## Code used

The worktree `/Users/ulasctmac/projects/wt-skirt` is on fd5923e5, which is **4 commits behind** `origin/main` dd515203 (spec base 82253d27). I read every
file with `git show origin/main:<path>` (fetched). Between 82253d27 and dd515203 the only relevant code changes are INS-4 (#132: `RoomShell.tsx`,
`shellFade.ts`, `editor.store.ts`, adds an inspect-mode wall fade), CV2-23 C0b (`ceilingSurface`, one comment in `extrude.ts`) and P3-3e. `floorProfile.ts`,
`capabilities.ts`, `designs.service.ts`, `compose.ts`, `BaseboardSchema`, `baseboardGeometry` are unchanged since the spec base.

## A. Code claims checked

Confirmed on origin/main:
- `BaseboardSchema` plain `z.object` with key/height/thickness (`scene-schema/src/index.ts:602-612`), optional on the scene (`:784`), `SCHEMA_VERSION = 1` (`:29`), `floorPolygon` only `min(3)` (`:344`).
- `baseboardGeometry` (`extrude.ts:1189`), cut at `sillHeight <= 1e-6`, reflex-only `baseboardCorner` box (`:1402`), y always 0, canonical CCW via `ensureCounterClockwise`/`wallsOf`. `structureBaseboards` (`:1250`) skips `isHangingWall`. `extrude.ts` imports only `raisedRiserSegments` from `floorProfile` (`:31`): the builder does not consume the floor profile.
- `floorProfile.ts`: FLAT/STEP/SLOPE/STAIR/UNKNOWN exactly as described; SLOPE/STAIR documented "No source yet"; `wallFloorProfile` throws `RangeError` for a missing wall (`:219-221`); `structureFaceFloorProfile` throws for a missing structure/face (`:226-234`). The spec's guard requirement is correct and must also cover structure id and face index.
- `capabilities.ts`: `SCENE_CAPABILITIES`, `SCENE_CAPABILITY_FLAGS`, `FeatureFlagKey`, `requiredSceneCapabilities(Pick<...'items'|'kitchenRuns'|'compositions'|'curtainRails'>)` and the header comment "CV2-04 and CV2-10 add their keys here". `SCENE_FEATURE_CHECKS` (`designs.service.ts:127-141`), `assertSceneCapabilities` checks stored and submitted (`:702-703`), refusal code `SCENE_CAPABILITY_REQUIRED` (`:707`). Web `SUPPORTED_SCENE_CAPABILITIES` (`editor.api.ts:262`), header sent through `sceneCapabilityHeaders()` on PUT (`:276`).
- Wall identity: `relevelForRoom` (`editor.store.ts:1424`) runs `reprojectWallItems`, `reconcileOpeningBindings`, `remapCurtainRails` (only when `wallSpanRemap` is passed) and nothing touches `scene.walls[]`/baseboard. `setRoom(room, {wallSpanRemap})` (`:860`, `:5990-5994`) relevels the live scene and the undo/redo entries with the same function, as claimed. `WallSpanRemap` and `remapWallSpans` are in `packages/scene-engine/src/wallSpans.ts` (not the web file of the same name, which holds `wallHasRoomFor`/`clampAlongClear`; the spec's `wallSpans.ts:5-40` means the engine file, say so).
- AI: `compose.ts:53-57` spreads the existing baseboard and resets non-plain-paint keys to `wall/paint-white`; `PLAIN_PAINT_WALL_KEYS` contract comment `vocabulary.ts:230`; `mergeProposal.ts:274-278`; `aiReview.ts:173`. `pipeline.ts:624` only passes the brief (no baseboard write there); `AiReview.tsx:105` only labels the row.
- Web render: `RoomShell.tsx:754-796` memoises strips/corners/structure boards on `[room, scene.baseboard]`; `BaseboardSection` `StyleSheets.tsx:346`, mounted `:1751`; store `setBaseboardMaterial/Height/Thickness` (`editor.store.ts:5532-5575`).
- `cost.ts` has no baseboard/skirting reference. `openingsBelowRaisedFloor.ts` imports `wallFloorProfile` (its output being "the existing opening list" is not verified beyond the header).
- Only consumers of the baseboard builders: web `RoomShell`/store/StyleSheets, AI compose/merge/review, engine. No export, server geometry or mobile-native consumer, so the D4 render change has a small blast radius (web + engine goldens only).

Wrong or stale in the spec (all minor, fix in the text):
- "the API canonicalises on save (`rooms.service.ts:286`)": line 286 is the `update(` signature. CCW canonicalisation sits at `rooms.service.ts:988` and `room-plan.normalize.ts:204`. Whether every room write path (update, scan create, draft) canonicalises is **not verified**; see F2.
- RoomShell line numbers are now 754-796 (INS-4 moved them); the spec already tells the implementer to re-verify.
- Touchpoint list for the capability is incomplete (F4).

## B. Findings

**F1 (Medium, decide in 25a1, schema shape): make `profile` forward-compatible now.** The spec says "unknown `profile` rejected" and that a future ogee "breaks parsing on old clients, so it could ship only after `skirting-v1` has propagated". That reasoning is wrong: the capability header is a feature key, not a content version. A client that declares `skirting-v1` and gets a design with `profile: 'ogee'` fails Zod parsing and the design does not load at all (worse than the stripping the capability guard prevents). Required change: parse `profile` (and `style.profile`) as a bounded string (`z.string().regex(/^[a-z0-9-]{1,24}$/)`), not an enum; the engine registry maps unknown ids to flat; `validateScene` adds a WARNING `BASEBOARD_PROFILE_UNKNOWN`; the value is preserved on save. Then ogee later is a registry addition plus a flag, no minimum client version, and the 25b4 text can drop the "capability propagation" clause. Trade-off: weaker schema-level typo rejection; the WARNING and the UI-only authoring cover it. If the team prefers a strict enum, the alternative is a separate `skirting-v2` capability for ogee content; either way the spec must say which.

**F2 (Medium, required before 25a2 starts): wall remap rules are under-specified for the real inputs.**
- `setRoom` only receives a descriptor for the rectangle resize (`wallSpanRemap`). For vertex move/insert/delete the remap must be derived inside `relevelForRoom` from `oldRoom`/`newRoom` polygons. Specify the algorithm: compare **`ensureCounterClockwise`'d** polygons (the engine and `wallsOf` canonicalise, so raw `floorPolygon` order is not the wall order); same count and winding = index-preserving, **re-write `at` of every override from the new polygon** (not only the two walls at a moved vertex; a rectangle resize or a whole-polygon translation moves every start); count differs = point match against the old polygon with the 1e-3 rule. Put it in one pure engine function (`remapSkirtingWalls(oldPoly, newPoly, baseboard)`), shared by the editor remap and `resolveSkirtingWalls`, with a 3-line call in `editor.store.ts`.
- `oldRoom === null` (load) and rooms edited elsewhere while the design is closed (room page, scan re-capture) get no remap: those overrides orphan. Accept, but state it, and make the server `validateScene` WARNING the only signal (already in §3.2).
- Confirm that all room write paths store a CCW polygon (claim in the winding-flip row); if not, the "winding flip" row is reachable and not only theoretical.

**F3 (Medium, 25b1/25c): one floor-profile consumer, not three.** Legacy builder, new builder and `structureBaseboards` will all consume `wallFloorProfile`/`structureFaceFloorProfile`. Required: a single engine helper (`skirtingRuns(room, wallIndex|face)` returning guarded, cut-and-clipped spans with y) used by all three, so drift between them is structurally impossible. Extend test 2 from flat rooms to the raised-area golden set (default-style new path must equal the new legacy path in bbox and total length on raised-area fixtures). The SLOPE/STAIR branch must be an exhaustive `switch` whose current behaviour is "no strip, no throw" (the span type already admits them; "the profile never contains those kinds" is a runtime assumption, not a type guarantee).

**F4 (Medium, 25a1): complete the capability touchpoint list.** Besides the five steps in §9, the `curtain-layers-v1` precedent touches: `apps/api/src/config/env.schema.ts`, `.env.example`, `infra/.env.production.example`, `designs.controller.ts`, `dto/room.response.ts`, `sharing.controller/service.ts` (+ `sharing.copy-features.spec.ts`: copies of a design must respect the flag), `propose.service.ts`/`pipeline.ts` (AI write path), `editor.store.ts` (flag source), `packages/api-client` openapi + `schema.d.ts` regeneration, `useOpeningsPersist.ts` (also sends the header), and tests `EditorPage.capability.test.tsx:239` (hardcoded header string), `editor.api.save.test.tsx`, `designs-capabilities.spec.ts`, a new `*-guard.e2e.ts`. Add them to the 25a acceptance checklist.

**F5 (Low, 25b1): fade fixture must include inspect mode.** INS-4 (#132) added `inspectFade` as a second source that fades walls (camera-to-item segment test). The mitre/fade fixture in §6.2/§11 must cover both the camera-facing fade and the inspect fade, since strips now belong to their wall and the neighbour half stays visible.

**F6 (Low, spec text): fix the stale references** listed in section A (rooms.service line, wallSpans path, RoomShell lines, structure face guard) and add the AI touch note that `pipeline.ts` needs no change.

Optional, no action required now: the bar length 2.4 m in the take-off should be a registry constant (local trade often sells 2.5 m or 2.7 m); say "default 2.4 m, constant".

## C. Judgement of the author's open risks

| # | Risk | Rating | Reasoning and required action |
| --- | --- | --- | --- |
| 1 | Old vs new client renders a podium design differently; editor-window/golden approval | Acceptable; settle inside 25c | Mobile uses the hosted web editor in a WebView, so the only "old" renderer is a stale browser tab until reload; stored data and saves are identical, no capability needed. Owner accepted (D4). Only web + engine consume the builders. Needs: raised-area goldens in 25c, notify the editor and roomplan windows, the editor window's golden review belongs to the 25c review gate, not to the start of 25a/25b. |
| 2 | "Follows the floor" with no stored data; agreement of legacy / new / structure boards; open SLOPE/STAIR | Must be settled inside 25b1 and 25c (F3) | Not a start blocker. Single shared helper, parity tests on raised-area fixtures, exhaustive span switch. SLOPE/STAIR can stay out (no schema source). Roomplan window confirms FLAT/STEP/UNKNOWN is final before 25c, not before 25a. |
| 3 | Wall identity remap and the shared `editor.store.ts` not agreed with the editor window | Not a blocker for 25a1/25b1; **must be agreed before 25a2 (the store remap) merges** (F2) | Keep the store footprint to one call into a pure engine function so the conflict surface is a few lines. The remap is needed only once UI authors overrides (25d), so 25a1 and the engine work do not wait. The editor window must also confirm the 25d slot before 25d starts. |
| 4 | M8-09 per-wall `enabled` needs `skirting-v1` on a save path that bypasses the WebView | Acceptable | `apps/mobile/src` has no baseboard code on main, so this is a future writer. The failure mode is loud (409 `SCENE_CAPABILITY_REQUIRED`, nothing written), not silent loss. Until it sends the header it may write `{key,height}` only. Record it as a requirement in the M8-09 notice; no spec change. |
| 5 | Mitre maths on general polygons | Must be settled inside 25b1 | The §6.2 rules (reach limit 2*max(t), half the shorter run, bevel fallback) are sound but the fallback shape is not defined. Add: define the butt-cap geometry; skip the mitre when the angle is within ~1 degree of straight and when an adjacent edge is shorter than t; and add a randomised simple-polygon property test (no inverted or zero-area triangle, no strip vertex farther than t outside the wall line, no overlap of neighbouring strips' tops). Acute/reflex/diagonal cases are already in test 4. |
| 6 | Strip texture baking falls back to mean colour silently; p95 perf gate | Must be settled inside 25b2 (fallback) and 25b1/25e (perf); acceptable as designed | Make the bake-or-fallback decision a pure, unit-tested function (`skirtingMapMode(product)`) with fixtures for wood, plain tile, patterned, mosaic; the silent fallback is acceptable for `matchFloor` but the product picker (25d) should show a "plain colour" caption for patterned products. Perf: define the protocol now (fixed room and orbit, device models, N runs, legacy vs new, trimmed median) and add deterministic triangle/draw-call/texture-byte counters as unit-test assertions in 25b1 so regressions show before the owner devices exist; the p95 gate stays a 25e release gate with the flag off until it passes. |
| 7 | Cost sheet quantity-only | Acceptable | Matches D2 and CV2-18's exclusion. Required: `skirtingLength` stays out of `summarizeCost`, `itemCount`, inquiry snapshots and quotas (already in §10); a test asserts the totals are unchanged by a baseboard. |
| 8 | Ogee later needing a minimum client version | Acceptable once F1 is applied | With a string `profile` and an engine fallback to flat, no minimum client is needed and 25b4 stays an optional registry addition after a new owner approval. Without F1 it would be a real compatibility problem (see F1). |

## D. Recommended step order

| Step | Can start now? | Notes |
| --- | --- | --- |
| 25a1 schema (with F1), `skirting-v1` capability with full touchpoint list (F4), `resolveSkirtingWalls`, WARNING codes, AI guard, web header, flag off | **Yes** | No shared-file conflict beyond capability plumbing; no UI, no DB migration. |
| 25b1 geometry (flat/chamfered/bullnose, mitres, door cuts, RoomShell new path, colour only), shared span helper (F3), fade fixture incl. inspect fade (F5), counters | **Yes, once 25a1 schema fields are in** (engine module can begin in parallel against the types) | Behind `isLegacyBaseboard`; RoomShell edit is small but in a shared file: tell the editor window. |
| take-off `skirtingLength` | After 25b1 | Pure engine, no UI. |
| 25a2 `relevelForRoom` remap (F2) | **After the editor window agrees**; must land before 25d | Pure engine function plus a few lines in `editor.store.ts`. |
| 25b2 materials, provenance record, bake-or-fallback function | After 25b1 | Must precede 25d material chips. |
| 25c floor profile (legacy + new + structures, visible change D4) | After 25b1 and roomplan-window confirmation of the LV-FP contract | Goldens for raised-area designs; editor window reviews them. |
| 25d editor UX and cost-sheet line | After 25a2, 25b2 and the editor window slot | Can run parallel with 25c. |
| 25b3 run cut | After take-off; optional | Caller supplies `runSpans`. |
| 25e release (flag on in test env, Android and iOS devices, reviews, owner list) | Last | Owner devices to be scheduled. |
| 25b4 ogee | Not started | Needs a new owner approval (D1); with F1 it needs no minimum client. |

## E. Not verified

- `schema.prisma`, `productSurfaceTextures.ts` limits (12/32 URLs), `surfaces.ts`, taxonomy `structure.skirting`, `RunPartsLayer.tsx`, `runs.ts:315` beyond the function name, `CV2-18` exclusion text, the LV-FP document and the mobile bridge files: not opened.
- Whether every room write path stores a CCW polygon (F2); whether the `openingsBelowRaisedFloor` output is "the existing opening list".
- Nothing was executed (no tests, no render); all conclusions are from reading code at origin/main dd515203.
- M8-09 scan code is not on main, so risk 4 is judged from absence, not from reading it.
