# Codex task — M8-18g three new classes and class era 4

Worktree /Users/ulasctmac/projects/keyif-mobile (branch feature/mobile-m7; do not change branch).
Spec: docs/tasks/mobile/M8-18g-three-classes.md — implement "Scope" and "Class era 4" as amended by
"Architect review fixes" (fixes win on conflict). Read docs/tasks/mobile/M8-18e-ten-classes.md for the
era-3 model.

Edit: ml/detector-data (src, configs, tests, README), ml/detector-train tests/README where the spec
lists them, docs/tasks/mobile/M8-18c-labeller-handoff.md class table, and a new
"Implementation and verification" section at the end of the spec. review.html: ONLY the Turkish TR
name map (the page was just redeployed as M8-18f; the toolbar/zoom/keys code must stay unchanged).

Restrictions: no server access, no private data, no deployment/restart, no dependencies, no commit,
no push. Keep `pilot-2026-10.yaml` at 48 (historical). Preserve unrelated working-tree changes.
Era-4 `served_from` stays `None` (export fails closed until deployment); the era-4 `classes_sha256`
is committed now (compute from the new classes.json).

Verification (report honestly): detector-data pytest/unittest as used for M8-18e
(UV_OFFLINE=1 uv run pytest -q, or the unittest/venv commands that work offline), detector-train
tests with its existing venv, ruff on changed files, git diff --check, node
ml/detector-data/tests/test_review_ui.cjs. Use independent reviewer sub-agents for code, then fix
findings. Reply in Turkish with counts.
