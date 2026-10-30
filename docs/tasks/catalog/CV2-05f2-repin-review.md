# CV2-05f2 re-pin review (commit 300019d, option A: run by rebuilt image id, old id as lineage label)

Reviewer: independent code reviewer, 2026-10-29. Scope: `tools/catalog-cv2/run-cv2-05f.py`, `fixture_cv2_05f.py`, `test_cv2_05f_runner.py`, `cv2-05f-tools.sha256`, the two docs. Nothing on the server, in %31, in other worktrees or in a database was touched; the branch was not modified.

Checks I ran:
- `KEYIF_A_TOOLS=<scratchpad>/atools python3 -I -B -m unittest discover -p 'test_cv2_05f_*.py'` in `tools/catalog-cv2`: 94 tests, OK (skipped=1). Matches the run log.
- `sha256(run-cv2-05f.py)` = `96b4ddfe...f669c` and `sha256(run-cv2-05a7.py)` = `ca016e2d...ec8dcf8` equal their rows in `cv2-05f-tools.sha256`; `sha256(cv2-05f-tools.sha256)` = `1c206065...5df11` equals the digest stated in the run log. `run-cv2-05a7.py` and A's tools are byte-untouched (the diff touches no other pinned file).
- Ran the `PROBE_SCRIPT` text under real `node` against a scratch ES module: it prints one JSON line `{sha256, exports}` that matches `shasum -a 256` and the sorted export names. The module path is an absolute path and `import()` accepts it.

## Verdict summary

**APPROVE**, with 1 yellow item I would like fixed or consciously accepted before the server run (a mandatory comparison against 05a7-era outputs, see Y1) and several smaller suggestions. I found no blocker: every container the runner can start is addressed by the full pinned id, A's receipt stays byte-identical, the S3 / S7 literal checks will pass at runtime, and I found no silently skipped check that did exist before.

Good: the split of "the image that runs" (`WORKER_IMAGE_ID`) from "the label A's tools compare" (`RECEIPT_IMAGE_ID`) is the smallest change that keeps every pinned A tool and `run-cv2-05a7.py` byte-identical; overriding `base.WORKER` on the runner's own exec-ed copy is correct (the 05a7 functions read the module global at call time, I confirmed `container_argv` uses `WORKER` from its own `__dict__`). The probe argv is properly hardened and the stated trade-off is honest and mostly accurate.

## Question 1: can any container still start by a tag or another image?

Every docker invocation reachable from `run-cv2-05f.py`:

| path | image argument | verdict |
|---|---|---|
| `base.run_container` -> `base.container_argv` (replaced by `f05_container_argv`, line 154) -> `docker run ... --entrypoint node/blender <image>`; used by `run_c` (all stages S1-S4, front-features, normalize-origin, render, decode) | `base.WORKER` (= `WORKER_IMAGE_ID`) or `base.BLENDER` (pinned full id), and the wrapper requires `image in (base.WORKER, base.BLENDER)` and a `sha256:<64 hex>` full match | OK |
| `probe_argv()` (preflight) | `base.WORKER`, after `worker_identity` has asserted `base.WORKER == WORKER_IMAGE_ID` | OK |
| `docker image inspect` in `worker_identity`, `preflight` (Blender), `discover` | ids | OK |
| `docker stop/kill <name>`, `docker ps --filter name=cv2-05f-`, `docker info` | no image | n/a |
| any other module loaded by the runner (`cv2-05f-contracts.py`, `cv2-05f-screens.py`, `build-cv2-05f-manifest.py`, `sample-cv2-05f.py`) | grep: none contains `docker` | OK |
| A's tools, loaded or executed | `run-a09c.py` has its own `docker run`, but it is not in the 05f tools list and not invoked by the runner | OK |
| 05a7 module functions not used by 05f (`preflight` at 05a7 L449-452, `smoke`, stage runners) | would use `WORKER` = new id too, but are not called (checked the 13 distinct `base.*` uses) | OK |

Findings:

- 🟡 **Y2. The guard in `f05_container_argv` is circular.** `need(image in (base.WORKER, base.BLENDER) and IMAGE_ID_RE.fullmatch(image), ...)` compares the image with `base.WORKER` itself, so it only proves "the argv uses whatever `base.WORKER` currently is, and it looks like an id". The test even demonstrates it by mutating `base.WORKER`. Nothing in the production path mutates it, so this is not exploitable today, but the intent ("only the pinned id") is better expressed non-circularly: `need(image in (WORKER_IMAGE_ID, base.BLENDER) and ...)`. Same remark for `Ctx` `control_image_pin` (`c['workerImage'] == base.WORKER`, line 205) and `make_control` (`workerImage=base.WORKER`): compare/emit the module constant. Cheap, and it removes the only way a stray assignment silently changes the pin.
- 💭 The default `--entrypoint node` is addressed by name, resolved by the image's `PATH`; that is as before and the image id pins `PATH` and the binary.

## Question 2: is the probe hardened and correct; does it run in the pinned image; can it be fooled?

Runs in the pinned image: yes. `worker_identity` first asserts `base.WORKER == WORKER_IMAGE_ID` and the regex, inspects that id, requires the inspected `.Id` to equal it and the label to equal `e1190a9fed86`, and only then runs the probe by the same full id with `--pull=never` (no registry lookup, no tag resolution; a tag could not be resolved to a different image because none is accepted). `--entrypoint node` overrides any image ENTRYPOINT/CMD, so an image-defined entrypoint cannot change what runs; the probe passes only `HOME=/tmp` as env, so host env cannot leak in, and the argv has no mount (verified by the test). A trailing tab after an absent label is handled correctly: the `.strip()` removes it, `partition('\t')` yields `''` and the check fails closed. Probe stdout is capped by `bounded_execute`, the last line only is parsed with `strict`, and any non-zero exit raises (`check=True`).

Hardening: `--rm --pull=never --network=none --ipc=none --read-only --cap-drop=ALL --security-opt=no-new-privileges`, CPU, memory, swap and pids limits, `noexec` tmpfs, no mounts, no docker socket. Equivalent to the stage containers except `--user` (see N1).

Can it be fooled?
- By a tag, entrypoint or env: no (see above).
- By a different build with the same id: not possible, a docker image id is the content hash of the image config (which contains the layer diff ids). **This matters for how the review should read the probe:** `WORKER_IMAGE_ID` in argv already pins the whole image content, not just `glb.js`. The label and the probe do not defend against a tampered image; they attest once that the id *the owner typed in* is the image whose `glb.js` equals the reviewed one. That is exactly what the run needs, but then the evidence has to be captured (see Y3).
- By a hostile `glb.js`: yes, in theory, and I demonstrated it with node: the script hashes the file **after** `import()` has executed the module, so a module can monkeypatch `fs.readFileSync` (shared singleton) and make the probe report any hash. Because of the id pin this only affects a hypothetical other image, but it is free to fix. 💭 **N2:** compute the hash (and read the file) before `import()`, e.g. `const h=...readFileSync(f); import(f).then(...)`; also print on the line the module cannot precede (it can still `console.log` first, which is why parsing the last line is right).
- 💭 **N3.** The label is a plain `--label` given at build time; it is a typo guard and a lineage hint, not evidence. The doc says "revision label" among the fail-closed checks; reading it as proof of provenance would overstate. The one genuine content evidence is the `glb.js` sha.

Operational points:
- 🟡 **Y4. A timed-out or killed probe leaves a container.** `bounded_execute` kills the docker client process, not the container, and `worker_identity` has no `docker stop/kill <name>` cleanup like `run_container`. The name is `cv2-05f-probe-*`, which `exclusive()` (`docker ps --filter name=cv2-05f-`) will then treat as a running 05f container and refuse to start any stage (`cv2_05f_containers_running`). Fail-closed, so not dangerous, but a surprising stop on the server; add the same stop/kill on exception (or one line in the run log: "if preflight dies, `docker rm -f cv2-05f-probe-*`").
- 💭 **N1.** The probe runs as the image's default user (possibly root) while stage containers run as `--user uid:gid`. With `--cap-drop=ALL`, read-only root and no network this is acceptable; adding `--user` for parity would remove the question.

## Question 3: does anything still compare the running image with the old id, or silently skip a check?

Compared with the old id (all fine at runtime, by design):
- `normalize-origin.mjs` `PIN.imageId` / L454 compares the **receipt** (`--runtime-receipt`) with the literal, and the receipt is the unchanged `keyif-a01-runtime.json` with `imageId = sha256:84202a62...`. Pass.
- `render-evidence.py` L22/L151 compares `bridge['runtime']['imageId']`, which `decode-evidence.mjs` copies from the same receipt. Pass. `decode-evidence.mjs`, `fit-nominal.mjs`, `prepare.mjs` only match `sha256:<64 hex>`.
- Our own `front-features.mjs` (listed, unchanged) has `PIN.imageId` = old id and checks the receipt. Pass.
- None of these tools calls docker, reads `/proc` or inspects the container; confirmed by grep over the rebuilt A tools (`atools`; the only docker user is `run-a09c.py`, not part of this flow).
- The runner's own `runtime_identity` check now demands `RECEIPT_IMAGE_ID` (old id), new `runtime_exports` demands the nine names; both are right for the unchanged receipt.

Silent skips / weakened checks:
- 🟡 **Y3. The new fail-closed identity is only an operator-invoked CLI step.** `worker_identity` is reachable only via `preflight` (and the run log says "run before R1b/C/P/D"); `make_control`, `Ctx` and the stage commands never call it. This is no regression (the old `preflight` was equally optional), and the id pin in every argv and in `control.json` still holds, but the revision label and the in-container hash, which are now the *only* statement about the replacement, can simply not be run. Suggestion: call `worker_identity(execute)` once in `make_control` (control.json is the prerequisite of every stage; `Ctx` requires it) or have the controller record the preflight facts, and in either case keep the `preflight` stdout for the server log. At minimum the runbook step "capture `preflight` output next to `control.json`" should be explicit.
- Provenance of outputs (not a check being skipped, but worth being explicit): every artefact that carries the receipt (`prepare.mjs` item identity, decode bridges `runtime.imageId`, A's final manifest chain) will say the old id `84202a62...` produced it, while the bytes were produced by `a1b959f9...`. The docs state that the id is a lineage label; I would also add a one-line statement to the final handoff to A and to the 05f validation record ("all outputs of 05f carry the lineage id; the true image is `control.json.workerImage`"), so nobody later treats the receipt id as an attestation. The side effect is useful: item identities equal the 05a7 ones.
- `discover` now reports `worker_image` = new id (OK, intended) and still inspects both images by id.

## Question 4: trade-off and residual risk, correctly documented?

The run log states the trade-off plainly and the note in the plan doc is accurate. Corrections and additions:
- 🟡 **Y1. The "spot-check against the 05a7 outputs" must not be optional.** The doc says "can be spot-checked ... if the reviewer wants more assurance". The residual risk is not zero: `node:22-bookworm-slim` is a floating base (Node patch level, glibc/OpenSSL, apt libs such as libvips pulled in by `sharp`), and the original is gone. The only unchanged evidence is `glb.js` bytes. The inexpensive control that exists is behavioural: final-v1 (A's A-09 final manifest) holds outputs for 267 ids produced by the old image; the pilot (P) should include a handful of those ids and require byte-equal `canonical_sha256` / derived bytes / bounds from S1-S4 to A's records. The builder's golden test already encodes this idea for the manifest; the run should do it with real data. Please state in the run log which ids, and that a mismatch stops the run (decision for the owner, not an automatic fallback).
- 💭 **N4. The doc slightly over-states the unpinned part.** "The dependency tree outside `glb.js` ... no longer pinned" is correct for the id, but the rebuild used a frozen lockfile whose integrity hashes pin npm packages (including the sharp/libvips prebuilt, and meshoptimizer); the real drift is the base image and apt layers. And "the only worker code any tool executes is `glb.js`" is true of entry points, while `glb.js` itself executes its dependencies and the Node runtime. A more exact phrasing: "pinned: image id (full content), `glb.js`, export list, revision label; not comparable: base-image patch level / OS libs of the 2026-10-24 build".
- 💭 **N5.** Cheap extra evidence for the run log: have the probe also print `process.versions` (node, v8, openssl, and `sharp.versions` if loadable) and record them; if the 05a5/05a7 inspection logs recorded a Node version, compare. This turns "may differ" into a fact either way.
- 💭 **N6.** The run log says the tag `renoda/cv2-05f-runtime:e1190a9-rebuild` protects the image from the deploy prune. That is true and the runner correctly does not use it; but the tag is then the only thing keeping the pinned image alive (the runner refuses tags). One sentence "do not remove/retag it during the run; `docker image inspect <id>` is the liveness check" would help the operator. Same for the Blender image.
- Stale text in the run log: the heading says "not yet reviewed, nothing run on the server"; update after this review, and the "must be replaced before R1b" copy note for `cv2-05f-incoming-v1/` stays valid.

## Question 5: test quality

The 8 new tests (`ReplacementWorkerImage`) are well chosen: constants, run by full id with tag and short id refused, probe argv hardening, wrong revision (including empty), wrong `glb.js` hash (4 values), wrong export list (4 cases incl. case change and extra name), wrong inspected id and a tag at `worker_identity`, receipt must keep the lineage id, probe script content. Fixtures were updated minimally and sensibly (`RUNTIME` uses `RECEIPT_IMAGE_ID`; the fake docker answers the Labels inspect and the `-e` probe from controllable attributes).

Gaps:
- 🟡 **Y5. The probe script is never executed in tests.** `FakeDocker` answers the `-e` call by returning `self.probe` as JSON, and the script test only asserts three substrings. A syntax error or wrong path escaping in `PROBE_SCRIPT` would pass all tests and fail at preflight on the server (fail-closed, but it costs a server round trip). Add a test that runs `node -e PROBE_SCRIPT` with `base.WORKER_MODULE` pointing at a temp module (the script builds the path from a constant; make `probe_script(module)` a function, or substitute the constant in the test) and asserts the JSON equals `{sha256: sha256(file), exports: sorted names}`. Node is already available to the other tests (`FakeDocker` shells out to `node` for the `--input-type=module` branch). I verified by hand that the current script works.
- 🟡 The "container argv is by id" test covers `base.container_argv` with a mutated `base.WORKER` (the circularity of Y2) and `run_stage('s1')` for the normal path. Missing: a case where the argv image is the Blender image (allowed) and a case with a foreign full id (`sha256:` + 64 hex that is neither pinned id), which the current guard would also accept only if `base.WORKER` were mutated to it. After the Y2 fix that case becomes a real negative test.
- 💭 `assertNotIn(OLD_ID, text.replace(OLD_ID, '', 1))` is vacuous: `run-cv2-05f.py` does not contain the literal old id at all (`RECEIPT_IMAGE_ID = base.WORKER`), and the comment "appears once" is wrong. Intent (the runner must not hard-code the old id as a run image) is better expressed as `assertNotIn(OLD_ID, text)`.
- 💭 The check that `preflight` fails when `worker_identity` is skipped does not exist (see Y3), and there is no test that `drive`/stages remain pinned if preflight was never called (they are, via argv; a test would document it).
- 💭 `test_preflight_refuses_a_different_image_id_or_a_tag` covers a tag only at `worker_identity`; covered at `container_argv` in the other test.

## Items by priority

| # | level | item |
|---|---|---|
| Y1 | 🟡 | Make a comparison of the pilot against 05a7/final-v1 outputs mandatory (named ids, byte-equal, stop on mismatch), not "if the reviewer wants" |
| Y2 | 🟡 | Compare to the module constant `WORKER_IMAGE_ID` in `f05_container_argv`, `Ctx` and `make_control`, not to the mutable `base.WORKER` |
| Y3 | 🟡 | Run/record `worker_identity` at `make_control` (or require the saved preflight output) so the replacement attestation cannot be skipped |
| Y4 | 🟡 | Clean up a timed-out probe container (or document `docker rm -f cv2-05f-probe-*`); it blocks `exclusive()` |
| Y5 | 🟡 | One test that really executes the probe script with node |
| N1-N6 | 💭 | user parity, hash before import, label is not evidence, doc wording of the unpinned part, print node versions, tag liveness note, vacuous assertion |

None of these changes the verdict: the run cannot start any container except by the pinned id, the A-tool literals pass, and the documentation says what is no longer pinned. Y1 is the one I would not skip on the server, because it is the only real evidence about the part of the image that is no longer identified by hash. Y2-Y5 touch `run-cv2-05f.py`, so if they are taken the tools list row and its digest must be regenerated and the server copy replaced again (that is why I suggest batching them into one more commit before R1b).

Nice work on keeping the diff to a single pinned file, on the explicit trade-off paragraph, and on the fail-closed ordering in `worker_identity` (id, label, then execution).

**APPROVE** (conditions: Y1 before the pilot is accepted; Y2-Y5 recommended in one batch with a regenerated tools list).
