# Fix explicit door swing in Describe with AI

Reported: `6x7 living room, two doors, one for balcony opens outwards and one for normal door inward left, one normal window` always produces inward balcony doors.

Root cause: model-facing PlanOpening has no swing field; normalizer unconditionally assigns RULES.DOOR.def.swing = INWARD_LEFT. Existing scene/API/web opening contracts already support all four swing directions.

Add a required closed swing enum (DEFAULT, INWARD_LEFT, INWARD_RIGHT, NONE, OUTWARD_LEFT, OUTWARD_RIGHT) to the model plan, retaining zero optional/union fields. Prompt explains per-opening binding, balcony door vs unsupported balcony geometry, room-interior viewing frame, explicit inward/outward and hinge preservation; unspecified hinge defaults left in the chosen direction. No requested direction => DEFAULT, retaining prior inward-left behavior and assumption notice. Windows/openings always normalize to NONE. Preserve explicit DOOR directions in draft body and RoomDocument. Add English exact report plus Turkish mixed door worked examples. No heuristic parsing of raw natural language, no migrations or extra provider call.

Validate schema limits+required enum, all four directions, missing default and non-door NONE, mixed balcony/normal doors and prompt examples, service returned document retains swings, web draft application retains direction. Update intentional provider schema snapshot and cache hash. Independent architect/code review, focused room/scene-contract tests, lint/typecheck, local commit only. No paid calls, database/server changes, push or deployment. Live model language extraction remains a manual follow-up; report it honestly.

## Validation

- Room API tests: 108/108 passed (includes exact mixed-door worked example, all four directions, reversed polygon, create contract and service response).
- Room configurator web tests: 33/33 passed, including applying and saving OUTWARD_LEFT + INWARD_LEFT as separate doors.
- API and web typechecks, scoped ESLint and diff checks passed.
- Independent architect/code review: no blocking findings. Existing web propagation already preserves swing; no frontend production edit required.
- Prompt/schema cache hash and pinned provider schema intentionally updated; windows/openings in examples use NONE.
- No real model call was made. Runtime API remained listening on port 3005 after its existing watcher reloaded. Refresh the configurator and request a new draft; existing drafts are unchanged.
