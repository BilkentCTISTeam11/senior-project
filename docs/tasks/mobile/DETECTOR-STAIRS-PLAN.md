# Detector stairs group: plan (draft for advisor review)

Status: plan only, 2026-11-13. Nothing below is applied. Research: `DETECTOR-STAIRS-RESEARCH.md`. Review rules style: same as era7.

## 1. Decisions already made (owner, in chat)
- Detector learns `stairs`, `balustrade`, `handrail` (handrail = rail held while climbing; no bathroom grab bar).
- `handrail` is a trial class: kept only if its AP clears a bar fixed before training (proposal: val AP50 >= 0.20 and recall >= 0.30 @0.30
  on the public Commons/OI holdout; owner to confirm numbers).
- Owner decisions 2026-11-13: handrail bar approved (AP50 >= 0.20, recall >= 0.30 @0.30 on the frozen public holdout); landing is inside the `stairs` box; E02 registration stays as recorded (option A, false-site exception accepted).
- Owner home video = test-only home `E02` (same house as training home E01, so "own-house test", not independent).
- Frame viewing allowed in the review tool for the stairs round. Class-list slot order is not fixed (first set past its gate takes the next indices).

## 2. Gates (all must hold before the class list changes)
| gate | status |
|---|---|
| Independent test set frozen BEFORE any pre-labelling: public residential Commons holdout separated by photographer/source, labelled by us (also the `handrail` bar's eval set; Open Images has no handrail labels) | open |
| Commons residential subset chosen (sub-categories picked, sampled hit rate measured) | in progress |
| Owner approves precision/recall bar for `handrail` | open |
| Code changes in section 4 done and tested | not started |
| Lawyer pack: CC BY-SA and COCO/LVIS items | open (not blocking labelling, blocking release) |

## 3. Data plan
1. Open Images Stairs: 3,225 single boxes usable; group-of boxes (2,954) become ignore regions or are dropped (decide in review rules).
   No indoor flag, so a human pass is needed to drop outdoor/monumental stairs.
2. Commons: select residential-type subcategories only (avoid castles/palaces), pre-label with OWLv2/Grounding DINO, human review of every box.
   Handrail and balustrade come only from here and from our own homes.
3. Home frames (60 homes + E01): re-review for the new classes with the era7 method; frames are viewed only in the review tool; E01 and E02
   excluded for stairs classes (see research doc rule). E02 is never in training.
4. Independent test: the frozen public residential holdout (gate above). Another house video is nice to have, not a gate.
5. Subtype (spiral, L, U, open riser) is out of scope for boxes; later crop classifier if wanted.

## 4. Code changes (none done)
- `classes.json` v3 with the new names and prompts (indices after whichever set lands first; era8 draft rebases).
- Registry entry (classes_sha256, prefix_sha256, prior_count), `CLASS_ERAS`, `snapshot_class_era` tags (hard-coded up to era7) and home coverage:
  the snapshot requires `set(codes) == set(homes)`, which now includes E02, so the new-era snapshot must list E02 too.
- Review toolkit: `certifyAndFinish` checks `length === 85`; parameterise to the class count.
- Export: per-home class exclusion for E01 (verify via test: frame `exhaustive_classes` without the stairs names => federated);
  `strict_scope` must be false or all frames re-scoped.
- Toolkit `ALLOWED`/`SPLIT_PARENTS`: no split relations planned for stairs classes; confirm none are needed (balustrade vs railing in
  existing `room_divider`/gate-like classes could confuse: check edge cases in review rules).
- Licence guard in export (already a recommended open item).

## 5. Review rules to write first (`DETECTOR-STAIRS-REVIEW-RULES.md`)
- stairs: the whole visible stair assembly as one box: treads, risers, stringers and any landing (sahanlik) attached to a visible flight (owner decision 2026-11-13: the landing is part of the stair). A landing seen with no flight attached is just floor, no box. A U or L stair seen in one frame is one box; if the view splits it into separate flights with no visible link, one box per visible part. Ladders excluded (not a class yet).
- balustrade: the guard of a stair side or landing (posts + infill); handrail on top is its own class when it is a distinct rail.
- handrail: the continuous rail for hands (wall-mounted or on a balustrade); thin and often occluded, box tight on the visible run.
- Edge cases: glass panel with no visible rail, rope rails, wall-mounted rail without balustrade, stair under balcony, spiral, outdoor stairs.

## 6. Order of work
1. Review rules + owner sign-off on definitions and the handrail bar.
2. Commons residential subset + sampled hit rate (counts only).
3. Independent test house video.
4. Code changes + tests (no GPU).
5. Pre-labelling, one combined home re-review round (together with era8 classes that cleared their gate by then).
6. Export, retrain (about 5 h), per-class AP on public holdout, E02 own-house test, later the independent house.
7. Core ML export, hand model to M9; M9 decides fusion with LV depth for turn type and tread count.

## 7. Risks
- Domain gap: Commons skews to monumental stairs; OI has outdoor stairs; mitigation is the residential subset and home re-review.
- Handrail too thin at 640 px; mitigation: trial class with a fixed bar.
- E02 is not independent; it is the first real home-scan signal, but one house only.
- In-domain stairs supervision is about zero: M01-M60 are stores and E01 is excluded for these classes, so every positive comes from public photos.
  Set expectations accordingly: home performance is unknown until E02 and any later house are measured.
- E02 registration exception: `heldout_check` is site and video-hash based. E02 was registered under site `owner-home-stairs`; under its true site
  `sahip-evi` (E01) the pipeline would have raised HeldoutLeak, and the `calibration` role does not help (calibration homes go to the val split
  of normal exports). `site_id` is immutable, so the registry holds a false "different house". Recorded here on purpose; the owner must accept it
  or ask to forget E02 and keep the video as a plain file outside the registry.
- Home frames hold family members/privacy: same rules as before (never copy pixels, no frames in git/chat).

## Frozen public holdout (2026-11-14)
- Pool: Commons residential roots (Wooden, Metal, Concrete staircases; Interior stair handrails; Dog-leg staircases; Balustrades by material), depth 2.
  737 image files, 727 with a permissive licence string, 420 distinct authors.
- Split by author: sha256(author) mod 4 == 0 -> test. Result: test 181 files, train 546 (no author on both sides; largest single author 18 files).
  Test by root: Balustrades 97, Interior stair handrails 30, Metal 18, Concrete 18, Wooden 16, Dog-leg 3.
- Frozen list (titles, roots, licence, author, split): `~/renoda-veri/ledger/stairs-commons-pool-2026-11-13.json`, mode 400,
  sha256 4af8e078...e2e59d8e. Not in git. Nothing downloaded yet; relevance is unchecked, so the usable test count will be lower after review.
- Rule: no image from the test split is pre-labelled together with training data or seen by a training run; Open Images and the broad Commons walk
  are training-only and must be de-duplicated against the test titles before use.
