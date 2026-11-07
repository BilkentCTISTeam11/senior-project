# AI-15: designer notes in the AI proposal

Status: draft rev 1 (2026-11-02). Owner asked: can the assistant give its own suggestions beyond building the room?
Decision: yes, as short room-specific "Tasarımcı notları" next to the proposal; build on this branch after AI-14.

## Goal

With each FULL_ROOM / PICK_ONLY / PLACE_ONLY proposal, 2–4 short, concrete notes an interior architect would add about
**this room and this design only**:

- colour / light (e.g. north-facing room → warm white, light walls make it feel larger);
- layout (e.g. keep 90 cm in front of the balcony door, sofa back to the window blocks light);
- budget (only when a downgrade happened: what was swapped and why — deterministic text from code, not the model);
- idea (one optional "you could also add …" that the catalogue can actually serve, or that is a free action).

Not a chat. No follow-up questions. Never about anything outside the room/home (F4 rules apply).

## Design

1. **Generation:** one extra small Haiku call after layout (stage `notes`), input = compact final proposal summary
   (room summary with compass, placed items by zone/wall, dropped/unmet lists, brief style/palette, band and total,
   language). Output schema: `{ notes: [{ kind: 'COLOR_LIGHT'|'LAYOUT'|'IDEA', text }] }`, 0–3 model notes, each
   ≤ 160 chars (validated in code; schema obeys measured Haiku limits: no maxItems/min/max, few optional props).
   The BUDGET note is built by code from the downgrade record. Total ≤ 4 notes.
2. **Failure is silent:** timeout, refusal, schema failure → proposal ships without notes; never fails or retries the
   whole proposal; no allowance change. Deadline budget shares the existing propose deadline.
3. **Safety:** prompt states notes are only about this room/design; never mention prices of items not in the proposal,
   never claim a product exists unless it is in the proposal or candidate list; sanitize like other model text
   (`sanitize.ts`), drop notes that mention ids/URLs/numbers not present in the input.
4. **Contract:** `proposal.notes?: { kind, text }[]` (absent when none). Web review shows a "Tasarımcı notları" block
   under the title (collapsible, max 4 bullets). "Başka öner" (code-only swaps) keeps notes but hides the BUDGET note
   when the swap changes the total; "Yeniden öner" regenerates.
5. **Cost:** ~1–1.5K input + ~200 output tokens per proposal; record usage like other stages; brief cache unaffected.
6. **i18n:** notes come in the request locale; block title/kind labels in tr/en.

## Tests

API: stage parser (valid, too long, empty, refusal → no notes), pipeline (notes failure keeps proposal), budget note
from downgrade record, sanitizer. Web: block renders, hidden when absent, budget note hidden after a total-changing swap.
Live: ≤ $0.05 on 6 hard-suite rooms + owner room h4, judged by hand for relevance and no hallucinated products.

## Out of scope

Chat/follow-up, plan-change suggestions that edit the room (door moves), notes on room drafts.

## Rev 2: review resolution (AI-15-spec-review.md, approve with changes) — overrides the sections above

1. No daylight/orientation claims (the plan has no real heading); light notes use window count, size and wall only.
2. Add optional `locale: 'tr'|'en'` (default `tr`) to ProposeDto; web sends the UI language; included in receipt and
   input hash.
3. Runner: notes has its own minimum remaining time (~6 s), per-call cap (~8 s), max tokens 512, no retry, does not
   count against `maxCalls`; wrapped in try/catch so any error → no notes.
4. Runs after `respond()` inside `runWithin`, from the finished proposal; `'notes'` added to `AI_TOKEN_CAPS` and the client
   feature enum; usage shows in `usage.stages`.
5. No server BUDGET note: the existing deterministic downgrade alert in AiReview stays (hide entries whose slot was
   swapped). Kinds `COLOR_LIGHT|LAYOUT|IDEA`, at most 3 (truncate, don't reject); PICK_ONLY gets no LAYOUT notes.
6. Sanitizer: allow lengths (cm/m) and percentages; drop currency amounts, ids, URLs (regex next to `safeNote`, drop
   counter).
7. Prompt input: parsed brief fields only (style, palette, room type), `roomSummary(room,{plan:true})`, slot categories
   by zone/wall, unplaced reasons, non-empty catalogue categories. Never the raw user text. IDEA names categories, not
   products.
8. Contract: `notes` optional in the strict ProposalResponseSchema (max 4 × 160), web `ai.types.ts`, test fake
   `notes` responder in `__fixtures__/world.ts`, contract fixture with a note case. Eval: record notes in
   run-cell/report, optional relevance flag in judge.
Sequencing: after AI-14 commit 8.
