# M8-18c — Team read access through the `renoda-team` group

Status: spec, 2026-10-17. Owner approved replacing per-user grants with one group.

## Context

`ml/detector-data/tools/share_private_readonly.py` (see `M8-18c-utku-read-access.md`)
grants a named-user ACL to exactly one hard-coded recipient (`utku`, uid 1002).
Today two watchers run on ai-server as ulas:

- `utku-read-access` → `~/.utku-read-access/share_private_readonly.py --user utku --watch`
- `kagan-read-access` → `~/kagan-read-access.py --user kagan --watch`, an unreviewed copy
  edited to resolve any user's uid; state `~/.kagan-read-access`.

Two more teammates will join. The owner approved one group, `renoda-team`; the owner
creates it and manages membership with sudo (agents never use sudo). Membership is
the single access switch: adding a member grants read, removing one revokes it
(after the member's sessions end).

`~/renoda/tools/review-preserve-backups.py` lines 14–16 start the utku watcher when
review services start.

## Required behavior

Edit the existing tool in place; keep every existing safety property from
`M8-18c-utku-read-access.md` (O_PATH descriptors, mount/LUKS identity, link checks,
write-ahead journal keyed by device/inode, owner-only state, singleton lock, numeric
output, no file content reads, no sudo, no recipient write, unrelated masked rights
stay masked).

1. **Recipient is a group.** Replace `--user` with `--group`, which must equal
   `renoda-team`. Resolve gid with `grp.getgrnam` at startup. Refuse (code 2) if the
   group does not exist, its gid is below 1000, it equals the owner's primary gid, or it
   is the `sudo`/`adm`/`root` group. Do not hard-code the gid.
2. **Grant named-group entries** (`GROUP`, gid) with the same bits as today:
   `--x` on `/home/ulas`, `r-x` on directories, `r--` on regular files, default ACL
   `r-x` on directories. `grant()` becomes tag-aware (`grant(entries, tag, id, bits)`);
   its mask rule is unchanged.
3. **State directory** `/home/ulas/.renoda-team-access` (0700, owner-only), fresh
   journal and lock. Do not read, move or delete the old state directories.
4. **`--retire-user NAME` mode** (mutually exclusive with `--watch`/`--restore`,
   one-shot, may be given more than once). For each named user: refuse (code 2) unless
   the user exists, is not the owner, and is a member of `renoda-team` (supplementary
   list or primary gid), and every live process of that uid shows the group gid on the
   `Groups:` line of `/proc/<pid>/status` (readable without sudo; no processes = pass).
   - **Locks:** take the team singleton lock (so the team watcher must be stopped
     during retire; otherwise code 7). Probe the old locks
     `~/.utku-read-access/helper.lock` and `~/.kagan-read-access/helper.lock` by opening
     only those files with `O_RDONLY|O_NOFOLLOW|O_CLOEXEC` (no `O_CREAT`), `private_file`
     check, `LOCK_EX|LOCK_NB`; hold them until retire finishes so an old watcher cannot
     start mid-run. Held elsewhere → code 7; missing file → not running. Open nothing
     else in the old state directories.
   - **Exact match only:** on the same traversal (home traverse entry + root tree,
     access and default ACLs) remove the `USER` entry for that uid only when its bits
     equal what the old tool granted: `--x` on home, `r-x` on directories, `r--` on
     files, `r-x` in directory defaults. Otherwise count `kept` (this preserves explicit
     denies such as `---` and any write entry).
   - **No gap:** remove only if the same ACL already has the `renoda-team` `GROUP`
     entry with at least those bits and the mask covers them; otherwise count
     `kept_nogroup`.
   - **No new write:** count `kept` if any named-group or `GROUP_OBJ` entry has
     effective write permission. Removing an overriding user entry could otherwise
     expose the union of matching groups' write rights; masked write bits do not block retirement.
   - Leave the mask unchanged.
   - **Journal chain:** retire goes through `Pass.update()` with the same per-kind key:
     keep the existing `original`, set `last` to the retired ACL, carry the conflict
     flag forward. Therefore `--restore` returns each ACL to its pre-migration state
     (group entry removed, utku/kagan entries back). Document this rollback meaning.
     The write-ahead record also saves `from` (the ACL before the attempted write),
     so retrying an interrupted write does not introduce a false conflict. A repeated
     `--restore` may report conflicts for already-restored entries; these are harmless
     skips and leave the pre-migration ACL unchanged.
   - Report counts only: `scanned`, `retired`, `kept`, `kept_nogroup`, `skipped`,
     `conflicts`, `errors`.
5. **Startup helper** `ml/detector-data/tools/team-access-start.sh` (copied to
   `~/renoda/tools/` at deploy): if `tmux has-session -t '=renoda-team-access'` fails, start
   `exec python3 /home/ulas/.renoda-team-access/share_private_readonly.py --root
   /home/ulas/renoda-veri --group renoda-team --watch >> /home/ulas/.renoda-team-access/watch.log 2>&1`.
   Idempotent; prints one line `started` or `running`. The launcher change in
   `review-preserve-backups.py` is a deployment step (orchestrator), not repo code.
   Before creating a session, require the state directory and regular helper file;
   after creation, re-check the session after one second. Missing prerequisites or
   an immediately dead session produce code-8 JSON and exit 8.
6. Help text and epilog describe group mode, retire mode and codes. Update
   `M8-18c-utku-read-access.md` with a one-line pointer to this document.

## Tests (`ml/detector-data/tests/test_share_private_readonly.py`)

Synthetic temp trees only; Linux ACL cases skip honestly elsewhere and are run on the
server before deployment. Cover: group entry granted on dirs/files/home with correct
bits and defaults; idempotence; unrelated masked entries stay masked; refusal for a
missing group, gid 0, owner gid, sudo group; retire removes only the target user's
`r-x`-subset entries, keeps write entries and other users' entries, keeps the mask,
journals and restores (restore after retire yields the pre-migration ACL); exact-bits
matching (`---` and directory `r--` kept); `kept_nogroup`; retire refuses for a non-member,
a stale live process without the gid, an old lock held, and the team lock held;
existing symlink/inode-swap/mount tests still pass with the group recipient.

## Deployment (orchestrator, after review; owner runs the sudo lines)

1. Owner: `sudo groupadd renoda-team`, `sudo usermod -aG renoda-team utku`,
   `sudo usermod -aG renoda-team kagan`. Members log out fully (end tmux/nohup jobs) and
   log in again.
2. Run server tests. Copy the tool to `~/.renoda-team-access/`, start the watcher with
   the startup helper, wait for a pass with `changed:0`. While old and new watchers both
   run, brief (~10 s) gaps and restore-conflict flags from lost updates are expected.
3. Verify numerically that every non-skipped entry has the group read bit, and that
   every live process of utku and kagan carries the gid (`/proc/<pid>/status`).
4. Point `review-preserve-backups.py` at the startup helper (keep a `.before-team-acl`
   backup), so a review launch cannot restart an old watcher.
5. Stop the `utku-read-access` and `kagan-read-access` sessions; confirm the sessions are
   absent and `pgrep -u ulas -f 'read-access|share_private'` shows only the team watcher.
   Stop the team watcher, run `--retire-user utku --retire-user kagan`, restart the team
   watcher, re-verify counts. If `kept_nogroup` is nonzero, allow one team watcher pass,
   stop it and rerun `--retire-user`; repeat until `kept_nogroup` is 0, then restart
   the team watcher and verify again.
6. Old state directories and `~/kagan-read-access.py` are removed only with the owner's
   confirmation.

## Revocation

Group membership is fixed into each process at login; removal does not affect running
sessions, tmux servers, background jobs or open files, and cannot recall copies already
made. The group can read every review token. Revoke = `sudo gpasswd -d USER renoda-team`,
then `sudo loginctl terminate-user USER` (or kill the user's processes) and check
`ps -u USER` is empty, then rotate review tokens by restarting review services
(coordinated with active labellers). Data already read stays out of reach.

## Out of scope

Write access, sudo policy, review services, labels, image bytes, UI, `privacy.py`,
systemd units, reboot persistence beyond the launcher hook.
