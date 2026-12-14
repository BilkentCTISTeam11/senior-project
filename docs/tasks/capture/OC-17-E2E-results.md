# OC-17 P8: end-to-end results on the test stack (2026-12-14)

- **Stack:** API `http://127.0.0.1:3300/api/v1`, running from the main checkout at `4f4b61c14` under nest watch. The worker
  (tsx watch) was started at 17:12:43 UTC, after the OC-22 worker files changed at 17:10:12. DB `oc_test_1205`, read only.
- **Account:** the test vendor `01a24751-d1b0-767c-a6d1-34e03fbe5a21`, allow-listed for `PHOTO_MODEL_VENDOR_IDS` and
  `PHOTO_MODEL_DETAILED_VENDOR_IDS`.
- **Photos:** the 11 spike photos of the 640×640×630 mm sehpa, with slots
  `FRONT,DIAGONAL_RIGHT,SIDE,SIDE,BACK,BACK,BACK,SIDE,DIAGONAL_LEFT,CLOSEUP,CLOSEUP`.
- **Products:** four new ones, all with category `d2c5f76a…`, price 1500 and size 0.64/0.64/0.63 m FLOOR. The owner's
  "oc-test sehpa" and "oc-test sehpa 2" were not touched.
  - A `01a27641-f780-7465-94ad-682a6784b9ad` (FAST)
  - B `01a27641-f7ae-714a-a03b-b3f42ed56a9d` (DETAILED, revisions, accept)
  - C `01a2764b-671b-77bf-8187-fda36c5de64f` (cancel after the first paid call)
  - D `01a2764b-6741-7565-963d-f79946b8ecf8` (cancel before any paid call)
- **Versions:** A v1 `65afac26-7eca-4b40-aa5b-7588bb4d865f`; B v1 `869e1bb7-273f-4080-a1e5-8cd91f35fbe5`, v2
  `71fd0acb-bb8c-4325-940f-aa8ef645f70c`, v3 `65c69012-2e55-422f-a09b-e45451590ef8`.
- **Evidence:** raw request and response files, DB polls and report dumps are in the session scratchpad
  `/tmp/claude-1000/-home-ulas-work-object-capture/28d1d786-6670-4b75-85df-80e0e7489471/scratchpad/e2e/`, which is
  ephemeral (a reboot or cleanup clears it).
  Charge and refund lines come from `oc-test/logs/api.log`, read as byte-offset deltas taken before each action.

## Runs

| Run | Product | Engine | Started (UTC) | READY or end | Wall time | Spend (ai_calls) |
|---|---|---|---|---|---|---|
| `dbea644b-5baa-422b-af25-6b9fc0ddb105` | A | FAST | 20:32:57 | 20:35:06 READY | ≈2 min 09 s | 0.2099 USD (1 call) |
| `682e2dad-15d5-4c6d-839f-a2c3bb959405` | B | DETAILED | 20:33:01 | 20:41:38 READY (v1) | ≈8 min 37 s | 0.7582 USD (18 calls, incl. classifier) |
| ″ revision 1 (round `59237da4…`) | B | DETAILED | 20:42:50 | 20:43:47 READY (v2) | 57 s | 0.0938 USD (2 calls) |
| ″ revision 2 (round `ebc50d1e…`) | B | DETAILED | 20:44:02 | 20:45:25 READY (v3) | 83 s | 0.0720 USD (3 calls) |
| `0b0b35b8-3ef1-4177-b395-0fa9462dc2e0` | C | DETAILED | 20:43:23.740 | 20:43:38.647 cancelled at CLASSIFY, round_calls=1 | ≈15 s (cancel ≈80 ms after round_calls became 1) | 0.0009 USD (classifier) |
| `b51febba-5bf0-49f9-a3d3-8a2d446bfb0c` | D | DETAILED | 20:43:07.806 | 20:43:07.836 cancelled at PREPARE | 30 ms | 0 (no rows) |

**Total spend:** 1.1348 USD over 25 `ai_calls` rows (sum by `operation_id` `pm-<runId>` of the four runs). The budget was
2–3 USD, with a hard stop at 3.5. Re-checked after everything settled (20:48+): every `ai_calls` row since 20:30, with no
operation filter, belongs to these runs. The accept and the case 9 upload and its refinement made no AI call.

## Cases

| # | Case | Result | Evidence |
|---|---|---|---|
| 1 | View: engines for the allow-listed vendor | **PASS** | `GET …/A/photo-model` returned 200 with `{"run":null,"engines":["DETAILED","FAST"],"roundsLeft":6,"canStart":true,…}`. |
| 2 | FAST run on A | **PASS** | `POST …/A/photo-model {"engine":"FAST"}` returned 201 with run `dbea644b`, engine FAST and hint null. The run reached READY with v1 (FAST, origin FIRST, band NEEDS_WORK), 6 renders and a `glbPath`. The front render returned 200 `image/png` (511 257 B) and the GLB returned 200 `model/gltf-binary` (13 800 B). Log: `would charge … 10 credits (photo_model_fast, pm-dbea644b…-5604143a…)`. |
| 3 | DETAILED run on B with hint "Tabla ceviz; ayaklar şampanya altını #CDB696" | **PASS** | The start returned 201 and echoed `run.hint` verbatim. The run reached READY with v1 DETAILED, band GOOD and 6 renders. Checks: SIZE_MEASURED OK, WATERTIGHT OK, TRIANGLE_BUDGET OK, GLB_VALIDATION OK, SIZE_UNCHECKED NOT_CHECKED. Details below the table. |
| 4 | Revision 1 on B (free) | **PASS** | `POST corrections {"layer":"PARTS","points":[{"text":"Tabla biraz daha ince olsun, yaklaşık 12 mm; ayakların rengi biraz daha açık şampanya olsun."}]}` returned 201. **No "would charge" line** between this request and the next action: the free round is not charged. v2 has origin CORRECTION, parent v1 and band GOOD. `build_report.revision` is `{baseN:1, drift:{added:[],removed:[],changed:[],differing:0,limit:4}, changed:[top,apron,shaft], unnamedDrift:false}`. `thickness`: top **12 mm** (ray), as asked. See finding F2 for the colour half. |
| 5 | Revision 2 on B (5 credits) | **PASS** | `POST corrections {"text":"Tablanın altındaki dalgalı etek biraz daha yüksek olsun, yaklaşık 70 mm."}` returned 201. Log: `would charge vendor … 5 credits (photo_model_revision, pm-682e2dad…-ebc50d1e…)`. v3 has origin CORRECTION, base v2 and band GOOD. Drift: `changed:[apron], differing:1, unnamedDrift:false`. The apron is **70 mm** (bbox) and the top stays 12 mm. Spend was 0.072 USD. |
| 6 | Refusals | **PASS** | answers → 409 `PHOTO_MODEL_ENGINE_NO_ANSWERS`. Append of a new photo → 409 `PHOTO_MODEL_ENGINE_NO_APPEND`, but see finding F1. A correction with a photo mark → 400 `CORRECTION_DETAILED_TEXT_ONLY`. A SURFACE-layer correction → 400 `CORRECTION_DETAILED_TEXT_ONLY`. A 336-character sentence → 400 `TEXT_INVALID` (`point:1`). Start `{"engine":"ULTRA"}` → 400 `PHOTO_MODEL_START_INVALID` (`field: engine`). A 201-character hint → 400 `PHOTO_MODEL_START_INVALID` (`field: hint`). None of these refusals wrote a charge line. |
| 7a | Cancel C after the agent's first paid call | **PASS** | The DB was polled every 0.5 s. At 20:43:38.608 the run was `RUNNING / CLASSIFY / round_calls=1`, and the cancel at 20:43:38.69 returned 200 (CANCELLED, CANCELLED_BY_VENDOR). Log: only `would charge … 20 credits (photo_model_detailed, pm-0b0b35b8…)`, **no refund line**. The classifier call that was in flight finished and was recorded (capture-precheck, 0.0009 USD). |
| 7b | Cancel D before any paid call | **PASS** | Start (201, PREPARING) and cancel (200, CANCELLED_BY_VENDOR) ran back to back. Log: `would charge … 20 credits (… pm-b51febba…-0e13715b…)`, then `would refund vendor … the charge pm-b51febba…-0e13715b…`. There are 0 `ai_calls` rows for the run. |
| 8 | Accept B's newest version (v3 `65c69012…`) | **PASS** | `accept {}` → 409 `PHOTO_MODEL_ACCEPT_INCOMPLETE` with `unticked:["size"]`. `accept {"comparedLayers":{"size":true}}` → 200 with run ACCEPTED, inReview true, canCancel false, and v3 `accepted:true`. Details below the table. |
| 8b | Admin approval | **NOT RUN** | No admin account exists on the test stack. |
| 9 | Scan off | **PASS** | Three phone-scan uploads were refused with 403 `OBJECT_CAPTURE_SCAN_OFF`: a bare `POST …/A/capture-evidence`, `assets/upload` with a `captureFacts` field, and `assets/upload` of `model.usdz` (`model/vnd.usdz+zip`) with a native `CFNetwork` user agent and no Origin. A ready model upload from a browser-like client (`Origin: http://127.0.0.1:5473`, a `Mozilla/` user agent, A's v1 GLB of 13 800 B, fetched through `GET …/versions/:id/glb`) → **202**, asset `01a27647…` TIER3_VENDOR_SCAN reached ADMIN_REVIEW in 3 s. See finding F3. |
| 10 | Web panel, through the API views it reads | **PASS** (API level) | On all four products `engines` is `["DETAILED","FAST"]`. A: run.engine FAST, hint null, v1 with glb and 6 renders. B: run.engine DETAILED, the hint verbatim, status ACCEPTED, v1–v3 each with glbPath and 6 renders. C and D: DETAILED, CANCELLED, reason CANCELLED_BY_VENDOR, no versions. The UI itself was not driven, since it is an SPA; it is covered by unit tests. |

**Case 3 details (B v1)** (`build_report` and the work snapshot):

- **Tier:** classifier tier **MODERATE**, features `curved_profile`, `tapered_or_flared`.
- **Gates summary:** zooms 13 over 5 photos; refusals measure 1, evidence 1; nothing bypassed; 3 builds, all passed.
- **Taper rows:** top, apron, shaft and base, all `ok` within tolerance.
- **Apron:** symmetry ok (worst 0 mm). The table has an 18-point scallop profile, mirrored.
- **Pinned colour:** `pinned [{hex:#CDB696, parts:[base,shaft], applied:true, material:champagne}]`, source `hint`.
- **Swatch:** 1 swatch `APPLIED` for walnut (ΔE 7.92, glare 0, 640 px texture, repeat 160 mm), clearcoat on walnut.
- **Render look=detailed:** the worker passes `look=detailed` for a version whose engine is DETAILED
  (`photo-model-render.ts:65`). v1's engine is DETAILED, and the worker was started on that code. The arguments are not logged, but the
  renders show it: B's front render has a light, soft-graded floor and no hard shadow, while FAST A's front render has a
  grey floor with a hard diagonal shadow (the FAST look).
- **Front render:** looked at by eye; the walnut top and the champagne pedestal show, with no black faces.
- **Charge:** log `would charge … 20 credits (photo_model_detailed, pm-682e2dad…-87a18d05…)`.

**Case 8 details (accept on B):**

- **Version row:** `photo_model_versions.n=3` has `accepted_at` set and `asset_id 01a2764e-5330-7328-b27f-6ad18b730c1e`.
  Its `acceptance` is `{fails:[], comparedLayers:["size"], acceptedById:…}`.
- **Asset:** `assets_3d 01a2764e…` has tier **TIER3_PHOTO_MODEL**, status **ADMIN_REVIEW**, format GLB and is_current false.
  Worker log: `asset passed validation, waiting for admin review` (858 triangles, 69 308 B, 627 ms), then USDZ and mobile
  derivatives. No refinement child was made for it.
- **Accept row:** `photo_model_accepts` has a row for it, ENQUEUED.
- **Run:** `photo_model_runs.status` is ACCEPTED.
- **After the accept:** a correction and a cancel both answer 409 `PHOTO_MODEL_IN_REVIEW`.

## Findings

- **F1 (minor, order of refusals).** Appending a photo that is already in the set to a DETAILED run's set answers
  409 `PHOTO_DUPLICATE` (`details.frame 0`) instead of `PHOTO_MODEL_ENGINE_NO_APPEND`. The duplicate check in
  `product-photo-set.service.ts` runs before the engine guard. Nothing is stored, and the set stays at 11 photos.
  Reproduction:
  ```
  POST /vendor/products/<DETAILED run's product>/photo-set/photos
    multipart: slots=CLOSEUP, photos=<a photo already in the set>
  ```
  A new photo gives the expected `PHOTO_MODEL_ENGINE_NO_APPEND`. The vendor is told "duplicate" and not "photos cannot be
  added to a detailed model".
- **F2 (owner decision, not a crash).** A revision that asks for a different colour on a part pinned by the hint is applied
  only in part, and nothing tells the vendor. Revision 1 asked for a 12 mm top and a lighter champagne on the legs. The top
  became 12 mm.

  The colour stayed the same, for two reasons:
  - The agent never tried it: v2's `script` still has
    `mat("champagne",color=(0.804,0.714,0.588),metallic=1,roughness=0.35)`, identical to v1's (the diff is only the top
    and apron z values).
  - The finish would override any attempt anyway: `agent-finish.ts` sets pinned colours "before anything else", and v2's
    `pinned` is again `#CDB696 applied:true`.

  Reproduction:
  1. Start DETAILED with a hint that has a hex colour.
  2. Send a one-sentence correction that asks for a different shade of that part.
  3. Diff `photo_model_versions.script` and `build_report.pinned` of v1 and v2.

  Decide whether the hint's pin should keep winning over a later revision sentence, and if so whether the vendor should be
  told.
- **F3 (outside OC-17, noise).** A ready-model web upload started an OC-11 scan refinement (`CAPTURE_REFINE=on`, T3 tier).
  The child asset `349bd4aa…` (TIER3_VENDOR_SCAN, v2, repair source `01a27647…`) sat in **CONVERTING for ≈8.5 minutes**,
  waiting for capture evidence. That evidence can never come while the scan is off. Refine run `b34c1529…` then ended DONE
  with `EVIDENCE_MISSING`, and the child became REJECTED with "The scan was not changed by the refinement". It made no AI
  call and spent nothing. The product's version list now shows an extra rejected version. Reproduction: case 9's browser
  upload with `CAPTURE_REFINE=on`.
- **Classifier logging, no defect.** The classifier's call is recorded under feature `capture-precheck`, not as a separate
  precheck. A FAST run makes no classifier call.

## Not run

- Admin approval of the accepted model (no admin account).
- The spec's lease-loss injection (killing the API watcher during AGENT). It touches a shared running service and was not in
  the case list.
- The console and armchair-like products.
- The phone path (FAST and DETAILED from the app) and interactive web UI clicks.
