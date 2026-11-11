# Era7 reinspection: decision rules and agent brief

Owner approved the method on 2026-11-11 ("a"): per-object split review, suggestion triage and a recall sample. The owner also approved Sonnet agents viewing frames in the review tool only.

## What a reviewer does per video

1. Open the video through its own gateway port: `http://localhost:9100+N/ (M01 = 9101)` for `M<N>` (M01 is 9101). Never use port 8900 and never use `/use/`. The shared login is already in the browser.
2. Load `ml/tools/era7_review_toolkit.js` with `javascript_tool` (it defines `window.__E7`).
3. **Split review.** `__E7.objIndex()` lists one entry per physical object of the 9 split-parent classes. Show 12 per sheet with `await __E7.sheet(list.slice(i, i+12))`, look at one screenshot, and decide each object. Relabel with `__E7.relabel(id, newClass)`. Allowed pairs only (see `ALLOWED` in the toolkit).
4. **Suggestion triage.** `__E7.candidates()` lists suggestions that overlap no existing box. Show them in sheets. Keep only clearly correct ones with `__E7.applyCandidates([...ids], objectId, class)` (one call per new object and class), then `__E7.clearPending()`. Suggestions that overlap an existing box are already covered by the split review and are dropped.
5. `await save()`, then re-read `/api/state` and confirm counts.
6. **Audit, then finish.** Run the counts-only audit with Bash:
   `ssh ulas@ai-server 'python3 ~/renoda-veri/.tmp/era7-20261110T105001Z/era7_audit.py M<NN>'`.
   Only if `deleted_boxes`, `bad_changes`, `bad_added`, `box_vs_object_class_mismatch` and `pending_left` are all 0, run `await __E7.certifyAndFinish()`, then run the audit again: it must show `finished` true and `exhaustive85` equal to `frames`. Otherwise stop and report; do not finish.
7. Report counts only per video: objects reviewed per class, relabels per pair, kept suggestions per class, any doubt.
8. Check each sheet screenshot shows your own `port NNNN` in its bottom-right corner. If it shows another port or no sheet, stop and report (browser tabs are shared).

## Decision rules

- **If unsure, keep the parent class.** A wrong relabel is worse than a missed one.
- A blurry or small `arka_` background object stays in its parent class.
- `side_table`: small nesting tables, end tables, a small table beside a sofa or bed. A round coffee table and any dining table stay `table`.
- `nightstand`: a small cabinet with a drawer and legs beside a bed. A larger cabinet stays `cabinet`.
- `vase`: a tall or table vase with flowers or branches. A pot holding a plant or tree is a planter (`potted_plant`), not a vase. Statues, clocks and bowls stay `decoration`.
- `sideboard`: a low, long storage unit. `tv_unit` is never relabelled to `sideboard`.
- `office_chair`: a swivel or task chair on a star base. Armchairs and dining chairs keep their class. Showroom stores rarely have office chairs.
- `desk`, `worktop`, `monitor`, `printer`, `whiteboard`: relabel only when clearly seen. Expect almost none in a furniture showroom.
- `socket_switch`, `towel_radiator`, `roller_blind`: keep a suggestion only if the object is clearly visible. Vent grilles, shadows and sofa trays are not these.
- A blurry blob is never a new object.

## Safety rules

- Never use `save_to_disk` on a screenshot or zoom, never record a GIF, never write pixels to a file.
- Work on one video, on its own port. Do not open other homes.
- Never delete accepted boxes. Only suggestions may be dropped.
- Never set `exhaustive`, `exhaustive_classes` or `finished` except through `__E7.certifyAndFinish()` after a clean audit.
- Never print or handle any token.
- Stop and report if a save fails, a revision conflict appears, or an object does not fit the allowed pairs.

## Orchestrator checks

- After the agents finish, rerun the audit for every home and record the counts in `DETECTOR-ERA7-REINSPECTION-LEDGER.md`.
- Pilot result (M02): the agent agreed with the orchestrator on 15 of 17 objects. The 2 disagreements were conservative keeps (a dresser and two bedside units). No wrong relabel. Agents therefore follow the rule \"if unsure, keep\".
