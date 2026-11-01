# Detector lighting extension

## Owner request

On 2026-11-01 the owner identified M51 elongated white fixtures as linear luminaires and requested research and additions for classroom rectangular fluorescent fittings and square bathroom ceiling fittings. Preserve the existing 62 class IDs and prompts. Do not infer lamp technology, IP rating or room use from appearance.

## Proposed taxonomy and annotation boundaries

- Append `linear_light`: complete elongated batten / linear luminaire, fluorescent or LED. One housing is one object; include visible mounting hardware. Exclude exposed architectural LED strips and track rails.
- Append `troffer_light`: broad recessed or surface rectangular/square housing with visible tube banks, louvres or deep reflector cells. Label the whole fitting, not each tube. Diffuse flat panels remain existing `led_panel`.
- Append `ceiling_light`: distinct surface-mounted diffuse flush ceiling fitting (plafonnier), square or round, with a substantial enclosed body. Exclude flat panels, directional spots, chandeliers and pendants. A square small recessed directional fixture stays `spotlight`; shape and bathroom location alone do not determine class.
- Existing `led_panel`: thin broad, flat diffuse square/rectangular panel, recessed or surface. Retain its name/index/prompt. No duplicate square/rectangular classes.

Suggested prompts: `linear batten light fixture`; `louvred troffer light fixture`; `flush mount ceiling light`. Turkish aliases include lineer armatür, floresan çubuk, etanj, petekli armatür, floresan armatür, plafonyer and tavan lambası, with definitions limiting overlap. Etanj is a sealing property, not a separate visual class.

## Sources

- https://www.signify.com/global/prof/indoor-luminaires/battens/SMC_CIBATT_CA/category — elongated integrated batten housing; surface/suspended options.
- https://signify-documents.s3-eu-west-1.amazonaws.com/archive/Crescent/PDF_Archived/_Archived2.html — T8 parabolic/louvred fluorescent troffers, recessed/surface.
- https://www.lighting.philips.co.in/consumer/p/led-luminaire-6w-square-slim-shine-led-panel-cdl/8721103097491 — square recessed panel already fits led_panel.
- https://www.lighting.philips.co.in/consumer/p/led-luminaire-22w-star-surface-square-ww/8718699687861 — square surface ceiling lamp.

## Implementation and safety

Update detector classes/prompts, current full config, review Turkish search and documentation. Preserve historical configs/model metadata and all existing IDs. Extend the export era mechanism conservatively: the new 65-class package must fail closed until a coordinated snapshot/serving transition, preserve 40/48/58/61/62 historical scopes, and never turn previously reviewed frames into negatives for these additions. Architect must review the exact era strategy before implementation. Existing 62-class isolated M07/M08/M51 services are real historical states even though global era5 is pending.

Use an isolated M51 review package after backing up its current record and verifying live revision/service/pane. Do not interrupt other reviewers or overwrite concurrent edits. Apply labels only through revision-checked API. Revisit actual linear fixtures across M51 at full resolution; preserve unrelated owner annotations and frame flags. No training, deployment, shared source rollout or split change.

## Acceptance

Independent architecture and code reviews. Synthetic detector tests cover preserved 62-class prefix, new aliases/prompts, teacher bounds and era fail-closed behavior. Verify isolated M51 API class list and revision-checked edits; report separately which classes are available in M51 and which remain undeployed globally. No claim of a model learning new categories without retraining.

## Verification and rollout (2026-11-01)

Independent architect approved the three visual categories and separate era6. Independent code reviewer found no blockers; targeted class/era tests passed independently. The final full synthetic detector suite passed **285 tests and 132 subtests**, with **13 environment/platform skips**, using `/tmp/sconce-tests/bin/python -m pytest -q` outside the socket-restricted sandbox. A first restricted run exposed the stale full-config count assertion, now corrected to 65; socket/macOS permission failures were resolved by running the same suite with the required local permissions.

- Original 62-class names/prompts preserved exactly (compact prefix SHA256 `cdea9a1cd33c55d5007ae5c4f34ed57308c4603048b4e619c47a6290048d739f`). New 65-class file SHA256 `d31849000f0faa831a968c178f6ff6ae6bfa84c2fcf024d71dc6162f3ce47930`.
- Era5 remains unchanged and unserved globally; era6 also remains unserved. Snapshot/export gates preserve old scopes and reject missing predecessor serving evidence even for an empty home registry. No global snapshot/rollout or training occurred.
- Only isolated M51 review files under `.tmp/m51-wall-sconce/renoda_data` received the new classes and Turkish aliases. Old files and revision64 labels were backed up privately before controlled restart. Normal API returned **65 classes at revision64**, and every existing frame record matched the pre-restart snapshot exactly. Shared code and other review services were preserved.
- M51 review completed on 2026-11-02: **60/60 frames, revision76, finished=true**, awaiting owner approval. Normal API reread matched the saved record. **750 positive boxes**, including **71 track_light** and **7 linear_light**, plus143 localized ignore regions and137 used physical IDs. Troffer/flush-ceiling classes have no fabricated examples in this video. All60 full frames/overlays and18 detail-crop frame groups were inspected, with final full-size overlay QA on6/8/43/53/56/60. Source frames and split roles were preserved. These counts describe annotation coverage, not a trained 65-class model or measured detector quality.
