# M8-18c — Owner-authorized read access for utku

Successor: [Team read access through renoda-team](M8-18c-team-read-access.md) replaces per-user grants and documents migration/rollback.

Status: deployed and metadata-verified, 2026-10-15. Recipient login check pending.

## Authorization and verified environment

The owner explicitly wants utku to access the encrypted data folder and see all
M records, rather than requesting each review link from the owner. Grant read and
directory traversal only. Do not change ownership, groups, sudo policy, existing
review services, labels, image bytes, UI or application code.

Filesystem read-only is the scope, not an application read-only role: the owner's
explicit goal is that utku can obtain every M review token and open the existing
labelling pages himself. These bearer tokens continue to permit the normal review
actions. Do not describe the existing application as read-only.

The root is `/home/ulas/renoda-veri`, mounted ext4/LUKS. `/home/ulas` is 750 and
the root is 700, owned by ulas (uid 1000). Utku is uid 1002, not in group ulas.
There are about 6,178 entries, all owned by ulas except the root-owned
`lost+found` recovery directory. No symlinks were present. The `setfacl` command
is absent but `libacl.so.1` is installed; file owners can set their ACLs without
sudo. A root install is unnecessary.

## Implementation ownership

Implementation session owns new files only:

- `ml/detector-data/tools/share_private_readonly.py`
- `ml/detector-data/tests/test_share_private_readonly.py`
- this document's verification notes

Do not revert others' edits. No remote access, deployment, dependency changes,
commits, pushes, private pixels, UI or privacy.py changes.

## Required behavior

- Linux stdlib + existing libacl through ctypes; clear, fail-closed errors.
- Explicit CLI root/user; deployment is limited to the owner-authorized root and
  recipient. Validate absolute paths, owner identity, recipient and mounted-root
  condition. Do not bypass LUKS or use sudo.
- Grant named-user read access for files and read/traverse for directories;
  add traverse-only permission for `/home/ulas`. Keep owner rights, other users'
  effective ACL rights and `other` permissions unchanged. No recipient write.
- Skip symlinks and different-owner recovery entries. Never read file contents,
  copy datasets, print paths/tokens, or follow paths outside the root.
- Add default ACLs for directories, but account for new files created with 600
  and directories with 700: inherited ACL masks alone are insufficient.
- Provide one-shot apply and an optional single-instance `--watch` mode that
  periodically repairs only needed ACLs (about 10 seconds). Use a lock outside
  the private root in an owner-only tools directory. Do not modify ACLs or
  timestamps when already correct. If the root is unmounted, wait rather than
  granting permissions to the underlying mountpoint. Re-check after remount.
- Output numeric summaries only; no private file names, values or image access.
- Deployment will run as ulas in a separate tmux session. The public review
  launcher may ensure this helper is running on subsequent service starts, so
  no application/library behavior or current service restart is needed. User
  systemd linger is disabled; do not depend on a user timer surviving logout.

## Verification

Use disposable synthetic files only, outside the real dataset. Linux ACL tests
must cover readable files/traversable directories, no target write, preservation
of unrelated effective permissions, idempotence, symlink escape refusal, and
repair after replacing an inode with a mode-600 file. On non-Linux machines,
skip ACL-dependent cases honestly; perform the same temporary-file tests on the
Linux server before deployment. No real labels or images are needed for tests.

## Architect review requirements

- Preserve unrelated effective ACL rights when expanding a mask; previously
  masked group/named-user permissions must not become active.
- Anchor traversal and mutations to metadata-only descriptors (Linux O_PATH),
  reject symlinks/special files/other owners/mount crossings, and verify fstat
  identity immediately before mutation. Do not open image data for reading.
- Require the expected CRYPT-LUKS renoda-veri device identity; never act on an
  unmounted mountpoint. Stop a pass if filesystem identity changes.
- Save original ACLs and the last applied ACL in an owner-only state directory,
  keyed by device/inode (no private path names). Restore only on matching inode,
  owner and last-applied ACL, preserving later unrelated changes.
- Test existing recipient write removal, unrelated masked-entry/default ACL
  preservation and new inode repair. Polling means at most a short delay before
  new mode-600 files are readable. Cross-account verification may require utku
  to run a simple read-only check himself if owner SSH cannot log in as utku;
  do not use sudo or claim a cross-account test that was not run.

## Implementation / verification notes

Pre-implementation architect review completed in `architect_read_acl` on
2026-10-15. The standalone design uses pure ACL transforms, libacl through
`/proc/self/fd` O_PATH anchors, exact Linux mount/device checks, a descriptor
walk, and a private numeric inode journal plus flock outside the data root.
All 23 synthetic tests passed on ai-server Linux, with no skips. Independent
review found and resolved state-parent validation, atomic-replacement watch
retries, and basic-ACL mask initialization defects before permission changes.

Deployed helper/state: `/home/ulas/.utku-read-access` (0700). Initial apply:
6179 scanned, 6333 ACL changes, one different-owner recovery entry skipped,
zero errors. Metadata verification: 6178 data entries, zero missing target read
permissions, zero target write permissions, all 20 M directories accessible.
All 14 existing M review tokens are readable; six inactive M services have no
current token. Home access is traverse-only. No file contents were opened.

The `utku-read-access` tmux session polls every 10 seconds after each completed
pass. Two follow-up passes changed zero ACLs and reported zero errors. The
owner's public `review-preserve-backups.py` launcher ensures this session starts
on future review launches. No existing review process was restarted; UI, labels,
tokens, ownership and group membership were not changed. After reboot, owner
must unlock the encrypted root normally; a subsequent review launch starts the
helper. Conditional rollback: stop that tmux helper, then run its same CLI with
`--restore` instead of `--watch`; conflicting later ACL edits are preserved.

Owner SSH cannot authenticate as utku (`publickey` denied), so a real recipient
login test was not run. Utku should verify without sudo using
`ls /home/ulas/renoda-veri/homes` and `test -r
/home/ulas/renoda-veri/homes/M12/.review-token`. Whole-root access includes review
bearer tokens and therefore normal editing through the existing review pages.
