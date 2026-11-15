# M9-1f B1 code review: commit eaec1751 (2026-11-14)

Read-only review of `git show eaec1751` against `M9-1f-B1-carriers-spec.md` rev 2 and `M9-1f-B1-architect-review.md`. Line numbers are from the
commit's blobs (`git show eaec1751:<file>`), not the working tree (another agent is editing `match/*`). I did not run the test suites.

**Verdict: APPROVE WITH CHANGES. No BLOCK.** The risky parts are right: I re-derived the frame algebra and it holds, the review-to-payload remap
matches `remaining`, the retry cannot loop, and both protocol copies are additive. The SHOULDs are one UX dead end, two tests that cannot fail
where they should guard, one hand-off truncation, and the fact that the carrier path is not wired to anything yet.

## Checked and fine (evidence, so nobody re-does it)

- **Frame math.** Phone `local = [dx c - dz s, dx s + dz c]`; the inverse in `carrierPlacement.ts:112-113` is `x = lx c + lz s`, `z = -lx s + lz c`
  (I expanded it: identity). The rigid carry (`:116-123`, rotation by `hostRot - boxEff`) uses the same sign as `carryGuests`
  (`surfacePlacement.ts:51-60`) and `clampSurfaceGuest` write-back, and `R(delta) R(boxRot) = R(hostRot)`. `boxPose` (`:62-72`) mirrors
  `effectiveCapturedObjects` (`capturedEdits.ts:44-51`: `dx/dz` added, `rotationY + dRotationY`, only when `capturedPermissions.move`).
  `buildMatchedItem` adds no 90-degree turn, so per-axis scaling by `hostDims/boxDims` is not axis-swapped.
- **Remap** (`flow.ts` carriers loop): bulkhead counts a position and is not a carrier, converted/suggested/level (all in `convertedIds`) take no
  position, a hidden object counts a position and is not a carrier. Order of the two checks equals the `remaining` flatMap. Server: `index_mismatch`
  drops the whole summary if the DETECTOR strip changed the length (`rooms.service.ts:306-311,355`), so a stripped payload never links a wrong object.
- **400 retry** (`flow.ts:347`): single retry, only when the body had a summary and the 400 names `detectionSummary`; a second failure falls to
  the outer catch (interior-wall retries run from the stripped `body`), so no loop and an unrelated 400 is thrown. `detectionSent` reads the final `body`.
- **Protocol:** `z.object` is non-strict in both copies, `refine` on a `discriminatedUnion` member is legal in zod 4.6.1, an older web drops `items`.
- **Parity test regex:** still meaningful. The block text now includes the one-line `.refine(...)`; a copy that lacks or reformats it makes the
  two block lists differ or `toHaveLength(2)` fail. The sample-by-sample comparison of both parsers is unchanged.
- **Cushion rows visible:** `matchCategoryForCaptureKey` differs from the editor lookup only for `MATCH_ONLY_CATEGORY_SLUG`; of the lane keys
  only `textiles.cushion` changes, so no other row appears. Hidden-row rules (0 products, no slug) still apply (test updated accordingly).
- Chip id `pend-s-<uuid>` is 43 chars (< 64); `writePendingEntries`/`sanitize` keep `key` and `placedKeys`; repeat hand-off, remount and replay are covered.

## SHOULD

**S1. A refused chip never reaches the carrier again (dead end after the first tap).** `editor.store.ts:3167-3173,3210,3663`.
`carrierWarned` is added on `notReplaced`/`cannotCarry` and from then on `placePendingPlacement` skips the lookup (`!carrierWarned.has(id)`), so
the second tap, and every later one until reload or chip removal, opens the plain host pick. The main real sequence is: tap before the AUTO apply has
replaced the carrier, read "Once {{carrier}} yerine bir urun yerlestir", the apply lands, tap again, and get the host pick instead of the carrier
placement. The test (`PendingPlacementsTray.test.tsx`, "second tap opens the host pick") pins this.
Fix: keep the warned flag only to decide whether to *notify*. On a warned chip, re-run `planCarrierGuest`; place if `ok`, else fall to the host pick
without a second note. Add a test: warn, add the replacement host (edit + item), tap again, expect a `MANUAL` guest on it.

**S2. The carrier path is dead code in this commit.** `carrierPlacement.ts:138,153`: `setCarrierLookup` and `setOnKeyPlaced` have no caller outside
tests (`git grep` on the commit). Every keyed chip therefore takes the host pick, `carrierPending` never shows, and the `accepted` decision the
spec (3, S2 of the architect review) requires is never posted. Presumably the in-flight `match/*` work wires them; make that an explicit merge gate:
one store-level test that goes through the real wiring (proposal `surface[]` in, guest on the replacement out; and decision PATCH called once for a
carrier placement and once for a host-pick placement), so the default `() => undefined` cannot ship silently.

**S3. Test that cannot fail: per-axis scaling.** `carrierPlacement.test.ts:126-135`. Sofa 2.2 m box, 1.8 m product, local x = 1.0: scaled 0.818 gives
3.818, unscaled 1.0 gives 4.0, and the clamp (`SURFACE_OVERHANG` is 0.02, not the 0.05 in the test comment) takes both to 3.72. The assertions
(`<= 3.75`, `> 3.5`) hold with `sx` removed. Fix: use local x = 0.5 (scaled 0.409, unscaled 0.5, both inside the clamp) and assert
`position.x` is `3 + 0.409` within 1e-3; add a depth-axis case.

**S4. Test gap: the rotation delta is never non-zero.** `carrierPlacement.test.ts:97,116`. Both "rotated" tests set `hostRot === boxEffectiveRot`
(0.5/0.5 and 0.3/0.3), so `delta = 0` and the carry's sign (`:116-123`) is untested; a swapped sign would pass everything. The algebra is right
today, but this is the formula the spec asked to be pinned. Add: box rot 0, host rot pi/2, local `[0.3, 0.1]` expects `x = hx + 0.1`, `z = hz - 0.3`;
and box rot 0.4 + `move.dRotationY` 0.3, host rot 1.2 (matcher or user turned it afterwards).

**S5. Hand-off cap starves later classes.** `surfaceLane.ts:260` `out.slice(0, SURFACE_PICK_MAX)` after up to 3 keyed chips per class. Three picked
classes with 3 linked items each already use 8 of the 9; a 4th picked class is dropped silently, and the 3rd loses an item (previously every picked
class, up to 8, got one chip). Then `pendingHandoff` takes the incoming `place` product first and cuts again. Fix: allocate so every picked class
keeps at least one entry: `perClass = max(1, min(3, floor((8 - classesAfter) / ...)))`, or fill round-robin (first pass one chip per class, then
extras in row order until 8). Test: 4 picked classes, each with 3 linked items, all 4 products present.

**S6. `local` over 5 m silently drops the whole summary and every key.** `detectionSummary.ts:`(`local` max 5) with `surfaceLane.ts:240` returning
`undefined` for the entire summary on any schema failure. One long `storage` run (> 10 m) or one bad row removes all rows, `detectionSent` is false,
and the chips go unkeyed with no log. Fix: validate per row (`safeParse` each row, drop only the failing row or just its `carrierIndex/local`), and
`console.warn` once with the issue path. Same for a row whose class limit differs between the two tables (parity test exists, but the failure mode is silent).

**S7. Carrier host with several siblings: no overlap handling.** `planCarrierGuest` clamps each guest independently. After per-axis scaling, two cushions
near the same end of a shorter sofa both clamp to the same x, stacked; the host pick path avoids this through the spot list. Not a blocker (they are
valid, supported guests), but say so in the spec or nudge by `siblingDims` (as `onTopSpot` does at `editor.store.ts:4577`). Also unbounded ratio:
clamp `sx/sz` to [0.5, 2] so a degenerate 0.1 m scanned box cannot fling the offset 20x before the clamp.

## NIT

- N1. Key regex is loose in four places: `protocol.ts:43`, `pendingPlacements.ts:14` (web) use `s-[0-9a-f-]{36}` (matches `s-` + 36 dashes); the phone's
  `PENDING_KEY` is the strict UUID shape. Use the strict shape everywhere (spec section 2 says "exactly s- + the cluster UUID") and give it one export
  shared with the P3 decisions. Harmless today because the phone lowercases ids at `normalizeSurfaceSuggestions`.
- N2. `placedKeys` are forgotten after 30 days (`pendingPlacements.ts:65`) while the guest stays in the design; a later "Yerlestirilecekler'e ekle"
  rebuild can then re-add the chip. Same TTL as `handled` was in the spec; consider no TTL for `placedKeys` (cap 40 only), or also skip keys whose guest
  already exists (a SURFACE item with that carrier and product).
- N3. A user-removed keyed chip (`removePendingPlacement`, `editor.store.ts:3637`) records nothing, so a rebuild brings it back; record it as a
  `rejected` decision or at least as handled, if that is the intent of the P3 section 4 decisions.
- N4. `placeOnCarrier` returns `cannotCarry` for a WALL host, but the spec says the chip should say "replace the carrier first" and open the host pick
  on the next tap. The note ("cannot sit on the X") is acceptable; align the spec text or the copy.
- N5. Hand-off wiring in `capture-review.tsx:161-171` (keys only when `detectionSent`, `captureCarriers` recomputed after save) has no test; the
  unit tests cover the pieces. One Jest test on `surfaceHandoffItems(..., keyed=false)` exists, but not the screen path that passes `after.detectionSent`.
- N6. Remap test does not cover a level-source object in `convertedIds` (`level.convertedIds`); one case with `level` enabled would close the list.
- N7. `setSurfaceShown` is driven by the catalogue-count loading state: while the counts load the card shows no rows, so a Save in that window sends
  no summary and no keys (it degrades to the B2 unkeyed behaviour; acceptable, worth one comment).
- N8. The spec's "PLACE events logged" for carrier guests cannot be verified from this commit (no event emission in the web store diff); it presumably
  comes from the scene-diff path on save. Add one sentence of evidence or a test when the match wiring lands.

## Cross-checks done on the server half (not in this commit)

`rooms.service.ts:306-311` strips DETECTOR boxes only without a DETECTOR consent, and the phone already refuses to build the summary without the
same consent; if consent is withdrawn between the gate and the POST the strip changes the length and `resolveDetectionSummary` answers
`index_mismatch` (summary dropped, scan saved). The carrier `local` bound on the server (`half-size + 0.15`) is wider than the phone's 10 cm link
tolerance, so a valid link is never refused.
