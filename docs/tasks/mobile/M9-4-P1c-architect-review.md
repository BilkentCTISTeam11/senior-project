# M9-4 P1c architect review (opus, independent), spec rev 1 -> rev 2

Verdict: APPROVE WITH CHANGES (4 BLOCK, 8 SHOULD, 6 NIT). Verified facts V2, V3, V4, V6-V10, V12 match the code; the design-row lock plus the PUT's compare-and-set serialises two editors.

BLOCK
1. A merged curtain run gave every member the same `replacedByItemId`; the schema refuses duplicates (`scene-schema/src/index.ts:851-858`), so the PUT would be 400 SCENE_INVALID. Fix: the leader gets `replacedByItemId`, the other members `capturedEdits.hidden`; revert un-hides them; test through the real PUT.
2. The claim on run rows is not durable (`dropPhotoRunsWithoutCrops` deletes PHOTO runs with their decisions; "never prune a run with decisions" keeps whole proposals; deleted designs' keys linger). Fix: one row per design in a new table `room_match_design_state` (design PK, cascade), claim under the design lock, PATCH merges into that row; runs keep their original retention; no cross-run merge.
3. `resolveFloorPlacement` with budget 0 and no `previous` can only answer `BLOCKED_STRADDLE` for a crossing edge (any 2 mm of scan noise blocks), `observedBaseY` is only a tie-break. Fix: derive `previous.levelId` from `observedBaseY` (the level within `HINT_BAND`), a small named slide budget, `attract` false, and a `LEVEL_MISMATCH` refusal when the resolved level is more than 10 cm from the observation; tests for slide, mismatch, wall-pinned.
4. The auto-apply sequence races with the user and `runSave` (stale plan after the claim; `undo()` may undo the user's step; `flushDesignSave` returns null without saving while AI is pending or a save is in flight; QUOTA navigates to /plans). Fix: re-check the scene is still S0 after the claim; success = `store.version > claimed version`; remember `appliedScene`, undo only while `scene === appliedScene` else remove exactly the placed ids; a `runSave` option that never navigates.

SHOULD
5. Flag-off check must only refuse an item whose origin becomes MATCH (new id or origin changed), never moves/edits/removals.
6. Older bundles do not know the capability, so they open editable and fail at the first save; fix the text (low risk: web and API deploy together).
7. Define the origin of user taps: MATCH, with decision `accepted` written in the same batch; no PLACE event.
8. "Tümünü geri al" must not delete accepted items; the confirmation says how many stay.
9. Matcher placements count against the plan quota: owner product question before P1d.
10. Tighten PATCH: per-user throttle, id shape, `swapped` product must be one of the entry's candidates, per-design cap.
11. Q2a is reinterpreted (approximate products not auto-placed): list it in section 0 for the owner.
12. Fix V1 (30-day prune, other deleters) and V5 (flat path uses `floorElevationAt`).
13. Missing tests (curtain run through PUT, flag-off move, claim survives crop purge, user edit during claim, save failure after a user edit, quota during auto-apply, old bundle 409, R2 hide plus undo is one step, deleted design not returned).

NIT: 14 live region announces state changes only, not each poll; 15 a row tap on an edited object uses the effective pose and drops `colorHex`; 16 "Hangisi?" as plain buttons with `aria-describedby`, "Hiçbiri" shows an undo toast; 17 derive "hidden" from the scene, not from a decision state; 18 stop polling on unmount (WebView visibility is unreliable), keep the 5-minute cap.

Scope acceptable. Owner answers honoured (R1 no preselect, never touch user edits, AUTO only after thresholds) except the Q2a reinterpretation (11).
