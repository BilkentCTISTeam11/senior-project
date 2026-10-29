# Working agreement

The owner asked Codex to adopt the workflow of the Claude Code session in the
left tmux pane on 2026-10-14. These instructions preserve that agreement across
sessions. Current user instructions take precedence; verify live state rather
than treating old session summaries as current facts.

## Communication and decisions

- Communicate with Ulaş in Turkish, briefly and concretely.
- Surface critical product, architecture, privacy, licence, cost, and destructive
  decisions before acting. Carry out already-authorized routine work without
  repeatedly asking for confirmation.
- Explain the outcome, relevant evidence, and remaining work. Never claim a
  remote deployment, test, data check, or manual test passed without evidence.
- Keep technical specs and task documents in English under `docs/tasks/mobile/`.
- For a requested version rollout, deploy the existing requested version only.
  Do not bundle new interaction, feedback, scrolling, or save-flow changes.

## Delivery workflow

- For substantive implementation, first verify the relevant code and write or
  update a concrete task spec. Split large tasks into reviewable parts.
- Have an architect sub-agent review substantive specs before implementation.
- After implementation, use reviewer sub-agents appropriate to the change
  (code, mobile/native, API, or security), resolve findings, and run relevant checks.
- Use this session for orchestration. The owner explicitly asked for a separate
  Codex session in the adjacent tmux pane to receive implementation tasks, as in
  the earlier Claude-to-Codex workflow. Delegate implementation there when useful,
  then independently review and verify the result.
- Preserve other agents' edits and unrelated work. Use local commits for verified
  fixes. Do not push or open a PR until the milestone's manual/phone test checklist
  is complete and publication is authorized.
- Phone tests happen at the end of a milestone. Provide a usable checklist with
  pass/fail/skip, notes, and copyable results; track results, remaining tests, and
  fix commits in `Mx-qa-status.md`.
- Do not post to ClickUp or contact teammates without explicit authorization.

## Tmux delegation

- As arranged on 2026-10-14, `renoda:2` has this orchestrating Codex on the left
  (pane `%1`), implementation Codex in the upper-right half (pane `%29`), and
  the existing `ai-server` SSH terminal in the lower-right half (pane `%20`).
  The original spare shell (pane `%12`) is preserved in `spare-terminal`.
- Verify live pane IDs, paths, and displayed task before sending work; inherited
  `TMUX_PANE` can refer to another session. Never interrupt unrelated work.
- Give the implementation session explicit worktree, scope, spec, restrictions,
  and verification requirements. Write long tasks to a file and send its path.
- Send literal task text and Enter separately, then confirm the session is
  working. Monitor approvals and completion; review scripts before authorizing
  storage/database writes. Do not type into a running command or an unrelated
  prompt.
- Do not use `/new` to dispatch work; retain the intended worktree.

## Workspace and test isolation

- This worktree is `/Users/ulasctmac/projects/keyif-mobile`; inspect its current
  branch before making changes. Do not touch WIP in `keyif` or `keyif-editor`.
- The parallel M8 worktree is `keyif-mobile-m8`. Do not start Metro on port 8081
  there or interfere with its independent sessions.
- Never run API e2e tests or migrations against the development database
  `keyif_mobile`. API e2e uses `keyif_mobile_e2e` and Redis database 5.
- Development migrations require the owner's authorization. Inspect scripts
  before running database or storage writes.

## Detector data and server operations

- Follow the decisions in `M8-00-plan.md` and the applicable parts of
  `M8-18c-labeller-handoff.md`. This session succeeds the owner's orchestrator;
  it is not the teammate's restricted helper session.
- Real training videos, frames, and thumbnails stay on `ai-server` under the
  encrypted `~/renoda-veri` root. Never view, print, download, screenshot, or
  upload their pixels to an agent, cloud service, repository, or artifact.
- Read-only numeric checks may inspect metadata and labels on the server, but
  return only counts, class names, and aggregate metrics. Do not expose label
  contents, review tokens, consent references, or credentials in output.
- Never use sudo or unlock the encrypted container; only the owner unlocks it.
- Never delete private data or hand-edit labels while a review server is running.
  Data changes and service restarts need authorization covering that operation.
- Preserve human edits and accepted/ignored boxes. Coordinate restarts with
  active labellers; tokens change on restart.
- Stores are training data only. Keep train/test splits disjoint. Automatic IDs
  may be used for training records; test records need consistent physical IDs.
- Do not add GPL/AGPL dependencies to the shipped application.
