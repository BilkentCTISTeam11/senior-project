# CV2-05a5 — Review fixes

## Security review (independent Claude AppSec agent, 2026-10-26): SAFE WITH FIXES

S1 (M1) Pin COMPLETED.json: add `--completed-sha256` as a reviewed literal checked in `parseA09Final`; require each
   record `sourceArtifacts` entry to match INPUTS on `(root, path, sha256, kind)`; the three `fixtures_*` pins must be
   referenced by fixture records; compare `kind`, not only `root:path`.
S2 (M2) Front attestation: emit `front` only when its evidence hash equals one of the record's own re-hashed A-03
   receipts (store it as `record.receipts.frontView`), else `front_evidence_unbound`; gate uses
   `bound(record.receipts.frontView, …)`; `bound()` checks the record's own verified refs, not the global hash set.
   Test: evidence = the primary's digest must block.
S3 (L1) Restrict `termsUrl` and `LicenceSchema.sourceUrl` to http/https.
S4 (L2) Null-prototype objects or Maps for reason/flag/disposition accumulators; test a `constructor` code.
S5 (L3) Reject duplicate JSON keys in manifest JSONL, COMPLETED, INPUTS and selection files (`duplicate_json_key`).
S6 (L4) `a09-dry-run` records the facts files and the three fixture inputs in `sourceArtifacts`.
S7 (L5) Reject aliases equal to/nested with reserved B prefixes (`sam3d`, existing fixture/ABO roots) and the final
   directory; test.
S8 (L6) `.max()` caps in `A09RecordSchema` matching the output schema and a JSON nesting-depth limit, each blocking
   the record with an explicit code instead of aborting the run.
S9 (info) Paths limited to ASCII `[A-Za-z0-9._/-]`; confirm A's tree has no hardlinks before the authoritative run.

## Code review (independent Claude Code Reviewer, 2026-10-26): ACCEPT WITH FIXES

K1 (H1) C6 frozen override list: commit a hash-pinned `category-overrides-r3.json` (the 31 reviewed overrides + 3
   `tablo`); A's leaf wins only for listed ids; any other A leaf that differs from B blocks
   `category_override_unreviewed`. The orchestrator builds the list from the real manifest; code + loader + tests now.
K2 (H2) A-09 SAM image rule in the gate: image roles ⊆ {studio_render, room_render}, exactly one of each; any
   source photo among images blocks.
K3 (M1) Unknown ABO family throws only for accepted records; quarantined/rejected ones stay out of the manifests and
   are listed in the report.
K4 (M2) Selection artifacts must be a subset (same path + hash) of artifacts actually loaded in this run; no copying
   of unread artifacts into manifests.
K5 (M3) A-09 dry-run adds the processed-facts files to `sourceArtifacts` (`processed_facts`) and checks each facts
   file's `inputArtifact` against the a09 descriptor files.
K6 (M4) Waived until revision 3 is frozen: counts depend on CV2-05a7 (13 SAM + 2 hobs). After freezing, pin r3
   counts in selection-policy/fixture-policy and drop revision-2 acceptance in `a09-dry-run` (tracked).
   Closed by CV2-05a7d step F (`CV2-05a7d-selection-freeze-dry-run.md` 1.3, `CV2-05a7d-validation.md`): the r3 counts
   are pinned in `A09_REVIEWED_PINS` (`selection-r3.ts`, the A-09 authority; `selection-policy.ts` and
   `fixture-policy.ts` stay the 05a3 path only) and `a09-dry-run` no longer accepts revision 2.
K7 (M5) Fix the vacuous provenance test (assert the specific code with a valid selection); add tests for
   `a09_scale_export_invalid`, `a09_scale_export_unknown_model`, `a09_input_pin_missing`, front lineage/primary
   mismatch, appearance ledger mismatch, ABO with `approved_nominal`, SAM with `source_model_extent`, ABO with
   `id ≠ item_id`.
K8 (L1) Equivalent products are a B-side hash-pinned input (`CV2-05a6-sam-equivalents.json`, `--equivalents` +
   `--equivalents-sha256`), not a field added to A's strict record schema; document that an equivalent suppresses
   "gross" for all references of that record.
K9 (L2) Orchestrator runs `parseA09Final` read-only against the real final-v1 before closing (inspector bundle).
K10 (L4–L6) Reuse `FIXTURE_GENERATOR`; photoProvenance https only; share `canonicalLeaves`; CLI tests use a temp dir
   from `os.tmpdir()`/mkdtemp.
K11 (L7) Runbook update (a09-descriptors / a09-dry-run commands, mounts for the four A roots) — implementer adds it.

## Security re-verification (2026-10-27): code SAFE (S1–S9 verified); runbook §6 fixes

RB1 Step 1 repeats §4's bundle/image checks (`INSPECT_IMAGE`, `INSPECT_BUNDLE_NAME`, bundle sha256 =
    `INSPECT_EXPECTED_SHA256`, `command -v timeout`); record the new bundle digest + commit as in §3.
RB2 Step 3 spells out the full hardened `docker run` for `a09-dry-run` (fresh `mkdir -m 700` output as the only
    writable mount, same flags, read-only `--mount …,readonly` for control inputs/facts/selection files, `timeout`,
    log to `$A09_OUT`).
RB3 Mount the narrowest directory equal to A's declared root per alias; the symlink/hardlink `find` covers exactly the
    mounted sources; confirm no credentials (e.g. fal env) under them.
RB4 Check each pin variable separately with `{64}`; `readonly` (not `:ro`) in `--mount`; run blocks inside the
    `catalog-inspect` tmux session. Later: tighten `RecordSchema.sourcePhotos[].sourceUrl` to http/https.
