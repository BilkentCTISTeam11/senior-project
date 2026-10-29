# CV2-05f architect review (independent)

Reviewed: `docs/tasks/catalog/CV2-05f-bulk-abo-pipeline.md` at base `5795212`. Date 2026-10-27. Reviewer did not write the spec.
Only this file was written. No existing file was edited, nothing committed, `apps/api` untouched, A's tree read only.

**Verdict: APPROVE WITH CLARIFICATIONS.** The architecture is sound: reuse A's pinned tools, replace only the human gates by numeric
ones, keep the strict 267 profile, two-run gate, post-run owner sample. It is not dispatchable as written. F1 to F9 must be folded into
the spec before 05f1/05f1b are dispatched (they change scope and acceptance criteria); F10 to F19 can be folded in the same edit or
before 05f2. None of the findings requires a different architecture.

Severity: **High** = would make a part fail, silently weaken the strict gate, or make the run produce a misleading result;
**Medium** = wrong or unmeasurable claim, or avoidable risk; **Low** = accuracy/clarity.

## 0. What was checked and found correct

| item | result |
|---|---|
| `abo-mapped.json` 7,515 ids; `abo-families.json` 4,779 families; family key always starts with the slug (0 mismatches, so a family never crosses categories) | confirmed |
| E = 212 (selection-r3 ABO) + 4 non-selected ABO of final-v1 (`B0754KHKCX`, `B07WBYQQ8F`, `B07B4Z9BS4`, `B0857JPHNF`) = 216; 212 is a subset of the 7,515; `seed-curated-abo` (215) minus r3 = exactly those 4, r3 minus curated = `B0754K96NT` | confirmed; 7,515 - 216 = **7,299** |
| 212 seeded families; 720 candidate siblings of seeded families; 14 `perde` candidates (role `opening`) | confirmed |
| new families (non-perde, no seeded model) = 4,559; top counts kanepe 404, sandalye 354, koltuk 337, tablo 335, sehpa 327, hali 272, puf 266, tabure 221 | confirmed (these are family counts) |
| 6 models with largest `ext` > 4 m or < 3 cm | confirmed |
| binomial one-sided 95% upper bounds for n=160: 0 -> 1.85%, 1 -> 2.93%, 2 -> 3.88%, 3 -> 4.77% | confirmed (spec rounds correctly) |
| all 46 ABO slugs are in `category-roles.json`; only `perde` is non-`object` | confirmed |
| `A09RecordSchema` allows `visual.state: 'not_checked'`, `status` accepted/quarantined/rejected, nullable `primary`/`mobile`; per-record lists are capped at 10,000 per record (not per bundle), so 7,299 records do not hit `MAX_ITEMS` | confirmed |
| `prepare.mjs`: `mkdir(out)` non-recursive, `results.jsonl` written once at the end, `--concurrency 1..4`, no network when `source_path` is given | confirmed; so the "not resumable in place" statement is right (note `--previous --failures-only` exists, see F2) |
| `run-a04-pilot.py` `COHORT_MAX = 300`, `EXTRA_TREES`; `normalize-origin.mjs` `contractReason` | confirmed, but see F5: `contractReason` is stricter than the spec says |
| container flags of `container_argv` in `run-cv2-05a7.py` (network none, ipc none, read-only, cap-drop ALL, no-new-privileges, pids, tmpfs, `HOME=/tmp`, env check, no `--privileged`/`docker.sock`, uid != 0, per-container tool-list re-hash and input re-hash) | confirmed as described |
| ABO README (fetched read-only by this review) says CC BY 4.0, credit "Amazon.com" for data, images and 3D models, "indicate if changes were made", dataset-construction credit to six named contributors | confirmed (relevant to F12, F3) |

## 1. Findings

### F1. The strict gate, not only the adapter, blocks every bulk record; the spec's 05f1b scope omits `gate.ts` (High, point 4)

Evidence: `gate.ts` lines ~220-228 fail `appearance_attestation_missing` unless `modelProvenance.appearance` is bound to
`receipts.visualLedger`; lines ~303-311 fail `front_attestation_missing` unless `asset.front` is bound to `receipts.frontView` and `receipts.a04`.
A bulk record has no visual ledger and no render receipt. Changing only `A09_FLAG_DISPOSITION` in `a09-adapter.ts` (the spec's 05f1b list) leaves
every bulk record blocked by the gate. The first implementer will therefore be pushed to loosen those two rules for everyone, which is the exact weakening the task forbids.
Also the adapter would put a numeric screen receipt into `receipts.frontView`, so the report and import provenance would say "front view verified".

Fix (add to 05f1b scope and acceptance):
1. `evaluateGate(..., { profile })`, `profile: 'strict' | 'bulk-abo-1'`, default `'strict'`, no env or CLI default change. The profile is a property of the **additions bundle** (pinned in `BULK_REVIEWED_PINS` plus a bundle-level INPUTS entry of kind `bulk_profile`), never of the record, and is applied only to records whose id is in the additions bundle. Base-bundle records (the 267) are always evaluated strict, in the same run.
2. In bulk: `appearance_attestation_missing` is replaced by "appearance attestation must be absent and information `numeric_gate_only` must be present"; `front_attestation_missing` requires `asset.front` bound to a new artifact kind `front_screen_receipt` (not `render_receipt`) with `basis: 'numeric_front_screen_v1'`. A bulk record carrying a visual ledger or render receipt is an error (`profile_evidence_mixed`), so strict and bulk evidence cannot be confused.
3. Provenance text: bulk `modelProvenance.appearance` stays absent; the import provenance (05b/05f3) records `frontBasis` and `appearanceBasis: 'not_reviewed'` per product. The gate's `evidencePolicy.attested` list gets a profile-specific variant ("front: numeric screen, not viewed; appearance: not reviewed").
4. Tests: `manifest.test.ts`, `a09.test.ts`, `r3-freeze.test.ts` untouched and green; new: strict gate rejects a bulk-shaped record (`appearance_attestation_missing`, `source_flag_unknown` for `numeric_gate_only`); bulk gate rejects a strict-shaped record in the additions bundle; a mixed run (267 strict + N bulk) keeps the 267 byte-identical in `report.records`; unknown profile string fails closed.

### F2. Container watchdog and output cap contradict the shard design (High, points 2 and 6)

Evidence: `container_argv` returns a 180 s watchdog (900 s only for Blender) and `run_container` caps stdout/stderr at 1 MiB (`MAX_CONTAINER_OUTPUT`). The spec runs `prepare.mjs` (S1, S4) once per **shard of up to 250 items** with the same container flags
(§3.2, §3.3). S1 at ~2 s/item and S4 at 10-40 s/item cannot finish 250 items in 180 s at any concurrency; `prepare.mjs` itself also has 180 s per child. 05a7 only ran 15 items.

Fix: pick one and state it.
- (Recommended) per-stage watchdog = `max(180, 60 s x ceil(items / concurrency))`, computed by the runner, asserted in the argv test, printed in the pilot report; and `container_output_limit` raised to a stated figure or `prepare.mjs` output directed to a file in the writable shard directory. Shard size stays 250 for S1/S4; S3 (one container per item) keeps 180 s.
- Or shrink S1/S4 shards to 25 items (about 300 containers); costs container start-up time, gains the 180 s bound.
Add to 05f1 acceptance: a test that the computed timeout for a 250-item shard is not 180 and that the kill path (`docker stop --time 5` then kill) still runs. State that `prepare.mjs --previous --failures-only` is deliberately not used and why (a failed shard is archived whole as `*-failed-attempt-N`; the cost is at most one shard, about 2-4 h).

### F3. The numeric front screen is not calibrated for 40 of 46 categories, its "STOP if README contradicts" check is vacuous, and the 95/90 bar does not test what matters (High, point 3)

Facts (computed from `abo-mapped.json` and `selection-r3.json`):
- The reference set is the 212 seeded ABO models spread over 46 categories. Only **6 categories have n >= 8** (hali 9, kanepe 9, tablo 9, sehpa 8, sandalye 8, yatak 8; 51 models). Those six cover 3,199 of 7,289 candidates (44%). The other **39 categories, 4,090 candidates (56%)** are "uncalibrated" by the spec's own n >= 8 rule, including koltuk (530 candidates, 6 references), puf (460/6), tabure (337/3), moduler-kanepe (253/6), masa-lambasi (255/6). The spec lists "ranza, yazi-tahtasi, ..." as examples and says the exact list is printed; the real list is most of the table.
- Rule: uncalibrated and asymmetric -> `front_uncalibrated` -> quarantine. Furniture is mostly asymmetric in z, so the quarantine could remove a large part of 4,090 models, and the R4 yield estimate (4,500-5,500 admitted families) is then unsupported. This is a throughput decision made by an arithmetic accident of n.
- The ABO README, fetched by this review, contains **no orientation statement** (only licence, credit and "glTF 2.0"). The spec's 05f1 rule "read the README, quote it, STOP if it contradicts +Z" can never fire; front +Z rests only on A's 0 flips in about 216 reviewed models. That gives a 95% upper bound on the flip rate of about 1.4% (0/216), not "no flips".
- The mirrored-copy test is an identity: a 180 degree turn about Y maps `c` to `-c` exactly, and the rule "opposite sign and |c| > 0.05" flags it iff the reference model has |c| > 0.05. So "recall >= 90%" measures the fraction of reference models that are informative, not the screen's ability to find a real flip; no real flipped model exists to test with. The LOO 95% bar with `median +/- 3 x IQR` from n = 8 is also nearly automatic (about 4 sigma window).
- With a flip prior at or below about 1.4% and a 5% allowed false-quarantine rate, most quarantined items would be good products (at least 3:1).
- The biggest classes where front matters visually and geometry says little: tablo (599) and hali (807) (a flipped canvas shows its stretcher back; area-weighted z-centroid hardly separates the faces). They are classified "symmetric" and pass unchecked.

Fix (replace §2.3 steps 3-4):
1. Use the candidate pool itself for the sign convention: per category, compute the signed `c` over all candidates plus references; the convention is the **consensus sign** where >= 85% of a category's models with |c| >= 0.05 agree and the reference models (any n >= 3) agree with it. Flag only models whose sign opposes a consensus category **and** |c| >= 0.05 **and** whose family siblings (if any) do not share that sign. Categories without consensus (or with n < 3 references and no consensus) get no front verdict: admit with information `front_unscreened`, not quarantine.
2. Flagged items (`front_suspect_flipped`) go to a **review list**: they are quarantined only if the list has <= 150 members; the same list is shown to the owner as a separate "flag sheet" (about 10 minutes) rather than silently dropped. Everything else is `front_screened` or `front_unscreened`, counted per category in the report, so the owner sees how much of the catalogue the front check actually covered.
3. Replace the acceptance bar by testable statements: (a) the table of categories with verdict coverage, (b) the shuffled-sign control: flip the sign of `c` for a random 10% of models in consensus categories and require >= 90% of those to be flagged (this tests the rule on a population of known positives, whatever the sample sizes; state it is a rule test, not evidence of real flips), (c) on the 212 references the flag rate must be <= 5%, with the actual number and a Wilson interval printed, (d) report the share of candidates for which the front is decidable.
4. Drop the README STOP (nothing to read). Replace it by: "no documented orientation; evidence is A's 0/216 and the owner sheet"; the owner sheet must include >= 30 `tablo` and >= 20 `hali` cards where the front is judged from the photo side (the geometry screen cannot).
5. Run the calibration (reference-only features) and commit `cv2-05f-policy.json` **before** the 100-item pilot P, since P looks at candidate screen results (see F9).

### F4. The sample decision rule will almost surely fire on category errors; the spec's own evidence says category defects are about 15% (High, points 7 and 10)

Evidence: A's audit found 32 explicit category corrections in 214 curated first photos (15%). In `A-09-final-v1`, 31 of 216 ABO records have `b_mapped_category_difference` and 10 have `category_review_vs_sparse_metadata_conflict`; 6 `mount_policy_conflict`. The curated set was one representative per family chosen with at least two photos, so the bulk tail is unlikely to be cleaner. At 15%, a 160-card sample contains about 24 category defects; P(>= 2 in one class) is 1.000. Even 1% defect rate in any single class gives P(>= 2 of 160) = 0.48 (false hold), 0.5% gives 0.19. The rule is also applied "per class", seven classes, so the family-wise false-hold rate is higher still. The stratification (min 3 per category over 45 categories, remainder proportional) means the 160 is not a simple random sample; the binomial bounds in §5 hold only for the weighted rate, and per category n_c = 3 gives no useful bound (P(>= 2 of 3 at 15%) = 6% per category, so the "2 in one category" clause adds noise). The `pt` screen is weak: there are 46 distinct `pt` values; `HOME_FURNITURE_AND_DECOR` alone maps to 19 slugs; CHAIR to 6, TABLE to 7, so "pt never seen with that slug in the 212 references and seen with another slug" rarely fires with 4.6 references per slug; and `slug` was derived from `pt` plus title keywords, so it is partly circular. Expected effect: close to zero detections.

Fix:
1. Split classes before the run. **Blocking** (publication hold): `front`, `broken`, `scale`, `brand`. **Soft** (reported, reversible by editing the category): `category`, `photo`, `other`. State the expected soft rate (about 10-15%, from A's evidence) in the spec and decide now what is acceptable.
2. Replace "2 defects in a class" with exact-binomial rules on the typical sheet (random part only, edge panel excluded): blocking classes hold at **>= 3 defects of one class** (accept <= 2, upper bound 3.9%; false-hold 22% at a true 1% rate, 86% at 3%; compute these with the same formula and print them in the spec); soft classes hold only if >= 25 (about 15% + noise: set from the accepted rate) or a single category has >= 3 of its own >= 4 cards in the class. Optional: add a second draw of 100 only for the classes at the threshold, rather than tuning and redrawing everything.
3. Category screen worth having: per-family consistency against `title keywords` is not available in numbers here, so use a numeric screen with real power: `ext`-based (largest/aspect ratio vs the category's candidate distribution, already in `scale_outlier`), plus the **mount/geometry plausibility** per category (e.g. a `sehpa` candidate taller than 1.1 m, a `kirlent` thicker than 0.35 m). State its expected recall as unknown and remove the `category_pt_conflict` claim of effect; keep it only as a cheap information flag.
4. Present the soft-class estimate to the owner as a number ("about N of M products may sit in a wrong category; fix path = category edit") in Q2 rather than as a hold trigger.
5. Time per card: 6 questions x 200 cards in 35 minutes is optimistic. Plan 60-90 minutes, or default each card to "ok" and let the owner tap only defects and the class.

### F5. A-04's `contractReason` requires `approved: true` human evidence; the spec silently mints it, and S2 screens contradict the R13 "policy-independent S1 to S4" claim (High, points 2 and 3)

Evidence: `normalize-origin.mjs` line ~274: every contract row needs `placement_evidence` and `front_evidence` with `approved === true`, `source_sha256 === input_sha256`, a non-empty `reviewer`, a valid `view_receipt_sha256` and `rationale`, `front_basis === '+Z'`, anchor equality, and for SURFACE a `support_parent_reference`. The spec's 05f1 acceptance (c) "`contractReason` returns null for every generated row" therefore forces the builder to write `approved: true` plus reviewer text and a view-receipt hash for rows nobody looked at. 05a7 did this only for owner-decided G1/G2 items. Unspecified here, an implementer will choose the values.
Separately, R13 says S1 to S4 are policy-independent, but §2.2/§2.3 put the front, scale and mount screens in S2 before S3/S4; a policy change then changes which items enter S3, and S3 outputs are exclusive per shard (`shards-v1.json` is pinned).

Fix:
1. Specify the synthetic evidence exactly: `approved: true` is allowed only with `reviewer: 'numeric-gate:cv2-05f-policy-<policySha256 prefix>'`, `view_receipt_sha256` = sha256 of the front-screen receipt row for that id, `rationale` = fixed text naming the screen and thresholds. The builder test asserts the reviewer string pattern and that no row can carry a human-looking reviewer. The adapter (F1) must refuse these rows in the strict profile.
2. Make screens depend only on S1 facts and the role table, and apply them at **S5** (manifest builder) except hard rejects that need no policy (missing file, role, budget). S3/S4 then run for every S1-pass item; cost: some doomed items get processed (estimate from the pilot, likely 15-25%). Alternative if time is the issue: keep S2 screens, and define a policy change as producing a **delta shard** (`shards-v1d<N>.json`, pinned in INPUTS) for newly admitted ids only; newly failing ids need no rerun (their S3/S4 outputs stay on disk, unused). Pick one and rewrite R13 accordingly.
3. State that the same decision removes or keeps the "approved" evidence step in S2.

### F6. The mount rule as written quarantines whole categories (yatak-basligi) and the geometry screen is nearly vacuous (High, point 4/1)

Evidence: the spec derives the anchor from `defaultMount` and quarantines `mount_default_conflict` when it disagrees with A's table. A's table has `yatak-basligi` as FLOOR (everything not listed); the role table says mounts [wall, floor], default **wall** (after the owner's 2026-10-27 widening, `CV2-05a7d-role-widening.md`; A's four reviewed headboards were floor items, which is why they hit `mount_policy_conflict`). 224 candidates are `yatak-basligi`, so the rule quarantines about 3% of the pool by construction. Other multi-mount categories (`kirlent`, `bitki`, `kutu-sepet`, `ayakkabilik-portmanto`, `lavabo-dolabi`) agree with A. Default mounts over the 7,289 candidates: floor 5,756, wall 1,099, surface 318 (masa-lambasi 255, vazo-obje 63), ceiling 130. The depth screen `<= max(0.6 m, 0.5 x height)` passes any item taller than 1.2 m and any shallow floor object; it would not have caught `abo-B07K7NYB8K` either (the spec admits it "only partially").

Fix:
1. Add an explicit, committed `bulk-mount-defaults.json` (category -> A-04 anchor -> mount) reviewed against A's table. For `yatak-basligi` choose and state one (recommended: floor, per A's four reviewed items and the widening decision) and say it is an owner-visible default on the sample sheet. `mount_default_conflict` then only fires on a genuinely new disagreement, with the expected count (zero after the table) asserted in the test.
2. Replace the depth screen by category-relative thresholds from the candidate distribution (like `scale_outlier`), and drop the claim that it catches the `B07K7NYB8K` class.
3. Add to the sample: >= 10 wall-default and >= 5 ceiling cards (`ayna`, `duvar-rafi`, `tablo`, `avize-sarkit`) to the typical sheet via the existing category minimum, and an explicit "mount looks right" question (card question 2 is scale only).

### F7. Run structure and selection revision 4 are under-specified; the "two-run" idea is sound but two points are ambiguous and one default is poor (High, point 5)

Soundness: `evaluateGate` computes `admitted` per record independently of selection (only `selection_mismatch` and `seedAdmissible` depend on it), and the adapter sets `selectedSeed` from B's selection. Run 1 with an empty selection (bundle records `selectedSeed: false`) yields per-record admission; a frozen r4 then drives run 2. Minimal enough; no cheaper path gives an import authority bound to a selection.

Required clarifications:
1. **Composition.** State whether r4 = r3's 267 plus the bulk representatives (base sha = r3, as the spec says) and whether runs 1 and 2 are over `final-v1 + supplement + additions` (7,584 records) or additions alone. If r4 contains the 267, run 2 must contain them too, and `seedAdmissible` couples bulk import to the seed's admission (acceptable and probably desired, but say so). Recommended: merged runs, r4 = r3 + reps; strict profile for the 267 (F1).
2. `mergeA09Additions`: the supplement merge's `input_pack` equality check has no analogue; say what replaces it (additions' INPUTS pin union with `conflicting_hash_pin`, additions' ids disjoint from base ids **and** from base families via `familyKey`, `candidatesSha256` and `policySha256` equal to `BULK_REVIEWED_PINS`, additions count equals the pinned `candidates` count 7,299). Test: collision on id, on family with a base seeded family, on a path pinned to two digests.
3. **Representative rule** `(admitted, distinct images desc, bytes ascending, id)` prefers the smallest model file, i.e. the least detailed. Replace by `(admitted, no front flag/information first, distinct images desc, triangles desc within limits, id)` and pin the rule text in r4.
4. `SelectionSchema` `policy.revision: 4` is acceptable; a lighter alternative (plain `records`, `revision` string, sha pin, derivation in a pinned side file) also works. Prefer the lighter one unless the r3-style `changes`/`expectedCounts` are used by a loader; fewer schema variants means a smaller review surface.
5. **Scale test (missing).** Add a 05f1b test or a local run on a synthetic 7,300-record bundle (generated, no real assets): parse + adapt + dry-run time and peak RSS, JSON output size. The adapter holds all records, `manifests.json` is about 136 MB at the spec's own 5.3 MB / 285 extrapolation, and the K9 bundle runs under Node; today only 285-record fixtures exist.

### F8. `nice`/`ionice` does not reach the containers; the box is shared with labellers (Medium, point 6)

`nice -n 10 ionice -c3 docker run ...` lowers the priority of the docker client only; the containerised processes are children of the container runtime. The spec's "everything runs under nice/ionice" (§3.2) is therefore not true for S1 to S7 and the box carries 4 concurrent 2-CPU containers.
Fix: use container flags (`--cpu-shares=128`, `--blkio-weight=10` if the cgroup supports it, keep `--cpus=2`), add them to the argv assertion test, and add a runner **load guard** between items: pause while 1-minute load > 70% of `nproc` or free disk < 80 GB, never start a container then; log the pause in `observations.jsonl`. Concurrency decision stays "start at 2". Keep the rule that the runner never touches `~/renoda-veri`.

### F9. Owner-pane choreography is about 150 manual blocks; the pilot precedes the calibration it depends on (Medium, points 6 and 8)

- "W: each block filled with the previous SUMMARY sha by the orchestrator" over about 30 shards x 5 stages is about 150 hand-pasted blocks in the owner's pane, each a place to paste the wrong sha. `--all-shards` is mentioned as a convenience.
  Fix: make the single driver the normal mode: `run-cv2-05f.py drive --through s4 --control control-v1/...` in the server `tmux`, which verifies the previous-SUMMARY chain itself from `STATE.json` (the pins in `control-v1/` are the only human-typed values). The orchestrator pastes at five barriers only: R1b counts, pilot, after S4, after B, after inspection.
- §3.6 puts the front screen in the pilot P; §6 05f2 places "calibration ... before the candidate run" but lists it after P. P shows candidate screen results before thresholds are pinned, contradicting §2.3 ("thresholds set before looking at candidate results").
  Fix: order R0, R1a, R1b, **calibration + commit of policy**, P, waves. Give P a go/no-go with numbers: pass-through yield of S1 to S4 within an agreed band (e.g. >= 70% of non-quarantined-by-policy), no OOM, container failure rate < 1%, projected wall time <= 3 days; otherwise stop and report.
- Pilot's "100 items, >= 1 per category" has 45 non-`perde` categories, and 10 deliberately risky ones; fine, but state that its outputs are discarded (not reused) so that it does not bias the sample frame.

### F10. Owner-dropped and failed families re-enter through siblings (Medium, point 1)

E removes the ids but not their families. `B07B4Z9BS4` (plafonyer, owner drop; family of 2) and `B0857JPHNF` (tabure, `BOUNDS_DRIFT`, dropped for `tabure` equivalence; family of 6) and `B07WBYQQ8F` (legacy failure, family of 4) have siblings in the candidate set; a sibling that passes the numbers becomes a representative and reintroduces what the owner dropped. (`B0754KHKCX` is in a seeded family, handled by `family_has_unseen_child`.)
Fix: S0 writes `excluded-families.json` for the families of every id in E that is **not** seeded; these candidates are quarantined `owner_drop_family` (reported, owner can release on the report), or at least listed on the sample sheet. Expected count small (about 10 models); assert it.

### F11. Small factual drifts to correct (Low, points 1, 2, 8)

- Spec §1.2: "6,571 models in 4,559 families, 3,405 one-model". Recomputed: **6,568** models (non-`perde`) in 4,559 families, **3,406** singletons; with the 14 `perde` candidates and the 720 siblings the candidate total is 7,299. Keep the literal as a tripwire but fix the numbers.
- Spec §2.4 says mobile failures are "not rare: 19 of 35 repaired primaries had no mobile". Those 35 are budget-failed items repaired by A, a biased sample. The base rate is A-06: 253 numeric, **251 with mobile** (99%). Use that, keep the per-reason count in the report.
- §3.5 sizes the sample renders at 150 items, §5 at 200 (160 + 40). Use 200 everywhere (about 8-17 h of CPU Blender at concurrency 2).
- §2.1 sentence "except thin-by-design categories (hali, tablo, kirlent, minimum dimension only; the screen applies to the largest dimension)" is self-contradictory; state which dimension is screened for which category.
- §3.1 says "I found no wall-clock"; state that R1a `nproc`, `free -g`, `df` and the pilot replace the estimates (already stated) and drop the 1-3 day envelope from the summary until then.

### F12. Licence and attribution at about 5,000 products (Medium, point 10)

The README requires credit to Amazon.com for data, images and 3D models, a link to the licence, and an indication of changes; the dataset-construction credit to the six named contributors applies to the archives/benchmark use. The spec copies the 212 records' licence text and defers display to 05g (a hard prerequisite, correct). At 5,000 products the risk is no longer per-record text but the display: (a) per-product credit line with licence link and change notice; (b) one global credits page with the dataset citation and contributors; (c) the record `changes` text for bulk is not the same (no manual brand-mark removal, no A-reviewed edits; A-04 translation, A-01 mobile derivation, texture re-encode only). Also `numeric_gate_only` must be visible in provenance (F1) so the credit view never says "reviewed".
Fix: add to 05f acceptance: bulk change notice text pinned in `cv2-05f-policy.json`; 05g covers a global credits page; 05f4 verifies a sample of 20 product pages show the credit and licence link, and the credits page lists the dataset credit.
Brand marks: AmazonBasics/Solimo-class marks stay in textures in 05f. The 212 already carry this property with owner acceptance, but the decision for ~5,000 more is a licence/brand decision the AGENTS file says to surface; keep Q2 (see F15) and add "brand" to the blocking classes (F4).

### F13. Image distinctness attrition is a structural, sha-only measure with an unlocated recovery source (Medium, point 10)

- 16% (43/267) is from the seed, which includes fixtures and SAM records with `image_set_pending`, not only ABO; the ABO-only base rate was not computed. Treat 1,000-1,200 as a guess and let the pilot measure it.
- The gate counts distinct **sha256** with short edge >= 800 px; `nearDuplicateImagesDetected: false`. Two crops/re-encodes of one photo pass. For a catalogue with no human check, add a perceptual-hash screen (dHash distance threshold, pinned) in S5 as information or as a block of the 2-image minimum; it costs seconds per item.
- The server location of the ABO image-id -> URL metadata is unknown, which blocks 05f5 and the quantification of attrition. Add a read-only R1a discovery step (`ls`/`find` under `~/seed-abo` only, no network) that reports whether original images or the metadata exist; no download.
- Family-level yield beats model-level yield because a family is admitted if any member passes. Say so; the estimate in R4 should be given per family with the S5 distribution of failures per reason, not as a single guess.

### F14. R2 object count, bytes and cost (Medium/Low, point 10)

Under the Q1 default only admitted representatives go to R2: about 4,500 x (primary + mobile + 2-4 images, 5-6 objects) = 22,000-27,000 objects, about 10-13 GB; Q1(b) would be about 7,000 x 5.5 = 38,000 objects and 18-19 GB. The spec quotes 25-35k objects and 15-19 GB for both. At the published $0.015 per GB-month, 10 GB free, about 2-9 GB billable gives $0.03-0.14 per month; Class A operations are far below the free million. Neither figure needs the owner (see F15). Operational points the spec leaves open: the upload plan must be sharded and idempotent (`If-None-Match: *`, HEAD verify) with a per-shard report, a global request-rate cap, and a documented **rollback** (delete by plan sha, only objects created by that plan; never touches the seed's 1,068 objects).
Fix: replace the ranges by formulae computed from the run-2 report (`objects = sum(1 + (mobile?1:0) + images)` per selected record) and print them at G-R1.

### F15. Owner questions: Q1 needed, Q2 reduce, Q3 and Q4 should not be asked (Medium, point 9)

- **Q1 (family handling)**: needed, it is a product/architecture decision that contradicts "hatta diger butun urunleri de al" (not all 7,500 appear). Default (a) is the more reversible option (merging 10 colours of one chair later is easy; splitting them later is not). Keep, and state the count that will not appear (about 2,700: 720 siblings of seeded families plus about 2,000 non-representative siblings of new families, plus quarantines).
- **Q2 (risk acceptance)**: keep, but ask only what is new: (i) leftover brand marks (licence/brand), (ii) the blocking/soft split and soft-class acceptance from F4 as a number. Default "yes" is a consent default, so the live steps must wait for the answer; local work may proceed. Remove the "systematic if >= 2" wording.
- **Q3 (sample before or after upload)**: do not ask. The owner already decided "numeric gates, a random sample goes on a contact sheet"; the safe default (before any R2/DB write) costs one wait and is reversible; state it as the plan and let the owner object.
- **Q4 (cost)**: do not ask. Live writes for the catalogue seed/import are approved (AGENTS, owner decisions 2026-10-27) and cost is cents (F14). Replace by an FYI line with the verified R2 figures at G-R1.
Net: two questions (Q1, Q2) instead of four.

### F16. Part split and acceptance criteria need tightening (Medium, point 8)

- 05f2 is one very large part (R0, R1, calibration, pilot, waves, builder, inspection, run 1, renders, scp). Split: **05f2a** discovery + select + calibration + pilot (STOP, architect reads pilot report); **05f2b** waves to S4 + builder + bundle (note: the name 05f2b is already used for "freeze and sheet", rename that one 05f2d); **05f2c** inspection + run 1 + counts; **05f2d** freeze r4 + run 2 + sample render + sheet + owner decisions. Each with its own review and no implied permission for the next.
- Shared contract between 05f1 (builder) and 05f1b (adapter) developed in parallel: first commit a golden fixture of 3 bulk records (one accepted, one quarantined with each new reason class, one with a flag) owned by 05f1b and consumed by both; otherwise the two implementations will drift on field names (`front_screen_receipt`, reason codes).
- Acceptance additions: (1) yield go/no-go after the pilot (F9); (2) synthetic 7,300 scale test (F7); (3) every reason code in the report exists in the tested vocabularies, no `unrecognisedReasons`; (4) counts reconcile admitted + quarantined = 7,299 (already there) **and** per-reason totals sum to the quarantined count; (5) sample draw reproducible from the bundle sha (already there); (6) a negative test that the strict run over final-v1 + supplement + selection-r3 still yields the 267 admitted with the unchanged report sha after the 05f1b changes (this is the real "does not weaken strict" proof: compare `report.json` bytes of the S run before and after, both built from the same pinned inputs).
- 05f1 test (c) "A-04 `contractReason` returns null" is correct but must be run against the pinned `normalize-origin.mjs` bytes (sha-checked), not a copy.

### F17. New runner vs reuse: justified, with one duplication risk (Low/Medium, point 2)

A's wrappers cannot be reused (cohort cap 300, hard-coded trees, hand-approved contracts, all-or-nothing `results.jsonl`, 285/267 universe in the manifest builder). A B-owned runner and builder is the right call, and the builder's use of A's helper bytes behind a sha pin plus an interface check is sound. The risk is copy-pasting `container_argv`/`run_container`/`bounded_execute` from `run-cv2-05a7.py` and letting the two diverge (the hardening is the part that must not diverge).
Fix: factor the container functions into `tools/catalog-cv2/cv2_container.py` loaded by both runners with a sha pin, or import `run-cv2-05a7.py` helpers by pinned bytes as the builder does with A's script; do not copy. The argv equality test (05f runner's argv equals 05a7's for the same inputs except `--name` prefix, timeout and the F8 flags) is the guard.
Optional (not required): process representatives first and siblings in a later wave. About 2,700 of 7,299 models are siblings that Q1(a) never imports; processing them costs about 35% of S3/S4/S5 time. Trade-off: wave 2 per family needed when a representative fails, versus siblings being ready for 05v. Acceptable either way; state the choice and the measured cost after the pilot.

### F18. Sample statistics: wording to add (Low, point 7)

The bound table is correct. Add: (a) bounds apply to the stratified weighted rate only if inverse-probability weights are used; for the decision rule treat the proportionally allocated part (n about 22 + the strata) separately, or draw the 160 as plain proportional random with a minimum-3 supplement excluded from the inference; (b) edge panel excluded from the rate (the spec says "separate" but the rule text does not); (c) a redrawn sample after tuning is a second test on the same product, so state that the second round uses a stricter threshold or report both; (d) the bounds say nothing about licence/brand/caption defects the sheet cannot show (already said).

### F19. Operational hygiene items (Low, point 6)

- R1b stages tools into `tools-reviewed-v1/` read-only and re-hashes before every container: keep; add the same for `cv2-05f-policy.json` and `candidates-v1.jsonl` (inputs hashed before and after every stage, already in the text for tools).
- Disk: the estimate (40-45 GB total) is consistent with 1.5 + 0.29 + 0.76 MB per item (about 19 GB for all 7,299) plus S3 staged copies (about 7 GB); the 80 GB guard is conservative; fine. Under Q1(a) the export tar covers only admitted representatives (about 12 GB), not 15-19 GB.
- Owner-pane steps are read-only on A's roots and all mounts are read-only except the new shard directory: confirmed in the spec and consistent with `container_argv`; add the F8 flags and the F2 timeout to the argv test. No sudo, no encrypted container, no `renoda-veri` access: fine.
- scp of the bundle (about 100-150 MB) through the owner's pane: fine; recompute shas locally as in 05b.

## 2. Point-by-point answers

1. **Source set.** Correct and verified: 7,299 = 7,515 - 216; 4,559 new families; 720 siblings; exclusions cover the 267, A's four non-selected ABO ids and the three tablo items (they are in r3). Gaps: families of dropped ids re-enter (F10); small count drifts (F11). The authority being the set difference of pinned inputs, not the literal, is right.
2. **Runners, shard, archive, rerun.** New runners justified (F17). Shard of 250, exclusive directories, whole-shard archive as `*-failed-attempt-N`, previous-SUMMARY chain: sound, but the 180 s watchdog and the 1 MiB output cap break S1/S4 shards (F2), and the driver should replace hand-pasted blocks (F9). A-04 `contractReason` needs synthetic approved evidence that the spec does not define (F5).
3. **Front screen.** The calibration bar is not sound as stated: n >= 8 in only 6 of 46 categories, the mirror test is an identity, README is silent, the quarantine rule for uncalibrated categories is both too aggressive and unquantified, and false positives will outnumber true flips (F3).
4. **Bulk profile.** Right idea, wrong scope: the strict gate (`gate.ts`) is where `appearance_attestation_missing` and `front_attestation_missing` live; profile per additions bundle, new artifact kind, provenance wording, and a before/after byte comparison of the strict report are required (F1, F16).
5. **mergeA09Additions and r4.** Two-run gate is sound and close to minimal; composition with the 267, additions pin checks, representative rule and a scale test are missing (F7).
6. **Throughput, disk, owner pane.** Read-only discipline and hardening are consistent with 05a7; `nice`/`ionice` ineffective on containers (F8), watchdog (F2), choreography (F9), disk numbers fine (F19).
7. **Sample statistics.** Bounds correct; the rule's operating characteristics are not (F4, F18).
8. **Part split.** Needs 05f2 split, shared fixture and extra acceptance (F16).
9. **Owner questions.** Q1 required, Q2 reduced, Q3 and Q4 not needed; defaults safe except that Q2's "yes" is a consent default (F15).
10. **Missing risks.** Licence/credit display at scale (F12), R2 formulas (F14), image attrition measure and unknown recovery source (F13), category error rate (F4), sibling re-entry of dropped families (F10).

## 3. Required before dispatch

| part | must be fixed first |
|---|---|
| 05f1 | F2, F5, F6, F8, F9 (driver, order), F10, F16 fixture, F17 |
| 05f1b | F1, F7, F16 strict-report comparison |
| 05f2a | F3 policy and calibration committed, F9 go/no-go, F13 discovery |
| 05f2d/sheet | F4, F15, F18 |

**Verdict: APPROVE WITH CLARIFICATIONS.**
