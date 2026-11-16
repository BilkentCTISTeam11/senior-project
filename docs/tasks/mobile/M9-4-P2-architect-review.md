# M9-4 P2 architect review (independent sub-agent, model opus, 2026-11-14) of `M9-4-P2-openings-spec.md` rev 1

Verdict: **APPROVE WITH CHANGES** (2 BLOCK, 7 SHOULD, 4 NIT). The shape is right: a top-level `openings[]` (a new entry kind would make the P1c parser drop the whole proposal, `matchTypes.ts:167-172`), ranking by fit only, no auto-apply, an honest gaps table. Claims O1-O10 verified correct (the worker already depends on `@keyif/scene-engine`; `effectiveFit` and `wallsOf` are pure; opening ids are server UUIDs so `o-<uuid>` is a valid decision id).

| # | Sev | Finding | Applied in rev 2 |
|---|---|---|---|
| 1 | BLOCK | A pick with a patch goes through `rooms.service.ts:575-660` `update()`: it fans out to every design of the room and re-queues SIZE and PHOTO runs (a full re-embed; the sheet is read-only until READY; object rows briefly fall back to size candidates). Scanned doors have `swing NONE`, so every hinged candidate needs a swing patch: `OPENINGS_ALLOW_ROOM_EDIT = false` would offer no door. The editor already edits scanned openings on its own (`NEW_ROOM_DEFAULT_SOURCES`, `chooseDefaultDoor`). Put it to the owner as a decision, not a flag | Kept option (a) as the default, stated as an open owner/lead decision (spec 6.1) with the alternatives (b) windows with no patch only, (c) open the existing picker preselected; the card shows the picker's other-designs note, one product tap at a time, the PHOTO re-run is stated |
| 2 | BLOCK | The opening-spec read sits in `runMatch` without a guard; if the worker deploys before the grant, every room's run (re-queued by a version bump) FAILs | The read is wrapped: a failure gives no openings and a `partialReasons` entry (PARTIAL, objects intact); the grant is a written deploy step before the bump; `role-check.ts` probes the column privilege |
| 3 | SHOULD | `roomEdit` wrong: the patch also carries a door sill and an offset recentre even on EXACT | `roomEdit` replaced by `edits[]` of SIZE / SILL / OFFSET / SWING (empty = patch null); a card text for each |
| 4 | SHOULD | FOLDING_GLAZING is allowed on WINDOW too | No candidates for FOLDING_GLAZING of either type |
| 5 | SHOULD | The finish card contradicts a style the user picked | No finish suggestion when `scene.openings` holds an explicit `style` for that opening |
| 6 | SHOULD | The glass question has no consumer and would orphan stored answers when G1 changes the option set | Dropped from the proposal and the web types; added with G1 (additive, with a version bump) |
| 7 | SHOULD | The web gate needs scanned objects, so a scan with doors/windows but no objects never shows openings | Gate widened to scanned objects or a DOOR/WINDOW of a CAPTURE room; banner and sheet count openings |
| 8 | SHOULD | Opening decisions share the per-design state: any decision makes the design non-fresh (disables a later AUTO apply); a PHOTO-run purge also clears them; the DTO still says "captured object" | Stated in the spec; DTO description updated; a merge test with both kinds |
| 9 | SHOULD | The `swapped` PATCH carries the pre-pick `runId` and goes after the apply succeeds | Stated and tested (a failed apply writes no decision) |
| 10 | NIT | The category expansion is one level | Walks the tree transitively |
| 11 | NIT | Door candidates are mostly a swap of the 76/86/96 default family, not a first fit | Stated in section 4 |
| 12 | NIT | Window 1.2 m boundary on float widths | Width is rounded to whole cm before the rule; tests 119.4 / 119.5 / 120 |
| 13 | NIT | Tests to add | Added (malformed single opening, windows-only room, failed grant = PARTIAL, apply failure 409) |
