# CV2-05a7c staging work: independent security and code review

Reviewer: Application Security Engineer sub-agent (did not write the code). Date 2026-10-27.
Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `df1673c`.
Scope: uncommitted `pack-cv2-05a7c.py`, `cv2-05a7c-stage.sh`, `stage-cv2-05a7c.py`, `smoke-cv2-05a7c.py`,
the three test files, and the "05a7c staging commands" section of `CV2-05a7-validation.md` (line 392 onward).
Measured against `CV2-05a7-sam-hob-completion.md` section 3 (Tools), section 4 (Server layout), section 6
(Runbook), "Read-only discovery results", and `tools/catalog-cv2/cv2-05a7-tools.sha256`.
No existing file was edited. No server or network was touched. The only write in the repo is this file. Scratch
artifacts (real pack, adversarial tars, extracted shell blocks, a `--shared` clone used to dry-run section A)
live under the session scratchpad.

## Verdict: ACCEPT WITH FIXES

No blocker. All of the security properties asked about hold under test. There are no High or Critical findings.
Six Low/Info findings. F1 is the one the previous reviewer found; it is real, but it sits in the owner paste
block (doc line 522), not in the stage script, and it is cheap to fix. Fix F1 before the owner pastes block D.
The rest can be fixed in the same pass or accepted.

## Test results (run by me, from repo root, `python3 -I -B`)

```
test_pack_cv2_05a7c.py    Ran 9 tests in 1.178s    OK
test_stage_cv2_05a7c.py   Ran 11 tests in 0.140s   OK
KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets \
test_smoke_cv2_05a7c.py   Ran 13 tests in 0.498s   OK
shellcheck tools/catalog-cv2/cv2-05a7c-stage.sh     rc=0, no findings
5 fenced sh blocks of the doc section (extracted)   bash -n: 5/5 ok; shellcheck -s bash: 5/5 clean
```
Total 33/33 pass, matching the doc's claim. Without `KEYIF_A_TOOLS` the smoke tests error out with
`KeyError: 'KEYIF_A_TOOLS'` (13 errors); see F6. `git status` after the runs shows no new files in the repo.

Extra checks I ran beyond the shipped tests:
- Real `pack-cv2-05a7c.py` against HEAD: rc 0, 8 files, archive sha
  `ae4ff989966acc70e167eaaed6d4562d61a8b0ba20a16454278bcffac3fcf86f`, identical to the doc's recorded value
  (deterministic). Re-running to the same path: `exclusive_output_required`, rc 1. Wrong list pin:
  `tools_list_pin_mismatch`, rc 1. The real archive is accepted by `stage.unpack()`.
- Cross-check of every literal: tools list digest `1e6d39f7...076c09` equals the committed file and the doc's `TL`;
  `A_PINS` (pack), `A_TOOLS` (stage), `HELPER_SHA` (smoke) all equal the sha256 file rows; the seven B payload
  hashes in HEAD equal the list; six of seven A tools in the M8 worktree hash to their pins; the A source
  directories in `A_TOOLS` equal spec section 3 and discovery U1 (`a02-20261023/tools-reviewed-e1`).
- Adversarial tars, re-pinned by sha so only the member checks are exercised: pax `path` override to
  `../../escape`, exec bit on payload, an extra char-device member, a `tools/./catalog-cv2/` directory entry.
  All refused (`archive_path_or_duplicate`, `archive_member`, `archive_member`, `archive_member`).
  Existing tests already cover symlink, hardlink, FIFO, absolute, `..`, duplicate, unexpected and oversized members.
- `--archive` pointing at a FIFO: refused immediately (`file_size_or_type`), no hang.
- Section A run against a `--shared` clone with the new scripts committed: guard passes, bootstrap export via
  `git archive | tar -x`, pack, `PACK.json` commit assertion and `BOOTSTRAP.sha256` all succeed. Against the real
  repo (scripts uncommitted) the guard stops with `STOP: commit reviewed script first`, as documented.
- Runner compatibility: `run-cv2-05a7.py` `git_proof()` and `check_tools_list()` (lines 406-445) accept exactly
  what stage writes (15 files in `tools-reviewed-v1`, `HASHES.git` rows `100644 <sha1> 0<TAB><path>`, unique
  basenames). Later runner outputs go to sibling stage directories, never into `control-v1` subdirectories, so
  the stage idempotence check (`stage_control_nonregular`) will not trip on them.

## Previous reviewer's two items

### (a) "Unpinned sidecar outside the staging directory, absolute path, accepted (exit 0)": CONFIRMED (F1)
`stage-cv2-05a7c.py` and `smoke-cv2-05a7c.py` take no sidecar argument, so the finding cannot be about them. The
only consumer of the unpinned `.tar.sha256` sidecar is the owner paste block D, doc line 522:
`sha256sum --strict --check cv2-05a7c-tools.tar.sha256`. Its content is never pinned (`TAR_SHA` is pinned on the
line before, and `BOOT_SHA` pins `BOOTSTRAP.sha256`, but nothing pins the sidecar). GNU `sha256sum -c` opens
whatever path the sidecar names.

Evidence (GNU coreutils 9.12 `sha256sum`, the same tool the server uses):
```
$ cat cv2-05a7c-tools.tar.sha256
<sha of /.../elsewhere/other.txt>  /.../elsewhere/other.txt
$ sha256sum --strict --check cv2-05a7c-tools.tar.sha256
/.../elsewhere/other.txt: OK
exit=0                     # while the real cv2-05a7c-tools.tar has a different sha (2cf24dba...)
```

### (b) "Unpinned sidecar that is a FIFO blocks (hangs)": CONFIRMED, with a correction on where
```
$ mkfifo fifo.bin; printf '%s  fifo.bin\n' <sha of empty input> > cv2-05a7c-tools.tar.sha256
$ sha256sum --strict --check cv2-05a7c-tools.tar.sha256     # still blocked after 4 s, had to be killed
```
The hang is in the owner's block D, before `cv2-05a7c-stage.sh` is ever launched, not in the stage script. The
stage script itself is not affected: its inputs are the archive (FIFO refused at `read()` because
`path.is_file()` is false before `open()`), and the A sources (same). See F1 for the shared fix.

## Findings

Severity scale: High = exploitable or wrongly accepts untrusted content; Medium = control weaker than the spec
says; Low = defence in depth or robustness; Info = note only.

### F1. Low. `CV2-05a7-validation.md:522` (block D). Unpinned tar sidecar is verified with `sha256sum -c`
Scenario: the sidecar `cv2-05a7c-tools.tar.sha256` uploaded with the tar is trusted as-is. If its content names an
absolute path (any file the owner can read, e.g. a copy of the tar elsewhere) the check passes with exit 0 even
though it says nothing about the uploaded tar. If it names a FIFO, block D hangs until the owner presses Ctrl-C.
Exploitability is low: the drop directory is `0700` and owned by `ulas`, and the pinned `TAR_SHA` check on line
521 already authenticates the tar, so a wrong sidecar can only mislead the owner or stall the paste. But it is
a verification step that proves nothing and can be steered by file content, which is the reverse of the
spec's "every hash verified before use" rule.
Fix (either one):
1. Delete line 522 (and drop the sidecar from the scp list on lines 495-497 if desired). Line 521 is the
   authoritative check.
2. Keep it, but make it a content comparison that cannot follow paths. First
   `[ -f cv2-05a7c-tools.tar.sha256 ] && [ ! -L cv2-05a7c-tools.tar.sha256 ]` (a FIFO fails `-f`), then
   `test "$(head -c 200 cv2-05a7c-tools.tar.sha256)" = "$TAR_SHA  cv2-05a7c-tools.tar"`. Do not pass the
   file to `sha256sum -c`.
Add a regression test (a markdown block extractor test is enough) asserting block D contains no `sha256sum ... -c`
call on a file that is not pinned by a literal.

### F2. Low. `pack-cv2-05a7c.py:107,201`. The tools-list pin is optional
Scenario: `--tools-list-sha256` is `required=False`; when omitted `expected_list_sha` is `None` and the check on
line 108-109 is skipped, so the pack succeeds against any list that is internally consistent. I ran it:
`pack ... --out nopin.tar` returns rc 0. Spec section 3 says the list digest "is a literal" pinned externally.
The doc's section A passes `--tools-list-sha256`, so the shipped procedure is safe; the tool itself is not
fail-closed if the owner drops the flag.
Fix: `parser.add_argument('--tools-list-sha256', required=True)` and make `expected_list_sha` mandatory in
`committed_payload`. Update the unit tests that call `package()` without a pin to pass the computed digest.

### F3. Low. `smoke-cv2-05a7c.py:280-287,296`. Interrupt or SSH drop leaves a container running and no `FAILED.json`
Scenario: the owner presses Ctrl-C (or the SSH pane dies with SIGTERM) during one of the eight renders.
`bounded_execute` runs `proc.kill()` on the docker CLI (SIGKILL, which is not proxied to the container) and
re-raises. `smoke()` only handles `SubprocessError`/`ValueError` around `execute()`, so `KeyboardInterrupt` skips
the `docker stop --time 5` / `docker kill` cleanup, and the outer `except` does not write `FAILED.json`. The
container is `--rm` but keeps running until Blender finishes on its own; there is no in-container timeout.
Impact is bounded (2 CPUs, 2 GiB, 128 PIDs, `--network=none`, one container at a time) but violates the
"watchdog then docker stop and kill" contract in spec section 3.
Fix: in the inner `try` use `except BaseException:` for the cleanup loop (stop, then kill by `name`) and re-raise;
add `FAILED.json` writing on `BaseException` in the outer handler. Add a test that raises `KeyboardInterrupt`
from the mocked `execute` and asserts `docker stop`/`docker kill` calls.

### F4. Low. `stage-cv2-05a7c.py:199,209`. Private temp dir sits in `~/catalog-assets/`, outside `BASE`
Scenario: `tempfile.mkdtemp(prefix='.cv2-05a7c-stage-', dir=base.parent)` creates a hidden sibling of `BASE` in the
catalogue root (needed for an atomic same-filesystem `rename`). On a clean error it is removed by `rmtree`
(only that mkdtemp-unique path, safe). On SIGKILL, power loss or ENOSPC it stays behind holding copies of the
tools (a few hundred KB). Harmless for correctness (the idempotence logic never looks at it), but it is a write
outside `BASE` that neither the doc nor the validation table mentions, and a leftover hidden directory in the
asset root will confuse a later inspection. There is also no `fsync` of the parent directory after the rename.
Fix: document it in "Reviewed implementation contract" (one line: "a transient `.cv2-05a7c-stage-*` sibling in
`~/catalog-assets`; if present after a failure, report it, do not delete"). Optionally `fsync` the directory
descriptor after `os.rename`. No code change is required to accept.

### F5. Info. `stage-cv2-05a7c.py:168-181`. Idempotence check compares content, not modes
`matching()` hashes every managed file and set-compares names, but never checks the file or directory modes the
publisher set (`0400` tools, `0600` controls, `0700` directories). A rerun after somebody made a tool file
writable still reports `idempotent: true`. Contents are what the runner pins, so impact is nil today.
Fix (optional): compare `stat.S_IMODE(lstat().st_mode)` for managed files and report a mismatch as read-only
failure (never chmod). Otherwise leave as is.

### F6. Info. `test_smoke_cv2_05a7c.py:35-37` and all three tests: environment coupling
The smoke tests read `os.environ['KEYIF_A_TOOLS']` (an absolute path into the M8 worktree) and all tests create
fixtures under a hard-coded `/private/tmp`. Without the variable all 13 tests error out with a bare `KeyError`;
on Linux the `/private/tmp` fixtures fail. The doc discloses the variable; the failure message does not say what
to set. This is acceptable for an owner-run macOS suite.
Fix (optional): `self.skipTest('set KEYIF_A_TOOLS to the reviewed A tools dir')` when absent and use
`tempfile.gettempdir()`-based `realpath` for the base directory.

### F7. Info (unverified locally). `smoke-cv2-05a7c.py:147-149,256`. Bind destinations nested under a container tmpfs
The host root is `/tmp/cv2-05a7c-smoke-XXXX` and the bind `dst` equals `src`, so inside the container three bind
mounts live below `/tmp`, which is also a `--tmpfs`. Docker orders mounts by destination depth so this normally
works, but no test exercises real Docker (all Docker calls are mocked) so the first real run is the first proof.
It fails closed (`FAILED.json`, no real asset reachable). Not a defect; flag it for the person watching block E.
If it does fail with a mount error, mount at a neutral destination such as `/work/{tools,inputs,out}` and pass
those paths to the renderer.

## Requirement checklist

| Requirement | Result | Evidence |
|---|---|---|
| Pack includes only HEAD-committed files listed in the sha256 file, via `git archive` not the working tree | Pass | `pack:88-113,158`: `ls-tree` on a fixed 8-path allowlist at one resolved commit sha, `cat-file` blobs, mode `100644` and size checks, then every member of the `git archive` output is byte-compared to those blobs (`verify_archive`). Dirty tree/index and deleted HEAD list tests pass; `export-ignore` is refused. The seven A tools are excluded and pinned by literal. Real pack reproduces the documented sha. F2 is the only gap (pin optional). |
| Unpack refuses traversal, symlinks, hardlinks, absolute paths, special files | Pass | `stage:94-120`: exact allowlist of 8 file names and their ancestor directories, `isfile()` only (no link or device types), no exec bit, no extended headers except the git `comment`, global header must equal the pinned commit, name must equal its normalised POSIX form. Tests plus my pax-path, chardev, exec-bit and dot-dir cases all refuse. Nothing is ever extracted by tarfile; bytes are read in memory and written by `write_file`. |
| Every hash verified before use, mismatches refused | Pass | helper hash (wrapper and python, twice), archive sha before parsing, list sha, B hashes, A hashes from one read that is also the copied byte string, runtime JSON identity, post-write re-hash, and `matching()` on the temp tree before the rename. F1 is the only verification step that proves nothing. |
| No sudo, no network | Pass | grep for `sudo`, `http`, `socket`, `urllib`, `ssh`, `curl` over the four scripts: no hits. Docker runs `--pull=never --network=none`. Stage refuses root and non-`ulas` on apply. |
| No writes outside the stage dir and a temp dir | Pass with note | Stage writes `BASE` only via a private sibling temp (F4); smoke writes only `/tmp/cv2-05a7c-smoke-*`; pack writes the chosen `--out` directory plus `.cv2-05a7c-*.tmp` files it removes. Real asset roots (`~/seed-sam3d`, `~/renoda-veri`) are never opened; `renoda-veri` path parts are rejected in all three. |
| Idempotent, refuses to clobber | Pass | Existing complete matching state returns `idempotent:true` with zero writes; non-empty partial, mismatching, symlinked or non-regular state refuses; `rename` can only replace an empty directory; pack publishes with `os.link` (atomic, never overwrites) and rolls back only inodes it created. Later stage dirs and extra control files are preserved. |
| Smoke never touches real assets | Pass | Only two tools (verified copies), a generated 12-triangle box and generated JSON are mounted, into one fresh `0700` temp root; mount paths are re-confined to that root; no catalogue or seed path is accepted. C13 flags present (no privileged, no docker.sock, no env forwarding, `--cap-drop=ALL`, `no-new-privileges`, read-only root, 2 CPU / 2 GiB / swap equal / 128 PIDs, tmpfs 256m, uid nonzero). F3 and F7 are robustness notes. |
| Owner copy-paste commands correct | Pass with F1 | Blocks A to E syntax-clean; order B (mkdir drop) before C (scp) before D before E is right; scp target `ulas@ai-server:catalog-assets/cv2-05a7-incoming-v1/$DROP/` is home-relative and matches spec section 4 and the "scp only" rule; `TL` literal equals the committed list digest; the commit guard stops while scripts are uncommitted and works once committed (verified in a clone); every `REPLACE_` value is guarded with 64-hex/40-hex/charset checks inside subshells so a STOP cannot close the SSH shell. |
| Error handling and TOCTOU | Pass | `set -euo pipefail` in wrapper and blocks; wrapper hash check failure aborts (rc 1, verified); python catches `ValueError/OSError/KeyError/TypeError/TarError` and returns JSON with `real_stages_started:false`. TOCTOU: no hash-then-reopen of authenticated bytes; remaining windows (path check then `open`, publish check then `rename`) need a second writer running as `ulas` inside a `0700` tree and fail closed (`rename` cannot replace a non-empty directory). |

## Things that were done well (keep as patterns)
- Authenticating the bytes once and publishing exactly those bytes, rather than re-reading.
- Pinning the commit through git's archive `comment` header and cross-checking it against the archive sha.
- Atomic publication through a private sibling plus `rename`, and `os.link` for exclusive file creation.
- Refusing the idempotent path on any non-regular entry without following it.
- Smoke keeps `visual_pass`, `human_acceptance`, `import_ready` false by construction and says so in the receipt.

## Final verdict: ACCEPT WITH FIXES
Required before the owner pastes block D: F1. Recommended in the same pass: F2, F3, and the one-line doc note for
F4. F5 to F7 are optional or informational.

Test output summary: `test_pack_cv2_05a7c` 9/9 OK, `test_stage_cv2_05a7c` 11/11 OK, `test_smoke_cv2_05a7c`
13/13 OK (needs `KEYIF_A_TOOLS`), `shellcheck cv2-05a7c-stage.sh` clean, 5/5 doc blocks `bash -n` and shellcheck
clean. 33 of 33 passed, no failures.

## Review fixes (applied 2026-10-27, uncommitted)

F1 to F4 applied with minimal diffs; F5 to F7 are informational and changed no code (noted in `CV2-05a7-validation.md`).

- F1: block D (`CV2-05a7-validation.md`) no longer runs `sha256sum --check` on the unpinned sidecar. It now requires a regular non-symlink file and an exact string match against `"$TAR_SHA  cv2-05a7c-tools.tar"`. Checked by hand with a good sidecar (PASS), a symlink, a FIFO and a wrong-text sidecar (all STOP).
- F2: `pack-cv2-05a7c.py` `--tools-list-sha256` is `required=True`; `package()` and `committed_payload()` take the pin as a mandatory argument. New test `test_cli_refuses_to_run_without_tools_list_pin` (argparse exit 2, no output files, `package()` without a pin raises `TypeError`). Existing tests now pass the pin.
- F3: `smoke-cv2-05a7c.py` cleanup (`docker stop --time 5`, `docker kill`) runs on `BaseException`, and a new outer `except BaseException` writes `FAILED.json` and re-raises. New test `test_keyboard_interrupt_stops_and_kills_named_container_writes_failed_and_reraises`.
- F4: hidden `.cv2-05a7c-stage-*` sibling and its manual cleanup documented in the "Reviewed implementation contract".
- The doc's HEAD pack sha (`ae4ff989...`) is marked "to be recomputed after the commit that includes these fixes".

Command form: the directory name has a hyphen, so `python3 -I -B -m unittest <module>` cannot import it; `-m unittest discover -s tools/catalog-cv2 -p <file>` was used from the repo root.

Exact output (repo root, `KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets`):

```
$ python3 -I -B -m unittest discover -s tools/catalog-cv2 -p test_pack_cv2_05a7c.py
..........
----------------------------------------------------------------------
Ran 10 tests in 1.516s

OK
$ python3 -I -B -m unittest discover -s tools/catalog-cv2 -p test_stage_cv2_05a7c.py
...........
----------------------------------------------------------------------
Ran 11 tests in 0.158s

OK
$ python3 -I -B -m unittest discover -s tools/catalog-cv2 -p test_smoke_cv2_05a7c.py
..............
----------------------------------------------------------------------
Ran 14 tests in 0.541s

OK
$ shellcheck tools/catalog-cv2/cv2-05a7c-stage.sh
rc=0
$ 5 fenced sh blocks of the doc section: bash -n && shellcheck -s bash
b0.sh: ok
b1.sh: ok
b2.sh: ok
b3.sh: ok
b4.sh: ok
```

Totals: 10 + 11 + 14 = 35 tests, all OK (previously 9 + 11 + 13 = 33).
