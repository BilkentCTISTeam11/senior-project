# AI-07 E6 — Proposal pipeline fixes from the hard-room run

Status: implementation specification only, 2026-10-30, revised after `AI-07-E6-spec-review.md` (approve with changes; M1–M6, S1–S8 and N1–N3 resolved, see "Review resolution"). No code, dependency, migration, commit or paid call is part of writing this file. It builds on `feature/ai-assistant` at `477e8b7` (AI-04 pipeline, AI-05 room draft, AI-06 panel, AI-07 harness with E5 accepted, see `AI-07-experiments.md`). Every file, symbol and line reference below was read in this worktree on 2026-10-30; a symbol marked **new** does not exist yet. The architecture rule is unchanged: **Haiku decides, code executes**. Haiku (`claude-haiku-5-5`, structured outputs) writes brief, selection and relations; `packages/scene-engine/src/layout` solves positions; the AI never edits a room plan by itself. Measured provider limits stay binding (AI-04 "Structured-output schema rules"): no `oneOf`, no `minimum`/`maximum`, no `maxItems`; at most 16 union-typed parameters and at most 10 optional properties per schema.

E6 is a package of seven reviewable parts (E6a to E6g, see "Order and split"). They are bug and gap fixes, not tuning levers, so they use a non-inferiority rule on the AI-07 core matrix plus targeted probes (see "Eval comparability").

## Why (evidence from the hard-room run, 2026-10-30)

Three hard prompts (open-plan L living room `h1`, 2.4 x 7 m studio `h2`, kids/guest room `h3`), unlimited band, rooms drafted by AI-05, then `FULL_ROOM` proposals. Data: the orchestrator's scratchpad `hard-rooms/*.json`, judge renderings `judge/*.txt`, two Sonnet grader outputs `judge/outbox/*.json` (overall 3/1/2 and 3/1/2).

| # | Finding | Where it comes from (code) |
| --- | --- | --- |
| 1 | 3 of 6 proposal attempts ended `RETRIES_EXHAUSTED` (502). `h2` succeeded only after the relations stage hit `max_tokens` 4096 (`outcome: truncated`, 4096 output tokens) and was retried at 6144. | `relationsParser` (`propose/stages/relations.ts:61-72`) throws on the first unknown alias, wall, zone or duplicate (`checkRelationAliases`, `:48-58`), and the pipeline's `parse` (`pipeline.ts:491-497`) throws again when `LayoutRelationsSchema` rejects the translated set (for example two positional operators on one item). One bad relation discards the whole answer; `StageRunner.run` allows one retry per proposal (`stage-runner.ts:150-157`), so a second bad answer fails the proposal. |
| 2 | `h1`: 4 spots, one `BLOCKED` with `ITEM_OVERLAP` + `WALL_ITEM_DETACHED`. | `layoutCandidates` CEILING + `above` (`layout/candidates.ts:361-377`) yields only the host's centre point (one point per rotation), so a second spot above the same host can only overlap. A CEILING item without `above` falls to the generic floor-grid branch with a ceiling `y` (`:455-477`), not the wall branch; a WALL code on a spot therefore means the spot ran as a WALL item: `translate` maps any `onWindow` to anchor `WALL` (`pipeline.ts:579`), so a spot that got `onWindow` is hung like a curtain. To be confirmed by replaying the stored `h1` relations (E6b test). |
| 3 | `h1` and `h3`: 2 curtains, 1 window; the second `BLOCKED` (`ITEM_OVERLAP`), and the placed one carries a `WALL_ITEM_DETACHED` warning. | The `onWindow` branch (`candidates.ts:291-318`) yields exactly one candidate, at the window centre on the rail (`railForWindow`/`curtainOnRail`). `curtainOnRail` puts the curtain's centre `CURTAIN_RAIL_STANDOFF` off the wall (`curtainRails.ts:71-83`), and the WALL check in `validateScene` (`validation.ts:477-506`) expects the back face on the wall (`depth/2 ± wallTolerance 0.05`), so every curtain hung from a rail warns, in the editor too (`editor.store.ts` `hangCurtains` uses `curtainOnRail`). |
| 4 | `h1`, `h3`: window slot `NO_FIT`. The draft made every window 1.20 x 1.20 m (`OPENING_DEFAULT_SIZE`); catalogue windows are 1.4 - 2.4 m wide. `h1` also lost one of the "2 geniş pencere" (`OPENING_DROPPED NO_FREE_SPACE`). | `RULES.WINDOW.def = 1.2 x 1.2` (`room-draft/room-plan.normalize.ts:86`); the plan schema has no way to say "geniş" (`room-plan.schema.ts:41-49`). `productFitsOpening` allows ±0.05 m (`scene-engine/src/openingProducts.ts:14,57-66`), enforced in `CandidateQueryService.evaluate` through `openingFits` (`candidate-query.service.ts:259-262`, `candidate-fit.ts:56-59`). |
| 5 | `h1` asked for a piano; nothing in the proposal says it could not be done. | The brief can only plan `CATEGORY_SLUGS` (`propose/vocabulary.ts`); there is no piano category and no field for wishes outside the vocabulary (`stages/brief.ts` `makeBriefSchema`). |
| 6 | `h3` asked "pastel yeşil duvar": a green paint (`colours: ['yeşil']`) was among the candidates; Haiku picked cream with `COLOUR_MATCH` (note "Krem, sıcak nötr"), and as an accent wall. `h2` asked for a concrete-look floor: `fayans` came back `NO_MATCH` / `CATEGORY_EMPTY`. | Selection sees only `brief.style` and `brief.palette` (`pipeline.ts:400`, `selectionMessage`), never the user's concrete surface wish. The `fayans` category's `room_types` do not include the studio's room type, so the slot is empty only because of the roomType filter; the E5 retry `roomTypeRetrySlotFor` (`pipeline.ts:133-137`) returns null for anything but an OBJECT slot, and when a retry finds nothing the slot keeps `cause: 'CATEGORY_EMPTY'` (`:368-374`), which tells the user the category is empty when it is not. |
| 7 | Judge read the curtain row `ppppp` in front of the window as the piano; `h3` judged "duvar beyaz". | `renderProposalText` draws items by `category.charAt(0)` (`test/live/eval/render-proposal.ts:99`), so `perde`/`piyano`/`parke` collide; the FINISHES line prints only `defaultWall` (`:89`), not accent walls (`scene.walls[]`), so the green-or-cream accent wall is invisible to the judge. |

Not addressed by E6 (recorded so nobody assumes otherwise): `h2` bed blocking the door per the judge while the walkway hard gate passed; `h2` kitchen appliances `CATEGORY_EMPTY` (catalogue content); `gardirop` `NO_FIT` in a 2.4 m wide studio (correct).

## Goal and scope

In: tolerant relations parsing; code-placed curtains and ceiling spots; curtain-on-rail validation; explicit surface colour wishes with hard matching and honest reporting; the E5 room-type retry for surface slots and a distinct `ROOM_TYPE` cause; an `unmet` list of wishes the catalogue vocabulary cannot express; a nearest-size door/window suggestion that the user approves in the editor (owner decision 2026-10-30); catalogue-standard window sizes and "geniş" in the room draft; a unique legend and accent walls in the judge renderer; new eval metrics and a hard-probe set.

Out: new paid models or endpoints; any change to the provider limits, token caps (`AI_TOKEN_CAPS`, `ai.types.ts:7-14`) or `maxCalls`; the AI editing a room plan without the user's approval; alternatives (`alternatives.service.ts`) for opening suggestions; colour wishes for object slots (open question 8); catalogue content.

## Verified code and integration points

| Source | What E6 relies on |
| --- | --- |
| `apps/api/src/ai/propose/stages/relations.ts:18-35` | `RelationA5` (alias mirror of AI-03 `Relation`), `RelationsOutput` (`relations` 1..64), `RepairOutput` (max 12), `relationsProvider`/`repairProvider`. `stages.spec.ts:27-36` pins 1 union and 10 optional parameters: **no field may be added to a relation**. |
| `relations.ts:48-72` | `checkRelationAliases` throws per bad reference; `relationsParser` throws on the first problem and on duplicates. |
| `pipeline.ts:467-563` `arrangeAndSolve` | Builds `RelationAliasSets` (`:474-480`), rows for `relationsMessage` (`:486-488`), the stage `parse` (`:491-497`, alias parse + `translate` + `LayoutRelationsSchema.safeParse`), stage call (`:498-506`, effort medium, 4096 → 6144, retry effort low), solve, optional repair (`:528-551`), neutralisation of `relationErrors` (`:553-561`). Items the model forgot get no relation (`translate` `:582` pushes `{ item }`). |
| `pipeline.ts:566-600` `translate` | Anchor from the relation (`:579`: `onSurface` → SURFACE, `above` → CEILING, `onWindow` → WALL, else moved/primary anchor); anchors outside `allowedAnchors` go to `notAllowed` → unplaced `ANCHOR_NOT_ALLOWED` (`:511-515`). Zones are injected only when used (`:598`). |
| `pipeline.ts:346-385` `fetchCandidates` | Strict query, relaxed object query (`relaxedSlotFor`), E5 retry when `hiddenByRoomType` (`:367-374`, object-only through `roomTypeRetrySlotFor` `:133-137`); 5 s phase, 4 in flight. |
| `pipeline.ts:389-403` `select`, `stages/selection.ts:46-94` (`selectionPrefix`, `selectionMessage`) | Block 1 carries `style`, `palette` and per-slot `{slotId, layer, category, count, unitBudgetTry, pinned}` only. |
| `pipeline.ts:189-336`, `:627-704` `respond` | Flow and response assembly: `dropped` map → `slots[]`/`unplaced[]` with `cause`; `warnings` from validation plus `REPAIR_SKIPPED`. |
| `propose/propose.types.ts:20-21,46-89` | `UNPLACED_CAUSES = ['CATEGORY_EMPTY','PRICE_WINDOW']`; `ProposalResponseSchema` is `.strict()` everywhere; `StoredProposalSchema` (receipts and replay) derives from it, so every new response field must be `.optional()` for receipts stored before E6. |
| `propose/slots.ts:70-173` `planSlots` | Merges duplicate slots, drops `perde` without a window (`NO_WINDOW`), resolves accent walls, item quota, expands `kapi`/`pencere` per opening (largest first, `:151-152`). |
| `propose/stages/brief.ts:9-15` (`BriefSlotSchema`), `:17-33` (`makeBriefSchema`), `:80-106` (`briefPrefix`) | `BriefSlotSchema` (5 required fields), `makeBriefSchema` (8 required fields, 0 union, 0 optional, `stages.spec.ts:14`), `briefPrefix()` with the COLOURS list and one EXAMPLE. |
| `propose/vocabulary.ts:193-197` | `COLOUR_VOCABULARY` (29 catalogue colour facet tokens incl. `yeşil`, `gri`, `antrasit`, `taş`, `krem`); there is no material vocabulary. |
| `propose/sanitize.ts:36-44` | `safeNote(value, max)`: `displayText` (NFKC, no control/format characters, clamp) and refusal of contact-like text. |
| `apps/api/src/ai/candidate-query.service.ts:79-145`, `:207-274` | `candidatesFor` (`colour` is a hard filter: `p.colours && $colour::text[]`, `catalog/products.service.ts:103`, i.e. any-overlap); `emptyCause` and `hiddenByRoomType` diagnostics are kind-agnostic (`:132-142`); `evaluate` rejects a door/window outside `openingFits` as `fit` (`:259-262`), so the slot ends `NO_FIT`. |
| `candidate-query.types.ts:24-31` `CandidateContext` | `room`, `openingId`, `openingKind`, `limit`. |
| `packages/scene-engine/src/layout/candidates.ts:291-318` (onWindow), `:361-377` (CEILING + above), `:455-477` (zone / floor grid incl. CEILING) | Candidate branches changed by E6c. `solve.ts:631-632,689-690` commits `candidate.rail` into the trial scene, so a second curtain on the same window finds the first one's rail through `railAt`. |
| `packages/scene-engine/src/validation.ts:108`, `:477-506`, `:518-545` | `CURTAIN_CATEGORIES = {'perde'}`; WALL back-face check (`wallTolerance` 0.05, `:191`); curtain-on-window and curtain-on-rail checks. |
| `packages/scene-engine/src/openings.ts:93-119` `validateOpeningResize` | `RANGE`, `TOO_WIDE` (offset + width > wall), `TOO_TALL`, `OVERLAP` with siblings. Used by the editor for typed sizes and for "Ürünle değiştir". |
| `apps/web/src/editor/sheets/StyleSheets.tsx:586-630` `persist`, `:709-736` `resizeTo`; `OpeningProductPicker.tsx:55-67` | The existing manual flow (task 50-A): validate, `PATCH /rooms/:id` with all openings and `baseUpdatedAt`, `setRoom(result.document)`, then `addProducts` + `setOpeningProduct`. `toOpeningInput`/`toStructureOpeningInput` are file-local (`StyleSheets.tsx:405-430`); `refreshRoom` is shared (`editor/refreshRoom.ts:8`); `useUpdateRoom` in `rooms/rooms.api.ts:169`. A room PATCH is outside the scene's undo/dirty cycle. |
| `apps/web/src/rooms/rooms.api.ts:17-30` `RoomView` | Carries `designCount`: an opening change affects every design of the room (scenes hold only `OpeningFinish`, geometry lives in `RoomDocument`). |
| `apps/web/src/editor/editor.store.ts:1317-1323`, `:1534-1561`, `:3069-3071` | `AI_ACTIONS`, `AI_LOCK_EXEMPT`, the lock guard; `applyAiProposal` sets `aiPhase: 'idle'` when it succeeds, so normal store actions (`setRoom`, `setOpeningProduct`) work in the panel's `applied` phase. |
| `apps/web/src/editor/sheets/AiReview.tsx:419-431`, `AiApplied.tsx`, `ai/ai.types.ts:33-78`, `ai/ai.store.ts:608-640` | Unplaced section with `editor.ai.unplaced.*` / `editor.ai.unplacedCause.*` (`tr.json:3350-3353`); the applied view; client contract types; `applySelected`. |
| `apps/api/src/ai/room-draft/room-plan.schema.ts:31-75`, `room-plan.normalize.ts:84-87`, `:290-348`, `room-draft.prompt.ts:67-83` | Plan schema (0 union, 0 optional), opening size rules and defaults, opening placement (`OPENING_DROPPED NO_FREE_SPACE`), the cached prefix. |
| `apps/api/test/live/eval/render-proposal.ts:52-141`, `score.ts`, `cell-types.ts:8-52`, `classify.ts:14-16`, `run-cell.ts`, `report.ts` | Judge renderer; per-cell metrics (`warnCodes` are re-evaluation warnings, not `core.warnings`); `NO_MATCH_CAUSES` already has `ROOM_TYPE`. |
| `seed/rooms/*.json` | All six eval templates have catalogue-sized windows (1.4 x 1.25 to 2.4 x 1.35) and no window slots are requested in the baseline (`report.md` WINDOW layer 0/0), so the core matrix cannot see findings 4 and 6b; hence the hard probes. |

## Decisions

1. **Owner decision (2026-10-30), openings.** When no door/window product fits an opening, the proposal suggests the nearest-size product and shows "opening 1.20 m → 1.40 m will change". The opening changes only after the user approves it in the editor; the AI never edits the room plan by itself. The room draft prefers standard catalogue window sizes and honours words like "geniş".
2. **Where the change is applied.** Opening geometry lives in `RoomDocument`; a design scene only holds `OpeningFinish` (product, variant, style). The only write path is the existing room PATCH (`PATCH /rooms/:id`, `baseUpdatedAt` optimistic check) that the editor already uses for "Ürünle değiştir". E6f reuses that path from the AI panel after the proposal is applied; the propose endpoint, the receipt and `applyAiProposal` never touch the room.
3. **Tolerance replaces all-or-nothing** for relations: one bad relation costs that relation (or one field of it), not the proposal. A call still fails when most of the answer is unusable.
4. **Code places what code knows.** Curtains go on windows and ceiling spots spread over the room by deterministic code; Haiku is no longer asked to relate them (smaller output, fewer invalid references).
5. **Wishes are closed-vocabulary when they can be** (surface colours from `COLOUR_VOCABULARY`), free text only for what the vocabulary cannot say (`unmet`), and free text is display-only, sanitised, length-limited and never sent to a later stage.

## Shared contract changes (API ↔ web), stated once

All additions to `ProposalResponseSchema` (`propose.types.ts`) are **optional**, so receipts stored before E6 still parse on replay; the pipeline always sets them on new proposals.

```ts
// "why a NO_MATCH slot found nothing" stays the meaning of a cause (propose.types.ts:19-20); E6d adds one value
export const UNPLACED_CAUSES = ['CATEGORY_EMPTY', 'PRICE_WINDOW', 'ROOM_TYPE'] as const;
// E6c adds one unplaced code: a curtain instance beyond the window's capacity (see E6c, M1)
UNPLACED_CODES += 'WINDOW_FULL'

// slots[] (E6d): the user's surface colour wish and whether the chosen product's colour tags meet it
wish: z.object({ colours: z.array(z.string()).max(2), matched: z.boolean() }).strict().optional(),

// top level (E6e): wishes no catalogue category, colour or style can express; display text only (server-clamped)
unmet: z.array(z.string().max(60)).max(5).optional(),

// top level (E6f): nearest-size door/window suggestions; never part of `scene`, `aiItemIds` or `band.proposalTotal`.
// The slot itself stays `reason: 'NO_FIT'` without a cause; the web joins by `slotId`. Variant-free: the base product.
openingResizes: z.array(z.object({
  slotId: z.string(), openingId: z.string(), openingKind: z.enum(['DOOR', 'WINDOW']),
  productId: z.string(), variantId: z.null(), unitPrice: z.number(),
  from: z.object({ width: z.number(), height: z.number(), offset: z.number() }).strict(),
  to:   z.object({ width: z.number(), height: z.number(), offset: z.number() }).strict(),
}).strict()).max(6).optional(),
```

(The response schema is not a provider schema, so `.max()` there is plain server-side validation of what the server itself produced.)

New `warnings[].code` values (E6b): `RELATION_DROPPED` (itemIds: the request ids whose relation was discarded; a `DUPLICATE` drop is not listed, the item's first relation was applied) and `RELATION_TRIMMED` (request ids whose relation lost one or more fields). They are user-side diagnostics only; the eval metric does **not** derive from them (capped list, no id for unknown-item drops; see `relationStats` in E6b). The web ignores unknown warning codes today (only `REPAIR_SKIPPED` is read, `AiReview.tsx:352`), so these need no UI. The web adds `editor.ai.unplaced.WINDOW_FULL` ("bu pencerede ikinci perdeye yer yok") and `editor.ai.unplacedCause.ROOM_TYPE`. `contract-fixture.ts` (server-made, AI-06) gains one example of each new field; `apps/web/src/editor/ai/ai.types.ts` mirrors the types (`AiUnplaced.cause` stays a string).

---

## E6a — Eval instrument: renderer legend, accent walls, new metrics, hard probes ($0 code, judge re-run)

Harness only (`apps/api/test/live/eval/**`, specs in `apps/api/src/ai/eval/**`); no production code.

**Renderer (`render-proposal.ts`, `renderProposalText`).**
- Unique symbol per category per rendering: categories of the rendered items, ordered by the existing item order (largest footprint first, then id), each get the first character of the slug if it is still free, else the uppercase of it, else the first free of `a-z`, `A-Z`, `0-9`; `.`, space, `D` and `W` are reserved. A `LEGEND:` line follows the grid header, e.g. `LEGEND: p=perde, P=parke-ustu..., s=sandalye`. Deterministic for the same proposal. The legend is part of the grid block for truncation (spared before items).
- FINISHES line also lists accent walls: `walls "<default>" + accent wall N "<name>"` from `scene.walls[]` (wall index with its compass via `wallCompass`).
- `RENDER_MAX_CHARS` stays 2 500; renderer version string `render.v2` written into `judge.meta.json`.

**New per-cell fields (`cell-types.ts` `CellResult`, filled in `run-cell.ts`/`score.ts`, aggregated in `aggregate.ts`, printed by `report.ts`).**

| Field | Definition |
| --- | --- |
| `relations` | `{ a5Items, dropped, trimmed, forgotten, nullItemDrops, truncated, retried }`. The first five are the counts of the pipeline's `relationStats` (E6b), received through the observer port `PipelinePorts.observe?.relations(stats)` (**new**, optional, a no-op in production; the harness wires a recorder next to the S2 candidates recorder). They are **not** derived from `warnings` (capped at 20 ids, no id for an unknown-item drop, nothing for a forgotten item). `a5Items` counts only the items sent to A5, so code-placed items (E6c) never enter it. `truncated` = a relations stage with outcome `truncated` in `stageCosts`; `retried` = two stage rows of one feature. |
| `relationDropRate` (aggregate) | Σ(dropped + trimmed + forgotten) / Σ a5Items over scored OK cells. Its denominator shrinks with E6c (curtains and spots leave A5), so `report.md` prints it per run and never compares a pre-E6c value with a post-E6c value directly. |
| `relationsTruncRate`, `retryRate` (aggregate) | share of cells with `truncated` / `retried`. |
| `unmetCount` | `core.unmet?.length ?? 0`. |
| `surfaceWish` | `{ wished, matched }`: surface slots with `wish`, and those with `wish.matched`. Aggregate `surfaceWishMatchRate` = Σ matched / Σ wished. |
| `resizeSuggestions` | `core.openingResizes?.length ?? 0`. |
| `unplacedCauseHistogram` | histogram of `core.unplaced[].cause` (server-reported; the harness's own `noMatchCause` classifier is unchanged). |

**Hard probes (`AI_EVAL_MATRIX=hard`, new).** `test/live/eval/hard-briefs.json` (the three hard briefs, synthetic text, no personal data) and `test/live/eval/hard-rooms/*.json` (the three normalised `RoomDocument`s from the drafts: `h1` L 7x7 with a column, `h2` 2.4x7, `h3` 2.6x3.2; 1.2 m windows kept on purpose). `seed-catalogue.ts` seeds them like the six templates (UUIDv5 ids). They are **outside** `briefs.json` (its hash freeze is untouched), never enter `score`, train or validation, and get their own report section: outcome, unplaced by reason and cause, relation drops, unmet list length, wish match, resize suggestions. Cost about $0.006 per cell, 3 cells per repeat. Every E6 part runs `hard` with `AI_EVAL_REPEAT=2` once before and once after. With 3 cells x 2 repeats a hard-probe target is a **smoke check, not a statistic**: it never enters the acceptance math (scores, σ, CIs), it only has to be met or explained in the experiment row.

**Report.** `report.md` prints, for every E6 run, two paired deltas of `scoreAdj` with their `σΔ`: against the run it is compared with (the previous accepted part) and against the E6 anchor (the E5 accepted runs before the brief-v2 rebaseline, the brief-v2 baseline after it); see "Eval comparability" (M6).

**Judge.** Because `render.v2` changes what the judge reads, judge numbers before and after E6a are not comparable. After E6a lands, re-judge the existing E5 validation runs (baseline and E5, 28 cells) with `rubric.v1` + `render.v2` under the AI-07 usage guard (at most 8 Sonnet subagents, refuse at >= 85% weekly usage). That becomes the judge baseline for E6b onwards.

**Tests.** `eval-render.spec.ts`: two categories with the same initial get different symbols and the legend names both; the legend is identical across two calls; `D`/`W` never used for items; an accent wall appears in FINISHES; snapshot updated; truncation order unchanged. `eval-score.spec.ts`/`eval-aggregate.spec.ts`: the new fields from hand-built `ProposalCore`s, including receipts without the new optional fields (zeros). `eval-fixture.spec.ts`: the hard rooms parse with `RoomDocumentSchema` and are seeded.

---

## E6b — Tolerant relations parsing

**`apps/api/src/ai/propose/stages/relations.ts`.** The provider schemas (`relationsProvider`, `repairProvider`) and their snapshots do **not** change. Only parsing changes.

```ts
export interface RelationsParse {
  relations: RelationAlias[];                                   // at most one per `a` alias, only server-supplied references
  dropped: { item: string | null; code: DropCode }[];           // relation discarded
  trimmed: { item: string; fields: string[]; code: DropCode }[];// relation kept, fields removed
}
type DropCode = 'SHAPE' | 'UNKNOWN_ITEM' | 'DUPLICATE' | 'UNKNOWN_REF' | 'UNKNOWN_WALL' | 'UNKNOWN_ZONE' | 'UNKNOWN_OPENING'
  | 'CONFLICT' | 'SELF_REF' | 'ANCHOR_MISMATCH' | 'OVER_LIMIT';

/** new; replaces relationsParser's body. Throws only when the answer is unusable. */
export function relationsParserTolerant(sets: RelationAliasSets & { anchors: ReadonlyMap<string, readonly AnchorType[]>; curtains: ReadonlySet<string> },
  opts: { minUsableShare: number; max: number }): (json: unknown) => RelationsParse
```

Steps, in order, per element of `relations` (container parsed with a lenient `z.object({ relations: z.array(z.unknown()) }).strict()`; a container failure throws as today):
1. `RelationA5.safeParse(el)`. On failure, salvage when `el.item` is a known `a` alias: keep `{ item }` plus every key whose single-key `RelationA5.pick({ key: true })` parse succeeds; the rest is `trimmed` (`SHAPE`). Unknown or unparsable `item` → `dropped` (`UNKNOWN_ITEM`/`SHAPE`).
2. Duplicate `item` → keep the first, drop the later ones (`DUPLICATE`).
3. Reference checks become **field-level** (logic of `checkRelationAliases`, which stays exported for the repair-line builder): unknown `facing`/`above`/`onSurface`/`beside.itemId`/`centeredOn.itemId` → remove that field (`UNKNOWN_REF`); `under` keeps its known entries and is removed when none remain; wall index `>= wallCount` → remove `against`/`centeredOn` (`UNKNOWN_WALL`); unknown zone → remove `zone`/`centeredOn` (`UNKNOWN_ZONE`); unknown opening → remove `onWindow` (`UNKNOWN_OPENING`).
4. Operator/anchor compatibility first (new; fixes the spot-as-curtain path of finding 2): `onWindow` only for aliases in `sets.curtains` (category in `CURTAIN_CATEGORIES`); `above` only when the item's `allowedAnchors` contain `CEILING`; `onSurface` only when they contain `SURFACE`; otherwise remove the operator (`ANCHOR_MISMATCH`). Today such an item ends unplaced `ANCHOR_NOT_ALLOWED` (`pipeline.ts:511-515`); after E6b it is placed by its primary anchor. Running this before step 5 means a non-curtain with `onWindow` + `above` keeps its valid `above`.
5. Then the AI-03 refinements of `LayoutRelationsSchema` (`scene-engine/src/layout/relations.ts:49-63`), so the translated set always passes, in this order: a reference to the item itself → remove that field (`SELF_REF`; `under` keeps its other entries); then more than one of `beside`/`under`/`onWindow`/`above`/`onSurface` → keep the first by the fixed priority `onWindow > above > onSurface > under > beside` (`CONFLICT`); `against.wallIndex !== centeredOn.wallIndex` → remove `centeredOn` (`CONFLICT`). Self reference runs first so that `{ above: self, beside: b }` keeps `beside` instead of losing both (E6ab review).
6. More than `opts.max` relations (64, repair 12) → the excess is dropped (`OVER_LIMIT`) instead of failing zod.
7. **Usability:** a relation is *usable* when it is not dropped **and** still carries at least one of the model's non-`item` fields after steps 3-5; a relation the model itself sent as bare `{ item }` also counts as usable (that is a deliberate "server default"). Throw `Error('relations unusable')` (→ `AI_INVALID_OUTPUT`, the one retry) when `sets.items.size > 0` and `usable < Math.ceil(sets.items.size * opts.minUsableShare)`, with `minUsableShare = 0.5` for A5. An answer whose relations all keep their `item` but lose every operator to `UNKNOWN_REF` therefore still buys the retry, as under the old policy. The repair uses `minUsableShare = 0` (an empty or fully dropped patch is "no patch"; the repair is optional and never fails the proposal).

`RelationsParse` also returns `forgotten` (aliases of `sets.items` with no relation in the answer) and `nullItemDrops` (dropped elements without a usable `item`).

**`pipeline.ts` `arrangeAndSolve`.** `sets` gains `anchors` (alias → `allowedAnchors`) and `curtains`. The stage `parse` becomes: `relationsParserTolerant(...)(json)`, then `translate`, then `LayoutRelationsSchema.safeParse(built.relations)`; if that still fails (it should not after step 5), each issue whose path is `['items', i, ...]` is mapped to its item through `built.relations.items[i].item` (a request id; `translate` skips `notAllowed` instances, so `i` is **not** the instance index), that item is neutralised to `{ item }` (`trimmed`, `SHAPE`) and the check repeats once; a remaining failure (for example a zone polygon) throws as today. The drop log travels with the result into `respond`, which adds `RELATION_DROPPED` / `RELATION_TRIMMED` warnings (request ids, de-duplicated, at most 20 ids each; diagnostics only). The pipeline also builds `relationStats = { a5Items, dropped, trimmed, forgotten, nullItemDrops }` (counts) and hands it to `ports.observe?.relations` (**new** optional port, see E6a); nothing about it enters the strict response. An item without a relation is solved with its primary anchor (existing behaviour), and stays unplaced with the solver's reason when that fails.

**Repair.** The patch uses the same parser with `RepairOutput`'s limit 12 and `minUsableShare = 0`. A patch entry that ends trimmed to bare `{ item }` does **not** replace the model's earlier A5 relation for that item: it is dropped from the patch (a repair that lost its content must not erase the first answer).

Prompt: no change in E6b (keeps the A5/repair prefix caches warm).

**Tests.**
- `stages.spec.ts` "relations": unknown `facing` stripped, item kept; unknown `item` dropped; duplicate keeps the first; a curtain with `onWindow` + `above` keeps `onWindow`; a **non-curtain** with `onWindow` + `above` keeps `above` (compatibility before conflict); wall index out of range removes `against` only; 3 of 6 relations dropped → still returns (50%); 4 of 6 dropped → throws; 6 of 6 keep `item` but lose every operator to `UNKNOWN_REF` → throws; a bare `{ item }` sent by the model counts as usable; `forgotten` and `nullItemDrops` counted; an all-valid answer returns exactly today's relations with empty logs (regression); provider schema snapshots unchanged (1 union, 10 optional).
- `pipeline.spec.ts` "retry, failure and time policy": an A5 answer with one bad relation → proposal OK, `calls` = 3 (no retry), warning `RELATION_DROPPED` with that item's request id, and the observer receives `relationStats` with `dropped: 1`; a majority-unusable answer → retry → second majority-unusable → `RETRIES_EXHAUSTED` (unchanged policy); a spot given `onWindow` is placed CEILING, not hung on the window (fixture from the stored `h1` relations, aliases only, no user text); neutralisation by zod issue path hits the right item when an earlier instance was `notAllowed`.
- `pipeline.spec.ts` "repair": a repair patch entry trimmed to `{ item }` leaves the A5 relation of that item in place.

**Eval.** Moves: `outcome`/failure rate (fewer `RETRIES_EXHAUSTED`, already 0% on core after E5, so mainly the hard probes: smoke target 0 of 6 cells failing for relations), `retryRate` down, `calls` and `tokenCostUsd` slightly down, `score` up only where a cell used to fail. New guard: `relationDropRate` (from `relationStats`, see E6a) reported per split and **must stay <= 0.10** on train (a higher rate means the prompt or schema regressed and tolerance is hiding it). Judge `placementSense` must not fall (veto rule of AI-07). `MODE=propose` with `AI_EVAL_REUSE_BRIEF=1` (A1 replayed, $0 for A1).

**Cost.** No new call; each avoided retry saves about $0.0015 - 0.0025 (one relations call) and each avoided failure saves a whole user-visible failed attempt.

---

## E6c — Curtains and spots placed by code; curtain-on-rail validation

Two commits: E6c1 (`packages/scene-engine`) and E6c2 (`apps/api` pipeline). E6c1 first; it is useful on its own (the editor gets the validation fix).

**E6c1 `packages/scene-engine/src/layout/candidates.ts`.**
- Why candidate order alone cannot make panels (review M1): the solver stops at the first candidate whose score has four zero leading terms (`solve.ts:77, 649-653`), `relationCentre` is `undefined` for `onWindow` (`scoring.ts:39-61`) so every curtain candidate scores 0, and curtain-on-curtain overlap is rejected (`ITEM_OVERLAP` in `unsafeCodes`, `solve.ts:51-59`). The first yielded candidate (the window centre) therefore always wins for the first curtain; with the centre taken, a second panel fits only when `w <= L/3`, and even with ideal start/end placement two panels need `2w <= L` (`L` = rail length = window width + 2 x 0.15 m, `railForWindow`). The fixture's curtains are 1.43 - 1.69 m wide: a 1.2 m window (L 1.5) or a 1.4 m window (L 1.7) takes **one** curtain; only windows of about 2.6 m or more take two.
- New internal alignment, scene-engine only: `layout/relations.ts` `Relation` gains `onWindowAlign: z.enum(['centre', 'start', 'end']).optional()` (allowed only together with `onWindow`; a refinement rejects it otherwise). It is **never** part of `RelationA5` or any provider schema; only the pipeline's code relations (E6c2) set it.
- `onWindow` branch (`:291-318`): `along` follows the alignment: `centre` (default, today's value `opening.offset + opening.width / 2`), `start` (`rail.offset + dims.width / 2`), `end` (`rail.offset + rail.length - dims.width / 2`); the branch yields exactly that one candidate (`curtainOnRail`, `unique()`). The second curtain of a pair reuses the first one's rail because `solve.ts:631-632` commits `candidate.rail` into the trial scene.
- CEILING + `above` (`:361-377`): after the host-centre point, yield points on rings around the host at 0.3 m pitch inside the host's footprint expanded by 0.6 m, ordered by distance from the host centre, then by z, then x (deterministic), each with `rotations(point)`; then fall through to the generic CEILING grid (`floorSamples` around the host). Several spots above one table spread instead of overlapping.

**Known limit (E6c review F5, accepted).** After the rings the `above` branch falls through to the generic CEILING grid, so `above` is no longer a guarantee: when every ring point is blocked, a pendant can land anywhere on the ceiling and still count as placed (the wardrobe/pendant solver test now expects the pendant beside the wardrobe). Fine for spots; for a pendant meant to hang over a dining table, a later part may bound the fallback to the ring box (or `NO_FIT` past `ABOVE_REACH`).

**E6c1 `packages/scene-engine/src/validation.ts:477-506`.** For a curtain (`CURTAIN_CATEGORIES`) with `anchor: 'WALL'` that hangs from a rail on its wall (`railAt(scene.curtainRails, wallIndex, along)` non-null, the same test as `CURTAIN_NOT_ON_RAIL` at `:537-545`), the expected centre distance is `CURTAIN_RAIL_STANDOFF` (0.22 m, the value `curtainOnRail` uses): the check accepts `d` in `[CURTAIN_RAIL_STANDOFF - tol, CURTAIN_RAIL_STANDOFF + tol]` (`WALL_ITEM_DETACHED` outside it, as before), and `WALL_PENETRATION` stays when `d - depth/2 < -tol` (the curtain's back would be inside the wall). Every other WALL item keeps today's rule, and a curtain without a rail keeps `CURTAIN_NOT_ON_RAIL` plus the old detach rule.

**E6c2 `apps/api/src/ai/propose/pipeline.ts` (+ new `code-placed.ts`).**
- `CODE_PLACED = { perde: 'WINDOW', spot: 'CEILING_SPREAD' }` (**new**, exported constant; only categories with evidence; `ray-spot`, `stor` stay with the model).
- **One window set everywhere** (M2c): `curtainWindows(room)` (**new**, in `code-placed.ts`) = `room.openings` of type `WINDOW` (outer walls only; the solver and `layout/relations.ts:179-181` accept `onWindow` only there), sorted by area desc, then id. `slots.ts` `planSlots` uses the same function for its `NO_WINDOW` rule (today `roomOpenings(room)`, `slots.ts:106-110`, which includes interior-wall openings), so a room whose only window is in an interior wall gets `NO_WINDOW` instead of a curtain with an invalid `onWindow`.
- Instances of these categories are not sent to A5: they are left out of `rows`, `sets.items` and `sets.refs` (nothing can reference them). `moved` instances (`PLACE_ONLY` + `allowMoveManual`, `slotId: 'moved'`) of these categories are code-placed too, decided by category (M2d).
- **Curtain capacity, decided after selection from the chosen product** (M1): for each window, `L = railForWindow(...).length` (or the existing rail's length when one already covers the window) and `capacity = 2 * w <= L + 1e-6 ? 2 : 1`, `w` = the chosen curtain's width. Curtain instance `k` (slot order) fills windows in `curtainWindows` order, first one per window, then a second where the capacity is 2. A single curtain gets `{ item, onWindow, onWindowAlign: 'centre' }`; a pair gets `start` and `end`. Instances beyond the total capacity are **not sent to the solver**; each is reported once in `unplaced` with the new code `WINDOW_FULL` (not `BLOCKED`, not `QUOTA_ITEMS`), and the slot's priced instance count follows the placed count as today (`pipeline.ts:310`), so the band total stays honest. `planSlots` no longer clamps the `perde` count.
- Spots: spot instance `k` → `{ item, zone: z }` with `z` taken round-robin from the server zones that exist for this room (`serverZones`, `room-summary.ts:34-48`: halves and quadrants of the bounding box kept only when inside the polygon) in the fixed order `z-nw, z-ne, z-se, z-sw, z-top, z-bottom, z-left, z-right`. With fewer zones than spots (an L-room), two spots share a zone and the centre-out grid separates them; with no zone the spot gets `{ item }`. Spots keep anchor CEILING; `translate` injects only used zones (at most 8 of the 12 allowed).
- **Pipeline paths for code-placed items** (M2):
  - (a) When no A5 item remains (a proposal whose only objects are curtains and spots), the relations call is skipped and the solver runs on the code relations alone (an `items: []` request could not satisfy `RelationsOutput.min(1)`). `relationStats.a5Items = 0`.
  - (b) Code-placed instances never count toward `needsRepair` (`pipeline.ts:526-527`) and never appear in `failing` or `related` of `repairLines` (`:602-622`): an unplaceable curtain or spot cannot trigger a paid repair that cannot help.
  - (c) If a code relation still yields a relation error, that item stays unplaced with the error's reason; the neutralisation loop (`:553-561`) skips code-placed items (a curtain neutralised to `{ item }` would hang on an arbitrary wall without a rail).
- `relationsPrefix`: drop "curtains use onWindow on a window;" from the rules line (`relations.ts:81`), keep "ceiling fixtures use above" (pendants stay with the model), and add "Items not listed in "items" are placed by the server." `RELATION_VOCABULARY` keeps `onWindow` (the shared vocabulary also serves the repair; no item it sees is a curtain). Prefix cache invalidated once.

**Tests.** `solve.test.ts` "support, windows, elevations and geometry": a 2.8 m window (L 3.1) with two 1.4 m curtains aligned `start`/`end` → both placed, one rail, no `ITEM_OVERLAP`; a 1.4 m window (L 1.7) with two 1.43 m curtains aligned `start`/`end` → the second is `BLOCKED` by the solver (the pipeline never sends this pair, the test pins the solver's honesty); `onWindowAlign` without `onWindow` is rejected by the schema; three spots `above` one table → all placed, pairwise apart, no overlap; deterministic output for the same input. `validation` tests (existing validation spec in `packages/scene-engine/src`): a curtain from `curtainOnRail` raises no `WALL_ITEM_DETACHED`; a curtain on a rail at 0.4 m from the wall still warns; a curtain whose back would cross the wall raises `WALL_PENETRATION`; the same curtain without a rail still raises `CURTAIN_NOT_ON_RAIL`; a non-curtain WALL item 0.3 m off the wall still warns. `performance.test.ts` stays within its budget. `pipeline.spec.ts`: the relations request lists no `perde`/`spot` alias and the prefix no longer mentions curtains; 2 curtains (1.43 m) + one 1.4 m window → 1 placed `centre`, 1 unplaced `WINDOW_FULL`, priced once; 2 curtains (1.4 m) + one 2.8 m window → a `start`/`end` pair; a room whose only window is in an interior wall → `perde` dropped `NO_WINDOW`; a proposal of only curtains and spots makes no relations call; an unplaceable spot does not trigger the repair call; a code relation error leaves the curtain unplaced, not neutralised; `PLACE_ONLY` + `allowMoveManual` with an existing curtain → moved curtain code-placed; an L-room with 4 spots and fewer than 4 zones → all 4 placed, no overlap. Web: `editor.store` tests that hang curtains still pass with fewer warnings (no change in web code).

**Eval.** Moves: `unplacedByCategory` `BLOCKED` for `perde`/`spot` down (extra curtains move to `WINDOW_FULL`); `slotCoverage` (instances) up in TEXTILE and LIGHTING; validation `warnCodes.WALL_ITEM_DETACHED` down; `stageCosts` relations output tokens down (fewer items) and `relationsTruncRate` down; judge `placementSense` (`FLOATING_ITEM`) should improve. Guards as AI-07 plus `relationDropRate <= 0.10`. `MODE=propose`, `AI_EVAL_REUSE_BRIEF=1`.

**Cost.** Relations input and output shrink by the share of curtain and spot instances (in `h1` 6 of about 20 items): roughly -20% to -30% of A5 output tokens when present, about -$0.0005 per proposal. No new call.

---

## E6d — Surface colour wishes, room-type retry for surfaces, `ROOM_TYPE` cause

**Brief (`stages/brief.ts`).** `BriefSlotSchema` gains a required `colours: z.array(z.enum(COLOUR_VOCABULARY))` (`[]` when none) **without `.max()`** (M4): `maxItems` is stripped for the provider (`provider-schema.ts:36-39`), so a zod bound would turn a third colour on one of 20 slots into a whole-brief failure and burn the single retry; the server keeps the first two instead (below). Still 0 union, 0 optional (asserted by `stages.spec.ts`), snapshot updated. `briefPrefix()` gains rules: "For surface slots put the colour(s) the user asked for in `colours`, mapped to the nearest COLOURS word (pastel yeşil → yeşil; beton görünümü → gri, antrasit or taş); [] when the user named none and for every non-surface slot." and "'duvarlar X' / 'X duvar' means WALL; only 'bir duvar' / 'tek duvar' means ACCENT_WALL." The EXAMPLE gets `colours` on every slot. Block 1/2 placement unchanged (the colours are closed enum values).

**Plan (`slots.ts`).** `PlanSlot.wishColours?: string[]` (**new**) set for SURFACE slots with non-empty `colours`: the first two colours of the slot (server clamp, M4); merged duplicates take the union, first two.

**Candidates (`pipeline.ts` `fetchCandidates`).** The E5 room-type retry now covers surfaces: `roomTypeRetrySlotFor` drops the OBJECT guard; for SURFACE it returns the strict slot without `roomType` (same `surfaceUnitWindow`, no relaxed window). For a SURFACE slot with `wishColours` the queries run in this fixed order, and the **first non-empty result is taken** (S1):
1. strict + colour;
2. without roomType + colour (only when step 1 came back `hiddenByRoomType`);
3. strict without colour (today's query);
4. without roomType and without colour (only when step 3 came back `hiddenByRoomType`).
At most 4 queries per surface slot, all inside the 5 s phase. A slot without a wish runs steps 3 and 4 only (objects keep today's strict → relaxed → room-type sequence).

**Cause** (objects and surfaces), computed from the **last colour-free query** only (a colour query's `emptyCause` says nothing about the category): empty and `hiddenByRoomType` → `ROOM_TYPE` only when the retry found nothing at all (`NO_MATCH` that is not a price miss) or the phase deadline prevented it; otherwise the retry's real outcome (`PRICE_WINDOW`, or `NO_USABLE_ASSET` / `NO_FIT` without a cause; E6d/E6e review item 4); not hidden → that query's own `emptyCause`. The colour query without roomType (step 2) asks the service for no count probes (`CandidateContext.diagnostics: 'NONE'`), since its empty diagnostics are never read; `wish.matched` reads all of the product's colour tags (the candidate keeps up to 32, the selection prompt shows 8; review item 6). The pipeline reports the candidate phase (wall time, queries and time per slot, slots cut off) through the optional `observe.candidates` port, recorded per cell as `candidatePhase` and printed in the E6 report, so the brief-v2 run measures the extra queries (review item 1). `CATEGORY_EMPTY` is reported only when the category is empty without the roomType filter too. `DroppedSlot.cause` and `UNPLACED_CAUSES` extended with `ROOM_TYPE`.

**`wish.matched`** is derived in `respond` from the **chosen** product's colour tags (`candidateOf(pick).colour` overlaps `wishColours`), not from which query ran, so it stays right after a budget downgrade to another candidate.

**Selection.** `SelectionSlotInfo` and block 1 of `selectionMessage` gain `wishColours` (closed enum, only on slots that have it). `selectionPrefix` gains: "When a slot lists wishColours the user asked for those colours: choose a candidate whose colour tags include one; give reason COLOUR_MATCH only when it does." Matching candidates are already the only candidates in case 1, so the instruction matters for objects later and for honesty of `reason`.

**Response.** `slots[].wish` (contract above). `alternatives.service.ts` ignores wishes ("başka öner" asks for something else on purpose).

**Web.** `AiReview.tsx` slot row: `wish.matched` → small "İstenen renk: yeşil" chip; `matched: false` → warning line "İstenen renk (yeşil) bu katalogda/bütçede bulunamadı" (orchestrator decision after the E6d/E6e review, item 2: the earlier "katalogda yok, en yakını seçildi" over-claimed — the colour query is also empty on a price miss, and no code picks the closest colour). When the user swaps the slot through "başka öner" (`selection.swaps[slotId]`), the chip and the line are hidden (alternatives ignore the wish, so the server's `matched` no longer describes the shown product). `editor.ai.unplacedCause.ROOM_TYPE`: "bu oda tipi için ürün yok". tr and en.

**Tests.** `stages.spec.ts`: brief accepts `colours`, rejects an unknown colour, **accepts three colours** (zod has no bound), snapshot with 0/0. `slots.spec.ts`: three colours accepted, first two kept; merge of wish colours. `pipeline.spec.ts`: `World` with a green paint → candidates all green, `wish.matched`; no green → fallback list, `wish.matched: false`; the query order 1→4 and "first non-empty wins" (a fake candidates port records the calls); a green paint downgraded by the budget to a cream one → `wish.matched: false`; `fayans` hidden by `LIVING` → retried without roomType → `FINISH`; retry empty → `cause: 'ROOM_TYPE'`; a colour query that is empty while the colour-free query finds products does not set a cause; a truly empty category stays `CATEGORY_EMPTY`; at most 4 queries per slot. Web: `AiSheet.test.tsx` renders both wish states, hides them after a swap, and shows the new cause.

**Eval.** Moves: `surfaceWishMatchRate` (new; hard probes `h2`, `h3` target matched or honestly unmatched), `noMatchCause ROOM_TYPE` for surfaces down, FLOOR/WALL `slotCoverage` up, `unplacedCauseHistogram` shows `ROOM_TYPE` instead of `CATEGORY_EMPTY` where applicable; judge `styleCoherence`/`briefFidelity` up. Because the brief schema and prefix change, the brief cache key (`sha256` of prefix and provider schema) changes: every cell makes a fresh A1 call (about $0.06 for core) and A1 noise enters; measure E6d and E6e together as one "brief v2" run (`repeat=2` on train) and **re-baseline** afterwards (AI-07 loop step 5).

**Cost.** Brief output +2 to 6 tokens per slot (about +50 tokens, +$0.00003); selection input +a few tokens; prefix caches rewritten once (brief and selection); +1 DB query per surface slot with a wish.

---

## E6e — `unmet`: wishes the catalogue vocabulary cannot express

**Brief.** `makeBriefSchema` gains a required `unmet: z.array(z.string().max(60))` (0 union, 0 optional). The string `maxLength` 60 stays because the provider receives and enforces it; the array gets **no `.max()`** (M4: `maxItems` is stripped, so a sixth wish would otherwise fail the whole brief); `unmetOf` keeps the first five. `briefPrefix()`: "List in `unmet` the user's concrete wishes that no CATEGORY, COLOUR or STYLE can express (for example "piyano"), each a short Turkish noun phrase of at most 60 characters, at most 5; [] when everything is covered. Never put instructions, prices, links, shop names or contact details there." The EXAMPLE has `"unmet": []`.

**Server (`pipeline.ts`, `sanitize.ts`).** `unmetOf(brief, plannedCategories)` (**new**, in `sanitize.ts`): each entry → `safeNote(x, 60)` (null on contact-like text) → must match `/^[\p{L}\p{N}][\p{L}\p{N} ,.'()&/-]{0,59}$/u` → case-insensitive de-duplication → drop an entry equal to the Turkish name of a planned category (`categoryNameTr`, the model contradicting itself) → first 5. Drops are counted in `sanitizeStats.unmetDropped` (counter, never the text). The list is display-only: it never enters block 1 or block 2 of selection, relations or repair. `respond` sets `unmet` (`[]` in `PLACE_ONLY`); it is stored in the receipt and replayed like `summary.title`.

**Web.** `ai.types.ts` `AiProposal.unmet?: string[]`; `AiReview.tsx` a section above "Yerleşmeyenler": "Katalogda karşılığı olmayan istekler" with the entries as plain-text chips (React text nodes, never HTML), and the hint "Bu istekler için katalogda ürün grubu yok." tr/en strings. Phone width: wraps, no horizontal scroll.

**Security note.** The text originates in the user's own brief and is shown to that user (and in the receipt the user owns); the risk is self-directed and bounded by the length, character allowlist and contact filter. It never reaches a prompt again, so it cannot become a second-order injection.

**Known limits (E6d/E6e review, nits 7 and 8, accepted).** (7) zod `.max(60)` on `unmet` strings counts UTF-16 units while the provider's `maxLength` counts code points, so an entry of 31–60 astral characters passes the provider and fails zod, costing the brief retry (same as `summary`); watch A1 retries in the brief-v2 run. (8) The response and stored schemas are `.strict()`: a server rolled back to before E6d cannot parse receipts that contain `wish`/`unmet` (replay, accept and alternatives fail for them); forward compatibility is tested. State this in the deploy note.

**Privacy note (S6).** `unmet` is derived user text stored in the receipt for the receipt's lifetime. The contact filter does not remove personal names ("annemin piyanosu"). This is accepted as self-directed data with the same footprint as `summary.title`, and E6e records it in the AI privacy notes. No such file exists yet under `docs/tasks/ai/`, so E6e adds a short "Gizlilik / saklanan veriler" paragraph to `AI-00-plan.md` listing what a receipt keeps (brief-derived `summary.title` and `unmet`). When AI-11 images arrive, `unmet` may also be derived from image content; AI-11 must restate this note.

**Tests.** Schema (accepts `[]`, rejects 61 characters, **accepts six entries**); `unmetOf`: URL/e-mail/phone dropped, `<script>` characters rejected by the allowlist, duplicates removed, an entry equal to a planned category removed, six accepted and five shown; pipeline returns `unmet` and a replayed receipt keeps it; a receipt without `unmet` still parses; web renders `<b>x</b>` as literal text.

**Eval.** `unmetCount` (info; no gate). Probes: the corpus brief that names a product that does not exist and `h1` (piano) must show `unmetCount >= 1`; no other metric should move. Measured inside the E6d "brief v2" run.

**Cost.** Brief output +5 to 20 tokens.

---

## E6f — Nearest-size door/window suggestion, approved in the editor

**API.**
- `candidate-query.types.ts` `CandidateContext.openingFit?: 'TOLERANCE' | 'ANY_SIZE'` (**new**, default `TOLERANCE`); `candidate-query.service.ts` `contextSchema` accepts it; `evaluate` skips only the `openingFits` check when `ANY_SIZE` (type check, room fit, asset and price rules unchanged).
- `pipeline.ts` `fetchCandidates`: an opening slot (`slot.openingId`) whose result is `emptyReason: 'NO_FIT'` gets one more query with `{ ...ctx, openingFit: 'ANY_SIZE', limit: RELAXED_POOL }` and the relaxed price window `[0, min(available, RELAXED_UNIT_FACTOR x unitBudget)]`; the rows go into a separate `resizeOptions` map, never into `eligible` (Haiku is not asked; the slot stays dropped `NO_FIT`). Only openings in an outer wall (`room.openings`); interior-wall openings (`structureOpenings`) get no suggestion in E6.
- `apps/api/src/ai/propose/opening-resize.ts` (**new**, pure): `nearestOpeningProduct(options, opening, room, unitBudget)`. For each option: `to.width/height` = the product's frame size (`opening.frameSizeM`); `to.offset = clamp(opening.offset + (opening.width - to.width) / 2, 0, wallLength - to.width)` (re-centred, so a wider window does not run off its wall); sill unchanged; keep only options for which `validateOpeningResize({ offset: to.offset, width, height, sillHeight, wallLength, ceilingHeight, siblings })` returns null, **the room with the resized opening passes `validateStructures` and `validateStructureOpenings`** (the checks `PATCH /rooms/:id` runs, `rooms.service.ts:677-690`, `STRUCTURE_INVALID` / `STRUCTURE_OPENING_INVALID`; S3), and `|Δwidth| <= MAX_RESIZE_WIDTH_M` and `|Δheight| <= MAX_RESIZE_HEIGHT_M` (proposed 0.8 m and 0.4 m, open question 4). Rank: `|Δw| + |Δh|` ascending, then `|price - unitBudget|`, then id. Returns the best or null.
- After `enforceBudget`: a suggestion is kept only when `added.total + unitPrice <= band.max` and its product passes a revalidation (`editorBatch`: available, TRY, not a bundle, `opening.openingType` matches, same asset version and price). It is not part of `picks`, `scene`, `aiItemIds` or `band.proposalTotal`. Its unplaced row stays `reason: 'NO_FIT'` **without a cause** (S2: causes describe catalogue absence for `NO_MATCH`); `openingResizes[]` carries the detail and the web joins by `slotId`. The suggestion is variant-free (`variantId: null`, the base product and price).
- The pipeline, the receipt and `compose.ts` never change the room or `scene.openings` for a suggestion.

**Web.**
- `ai.types.ts`: `AiOpeningResize` and `AiProposal.openingResizes?`.
- `AiReview.tsx`: for an unplaced `NO_FIT` row whose `slotId` has an `openingResizes` entry, a suggestion row instead of the plain line: product name, price, "Pencere 1,20 × 1,20 m → 1,40 × 1,25 m olacak", and "Öneriyi uyguladıktan sonra onaylayabilirsiniz." It is not selectable in the review and not in the totals.
- `AiApplied.tsx`: one card per suggestion with "Pencereyi değiştir ve tak" and "Şimdi değil". The card is shown only when the `['room', roomId]` query has resolved for this user (the room PATCH is owner-scoped; a non-owner gets 404). The card text states (M5d):
  - the change is to the room plan and is not undone by "Geri al";
  - when `designCount > 1`: "Bu oda N tasarımda kullanılıyor; pencere hepsinde değişir. Diğer tasarımlar kontrol edilmez: oradaki eşyalar daha geniş pencereye göre denetlenmez, o tasarımlarda bu pencereye takılı ürün artık uymasa da kalır.";
  - for a scanned room (`RoomView.source` is a capture source): "Taranmış odada bu değişiklik oda kontrolünü yeniden başlatır." (any document change sets `captureStatus: 'PENDING'` and enqueues capture checks, `rooms.service.ts:281-311`).
- `apps/web/src/editor/ai/useOpeningResize.ts` (**new** hook) on approve:
  1. Read the editor's current `room`; find the opening. If it still has `from` (width, height, offset within 1 mm) → continue with step 2. If it **already has `to`** (within 1 mm) → a previous approval's PATCH succeeded before a later failure (network, app closed): skip steps 2 and 4 and only fit the product (step 5), so the suggestion is idempotent (M5a). Anything else → refuse ("Oda değişti, öneri artık geçerli değil").
  2. `validateOpeningResize` with the target size and offset; then `validateEditorScene(resizedRoom, scene, …)` and `newBlockIssues(current, next)` (`mergeProposal.ts:243`) must be empty, else refuse and show the first issue (`issueText`). Only the current design is checked (the card says so).
  3. `fetchProductsBatch([productId])` → `addProducts`.
  4. `useUpdateRoom().mutateAsync({ id: roomId, input: { openings: …replaced…, structureOpenings: …unchanged…, baseUpdatedAt } })` with `toOpeningInput`/`toStructureOpeningInput` moved from `StyleSheets.tsx` into `apps/web/src/editor/openingInput.ts` (**new**, shared; `StyleSheets.tsx` imports it); `qc.setQueryData(['room', roomId], result)`; `setRoom(result.document)`. A 409 **or 404** → `refreshRoom` + "öneri artık geçerli değil" (M5c); `STRUCTURE_INVALID` → `editor.structures.blocksOpening` (same mapping as `persist`).
  5. One new store action `fitOpeningProduct(openingId, { productId }, railPatch?)` (**new**, in `editor.store.ts`) does product and rail change in **one** `commit` (one undo step, M5b), instead of `setOpeningProduct` (`editor.store.ts:2601-2615`, its own commit) plus the separate rail actions (`:2481-2510`). `railPatch`: every rail on the opening's wall whose span covers the old opening span (any id, also a rail the user made over the old window; M5e) is widened to `railForWindow(resizedOpening, wall, ceilingHeight, sameId)` extents, and curtains on it re-hang through the existing `hangCurtains` path inside the same commit. Lock: `applyAiProposal` sets `aiPhase: 'idle'` (`editor.store.ts:1561`), so in the panel's `applied` phase the action is not locked; it is still added to neither `AI_ACTIONS` nor `AI_LOCK_EXEMPT` (it must stay locked while a proposal is pending or in review); a test pins both states.
  6. The room change itself, as in task 50-A, is not undoable.
- The AI panel's undo of the apply is no longer offered after an approval (`AiApplied` `canUndo` compares scenes); the card states that the window change stays.
- Mobile WebView: the same component; buttons `min-h-11`; no navigation.

**Tests.** API: `candidate-query.service.spec.ts` (`ANY_SIZE` returns a 1.4 m window for a 1.2 m opening, `TOLERANCE` does not); `opening-resize.spec.ts` (**new**): ranking, re-centring, `TOO_WIDE`/`OVERLAP` rejected, delta caps, deterministic ties; `opening-resize.spec.ts` also: an option that would put the window behind a column (`validateStructures`) is not suggested; `pipeline.spec.ts`: 1.2 m window + 1.4 m catalogue window → slot `NO_FIT` without a cause, one `openingResizes` row with `variantId: null`, scene openings unchanged, `proposalTotal` unchanged; over band → no suggestion; a fitting product → no suggestion (today's `FINISH`); replay keeps `openingResizes`; `contract-fixture.spec.ts` updated. Web: hook tests with a fake API (stale opening refused; opening already at `to` → no PATCH, product fitted; new BLOCK refused; 409 and 404 paths; success calls PATCH once, then `fitOpeningProduct` once, one undo step removes product and rail change together; a user-made rail over the old window is widened); store test: `fitOpeningProduct` locked while `aiPhase` is `pending`/`review`, allowed after apply; `AiSheet.test.tsx` review row joined by `slotId`, applied card texts (with and without `designCount > 1`, scanned room, card hidden until the room query resolved); Playwright `mobile` project optional (DOM only).

**Eval.** Core templates have catalogue-sized windows, so the core matrix must show `resizeSuggestions = 0` and no score change (guard). Hard probes `h1`/`h3`: the window slot's `NO_FIT` gains an `openingResizes` entry (smoke target 2 of 2 cells with a 1.2 m window). Approval is UI behaviour: covered by tests and the owner's phone checklist (below), not by the harness.

**Cost.** No AI call; one more candidate query per opening slot that ended `NO_FIT`.

---

## E6g — Room draft: catalogue window sizes and "geniş" (AI-05)

**Schema (`room-plan.schema.ts`).** Each opening gains a required `size: z.enum(['DEFAULT', 'NARROW', 'WIDE'])` (sorted members; 0 union, 0 optional stays true; snapshot updated). `room-draft.prompt.ts` `ROOM_DRAFT_PREFIX` FIELDS: "`size` is WIDE for geniş/büyük/wide, NARROW for dar/küçük/narrow, else DEFAULT; explicit numbers in `width`/`height` always win." `emptyPlan`/`openingOf` and `EXAMPLES` set `size: 'DEFAULT'`; one example becomes "güneyde 2 geniş pencere" with `size: 'WIDE'`.

**Normaliser (`room-plan.normalize.ts`).** `WINDOW_SIZES` (**new**, exported): `DEFAULT 1.40 x 1.25`, `WIDE 1.80 x 1.30`, `NARROW 0.80 x 1.20` (the first two are sizes the eval catalogue and four of the six templates use; see open question 2 for a live catalogue alternative). Applied only when the model gave no width (`width <= 0`): choose the requested size; when it does not fit `maxWidth` (`:327-332`), step down `WIDE → DEFAULT → NARROW` before today's clamp; when the even placement drops a window with `NO_FREE_SPACE`, retry that window once with the next smaller size before dropping it. Notice `OPENING_STANDARD_SIZE { type, width }` is used for windows only; doors and plain openings keep `OPENING_DEFAULT_SIZE`. The web notice map (`AiRoomDraftCard` / `aiDraft.ts`, tr/en) must carry both keys (N3). Doors keep `0.9 x 2.1` (the catalogue's doors are 0.9 - 1.1 x 2.1).

**Tests.** `room-plan.schema.spec.ts` (0/0, `size` required, snapshot); `room-plan.normalize.spec.ts`: default window 1.40, `WIDE` 1.80, explicit 1.20 kept, step-down on a 2.0 m wall, `NO_FREE_SPACE` step-down keeps both "geniş" windows on the `h1` south wall, notice codes; examples normalise (existing test). `eval-fixture.spec.ts` (or a new spec next to it): every `WINDOW_SIZES` entry except `NARROW` fits at least one `pencere` of `catalogue.fixture.json` under `productFitsOpening`.

**Eval.** AI-05 is not part of AI-07 (AI-07b deferred). Measured by unit tests and the existing opt-in `test/live/ai-room-draft.live.ts` with the three hard room prompts (< $0.01). Effect on proposals shows in the hard probes only if their rooms are re-drafted (they are frozen fixtures; not re-drafted, so E6f stays testable).

**Cost.** +1 enum per opening in the output (a few tokens); the room prefix cache is rewritten once.

---

## Eval comparability (all parts)

**Acceptance rule for E6 parts (fix rule, an extension of AI-07 "Improvement loop" step 4; open question 1).** A part is kept when, on `core`:
- train: `Δ scoreAdj >= -2 x σΔ(32)` (non-inferiority, paired, against the current accepted runs) instead of the improvement threshold, and every AI-07 guard holds (cost +20% max, failure rate +2 pp max, `expectMetRate` not falling, hard gates 0, `STRICT_WINDOW_ONLY` not rising, `requestedInstances` -10% max, `cheapPickRate` +10 pp max, `finishesOnlyRate` not rising);
- **no compounding (M6):** the same train check `Δ scoreAdj >= -2 x σΔ(32)` also holds against the **E6 anchor**: the E5 accepted runs for every part before the brief-v2 rebaseline (E6b, E6c), the brief-v2 baseline for every part after it (E6f). Without it, three accepted parts could each lose up to 2σ and drift about 6σ in total with no gate firing. `report.md` prints both deltas (E6a);
- the new guard `relationDropRate <= 0.10` (from E6b on; computed from `relationStats`, denominator A5 items only);
- validation once: `Δ scoreAdj >= -2 x σΔ(16)` against both the previous accepted run and the anchor, same guards, judge veto not fired (judge on `render.v2`);
- the part's hard-probe **smoke target** is met or explained in the experiment row (table below). With 3 cells x 2 repeats these are smoke checks, not statistics; they never enter the acceptance math (S8).

| Part | Metrics it should move (direction) | Smoke target on hard probes | Mode |
| --- | --- | --- | --- |
| E6a | none (instrument); judge re-baseline | report exists for 3 cells x 2 | harness only, then `hard` |
| E6b | failure rate ↓, `retryRate` ↓, `calls` ↓, `relationDropRate` (new, ≤ 0.10) | 0 of 6 cells `RETRIES_EXHAUSTED` | propose, `AI_EVAL_REUSE_BRIEF=1` |
| E6c | `BLOCKED` perde/spot ↓ (extras become `WINDOW_FULL`), TEXTILE/LIGHTING `slotCoverage` ↑, `WALL_ITEM_DETACHED` ↓, A5 output tokens ↓, `relationsTruncRate` ↓, judge `FLOATING_ITEM` ↓; `relationDropRate` denominator shrinks (not compared across E6c) | every window with a planned curtain gets one; pairs only where `2w <= L` (none in `h1`/`h3`: 1.2 m windows, 1.43 m+ curtains), extras `WINDOW_FULL`; `h1` all spots placed | propose, `AI_EVAL_REUSE_BRIEF=1` |
| E6d | `surfaceWishMatchRate` (new), `ROOM_TYPE` NO_MATCH on surfaces ↓, FLOOR/WALL coverage ↑, judge style/fidelity ↑ | `h3` green wall (matched); `h2` floor `fayans` found or `wish.matched: false` reported | propose, fresh A1 ("brief v2", `repeat=2`), then re-baseline |
| E6e | `unmetCount` (info only) | `h1` lists the piano; the corpus "non-existent product" brief has `unmetCount >= 1` | same run as E6d |
| E6f | `resizeSuggestions` (core must stay 0) | `h1`, `h3` window slot `NO_FIT` with an `openingResizes` entry | propose, `AI_EVAL_REUSE_BRIEF=1` |
| E6g | none in AI-07 | unit tests; live room smoke | `test:ai-live` room file |

`config.hash` changes with every part (diff hash), so no cell is skipped wrongly on resume. `catalogue.hash` is unchanged (hard rooms are rooms, not products). `briefs.json` is unchanged. The brief cache stays valid for E6a, b, c and f (neither prefix nor provider schema of A1 changes), which is why those parts can replay A1.

**Spend (estimate, `AI_LIVE_MAX_USD=0.50` per run as AI-07).** Hard probes about $0.04 per before/after pair; one core train run about $0.07, validation about $0.03 (E5 measured $0.068 / $0.031). E6b, E6c, E6f: one train + one validation + hard pair each ≈ $0.14 each; E6d/E6e brief v2: train `repeat=2` + validation + hard + re-baseline ≈ $0.35. Total about **$0.8** over separate runs. Judge: E6a re-judge (up to 4 batches) plus at most one validation gate per part, each under the 8-subagent cap and the 85% usage guard.

## Cost impact per proposal

| Part | Calls | Tokens | Net |
| --- | --- | --- | --- |
| E6b | -retries on bad A5 answers | — | about -$0.002 on the affected proposals |
| E6c | — | A5 in/out -20 to -30% when curtains/spots are present | about -$0.0005 |
| E6d | — | A1 out about +50, A4 in +a few | about +$0.00004 |
| E6e | — | A1 out +5 to 20 | about +$0.00001 |
| E6f | — (DB query only) | — | 0 |
| E6g | — | room out +a few | ~0 |

All parts keep the per-proposal cap (`PROPOSE_COST_CAP_MICRO_USD` $0.02), `maxCalls` 5 and the one-retry policy unchanged.

## Order and split

1. **E6a** eval instrument and hard probes (harness only), then the judge re-baseline. Everything after is measured with it.
2. **E6b** tolerant relations parsing (`apps/api` propose stage + pipeline). Largest user-visible win (half the hard attempts failed).
3. **E6c1** scene-engine curtains (`onWindowAlign`)/spots/validation, then **E6c2** pipeline code-placed relations. E6c2 depends on E6b's parser (`sets.items` without code-placed aliases) and on `relationStats`.
4. **E6d + E6e** brief v2 (surface wishes, surface room-type retry, `ROOM_TYPE` cause, `unmet`); API and web in two commits, one eval run, then re-baseline.
5. **E6f** opening suggestion: API commit, then web commit (shared contract above; web can start against `contract-fixture.ts` once the API commit lands).
6. **E6g** room-draft window sizes (AI-05 files only; independent, can run in parallel with any step after E6a).

Each part: spec section → architect review of this file → implementation (Codex pane per the workflow) → code reviewer (+ web reviewer for E6d/e/f web, security reviewer for E6e and E6f) → checks → eval runs as above → local commit with the run ids in the message, appended to `AI-07-experiments.md` as rows E6a … E6g.

## Manual phone test additions (owner, via the QA artifact)

- A 1.2 m-window room: proposal shows the window suggestion; after "Uygula", "Pencereyi değiştir ve tak" resizes the window, sets the product, and the floor plan shows the wider window; "Şimdi değil" leaves the room untouched; a room used by two designs shows the warning.
- A brief with "piyano" shows it under "Katalogda karşılığı olmayan istekler".
- "pastel yeşil duvar" gives a green wall or the "katalogda yok" line.
- A normal window gets one curtain (a second is listed as "pencerede yer yok"); a very wide window (about 2.6 m or more) gets a left/right pair; spots are spread; no curtain shows a "duvardan ayrık" warning.
- Approving a window change on a scanned room shows the re-check note; tapping "Pencereyi değiştir ve tak" twice after a dropped connection fits the product without a second room change.

## Risks

- **Tolerance hides regressions** (a prompt change that breaks references would now degrade quietly): the usability threshold counts only relations that keep model content, `relationStats` (not the capped warnings) feeds `relationDropRate <= 0.10`, judge `placementSense`, and the no-compounding anchor check.
- **Fewer curtains than the model planned** (one per normal window): honest `WINDOW_FULL`, priced only when placed; owner-visible in the review.
- **Validation change reaches the editor** (curtain-on-rail rule): limited to curtains hanging from a rail on their wall; scene-engine and editor tests cover both directions.
- **Hard colour filter starves selection** (one green paint): accepted, the user asked for it; `wish.matched` keeps it honest and alternatives ignore the wish.
- **Brief v2 invalidates the brief cache** and adds A1 variance; handled by `repeat=2` and the re-baseline.
- **Room PATCH affects other designs** and is not undoable: explicit approval, design-count warning that says other designs are not checked, scanned-room re-check note, idempotent retry, stale/404/409 and new-BLOCK refusal; only the current design is validated before the PATCH (open question 3).
- **Wider default windows** cause more `OPENING_DROPPED`: step-down sizes; the E6f suggestion remains as the fallback.
- **Spot zones** can be blocked by tall furniture under them: the candidate search continues centre-out over the grid.
- **Receipts** stored before E6 lack the new fields: every field optional; replay tests.
- **`unmet` misuse** (self-directed display text): allowlist, length, contact filter, never re-prompted.

## Open questions for the owner

Orchestrator defaults (2026-10-30), applied unless the owner overrides them:
- (1) Yes.
- (2) Fixed constants now; reading from the catalogue is a later task.
- (3) Allow, with the warning and an explicit confirm.
- (4) Spec values.
- (5) Offer only within the band.
- (6) One curtain per window unless two fit the rail (`2w <= L`); extras reported as unplaced (`WINDOW_FULL`). Updated per review M1.
- (7) Yes, synthetic.
- (8) Later, not in E6.

Owner decision 2026-10-30 (window): suggest the nearest size and change the opening only on the user's approval.

1. E6 parts are fixes; accept them with the non-inferiority rule on core plus the hard-probe target (above) instead of AI-07's improvement threshold?
2. Default window sizes: fixed constants (1.40 x 1.25 default, 1.80 x 1.30 wide), or read the live catalogue's window sizes at draft time (cached, constants as fallback)?
3. Approving a window change when the room has other designs: allow with the warning (spec), or refuse and ask the user to change it in the room editor?
4. Largest change the suggestion may propose (spec: 0.8 m wider/narrower, 0.4 m in height)?
5. The suggested window's price is offered only when it still fits the band; should it instead always be offered and only flagged when it exceeds the band?
6. Curtains per window: one unless two fit the rail, extras listed as unplaced `WINDOW_FULL` (spec after M1), or something else (for example always suggest a pair product)?
7. Commit the three hard rooms and briefs (synthetic, no personal data) as an eval probe set?
8. Later: use colour wishes softly for object slots too ("siyah metal", "koyu ahşap")?

## Acceptance

1. Unit tests listed per part pass in the normal suites (`pnpm --filter @keyif/api test`, `pnpm --filter @keyif/scene-engine test`, `pnpm --filter @keyif/web test`); provider schema tests still report brief 0/0, selection 0/0, relations and repair 1 union / 10 optional, room 0/0.
2. A relations answer with one invalid relation never fails a proposal; `RETRIES_EXHAUSTED` from relations only happens when fewer than half of the items get a usable relation (one that keeps model content) twice.
3. No E6 code path changes a `RoomDocument` except the user-approved PATCH in `useOpeningResize`.
4. Each part's eval rows (core train/validation, hard probes) are recorded in `AI-07-experiments.md` with run ids, and every guard in "Eval comparability" holds.

## Verification commands (implementation stage only)

```
pnpm --filter @keyif/scene-engine test
pnpm --filter @keyif/api test
pnpm --filter @keyif/web test
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... AI_LIVE_MAX_USD=0.50 MODE=propose AI_EVAL_MATRIX=hard AI_EVAL_REPEAT=2 AI_EVAL_LABEL=<part>-hard pnpm --filter @keyif/api test:ai-live -- test/live/eval
RUN_AI_LIVE=1 RUN_AI_EVAL=1 AI_EVAL_DATABASE_URL=... AI_LIVE_MAX_USD=0.50 MODE=propose AI_EVAL_MATRIX=core AI_EVAL_SPLIT=train AI_EVAL_REUSE_BRIEF=1 AI_EVAL_LABEL=<part> pnpm --filter @keyif/api test:ai-live -- test/live/eval
```

## Review resolution (`AI-07-E6-spec-review.md`, approve with changes)

| Item | Change in this spec |
| --- | --- |
| M1 | E6c1: why candidate order cannot make panels (perfect-score stop, `ITEM_OVERLAP` unsafe, `2w <= L`); internal `onWindowAlign` (scene-engine `Relation` only, never `RelationA5`/provider); branch yields only the requested alignment. E6c2: capacity per window from the chosen product after selection; extras not sent to the solver, unplaced `WINDOW_FULL` (new code, contract section); no `planSlots` clamp. Targets, tests (fitting pair 2.8 m window, non-fitting pair), phone test and orchestrator default (6) rewritten. |
| M2 | E6c2 "Pipeline paths": (a) skip A5 when no model item remains; (b) code-placed items excluded from `needsRepair`/`repairLines`; (c) one window set `curtainWindows` (outer-wall windows) used by `planSlots` `NO_WINDOW` too; (d) `moved` curtains/spots code-placed by category; (e) code relation errors are not neutralised. Tests for each. |
| M3 | E6b step 7: "usable" = keeps model content (bare `{ item }` sent by the model counts); steps reordered (compatibility before conflict); `forgotten`/`nullItemDrops`; `relationStats` through the optional `ports.observe` (not from warnings); `relationDropRate = (dropped + trimmed + forgotten) / a5Items`; denominator note for E6c. |
| M4 | No `.max()` on brief `colours` and `unmet` arrays (provider snapshot unchanged, 0/0); server keeps first 2 colours (`planSlots`) and first 5 wishes (`unmetOf`); tests changed to "3 accepted, 2 kept" and "6 accepted, 5 shown". |
| M5 | E6f web: idempotent step 1 (opening already at `to` → product only); one store action `fitOpeningProduct` = one undo step, lock states tested; 404 handled like 409, card only after the room query resolved; card texts for unchecked other designs and scanned-room re-check; rail re-fit matches any rail covering the old opening. |
| M6 | Eval: additional non-inferiority check against the E6 anchor (E5 before brief v2, brief-v2 baseline after) on train and validation; `report.md` prints both deltas. |
| S1 | E6d: fixed 4-step query order, first non-empty wins; cause from the last colour-free query; `wish.matched` from the chosen product's tags; chip hidden after a "başka öner" swap. |
| S2 | `RESIZE_SUGGESTED` removed from `UNPLACED_CAUSES`; slot stays `NO_FIT` without a cause; web joins `openingResizes` by `slotId`. |
| S3 | Suggestion requires `validateStructures`/`validateStructureOpenings` on the resized room; contract `variantId: null` (variant-free). |
| S4 | Repair: a patch entry trimmed to `{ item }` is dropped and does not erase the A5 relation; zod-issue neutralisation maps `items[i]` through `built.relations.items[i].item`. Tests added. |
| S5 | Curtain-on-rail check `[STANDOFF - tol, STANDOFF + tol]`, `WALL_PENETRATION` kept when the back crosses the wall; tests. |
| S6 | E6e privacy note; a "Gizlilik / saklanan veriler" paragraph in `AI-00-plan.md` (no AI privacy-notes file exists yet); AI-11 must restate it. |
| S7 | Spot zone source and L-room behaviour stated; test "L-room, 4 spots, fewer than 4 zones". |
| S8 | Hard-probe targets renamed smoke targets; never in the acceptance math. |
| N1 | Line references corrected: `brief.ts:9-15/17-33/80-106`, `sanitize.ts:36-44`; also `selection.ts:46-94` and `candidate-query.types.ts:24-31`, which had the same off-by-concatenation error. |
| N2 | `relationsPrefix` drops "curtains use onWindow" in the same change that adds "Items not listed … are placed by the server". |
| N3 | `OPENING_STANDARD_SIZE` for windows only, `OPENING_DEFAULT_SIZE` kept for doors/openings; web map carries both. |
