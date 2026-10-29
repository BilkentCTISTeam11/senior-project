# M8-18c team read access — review fixes

Security review found no exploitable defect. Fix these (same scope and restrictions
as M8-18c-team-read-access-codex-task.md; do not commit):

1. **Interrupted write-ahead blocks restore** (`update()`): the journal stores
   `last=desired` before the ACL write; if the pass stops (code 6/4) before the write,
   a rerun flags a conflict and `--restore` can never undo that entry. Store
   `'from': current` in the record and flag a conflict only when
   `current not in (previous['last'], previous.get('from'))` (keep `original` from the
   first record). Test: interrupt between journal store and ACL write, rerun, then
   restore returns the pre-migration ACL.
2. **Launcher false "started"**: before `tmux new-session`, require
   `/home/ulas/.renoda-team-access` to be a directory and the script a regular file,
   else print the code-8 JSON and exit 8. After starting, re-check `has-session` after
   ~1 s; if the session died, print code 8 and exit 8. Update launcher tests.
3. **Docs** (spec): note the extra keep rule (user entry kept when any group or
   GROUP_OBJ entry has effective write); that a repeated `--restore` reports conflicts
   harmlessly; and in deployment step 5 add "rerun `--retire-user` after one team
   watcher pass until `kept_nogroup` is 0".

Verify as before and report briefly in Turkish.
