# A-03 independent review and actual pilot

2026-10-23. Architect approved the renderer plus meshopt-only evidence decoder amendment.
Pin and resource boundaries are in A-03-final-glb-visual-evidence.md.

Independent Code Reviewer final GO applies to exact tools:

- decode-evidence.mjs `db7e2ca435015ad4a77ef381766ef6784c5056b1f5525ae85086e5ba2f6364c0`
- render-evidence.py `288acb046a6c7f4587d8ad2d5c520196f1e73309aa2d2fb867b1c05146e9a10e`

Reviewer independently passed10decoder/bridge tests and renderer AST parse. Final renderer
re-review covered built-in addon enable without preference persistence, conditional old logger
flush and retained shader/image evidence. Earlier GO with a different renderer hash was not
used to launch a pilot. Root passed all41Node+11Python tests. Local Blender5.2.2 startup crash
was disclosed, not treated as pinned-runtime rendering evidence.

## Actual pinned-runtime pilot

Root wrapper `/private/tmp/keyif-a03-run-pilot.py` completed all3 in fresh
`~/catalog-assets/a03-20261023/{decode-pilot-v1,render-pilot-v1}`. Worker image/module pin
unchanged from A01. Blender image digest
`sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`, version4.2.3.
Network none, root/source mounts read-only, one candidate/container,2CPU/2GiB/128pids,
180s deadline with named-container stop. No source mutation, catalogue export or live writes.

| Final candidate | Decoding path | Exact imported triangles | Views |
|---|---|---:|---:|
| abo-B00BBDF500 | meshopt bridge; WebP and quantization retained |8426|3|
| fixture-door-flat-oak-900x2100 | direct finalGLB |2616|3|
| washer-front-white | direct A01-validated A02 uniform-fit finalGLB |3868|3|

All3terminal receipts published. Source/output view SHA checks passed. No import_ready or
visual_pass flag was automatically set. Root downloaded only these public outputs to
`/private/tmp/keyif-a03-qa`, inspected all9 actual views in pilot-sheet.jpg: full objects framed,
front/right/rear surfaces visible, textures/material appearance retained and no clipping seen.
This validates the evidence pipeline, not full source provenance/placement or all candidate assets.

## Bounded continuation

After root's actual pilot review, wrapper `/private/tmp/keyif-a03-run-cohort.py` launched the
explicit remaining263models, max2 concurrent, same pins/deadlines. Three pilot receipts are reused
only after tool/source/view hashes verify. Selected cohort266 replaces photo-shortfall white shelf
with inspected same-family natural-oak candidate; colour variant change remains explicit.
New paths `cohort-inputs-v1`, `decode-cohort-v1`, `render-cohort-v1`. Do not repeat this run;
check named containers, logs, receipts and SUMMARY.json. Unified exec session7409 tracks the run.
Every output remains evidence_only/import_ready=false pending human finalGLB review and gates.
