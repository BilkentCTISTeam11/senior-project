# AI-15 validation: designer notes

Spec: `AI-15-designer-notes-spec.md` (the "Rev 2" section overrides rev 1). Review: `AI-15-spec-review.md` (approve with changes;
all eight required changes are in rev 2 and implemented below).

## Commits

| commit | part |
|---|---|
| `1bd8b70d` | API: `notes` stage, best-effort runner, sanitiser, locale, contract, fake responder, contract fixture, eval recording |
| `2220cae3` | Web: "Tasarımcı notları" block, response guard, locale in the request, downgrade alert ignores swapped slots, tr/en keys |
| `9eafcfb7` | API: notes prompt and sanitiser tightened after the first live run (below) |
| this commit | spec, spec review, this validation |

## What was built (against rev 2)

1. **No orientation claims.** The notes prompt gets `roomSummary(room, { plan: true })` with the per-wall `compass` removed, so no
   heading reaches it at all; the prefix forbids compass, orientation, sun and daylight-amount claims. Light notes may use the
   window count, size and walls only. Live: 0 orientation claims in 33 notes (below).
2. **Locale.** `ProposeDto.locale?: 'tr'|'en'` (`@IsIn`), default `tr`. `proposalInputHash` adds `locale` only when it is not `tr`,
   so every earlier receipt still replays and an explicit `tr` equals no locale; `en` is its own request. The stored proposal is
   keyed by that hash; no new response field. The web sends the UI language (`i18n.resolvedLanguage`, `en*` -> `en`, else `tr`).
3. **Runner policy.** `StageRunner.runBestEffort`: skipped (null) after a cut-off, below `notesMinMs` (6 s) left, or when the
   per-proposal cost cap would be crossed; wall time `min(notesCallMs 8 s, left)` for both the abort signal and `timeoutMs`;
   `maxTokens` 512 (`AI_TOKEN_CAPS.notes`), effort low; never retried; not counted in `maxCalls`; any error, `AiError` or not,
   gives null. The pipeline wraps the whole stage in try/catch as well.
4. **Placement.** After `respond()` inside `runWithin` (so still inside the outer deadline race), from the finished
   `ProposalCore`. `'notes'` is in `AI_TOKEN_CAPS` and the client's feature enum; the ledger row shows up in `usage.stages`.
5. **No server BUDGET note.** Kinds `COLOR_LIGHT|LAYOUT|IDEA`; at most 3 (extra ones cut, never a rejection), at most one IDEA,
   PICK_ONLY loses LAYOUT, duplicates dropped. The existing deterministic downgrade alert in AiReview stays and now leaves out
   downgrades whose slot the user swapped ("Başka öner").
6. **Sanitiser** (`designerNoteText`, next to `safeNote`): contact-like text, currency amounts (₺/TL/TRY/lira/$/€/£ next to a
   number), thousands-grouped numbers, UUID/long hex, prompt aliases (a1, o2, s3, c1, v2, e4, p1), zone ids, numbered walls
   ("duvar 2", but "wall 3 m long" stays) and, after the live run, enum codes (`COOL_WHITE`) drop the note and count it in
   `sanitizeStats.designerNotesDropped` (never logged). Lengths in cm/m, percentages and "2700K" stay. Over 160 characters is cut
   at a word with an ellipsis.
7. **Prompt input.** Block 1 (server values only): language, mode, parsed `roomType` and `palette` (closed vocabularies), the
   plan-view room without compass, the lighting preset in plain words, finishes by target, the finished scene's items (category
   name, new or existing, wall, area word, centre, size), unplaced category + reason, and live catalogue categories the room does
   not have yet (closed `CATEGORY_SLUGS` only, from the new cached `StyleVocabularyService.categories()`, SQL over ACTIVE,
   not deleted, not taken down products). Block 2 (untrusted): style tags and the chosen finishes' colour tags. Never the user's
   brief text, product names or prices (asserted in `pipeline.spec`). IDEA names categories, not products.
8. **Contract.** `ProposalResponseSchema.notes` optional, `{ kind: enum, text: 1..160 }`, max 4 (strict schema; receipts through
   `StoredProposalSchema`). Provider schema `{ notes: [{ kind, text }] }`: 0 optional, 0 union, no bounds (measured Haiku
   limits). Web `ai.types.ts` `AiProposal.notes?`; the lenient guard keeps known kinds, clamps 4 x 160, drops a malformed list.
   `__fixtures__/world.ts` has a default `notesResponder`; the contract fixture
   (`apps/web/src/editor/ai/__fixtures__/proposal.full-room.json`) is regenerated and carries three notes (its only diff: the
   notes and the fourth usage row). Unit specs that count calls run with `notes: false`; production default is on.
9. **Eval.** `CellResult.notes = { count, kinds }` (codes only; cells stay text-free); the note text goes to
   `out/<run>/notes/<cellKey>.json` for hand judging; `report.md` has a "Designer notes (AI-15)" section (cells with notes,
   kinds, call outcomes, cost, ms); the config's prompt hashes include the notes prefix; the harness passes the fixture's live
   categories as `catalogueCategories`. The judge render is unchanged (no `RENDER_VERSION` change). No judge flag was added.

Web: `DesignerNotes` in `AiReview.tsx` right under the title header: open by default, a 44 px toggle with `aria-expanded`,
bullets with the kind label (tr "Renk ve ışık / Yerleşim / Fikir", en "Colour and light / Layout / Idea"), plain text nodes only;
hidden when absent. "Başka öner" is client-only, so the notes stay; "Yeniden öner" is a new request, so new notes.

## Tests

- API: new `stages/notes.spec.ts` (6), `notes-runner.spec.ts` (5); added to `pipeline.spec` (AI-15 block, 9 incl. the 4 failure
  cases), `sanitize.spec` (designerNoteText keeps/drops/truncates), `input-hash.spec`, `propose.service.spec`,
  `propose.controller.spec` (DTO locale), `style-vocabulary.service.spec` (categories), `contract-fixture.spec`,
  `eval-run-cell.spec` (4 calls, notes recorded), `eval-spend-config.spec` (prompt hash keys).
- Web: `ai.api.test.ts` (+2: locale in the body identity; guard keeps/clamps/drops), `AiSheet.test.tsx` (+4: block under the
  title with labels and plain text, collapse; hidden without notes; swap keeps notes and hides the swapped downgrade; request
  locale and both locale files).
- Suites: see the final report lines at the end of this file.

## Live check (Haiku, local eval DB `keyif_ai_eval`, brief cache reused, `AI_MONTHLY_BUDGET_USD` untouched)

Allowance: up to $0.05 from the test allowance. Runs through `eval-shard.sh` (key only from `.env`, never printed), eval
fixture catalogue (166 products), `AI_EVAL_REUSE_BRIEF=1` (all 7 briefs were cache hits: no brief call was bought),
`AI_EVAL_CAPTURE_LAYOUT=1`. The harness reserves $0.02 before each cell, so the caps are above the spend on purpose.

| run | code | cells | cap | spend | notes calls |
|---|---|---|---|---|---|
| `ai15-h4` | `2220cae3` | h4 | 0.02 | $0.0029 | 1 success |
| `ai15-hs` | `2220cae3` | c01 c02 c16 c17 c22 c35 | 0.045 | $0.0134 | 6 success |
| `ai15-hs2` | prompt fix (= `9eafcfb7`) | same 6 | 0.032 | $0.0122 | 5 success, 1 `truncated` (c22) |
| `ai15-h4b` | prompt fix | h4 | 0.02 | $0.0027 | 1 success |
| **total** | | 14 cells | | **$0.0312** | 13 / 14 with notes |

Notes call: $0.00029-0.00047 (mean ~$0.00034), 2.0-3.5 s; ~15 % of a proposal's cost here (mean cell $0.0022 with cached briefs). All 14 proposals OK.

### Hand judgement, first run (before the prompt fix)

18 notes (h4 + 6 rooms), one per kind each. Orientation/daylight claims: 0. Prices, product names, ids: 0. Problems found:
- c02 COLOR_LIGHT wrote the enum code "COOL_WHITE" (now: plain words in the prompt + the `ENUM_CODE` drop).
- c17 LAYOUT stated "Kanepe ile TV ünitesi arasında yaklaşık 2,8 m" — the render has ~4.4 m between centres (invented measure).
- c35 COLOR_LIGHT "komodinlerdeki lambaları ön plana alın" — the design has no bedside lamps (invented item).
- IDEAs wrote "... kategorisinden" and three suggested something "pencere önüne" (in front of a window).
- Relevant and correct otherwise: finishes and colours matched the scene (h4 light oak + off-white, c22 white tiles + green walls,
  c35 cream + walnut), IDEA categories existed in the catalogue and were not in the room (h4 yan sehpa / puf ve bench, c02 duvar
  rafı, c16 stor ve jaluzi). c22's brief is English but its notes are Turkish: the eval sends no locale (tr default), as designed.

### Hand judgement, second run (after `9eafcfb7`)

15 notes (c22 had none: the notes call hit `max_tokens` 512, so the proposal shipped without notes, as specified).

| room | COLOR_LIGHT | LAYOUT | IDEA | verdict |
|---|---|---|---|---|
| c01 | off-white walls + light oak + beige textiles, japandi | 90 cm around sofa/table and dining table | keep window/door clear, a plant corner | relevant; IDEA is half a layout note |
| c02 | white walls, grey floor, "soğuk beyaz aydınlatma" (words, no code) | 90 cm for chairs, window side | wall shelf instead of a tall cabinet at the window | relevant |
| c16 | white walls, light oak, neutral white light | keep the door path 90 cm clear | a table lamp for the desk ("masa lambası kategorisinden") | relevant; one "kategorisinden" left |
| c17 | off-white + grey parquet, warm evening light | 90 cm in front of TV unit and between sofa and table | wall shelf or plant, windows kept clear | relevant, no invented distance |
| c35 | cream walls + walnut, warm light | 90 cm around the bed and the wardrobe | wall shelf or bookcase on a free wall | relevant; second LAYOUT clause vague |
| h4 | off-white + natural oak, evening light | 90 cm between chairs and the door | table lamp or side table at the seating corner | relevant |

Second run: orientation claims 0, invented items 0, invented measured distances 0, codes 0, prices/products/ids 0; every IDEA
names a live catalogue category absent from the room or a free action. Residual style issues: four IDEAs open with "pencere
önünü açık tutarak" (an echo of the new rule) and one "kategorisinden" remains; the notes are generic-safe rather than
insightful (mostly 90 cm clearances).

### h4 placement (AI-14 follow-ups, first live runs)

Owner room h4 (9.73 x 5.70 m; windows o1 east wall 1, o3 west wall 3; the brief asks for a 3-seat or corner sofa facing the TV,
curtains on all windows). In both runs the plan's `koltuk` slot was an 0.84 m armchair from the fixture catalogue.

| check | `ai15-h4` | `ai15-h4b` |
|---|---|---|
| model relations | seat `against` wall 3 (west), `facing` TV; TV `against` wall 2 (south), `facing` seat | seat `against` wall 3, `facing` TV; TV `against` wall 1 (east), `facing` seat |
| seat | (0.47, 3.14), faces east | (0.47, 5.28), faces east |
| TV | (0.88, 5.46) on the south wall, faces north | (8.84, 4.85) on the east wall, faces west |
| sofa faces the TV wall | **no** (seat looks east, TV on the south wall beside it) | **yes** (opposite wall) |
| TV on the seat's axis | **no** (perpendicular projection of a wall-backed seat: TV 2.3 m to the seat's side) | **roughly** (0.43 m off the axis, but 8.4 m away across the dining area) |
| curtains on both windows | **no**: 1/2 (east window hung; the second `perde` instance `QUOTA_ITEMS`) | **no**: 1/2 (same) |

Reading: the seat-faceWall rule cannot turn a seat that the model put `against` a wall; when the model picks a TV wall
perpendicular to that wall, the TV lands beside the seat (run 1). The second named curtain is still cut by the item quota
(`maxNewItems` 15) since `ca57c2dd` protects one named curtain instance only. Dining table: run 1 z-right (7.3, 2.85), run 2
z-centre (4.87, 2.85) as the brief asks. These are AI-14 matters, reported here, not changed in AI-15.

## Open issues

1. **Notes truncation** 1/14 calls hit `max_tokens` 512 (c22, English brief, 9 unplaced kitchen slots); the proposal shipped
   without notes, as specified. 768 would leave margin at no real cost (~$0.001 worst case); left at the spec value.
2. **IDEA wording** echoes "pencere önünü açık tutarak" (4/6) and once "kategorisinden"; a wording-only prompt change was not
   live-tested (budget kept for the h4 check).
3. **h4 layout** (AI-14): wall-backed seat vs perpendicular TV wall; second curtain lost to the item quota; small armchair for
   a "3-seat sofa" brief.
4. The eval has no locale knob; `en` notes were exercised in unit tests only.
5. No judge relevance flag (spec suggestion, optional); notes were judged by hand from `out/<run>/notes/*.json`.

## Final suites (HEAD `9eafcfb7`)

- api `vitest run --testTimeout=120000`: 108 files / 1579 tests passed; `tsc --noEmit` clean.
- web `vitest run`: 107 files / 1267 passed, 1 skipped; `tsc -p tsconfig.app.json` clean.
- Earlier in the work one `pipeline.spec` case (E10e-b capacity warning) ran 930 s and failed on its timeout while the machine was
  loaded/asleep; the file alone then passed 155/155 in 12 s, and the final full run above is green.
