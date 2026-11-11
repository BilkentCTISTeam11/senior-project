# Era7 pass 2: complete frame check, object consistency and uncertainty escalation

Owner decisions 2026-11-11: pass 1 is not enough. Look at **every frame** of all 60 videos again; **no frame may be skipped**; complex frames need a closer look; never guess: every unclear point is recorded as a question (flag). Pass-1 per-object relabels also need a consistency check, because one object id may cover two physical objects (found in M01, M11, M33, M51).

Pass 2 runs on the pass-1 labels. The export for the trial fit was already taken from them. The pass-1 snapshot per home is `<era7 dir>/homes/Mxx/labels.pass1.json`; `era7_audit2.py` compares against it. Gateway ports: `http://localhost:9100+N/` (M01 is 9101).

## Per video (in this order)

1. Open the home on its own port. Inject, in this order, `era7_review_toolkit.js` and `era7_pass2_toolkit.js` (full text, `javascript_tool`). Do not resize the window.
2. **Object consistency (step A).** `__E7p2.objectsToCheck()` lists new-class objects with 2+ boxes. For each, `await __E7p2.objectSheet(id)` and one screenshot: all shown crops must be ONE physical object of that class. If an id covers two different objects, or a box sits on the wrong object, fix it **per box** with `__E7p2.fixBox(frameIndex, boxIndex, {class, instance_id})` (a new instance id for the second object, e.g. `<home>_<class>_p2_<n>`) and keep the exact record with `__E7p2.excJson()`. Allowed class moves are inside the split families only (table/side_table/desk/nightstand, cabinet/nightstand/sideboard/filing_cabinet, decoration/vase, chair/armchair/office_chair, television/monitor, small_appliance/printer/speaker, curtain/roller_blind, radiator/towel_radiator).
3. **Frame pass (step B).** For every frame `i` from 0 to the last: `await __E7p2.frameView(i)` and ONE screenshot (never save_to_disk, never a GIF; check `port NNNN`). The result says `complex: true` when the frame has 25 or more boxes. **A complex frame, or any frame that looks cluttered, is also viewed in 3 bands:** `await __E7p2.bands(i, 0)`, then `bands(i, 1)`, then `bands(i, 2)`, one screenshot each, enlarged about 1.8x. Use `frameView(i, [x1,y1,x2,y2])` to zoom further into walls, ceilings and counters for small things (sockets, switches, faucets). The page tracks which frames and bands were viewed; certify is refused if any is missing.
4. Look for and act on:
   - missed new-class objects: `addBox([x1,y1,x2,y2], cls, objectId)` in screenshot pixels, then redraw the frame and check the box sits on the object; reuse one object id per physical object;
   - wrong new-class boxes (reflections, parts of other objects, planters taken for vases): `removeBoxes([...])`, or `reclass(objectId, parentClass)` back to the parent when ALL boxes of that id are wrong;
   - anything unclear: `flag([x1,y1,x2,y2], "question")` and change NOTHING for it.
5. **Never guess and never lose work.** After every `await save()` print `__E7p2.flagsJson()` and `__E7p2.excJson()` in your reply text so they survive a crash. Save at least every 15 frames. After fixBox edits write the exception file: `ssh ulas@ai-server 'cat > ~/renoda-veri/.tmp/era7-20261110T105001Z/exceptions/M<NN>.json'` with the JSON array from `excJson()` (add `"code":"M<NN>"` to each entry), and write the flags to `.../flags/M<NN>.json`.
6. **Audit, then finish.** `ssh ulas@ai-server 'python3 ~/renoda-veri/.tmp/era7-20261110T105001Z/era7_audit2.py M<NN>'`. Only if `bad_deleted`, `bad_changes`, `bad_added`, `box_vs_object_class_mismatch` and `pending_left` are all 0: `await __E7.certifyAndFinish()` (it refuses unless every frame and band was viewed), then audit again (finished true, exhaustive85 equals frames).
7. Report per video, counts only: frames viewed, complex frames with bands, objects checked and fixed per box, boxes added per class, boxes removed per class, reclasses, certify result, all flags.

## What is a flag (and what is not)

Flag when you cannot tell what an object is, whether a change is right, or when a fix would need a class move outside the families. Do not flag what the rules already settle:
- reflections in mirrors and glass are never labelled; remove a pass-1 box that sits on one;
- a pot or planter with a plant or tree is `potted_plant`, not a vase;
- blurry blobs are never new objects; unsure splits stay in the parent class (pass-1 rule);
- unlabelled objects of other classes (a missing `cabinet`, small decorations) are out of scope for era7.

## Safety rules

No `save_to_disk`, no GIF, one home on its own port, no tokens, never delete or change a box of a non-new class except through `fixBox` inside a family, never touch `exhaustive` or `finished` except through `certifyAndFinish()`. Stop and report on a failed save, a revision conflict, a wrong port, a 403 or a page that stops answering (do not retry in a loop), or an audit that is not clean. Your tab stays open until your last save has succeeded.

## Orchestrator

- Collects flags (`flags/Mxx.json`), settles each by looking at the crop and, for the unclear ones, asking the advisor; the questions that remain are put to the owner in the review tool's questionnaire page.
- Ledger counts per video (frames, bands, objects fixed, boxes added/removed) go in `DETECTOR-ERA7-REINSPECTION-LEDGER.md`.
