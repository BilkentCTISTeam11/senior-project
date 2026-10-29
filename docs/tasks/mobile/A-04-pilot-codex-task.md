# A-04 pinned pilot — prepare contracts and the server wrapper (Codex task, no execution)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8, HEAD ed6bb18). Tool:
`tools/catalog-assets/normalize-origin.mjs` (`a04-editor-origin-v2`, R1–R3 reviewed). Context:
`A-04-editor-origin-compatibility.md` (pilot definition, container limits), `A-04-placement-audit.md`,
`A-04-review-fixes.md`, README A-04 sections.

## Goal

Prepare, **but do not run**, the root's bounded pilot on the ai-server with the pinned worker image
`sha256:84202a62…` (`PIN` in the tool). The root reviews the contracts and the wrapper, then runs it.

## Pilot set (7)

| # | Item | Expected |
|---|---|---|
| 1 | ceiling pendant `abo-B0711Q7WK7` (MI2glTF or glTF-Transform; report which) | CEILING, `translate_parent` |
| 2 | wall mirror `abo-B07255WMBH` | WALL, `translate_parent` |
| 3 | off-centre floor lamp `abo-B082JHMPP2` | FLOOR, `translate_parent` |
| 4 | one already-valid SAM 3D primary (pick one, report why) | `preserve_bytes` |
| 5 | one Blender I/O parametric wall item, e.g. a panel radiator fixture | WALL, `translate_parent`, R3 generator path |
| 6 | one MI2glTF ABO floor item that needs translation (pick one, report why) | FLOOR, `translate_parent`, R3 generator path |
| 7 | one opening or built-in (e.g. a door fixture or built-in oven) | quarantined by contract (`EXCLUDED`/unresolved binding) |

Sources:
- current A-01 primaries only (`~/catalog-assets/a01-20261023/...`; the paths and hashes in
  `~/catalog-assets/a03-20261023/cohort-inputs-v1/cohort.jsonl` and the fix3 results);
- fixtures superseded by fix3 use the fix3 rows.

Read the server over `ssh ulas@ai-server` read-only, public catalogue assets only. Never touch
`~/renoda-veri`.

## Deliverables

1. **Contract rows.** Write `docs/tasks/mobile/A-04-pilot-contracts.jsonl`, one row per item, in exactly
   the input shape the tool's CLI requires. For each row:
   - anchor;
   - `placement_evidence` / `front_evidence` with the `+Z` front basis;
   - support parent for SURFACE, if used;
   - expected bounds and dimensions from the A-01 receipt;
   - input sha256.

   The evidence fields cite the A-03 render receipt path and sha256 that justify the anchor and front.
   Mark each row `root_approval: "pending"`; the root edits it to `"approved"` after viewing.
2. **Wrapper.** Write `tools/catalog-assets/run-a04-pilot.py`, modelled on the root's A-03 wrappers:
   - **Directories.** Create new directories only, with `mkdir(exist_ok=False)`:
     `~/catalog-assets/a04-20261024/{tools-reviewed-r3,pilot-inputs-v1,pilot-v1}`. Copy the tools into the
     immutable reviewed-tools directory and verify each by sha256 against values given on the command
     line.
   - **Preconditions.** Refuse rows that are not `"approved"`. Verify every source hash before and after
     the run.
   - **Container.** One candidate per container, with `--network none`, `--read-only`, 2 CPU, 2 GiB, 128
     pids, `tmpfs /tmp` of 256 MiB, Node heap 768 MiB, a hard 180 s timeout with a named-container stop,
     and at most 2 concurrent. Mount sources, tools, runtime and inputs read-only; the output mount is new.
   - **Outputs.** Write `observations.jsonl` and `SUMMARY.json`, with status counts, `import_ready` 0,
     and `all_originals_unchanged`.
   - **Results.** Print one JSON line per item: status, action, reason, both generator fields and
     translation.
   - **Resumability.** Make the wrapper safe to run under `nohup`.
3. **Placement math.** For each staged output, the A-04 docs require a representative placement check:
   floor contact, wall back-plane and ceiling reach. The existing check is the representative placement
   test in `test_normalize_origin.mjs`. Add a small local script, or extend that test, so it runs that
   math on the 6 expected staged outputs after the root copies them back. Read the staged GLBs from a
   local directory given as an argument. Prepare it now; it runs later.
4. **Tests.** Add focused tests for the wrapper's pure functions (row validation, refusal of
   unapproved or hash-mismatched rows). Run all catalog-assets tests.

## Restrictions

- Only the new files above, plus a short README note.
- No server writes, no docker runs, no DB/R2, no paid calls, no commit.
- Report in Turkish:
  - files;
  - the 7 chosen items, each with its generator and its expected action;
  - test evidence;
  - the exact command the root should run.
