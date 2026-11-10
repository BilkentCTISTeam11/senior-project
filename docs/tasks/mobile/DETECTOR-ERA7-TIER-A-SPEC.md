# DETECTOR-ERA7 — Tier A classes (65 → 85) and M01–M60 reinspection

Owner approval: 2026-11-10. The owner approved `DETECTOR-CLASSES-03-expansion-plan.md` in full ("bütün
önerilerini onaylıyorum") and chose Claude to do the era7 reinspection ("Claude yapsın"). The frame-view
exception is extended to this round only: frames are viewed in the server review tool only, and nothing
leaves the server except label JSON and counts.

Status: draft for architect review. Nothing is implemented.

## 1. Classes to append (indices 65–84, in this order)

Earlier eras appended new classes only. Era7 also **splits** existing classes: a narrower parent class
loses part of its meaning to a new child class.

| idx | class | prompt (teacher) | split from | annotation boundary |
|---|---|---|---|---|
| 65 | `window` | `window` | — (new) | glazed window unit, including shopfront glazing; frame plus glass. Glass doors stay `glass_door`. |
| 66 | `roller_blind` | `roller blind window shade` | `curtain` (when a blind was labelled curtain) | roller, zebra and venetian blinds. Fabric curtains stay `curtain`. |
| 67 | `desk` | `desk` | `table` | work, office or student desk: a work surface for one person. |
| 68 | `office_chair` | `office swivel chair` | `chair`, `armchair` | swivel or task chair on a star base. |
| 69 | `monitor` | `computer monitor` | `television` | computer display on a stand or arm. |
| 70 | `computer_case` | `desktop computer tower` | — (new; possibly `box`) | PC tower. |
| 71 | `printer` | `printer` | `small_appliance` | printers and copiers. |
| 72 | `whiteboard` | `whiteboard` | — (new; possibly `painting_frame`) | whiteboards, blackboards and pinboards. |
| 73 | `filing_cabinet` | `filing cabinet` | `cabinet` | office drawer pedestals and filing cabinets. |
| 74 | `nightstand` | `nightstand` | `cabinet`, `table` | bedside table. |
| 75 | `side_table` | `side table` | `table` | small side or end table. Coffee tables stay `table`. |
| 76 | `sideboard` | `sideboard` | `cabinet` | low, long storage: sideboard, console, dresser. Tall storage stays `cabinet`/`wardrobe`. |
| 77 | `worktop` | `kitchen countertop` | — (new) | worktop surface, as a separate box from the `kitchen_units` box. |
| 78 | `faucet` | `faucet` | — (new) | taps and mixers. |
| 79 | `towel_radiator` | `towel radiator` | `radiator` | ladder towel radiator. |
| 80 | `socket_switch` | `wall socket or light switch` | — (new) | sockets, switches and plates. Tiny; one box per plate. |
| 81 | `vase` | `vase` | `decoration` | vases, empty or with flowers. A plant in a pot stays `potted_plant`. |
| 82 | `piano` | `piano` | — (new; possibly `cabinet`) | upright, grand and digital pianos. |
| 83 | `musical_instrument` | `musical instrument` | — (new; possibly `decoration`) | guitar, drum kit, cello, harp and other large instruments. |
| 84 | `speaker` | `loudspeaker` | — (new; possibly `small_appliance`) | hi-fi and PA speakers. |

- The existing 65 names, indices and prompts stay byte-identical (prefix sha
  `d31849000f0faa831a968c178f6ff6ae6bfa84c2fcf024d71dc6162f3ce47930`).
- The Turkish review-search aliases are added, following the era6 pattern.
- The final prompts, teacher thresholds and aliases are set in the implementation, and the architect checks
  them.

## 2. Era7 semantics (architect to confirm)

1. **New entry.** `CLASS_ERAS` gains an era7 entry with `class_count=85` and `prior_count=65`. It fails closed
   until the coordinated snapshot and serving transition, the same as era5 and era6.
2. **Pending classes are not negatives.** Frames not re-reviewed under era7 keep their 65-class scope. The 20
   new classes are ignored there, never treated as negatives.
3. **Splits.** A frame that has not been re-reviewed may still hold a vase labelled `decoration`.
   - Proposal: training uses era7 labels only from frames whose explicit `exhaustive_classes` is exactly the 85
     classes.
   - On frames that are not re-reviewed, the split parents (`decoration`, `table`, `cabinet`, `chair`,
     `armchair`, `television`, `small_appliance`, `curtain`, `radiator`) are ignored for loss.
   - Alternative: block era7 export until every finished home is reviewed.
   - **The architect picks one.**
4. **Fold manifest.** The fold manifest `folds-2026-11-v1` and the `snapshot_owner` explicit-scope contract
   (FOLDS-01 Part A) keep working.
5. **Explicit scope.** A reinspected frame has `exhaustive_classes` equal to the 85 classes. Use the same
   false→true two-save protocol as the 65-class round (`DETECTOR-65-CLASS-ROLLOUT-SPEC.md` step 5).

## 3. Review assistance: teacher suggestions for the new classes

**Goal:** speed up the reinspection with teacher (open-vocabulary) suggestions for the 20 new classes only, on
the already-finished M01–M60.

- Pending suggestions show in the review tool and are accepted or rejected per box.
- The existing finished labels and teacher provenance are never overwritten.
- Requirement: a command that adds class-restricted pending suggestions to finished homes. It must:
  - be revision-checked;
  - take a backup first;
  - be refused while a review lock is held by another writer.
- **The architect checks whether this exists.** The M8-18c/e pipelines have prelabel and refuse commands. If it
  does not exist, the architect specifies it.
- Teachers run on ai-server only (GPU), offline, counts only. Without teachers, the reinspection is manual (as
  in the 65 round, about 4,090 frames).

## 4. Public data (Open Images V7 / LVIS, commercial image sets only)

Add mappings in the public class map, for the commercial image sets only, using the names verified in
`oi-classes.csv` and `lvis-categories.json` on ai-server:

| class | Open Images V7 | LVIS |
|---|---|---|
| `window` | `Window` | — |
| `roller_blind` | `Window blind` | — |
| `desk` | `Desk` | `desk` |
| `monitor` | `Computer monitor` | `monitor_(computer_equipment)` |
| `printer` | `Printer` | `printer` |
| `whiteboard` | `Whiteboard` | `blackboard`, `bulletin_board` |
| `filing_cabinet` | `Filing cabinet` | `file_cabinet` |
| `nightstand` | `Nightstand` | — |
| `worktop` | `Countertop` | — |
| `faucet` | `Tap` | `faucet` |
| `socket_switch` | `Light switch`, `Power plugs and sockets` | `wall_socket` |
| `vase` | `Vase` | `vase` |
| `piano` | `Piano` | `piano` |
| `musical_instrument` | `Guitar`, `Drum` | `guitar`, `drum_(musical_instrument)` |
| `speaker` | — | `speaker_(stero_equipment)` |

- The public fetch, ingest and licence filtering follow the existing pipeline (`public_meta`).
- New downloads go only to ai-server and are counted in the licence and asset records.
- **Exhaustiveness hazard.** OI and LVIS images are not exhaustive for our 85 classes. The existing
  public-scope rules (which classes are negatives per source image) must extend correctly. In particular, an OI
  `Table` image may contain an unlabelled desk.

## 5. Rollout order

1. **Implement** (Sonnet agent) on `feature/detector-65-rollout` or a new branch from it:
   - `classes.json`, `CLASS_ERAS` era7, config, review aliases, the public map;
   - the teacher-suggestion command if it is needed;
   - synthetic tests: prefix preserved; era7 fails closed; split-parent ignore on stale frames; scope
     protocol; public map.
2. **Review:** independent code and security review, then a local commit.
3. **Deploy** only after the final 60-video model's fit and evaluation have finished, because deploy replaces
   code under a running process. Stop the 61 review services, deploy, then restart.
4. **Publication transaction** per `DETECTOR-65-PUBLICATION-RUNBOOK.md`, adapted to era7: writers quiescent,
   then snapshot, registry, `served_from` and restart.
5. **Teacher suggestions** for the 20 classes on M01–M60, if available.
6. **Reinspection** M01→M60 in the review tool:
   - accept, fix or reject suggestions;
   - split the parent boxes;
   - add the missed new-class objects;
   - set 85-class explicit scope per frame;
   - keep an evidence ledger (`DETECTOR-ERA7-REINSPECTION-LEDGER.md`): counts, revisions, no pixels.
7. **Retrain** with the pretrained recipe; fold evaluation as in FOLDS-01, if the owner wants it.

## 6. Out of scope

- Tier B business classes (era8; they need business-site scans).
- The ceiling-type classifier (separate spec, C1).
- M9 mapping of the new classes (M9 window, after era7 ships).
- No push or PR without the owner.

## 7. Architect review 2026-11-10 (APPROVE WITH CHANGES): binding amendments

These override sections 2–5 where they differ.

1. **Split semantics: option 2.3(a).**
   - Add `SPLIT_PARENTS` (`decoration`, `table`, `cabinet`, `chair`, `armchair`, `television`,
     `small_appliance`, `curtain`, `radiator`) next to `CLASS_ERAS`.
   - A frame is *rescoped* if and only if its explicit `exhaustive_classes` contains all 85 names. Every
     other reviewed frame is *stale*.
   - On stale frames:
     - the parents are removed from both the frozen and the explicit exhaustive set;
     - accepted parent boxes become `ignore_regions` with `category_id=parent`, through the existing
       ignored-box path (`export.py` around 613).
   - The size-bucket assertion (`export.py` 557–563, `len(exhaustive(key)) in sizes`) counts the
     pre-subtraction size or a stale bucket. The decision records the number of stale frames per home.
   - The union at `export.py` around 592 is fixed accordingly.
2. **`strict_scope` config flag.** The export raises `StaleScopeFrames` if any reviewed frame is stale. The
   final era7 retrain must set this flag.
3. **Era machinery.**
   - Add `era7_decision`, using the same `created_in`/`frozen_*` pattern as `era6_decision` with 65 added to
     the frozen sizes.
   - Add `era_decision` dispatch `6: era7_decision`.
   - Add the `CLASS_ERAS` era7 entry (unserved).
   - In `snapshot_class_era`: add the tag tuple, the `era_index`/`source_tag`/resolver maps, and
     `prior_sizes` with 65.
   - Tests:
     - an unserved era7 raises `UnknownClassEra`;
     - the 65-class prefix sha is unchanged;
     - stale versus rescoped behaviour;
     - a frame with a 65-name explicit scope is stale;
     - the strict gate;
     - bucket sums;
     - `EraSnapshotHashMismatch`;
     - `latest_classes()` rejects the unserved 85-class file;
     - the historical `era6_decision` still resolves;
     - the two-save false→true protocol on an 85-class review server.
4. **New `renoda-data add-pending CODE --tag era7 --teachers dino,owl [--dry-run]`.**
   - Preconditions: the era7 `classes.json` is present and `role=train`.
   - Teachers run only on indices 65–84, in their own prompt groups.
   - Locking: it holds `pipeline_lock` and refuses while `.review.lock` exists.
   - Writes: it reads the revision, takes a backup, re-checks the revision under the lock, then writes
     atomically with `revision+1`.
   - It applies `add_pending(..., 'era7')`, which is idempotent through `applied_class_additions`.
   - Boxes, `reviewed` and `exhaustive` are never touched. The home's `finished` becomes false.
   - Output is counts only.
   - Tests:
     - lock refused;
     - revision conflict;
     - backup exists;
     - old boxes byte-identical;
     - idempotent;
     - no pixels logged;
     - mocked teachers;
     - all 85 prompts unique after `teachers.canonical` normalisation.
5. **Fold manifest.** Replaces section 2.4: `folds-2026-11-v1` stays frozen as 65-class evidence.
   `folds.verify` (class sha) and `check_code` (labels digest) correctly reject it after reinspection. Era7
   fold runs need a new manifest `folds-2026-11-v2` built after reinspection, with the same split assignment
   asserted.
6. **Public data.**
   - Add the reverse relations in `related-classes.json` (on the server meta dir):
     - desk, side_table and nightstand ↔ table;
     - filing_cabinet, sideboard and nightstand ↔ cabinet;
     - office_chair ↔ chair and armchair;
     - monitor ↔ television;
     - towel_radiator ↔ radiator;
     - vase ↔ decoration;
     - roller_blind ↔ curtain;
     - printer and speaker ↔ small_appliance.
   - Test the OI hierarchy and ignore interaction (`_oi` around 430) for Table/Desk, Curtain/Window blind and
     Cabinet/Nightstand.
   - `class-map.json` is server-only (`meta/results/`). Grep the live map for existing proxies (Window, Tap)
     before editing. Record its sha256 before and after.
   - The export logs positive counts per new class, so a typo shows up as zero instead of passing silently.
7. **Review and evaluation.**
   - Add the 20 Turkish aliases to the `TR` map in `review.html`.
   - Era7 evaluations use `--classes-subset 65`.
   - Reports note that shared-65 is not like-for-like: the 9 parents are narrower in era7.
8. **Before deploy.**
   - Write `DETECTOR-ERA7-PUBLICATION-RUNBOOK.md`, adapting the era5/era6 runbook.
   - Record the teacher (dino, owl) licences in the asset record.
   - Back up every `labels.json` and `meta.json` and keep a label-hash ledger before the first `add-pending`.
   - Do not deploy while the final model is training.
