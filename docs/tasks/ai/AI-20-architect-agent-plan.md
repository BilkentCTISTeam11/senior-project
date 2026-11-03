# AI-20: existing-item suggestions, then an interior-architect agent (plan, rev 1)

Status: **plan for owner review**. No code is changed by this document. Branch `feature/ai-assistant` (`/Users/ulasctmac/projects/keyif-ai`), HEAD `7dc83104`.

## 0. Trigger and owner decision (2026-11-03)

A FULL_ROOM proposal on a design that already had 19 items from an earlier applied AI proposal kept all 19 and added only 2. The orchestrator
proposed "replace earlier AI items the user did not move". The owner rejected it. Owner's words, translated faithfully:

> "Earlier applied AI items may be used again, or may not be used. That is entirely the design idea the AI product has in mind, so it is a
> flexibility, and an automatic replacement does not fit. If you move a product you placed, that may look intentional to the AI, because
> maybe you want to see that product there. If a product should be changed, the AI should ask about it. The AI should be able to make
> suggestions for products. Ideally we could use Haiku as an interior-architect agent and grow that agent with the features the app has."

The rules that follow from it, and that this plan keeps everywhere:

- **R1.** An existing item, whether placed by hand or by AI, is never moved, replaced or removed without the user approving it. Its `origin` does
  not matter.
- **R2.** The AI may design around existing items or not use them. Any change to an existing item is a **suggestion**, and the user approves each
  one separately. The default is not approved.
- **R3.** The long-term goal is Haiku as an interior-architect agent: it decides, it asks, it explains, and it uses the app's features through tools.
  **Haiku decides, code applies** (AI-00 rule): geometry, validation, prices and the scene change are always computed by code.

## 1. Current behaviour of existing items (verified in code)

| Aspect | FULL_ROOM | PICK_ONLY | PLACE_ONLY |
|---|---|---|---|
| Model sees existing items | yes. `existingAliases(working, ∅)` gives `e1..e40` (`room-summary.ts:existingAliases`, limit 40). Brief rows come from `existingItemRow` (`pipeline.ts:runWithin` ~l.479) | same, in the brief | no brief (`mode !== 'PLACE_ONLY'` guard) |
| Brief planning | prompt rule: *"Never plan a category the user already has in the room ("existing")"* (`stages/brief.ts:171`). Capacity subtracts the existing footprint (`capacity.ts:roomCapacity`, via `layoutDensityEstimate(...).fixedM2`) | same rule | n/a |
| A5 relations | existing items are `fixed` rows that *"stay where it is; arrange around it"* (`stages/relations.ts:257`). New items may refer to them (`refs` includes the fixed aliases, `pipeline.ts:arrangeAndSolve` ~l.1060) | not run | moved items are instances (`buildInstances(objectPicks, moved, …)`) |
| Solver | `solverInput.scene = input.working`. Existing items are obstacles and are never requests. A request for a `MANUAL` item without `allowMoveManual` fails `FIXED_ITEM` (`scene-engine/layout/solve.ts` ~l.1301) | not run | with consent (`allowMoveManual`, DTO `propose.dto.ts:29`) **all** `working.items` become movable requests |
| Review UI (`sheets/AiReview.tsx`, `ai/aiReview.ts:buildReview`) | rows exist only for new slots, finishes, baseboard and light preset. Existing items have **no row**, so the UI can do nothing with them | same | a `moved` group, one row per moved item, **default ON** except items that drifted since the request (`aiReview.ts:initialSelection`) |
| Apply | `mergeAiProposal` (`ai/mergeProposal.ts`) adds the selected new items in **one** `commit` (`editor.store.ts:applyAiProposal`, comment *"ONE commit: one `past` entry"*) | finishes only | moved poses too (`allowMove`) |

There is already a precedent for approved suggestions. `openingResizes` (AI-07 E6f, `propose.types.ts:OpeningResizeSchema`) are computed after
validation, never touch `scene`, `aiItemIds` or `band.proposalTotal`, and the user approves them in the review. They run **after** "Uygula" as a
separate room PATCH (`sheets/AiOpeningResize.tsx`), so they are not part of the single undo step.

**Gap.** In FULL_ROOM and PICK_ONLY the AI can only add. The brief rule and capacity steer it away from anything already in the room, so a furnished
room gets "+2 items". It has no way to say "this sofa is wrong for the style, try Y" or "move the TV unit to the other wall", and the review has
no row where the user could accept such a change. PLACE_ONLY is the opposite extreme: with consent, every item may move and all moves are
pre-selected. That fits PLACE_ONLY, but it conflicts with R1/R2 for the other modes. Items `e41+` are invisible to the model, though the solver
still treats them as obstacles.

## 2. Step 1 (near term): existing-item suggestions (AI-20a/b/c)

### 2.1 Behaviour

A FULL_ROOM proposal (and PICK_ONLY for SWAP/REMOVE only, see D1) may return up to **5** suggestions about existing items. Each suggestion is one of:
`MOVE` (to a code-computed pose), `SWAP` (for a catalogue product Y) or `REMOVE`. Each one is a review row with its own toggle, **default off**,
and a short reason. Approved suggestions are merged into the **same single commit** as the new items, so one undo reverts everything.
Unapproved suggestions change nothing.

### 2.2 Consistency decision: solve with existing fixed, suggestions must not invalidate the new layout

The options were:

- **(A) chosen.** Solve the new items exactly as today, with every existing item fixed. Compute suggestions afterwards against the finished
  proposal scene (new items included), and keep only the ones that leave every placed new item valid, whatever subset the user accepts.
- **(B) rejected.** Re-solve on accept, on the server or in the client. The user would get a layout they did not review, which breaks "what you
  saw is what you apply". It costs another round trip (up to 80 s) or a heavy client solve, and it complicates replay. The layout replay gates
  (`layout-replay.ts --gate`) stay byte-identical under (A), because the solve does not change.

What (A) gives up: the AI cannot plan new items into space that only a removal would free. That redesign is the agent's job. It suggests the
removal, the user approves, and the agent re-proposes (Step 2). Step 1 makes this explicit to the model: "suggest; do not plan around it".

Code rules that make any subset safe (`apps/api/src/ai/propose/existing-suggestions.ts`, new):

1. Never suggest anything about an existing item that a placed new item depends on. That covers relation targets (`centeredOn`/`beside`/`facing`
   an `e*` alias in the kept A5 relations), surface hosts or guests (`parentItemId` either way), and the lighting `fixtureItemId`. Removing or
   moving such an item would orphan the new layout.
2. **MOVE.** The model gives intent only (§2.3). Code builds one request for that item, with `allowMoveManual: true` and `scene` = proposal
   scene, and runs `solveLayout`. The obstacles are the proposal scene **plus every other suggestion's original and target footprint**. Accepting
   A without B, or both, can then never collide. The suggestion is kept only if the pose is valid, it moved more than 0.3 m or 15°, and
   `newBlockIssues` is empty.
3. **SWAP.** Code picks product Y with `CandidateQueryService.candidatesFor` (same category or the model's category, brief style and price window,
   `limit 3`). It trials `computeReplacement` (`editor.store.ts`, the pure core of `replaceItem`) on the proposal scene and keeps the first Y
   whose footprint stays inside the same obstacle union and adds no BLOCK issue.
4. **REMOVE** always frees space. Rule 1 alone keeps it safe. Items with surface guests are excluded in Step 1.
5. The web runs a final guard. `recomputePreview` already validates the merged preview. If a toggle combination adds a BLOCK issue, that toggle is
   disabled with a reason, and apply never commits an invalid scene.

### 2.3 Model call (stage `existing`, one Haiku call)

It runs after final validation, in parallel with the AI-15 notes (`designerNotes`). It is best-effort like notes: it has its own time floor
(skipped below 6 s left), no retry, and any failure means no suggestions; it never fails a proposal. It **counts against the $0.03 cost cap** and
is outside `maxCalls` (the notes precedent, `stage-runner.ts`). Input: the parsed brief fields (never raw user text, as in notes), the plan view
(`roomSummary`), the `e*` rows with a `dependsOn` flag (rule 1), and the placed new items by category and wall. Provider schema, within the
measured limits (`provider-schema.ts`: no oneOf, no min/max/maxItems, ≤16 unions, ≤10 optional):

```jsonc
{ "suggestions": [ {                     // code keeps the first 5 valid
  "item": "e3",                          // enum of eligible aliases
  "action": "MOVE" | "SWAP" | "REMOVE",  // enum
  "reason": "STYLE" | "COLOUR" | "SIZE" | "FLOW" | "FUNCTION" | "DUPLICATE",  // enum
  "note": "string",                      // sanitised, clamped to 120 chars, display only
  "toWall": 2 | null, "toZone": "z-ne" | null, "near": "a4" | null,   // MOVE intent (3 unions)
  "swapCategory": "slug" | null          // SWAP, enum of catalogue categories (1 union)
} ] }
```

### 2.4 Contract (`propose.types.ts`, additive and optional, so old receipts still parse)

```ts
existingSuggestions?: Array<{
  id: string; itemId: string; action: 'MOVE' | 'SWAP' | 'REMOVE'; reason: SuggestionReason; note: string | null;
  to?: { position: Vec3; rotationY: number; wallIndex?: number; anchor: AnchorType };          // MOVE
  swap?: { productId: string; variantId: null; unitPrice: number };                            // SWAP
  priceDeltaTry: number;                                                                       // SWAP: Y - old; REMOVE: -old; MOVE: 0
}>  // zod .max(5)
```

Like `openingResizes`, suggestions are never part of `scene`, `aiItemIds` or `band.proposalTotal`. The band is checked on the new items only (D3).
Request: `existingSuggestions?: boolean` (default per D1). It goes into `proposalInputHash` (bump `v: 2 → 3`) so replays stay exact.
`alternatives` ("Başka öner") also gets a `suggestion:<id>` row kind for SWAP (same service, same receipt authorisation).

### 2.5 Web (AI-20b)

- `aiReview.ts`: a new group `suggestions` with rows of kind `suggestion`. `AiSelection.acceptedSuggestions: Set<string>` (empty by default).
  `initialSelection` never adds to it. Drift rule: if the item's pose or product changed since the request, the row is disabled.
- `mergeProposal.ts`: after new items, apply the accepted suggestions in this order: REMOVE, then SWAP (`computeReplacement`), then MOVE
  (pose). It stays pure, and `applyAiProposal` stays a single `commit`, so undo is one step. The cost line shows the "new items" total and a
  separate "approved changes" delta. `fireAccept` gets `suggestions: { offered, accepted }` counts.
- `AiReview.tsx`: a row shows the item name, the action ("Duvar 2'ye taşı", "X yerine Y", "Kaldır"), the reason note and the price delta, with a
  toggle. The 3D preview highlights the row's item (`setHoveredItem`). It works in the mobile WebView unchanged (no native code).

### 2.6 Cost, latency, tests, replay

- **Cost.** One extra call. Measured proposals cost $0.0027–0.0037 (AI-19 live runs). Estimate +$0.0005–0.0008 (≈3–4k in, ≤500 out at
  $0.10/$0.50 per MTok). This is far below the $0.03 cap.
- **Latency.** The call runs in parallel with notes, so it adds about +0–3 s. Each MOVE costs one single-request solve (≤3 MOVE solves; budget
  ≤1.5 s total, measured in 20a), and each SWAP costs one candidate query. All of this stays inside the 80 s deadline, because the stage is
  skipped when time is short.
- **Tests (20a).**
  - Schema conformance in `provider-schema.spec`.
  - Prompt snapshot.
  - Rule 1 exclusion.
  - The pairwise-subset property: every subset of the kept suggestions applied to the proposal scene adds 0 BLOCK issues and 0
    `layoutUnreachableOpenings`. This is checked exhaustively for ≤5 suggestions, so 32 subsets.
  - Contract fixture for an old receipt without the field.
  - Hash v3.
- **Tests (20b).**
  - Merge order.
  - Single undo restores exactly.
  - Default off.
  - Drift disables the row.
  - Preview guard.
  - Playwright on mobile and desktop.
- **Replay and eval.**
  - The layout corpora (`e10e-ta/tb/v/hs`, informative `e9c0`) stay byte-identical, because the solve does not change. This is the gate.
  - New $0 suggestion replay: capture the `existing` stage output next to the layout capture (`AI_CAPTURE_LAYOUT_DIR`). Code re-runs rules 1–5
    on it.
  - New furnished-room cells: take solved e10e scenes as `working`, then run them live (small allowance, D9).
  - Metrics: suggestions offered and kept, rule-1 drops, subset violations (must be 0), and the share of SWAP whose Y matches the brief style.

## 3. Step 2+: interior-architect agent

### 3.1 Shape

A tool-using Haiku loop on the server (manual loop over `AiClient`, strict tools, `tool_choice: auto`) for each user message in a design
conversation. The agent **never writes to the design**. Every change tool adds to a server-held **draft changeset** (new items, finishes, existing-item
suggestions, opening resizes). The web shows the draft with the AI-20b review rows, and the user applies it in one commit (one undo).
The existing pipeline stays the geometry engine.

```
user msg → Haiku turn ─tool_use→ code tool (read / compute / draft) ─tool_result→ Haiku … → reply text + draft diff (+ optional question)
                                         └── propose_layout = ProposalPipeline.run (A1→…→solve→repair, unchanged)
```

### 3.2 Tools (existing code they wrap)

| Tool | Wraps | Writes |
|---|---|---|
| `get_room` | `roomSummary`, `serverZones`, `openingAliases`, `existingItemRow` (`room-summary.ts`), cost/validation via `catalog.evaluate` | — |
| `search_catalog` | `CandidateQueryService.candidatesFor` (compact rows, `displayText`-sanitised) | — |
| `propose_layout` | `ProposalPipeline.run` (mode, brief, band, pinned) → result into the draft | draft |
| `suggest_existing_change` | AI-20a rules 1–5 for one item | draft |
| `alternatives` | `AiAlternativesService` | draft |
| `set_finish` | `composeFinishes` (`compose.ts`): floor, walls, accent wall, ceiling, baseboard, light preset | draft |
| `suggest_opening` | `suggestResizes` / `opening-resize.ts` | draft |
| `ask_user` | ends the turn with a question and ≤4 choices | — |
| `explain` / `finish` | final reply (sanitised like notes) | — |

### 3.3 Guardrails

1. **User approval for every change.** Draft only. Apply is the user's action in the review.
2. **Caps per user message.** ≤6 model calls, ≤1 `propose_layout`, and a cost cap of $0.02 (D6), enforced with the `StageRunner` reservation
   logic. There is also a session cap (D6).
3. **Deadline.** Each user message is one HTTP request ≤80 s (Cloudflare ~100 s). `propose_layout` gets the remaining time minus a reply
   reserve. If <45 s is left, the agent must end the turn and offer "devam et" rather than start it.
4. **Prompt injection.** Product text reaches the model only through `displayText` (clamped, tags only). Tool results are wrapped as data, with
   no instructions honoured. Tools are allowlisted and none can write or call out, so the worst case is a bad draft the user rejects.
   Rule-1/validation checks run in code on every draft entry.
5. **Strict tool schemas within the measured limits.** Strict tool schemas are not yet measured for Haiku: AI-20d starts with a measurement
   like the AI-04 one.
6. **Version guard.** Each turn carries `baseVersion`. If the design changed, the draft is rebased (the same drift rules as AI-20b) or marked stale.

### 3.4 Conversation state and UI

- **State.** A `ai_agent_sessions` row per design and user: append-only messages (cache-friendly prefix: system + tools frozen), the
  compact tool results, the draft, spend, and a TTL (D7). The model sees the current `get_room` snapshot each turn, not old scenes.
- **UI.** A chat panel inside `AiSheet` (bottom sheet on mobile WebView), with a draft card list above the input that reuses the AiReview rows.
  The current form stays as the "quick proposal" entry (D5), and its result can open the chat ("Bunu birlikte düzenleyelim").

### 3.5 Phasing (one spec each, architect + reviewers per working agreement)

| Spec | Content | Depends | Rough cost per interaction |
|---|---|---|---|
| **AI-20a** | Server: `existing` stage, rules 1–5, contract, hash v3, $0 suggestion replay | — | +$0.0006 per proposal |
| **AI-20b** | Web: suggestion rows, merge, single undo, preview guard, Playwright | 20a | $0 |
| **AI-20c** | Validation: furnished-room live cells, metrics, phone test | 20a, 20b | ≤$1 test spend |
| **AI-20d** | Agent foundation: session table, turn endpoint, loop runner with caps, strict-tool measurement, read-only tools + `ask_user`/`explain` | 20b | ≈$0.002–0.004 per message |
| **AI-20e** | Draft changeset + change tools (`propose_layout`, `suggest_existing_change`, `alternatives`) + apply via 20b merge | 20d | ≈$0.008–0.015 per message with a proposal |
| **AI-20f** | Chat UI (web + WebView), draft cards, resume | 20e | — |
| **AI-20g** | Finishes, baseboard, lighting, opening tools | 20e | as 20e |
| **AI-20h** | Agent eval: scripted multi-turn cells, $0 transcript replay of tool results, judge reuse (`eval-judge`) | 20e | ≤$2 per suite run |

Cost estimates are Haiku 5.5 at $0.10/$0.50 per MTok, with ~4k cached tools+system and 3–6k dynamic input and ≤500 out per call (≈$0.001 per
call), plus ~$0.0035 per `propose_layout`. They are measured in 20d/20e before any default changes.

## 4. Risks

- **Latency.** Agent turns plus a full pipeline can exceed 80 s, which is why there is one pipeline run per message, the "devam et" path, and later
  maybe async jobs with polling.
- **Haiku tool-choice quality and loops.** Mitigated by the caps, ≤1 pipeline run, and the eval in 20h. Escalating to a stronger model needs the
  owner's cost decision.
- **Strict-tool schema limits** may be tighter than output_config. Measure them first (20d).
- **Suggestion noise.** Too many or trivial suggestions erode trust. Mitigated by the ≤5 cap, the move threshold, reason enums and the
  offered/accepted metric.
- **Subset safety.** Checked in code (rules 2–5) and in the web guard, and the exhaustive subset test pins it.
- **Cost.** A chat invites many messages, hence per-message and per-session caps and allowance accounting (D6).
- **Privacy.** Stored chat text is user content. It needs retention and deletion rules (D7) and is never used as eval data without consent.
- **Two entry points (form vs chat)** may confuse users. D5.

## 5. Owner decisions

- **D1.** Suggestions on by default in FULL_ROOM? PICK_ONLY with SWAP/REMOVE only? None in PLACE_ONLY (it already has consented moves)? *Proposed: yes / yes / none.*
- **D2.** Allowed actions and cap: MOVE, SWAP, REMOVE, at most 5 per proposal. May the AI suggest removing items the user placed by hand?
  *Proposed: yes, as a suggestion only, default off.*
- **D3.** Price: SWAP/REMOVE deltas shown separately, outside the band check (like `openingResizes`)? *Proposed: yes.*
- **D4.** Keep the brief rule "never plan a category already in the room" in Step 1? *Proposed: keep. Changing it is the agent's job (suggest
  remove → re-propose).*
- **D5.** Agent UI: chat panel next to the existing form (form = quick mode)? Or chat only? *Proposed: alongside.*
- **D6.** Agent spend: cap per user message ($0.02 proposed), cap per session ($0.10 proposed), and how a message or a `propose_layout` counts
  against `aiAllowance`.
- **D7.** Chat retention: how long transcripts are kept, deletion with the design, and eval use only with consent.
- **D8.** Order of agent capabilities after 20e (finishes/lighting/openings first, or catalogue Q&A and explanations first).
- **D9.** Test allowance: ≤$1 for AI-20c, ≤$5 for 20d–20h live measurement, and a stronger-model fallback stays off unless the owner approves.

## 6. Validation plan

1. **Every engine or pipeline step.** `layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate` must be byte-identical (Step 1 does not change
   the solve), and `e9c0` deterministic 497/497 is informative. Full api/web/scene-engine vitest and `tsc`.
2. **$0 suggestion replay.** Captured `existing` stage outputs re-run through rules 1–5. Subset-violation count 0, with the rule-1 drop count
   reported.
3. **Live (AI-20c), with the key only through `test/live/guard.ts`, a $0.03 cap per cell and `keyif_ai_eval`.**
   - 4 furnished-room cells (the 19+2 case reproduced from the phone receipt, a living room, a bedroom, a dining room).
   - Report suggestions offered and kept, spend, latency, and a manual style check.
4. **Phone test.** The owner reruns the 19-item FULL_ROOM. Expect the same new items, plus ≤5 off-by-default suggestions. Applying a subset
   leaves no BLOCK issue, and undo is one step.
5. **Agent (20d–20h).**
   - Per-message spend and calls logged (`ai_calls` stages).
   - Caps forced in tests.
   - Injection fixtures with product names that contain instructions.
   - Scripted multi-turn cells with transcripts replayed at $0.

## 7. Owner answers (2026-11-03) — override section 5
- D1 yes (FULL_ROOM: move/swap/remove; PICK_ONLY: swap/remove; PLACE_ONLY: none).
- D2 yes: hand-placed items may get a REMOVE suggestion, off by default.
- **No suggestion cap:** the model may return as many suggestions as it wants (practical bound only from tokens/deadline; drop the "at most 5").
- **D3 reversed:** suggestion price changes ARE part of the proposal total and the budget check. Added or swapped-in products cost their catalogue price; a removed or swapped-out product is not refunded unless it was priced in this design; the user's own scanned products cost 0.
- D4 yes for Step 1 (keep "never plan a category already in the room"), BUT the owner wants larger rooms served: more than 8 identical items (e.g. 8+ dining chairs) and several tables/coffee tables per room. Today `brief.ts` limits `count` to literal 1..8 and `slots.ts` merges same-category slots with `Math.min(8, …)`. Raise this (separate spec AI-20a0) and let an existing category be planned again when the brief clearly asks for more (e.g. chairs for a new table).
- D5: chat panel alongside the form, only if it does not hurt the UX.
- D6: no extra per-message allowance scheme: the agent uses the existing plan allowance (weekly/monthly from the plan entitlements); per-message cost/turn caps stay as technical guards only.
- D7 yes, D8 yes (finishes, lighting, openings first), D9 yes ($1 Step 1, $5 agent; stronger model only with owner approval).
