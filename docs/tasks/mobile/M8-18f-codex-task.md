# Codex task — M8-18f review page zoom, Mac delete, arrow keys, Save now status

Worktree: /Users/ulasctmac/projects/keyif-mobile (branch feature/mobile-m7). Do not change branch.
Spec: docs/tasks/mobile/M8-18f-review-ui-zoom-keys.md — implement "Required behavior" as
amended by "Architect review fixes" (the fixes win on any conflict).

Files you may edit: ml/detector-data/src/renoda_data/review.html,
ml/detector-data/tests/test_review_ui.cjs (and test_review_ui.py only if needed),
and the spec's new "Implementation and verification" section at the end.

Restrictions: no server access, no private data, no server code, no class list changes,
no dependencies, no deployment or restarts, no commit, no push. Do not reintroduce the
withdrawn M8-18c action-feedback UI. No scrollIntoView/focus()/window scrolling.
Preserve unrelated working-tree changes.

Verification (report results honestly):
- node ml/detector-data/tests/test_review_ui.cjs
- PYTHONPATH=ml/detector-data/src:ml/detector-data/tests python3 -m unittest -v test_review_ui test_review test_class_addition
- git diff --check
Reply in Turkish with a short summary when done.
