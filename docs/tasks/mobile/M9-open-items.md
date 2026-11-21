# M9: what is live, what is not, what remains (2026-11-13)

Owner decision 2026-11-13 ("Doğru sırayla"): merge #129/#130, ship the phone build **with the consent screens**, register the
detector model on live **but do not activate it**. Activation, the `ROOM_DETECTOR` flag and any release to real users come only
after the licence/attribution review and the lawyer. No bulk flag, no `DETECTOR_CONSENT_ENFORCED=false`, no code default for new
accounts for now.

## Live on m.renoda.app (main 59a93340)
- API and web of M9: #127 (consent, evidence, deletion, detector registry, crops), #128 (web), the 7 migrations
  `20261111130000..136000` (applied out of order before `20261112120000`, additive).
- `DETECTOR_CONSENT_ENFORCED` unset = enforced: nobody can download the model (403) until DETECTOR consent can be granted.
- Private bucket `renoda-private`, `CONSENT_EVIDENCE_HMAC_KEY` set.

## Not live / not done
| Item | State | Owner of the next step |
|---|---|---|
| Phone build with M9 (#129, #130) | CI running, merges after green | M9 window, catalog-v2 merges |
| Consent screens 3c / 3h / 3e / 3t (T1-T5 texts in `M9-3-consent-texts-tr.md`) | **not built** | M9 window (needs spec go) |
| Lawyer review of the Turkish texts, controller placeholders (sole trader), L1-L? questions | **open**, delivery path unknown | owner |
| Licence and attribution review of the training data and weights (decision 16.4; grey-licence teacher prelabels, CC BY-SA attribution, COCO/LVIS image rights) | **open** | owner + detector window |
| Registering `yolox-era7-pass2-all60-full-pretrained-v1` on live | after #129/#130 are merged; dry run first; **not activated** | catalog-v2 (owner copies the .aar and model.json with scp) |
| Activation, `ROOM_DETECTOR` for accounts, release to real users | blocked by the two reviews above and the consent screens | owner |
| Training consent (optional 4th consent) | none exists | M9 window after the lawyer |
| Matcher worker P1 (scan to editor: `room_match_runs`, vectors, "Hangisi?" card) | spec done (`M9-4-scan-to-editor-matcher-worker.md`), P0 spike GO | M9 window |
| Heat measurement (two same-day home-scan rounds) | not run | owner + M9 window |
| Stairs, handrail, balustrade detector classes | research done, licence coverage counts only | detector window |

Order that stays enforced: licence/attribution review, lawyer, consent screens in the app, Release.
