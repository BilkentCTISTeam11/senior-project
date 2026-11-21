# RoomPlan window — handoff (2026-10-29)

The owner (Ulaş) opened this window to advance the RoomPlan / room-capture work. He asked for it on 2026-10-29 in the catalogue orchestrator session (tmux `renoda:catalog`).

## Communication and workflow (same as the other windows)
- Talk to Ulaş in Turkish, briefly. Specs go in English under `docs/tasks/mobile/`.
- Every substantive change goes through this loop: verify the code → concrete spec → independent architect review → implement (with sub-agents) → independent reviewers (code, mobile/web, API, security) → fix → checks → commit with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Surface critical product, privacy, licence, cost and destructive decisions before acting.
- Push and PR: a PR may be merged once it has an independent APPROVE review and green CI, and the owner has confirmed the merge. Every live deploy and every live write needs the owner's explicit go.
- Report outcomes with evidence. Never claim a test or device check passed without it.

## Where to start (all on `main`)
- `docs/tasks/mobile/M8-00-plan.md`: decisions 1–21, gates, and the M8 spec list. M7 and M8 are merged and live (PR #30 and #31).
- `docs/tasks/mobile/M9-00-plan.md`: the "faithful look" plan.
  - Tracks: M9-0 foundation, M9-A similar product, M9-B1 server surfaces, M9-B2 server item appearance, M9-S on-device fallback.
  - Owner decision 21: A + B, weighted towards B.
  - §9 holds the owner decisions on GPU, retention, threshold, legal and Android.
  - Proposed order: M9-0 → spikes S1–S3 (nothing leaves the phone) → GPU spikes (owner rooms only) → legal review in parallel → M9-A → B1/B2 + S.
- `docs/tasks/mobile/P3-multi-room-draft.md`: multi-room and multi-storey. It is a draft with open team decisions: data model (Home/levels), StructureBuilder capture, design scope, editor, floor zones.
- `docs/tasks/mobile/room-capture-v2-plans.md`, `M8-research-report.md`, `M7-qa-status.md`, `M8-qa-status.md`.
- Open items:
  - M7 phone test B5: no "interrupted" message after the app goes to the background.
  - M8-01b detection is research only. Licence-clean candidates failed, so the first release uses manual "my items". The owner runs his own detector training in the `etiketleme-mağaza` window. Do not touch that work.

## Scope change (owner, 2026-10-30)
- M9 "faithful look" moved to its own window `renoda:m9` (worktree `/Users/ulasctmac/projects/renoda-m9`, branch
  `feature/m9`, handoff `docs/tasks/mobile/M9-HANDOFF-2026-10-30.md` there). The three-step item appearance proposal
  (catalogue match → template + scan texture → TRELLIS.2 on request) is an open owner decision in that handoff.
- This window keeps P3 and the M8 follow-ups (including B5).
- RoomDocument, capture and shared-id changes are coordinated with the M9 session so the work is not duplicated.
- Merge note (M9, 2026-10-30), for the second of the two branches to merge:
  - `CapabilitiesModule.swift` ~:207-215 conflicts. Keep M9's `detector`, `detectorClasses` and `detectorVersion` outside
    every `#if DEBUG`, because the detector runs in Release behind a per-account flag.
  - Keep the multi-room probe vars inside DEBUG.
  - The RoomCaptureHost hunks apply cleanly.

## Hard rules
- **CON-12:** no camera images or reconstructed meshes are stored until the M9 carve-outs and the legal review are done.
- **Licences:** no AGPL/GPL in the app. No non-commercial weights. Apple frameworks are preferred.
- **Training data (decision 17):** it stays on the ai-server and never mixes with user data. Never view anything under `~/renoda-veri`. Never sudo. Never unlock the encrypted container.
- **Paid services:** no paid model or GPU service without the owner's explicit OK. fal.ai only `fal-ai/sam-3/3d-objects`, and only when the owner asks.
- **Server access:** the ai-server is reached only through the owner's SSH pane `renoda:catalog %31`. The catalogue session is using it right now for the CV2-05f bulk run, so ask the owner before using it.
- **Isolation.** Do not touch:
  - the catalogue worktree `/Users/ulasctmac/projects/keyif-catalog-v2` or its dev servers (API 3100, web 5273, Metro 8082, Redis DB 3, DB `keyif_catalog*`);
  - the main checkout `/Users/ulasctmac/projects/keyif`, which the labelling window uses;
  - the live server stack.
- **This window's local resources:** DB `keyif_roomplan` (e2e `keyif_roomplan_e2e`) in docker `keyif-postgres-1`, Redis DB 9, MinIO/RustFS bucket `keyif-roomplan`, ports API 3210, web 5383, Metro 8083 (owner, 2026-10-29: 3200/5373 are taken by the `keyif-ai` window, use free ports). Read any script before it writes to a DB or storage.
- **Devices:** the owner's test device is the iPhone 17 Pro, UDID `00008150-000648593EE3C01C`. Never use Abdullah's 14 Pro.
- **Git:** no `git stash`, no force push.

## Worktree
- `/Users/ulasctmac/projects/renoda-roomplan`, branch `feature/roomplan`, cut from `origin/main` 5db35a3.
- Use a new feature branch per milestone.

## First step
1. Read the docs above and check the live code state.
2. Give the owner a short status: what is done and what is open in M8, M9 and P3.
3. Propose the next concrete milestone with a recommendation. M9-0 foundation plus the no-legal-sign-off spikes S1–S3 is the documented next step; the B5 fix is a quick win.
4. Ask only the decisions that are genuinely his.
