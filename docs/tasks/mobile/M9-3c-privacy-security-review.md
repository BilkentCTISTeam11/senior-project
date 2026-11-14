# M9-3c privacy and security review (independent, sonnet)

Read-only review of `534f7591..HEAD` against `consents.service.ts`, `detector-account-gate.ts`, `consent-state.service.ts`, `consent.ts`.
Confirmed OK: consent chain equals the server (flag, chain, `>= required`, fail closed without requirements); weights gated and cleared on
403; crops/GEN re-checked per crop and per view, lane thumbnails gated, scan start reads the cache at call time and the `__DEV__` switch
cannot bypass it for flagged accounts; evidence = package sha256/version, locale `tr`, client `mobile`; declines are memory only; no logs;
errors mapped to i18n keys; withdrawal order and marker per owner; section 8 of the spec honest; UI text verbatim. **No BLOCK.**
Verdict: fix item 1 before device tests; item 2 needs an owner decision before anyone outside the test team scans.

| # | Finding | Disposition |
|---|---|---|
| 1 | SHOULD: the withdraw undo restores a stale snapshot (fail-open if the POST succeeded but the answer was lost; cross-account on a switch) | Fixed: no undo; a failure refetches `/me`; the mark stays until then. |
| 2 | SHOULD: T2 "Saklanmaz"/T4 not literally true for DETECTOR-only users until native `crops:false` (crops live 5-60 s, longer if the app is killed) | Unchanged in code; stated in spec 4.5/section 8.3 with the choice (a) accept for test accounts, (b) detector only with OBJECT_PHOTOS. Foreground purge added. **Owner decision needed before anyone outside the test team scans.** |
| 3 | NIT: sweep skipped after the flag is removed | Fixed: a person with a DETECTOR row still gets the purge (model, crops, scans); never-consented people untouched; test. |
| 4 | NIT: grant cache write without owner check | Fixed. |
| 5 | NIT: T4/T5 carry no "TASLAK" line | Fixed: the draft line is shown in the T4 sheet and the T5 dialogs too. |
| 6 | NIT: the privacy link is on T3/T3b cards (drafts have it only in T2/T8) | Kept (spec decision 3.1: one link on every card); confirm with the lawyer. |
| 7 | NIT: `cropsFlagged` dead weaker gate | Removed. |
| 8 | NIT: one-sided skew margin (+2 min) | Widened to +5 min (the CAPTURE purge's margin). |
| 9 | NIT: the sweep marker stays after sign-out/deletion | Fixed: removed in `wipeLocalData`. |
| 10 | NIT: a pending review scan keeps detector-suggested boxes after a withdrawal | Noted: boxes may stay (Q4); crops are gated. Not changed. |
| 11 | NIT: settings row titles are chrome, not the package heading | Kept (readability). |
| 12 | NIT: English buttons over the Turkish text | Owner item 1. |
| 13 | NIT: `@keyif/legal` bundles TRAINING/PRIVACY drafts | Noted for the lawyer (inert). |
| 14 | NIT: offline, no `/me`, the detector does not run | Intentional (fail closed). |
