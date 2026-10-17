# Codex task — M8-18c team read access

Worktree: /Users/ulasctmac/projects/keyif-mobile (branch feature/mobile-m7). Do not commit.

Implement docs/tasks/mobile/M8-18c-team-read-access.md (architect-reviewed).

Scope (only these files):
- ml/detector-data/tools/share_private_readonly.py (edit in place)
- ml/detector-data/tools/team-access-start.sh (new)
- ml/detector-data/tests/test_share_private_readonly.py
- one-line pointer in docs/tasks/mobile/M8-18c-utku-read-access.md

Restrictions: no server access, no deployment, no dependency changes, no sudo, no
changes to privacy.py, review services, UI or labels. Keep every existing safety
property of the tool. Numeric output only.

Verify: `cd ml/detector-data && UV_OFFLINE=1 uv run pytest tests/test_share_private_readonly.py -q`
and ruff on changed files; `git diff --check`. Linux-only ACL cases may skip on macOS —
say so honestly; the orchestrator runs them on the server. Report a short summary in
Turkish with test counts.
