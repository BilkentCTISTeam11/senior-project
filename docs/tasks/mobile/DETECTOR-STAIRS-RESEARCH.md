# Detector research: stairs and stair railings

Status: research only, 2026-11-12, requested by the owner through the M9 window. No labelling, no downloads, no GPU
work. Counts come from the metadata already on ai-server (Open Images V7, LVIS) and Wikimedia Commons text search.
Where this fits: `DETECTOR-DATA-NEEDS-TV-ON.md` section 6 (all-class plan), as a new class group; stair type from
geometry belongs to the roomplan window.

## 1. What the 85-class set covers today

Nothing. There is no stairs, railing, handrail or balustrade class (the only related names are `glass_door` and
`room_divider`). `DETECTOR-CLASSES-03-expansion-plan.md` principle 3 says stairs come from RoomPlan, not the detector.

## 2. Types, and who can tell them apart

"Detector" = appearance in a single photo or video frame. "Geometry" = scan/LiDAR footprint (roomplan window).
This is a judgement from the image content of each type, not a measured result.

| item | detector (appearance) | geometry |
|---|---|---|
| a flight of stairs exists, where it is | yes: strong, high-contrast repeated structure | also yes |
| straight run | plausible as a whole-flight box | yes (footprint is a line) |
| L-shape with landing / with winders | not reliably: the turn is often outside the frame | yes |
| U / half-turn | not reliably | yes |
| spiral, helical / curved | plausible: a spiral column or curved stringer is distinctive | yes (circular footprint) |
| ladder-like / loft ladder | plausible as a separate look (steep, rungs, no risers) | partly (steep slope) |
| floating / cantilever | plausible by look (no stringer, wall-mounted treads) | no, the footprint looks like straight |
| open vs closed risers | plausible by look | no |
| material (concrete, wood, metal, glass) | plausible by look, needs per-material examples | no |
| handrail (küpeşte), wall handrail | yes if the rail is wide enough in the frame; thin rails at 640 px are hard | no |
| balustrade (korkuluk): bars, balusters, glass panel | yes, large and repeated | no |
| newel post (baba), turned baluster (torna dikme) | small; plausible only as part of `balustrade` | no |
| low wall with handrail | confusable with a plain wall; needs the rail as the cue | partly |

Conclusion: the detector can say "stairs here", "a balustrade here", "a handrail here", and a few appearance
attributes. Turn shape (L, U, winders) and tread counts stay a geometry question.

## 3. Proposed classes (not added)

| name | definition | merges |
|---|---|---|
| `stairs` | one box around a visible flight and its landing in the frame; interior or exterior | open or closed risers, all materials, spiral, floating, loft stairs |
| `handrail` | the grip rail (küpeşte) on a stair or wall, including wall-mounted rails | only the rail, not its supports |
| `balustrade` | a guard or railing infill along stairs, landings and mezzanines: bars, balusters, glass panels, newel posts, low wall with a rail on top | korkuluk in all forms |

Optional later: `ladder` (loft or fixed ladder) as its own class if `stairs` hurts from steep ladders; a
crop classifier for stair attributes (spiral, floating, open riser, material) instead of more detector classes.
The app benefit has to be named for each class (principle 4 of the expansion plan): for example safety-related
checks, the editor stair placement and catalogue railing products.

## 4. Open-licence data (counts only, nothing downloaded)

| source | stairs | railings |
|---|---|---|
| Open Images V7 (all images CC BY 2.0, checked per image) | Stairs: 6,026 boxes in 4,569 images, 2,940 of them "group of"; many are outdoor or escalator-like. Ladder: 1,021 boxes / 775 images | no Handrail, Balustrade or Banister class |
| LVIS | no stairs class; ladder 975 instances in 629 images; stepladder 5; no railing class | none |
| COCO | none | none |
| Wikimedia Commons (file search hits, not verified photos) | staircase interior 14,916; spiral staircase 142,435; floating staircase 304; winder stairs 274; loft ladder 73; straight staircase interior 183 | handrail 7,850; baluster 25,772; newel post 2,145; glass balustrade 1,581 |

Notes:
- Open Images has stairs boxes but no railing boxes; railings would rely on Commons plus pre-labels plus review, and
  on our own home scans (the 60 store videos probably contain few stairs; check before counting on them).
- Commons hits are file-search matches on the words, so they include any photo that mentions the term (for example
  museums and churches); the real hit rate is unknown until a sample is checked.
- Open Images "Stairs" boxes are often one box over many steps (group of); our rule is one flight per box.
- The licence filter is the one in section 6 of the TV-on doc: CC0, CC BY, CC BY-SA, public domain only; COCO and
  LVIS switch kept. Open Images image licences here are all CC BY 2.0.

## 5. Suggested plan if the owner wants it

1. Owner: confirm that the detector (not only RoomPlan) should provide `stairs`, `handrail`, `balustrade`, and
   say what the app does with them.
2. Coverage report with per-image licences for the Open Images and Commons candidates (counts only).
3. Check the 60 store videos and the owner's homes for stair frames (counts from existing labels: none are labelled).
4. Add the three classes in the era8 round or as an era7.5 split, with its own review rules; evaluate on the owner's
   homes, not only on public val.

## Licence coverage report (2026-11-13, counts only, no downloads)

Owner confirmed (2026-11-13) that the detector should also learn stairs and railings. This section changes no class list.
Source: Open Images v7 metadata on the server (all three splits), per-image `License` column.

| class | boxes | images | group-of boxes | single boxes | licence of every image |
|---|---|---|---|---|---|
| Stairs | 6,179 | 4,700 | 2,954 | 3,225 | CC BY 2.0 (train 4,533, val 36, test 131 images) |
| Ladder | 1,104 | 847 | 3 | 1,101 | CC BY 2.0 (train 754, val 21, test 72 images) |

(The earlier 6,026 / 4,569 figure was train plus validation only; test adds the difference.)

- Roughly half of the Stairs boxes are group-of (weak supervision for a detector).
- `IsInside` is almost never set for Stairs (2 of 3,225 single boxes), so indoor stairs cannot be filtered with the metadata. Outdoor
  and monument stairs are mixed in; the home share is unknown until sampled. `IsDepiction` marks 52 single boxes.
- No railing, handrail or balustrade boxes exist in Open Images or LVIS, and no public stair-subtype labels (spiral, L, U) exist.
  Those need our own labelling, Commons plus review, and a crop classifier for subtype.
- Home-domain share: unknown (frames are not viewed; this round is not on the allowed list). The owner's 4-storey home footage
  permission is scoped to P3; ask before reusing it for training.
- RoomPlan side: `structure.stairs` exists in the app taxonomy (M8-03, stairs h >= 0.6 m, step below). The detector adds
  subtype, railings and a 2D anchor; it does not replace the geometry.

Open decisions for the owner: slot order (before era8, inside it, or a separate era), `tutamac` meaning (wall handrail vs bathroom
grab bar), and fusion of the detector box with LV depth for turn type and tread count (cross-window question).

## Owner answers and ordering (2026-11-13)

- `handrail` = the rail we hold while climbing stairs (nothing to do with bathrooms; no grab-bar class).
- Export behaviour verified in `ml/detector-data/tests/test_class_era7.py` (`test_stale_frames_...`): a class missing from a frame's
  `exhaustive_classes` is left out of that frame's `exhaustive_category_ids`, i.e. federated (not a negative). Adding stairs classes
  therefore does NOT teach "no stairs" on old home frames. Caveats: `strict_scope: true` raises `StaleScopeFrames` for stale frames
  (use false, or re-scope), and `certifyAndFinish` hard-codes `length === 85` and must be parameterised.
- Recommendation: keep the data gates separate (stairs: footage permission, Commons review, frame-view permission; era8: business-site
  scans). Do not fix indices now; the first set to clear its gate takes the next indices and the other draft rebases
  (`era8-classes-v3-draft.json` has `append_after_index: 84`, not applied). Then run ONE home re-review pass for all new classes that
  have data at that time. `stairs` and `balustrade` are main classes; `handrail` is a trial kept only if its AP clears a bar fixed in advance.
- Home-domain eval is missing; stair scenes from the owner's home would be the only meaningful held-out test.

Permissions (2026-11-13, owner in chat): (1) own 4-storey home footage may be used for stairs training and a held-out home-domain
stairs eval; (2) Claude may view frames in the review tool for the stairs round. Footage location and transfer to the GPU box: open.

## Commons coverage check (2026-11-13, metadata only, no downloads)

Script: scratchpad `commons_cov.py` (API calls with delays). Search hits are word matches, not verified photos; they vary with
phrasing, so the 2026-11-12 table above (different phrases) is not directly comparable.

| query | result |
|---|---|
| Category files (top level only, subcategories not counted) | Staircases 565 (+22 subcats), Handrails 123 (+11), Balustrades 70 (+13), Stair railings 24 (+8); Spiral staircases 0; a few category names returned nothing (wrong name) |
| Search hits, File namespace | staircase interior 24,188; stair handrail 13,346; handrail staircase 1,370; balustrade stairs 3,303; glass balustrade 4,805 |
| Era8 terms rerun | pallet racking 1,114; roller shutter 4,377; high bay light 151,635 (word noise, unusable as a count) |
| Licence of a 40-file sample per phrase (bitmap files) | 119 of 120 sampled files CC BY / CC BY-SA / CC0 / PD style; 2 non-matching strings: "OGL v1.0", "No restrictions" (need per-image check) |

Reading: Commons licences are almost all permissive by policy, so licence is not the limiter. Relevance is: a handrail or balustrade
photo set of useful size needs category walking (subcategories) plus pre-label and review, and a sample to measure the true hit
rate. CC BY-SA still goes to the lawyer pack. Next (needs go): category-walk count of image files under Handrails, Balustrades,
Staircases and subcategories, with per-image licence strings (still counts only).

Footage (2026-11-13): owner's 4-storey home video (1.4 GB, sha256 77a7463f...9cbb) copied to the GPU box at
`~/renoda-veri/inbox/owner-home-stairs/owner-home-full.MOV` (checksum matched, dir mode 700). Owner: 3 staircases (ground to floor 1,
floor 1 to 2, floor 2 to 3), all U-shaped with winders. Not committed or uploaded elsewhere.

Decision (owner, 2026-11-13): the owner's home video is a TEST-ONLY home (held-out stairs eval), never used for training.

## Test home E02 and Commons walk (2026-11-13)

- Owner video registered as home `E02` (kind home, role test, consent use test only, site `owner-home-stairs`, consent file in
  `~/renoda-veri/inbox/owner-home-stairs/consent.txt`), ingested, 300 keyframes extracted (video 1210 s). The home-kind code must start
  with `E`. `heldout_check` (video hash) passed against the other homes. Open: E01 is also an owner home (spike video, train); whether
  E02 shows the same house is unknown, and a hash check cannot tell. If it is the same house, E02 is not an independent test: ask the owner.
- Commons category walk (depth 3, up to 120 categories, image files only, per-image licence string): Handrails 1,979 files (1,969 permissive,
  10 other), Balustrades 2,191 (2,170 permissive, 21 other). Stair railings and Staircases still running.
- Domain warning: the Staircases subcategories are dominated by castles, palaces, baroque, grand and monumental stairs (plus by-country
  and drawings). Residential variety (open-riser, floating, glass balustrade, modern interior) is a small part, so Commons alone gives
  a domain gap for home scans. The residential designs need targeted subcategory selection plus sampling.

Owner answer (2026-11-13): E02 shows the SAME house as E01. Rule so E02 stays a fair test of the stairs classes: in the stairs
re-review pass, E01 does not get stairs/balustrade/handrail certified (its frames stay out of the exhaustive scope for those classes,
so they are federated, neither positives nor negatives) and no stairs box from E01 enters training. E02 is reported as "own-house
test" (same house as a training home for all other classes), not as an independent home. An independent stairs test still needs
another house. Needs a code or config check that a per-home class exclusion is supported (`exhaustive_classes` per frame suggests yes).

Commons category walk final (depth 3, 120 categories each, image files, per-image licence string): Handrails 1,979 (1,969 ok), Balustrades 2,191
(2,170 ok), Stair railings 1,701 (1,681 ok), Staircases 4,475 (4,322 ok, 53 other, 2 lookup failures). Monumental stairs dominate Staircases.
E02 downstream check (2026-11-13): detector-data tests 439 passed (needs RENODA_*_GIT_COMMIT env), `status` lists E02 as role test, a throwaway
export with era7-pass2-all60.yaml gave a train.json identical to the existing export (throwaway removed). `folds verify` not run.

Commons residential candidates (2026-11-13, partial; the API rate-limited at the 6th category): Staircases by material has Concrete / Metal / Stone / Wooden
staircases; Stair handrails 43 files with Interior and Exterior subcategories; Dog-leg staircases 11 files; Modernist staircases 1 file;
Stair landings 152 files (mostly chateau/museum). Candidate residential roots to count and sample next: Wooden/Metal/Concrete staircases,
Interior stair handrails, Dog-leg staircases, Balustrades by material. Rerun with longer delays.

Commons residential roots (2026-11-13, depth 2, image files, licence string): Wooden staircases 77 (77 ok), Metal staircases 64 (62 ok), Concrete staircases 60 (60 ok),
Interior stair handrails 156 (153 ok), Dog-leg staircases 10 (10 ok), Balustrades by material 381 (376 ok). Total about 750 candidate files before any relevance
check, far smaller than the broad walk (about 10,000) but closer to home scenes. Gives a small, cleaner pool; handrail and balustrade each in the low hundreds.
