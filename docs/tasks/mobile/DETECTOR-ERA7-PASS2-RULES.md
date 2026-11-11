# Era7 pass 2: frame-level recall check and uncertainty escalation

Owner decision 2026-11-11: pass 1 (per-object split review plus suggestion triage) is not enough. Look at every frame of all 60 videos again, measure what pass 1 missed, and never guess: every unclear point goes to the orchestrator, who shows it to the advisor.

Pass 2 starts only after the era7 export has been taken from the pass-1 labels (the export needs all 60 videos finished). The pass-1 labels are snapshotted per home at `<era7 dir>/homes/Mxx/labels.pass1.json`.

## What to do per video

1. Open the home on its own port (`http://localhost:9100+N/ (M01 = 9101)`). Make the browser window large (resize_window to about 1400×1000 if offered). Inject `era7_review_toolkit.js` and `era7_pass2_toolkit.js`.
2. For every frame `i` in order: `await __E7p2.frameView(i)`, one screenshot (default settings, never save_to_disk, never GIF, check `port NNNN`). Magenta boxes are new-class boxes, green boxes are everything else.
3. Look for, and note counts of:
   - **Missed objects of the 20 new classes** (window, roller_blind, desk, office_chair, monitor, computer_case, printer, whiteboard, filing_cabinet, nightstand, side_table, sideboard, worktop, faucet, towel_radiator, socket_switch, vase, piano, musical_instrument, speaker) that have no box. Add each with `__E7p2.addBox([x1,y1,x2,y2], cls, objectId)` using screenshot pixel coordinates, then redraw with `frameView(i)` and check the box sits on the object. Reuse one object id per physical object (`<home>_<cls>_<n>`).
   - **Wrong new-class boxes**: reflections (never labelled), another object's part, a planter taken for a vase. Remove with `removeBoxes([...])`, or turn a wrong child back to the parent with `reclass(objectId, parentClass)`.
   - Small things (sockets, switches, faucets, wall plates) are tiny: use `frameView(i, [x1,y1,x2,y2])` with a region of the image to zoom on walls, ceilings and counters.
4. **Never guess.** If you cannot tell what something is, or whether a change is right, do not change it. Call `__E7p2.flag([x1,y1,x2,y2], "question")`. Examples: unsure class, blurry, partly hidden, mirror or glass that may or may not be a reflection, a fix that would need a class pair that is not allowed (for example nesting tables labelled `chair`). Do not flag a case the rules already settle ("keep the parent class" for splits; "never label reflections"; "blurry blob is never a new object").
5. When all frames are done: `await save()`, re-read `/api/state`, then audit with Bash:
   `ssh ulas@ai-server 'python3 ~/renoda-veri/.tmp/era7-20261110T105001Z/era7_audit2.py M<NN>'`.
   Only if `bad_deleted`, `bad_changes`, `bad_added`, `box_vs_object_class_mismatch` and `pending_left` are 0, run `await __E7.certifyAndFinish()` and audit again (finished true, exhaustive85 equals frames).
6. Report per video: frames viewed, added boxes per class (these are the missed objects), removed boxes per class, reclasses, and the list `__E7p2.flagsJson()` verbatim (the flags are the questions for the orchestrator).

## Rules that settle common cases (do not flag these)

- Reflections in mirrors, glass wardrobe doors and shiny floors are never labelled. Remove a pass-1 box that sits on a reflection.
- A planter or pot with a tree or plant is `potted_plant`, not a vase.
- A box that duplicates another box of the same object under another class: keep the more specific correct class.
- Keep the parent class when a split is unclear (pass-1 rule).
- Pass-1 relabels that are clearly wrong may be reversed with `reclass`.

## Safety rules (unchanged)

No `save_to_disk`, no GIF, one home on its own port, no tokens, never delete or change a non-new-class box (the audit rejects it), never touch `exhaustive` or `finished` except through `certifyAndFinish()` after a clean audit. Stop and report on a failed save, a revision conflict, a wrong port, or an audit that is not clean.

## Orchestrator

- Collects the flags of all videos, renders each flagged item as a contact sheet in the orchestrator's own tab, writes the numbered questions in text, and calls the advisor once per sheet of about 12. Approved cross-class fixes are applied by the orchestrator and listed in `exceptions.json`, which the audit reads.
- The count of boxes added per class and video is the recall measurement; it goes into `DETECTOR-ERA7-REINSPECTION-LEDGER.md`.
