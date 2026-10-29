# M8 QA status

This file currently records M8-18e only; it is not a sign-off for the whole M8 milestone.

## M8-18e — ten classes and era 3 (2026-10-18)

Local implementation is complete. Deployment is explicitly outside the authorized
scope. No server access or commits were made; fix commits: none (uncommitted work).

| Check | Result | Notes |
|---|---|---|
| Detector-data full offline suite | PASS | 210 passed, 13 skipped, 132 subtests passed |
| Detector-train full existing-venv suite | PASS | 162 passed, 3 skipped; 20 accelerator/pin-memory warnings |
| Changed Python Ruff / diff whitespace | PASS | All checks passed |
| Prefix stability and 58/48 config sizes | PASS | Original 48 names/prompts unchanged; historical pilot retained |
| Snapshot / train and held-out export rules | PASS | Synthetic 40/48/58, missing hash/date/registry, pruned backups, dropped IDs, locks, permanent frozen scope |
| Review UI regression and new Turkish names | PASS | Synthetic DOM simulation and all ten name assertions |
| DINO prompt budget / canonical matching | PASS | Conservative 173-token upper bound; LED/punctuation/ambiguity tests |
| Live server/manual review page checks | SKIP | Deployment excluded; no server access |
| Real GPU teacher/training checks | SKIP | Out of scope; no retraining or re-prelabelling requested |
| Phone test | SKIP | No mobile/native changes in this task |

The 13 data-suite and 3 train-suite skips are reported by the existing local test
conditions; they are not claimed as passes. No real tokenizer was fetched: the
prompt check uses a conservative character bound for ASCII BERT WordPiece input.

Remaining owner rollout checks are listed in the task's Deployment section. After
that separate operation, record each manual result as PASS / FAIL / SKIP with notes:

- All ten new classes are searchable by Turkish names and selectable.
- Original Auto ID interactions and save flow behave as before.
- Existing reviewed frames remain intact; service/snapshot counts match.

Copyable local result:

```text
M8-18e local implementation: PASS
Data: 210 passed / 13 skipped / 132 subtests passed
Train: 162 passed / 3 skipped
Ruff: PASS; diff-check: PASS
Deployment/manual server/phone: SKIP (outside scope / no native changes)
Commits: none; server access: none
Notes: era3 served_from remains None; exports fail closed until deployment.
```
