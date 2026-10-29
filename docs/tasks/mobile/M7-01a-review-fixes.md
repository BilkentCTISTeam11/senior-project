# M7-01a review fixes (Code Reviewer)

Apply these to the uncommitted M7-01a work. Same rules:
- no new dependencies;
- no native builds;
- API e2e only via `/tmp/keyif-m7-api-e2e.cjs`;
- do not commit;
- do not restart servers.

Line numbers are from the review; re-check them.

1. **The simplify pre-filter drops whole runs of points** (`apps/mobile/src/capture/normalizeCapture.ts` ≈ 28–30).
   - It compares each point with its raw predecessor, so a run of points closer than 2 cm deletes everything after the
     first one, including the real corner that follows. A curved bay vanishes with no warning.
   - Replace the pre-filter and the 1° collinear rule with:
     1. merge consecutive points closer than 2 cm, comparing with the **last kept** point;
     2. a Douglas–Peucker simplification on the closed polygon with a **3 cm** tolerance, so tight curves become a few
        chord vertices instead of hitting the 40-vertex limit;
     3. the existing `ensureCounterClockwise` / `validatePolygon`.
   - Warn when the simplified area differs from the raw area by more than 2%.
   - Tests:
     - the review's semicircular-bay room (r = 0.5 m, 1.5 cm and 2.5 cm sampling) keeps the bay as chords, stays
       ≤ 40 vertices and keeps the area within 2%;
     - a window on the bay stays on a bay chord.
2. **Gate the entry card on loaded entitlements** (`app/rooms/new.tsx` ≈ 17). While `me` is loading or has failed,
   hide the card or show a neutral "Scan your room" without the Premium label, and do not navigate to plans. Test the
   loading state.
3. **Show the specific normalizer errors** (`app/rooms/capture.tsx` ≈ 49–56).
   - Give the normalizer typed error codes (`NO_FLOOR`, `TOO_COMPLEX`, `INVALID_POLYGON`) with tr/en messages:
     - "The scan did not produce a floor. Try again.";
     - "Room too complex; scan one room at a time.";
     - "The floor outline is not valid. Try again."
   - Map them in the capture screen; keep the generic message for other errors. No English literals in the
     normalizer output: return codes, translate in the UI. Do the same for the warnings (codes plus parameters).
4. **Consent loop with a stale `me` cache** (`capture-review.tsx` ≈ 45–47). On `CAPTURE_CONSENT_REQUIRED`:
   - invalidate `['me']`;
   - return to the consent step with `router.replace` (not `push`), so there is no duplicate review screen in the
     stack.

   Test: 400 consent required, then the consent screen shows the checkbox, then a save with `consent: true` succeeds.
5. **Distance limits in the normalizer** (≈ 136–172, 188–210).
   - Assign an opening to a wall only if its centre is within **0.3 m** of that edge's line segment (plus parallel ≤
     10°); otherwise drop it with a warning.
   - Keep captured objects only if their centre is inside the polygon (or within 0.2 m of it); otherwise drop them with
     a warning.

   Test: a two-floor scan whose hallway door and objects in the other room are not imported.
6. **Tests that would pass with the feature broken:**
   - add a jest fixture with a 45° object in a room whose alignment rotation is non-zero and does not cancel it, and
     check that `footprintCorners` matches the expected corners;
   - in `capture.spec.ts`, also assert that the editor viewport mounted the proxy mesh, using a `data-testid` or an
     exposed debug count the editor already offers (if there is no clean hook, say so and keep the store assertion).
7. **Accepted, document only** in `M7-01a-verification.md`:
   - concurrent first captures can create two active CAPTURE consent rows (harmless; no migration now);
   - the atomicity test only covers failures before the room write.

Then run:
- mobile eslint / typecheck / jest;
- full `test:e2e:web`;
- the isolated API e2e (only if the API changed);
- `expo export --platform ios|android|web`.

Update `M7-01a-verification.md`. Report files and results.
