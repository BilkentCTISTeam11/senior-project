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
5. **Never guess and never lose work.** After every `await save()` print `__E7p2.flagsJson()` and `__E7p2.excJson()` in your reply text so they survive a crash. Save at least every 15 frames.
6. **Server steps belong to the orchestrator.** Sub-agents cannot use ssh to ai-server (the permission classifier denies it); do not try. After your last save, re-read `/api/state` once to confirm the saved counts, then stop and report, **leaving your tab open and the page loaded**. The orchestrator writes the flags and exceptions files, runs `era7_audit2.py`, and runs `certifyAndFinish()` in your tab (it refuses unless every frame and every band was viewed). If you used `fixBox`, put the full `excJson()` in the report.
7. Report per video, counts only: frames viewed, complex frames with bands, objects checked and fixed per box, boxes added per class, boxes removed per class, reclasses, certify result, all flags.

## What is a flag (and what is not)

Flag when you cannot tell what an object is, whether a change is right, or when a fix would need a class move outside the families. Do not flag what the rules already settle:
- reflections in mirrors and glass are never labelled; remove a pass-1 box that sits on one;
- a pot or planter with a plant or tree is `potted_plant`, not a vase;
- candle holders, lanterns, finials and crystal-ball ornaments, lidded jars and urns, bowls, figurines and sculptures are `decoration`, never `vase` (a vase is an open container for flowers or branches, including tall floor vases); move wrongly relabelled ones back with fixBox/reclass;
- a round coffee table or dining table is `table`, never `side_table`;
- closed or lidded or onion-shaped ornaments and short cups or candle-holder-like pots are `decoration`; a vase is an open container;
- all tables of a nest of small round tables are `side_table` (give each its own object id if you can tell them apart);
- two overlapping boxes of the same physical object (a pot box and a flowers+pot box) are duplicates: keep the more complete one, remove the other;
- a thermostat, a power strip or an appliance inlet is not a socket_switch;
- blurry blobs are never new objects; unsure splits stay in the parent class (pass-1 rule);
- unlabelled objects of other classes (a missing `cabinet`, small decorations) are out of scope for era7.

## Safety rules

No `save_to_disk`, no GIF, one home on its own port, no tokens, never delete or change a box of a non-new class except through `fixBox` inside a family, never touch `exhaustive` or `finished` except through `certifyAndFinish()`. Stop and report on a failed save, a revision conflict, a wrong port, a 403 or a page that stops answering (do not retry in a loop), or an audit that is not clean. Your tab stays open until your last save has succeeded.

## Orchestrator

- Collects flags (`flags/Mxx.json`), settles each by looking at the crop and, for the unclear ones, asking the advisor; the questions that remain are put to the owner in the review tool's questionnaire page.
- Ledger counts per video (frames, bands, objects fixed, boxes added/removed) go in `DETECTOR-ERA7-REINSPECTION-LEDGER.md`.

## Agent checklist (read last)

- Before every `addBox`, check `innerWidth` and `innerHeight` still equal what `frameView` used (re-run `frameView(i)` if they changed).
- After every save print `flagsJson()` in your reply (print it in pieces if it is cut off). Put each distinct question in a flag once, not once per frame.
- Final report: counts only per rule 7 plus the flags; do not paste long `excJson()` (say how many edits); leave your tab open on the loaded page.
- Stop on a failed save, a wrong port, a 403 or an unresponsive page. Never retry in a loop.
