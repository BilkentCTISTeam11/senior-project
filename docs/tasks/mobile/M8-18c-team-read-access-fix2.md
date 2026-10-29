# M8-18c team read access — fix 2: precise retire keep rule

Deployment result: retire kept 157 utku and 157 kagan entries (44 dirs, 113 files)
only because `retire()` (tools/share_private_readonly.py ~L74-77) keeps a user entry
when *any* GROUP_OBJ/GROUP entry has effective write. On these files GROUP_OBJ is the
owner's group `ulas` (gid 1000, no supplementary members), which utku/kagan are not in,
so removal cannot add write.

Change: `retire()` receives the retired user's group ids (primary gid from passwd +
`os.getgrouplist`, the same set the /proc check validates). Keep the entry only if a
matching group can gain write: GROUP_OBJ counts when the file's owning gid (from the
existing fstat on the O_PATH descriptor) is in the set; a GROUP entry counts when its
gid is in the set. Otherwise retire. Everything else unchanged (exact bits, no-gap,
journal chain, locks). Tests: owning group with write but user not a member → retired;
user is a member of a writable owning group or named group → kept.

Same scope/restrictions as M8-18c-team-read-access-codex-task.md. Do not commit.
Verify as before; report briefly in Turkish.
