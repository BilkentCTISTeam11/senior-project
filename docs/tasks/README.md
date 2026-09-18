# Delegated task specs

Self-contained work items handed to a second agent (Codex in the right tmux pane) or a
teammate. Each file is a complete brief: goal, inputs, exact file paths, acceptance
criteria, and what NOT to touch. Numbering is chronological.

Workflow:

1. Write `NN-<topic>.md` here.
2. Send the pane the instruction: `Apply docs/tasks/NN-<topic>.md. Run pnpm lint && pnpm typecheck && pnpm test before reporting.`
3. Review `git diff`, run the checks yourself, then commit with the task id in the message.

Status is tracked by a line at the top of each file: `Status: open | in-progress | done (commit sha)`.
