# OC-25: fixes for the OC-17 end-to-end findings F1–F3 (owner-approved 2026-12-14)

Source: `OC-17-E2E-results.md`, findings F1, F2 and F3.

## F1: the order of refusals when photos are added to a DETAILED run

- A new seam question, `PhotoSetRunSeam.refusesPhotos`, answers 409 `PHOTO_MODEL_ENGINE_NO_APPEND` for a live DETAILED run.
- The photo-set service asks it in two places:
  - unlocked, before the photos are processed (where `PHOTO_DUPLICATE` was thrown);
  - in the lease transaction, before the duplicate check.
- `mayAppend` and `onAppended` are unchanged, so FAST's order of refusals stays as it was.

## F2: a revision's colour request against the hint's pinned colour

In a revision the newest words about a colour win (`revisionColours` in `agent-colour.ts`). Order of precedence, lowest first:

1. The product's words and the hint.
2. The base version's recorded demands, without the parts an earlier revision released.
3. This sentence's hexes. A hex given again ends that part's release.
4. This sentence's colour changes (`colourShiftsOf`).

The sentence can ask for a change in three ways:

- **A hex** is pinned (`source: 'request'`). FINISH sets it, and later revisions keep it.
- **Lighter, darker or another colour** releases the part's demand. The same happens for another metal finish named without a hex. A release means:
  - The demand leaves `work.colours`, so neither the finish gate nor FINISH puts the earlier colour back.
  - The agent is told in the round's first message (`colourChangesText`).
  - A bounded finish gate (`colourShiftFailures`) holds the change: lighter or darker in L* by at least 2; another colour or finish by ΔE > 3. It also checks the material is metallic when a metal was named.
  - FINISH treats the released metal part like a pinned metal: no clearcoat and no swatch.
- **A change that names no part** releases only a part-less demand: a hint hex with no part word. Its gate asks only that no material keep that colour, because which material carried a part-less hex is not known.

**Words.** These count as change words:

- `değiş…` and `chang…`, matched by their start.
- `farklı`, `başka`, `another`, `yeni` and `new`, with a colour word.
- `koyu`, `koyulaş…` and `açıklaş…` on their own.
- `açık`, `light` and `dark` only with a colour word or `daha`/`more`. This keeps "kapak açık" (an open door) from counting.

A clause that keeps or negates asks for nothing (`aynı`, `kalsın`, `değil`, `olmasın`, `keep`, `not`, `don't`). A finish word before the part word ("altın ayaklar") describes the part; it is not a request. A part-less clause takes the part of the clause just before only when that clause asked nothing about colour.

**Persistence.**

- Releases are kept in `work.colourReleases`, at most `COLOUR_RELEASES_MAX` (32).
- `build_report.colourReleased` holds them for later revisions. Those revisions tell the agent that the earlier hex no longer holds (`colourReleasedText`).
- `build_report.colourDecisions` records, per part:
  - why the colour was chosen: `PRODUCT`, `HINT`, `REQUEST` or `REQUEST_<shift>`;
  - the hex pinned, or the previous hex and the colour the agent used;
  - `met`, whether the gate's rule holds on the finished model.

**Not delivered: vendor visibility.** The vendor projection never exposes `build_report`, and no client reads these fields. Showing the decision to a vendor needs a check code (or projection field) and web/mobile texts. That is an owner decision.

**Not done: pinning a finish named without a hex.** No hex is invented for such a finish; the request is released and checked by the gate instead of pinned.

## F3: a ready-model upload starts no scan refinement

- **Where.** `enqueueScanChild` in `apps/worker/src/pipeline.ts`. The API never creates refine children.
- **Rule.** A `refine-v1` child is made only when the root has `capture_facts` or already has a complete, live photo set (`hasCaptureEvidence`). Otherwise v2's own rule applies (a v2 child only when its strategy is not `none`).
- **Query cost.** The lookup uses the existing index `capture_evidence_asset_id_idx` (migration `20261113120000_capture_evidence`), so no migration is needed.
- **Limitation.** A scan from an app that sends no `captureFacts` is no longer refined if its evidence is posted only after the checkpoint. The phone posts evidence after the upload, by asset id. This covers the old live app's `model.usdz` upload and a new-app scan whose facts record is missing. The scan is off for the launch (OC-19), so this matters only when it is switched on again.
