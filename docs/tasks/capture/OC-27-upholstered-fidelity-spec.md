# OC-27: DETAILED fidelity for upholstered, curved products (armchair run 4a58fb15)

Status: draft spec rev 2, 2026-12-20 (rev 1: 2026-12-17). An independent architect reviewed rev 1. Its verdict was "approve with
changes" for a smaller step 1 and "rework" for the A track, the order and the test set. Rev 2 applies all review items; the
appendix maps each item to where it is handled. Nothing is implemented. No paid run was made for this analysis.

## 1. Evidence

### 1.1 The armchair run

Local Mac test, main 25617b27c (OC-26 included). Run 4a58fb15-76d6-4b6b-83e4-2ccc51455cfe: READY, COMPLEX, claude-opus-5-5 high,
24 calls, 2.17 USD, 5 builds, finish accepted, Blender 6 views. It took 15 min 34 s from start to written render (14:54:18 →
15:09:52, TR time). Product: brown chenille tub armchair, 770×700×780 mm, 11 photos (09 is a fabric close-up, 10 a front-post
close-up). Evidence pack: `ai-server:~/renoda-photo-model-previews/runs-4a58fb15-….tgz`; it expires in the app on 2027-01-16.
Comparison page (photo | render | colour+UV demo): https://claude.ai/artifact/XGSrwQoRmv7ceyg9Qfy93h

Ruled out:
- Mac vs Linux. The same code reproduced both GLB textures byte for byte on Linux. A Linux Blender 5.2.2 render of the GLB matches
  the Mac views (mean |Δ| ≤ 0.003/255).
- Harness vs app. The good earlier comparisons came from the F0/OC-18 harness and from the in-app sehpa. The harness used a different
  (cream, winged) armchair, and its Opus runs never reached the swatch step; the sehpa has a flat walnut top. Neither exercised a
  fabric swatch on a dark, curved, upholstered product.

Owner's verdict (2026-12-17): the agent understood the product's curves from the photos, but turning that understanding into Sculta
parts fails. The model does not show the parts' structure, where and how they join, or their depth. The leg rising into the arm and
the back running backwards look very different from the product. The colour/UV demo does not fix this.

### 1.2 Presentation diagnosis (17 Dec, local Mac stack)

The owner reported three symptoms (2026-12-20):
- he waited about 15 minutes in the product and the model never arrived;
- he saw errors suggesting the Blender stage did not work;
- the product did not match the photos at certain curves and at the legs, and the colour did not match.

Source: Mac evidence pack `ai-server:~/renoda-photo-model-previews/sunum/` (DB rows, per-run logs, worker log, phone notes). Live
had no photo-model runs; its PHOTO_MODEL flags are off. All three runs were the armchair on DETAILED (sc-3).

| Run | Start | Started from | End | Duration | Cost | What the vendor saw |
|---|---|---|---|---|---|---|
| 0b6a2cec | 13:45:21 | phone | FAILED, AI_PROVIDER_AUTH | 8 s | 0 | "The model could not be built. The model building service cannot be reached right now. Try again later." (screenshot) |
| 0b4be2a5 | 13:54:04 | phone | FAILED, DRAFT_UNUSABLE | 17 min 57 s | 3.09 USD, 29 calls | The waiting line. The API saw no phone request after 14:04 (the pack's phone note; the request lines are not in the pack). The run ended at 14:12, so the failure never reached the phone |
| 4a58fb15 | 14:54:18 | web | READY; render 24 s | 15 min 34 s | 2.17 USD | §1.1 |

What happened:
- **Run 1, configuration.** The `.env` value was not a valid key. Every `AI_*` code reads as SERVICE_UNAVAILABLE for the vendor
  (`vendor-projection.ts:87-90`), although the runner classifies this one as CONFIGURATION (`run-state.ts:425`). The run-tagged log
  lines are a classifier WARN ("DEFAULT AI_PROVIDER_AUTH") and the refund. The runner's pause line (`photo-model.runner.ts:1384-1388`)
  names the code but not the run or the setting to check. No web admin page shows a failed run without an asset. So the operator
  saw an outage message and nothing actionable. This message is most likely what read as an "infrastructure/Blender error".
- **Run 2, the OC-26 measurement bug (fixed).** The API saw no phone request after about 10 minutes, and the cause is not
  confirmed. What the code rules out:
  - Not the 15-minute limit. The start POST carried `{"engine":"DETAILED"}` (content-length 21 in the API log). The run view carries
    `engine` (`vendor-projection.ts:579`) and the phone parses it (`photoModel.api.ts:83`), so `photoModelPollLimitMs` gave 30 minutes
    (`photoModel.api.ts:354-355`). Also, 14:04 is before even the 15-minute mark (14:09). This rules out the review's lead.
  - Not the app lock. `AppLockGate` draws a cover over the screen; it does not unmount the screen or its poll.

  Remaining candidates:
  - (a) The screen lost focus. `useFocusEffect` cancels the poll on blur (`GuidedCaptureScreen.tsx:553-566`), for example through
    the panel button's `router.push` (line 1351). It reads again only on refocus.
  - (b) The app went to the background (phone auto-lock). iOS suspends JS timers; the loop goes on when the app returns.
  - (c) A 401 whose token refresh failed. That ends the poll as `failed` (`packages/api-client/src/index.ts:94-118`; access TTL
    15 min). It would have shown the "cannot be reached" line and probably signed the user out, so it is less likely.
  - (d) The phone lost its connection to the Mac. It reached the API at a private 100.x address (100.117.71.126 →
    100.102.233.13:3000), which looks like a VPN path. The poll silently skips failed reads (status 0, 408, 429, 5xx;
    `photoModel.api.ts:384`), so the phone would keep showing the waiting line with no error until the 30-minute limit. This fits
    the owner's report (he waited and nothing arrived) better than (a) or (b), which need the screen left or the phone locked.

  The phone's next read was at 16:16, when 4a58fb15 was already READY. That fits (a), (b) and (d). The Mac `api.log` request lines
  (every non-health request is logged, `app.module.ts:68`) for `GET …/photo-model` from the phone, 13:54–14:20, with status codes,
  settle only (c). The rest depends on whether the app stayed open on that screen and on the phone's connection (owner decision 4).
  Had the failure arrived, its text would have been "A model could not be built from these photos. Try again with clearer photos.",
  which is misleading when the cause is ours.
- **Run 3** was started from the web and needed nothing from the phone.
- **Blender.** The worker log has no Blender or render error (0 matches). Runs 1–2 never reached the render. From 12:51 to 14:28 the
  worker ran from `pnpm --filter @keyif/worker dev` without `~/bin` on PATH. That process's PATH was not recorded, but `blender` was
  probably not resolvable, so a render then would have failed as BLENDER_UNAVAILABLE (ENOENT is a spawn fault, `convert.ts:52`;
  `photo-model-render.ts:87-94`). The worker was restarted at 14:29 and again at 14:35:50 with `~/bin`
  first (startup line: Blender 5.2.2 LTS), and run 3 rendered on it. The worker's "worker ready … blender: local" line
  (`main.ts:104`) states the mode only. A sculpt boot check exists (`main.ts:123-126`); a Blender boot check does not.

Conclusion: the "Blender errors" were run 1's configuration failure shown as an outage. The 15-minute wait was run 2, whose failure
never reached the phone. The quality complaints (curves, legs, colour) are run 3, covered in §2. The fixes are in step 0 (§3).

## 2. Findings

### 2.1 Structure and joints (owner's main complaint)

| Joint | Real armchair | Model (`final/source.py`) |
|---|---|---|
| Front post ↔ leg ↔ arm | One wooden piece from arm top to floor, fixed to the arm's FRONT face and flush with it. The fabric arm ends behind it with a welt line. It bends inward ~60 mm between arm top and seat bottom, then runs straight | A separate stick lofted from 3 rectangles at the outer corner of a fabric block. The block juts out beside and in front of it. It leans the wrong way (13 mm in at the top, 22 mm at the bottom). A "metal cap" box sits on top |
| Back roll ↔ arm roll | One continuous thick roll (~100 mm) wrapping back and arms, rising smoothly from arm front to back | A circular tube (r 66) swept along the traced rim curve, added into a carved shell. The top of the back is a thin hard edge. The arm is a flat-topped rectangular block (arm cutter) |
| Inner back ↔ arms | One continuous curved inner wall | A ledge where the roll meets the cavity cut |
| Outer shell / back | Smooth half-cylinder narrowing downwards. The bottom edge rises towards the back and overhangs the back legs | Faceted loft with a straight sloped top line, a hard back corner and a back-bottom chamfer |
| Seat ↔ inner wall, seat front | The cushion meets the wall with a soft crease. The rounded front edge is flush with the posts | A box between two flat walls, with a flat vertical front set back from the posts |
| Front silhouette | Tapered and curved. The analyst's estimate is bottom:top 0.82: a thresholded pixel-run ratio on photo 00 (`a4/mine/rows.py`), without perspective correction | Straight taper. The agent read 770→724 (photo 0) and 770→715 (photo 4). Per the review the build matches them; the taper table has no shell row to show it (§5.6). Which reading is right stays open until the silhouette is annotated (§5.6, §10.2) |

Cause, corrected:
- The agent did trace and follow curves. `measure` takes profiles of 8–200 points in mm (`agent-prompts.ts:65-66,99-108`). This run
  traced `rim_top` and `plan_outline` (9 points each). `final/source.py:21` uses `rim_top` verbatim, and the roll is
  `tube(path, r=66)` (`source.py:55`): a circular sweep along that curve. The code keeps only each profile's point count
  (`agent-gates.ts:65`), so nothing checks that a build follows a traced curve.
- What went wrong: the roll's cross-section (a 66 mm circle, not a soft roll merging into the back), the carved arm and cavity
  (giving the flat arm top and the ledge), and some readings (the post's lean, the metal cap).
- forma 0.4.6 has `sweep(profile2d, path3d, scale_end, twist, closed)` (`sculta-0.4.6/crates/forma-lang/src/lib.rs:104`), but the
  agent's language text names it only as an inspect topic (`infra/vendor/forma/spec-0.4.6.txt:13`). No signature reaches the agent.
  `bevel`, `smooth` and `subsurf` are in that text; none was used.
- Contacts are checked: PART_INTERSECTION, NEAR_GAP and DISJOINT are reported, and the agent is told to fix gaps
  (`agent-loop.ts:1391`). What is missing is the *meaning* of a placement: which face a post sits on, and which parts must read as
  one surface.

Review and decisions in the run:
- The reviewer (4 calls, Opus high, 0.35 USD) answers per part ("exists, size ok") and has no joint or silhouette questions. It missed
  the flat arm fronts, the flat seat front and the ledge.
- The reviewer correctly claimed an inward bend in the post. The agent rejected it after a verification zoom that started right of
  the bend. It applied the doubtful metal-cap claim (responses: apply 2, reject 1).
- Build 5, which added the caps, was never reviewed: only 1 of the 2 checks was used.

### 2.2 Fabric colour (code + agent choice)

- The agent's declared colour was right: ΔE00 1.5 from the seat in photo 00, L* 22.8.
- The swatch came from close-up photo 09. There, auto-exposure lifted the fabric to L* 44.4. That is 3.8× in relative luminance Y, both
  from the L* values and from the tile's and the declared colour's sRGB means. Rev 1's 4.1× could not be re-derived and is withdrawn. The texture replaces the declared colour:
  baseColorFactor is set to white (`agent-finish.ts:263`).
- `flattenLighting` keeps the patch's own mean and rescales in encoded sRGB (`swatch-tile.ts:226-238`).
- The guards are too loose for dark colours: ΔE (kL=2) ≤ 12 and |ΔL| ≤ 22 (`swatch-tile.ts:48-55`). They compare the region against
  the material's colour after pins (`agent-finish.ts:131,156`). This run measured ΔL 21.62 and ΔE 9.66 (fabric), and ΔL 22.00 and
  ΔE 8.71 (wood).
- The render rig adds another +3 to +11 L*.

### 2.3 Cross-hatch (code)

- `boxUv`/`dominantAxis` ignore the face sign (`agent-finish.ts:282-298`). Seen from outside, the +x, −z and −y faces are mirrored;
  the 44°/142° pair in the render is that mirror. The vertex-split key is `v*3+axis` (`agent-finish.ts:334`) and has no sign either.
- The swatch's streaks run at 51°; on the product they run vertically (98–100°).
- Together these make a herringbone pattern with seams, repeating every 80 mm.

### 2.4 Wood (agent + rule)

- The post is 465–565 px wide in photo 10. The rule's floor is `SWATCH_MIN_REGION_PX = 600` (`agent-gates.ts:561`), scaled by
  short side ÷ 1536; these photos are 1536×2048, so it stays 600. The agent chose exactly 640×640 (x 390–1030, y 250–890), the size
  the sc-3 text advises.
- So the region took in background, fabric piping and a varnish highlight. The 49.6 mm repeat shows that grey band along every post.
- The 600 px floor and "640 x 640" are sc-3 prompt text (`agent-prompts.ts:127`; the finish tool's description is asserted at
  `agent-prompts.versions.spec.ts:55,58`; `GATE_TEXT.swatchSmall`). Changing them needs sc-4 (B3, §5.2).

### 2.5 What the previews show

- The build previews are forma renders in the declared colours, with smooth shading on the roll and edge lines (b5 `front.png`,
  `iso.png`). The problem is dark brown on dark brown: joints and steps are hard to read in orthographic views.
- `agent-loop.ts:1371-1380` only attaches the previews. The reviewer is told they are "flat-shaded … ignore lighting, gloss, texture"
  (`agent-prompts.ts:441`).
- Swatches are applied, and Blender renders, only after finish. No step sees colour or pattern on the model.

### 2.6 Vendor preview tab empty

Expected. The tab shows `product.images[0]` only, and the run's photos are a private evidence set. An optional UX item is in §7 (F9).

## 3. Step 0: groundwork and the presentation fixes (no AI cost)

| # | Item | Change | Done when |
|---|---|---|---|
| 0.1 | Pin sc-3 | Add sc-3 hashes at HEAD to `agent-prompts.versions.spec.ts`. It pins sc-1 and sc-2 only (lines 14-26), and sc-3 was edited in place four times (`agent-prompts.ts:2-6`). From here on, any text change is a new version | Hash test green |
| 0.2 | Ordered prompt versions | `sc2()`/`sc3()` are equality checks (`agent-loop.ts:488-489`), so an sc-4 run would silently lose every sc-3 gate. Replace them with an ordered predicate (`atLeast(run, 'sc-3')`) | A test that every sc-3 gate stays on for an sc-4 run |
| 0.3 | Offline re-finish harness | See below. Re-finishes a stored build without AI calls; fixtures stay outside git | It reproduces both hashes with unchanged code |
| 0.4 | Blender boot check | At worker start, per `BLENDER_MODE`: `local` runs `blender --version` (20 s timeout); `docker` inspects `BLENDER_DOCKER_IMAGE` and runs `blender --version` in it; `runner`: `blender-runner/` has no health or version call today, so either add one or log "not checked"; `off` logs that. Log `blender boot check passed {mode, version}` or `blender boot check failed {mode, err}` (a missing binary makes a render job fail as BLENDER_UNAVAILABLE, `photo-model-render.ts:87-94`), like the sculpt check (`main.ts:123-126`). It never stops the process or changes job behaviour | Worker test for each mode; the Mac startup line shows it |
| 0.5 | Operator-visible CONFIGURATION reason | (1) When a run fails with a CONFIGURATION code (`run-state.ts:425-430`), log one ERROR line with the run id, the code and the setting to check (AI_PROVIDER_AUTH → the provider key; AI_NOT_CONFIGURED → the AI settings; AI_MODEL_UNPRICED → the price table), never a value. (2) At API start, log whether the AI key is present and well-formed (no provider call). The vendor text stays as it is (owner decision 5) | Unit tests; a bad key on the dev stack gives both lines |
| 0.6 | Mobile poll | Whatever the cause: after repeated failed reads (start: 4 in a row, about 10 s) show a "cannot reach the server, still trying" line, and show "last checked hh:mm" so a stale screen is visible. After the cause is confirmed (§1.2, owner decision 4): for (a), a notice when a run ends while the screen is not open; for (c), handle the refresh failure | Jest: repeated transient failures, blur then refocus, refresh failure |
| 0.7 | Keep fixtures | Copy run 4a58fb15's evidence (expires 2027-01-16) and a sehpa run's evidence into a private fixture folder before they are purged | Needs the owner's OK (decision 2) |

**Re-finish harness (0.3).** There is no in-app path that re-finishes a READY run.
1. `runAgentFinish` (`photo-model-builder.ts:90`) → `finishAgentGlb` (`agent-finish.ts:122`) with:
   - glb = `builds/b5/wmxriqxpc-1/out.glb`. Not `final/build.glb`: its factors are already white, so the guards would compare
     against white.
   - swatches = `draft.swatches` with the bytes of photos 09 and 10.
   - minEdge = `swatchMinimums({1536, 2048}).edge` = 512 (`agent-gates.ts:571-574`).
   - maxBytes = `PHOTO_MODEL_GLB_MAX_BYTES` (6 MiB, `packages/jobs/src/photo-model-keys.ts:25`).
   - pins = [], metals = [].
2. Worker: `readGlb` → `normalizeGlb` → `writeGlb` (`apps/worker/src/glb.ts:49,652,54`, as `photo-model-jobs.ts:410-414`).
3. Render with `renderPhotoModelViews(glb, {0.77, 0.70, 0.78}, signal, 'DETAILED')` (`photo-model-render.ts:59`), or `render.py views
   768 48 0.77 0.7 0.78 look=detailed`. Not the CLI `photo-model render`: its `RenderOptions` has no look (`render.ts:14-23`).

Unchanged code must give `31cd83ae…` (`final/build.glb`) and then `4863b907…` (the version's GLB) before any B1/B2 result counts.
The harness verifies B1 and B2 only; B3, A5 and D1 need new calls or offline preview renders.

### 3.1 Vendor wording (decision 5): released 2026-12-20

The owner decided decision 5 on 2026-12-20: the DRAFT_UNUSABLE text stops blaming the photos, and test stacks may show a
configuration reason. The proposed sentences (web formal, mobile informal "-sin") shipped held in df9f72640. **The owner
approved them as proposed on 2026-12-20** ("bütün hepsini onaylıyorum"), so both flags are now true in
`apps/web/src/lib/unreadSentences.ts` and `apps/mobile/src/objectCapture/unreadSentences.ts`:

| Flag | Key (web `vendorPhotoModel.` / mobile `objectCapture.photoModel.`) | Shown when |
|---|---|---|
| `BUILD_FAILURE_SENTENCE_RELEASED` | `run.buildFailure.couldNotBuild` | the run's reason is COULD_NOT_BUILD |
| `CONFIGURATION_REASON_SENTENCE_RELEASED` | `run.buildFailure.configuration` | the API marks the run `failureClass: "CONFIGURATION"`, which it does only with `PHOTO_MODEL_TEST_STACK_REASONS` on (a test stack, refused under `NODE_ENV=production`). Never inferred from the reason |

- The mobile vendor-build key list already held both keys (under the approved `objectCapture.photoModel` prefix), so its
  snapshot does not change. The web has no such key list.
- Same approval: on the phone, "Tekrar dene" for a COULD_NOT_BUILD run now starts again on the same photos
  (`failedReasonAction` → `again`, which goes through `pendingRowAction`: our set still live → start, otherwise the grid).
  It no longer opens the photo grid, because the new sentence no longer blames the photos. PHOTOS_UNREADABLE still opens
  the grid. The web has no reason-based action; after a failed run its start card starts again on the same set.

## 4. Step 1: B1, B2 and D1

No sc-1..sc-3 prompt bytes change. B1 and B2 still change behaviour for enrolled sc-1..3 runs: the swatch guards also run in the
build loop (`agent-loop.ts:1987`), and revisions re-finish with their base's swatches (`agent-loop.ts:1632,1670`). So both sit behind
a recorded finish version.

### 4.1 Finish version

- `buildReport.finish.version`: `f1` is today's finish, `f2` is B1+B2. The setting defaults to `f1`.
- `f2` applies to new runs only. A revision keeps its base version's mode, so revising an approved `f1` version keeps its colour and
  grain.
- `f2` is enabled only after the owner signs off re-finished armchair and sehpa renders from the harness (decision 1). For production
  it is tied to sc-4.
- Under `f2`, the sc-2/sc-3 revision sentence "A swatch is the photo's colour on the model, not the material's"
  (`agent-prompts.ts:399`) becomes inaccurate. This is harmless: it still leads the agent to a swatch near the new colour. sc-4
  corrects it. OC-25's "revision colour wins over the hint": the reference is the material's colour after pins (vendor colours become
  pins, `agent-loop.ts:1666`), so `f2` should agree with it. Whether the OC-25 revision colour reaches finish as a pin or only as
  the agent's declared colour is to confirm in implementation; the review flagged this interaction.

### 4.2 B1: normalise the swatch's luminance

| Aspect | Rule |
|---|---|
| Reference | Step 1: the material's colour after pins. That is what the guard already compares against (`agent-finish.ts:131,156`), so vendor pins come free and no prompt changes. sc-4: a code-measured overview region. Take a trimmed mean (20–80 % luminance percentiles) over ≥2 overview photos on a lit, camera-facing surface, never the close-up. Keep the declared colour as a cross-check: when the two disagree by more than ~ΔE00 10, limit the gain and log it |
| What changes | Luminance only. Scale the tile so its mean relative luminance Y equals the reference's Y, and keep the tile's own hue and chroma; the close-up's hue is usually better than the agent's typed RGB, while auto-exposure breaks luminance. A tile whose hue or chroma is far off is refused by the guard below, as today |
| Where | Inside `textureOf` (`swatch-tile.ts:427`), after `flattenLighting` and before the JPEG encode. Work in linear light: `flattenLighting` rescales in encoded sRGB (`swatch-tile.ts:229-236`), so decode, scale, re-encode. The analyst's `fixglb.mjs` worked on a decoded JPEG; the real code must not copy that |
| Clipping | When brightening, if more than 1 % of pixels would clip in any channel, cap the gain at that point and log it |
| Multi-colour fabric | Match the mean only, which keeps pattern contrast. A bimodal region (two luminance clusters, each ≥20 % of pixels; e.g. stripes, tweed, or a patch half on the floor) is not normalised, and the `f1` guards apply to it. This also keeps catching OC-21's cream-chair patch that lay half on the floor (ΔL 30.2) |
| Guards (`f2`, unimodal) | Before normalising: a wrong-patch guard on the luminance ratio region Y ÷ reference Y, start 0.2–5×, plus a hue/chroma guard (ΔE00 with kL=4, start ≤ 12). After normalising, the absolute ΔL guard would pass trivially and is dropped. A guard of 0.6–1.6× applied *before* normalising would refuse this run's fabric (3.8×) and the sehpa (+19.3 L*) and leave flat colour, so it is not used |
| Calibration | Before enabling: the armchair fabric and wood, the sehpa walnut, and the OC-21 refusal fixtures (the good walnut at +15.1 L*; the wrong patches at ΔL 30.2–58.7, `swatch-tile.ts:51-55`) |
| Record | Per swatch in `buildReport.finish`: reference source (declared, pinned or measured), Y ratio, gain, clipped share, bimodal flag, guard values |
| Risks | Dark or shadowed regions (L* ≈ 23) are noisy, so use trimmed means and several photos once the reference is measured. One declared colour cannot describe a multi-colour fabric (handled above). The sehpa: normalising to its declared colour darkens it by ~19 L*. That is direct evidence that the declared colour is not always what the owner approved |

Linux demo (analyst, indicative only): fabric ΔE00 24.9 → 8.1, wood 22.9 → 7.7. Work: 1–1.5 days.

### 4.2a B1 revision after the owner's review (20 Dec)

The owner rejected the first `f2` renders: both products too dark, the armchair grey-black instead of brown. Measured
offline (texture means; photo regions hand-picked on overview photos, sRGB → CIELAB D65):

| Material | `f2` tile L* / C* | Declared L* / C* | Overview photo L* / C* / h | Cause |
|---|---|---|---|---|
| Armchair fabric | 22.7 / 6.1 (render 25.4 / 4.5) | 22.8 / 15.9 | 19–20 / 13–16 / 42–48° | Luminance hit; chroma lost |
| Armchair wood | 17.7 / 8.4 | 17.7 / 18.3 | 31–50 / 18–21 / 67–71° (posts, legs) | Declared colour 15–30 L* too dark |
| Sehpa walnut | 12.4 / 9.8 | 12.3 / — | 21 / 19 / 61° (apron, photo 02) | Declared colour ~9 L* too dark |

Two separate defects:

1. **Luminance only is wrong.** A scalar gain in linear light keeps the tile's chromaticity. The fabric close-up is
   auto-exposed to mid-grey and washed out (R:B ≈ 1.3 against 2.3 in the overview), so darkening it gives a dark grey.
   Lab chroma falls with the gain (9.8 → 6.1). The assumption in §4.2 ("the close-up's hue is usually better") is false
   for this close-up.
2. **The declared colour is not a reliable reference.** It was right for the fabric and 10–30 L* too dark for both
   woods. B1 hit its target exactly; the target was wrong.

The f1 Blender look is not the cause: the f1 render matches its tile (L* 45.5 against 45.9). D2 stays out.

**Revised rule (replaces "Reference" and "What changes" above):**

| Aspect | Rule |
|---|---|
| What changes | The tile's mean colour, not only Y. Per channel in linear light, gain_c = ref_c ÷ mean_c (a diagonal transform), so the texture keeps its relative variation and the mean equals the reference in L*, a* and b*. Clipping rule as before (1 %, capped and logged). Refuse to normalise (keep f1 colour, log `GAIN_OUT_OF_RANGE`) when any gain is outside 0.1–8 or max/min gain exceeds 4 |
| Reference, in order | (1) a vendor pin (exact colour). (2) A **measured overview colour**: the swatch gains an optional `colourRegion {photo, x0, y0, x1, y1}` on an overview photo (never the swatch's own close-up), on a lit, camera-facing, single-material surface of that material; the code takes the mean of the pixels between the 20th and 80th luminance percentiles. (3) Nothing: without a pin or a region the swatch is **not** normalised (f1 colour; B2 still applies). The declared colour is never the target |
| Cross-check | Declared vs measured ΔE00 (kL = 1) is recorded; above 15 it is logged as `DECLARED_FAR` (the agent misread the colour; the measured value wins) |
| Region guards | The region is at least 48 × 48 px and at most 15 % of the photo; a bimodal region (§4.2 test) or one with > 2 % clipped pixels is refused (`REGION_MIXED`, `REGION_GLARE`) and the swatch is not normalised |
| Who gives the region | The agent, in sc-4 (finish tool text and schema; §5). sc-3 runs give no region, so under `f2` their colour is f1's. The harness takes `--colour-region <material>=<photo>:<x0>,<y0>,<x1>,<y1>` to inject what the agent would give |
| Record | Per swatch: reference source (`pinned`, `measured`, none), region, measured colour, declared ΔE00, gains, clipped share |

Prototype (scratch, per-channel gain on the `f2` textures; regions picked by hand):

| Material | Measured reference (sRGB) | Tile after L* / C* / h |
|---|---|---|
| Armchair fabric | 66, 41, 32 (seat and back, photo 00) | 19.4 / 14.9 / 46° |
| Armchair wood | 117, 90, 65 (posts and legs, photo 00) | 40.4 / 20.1 / 68° |
| Sehpa walnut | 71, 46, 27 (apron, photo 02) | 21.4 / 19.2 / 61° |

The owner judges the renders of this rule before `f2` is enabled (owner, 20 Dec).

**Architect review of 4.2a (20 Dec) — binding corrections; where they differ from the tables above, these win:**

1. **Guards follow the outcome.** The loose f2 guards (Y 0.2–5×, kL = 4) apply only when the tile *will* be normalised.
   The gains, region guards and `GAIN_OUT_OF_RANGE` are computed in the verdict (before a candidate is accepted), not in
   `textureOf`. When nothing is normalised (no reference, region refused, gain out of range) the f1 guards apply
   unchanged. The build-loop guard (`agent-loop.ts`, runs with no pins) uses the same reference rule.
2. **Gain bounds.** Darkening is harmless: no lower bound per channel beyond 0.02. Brightening is bounded at 3× linear per
   channel, and max/min gain ≤ 6. One guard set per reference type (pinned, declared-this-round, measured), stated as
   constants with tests at the edges (fabric vs measured: Y ratio ≈ 4.97, blue gain ≈ 0.13).
3. **Region measurement.** Minimum *area* (≥ 600 px at a 1536 short side, scaled), no minimum side, so a 20 px post fits.
   Erode the region by 15 % of its short side (at least 2 px). Refuse a second luminance cluster ≥ 8 % (`REGION_MIXED`).
   Median of pixels between the 30th and 70th luminance percentiles, in linear light. Per material, 1–3 regions on ≥ 1
   overview photo; with ≥ 2 regions a spread guard (ΔE00 ≤ 8 between region means, else the median region, logged).
   Restated wood evidence: tight boxes on the legs of photo 00 read L* 23–27; the declared 17.7 is 6–10 L* too dark (not
   15–30), and the prototype's 40.4 was 13–17 L* too light because its boxes caught floor and highlights.
4. **Reference order (OC-25 revisions).** pin > a colour released or changed by a revision in this round (the declared
   colour, explicitly chosen) > measured > none. `finishSwatchesOf` must carry the region.
5. **Colour region field.** Name `colour_region`, per material (`colour_regions: [{material, photo, x0, y0, x1, y1}]`, at
   most 3 per material), in ORIGINAL pixels, covered by `overviewFrameSuspect`. The frame warning refuses `finish` only
   beside a region problem (out of bounds, or a measurement refusal); an in-bounds region that measures cleanly is never
   refused for it. A region problem refuses `finish` at most once per material, never near the round's end and within the
   swatch guard's two refusals; after that the region is left out and recorded. It cannot enter sc-3 (tools hash pinned):
   it is the first part of sc-4 (`sc-4a` = sc-3 + colour regions + `maxToolsJsonBytes` 12,288), built and verified before
   the A track. The internal type and the harness (`--colour-region`) carry it now.
6. **One domain.** Region means, tile means, gains and G1 are all in linear light. The tile pipeline stays float from
   `flattenLighting` to one final quantisation; the clipping cap scales all three gains by one factor.
7. **Verification moves.** Colour cannot be judged on sc-3 paid runs (no region ⇒ f1 colour). Offline: the owner judges
   *harness* output (not the scratch prototype). Paid (owner approved 5.8 USD on 20 Dec): run on `sc-4a` with `f2` and
   D1 on, armchair ×2 + sehpa ×1, after the owner signs off the harness renders.
8. **G1.** Replace Δh with ΔH* (or a C* floor of 8 below which hue is ignored). Annotated regions are drawn by someone
   other than the code under test, on photos other than those the agent used where possible.
9. **Render check.** The harness review adds a hand-masked render-vs-photo reading (L*, C*) per material, and records
   each overview photo's grey-world cast (the per-channel gain imports a room's cast, e.g. the sehpa's cool room).

### 4.3 B2: sign-aware box UVs and grain alignment

- **Sign.** `dominantAxis` also returns the sign. `boxUv` flips u on the +x, −z and −y faces so the tile reads the same from
  outside. The vertex-split key includes the sign (`v*6+axis*2+sign` instead of `v*3+axis`, `agent-finish.ts:334`). This applies to
  every material, grain or not.
- **Measuring the angle.**
  - Measure on the raw patch after `flattenLighting` and before the cross-fade: the 20 % band and the tile seams add 0°/90° energy.
  - Apply a Hann window and a band-pass (difference of Gaussians) to remove lighting and the 8×8 JPEG grid.
  - Compute the structure tensor on a 3×3 grid of sub-windows and take the circular median of 2θ.
  - Accept the angle only if coherence ≥ ~0.25 (calibrate) and the sub-window spread ≤ 15°. Detect twin orthogonal peaks (a weave).
  - The analyst's `orient.mjs` used one unwindowed tensor over the whole patch; that is not the method.
- **Target direction** comes from rules, not from an overview region, because perspective and curvature distort an overview reading.
  - Wood runs along the part's long axis (mesh principal axis or box).
  - Fabric streaks run vertical on vertical faces and front-to-back on horizontal ones.
  - An optional sc-4 grain field per material may override the rule.
- **Rotation.** The close-up's camera roll is unknown, so the measured angle (51° here) only tells how far to rotate the tile
  towards the rule. Rotate in millimetres before dividing by `repeatMm`, because repeats need not be square.
- **Isotropic textures** (low coherence or twin peaks: bouclé, velvet, leather, plain weave) get no rotation and record `grain:
  none`; the sign fix still applies.
- **Left for later.** Seams remain where the dominant axis switches on a curved shell (visible in the demo's back_left zoom). A
  cylindrical projection about the part's axis could fix that; it is not in step 1.

Demo: 44°/142° → 85–90°. Work: 1–1.5 days.

### 4.4 D1: room for a COMPLEX call

One call in this run hit 16,000 output tokens (0.3549 USD, 176.7 s) and was lost. Its scope:

| Piece | Today | Step 1 |
|---|---|---|
| Client cap `AI_CONVERSE_LIMITS.maxTokens` (`ai.types.ts:300`, enforced `ai.client.ts:1079`) | 16,000; a larger request is AI_REQUEST_INVALID and ends the round | 20,000 |
| COMPLEX `maxTokens` (`agent-tier.ts:70`) | 16,000 | 20,000 |
| Round reserve (`run-state.ts:547`), tied to the client limits by `ai.client.converse.spec.ts` | 820,000 µUSD = 100k prompt written to cache (0.50) + 16k output on Opus (0.32) | 900,000 µUSD (20k output = 0.40 at 20 USD/MTok) |
| COMPLEX `timeoutMs` (`agent-tier.ts:70`) | 240,000. 16k took 176.7 s, so 20k ≈ 221 s | 300,000. Check that the build and row leases still outlast the longest call deadline (`photo-model.runner.ts:313`) |

Thinking: per the review, the lost output was all thinking. The stored transcript keeps only the cut-off note (`t-3-rcutoff`).
claude-opus-5-5 cannot cap thinking: a thinking budget and disabled thinking are both rejected. Its levers are effort, `max_tokens`
and the advisory task-budget beta (minimum 20,000). So 20k may only buy more thinking. Step 1 changes the limit, reserve and timeout,
and the verification runs count cut-offs per run. If cut-offs remain, the next lever is: after a cut-off, run the round's next call
at effort medium. A top-level effort change invalidates the message cache; the per-message effort beta avoids that (decide in
implementation). The worst-case call costs +0.08 USD (decision 3).

## 5. Step 2: sc-4 (after a no-AI spike)

### 5.0 Spike results (20 Dec) and binding changes

The spike ran (`OC-27-step2-spike.md`). A hand-written forma build of the target construction passes the strict checks at
771.8 × 699.8 × 780.0 mm (18,204 triangles). Its probes separate it from b1–b5 on contact (b1–b5 embed the post 58–65 mm
inside the fabric block) and on `continues_into` (revised form, needs a blind test); `flush_with` front does not separate,
`covers` fails the real chair. Clay previews cost 0.9–1.7 s per build. The spike doc's §7 is **binding** for 5.4–5.6
and §8 G2a, and wins over the text below where they differ. In short:

- **A1 / forma text:** document `loft` resampling to `segs` (pass `segs=128`, evenly spaced sections) and `sweep`'s
  section roll on a rising path (sweep a rising roll in separate pieces); `subsurf` only on swept/lofted primitives, level
  1, never on booleaned shells, no `crease=true`; rounding must not move a joint face by more than the joint tolerance.
- **Part identity:** plan parts are exempt from the worker's same-material union *and* from its "join them with add()"
  note (`sculpt-job.ts`, `agent-loop.ts`), not only from the prompt text.
- **A2:** `mounted_on` = contact at a's centre along the face normal, |gap| ≤ 5 mm, embedding fails; `covers` optional
  (arm caps only); a corner post = contact + `flush_with` on two faces. `flush_with` reads b on a parallel line 10–15 mm
  beside a, probes low (z ≤ 300 on this chair). `continues_into`: the seam is a curve (`rim_top` less the roll
  thickness), steps read on the union along the wall normal, window from 40 mm below the seam to 40 mm below the top,
  ≥ 5 probes incl. the curved corners, section width against the plan's roll width; a missing plan part is
  `JOINT_UNMET`. Tolerance 5 mm.
- **A3 / G2a:** no fixed 4 % gate. In-run A3 requires `front_silhouette` and `side_silhouette` profiles for curved
  products; the independent check uses matched cameras (`frame-camera.ts`) and independently annotated silhouettes,
  tolerance calibrated on the test set (§10).
- **§2.1 correction:** the post's "bends ~60 mm" and "bottom:top 0.82" were uncorrected pixel readings; corrected
  0.89–0.93, legs splay out ~15–28 mm.
- **Owner decision (open, not blocking):** a patched forma with a sweep up-vector would be a re-pinned GPL server binary;
  until decided, the pieces rule applies.

Implementation order for step 2 (each part reviewed and committed separately):
1. `sc-4b` text and part identity: forma text (loft/sweep/subsurf rules), plan parts exempt from union, A5 clay
   previews and the reviewer's clay wording.
2. A1: construction plan inside `measure` (profiles with `kind`/`part`, parts with `make`, `joints`), stored points.
3. A2 joint probes on the pre-union GLB (worker stores it or runs the probes), A3 in-run piecewise widths.
4. A4 reviewer joint/profile questions with structured regions; B3 narrow swatch regions.
`sc-4b` = `sc-4a` + these; selectable, not default; production requires `f2` as for `sc-4a`.

**Architect review of step 2 (20 Dec), binding; replaces the 4-part order above:**

- **Part 1 (ship first, then one paid run):**
  - forma text: loft `segs=128`, sweep pieces, subsurf rules, sink the roll into the wall, never two parts sharing a face
    plane (0.5 mm setback);
  - pieces named `<part>_<k>`, and checks run on the union of a part's pieces;
  - sc-4b drops "join them with add()" and "parts must touch or overlap" (`agent-loop.ts:1519,1525`);
  - worker contract: one optional enum in the sculpt payload (`mode: 'plan'` = same-material union off + clay
    previews), sent only on sc-4b runs, so sc-3/sc-4a payloads stay byte-identical. The worker deploys first. No new
    report enum values;
  - clay previews replace the three previews under the same file names (one clay tone per material); the reviewer text
    describes clay;
  - a plan-free embedding probe: a fabric surface in front of a wood part's face, inside the wood part's own box, means
    the part is embedded. Reported as a line on every build, refusing only at finish within `gateRefuses` and never near
    the end. `JOINT_UNMET`/embedding goes to the API build log (admin-only), not the worker's report.json;
  - the reviewer gets plain-text joint questions;
  - prompt ceiling: pruning replaces superseded build sources with a stub (they are stored under `b<k>/`); **withdrawn in
    §5.0e** (it edited earlier assistant turns);
  - sc-4b forbids `measure` and a build in one turn.
- **Part 2, only if the paid run misses:**
  - A1 plan in `measure` (profiles `kind`/`part`, `joints`; drop `make`). A bad plan field is dropped with a line, not
    a refusal;
  - persist the plan with the version so revisions can use it;
  - cap the stored points.
- **Part 3:** A2 contact/flush/continues_into on the shipped out.glb (with the union off it is the probed GLB; no pre-union
  GLB). `continues_into` reports only until validated blind. The reviewer's code list makes room for joints.
- **Part 4:** A4 structured reviewer regions; B3.
- sc-4b becomes enrolable only when its texts are final for the part being verified (each part bumps the version letter).
- **Budget:** the armchair run spent 2.17 of COMPLEX's 3.00 USD, and joint refusals cost rebuilds, so §5.5's "no AI
  cost" is wrong. The sc-4b COMPLEX budget is the owner's decision.
- **Gates:** G2a has no fixed tolerance (§5.0). Step 2 pass = the owner's judgment + the embedding probe and G2b on blind
  builds from a new run. The 4 % mentions in §8/§10 are superseded.

### 5.0b Owner review of the step-1b renders (20 Dec) and research3 findings

Owner: colour "more correct but does not look like the photo"; seat curves, leg-end joints, leg curve and outer back do
not match. Research (`scratchpad/research3/`, photo-00 camera fitted, others by eye):

- **Fabric specular veil (not covered before; finish/render).** The fabric material has only base colour + roughness
  0.9, so Blender uses F0 ≈ 4 %; on a dark tile (Y ≈ 0.026) the neutral reflection adds about as much as the diffuse
  colour (render +5–15 L*, −2–8 C*, ~6° redder). `temper_sheen` runs only in the FAST branch (`render.py:296`).
  Specular 0 brings the render back to the tile (shell back 27.3/10.9 → 20.1/15.9). D2 (−0.5 EV) darkens but loses
  chroma: wrong fix. **Addition (f2):** fabric-class materials get `KHR_materials_specular` (factor ≈ 0–0.25) in FINISH so the
  in-app viewer matches too; verify Blender's importer honours it, else temper in `render.py`'s detailed branch.
- **Lighting direction (owner sign-off).** The photo's upward faces are 7 L* lighter than the inner back; the render's are
  1.6 darker. One top light in `DETAILED_LIGHTS` restores the order but changes the approved sehpa look.
- **Texture scale.** Micro-contrast is fine; `repeatMm` 80 comes from the agent's unverified `widthMm: 100`. No change
  until a scale reference exists.
- **Seat (not covered).** Photo: crowned cushion, bullnose front rolling into a rail band with piping, post to post, arched
  rear edge. b5: flat pit floor between arm blocks; spike: flat slab. **Addition (part 2 / A1):** profile kind
  `seat_section` and cushion parameters (crown, front radius, rail).
- **Front post / leg end (covered):** §5.0, §5.5; the post-top cap is a reviewer question.
- **Back legs (partly):** raked at the shell's bottom edge; add ±z faces to `mounted_on` and a rake reading (`leg_edge`).
- **Outer back (shape not covered):** photo widths 1/.93/.86/.74/.66 at 0–90 % height vs b5 1/.96/.91/.84/.78 — the real
  back tucks in more, low down. **Addition (A1):** `back_silhouette` profile or `plan_outline` at ≥ 2 heights.
- **Matched clay views (addition, part 2):** clay previews rendered from the fitted photo cameras (`frame-camera.ts`) show
  these defects; the fixed 6°/16° views hide them.
- **G1b** is measured on the render, not the tile.


### 5.0c General cause: curvature has no place in the pipeline (owner, 20 Dec; research4)

The owner asked for a general fix, for every product: soft, curved forms (cushion crown, rounded edges, C-shaped legs,
distinct seat edge depths) were not even perceived. Research (`scratchpad/research4/`):

- **Representation (root).** A `measure` part row holds top/bottom width, height, z0, taper and one thickness
  (`agent-prompts.ts:63-82`); profiles are one planar edge, stored as a count (`agent-gates.ts:65,326`). The prompt lists
  seat and cushion under "every flat part" (`agent-prompts.ts:340`). In run 4a58, 38 of 102 table numbers describe two
  curves (both built verbatim); none describes a section, crown, edge radius or leg axis. The sehpa's scallop worked
  because it is exactly the one curve type the table holds.
- **Gates reward prisms.** `bandWidths` returns null for curved parts (`agent-taper.ts:143-170`); the reviewer gets boxes
  and widths. Flat-area share: b5 seat 0.79, posts 0.88; even the spike's seat 0.76 — the step-2 target fixes joints,
  not softness.
- **Feedback hides curvature.** Fixed orthographic previews; no DETAILED preview matches a photo camera.
- **Vocabulary.** sweep/bezier/nurbs are topic names only; the armchair's five builds used no curved operation.
- **Perception and budget** contribute (no zoom on the seat edge or leg before building; 2.17 of 3.00 USD spent).

**Mechanism (binding, replaces Part 2's "only if the paid run misses" and the `kind` list):**

- **A. Generic shape fields in `measure`, every part:** `axis` (3–8 centreline points, two views), `section` (rect,
  round, superellipse, traced), `crown_mm`, `edge_radius_mm` (read as ratios to the part's own thickness in one zoom; no
  camera). "straight / flat / sharp" are valid answers. Points stored; a partial-update form avoids resending the table.
- **B. Python helper prelude** (our code, prepended to the agent's program; no forma patch): `soft_block(w,d,h,edge_r,
  crown)`, `bar(axis, section, taper)`, `roll(path, section)`, encoding the spike's strict-safe recipes. Zero radius
  and crown give today's prism, so boxes and the sehpa are unchanged. A no-AI spike proves every helper passes strict
  across its parameter range first.
- **C. Per-part form checks from the GLB**, only for parts declared curved or soft: slice-centre deviation from the axis
  at ≥ 5 heights, flat-area share and edge radius against the row. Lines first, refusals later (shared gate caps, never
  near the end). Replaces in-run A3. The reviewer's questions become generic (axis, faces crowned, edges rounded).
- **D. Second: matched-camera overlay.** Cameras from the existing landmark bundle adjustment (`frame-landmarks.ts`) with
  marks the agent gives; the build's outline projected over each photo for the agent and reviewer. No Blender.
- **Later:** pixel traces to mm (after cameras); segmented-silhouette gate on the test set.

**New order for step 2:** Part 1 (done, product-neutral) → fabric specular (§5.0b, f2) → A + B (prelude spike first) + C
→ one paid run (owner-approved 5.8 USD: armchair ×2, sehpa ×1 as control) → D → Part 3 joint probes → Part 4.
Budget: more rows mean more output tokens; the COMPLEX budget (3.00 USD) is the owner's call after the paid run.

**Architect review of 5.0b/5.0c (20 Dec), binding; wins over 5.0c where they differ:**

1. A ships as a new version **`sc-4c`** (sc-3/4a/4b byte-identical). sc-4c rewords "every flat part" (`agent-prompts.ts:340`)
   so seat and cushion are not called flat.
2. Shape fields survive reload: extend `MeasureRow`/`rowOf`/`tableOf` (`agent-gates.ts:133-144`); axis ≤ 8 points; stored
   profile points ≤ 64 per profile (resampled); profiles gain optional `part` and `z_mm` (back tuck = `plan_outline` at
   heights, no new kind).
3. A bad shape field is **dropped with a line, never refused** (no `return no(...)`).
4. Partial update: optional `update: true`; rows merged by `part`, profiles by `edge`; the four lists not required when
   updating; row validation re-run on the merged table.
5. Fields: `axis` (3–8 points), `section` (rect | round | superellipse; `traced` later), `crown_mm` with `crown_face`
   (default top), `edges: {front, back, sides, top}` radii in mm (each optional, one default). Budget: sc-4b tools 8,422
   bytes; A estimated +0.9–1.1 KB within 12,288.
6. Prelude **worker-side**: optional payload field `prelude: 'p1'` beside `mode`, absent for sc-3/4a/4b; text is an
   immutable constant per id in `@keyif/jobs` with a sha test; id stored in report and version; never in `source.py`;
   run as prelude + `exec(compile(src,'program','exec'))`; stdlib `math` only, deterministic, golden tests; zero
   parameters reproduce today's primitive (sehpa GLB identical); pieces named `<part>_<k>`; prompt carries signatures
   only (≤ 600 bytes). The worker deploys first. Paid-run minimum: `soft_block` and `bar`; `roll` after the spike.
7. C needs a new `sliceAlong(mesh, point, normal)` returning per-loop centres (z-slices merge a C-leg's arms).
   Unreadable cases report "not read". Lines only in the paid run (start tolerances: axis max(5 mm, 10 % of section),
   edge radius and crown ±max(3 mm, 30 %)); flat-area share is a log line. Later refusals take ≤ 1 of the shared 8.
   Declared-curved rows naming a piece are checked per piece.
8. Fabric specular: `KHR_materials_specular` under f2 only for the soft class **excluding leather/suede**, roughness ≥ 0.7,
   no clearcoat; factor 0.25 (owner to confirm). Blender 5.2 importer maps it (Specular IOR Level = 0.5 × factor);
   three.js (web and the mobile WebView) honours it. f1 bytes asserted.
9. D is not fully deferred: the owner's pass criterion includes matched-camera clay views of the result from the harness
   (photo-00 camera fitted in research3), because C only checks the build against the agent's own reading.
10. Sehpa control: no shape field forced ("flat / sharp" accepted), zero-parameter geometry identical, output-token delta
    reported.

### 5.0d Helper prelude p1 in the DETAILED pipeline (20 Dec, implemented)

B (items 3, 6, 7, 9 of the review above) is wired in; no AI call was made. Spike evidence: `scratchpad/prelude-spike/`.

- **Text.** `packages/jobs/src/photo-model-prelude.ts`: p1 is the spike's `prelude.py` (the commented file, 39,544 bytes; the
  stripped copy saves 8 KB and nothing else, and no tool regenerates it) plus the notes, the runner and the rebind hint below,
  as a `String.raw` constant pinned by sha256 (`44cd4aaa…`, a test hashes it; a change is a new id). Every helper call of the
  spike's grids and fuzz (16,984) returns the same text as the spike's prelude; the 16 golden calls give `golden.json`'s bytes in
  the sandbox image (python 3.12), the production sidecar image's Debian python3 (3.11.2) and the host (3.14), and in the worker's
  unit test (`sculpt-prelude.test.ts`, host Python).
- **Payload, worker, report.** Optional `prelude: 'p1'` beside `mode`, sent only on `sc-4c` Python builds (sc-3/4a/4b and forma
  payloads byte-identical). The worker runs `photoModelPreludeProgram(id, source)` = the prelude + `_keyif_run('<source.py in
  base64>')`, which runs `exec(compile(src, 'program', 'exec'))` in the module's globals (tracebacks name `File "program", line N`).
  Base64 bounds the program: 64 KiB of source (its cap) is 87,384 bytes, so prelude + source stays under half of the step's
  256 KiB input cap whatever the characters; the cap still counts only the program, a defensive check reports `PYTHON_FAILED`
  instead of the adapters' `RangeError`, and the script cap (and the clay epilogue's check) applies to the printed script as
  before. The stored `source.py` is the agent's own (the API writes it; the worker never stores the prelude). `report.json` gets an
  additive optional `prelude` (python builds only; the strict v1 schema of the same package accepts it); the version's
  `buildReport.prelude` copies the chosen build's. **Deploy the worker before the API** (both schemas are strict).
- **Notes (item 3).** When soft_block's silent limits change a value the shape check reads, named() writes
  `# p1 soft_block <name> crown.<face>=<used>/<asked> edge.front=.. edge.back=.. edge.sides=.. edge.top=..` above the part (world
  terms as C reads them; on the spike's as-built grid the note's crown equals the effective crown in 1550/1550 cases, the front edge
  in 541/541). The API reads exact lines from the build's `script.forma` (`helperNotes`, capped, by part name; sc-4c with declared
  forms only): a limited value is checked against what the helper used and the agent gets `formLimited` ("built as 5 mm, not your
  12 mm"), also when neither value can be read; a reading that contradicts the note falls back to the table. A part built without
  named() has no note (checked against the table, as before).
- **Shadowing.** A guard, not a prompt line alone: a program that fails after rebinding `soft_block`, `bar`, `roll` or `named`
  gets one stderr line naming them; build's text also says "never reuse their names".
- **Prompt.** sc-4c's `build` description (first rounds and revisions: a revision's base source may use the helpers) carries the
  spike's signature text (566 bytes) and one line: use the helpers for soft or upholstered blocks, curved, leaning or splayed legs
  and rails, and rolled edges; zero radius and crown give a plain block; pass each through named(). Tools JSON 10,133 → 10,953
  bytes (limit 12,288). The sc-4c reviewer asks per part: axis straight or curved, faces flat or crowned, edges sharp or rounded
  against its row, and is told piece joint lines in clay are not defects. sc-4c re-pinned (tools, reviewer task, text; not
  enrolled before); sc-3/4a/4b pins unchanged.
- **End to end (real worker job, docker sandbox, `mode: 'plan'`, `prelude: 'p1'`).** The demo chair (`demo/chair.py`, the agent's
  program as written) gives the spike's `out.glb` byte for byte (sha256 `00bbf90c…`, 26,740 triangles, 15 parts; python 0.27 s);
  the script differs only by two note lines (both arms: crown asked 12, built 5). The sehpa's final `source.py` gives identical
  `out.glb` (`4dd6278b…`), `script.forma` and previews with and without the prelude.
- **Matched-camera clay views (item 9), dev harness.** `apps/worker/scripts/oc27-matched-clay.py` (Blender; not production):
  `blender -b --python apps/worker/scripts/oc27-matched-clay.py -- <out.glb> <photo.jpg> <sheet.png> [--cam az:pitch:H:D:fpx]`
  renders the GLB in the plan-mode clay tones from research3's photo-00 camera of the armchair pack (default
  `0:36:1.725:2.0:1200`) and writes [photo | clay | photo with the silhouette outlined] at 768 × 1024 per panel (about 3 s). It
  reproduces research3's b5 framing; the camera is a hand fit (b5's legs end ~10 px above the photo's feet), so the sheet is for
  shape and proportion, not pixels. Keep sheets outside git (vendor photo).

### 5.0e Review of step 2: fixes (20 Dec, implemented, no AI call)

Gated to `sc-4b`/`sc-4c` (unreleased; their system pins and sc-4c's tools pin re-taken); sc-3/sc-4a pins and behaviour
unchanged. Owner's condition: nothing new may stop a vendor getting a result.

- **Revision drift on pieces.** Under sc-4b+ `revisionDrift` unites the pieces of base and build (an edge re-swept as
  `roll_1..5` where the base had `roll_1..2` is one part, not two moved and three new); a family is united only when one side
  builds it in pieces and the other has pieces too, one `<x>_<k>` part, a part `<x>`, or none (otherwise both sides are read
  part by part, so uniting never enlarges a drift); the bound stays the base's raw part count; a part's or one of its pieces'
  name in `changed` covers it; the embedding and thickness filters expand a changed part to its raw pieces. This covers the
  passed check, the finish call and FINISH's re-check (DRAFT_UNUSABLE before). Revision rounds have no table, so the
  separate-rows rule below does not reach them (the base's `buildReport.measurements.parts` could carry it if wanted).
- **Measure with build.** The refusal is a gate of its own (`measureBuild`, one refusal, inside the total of eight), let
  through near the round's end and past half the round's calls while no build has passed; a build let through runs with the
  turn's table, as on sc-4a.
- **Separate parts named `<x>_<k>`.** A family the accepted measure table lists as separate rows (two or more member rows,
  none for `<x>`; names compared with case and separators folded) is never united as pieces; every check site and FINISH
  use the same table. Overlap is not required (roll
  pieces meet on a shared ring). The parts rule says separate repeated parts never take the `_<k>` ending.
- **Source stubs withdrawn.** Claude API docs (preserved thinking, history-editing check; applies to claude-opus-5-5 and
  claude-sonnet-5-5, which run adaptive thinking when `thinking` is omitted, as `converse` does): "Editing, reordering, or
  removing an earlier turn while keeping later ones - including deleting old tool results" invalidates every later thinking
  block, and "Where the check is enforced, a request that replays an invalidated block is rejected with a 400
  invalid_request_error, decided before any output"; "the token-counting endpoint runs the same check". Enforced by default
  for accounts created on or after 2026-08-31 (older accounts only when a request sets `block_binding`). The stub call is
  removed; image pruning is exactly as before. **Open (owner):** image pruning edits earlier tool results too, so on an
  enforced account any pruned round (all prompt versions) can get the 400. A 400 maps to `AI_PROVIDER_REQUEST` →
  `FINISH_OR_FAIL`: a round with a passing build finishes with it (forced), one without fails; the pruned transcript is
  already stored. Remedies to decide: check the account's creation date, or send `drop_block` (beta
  `thinking-binding-controls-2026-08-01`), or server-side context editing. Source sizes with the prelude: demo `chair.py`
  1,690 bytes against the hand-written `spike2/build/spike.py` 18,998.
- **Probe.** The sc-4b rule now sinks a swept edge into the soft part beneath it, never into a rigid part; the probe reads
  past a soft piece of a part (`<part>_<k>`) that a rigid part is inside by at most 20 mm (`EMBED_PIECE_SINK_MM`); it runs
  in try/catch (an error reads as not measured).
- **Update form (sc-4c).** Scales merge by photo and known side; a part's thickness rows are replaced together.
- **Deploy order.** Worker first (it must accept `mode: 'plan'` and `prelude: 'p1'`; both schemas are strict), then the API;
  set `PHOTO_MODEL_DETAILED_PROMPT_VERSION` to `sc-4b`/`sc-4c` only after the worker is deployed. **API rollback caveat:** an
  API that knows sc-4a but not sc-4b/sc-4c reads a stored `sc-4b`/`sc-4c` run as `sc-4a` (the version order puts them after
  it): its in-flight
  rounds continue on sc-4a's texts and checks without plan mode, and the changed system prompt also invalidates the round's
  earlier thinking blocks (the 400 above on an enforced account).

### 5.0f Paid run 1 results (20 Dec) and step 2b fixes (no AI call)

**Runs** (`sc-4c`, `f2`, prelude p1, test stack). Armchair 5e548f91: COMPLEX, READY, 2.39 USD, 22 calls (16 agent, 5 review, 1
precheck), 7 builds of which 3 failed in Python on helpers (a roll of 17 points; named()'s list joined as a string; a roll bent
to 44 mm where its section allows 53 mm). The only finish call came at round call 22, right after "Budget nearly used" (75 % of
3.00 USD). Sehpa control b608402b: 1.89 USD and 34 calls, against 0.76 USD and 18 calls for sc-3 (682e2dad). It escalated to
Opus after its second failed build (13 Opus and 11 Sonnet agent calls); 4 of its 7 builds failed.

**Findings and what changed.** Gated to `sc-4c` (unreleased, re-pinned: system, tools, text) and `f2`. The sc-3, sc-4a and sc-4b
pins are unchanged. f1 identity holds: the armchair pack gives `31cd83ae…` and its stored report.

1. **Fabric shipped flat, silently.**
   - The photo-9 close-up was 13.2 times the measured overview colour (45, 23, 20) in Y, over the measured bound of 10, so the
     swatch was refused with `SWATCH_COLOUR` (gains 0.12, 0.06, 0.05; ΔE4 8.2).
   - Fix (`f2`, measured reference only): no upper bound on the Y ratio (darkening). The brightening bound, the gain bounds and
     ΔE4 stay; `swatchLightnessRefusal` follows. This also changes sc-4a+f2, which is unreleased.
   - Harness on the paid run's own build: the fabric is now `APPLIED`/`NORMALISE` (repeat 56 mm, nothing clipped). The sehpa
     paid run re-finishes byte-identical (`ad978b2b…`).
   - Why the agent was not told: not a bug. The finish call came after the budget line, so `nearEnd` was true, and the finish
     call's swatch guard skips near the end by design.
   - Tests now hold both branches under sc-4c+f2: before the end, one refusal within the material's two; near the end, none, and
     FINISH keeps the flat colour.
   - **Owner decision:** in this run neither the swatch refusal nor the new form refusal (4) could have fired. If the budget
     line should not count as "near the end" for these refusals, that loosens the owner's condition, so it is left open.
   - Render against photo 00 (30–70 % band medians, hand-picked regions):

     | Where | L* | C* | h |
     |---|---|---|---|
     | Photo seat | 22.7 | 16.9 | 49° |
     | Photo inner back (the agent's colour region, in shade) | 11.2 | 12.9 | 35° |
     | Paid render, flat colour (owner (h): about a tone too light) | 27.6 | 14.9 | 54° |
     | Harness render, textured | 17.8 | 11.3 | 31° |
     | Harness render, region on the lit seat instead (`--colour-region fabric=0:600,1030,950,1130`) | 29.5 | 16.8 | 47° |

     The textured render is about a tone darker than the photo and redder, because the region sat on the shaded inside of the
     back. A region on the lit seat matches the photo's hue and chroma but renders about 7 L* light: the render relights a
     colour that already holds the photo's light. So no rule on which face to box was added (a "most lit face" sentence was
     tried and dropped on this evidence). Matching render lightness needs the reference de-lit or the render judged against
     the photo (step 3, C1); open.
     **OC-29 reverses this for hue and chroma:** sc-4c's finish now says a colour region lies on a lit face that faces up or
     toward the camera, never a recess, a shaded inner face or a highlight (`OC-29-detailed-cost-spec.md` §3). The lightness
     question stays open as above.
2. **Wood repeat 15.2 mm** = the agent's `width_mm` 38 for a 640 px region of a post close-up (about half the post's width),
   × 0.5 (a window) × 0.8 (the cross-fade band).
   - Fix (`f2`, every f2 run, sc-4a+f2 included): `SWATCH_MIN_REPEAT_MM`, wood 40 and fabric 20 on the shorter side, both sides
     scaled together. It is recorded as `repeatRaised {askedMm, minMm}`. Repeats seen before are untouched (wood 49.6, walnut
     160–200, fabric 56–80). Harness: the wood becomes 40 mm.
   - Never a refusal. The agent learns the rule from sc-4c's finish text. When a finish call is refused for another reason, a
     note rides along. An accepted finish has no answer to carry it.
3. **Helper limits.**
   - sc-4c's build text now states them: roll 2–16 points; bend radius ≥ 0.6 × the larger side for bar and about 0.7 × for
     roll; bar never turns back; named() returns a list (`lines += named(...)`).
   - Sizes: signature 720 bytes (the cap is raised from 600 to 720); tools JSON 11,556 of 12,288 bytes.
   - New prelude **p2**: p1 with refusals that say how to fix the call, and a runner note for the two TypeErrors of a helper's
     list used as a string (`expected str instance, list found`, `can only concatenate str (not "list")`); other TypeErrors get
     no note. All 16,984 grid and fuzz calls give the same output as p1, and the note line keeps its `# p1` form.
   - Recorded, not changed (p2 keeps p1's geometry): bar's straight tapered rectangle is a 4-corner loft at forma's default
     segs, which cuts a non-square rectangle's corners.
   - sc-4c sends `prelude: 'p2'`. **Deploy the worker first.** The API reads helper notes from any prelude.
   - Under sc-4c, the split-solids line no longer follows two Python failures (the paid run got it after a TypeError).
4. **Declared curvature not built.** The seat declared a 10 mm crown and built 0; its sides declared 10 mm and built 21.9;
   soft_block was never used.
   - Fix (sc-4c, first rounds): a declared crown ≥ 5 mm or edge radius ≥ 8 mm that the form check reads outside tolerance is
     listed under "Must be fixed before finish" on every build. It also refuses finish once (gate `form`, max 1, within the
     shared 8, never near the end). Never for a value not read, or one a helper limited.
   - The text names the part and suggests soft_block or bar, or a loft whose sections carry the values where no helper fits
     the outline (soft_block is rectangular; this seat is D-shaped), or correcting the row with measure.
   - The build text now says a part with a declared crown, rounded edges or a bent axis is built to them with the helpers, or
     with such a loft, never as a plain box.
5. **Sehpa regression** (checked on forma 0.4.6).
   - Builds 1–3 failed in the cut of a lofted apron ring by scallop cutters. The cut fails with plain 4-corner sections too, so
     the 128-point text did not cause it. Build 4's four extruded panels passed.
   - Build 5's thin lofted top intersected itself. A 12 mm square loft fails at half-width 306.740 and passes at 306.741. The
     sc-3 program's own top, rewritten as 128-point sections, fails the same way.
   - sc-3 lofted as well, so the sc-4b text did not introduce lofting. It did, however, offer only the loft recipe.
   - Fix (sc-4c rules): flat and straight-sided parts use box or extrude2d of the traced outline (panels as pieces). A thick part
     that tapers on every side is a 4-corner loft with segs=128: default segs cuts a rectangle's corners, and segs=4 gives a
     diamond. Never loft a thin part, and never cut a loft. Loft, sweep and the helpers are for curved forms.
   - Cost: the failures caused the escalation, and model choice is not changed here.

**Owner review (a)–(i):**

- (a) Colour and leg better: noted.
- (b) Thicker sehpa top: 25 mm (z 605–630) against sc-3's 12 mm (compared with the sc-3 build and review 1, not measured on the
  photos). The agent called the top's edge hidden and took a "typical" 25. Review 1 asked for about 20 mm; build 5 tried a
  lofted top and failed (5 above), so 25 stayed. Item 5's rules remove that failure; nothing else changed.
- (c) Angular scallops: the curve sampling is fine (3 mm and 2.5 mm steps, a monotone cubic). The traced half-profile itself is
  a steep straight flank (rise 29 mm over 19 mm) under a flat top, while sc-3's points traced a round arch. This is a reading
  issue, not a text cause; not fixed.
- (d) Seat too wide, flat walls: the seat is a vertical-sided block (±272 mm) between flat inner walls (measured on build 7:
  inner wall at x 266.6–269.6 for z 220–260 and 277.6 at z 305). It pushes 2–6 mm into the walls low down, and its rounded top
  leaves a gap of about 16 mm at z 305. Its crown and side radius are now held (4). Joints between two soft parts are not
  probed (Part 3).
- (e) Post top too high: the post's 530 mm is the agent's measured height, and the arm roll stops short of it. The `flush_with`
  probe is Part 3; not fixed.
- (f) C against reverse C: no mirroring bug. The posts mirror within 1.2 mm, the rim sections within about 5 mm (piece
  boundaries differ), and the shell is mirrored by construction. The agent's axis puts the foot at the knee's x (the photo shows
  an outward splay), and bar's smooth curve through the three points bows the lower run about 4 mm inward. This is the reading
  plus interpolation; not fixed (changing bar's curve changes geometry and needs the spike's strict checks again).
- (g) Sides thinner towards the top: a constant 65 mm wall with no inward bulge; the rows hold no bulge. Not fixed (A1/matched
  views).
- (h) One tone darker: see 1. The flat render was a tone light; the textured one is a tone dark because of the shaded region.
- (i) Line along the top: the roll is 72 mm wide on a 65 mm wall, with its centre 8 mm above the wall top, so it leaves a step.
  sc-4c's rule now sinks a roll by half its height and makes it as wide as the wall, so its sides run on from the wall's faces.
  Checked offline: the paid source with only the roll changed to the rule (65 mm wide, centred on the wall top) passes forma
  strict through p2, and its f2 render shows no line where the paid build's does (same lights and camera).

### 5.0g Part 3 (declared joints, `sc-4d`) and D (matched-camera overlay): spec (21 Dec, no AI call)

**Decision on scope.** Part 3 is specified and implemented here; D is specified only ("D" below). D needs new agent output
(landmark marks), image tokens on every build and a rasteriser in the API, and none of it can be validated end to end
without a paid call. Part 3 costs almost no tokens and has its offline evidence on disk. **This swaps §5.0c's order ("D, then
Part 3") and departs from its review item 9 ("D is not fully deferred")**: recorded here as a change to that ruling. The
owner's pass criterion keeps the matched-camera clay views from the dev harness (`apps/worker/scripts/oc27-matched-clay.py`).

**Plan or no plan.** Plan-free joint probes cannot say whether a step is wrong: a 15 mm reveal of a table apron is design, a
40 mm proud post on this chair is a defect; only the photos know. So the agent declares the joints it reads (spec §5.4's
`joints`, reduced), and the code checks that the build does what the agent read, as the form check (C) does for shape.

**Lines only (architect review, binding).** `sc-4d` never refuses on a joint and never lists one under "Must be fixed before
finish". The offline evidence (below) was produced by someone who knew the builds, with one good geometry, and the probe code
was revised after seeing the data; no agent-declared joint and no agent face choice has been probed. Refusals come later as
`sc-4e`, only when the paid runs of OC-29 §9 (the blind, agent-declared sample) show: on at least 2 products (one not an
armchair, with side-face joints) every joint the owner or the reviewer judges correct reads met or not read, and the agent's
face convention is right on at least 90 % of its joints. `sc-4e`'s gate then re-reads the side probes at finish against the
current table (never a stale build-log entry), offers "or correct the joint with measure (update: true)", never refuses a
negative side `mounted_on` on a rigid/soft pair (it belongs to the embedding gate, mapped through `view.pieces`), and refuses
only when at least 2 read probes miss and the worst by at least 10 mm.

**Data flow.**

1. `measure` (sc-4d, its own tool object; sc-4c's bytes unchanged) takes optional `joints: [{a, b, rel, face}]`, at most 16
   (`JOINT_MAX`; the armchair's reference plan has 14). `a`, `b`: names of the table's parts (a family name of pieces counts;
   matched with `sameLoosely`); `rel`: `mounted_on`, `flush_with`, `continues_into`. `face`, per relation:
   - `mounted_on`: the side of b that a is on (a post in front of the body: `front`; a seat against the inside of the left
     wall: `right`; a leg under the body: `bottom`);
   - `flush_with`: the direction both faces look, in one plane (`front` for a post's front flush with the arm's front);
   - `continues_into`: `top` (a runs on from b's top: a roll on a wall).
   Read leniently: an entry with an unknown name or value, `a = b`, a duplicate, `continues_into` with another face, or past
   the cap is dropped with a line (`JOINT_DROPPED`, `MEASURE_SC4D_TEXT.jointsDropped`), never refused. The values are in the
   description, not as schema enums (the tools JSON is at its cap). Stored in `MeasureTable.joints` (read back by `tableOf`,
   so in `buildReport.measurements` too, and in the `draft` of a refused table); `update: true` with `joints` replaces the
   list (the answer names `joints` among the changes), without it, or with entries none of which reads, keeps the last one.
   The accepted answer says "Joints (n): every build is checked against them", or, with none, asks for them once ("No
   joints yet: give them …", `MEASURE_SC4D_TEXT.none`: the field is optional and the tools JSON has no byte left for an
   imperative). `tableText` (and so the lean build phase's seed, `seedTableText`) lists them.
2. Every build of a first round with a table holding joints: `jointChecks(joints, jointParts(raw, groups, kept, sameLoosely))`
   (`agent-joints.ts`, pure) in the API beside the form read, in try/catch (a fault or an unreadable GLB is one "not read"
   line and a log warning). Parts are found as `formChecks` finds a row's part: the raw meshes (a piece named on its own is
   that piece), a family of pieces (`pieceGroups`, read piece by piece and their inside intervals joined, so overlapping
   pieces make no inner face), a joined member's part (`report.merged`), the folded name, else every top-level part the name
   loosely names (a row `leg` for `leg_1`…`leg_4`: each is checked against the other part where they lie within 100 mm).
   Revisions have no table and are not probed.
3. The agent's build result gets one block (`SC4D_TEXT.joints`): a line per joint not met (part, relation, face, worst value,
   where), and the counts met and not read.
4. The joints not met are JOINT_UNMET: kept in the build log entry (`joints`, admin-only: the version's
   `buildReport.builds`), named in one API log line, and **always** put to the reviewer of that build as questions
   (`SC4D_TEXT.reviewer`; one review a round comes before finish, OC-29 C). They are not part of `reviewerAnswerGaps` (no
   re-ask). A reviewer who confirms one reports it in `differences` like any other difference, so it counts towards the
   review's escalation threshold (`reviewCount`, OC-29 A2): see cost below.

**Probes** (axes as the script's; `t` along the face's direction; tolerance `JOINT_TOLERANCE_MM` 5 for all):

| Relation | Read | Met when |
|---|---|---|
| `mounted_on`, side faces | lines along the face's direction through each separate cut of a (closed loops, largest four: a part of four legs is read at each leg) at 20/40/60/80 % of the band a and b share; gap = a's near face − b's nearest surface facing that way | \|gap\| ≤ 5 (embedded < 0 is not met) |
| `mounted_on`, top/bottom | the vertical line through each body of a (found at both of its ends: a short leg of four stands on the floor with the rest) | gap ≤ 5: **a sink is met** (it is hidden, as the embedding probe holds, and the prompt sinks a swept edge on purpose) |
| `flush_with`, side faces | a at each cut's centre, b on a parallel line 12 mm beside it towards b's centre (b's own cut centre when b lies wholly beyond that point), at 10/25/40/55/70 % of the shared band (low: spike §7); step = a's face − b's nearest face of the same direction | \|step\| ≤ 5 |
| `flush_with`, top/bottom | a's top at each cut's centre against b's top on vertical lines 12 mm beside it, in each direction where b is | \|step\| ≤ 5 |
| `continues_into`, top | rays from b's centre every 15° that meet a (b's centre itself when it lies inside a's footprint); at each, along the wall's own normal (from the union's cut 20 mm under the seam), a ∪ b from 40 mm below a's bottom (the seam) to 40 mm below the union's top: the largest jump of either surface between samples 2.5 mm apart (spike §5) | jump ≤ 5 |

A surface farther than `JOINT_REACH_MM` (100) from a's face is a line that missed b: not read. A missing part makes the joint
unmet (`missing`); every value not read is "not read", never a difference. `continues_into` is the slow probe: at most one a
build (`JOINT_CONTINUES_MAX`), triangles filtered once per station to the station's vertical slab, and not read above 60,000
triangles. Hollow parts (a ring's cut centre is its hole) read "not read" where only the centre is probed; later, probe each
loop.

**Offline validation** (runner `p3/run2.ts`, frozen output `p3/final3.txt`, in the session scratchpad named in §5.0d). Through the production path (`glbPartMeshes`, `pieceGroups`, `jointParts`,
`jointChecks`). The joint plan for the armchair is the spike's (§5 of the spike doc) plus the seat against each wall and the
post top against the roll, 14 joints, written before any probe ran; the spike's freely named roll pieces are renamed
`roll_<k>` as an sc-4b+ build names them. The probe code was revised after its first run on all builds and again after the
architect review, so the numbers are **not blind** (above). Values in mm, worst probe:

| Build | post mounted_on front | post flush front | post flush outer side | seat flush post front | seat against wall | back leg under | post top vs roll top | continues_into |
|---|---|---|---|---|---|---|---|---|
| spike (good) | 0 | 0 | 0.3 | 0 | 0.1 | 0 | −29.5 | 1.9 |
| controls not aimed at the relation (circle roll, flat arm, ledge, noembed, embedded, inset, lean, proud) | 0 | 0 | 0.3 | 0 | 0.1–0.3 | 0 | — | — |
| control post embedded | **−57.8** | | | | | | | |
| control post inset 12 | | **−12** | | **12** | | | | |
| control post proud 15 | **11.9** (one probe of four) | **15** | | **−15** | | | | |
| control post lean (b5's) | | | **7.8** | | | | | 22.8 (one station; false) |
| controls ledge / circle roll / noembed | | | | | | | | **17.7 / 10 / 53.9** |
| 4a58 b1–b5 (sc-3, owner-rejected) | **−44.6 to −61** | ±4.6 (passes, as §5.5 predicted) | **12.9–18.5** | 2.9–4.9 | b1 **−8.6**, b2–b5 −0.4 to −0.7 | −30, a sink from below: met | | missing roll |
| paid 5e548f91 b3/b4 (sc-4c) | −1 to 1.8 | **44–87** | **−7 to −7.6** | **−24** | **−6.6/−6.8** | −0.8/0.7 | **−8/−6.9** | 3.2 |
| paid b6/b7 (shipped) | −0.9 | **41.8–43.9** | **−13 to −13.4** | **−24** | **−12.4/−12.6** | −1.4 | −0.3/−2.3 | 1.2 |
| paid b7, roll per §5.0f (i) | −0.9 | **43.9** | **−13** | **−24** | **−12.4** | | 6.1 | 1.7 |
| sehpa b4/b6/b7 (apron ring and shaft under the top, shaft on the base) | apron ring −0.4 at each of its four pieces, shaft −1 / 0: all met | | | | | | | |

- **Separation.** `mounted_on` and side `flush_with`: every good build and every control not aimed at the relation reads ≤ 0.3
  mm; every bad case reads ≥ 6.6 mm. The closest calls are the lean control (7.8) and the paid seat-to-wall (6.6–6.8 on
  b3/b4). No false difference on the sehpa.
- **Not separated / no truth.** `flush_with` top: the spike's own post top is 23–30 mm under its roll, and nothing says where
  the real post top is relative to the roll. `continues_into`: it catches the ledge, the round tube and the unsunk roll, but
  reads 22.8 at one station of the lean control (a post, not the roll, is at fault there) and cannot see the §5.0f (i)
  3.5 mm step (within tolerance). Both are lines like the rest; the reviewer judges.
- **Time.** 1–40 ms a build without `continues_into`, 45–115 ms with it on the spike's 18k triangles (1.3 s before the slab
  filter), on the API's thread as the form read.

**Owner complaints (§5.0f (c)–(g)).**

- (d) seat too wide / seat-to-side joints: the joint part is read. On the shipped build the seat pushes 12.4 mm into the walls
  low down (a vertical seat between leaning walls), the posts sit 13 mm inside the shell's sides, and the seat front is 24 mm
  behind the posts. "Seat too wide" itself is a reading of the photos: D.
- (e) post top too high: read as `flush_with(post, shell, front)`: the shipped posts stand 39–44 mm in front of the arm, so the
  post's top shows above the arm's rolled front (matched clay p00); beside the post the roll's top is level with it (−2.3).
  The agent must declare the joint; sc-4d's text names it generically (a against b, faces in one plane).
- (f) leg C-curve (splay, 4 mm bow): recorded. The splay is the agent's axis reading (D); the bow is `bar`'s curve, which p1/p2
  must keep; a fix is a new prelude id with the strict grid re-run, not here.
- (g) side walls without the inward bulge: recorded. No field holds a bulge; a `plan_outline` at heights (sc-4c) can, if the
  agent traces it; checking it needs D.
- (c) sehpa scallops as straight flanks: recorded; a reading issue (D).

**Versions, flags, deploy, rollback.** `sc-4d` = `sc-4c` + the joints field in `measure`, the joint lines and the reviewer's
joint questions; it is in `PHOTO_MODEL_DETAILED_PROMPT_VERSIONS`, the env enum, the f2 rule and the app config, and the lean
mode applies to it as to sc-4c. The worker is not changed (no payload field), so the worker-first rule has nothing to deploy:
deploy the API, then set `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-4d` (production still requires `f2`). Rollback: **unset the
flag first, then roll back the API** (an older API's env enum rejects `sc-4d` and does not boot with it set). An older API
reads a stored sc-4d run as the latest version it knows (sc-4c), with sc-4c's texts and system prompt; its `tableOf` drops
`joints`, and a changed tool list invalidates the round's earlier thinking blocks (the §5.0e 400 on an enforced account).

**Cost per run.** The tools JSON grows by 512 bytes (≈ 130 input tokens a call, cached after the first: < 0.001 USD a run); the
largest sc-4d tool list is 12,287 of the 12,288-byte cap, so D (or any further tool text) needs the cap raised first. The
joints in `measure`: 8–16 entries ≈ 150–300 output tokens once (≈ 0.003–0.006 USD on Opus). Joint lines: ≈ 40–150 input tokens
per build. The reviewer's questions: ≈ 50–200 input tokens and possibly one or two more zooms (≈ 0.01–0.03 USD); a confirmed
joint difference counts towards the review's escalation at three or more (a Sonnet-to-Opus review escalation costs about
0.1–0.3 USD when it happens). The "no joints yet" line can cost one `measure` update turn (≈ 0.02–0.05 USD) when the agent
answers it on its own. No refusal, so no rebuild is caused.

**Tests.** `agent-joints.spec.ts` (synthetic boxes: each relation met and each failure, a U-shaped neighbour, a sink from below
met, overlapping pieces, a part of four legs, a row naming several parts, the `continues_into` cap, the parser's drops and
cap line, stored results read back); `agent-shape.spec.ts` (sc-4c ignores joints, sc-4d keeps and drops, update keeps or
replaces, reload, draft, `tableText`); `agent-prompts.versions.spec.ts` (sc-4c pins unchanged with sc4d false, sc-4d tools,
texts and reviewer task pinned, byte cap for every variant, only measure differs); `photo-model.runner.detailed.spec.ts` (an
sc-4d round: the line, the build log, the reviewer's question, no refusal, READY; sc-4c with the same answers unchanged);
version and env tests.

**D (matched-camera overlay), specified, not implemented.** Goal: the agent and the reviewer see their build's outline over
the photos from the photos' own cameras, so readings like (c), (d) "seat too wide", (f) splay and (g) bulge can be judged.

- Cameras: `solveLandmarkFrame` (`frame-landmarks.ts`) from ≥ 4 marks per photo of named points (feet, joints, corners) that
  the agent gives once in `measure` (new field `marks`), with the declared size as the metric anchor. Axes: frame's box is
  corner-origin, y up, front at z = D; forma is centred, front at −y, z up: map (x, y, z)_forma → (x + W/2, z, D/2 − y) (a
  proper rotation, checked in the architect review).
- Overlay: project the build's mesh silhouette (edges between front- and back-facing triangles) with `projectPoint`, rasterise
  a 1-px outline on a down-scaled photo in the API (a JS rasteriser; no Blender), for the 2–3 photos with the lowest
  reprojection error. Validate first offline against research3's photo-00 fit and `oc27-matched-clay.py`'s sheet.
- Cost: `marks` ≈ 24 points × 2–4 photos ≈ 400–800 output tokens once; each overlay image ≈ 1,000–1,600 input tokens, so 2
  overlays on each of 5–7 builds ≈ 10–22k input tokens a run (≈ 0.05–0.10 USD, more before caching), and image-budget
  pressure on pruning (OC-29 A1). The tools JSON has no room left after `joints`: raise the cap (and its client test) in the
  same version as `marks`, so the version is pinned once. Owner decision before a paid run.

**Architect review of §5.0g (21 Dec), applied.** Binding: (1) a sink from above or below is met; (2) all of Part 3 lines only
in sc-4d, refusals as sc-4e on the criterion above; (3) parts found as `formChecks` finds them, multi-instance rows expanded,
a missing part never held; offline evidence re-run through the production path; (4) pieces read piece by piece; (5) cap 16
with a line for entries past it, outputs frozen; (6) one `continues_into` a build, slab filter, triangle cap; (7, 8) for sc-4e:
no stale finish read, one defect one refusal; (9) `face` defined per relation and the real tool object measured (12,287 of
12,288); (10) the reviewer always gets the unmet joints, outside `reviewerAnswerGaps`, escalation cost stated; (11) version
wiring and rollback order; (12) the order change recorded. Non-binding taken: multi-probe refusal margins (for sc-4e), hollow
parts "not read" recorded, joints persisted with the version (through `measurements`), the tests listed.

**Code review of the sc-4d diff (21 Dec), applied.** A part that runs right through b and out of its far side is not a hidden
sink ("runs X mm into b and out of its far side", unmet); a part clear of b beyond the reach reads its gap instead of "not
read"; a joint whose parts all lie apart gives one "not read" result; the multi-body hole test compares at most 16 loops and
uses point-in-polygon (a body in the notch of an L-shaped body is read; a 400-slat grille reads in well under 2 s); the cap
line follows an earlier drop; joint names are stored as the matched table rows (printable; an agent string never reaches the
reviewer or the logs). The offline numbers above are unchanged by these fixes (`p3/final3.txt` against a re-run). **Open, recorded:**
a side `flush_with` between stacked parts (a plinth under a carcass) shares no height band and reads "not read" (probe above or
below when the x/y extents overlap); a row name with no exact build part expands loosely (`back` to `backrest`,
`back_leg_left`…; best-row assignment first); no runner test yet for the "not read" fault path or for revision rounds
skipping joints.

### 5.0h D offline spike (21 Dec, no AI call): camera fit is the blocker, implementation held

Before implementing D (§5.0g "D"), the two halves were tried offline on paid run 5e548f91's photos with the production
solve (`solveLandmarkFrame`) and a prototype outline renderer (part-id z-buffer, outlines where the part changes; outside
the repo: `/home/ulas/work/oc27-tmp/d/agent-overlay.ts`, drivers and sheets in `/home/ulas/work/oc27-tmp/d/`).

- **Renderer: works.** 12-51 ms per panel on 2-18k triangles, no Blender, about 130 KB for five 400-px panels. With
  research3's photo-00 camera it draws the same outline as `oc27-matched-clay.py` (both put the build's top about 30 px of
  500 above the photo's rim). In the front photo the known defects are visible: b7's straight, inset legs against the
  photo's splayed ones, 4a58 b5's legs inside the body, the spike's legs on the photo's.
- **Camera from marks: not accurate enough.** Hand marks read like an agent would (overview with rulers, 11 named points,
  5 photos: front, two diagonals, two sides; slots assigned by hand, the recorded set's slots were not found):
  - The marks fit with 8-11 mm RMS per photo at the default tolerance (30 mm), but the side and diagonal overlays are off
    by roughly 40-80 mm (whole legs and posts beside the photo's), and the solve puts the front feet 80 mm ahead of the post
    tops (the spike, and the photos as far as they can be read, have them in one plane). That is the size of the defects D
    should show (seat to wall 12 mm, posts 40 mm proud).
  - At 15 mm tolerance the same marks solve nothing (points refused, too little redundancy left).
  - Which side photo is which (left or right side of the product) was first misread by hand; the solve accepted the wrong
    labels with a twisted camera (pitch -12 deg) under tolerance. An agent will make the same mistake; nothing catches it.
  - `touches` faces matter by tens of mm (post tops as "front" versus the front feet moved the whole frame 80 mm).
- **Consequence.** With agent marks, D would mostly show camera error; the reviewer would report it as differences and
  trip the escalation threshold (a direct cost), and the agent may "fix" correct geometry to match a wrong camera. The
  owner's goals split: leg splay and outline errors in the FRONT photo are visible now; seat width, side bulge and sehpa
  scallops need the diagonal and side cameras, which are the bad ones.
- **Owner decision (21 Dec): option 1, front-only overlay, as `sc-4e`.** Options 2 and 3 stay open. **Side and diagonal
  cameras are blocked**: on the evidence above (hand marks, 8-11 mm RMS under tolerance, overlays 40-80 mm off, a wrong
  side label accepted with a pitch -12° camera) they are solved only to place the marked points in depth and are never
  drawn, shown or used for any check. Lifting that needs option 2 or 3 and its own offline evidence.
- The joint refusals reserved for `sc-4e` in §5.0g move to `sc-4f` (`detailedPromptOrder` takes one letter, so `sc-4d2`
  is not a version).

**`sc-4e` as implemented (front-only overlay).** `sc-4e` = `sc-4d` + the items below; sc-3 to sc-4d are byte-identical
(their pins in `agent-prompts.versions.spec.ts` unchanged; tools pinned as `AT_SC4E`).

1. **Marks** (`agent-marks.ts`). `measure` (its own tool object, `MEASURE_TOOL_SC4E`) takes optional `marks`: up to 24
   points `{point, kind foot|joint|point, twin, touches, near [x,y,z] mm (build axes, only to start the solve), at
   [[photo, x, y], ...] ORIGINAL px}`, at most 8 photos a point. Read leniently: a point without a name or a mark inside its
   photo, a duplicate, or one past the cap is left out with a line; never a refusal. Stored in `MeasureTable.marks` (reload,
   draft); `update: true` with marks replaces them, one whose marks all fail keeps the last. `tableText` (reviewer, lean
   seed) does not list them.
2. **Front camera, from the front photo only.** A single photo cannot place unknown points in depth, so every marked
   frame-view photo (the set's FRONT, DIAGONAL_* and SIDE slots) takes part in `solveLandmarkFrame` with the declared box as
   the metric anchor (never the table or a build, so the camera does not absorb reading errors). Only the FRONT slot's
   camera is kept, and only when its own marks fit it: RMS ≤ 15 mm (`FRONT_RMS_MAX_MM`; the armchair's hand marks gave 8.2),
   |yaw| ≤ 25°, |roll| ≤ 10°, at least 4 of its marks in the solve. Otherwise no camera, and `measure`'s answer says why in
   one line ("Front camera not fitted (...), so no outline over the front photo"); no overlay is ever drawn with a camera
   that failed these. Without marks the answer asks once ("No marks yet: ..."). Rounded and stored in
   `MeasureTable.camera`. Solved twice a turn (the answer is a pure function of input and context): 135-200 ms each.
   Limit: a uniform offset of every front mark is absorbed by a turned camera and cannot be detected (test recorded).
3. **Overlay** (`agent-overlay.ts`, pure TS + sharp, no Blender). The build's GLB meshes in the box frame
   ((x, y, z)_forma → (x + W/2, z, D/2 − y), a proper rotation, tested), a part-id z-buffer, outlines where the part changes
   (magenta against the background, yellow between parts and at folds of one part; a grazing face is not a fold), drawn on
   the front photo cut to the build's projected extent (8 % margin) with its longer side 640 px, one JPEG (quality 82, no
   chroma subsampling, so the one-pixel lines keep their colour). About 70-75 KB and ≈ 520 image tokens; 70-100 ms.
4. **When.** Once a round for the agent: the first BUILT build of a first round after a camera exists, appended to that
   build's result (image + `SC4E_TEXT.agent`, which states the camera's error and that an offset under twice it is the
   camera); `gates.overlaid` records the build. And for the reviewer of the reviewed build: after the three clay renders,
   `SC4E_TEXT.reviewer` + the image. Revisions: none. A build file that cannot be read or an outline that cannot be drawn
   is one line ("No outline over the front photo for this build (...)") and a log warning, never a failed run.
5. **Not stored.** The image is photo-derived, so (as a zoom) it is never written to storage: the transcript holds an
   `overlay` image reference (build, wait, try, photo, the camera's 7 numbers, sha) and every resolve re-draws it from the
   stored photo and the build's `out.glb`; a different sha is only a cache miss. An older API cannot decode that reference.
6. **Tools cap.** The largest `sc-4e` tool list was 13,068 bytes (lean, measure with joints and marks; 13,017 after §5.0i's trim); `maxToolsJsonBytes`
   is raised from 12,288 to 13,312 (client test updated). `sc-4d`'s 12,287 is unchanged.

**Code review of the sc-4e diff (21 Dec), applied.** A fault or an unreadable build file while re-drawing at resolve is a
line in the image's place (`[outline of build k over photo p not shown here]`), never a failed run (tested); the raster is
bounded (`OVERLAY_MAX_PIXEL_TESTS` 2·10⁷ pixel tests, past it a reason, so a build of long slivers cannot block the API's
thread for seconds); a part the GLB reader skips (a node transform) gives a reason instead of an outline missing it; the
agent's one try a round is spent also when the outline cannot be drawn (the reason is not repeated on every build); the
front camera must also look level or down (pitch ≥ −5°, `FRONT_PITCH_MIN_DEG`); the camera is solved only for a table
that stands; `measure`'s texts say "once a round" and define left/right and the `near` axes. Open, recorded: whether the
paid stack's and production sets carry a FRONT slot (without one sc-4e only costs the marks); a revision round and a lean
round with a camera have no runner test of their own.

**Offline validation (production path, no AI call).** The hand marks of §5.0h through `marksOfInput` → `frontCameraOf` →
`renderOverlay` on paid run 5e548f91's photo 00 (sheet `/home/ulas/work/oc27-tmp/d/prod-sheet.jpg`, outside git: it holds
the vendor's photo): camera fitted, 7 front marks, 8.2 mm; the spike's legs lie on the photo's splayed legs, the shipped b7's
legs stand straight and inside them, 4a58 b5's too: the leg-splay complaint (f) is visible. All three builds' outlines run
about 25 px of 640 (≈ 40 mm) above and outside the photo's back rim, as research3's Blender sheet does: either the builds'
backs are too tall and wide or the front camera is off by that much; not settled offline (open for the paid runs).

**What the front view can show.** Leg splay and leg position, the overall outline's width and height, the seat front's
height, arm/post tops seen from the front, a sehpa's apron scallops seen straight on (a FRONT photo of the sehpa). It cannot
show depth: seat depth, a side-wall bulge seen from the side, or the 4 mm bow (f).

**Cost per run (Opus 5.5 rates).** Tools +~780 bytes ≈ 200 cached input tokens a call (< 0.002 USD a run). Marks: 8-16
points ≈ 400-800 output tokens once (0.01-0.02 USD); the "No marks yet" line may cost one `measure` update turn
(≈ 0.02-0.05 USD). Two images of ≈ 520 tokens: the agent's is written once (0.003 USD) and read on each later call
(≈ 25 × 520 × 0.20/M ≈ 0.003 USD), the reviewer's ≈ 0.003-0.005 USD. Thinking about the overlay: maybe 200-800 output
tokens (0.004-0.016 USD). Total ≈ 0.03-0.09 USD a COMPLEX run; images per conversation +1 (agent) and +1 (reviewer), far
from the 48-image line. A reviewer that reads camera error as differences could trip the escalation threshold: the
reviewer text states the camera's error; the paid runs must check it.

**Deploy and rollback.** API only (no worker change, no payload field). Deploy the API, then set
`PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-4e` (production needs `PHOTO_MODEL_FINISH_VERSION=f2`). Rollback: unset or set back
to `sc-4d` first, then roll back the API (an older API's env enum rejects `sc-4e`, and it cannot decode an `overlay` image
reference: an in-flight sc-4e round on an older API ends INTERRUPTED).

**Tests.** `agent-overlay.spec.ts` (the rotation, projection against `projectPoint`, inner outlines, hidden parts, null
cases, deterministic bytes, magenta kept); `agent-marks.spec.ts` (lenient read, stored round trip, the front camera from a
synthetic scene within 2° and 15 px, refused for scattered front marks, no front marks, no front photo, front-only points);
`agent-shape.spec.ts` (sc-4d ignores marks, sc-4e keeps and fits, asks once, update keeps/replaces, reload, `tableText`
unchanged); `agent-prompts.versions.spec.ts` (sc-4d pins with `sc4e` false, only measure differs, sc-4e pins, cap);
`photo-model.runner.detailed.spec.ts` (an sc-4e round: the camera line, the overlay on build 1 only, the same bytes when
re-drawn, the reviewer's image and line, READY; sc-4e without marks and sc-4d with marks: no overlay); env and rules tests.

### 5.0i Paid test batch 1: product-neutral fixes (21 Dec, no AI call)

**Evidence.** Batch 1 (17 products, sc-4e + f2 on the test stack, 20.32 USD): 1 of 17 showable, 2 of 17 within OC-29's cost
targets. Per-product evaluations and the synthesis: `/home/ulas/work/oc27-tmp/batch1/eval-result.json` (`syn.general_causes`,
`syn.front_camera`, `syn.joints_check_validity`, `syn.cost_analysis`); `summary.md`'s "joints unmet (last build)" and "marks
given" columns are wrong (the synthesis, item 7). Every cause below was checked in the code first; numbers are from the batch's
files unless marked as an estimate.

**0. sc-4e could not start a round (fixed first, `88a4cbc71`).** The converse envelope caps one tool description at 4,000
characters (`ai.client.ts`); sc-4e's `measure` was 4,095, so every sc-4e first round was refused before sending. Batch 1 ran on
the stack with a local cap patch (reverted). Decision: sc-4e is unreleased, so its marks sentence is trimmed (measure 3,988,
largest tool list 13,017 of 13,312 bytes) and `AT_SC4E.tools` re-pinned; the cap is named
`AI_CONVERSE_LIMITS.maxToolDescriptionChars` and a test holds every `agentTools` flag combination and the reviewer's tools to it
and to `maxToolsJsonBytes`. sc-3 to sc-4d byte-identical. Consequence for the fixes below: **no tool description may grow**
(measure has 12 characters left, the tool list 295 bytes). New rules go into answers, refusal lines and the system prompt.

**Versions.** All prompt and run-control changes below are **`sc-4f`** = sc-4e + §5.0i, so the next batch is told apart from
batch 1 by its version string; sc-3 to sc-4e keep their bytes and their behaviour (every new branch is `sc4f(run)`). The joint
refusals §5.0h reserved for `sc-4f` move to **`sc-4g`** (they are not ready: item J). The finish changes that alter what FINISH
applies are finish version **`f3`** = f2 + the content guard (item 1a), behind `PHOTO_MODEL_FINISH_VERSION`; f1 and f2 bytes are
unchanged (`f2` comparisons become "f2 or later" where f3 must behave as f2). FINISH runs in the API (`finish-thread.ts`): the
worker is not changed, so there is no worker-first deploy.

**1. Finish: texture without a check (priority 1).** Verified: of 17 runs only 4 gave swatches (M05, M09g, M18, M26), and all 4
textures are defects; 13 declared every grained material `plain`. Two causes, both in code:
- The size rule (`SWATCH_SIZE_RULE`, `swatchMinimums`) asks for a region of at least 600 px (≈ 420-450 px on the batch's
  1080 × 1920 photos) and a texture edge of 512 (≈ 360). On an overview photo the product's clean faces are smaller than that
  (M49 bookcase's oak side panel ≈ 120-160 × 1000 px, M19's walnut top ≈ 60 × 370, M26's clean top ≈ 270 × 160). So an agent
  either draws a 600-640 px box over half the photo (M05, M09g, M26: price card, acrylic stands, the black mesh divider, an oven,
  the floor) or declares the wood plain (M19, M47, M49 ×2, M60, M54; bouclé on M20, M24).
- Nothing reads a swatch's content. The f2 normaliser already flagged M26 (`BIMODAL`) and then applied it unnormalised under
  the f1 guards; M09g's applied candidate was a motion-blurred close-up with the floor in it.
Offline statistics on the batch's own crops (`/home/ulas/work/oc27-tmp/fix1/calib.ts`; low-pass copy 128 px on its short side,
σ 1.6; "far" = share of its pixels more than ΔE76 20 from the copy's median Lab):

| crop | size px | bimodal | far | verdict |
|---|---|---|---|---|
| M26 agent (diag) | 640 | yes | 0.218 | bad (labels, stands) |
| M05 agent front / diag2 / side | 600 | no | 0.090 / 0.077 / 0.046 | bad (mesh, shading) |
| M09g agent close-up / front | 640 | no | 0.097 / 0.298 | bad (blur + floor / oven) |
| M18 agent diag / extra1 | 460 | no | 0.014 / 0.140 | white in render / bad |
| hand: M26 top, M19 top strip, M05 back, M09g back, M49 oak panel | 120-370 | no | 0.000-0.018 | good |
| hand: M49 shelf with its edge, M49 panel with the mesh edge | 90-160 | no | 0.101 / 0.062 | box too loose |

  Blur could not be separated with cheap statistics (Laplacian energy and its ratio to a blurred copy: M09g's blurred close-up
  1.53 against a sharp smooth fabric 1.36): **no blur gate**; the blurred crop is caught by its content. Shading gradients are
  removed by the existing light flattening.

  (a) **f3, the content guard** (`swatch-tile.ts`, `verdictOf`): a candidate whose low-pass "far" share is over
  `SWATCH_MIXED_MAX_SHARE` 0.05, or that the bimodal test finds bimodal, is refused `SWATCH_MIXED` instead of being applied
  unnormalised; like `SWATCH_GLARE`, its windows (`windowsOf`) are then searched and the cleanest window that passes every guard
  is used. A material whose candidates all fail keeps its flat colour (the existing rule). Refusal line (agent loop, counted with
  the guards' two refusals a material): "the patch holds more than the material (background, labels, another part or a
  shadow): draw it only on the material". Calibrated on the table: every bad agent crop but M05 side (0.046) and M18 diag (0.014)
  is refused; every good hand crop passes; the two loose hand boxes are refused (their windows pass).
  (b) **sc-4f, the size rule** (`SWATCH_SIZE_RULE_SC4F` in `finish`'s description, which shrinks by ≈ 60 bytes, and
  `swatchMinimums` by version): a region at least 120 px on its shorter side (at a 1536 px short side, scaled as before; 84 on the
  batch's photos), a strip is fine, and on an overview photo at most 0.4 of the photo's short side on either side
  (`SWATCH_OVERVIEW_MAX_SHARE`; 432 px on the batch's photos; close-ups are not capped). A larger overview box is refused once a
  material with the reason ("a box this large on an overview photo takes in other things; draw a smaller box only on the
  material"). The texture's least edge (`lowResolution`) is 96 at 1536 in sc-4f (was 512): a 160 × 1000 panel gives a
  128 × 800 tile at 0.8 of the region; a 300 mm wide crop of 270 px is ≈ 1.1 mm a pixel, enough for grain at viewing distance.
  (c) **sc-4f, plain on a patterned name** (`PATTERNED`, the C9 rule's names: wood, oak, walnut, teak…, bouclé, velvet, linen…,
  marble, stone, travertine…): a material listed in `plain` whose name says a patterned material is asked once in finish's
  answer (gate key `plain:<material>`, all such materials in one line): "plain keeps a flat colour, but <names> sound grained or
  textured: give a swatch from a clean patch (a narrow strip on one face is enough), or list it in plain again if the photos
  show it plain". The second `finish` with it in `plain` is accepted. Never near the round's end (the gates' rule).
  (d) **Blown whites: recorded, not changed.** M24, M20, M35, M28 and M47's cushions are plain colours of sRGB 0.89-0.93 that
  the worker's preview light renders white; it is the render's exposure, which every version shares and the owner judges (the
  f2 "too dark" ruling): **owner decision**, not part of this section. M05's capped normalisation (6.5 % clipped) is refused by
  (a) and (b) before it is applied.
  (e) The post-finish colour check (render the textured GLB, compare each material's Lab with its region) is **deferred**: it
  needs a textured render in the worker (a payload change) and the owner's ruling in (d) first.
  Cost per run: (a) CPU only (a 128 px copy and a window search, < 0.3 s a material); each refusal it causes is one more
  `finish` turn (≈ 0.01-0.03 USD Sonnet, 0.03-0.06 Opus with the cache warm), at most two a material (the existing bound).
  (b) refuses no more than today (a smaller minimum) and shrinks the tools by ≈ 60 bytes. (c) at most one `finish` turn a run
  (≈ 0.01-0.06 USD), plus 1-3 zooms the agent may take (≈ 0.01 USD).

**2. Review findings lost (priority 2).** Verified: the round's call cap counts the reviewer's calls (M49 dresser: reviewer
calls 13 and 14 of 14, the second asked for zooms and was cut: "review unavailable", 0.20 USD for nothing); M60's review ended at
call 20 of 24 with the leg finding, the agent was told to finish at 3 left and the round ended `CALL_CAP` before a rebuild;
M09's review saw b2, b3 buried the display and the slot, and nothing compared b3 with the reviewed b2.
  (a) **sc-4f, the review's calls are reserved at its start** (`startCheck`): its call cap is
  `min(REVIEWER_MAX_TURNS_SC4C, callsLeft − AGENT_FINISH_NOW_CALLS − 1)` (the 1 is a rebuild; finish is inside the finish-now
  margin), stored in the check (`maxCalls`). Under 2, no review is made: the check answers "too few calls left for a review
  (n) and a rebuild: finish with your best build" and the check is waived (`work.reviewWaived`, so finish's "check first" gate
  does not refuse; it costs no check). The budget reserve (`reserveHolds`) is unchanged.
  (b) **sc-4f, the reviewer's last call always answers**: the call that reaches its cap is made with `tool_choice: none`, as the
  lean rule already does (OC-29 F), so a cut review returns a verdict, not "unavailable".
  (c) **sc-4f, the reviewed build against the finished one** (agent-loop at `finish`, CPU only): when the build being finished
  is not the reviewed build, the parts of the reviewed build that are gone, and the parts present in both that no view sees
  any more (a part-id z-buffer of six axis views, `overlayRaster`'s rasteriser: a part with no visible pixel), are named once
  in finish's answer (gate key `drift`): "since the reviewed build k: display is hidden inside the other parts in every view;
  handle_slot is gone. Rebuild if that is not on purpose, or finish again." Never near the round's end.
  Cost: (a) and (b) save the unusable review (≈ 0.13-0.35 USD on M49-dresser-like runs) or shorten it; a shortened review may
  miss more. (c) ≈ 50-300 ms CPU at finish; at most one `finish` turn when it fires (≈ 0.01-0.06 USD), plus the rebuild it
  asks for when the agent agrees (≈ 0.04-0.13 USD, the M09 case: worth it).

**3. Front camera never fitted (priority 3).** Verified in `frame-landmarks.ts` (`solveLandmarkFrame`): a point enters the
solve only when two photos mark it, a photo needs 4 such points (one on the floor, one off it), at least 2 photos must remain,
and the redundancy rule needs 2 numbers over the unknowns a photo. 8 of 17 runs gave no marks (the answer only suggested them),
9 gave marks that fail these rules; no agent sent `update: true` with marks after "not fitted".
  (a) **sc-4f, marks are asked for once, cheaply**: an accepted first table whose front photo has fewer than 4 marks gets, in
  its answer, a request that names what is missing and which points would do (the box's corners the product reaches: feet on
  the floor touching two faces, the top's front corners) and says to send `measure` with `update: true` and only `marks`. It is
  not a refusal: the table stands and the build is not refused (a full measure resend costs ≈ 0.2 USD or more; an update with
  marks ≈ 400-800 output tokens, ≈ 0.01-0.03 USD). The same line follows "not fitted" with the photo and what it is short of.
  (b) **sc-4f, a measure resend without `update` keeps the marks** when it gives none (M32's resend wiped them to []).
  (c) **Single-photo front fit from fully fixed points: offline check first, ships only if it passes.** A point whose x, y and z
  are all fixed by its kind and faces (a foot touching left and front) needs no second photo; a front photo with ≥ 5 such
  points could be fitted alone by PnP against the declared box. Risk (§5.0h): `touches` errors of tens of mm on real products
  (feet inset from the box faces) and only 1-3 numbers of redundancy, so the RMS gate (15 mm) has little power. Shipping test,
  offline on batch-1 front photos with hand marks: with honest corner marks the camera agrees with the multi-photo camera (or
  the projected box matches the photo by eye) within the overlay's stated error, and with `touches` perturbed by 30-60 mm (a
  foot inset) the gate refuses. If either fails, (c) is dropped and recorded; (a) and (b) ship alone. Opt-in flag on the
  solver, so pm-7 (`frame-photos.ts`) is byte-for-byte unchanged.
  Cost: (a) ≈ 50-100 input tokens in measure's answer; the update it asks for ≈ 0.01-0.03 USD once; the overlay's own cost as
  §5.0h (≈ 0.03-0.09 USD a COMPLEX run) when the camera fits.

**4-6 (lower priority; in order, as far as this step reaches).** Soft forms: in sc-4f, a soft part's crown or edge radius of
0 needs `flat`/`sharp` said in its row or a zoom of that part (the thickness rule's mechanism), and one reviewer task line asks
to compare each soft part's silhouette and surface (crowned or flat, rolled edge, how it runs into its neighbour) with a
direction. Validator friction: a `trim` thickness kind (3-40 mm), repeated or mirrored parts (`rib_0..37`, `leg_1..4`) share one
zoom as evidence, and an earlier zoom of the part counts. Typical sizes: a `typical` size match is said as an estimate with its
band, photo ratios may move it within the band, and the reviewer may judge internal proportions. Each is ≈ 0 USD (answer and
prompt text) or saves 0.05-0.20 USD of refusal turns a run. What this step does not reach is listed in its report and here.

**J. Joint lines: false alarms (lines only, unchanged as a policy).** Cheap fixes in `agent-joints.ts`, all versions that probe
(sc-4d and later read the same probes; a probe change is not a prompt change): a hollow part (a ring) reads "not read" at its
centre, as §5.0g said; a joint name that matches no part says "no part named x" instead of "missing"; the 5 mm tolerance is
**not** widened (M20's −5.5 is the one case; the validated bad cases start at 6.6). Chains (an intermediate part filling the
gap) and whole-footprint probes are deferred. Re-run of the frozen `p3` table if it is still on disk.

**Cost (OC-29) items in scope.** Cold cache rewrites after idle gaps (≈ 2.9-3.0 USD of the batch) came from running 17 rounds
at once: the next batch runs with concurrency at or below the worker's capacity (operations, no code). Escalation on
dimensional differences only and the classifier's over-tiering are not changed here (recorded for OC-29).

**Architect review of §5.0i (21 Dec), applied; it supersedes the items above where they differ.**
1. f3 is kept wherever a stored round is read: the work's parse, `open`, a revision's base version, the report's `version`,
   the app config, the runner's host and the production rule (`finishFromF2` for every "f2 or later" branch). A revision of
   an f2 base stays f2 (no content guard); of an f3 base, f3.
2. Pairing: production refuses `sc-4f` without `f3`. `f3` with an older prompt is allowed: the `SWATCH_MIXED` refusal line is
   f3's (its code exists only under f3), so an sc-4e transcript changes only when f3 is set.
3. The overview cap is on the box's **shorter** side (at most 0.4 of the photo's short side), so a strip (M49's 120 × 900
   panel) passes. M19's walnut top (≈ 60 px tall on the front photo) is under the validator's 64 px floor
   (`AGENT_SWATCH_MIN_PX`): it needs a close-up; nothing here makes it pass.
4. Refusal keys per material, in order: `frame:<m>` (existing, first; it excludes the material from the rest of that call),
   then `<m>` (the size rule, the overview cap and the guards together, at most two, as today), then `plain:<m>` once. Worst
   case 4 `finish` turns a material, in practice one answer names all materials. Cost (b): the cap is a new refusal (one
   `finish` turn, ≈ 0.01-0.06 USD) where today the box was accepted; (c): one turn, plus the guards on the swatch it brings.
5. Threshold 0.03 (was 0.05): the largest good crop is 0.018, the smallest bad 0.046 (M05's side). The share is taken on the
   raw patch, before the light flattening: a strong shading gradient counts. A uniform wrong surface (a wood-like floor,
   0.000) is left to the colour guard. Offline through `swatchTextureOf` (`/home/ulas/work/oc27-tmp/fix1/f3-offline.txt`):
   M05's agent box gives a clean bouclé window; M26's loses the price card but keeps a clear acrylic stand (under the share);
   M09g's blurred close-up still passes (its window holds the chair's edge): only the cap (b) stops those boxes. 16 crops of
   5 products: good enough for the next test-stack batch, which records `mixed` for every candidate; not "validated".
6. Review cap: `min(REVIEWER_MAX_TURNS_SC4C, callsLeft − AGENT_FINISH_NOW_CALLS − 1)`, at least 1; a cap of 1 is one call
   without tools (`tool_choice: none`, as the lean rule's last call): cheaper than waiving. Under 1 the check is waived. The
   cap is stored in the check (`maxCalls`) and read by every bound that used the constant; a lean Opus re-review recomputes it
   from the calls left at its own start and is not started under 1. An escalation that raises the call cap clears the waiver.
7. (c) the reviewed-versus-finished drift check is **deferred**: a part-id buffer needs a new `agent-overlay.ts` export (with
   an sc-4e byte test), glass occludes in it, and its "never near the end" would skip the M09 case. Recorded for the next step.
8. Marks: the request was already a non-refusing line (`MEASURE_SC4E_TEXT.none`) and 8 of 17 agents ignored it. In sc-4f the
   **first build is refused once** (gate key `marks`, never near the round's end) while `measure`'s front camera is not
   fitted, with `frontCameraOf`'s own reason and the points that would do; the answer is a `measure` with `update: true` and
   only `marks` (≈ 0.01-0.03 USD), or the build again (the gate is spent). The kept marks of a resend come from the accepted
   table (`ctx.previous`), behind the sc-4f flag.
9. 3(c) is **deferred** on the evidence: in the synthetic test (`/home/ulas/work/oc27-tmp/fix1/pnp.ts`) a 20 mm inset passes
   the 15 mm gate with up to 11-15 px of 640 outline error and 40 mm is refused, but §5.0h saw 8-11 mm fits with 40-80 mm
   overlay errors, and on batch 1's most box-like product (M09 washer, six hand-marked box corners, `pnp-real.ts`) the
   single-photo fit gave 28-33 mm RMS (refused) whatever the body depth: the door, the lid's inset and rounded corners are not
   on the box's faces. It would recover few products and could not be checked against a reference camera.
10. Rollback, older API: it reads stored f3 rows as f1, sc-4f rows as sc-4e (`detailedPromptOrder`), and drops `maxCalls`,
    `reviewWaived` and the `marks` gate key. Batch 1's sc-4e rows hold the 4,095-character tool list: they are never resumed
    or revised (test stack only).
11. f2 was enabled in batch 1 against the owner's "enable only after fix"; f3 in production needs the owner's go.

**Deploy and rollback.** API only. Deploy the API, then set `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-4f` and
`PHOTO_MODEL_FINISH_VERSION=f3` (production: sc-4a to sc-4e need f2 or f3, sc-4f needs f3). Rollback: set the flags back first (sc-4e/f2), then
roll back the API (an older API's env enum rejects sc-4f and f3 and does not boot with them).

### 5.1 Spike first (no AI calls, blocking for the A track)

- Hand-write the target construction in forma 0.4.6: a swept roll with a soft cross-section, a shell surface, and posts mounted on
  the arm fronts. Check that it passes the strict non-manifold check, and how much `subsurf` shrinks dimensions against the size gate.
- Prototype A2's probes and A3's piecewise widths. Run them on b1–b5 and on the spike. They must tell the spike (good) from b5 (bad);
  if they cannot, the gate design changes before any code.
- Time clay previews (5.3) inside the sculpt job's budget.

### 5.2 B3: narrow swatch regions (moved from step 1)

- The floor and the advised size are sc-3 text (§2.4), so this needs sc-4 text, the finish tool's description and `GATE_TEXT`.
- Allow a short side down to 300 px (scaled by short side ÷ 1536) when the part is narrower. That needs each part's pixel width in
  the swatch's photo, through a swatch→part mapping.
- Refuse regions that mix materials (bimodal hue or luminance) or contain a specular stripe. Refusing alone, without the narrow
  allowance, would leave flat colour.
- Work: 1 day.

### 5.3 A5: clay previews (reworked)

- Add a preview-only forma epilogue that recolours every part light clay and keeps the edge lines. The sculpt job already appends
  epilogues (`unionEpilogue`, `sculpt-job.ts:301`).
- It must fit the job's 150 s wall budget (`sculpt-job.ts:12`; previews at `sculpt-job.ts:329-334`).
- Blender per build is not proposed. It is a separate runner, and six 48-sample views took 146 s on the production runner's two
  threads (`photo-model-render.ts:18-20`).
- The sc-4 reviewer text describes clay renders instead of "flat-shaded … ignore texture".
- Work: 0.5–1 day. No AI cost.

### 5.4 A1: construction plan inside `measure`

- **No sixth tool.** The sc-3 first round already uses 5 of 5 tools (`ai.types.ts:312`) and 7,503 of 8,192 tool-JSON bytes
  (`ai.types.ts:314`; measured by serialising `agentTools`). The plan goes into `measure`, and `maxToolsJsonBytes` rises (start
  12,288) with its client test.
- **Profiles** gain `kind` (`rim_top`, `plan_outline`, `front_silhouette`, `side_silhouette`, `post_edge`, `other`) and `part`. The
  code stores their points; today it keeps only the count (`agent-gates.ts:65`).
- **Parts** gain `make`: sweep, loft, board, cushion or turned.
- **`joints`:** `[{a, b, relation, face | seam, probes, photos (≥2)}]` with the relations of 5.5.
- **forma text.** Append the curves topic (the `sweep`, `bezier` and `nurbs` signatures, `lib.rs:102-104`) to the sc-4 language
  text. Test that a sweep output passes the strict non-manifold check.
- **Upholstery rules (sc-4 text):**
  - rolls and shells are swept or lofted along traced curves, never carved from a box;
  - upholstery edges are rounded (bevel or subsurf radius from the zooms);
  - posts are separate boards mounted where the plan says.
- **Part identity.** The worker merges overlapping parts of one material (`sculpt-job.ts:297-321`), and the agent is told to join
  them with `add()` (`agent-loop.ts:1384-1385`). Either way, roll↔arm, inner back↔arms and seat↔wall can no longer be checked. So:
  - plan parts stay separate named parts in the script, and sc-4 drops the `add()` instruction for them;
  - joint checks run on the build before the worker's union (§5.5 says how that GLB is kept);
  - names in `report.merged` are the fallback.
- Cost: +0.15–0.35 USD per run (per the review, this run's measure calls produced 8.1k and 8.9k output tokens, and truncation risk
  grows). Work: 2–3 days.

### 5.5 A2: joint check, machine-checkable

Probes run on the build's GLB before the worker's union, with `glbPartMeshes` (`agent-thickness.ts:130`), `hitsAlong`
(`agent-thickness.ts:235`) and `sliceExtent` (`agent-taper.ts:125`). That GLB is not stored today: when the union is MERGED, the
stored `out.glb` is the joined one (`sculpt-job.ts:312`). So the worker either stores the pre-union GLB beside `out.glb` (within
the file caps) or runs the probes itself. Never the normalised GLB: it has node translations and deduplicated mesh names.

| Relation | Fields | Check | Start tolerance |
|---|---|---|---|
| `mounted_on` | a, b, face (±x, ±y), probes (≥3 heights), covers (bool) | At each probe height, a ray along the face normal finds a's outer face within tolerance of b's face. With `covers`, a's extent across the face spans b's section end | 5 mm |
| `flush_with` | a, b, face, probes (≥3) | a's and b's faces along the normal agree at each probe | 5 mm |
| `continues_into` | a, b, seam (axis + position), probes (≥5 along the seam) | Across the seam plane, the surface step between a and b is within tolerance at every probe, and the section widths on each side agree | 5 mm; widths max(5 mm, 3 %) |

- **Dropped relations.** `wraps` is met by any single solid. `sits_between` is ternary, the schema is binary, and it has no check;
  write it as two `mounted_on`/`flush_with` joints. The inner-back ledge is a `continues_into` joint.
- **Known weakness.** b5's post passes `flush_with` at the front: its front is at y −350 at z 598, the same as the shell front, and
  −345 against −350 at z 250. So `covers` and the post's lean must separate b5 from the real chair. But `covers` may fail on the real
  chair (welt line). The spike calibrates both.
- **Refusals.** The joint gate shares `AGENT_GATE_TOTAL_REFUSALS = 8` (`agent-gates.ts:42`) and takes at most 2 of them. After that,
  a failing joint is recorded as `JOINT_UNMET` in the build report and passed to the reviewer. It never fails the run, and the forced
  finish path is unchanged.
- Work: 2 days. No AI cost.

### 5.6 A3: silhouette, independent of the agent

- **In-run (sc-4).** Extend `taperDeltas` to piecewise profiles at ≥5 heights. `bandWidths` fits one straight line and gives nothing
  for a curved part (`agent-taper.ts:143-170`); that is why this run had no shell row. Compare the build with the agent's stored
  silhouette points. This catches drift between build and trace, not a misreading: in this run the build matched the agent's
  readings.
- **Independent.** Compare against human-annotated silhouettes, scale-free, for the test set (§10). Later, compare against segmented
  photos with a matched camera (`frame-camera.ts`, `render.py` masks mode). Photo segmentation is 3–5 days, a separate task.
- No "this run" verdict is claimed. It comes from the spike on b1–b5 and the annotation of photo 00/04.
- Work: 1.5 days. No AI cost.

### 5.7 A4: the reviewer asks about joints and silhouettes

- The reviewer gets the plan and answers per joint ("is the post's front face flush with the arm front in photos 0/1/7?") and per
  profile. Per-part widths already reach it (`agent-prompts.ts:432-434`).
- The sc-4 reviewer schema gives evidence as structured small regions: photo, x0, y0, x1, y1, at most 15 % of the photo's area.
  Today's free text ("photo 0, region x150-1250 y850-1500") makes any coverage rule meaningless.
- To reject a claim, the agent needs a zoom that overlaps ≥70 % of the claim's region.
- A part added after the last check forces a check while checks remain.
- No code check for "a straight-on view of a metal part": code cannot check it. It becomes a reviewer question.
- Cost: +0.12–0.35 USD when it triggers. Work: 1–1.5 days.

Order inside step 2: spike → B3 and A5 → A1, A3, A2, A4.

## 6. Step 3: C1, textured review before the version

- Render 2 textured views at low samples, run gate G1b, and make one reviewer call on the textured renders against the photos: per
  material colour, grain direction and scale; per joint. Allow one revise round.
- G1b needs a material-ID render pass, which does not exist: `render.py` has only views and masks modes (`render.py:43`). It is part
  of C1's scope.
- Cost: +0.15–0.35 USD per run. Work: 3–4 days.

## 7. Small items

| Item | Change | Note |
|---|---|---|
| D2 | DETAILED render exposure about −0.5 EV | Needs the owner's sign-off: it darkens the approved sehpa look (decision 6) |
| F9 | The vendor preview shows the newest READY version's render, or an "awaiting acceptance" state | UX only |

## 8. Quality gates

| Gate | Rule | This run | When |
|---|---|---|---|
| G1 | Final tile mean against an **independent** room-shot mean (hand-annotated regions for the test set, never the region the agent gave): ΔL* ≤ 6 and ΔC* ≤ 5 and Δh ≤ 15° (start values). ΔE00 alone is not used: the rejected `f2` armchair passed ΔE00 with kL = 4 (6.0) at ΔC* 10.5 | 18.7, and Y ratio 3.8×; rejected `f2`: ΔC* 10.5 | Logs only until calibrated on the armchair and the sehpa |
| G1b | ΔE00 between the room-shot mean and the rendered material mean on camera-facing pixels ≤ 10 | 21–30 (analyst) | Step 3 (needs the material-ID pass) |
| G2a | Piecewise front and side widths at ≥5 heights, against annotated silhouettes, within 4 % | Not derived (§5.6) | Step 2, test set |
| G2b | Every plan joint satisfied (A2) | Not derived (§5.5) | Step 2 |
| G3 | Textured reviewer pass | Not run | Step 3 |

G1 calibration: the owner-approved in-app sehpa walnut was +19.3 L* and would fail G1. The threshold is set with the owner on the
sehpa and this armchair before it blocks anything.

## 9. Order and verification

| Step | Contents | AI cost | Verification |
|---|---|---|---|
| 0 | 0.1–0.7 | None | Unit and jest tests. The harness reproduces `31cd83ae…` → `4863b907…`. The worker startup shows the Blender check |
| 1 | B1 (as revised in §4.2a), B2 (`f2`, off by default), D1, and `sc-4a` (colour regions) | None to build | Harness re-finish (with `--colour-region`) of the armchair and the sehpa, and the owner signs off the renders. Then paid runs (approved 20 Dec, about 5.8 USD) on `sc-4a` with `f2` and D1 on: this armchair twice on COMPLEX for variance, plus one sehpa regression run. Pass: the owner judges colour and pattern as matching, there is no herringbone, the sehpa does not regress, and cut-offs are counted |
| 2 | Spike, then sc-4: B3, A5, A1, A3, A2, A4 | A1 +0.15–0.35, A4 +0.12–0.35 per run | The spike separates good from bad. Then paid runs per the owner. Pass: the owner judges joints, back and posts as matching, and G2a/G2b pass |
| 3 | C1 + material-ID pass | +0.15–0.35 per run | G1b ≤ 10 |

## 10. Towards "production ready": the test set

One good product does not generalise, as the sehpa and this armchair show. Quality is measured on a product set, not on single
products.

### 10.1 Source and permission

- 40–60 products, chosen from renoda-veri video frames (owner, 2026-12-20). M32 and M60 were contaminated by F0 and go to the
  development set only.
- AGENTS.md forbids viewing the frames under `~/renoda-veri`. The owner lifted this on 2026-12-13, read-only, for building product
  models from labelled frames: the owner unlocks the container; Claude never unlocks, writes or deletes there, and asks before copying
  frames out.
- On 2026-12-20 the owner decided that the 2026-12-13 permission covers sending the chosen frames to the AI provider and storing them
  in the test stack's evidence bucket. Frames never go into git.

### 10.2 Preparing a product (before any paid run, no AI-run cost)

1. **Slots.** A start needs FRONT, a diagonal and SIDE (`captureAdvice.ts:147-148`). This is enforced at upload
   (`product-photo-set.service.ts:181-183`), at start (`photo-model.service.ts:333-334`) and in PREPARE
   (`photo-model.runner.ts:490,522`). Label the frames by hand or with the pre-check. A product without those views drops out; record
   drop-outs per category, since they bias the set.
2. **Size research.** Claude does this with web search, before any paid run, at no AI-run cost.
   - Identify the product (brand or model from labels, logos or a distinctive design in the frames) and find the manufacturer's or a
     retailer's page.
   - Otherwise find a similar product; otherwise use typical dimensions for the model or category.
   - Record W, D and H in mm; the source (URL or category reference); the match (exact, similar or typical); a per-axis uncertainty
     band; and the date. Keep the table beside the test set, outside git.
3. **Annotation (human).**
   - Scale-free overall ratios (W:H, D:H) from the most straight-on frames.
   - Front and side silhouette widths at ≥5 heights, as fractions of the overall width.
   - Key part ratios (seat height, arm height, leg length as fractions of H).
   - The product's joints, for A2.

   The frames are oblique, and camera fits exist only for the slots (`frame-camera.ts:9`), so each annotation records its frame.
4. **Size check.** Compare the researched size's W:H and D:H with the annotated ratios (the ratio-agreement row in 10.3).
5. **Upload** to the test stack under a test vendor, with that user's object-capture consent (checked at start).

### 10.3 Size uncertainty and the gates

The build is held to the declared size (10 mm / 2 %, `agent-checks.ts:20-21`), and the reviewer is told that size is correct
(`agent-prompts.ts:442-445`). For these products the declared size is approximate. Consequences:
- The build's overall W:D:H is set by the declared size, so it is **not a build gate**. Comparing it would test the size research,
  not the model.
- A uniform scale error (all axes off by the same factor) does not affect scale-free gates. A per-axis error distorts proportions,
  and the silhouette gate is 4 %.
- The build gates are therefore scale-free and normalised per axis: silhouette widths as fractions of W, and part heights as
  fractions of H, against the annotation, within 4 %.

Proposed thresholds:

| Check | Threshold | Effect |
|---|---|---|
| Absolute band, per axis | ≤ ±10 % to enter the set at all | Over ±10 % (usually a "typical" match): excluded |
| Absolute band, held-out set | ≤ ±5 %, exact or similar match | Wider bands go to the development set only |
| Ratio agreement (researched W:H and D:H vs annotation) | ≤ ±3 %, tighter than the 4 % gate | Larger disagreement means the match or the size is wrong: re-research, downgrade the match, or exclude |

Typical bands: an exact manufacturer page ±1–2 %; a similar product ±3–8 %; a category reference ±10–20 %. Requiring a band of
±10 % or less favours identifiable products; record that bias with the drop-outs.

### 10.4 What the frames cannot test

- **Materials.** There are no close-ups: `closeUpPhotos` returns nothing (`agent-gates.ts:590`). The swatch minimums scale by short
  side ÷ 1536 (`agent-gates.ts:564-574`): a 422 px region and a 360 px edge at 1080p, 281 and 240 at 720p. Most product patches in
  room footage are smaller. Expect size refusals (two per material, `agent-loop.ts:518`), low-resolution textures and flat colours,
  plus compression and blur. The set never reproduces §2.2's close-up exposure failure.
- So materials are judged only on a **material tier**: the armchair, the sehpa and some vendor-shot products with close-ups.

### 10.5 Set design, statistics and capacity

- About 60 products in categories of 4–6: box (console, chest, TV unit); table and coffee table (flat, scalloped, pedestal); chair
  (wood, metal-leg, upholstered); upholstered armchair (tub, wing, bergère); sofa and corner set; bed and headboard; lighting;
  shelving; glossy and dark surfaces.
- Split development and held-out by video or home, not by frame. The held-out set is never tuned on.
- Statistics:
  - With 20 held-out products, zero failures bounds the failure rate at about 15 % (rule of three, 95 %).
  - A 90 % pass (2 of 20 failing) has a one-sided 95 % upper bound of about 28 %.
  - A bound near 5 % needs about 60 products nobody tuned on.
- Daily caps: 3 runs per product and 10 per vendor per UTC day (`run-state.ts:581-582`). A 40-product round therefore takes at least
  four days per test vendor, or several test vendors.

### 10.6 Pass rule

- Code gates first: scale-free silhouette and part ratios within 4 % of the annotation (G2a); all plan joints satisfied (G2b, once A2
  exists); colour under the G1b threshold, on the material tier only.
- Then the owner scores each product 1–5; 4 means "showable to a vendor".
- Target: at least 90 % of the held-out set scores 4 or more on the first run, and the rest are fixed by one revision. With 20
  held-out products this shows a failure rate below about 28 %, not 10 %.

### 10.7 Cost (estimate)

| Item | USD | Time |
|---|---|---|
| Size research and annotation | No AI-run cost (Claude session time; annotation by a person) | Before round 1 |
| One development round (40 products) | 60–100; 100–150 with repeats on hard categories | ≥4 days per test vendor (caps) |
| 4–6 rounds | 400–800 | 4–6 weeks |
| Held-out exam (20 products, once) | About 40 | |

Every paid run needs the owner's go.

### 10.8 Rollout by category

1. Box, table/sehpa and chair.
2. Upholstered armchair, after this spec (OC-27).
3. Sofa, bed and lighting.

Until a category is ready, vendors use "Model talebi" or the FAST engine for it.

## 11. Decisions needed from the owner

1. **`f2` finish (B1+B2).** Enable it after viewing the harness re-finish of the armchair and the sehpa? Under `f2` the sehpa gets
   ~19 L* darker (normalised to its declared colour). Accept that, or say which colour is the target.
2. **Fixtures.** Keep run 4a58fb15's evidence (expires 2027-01-16) and a sehpa run's evidence as private, offline fixtures.
3. **D1.** COMPLEX calls up to 20k output tokens, a round reserve of 0.90 USD, and a timeout of 300 s (+0.08 USD worst case per
   call).
4. **Presentation poll.** Did the app stay open on that screen after 14:04, and how did the phone reach the Mac (VPN, Wi-Fi)?
   Also send the Mac `api.log` request lines for 13:54–14:20. Step 0.6 then fixes the real cause.
5. **Vendor wording.** Should the DRAFT_UNUSABLE text stop blaming the photos when the cause is ours? Should test stacks (not
   production) show a "configuration" reason on the phone? **Decided and the sentences approved, 2026-12-20; see §3.1.**
6. **The sehpa look.** The G1 threshold and the D2 exposure change both affect the approved sehpa.
7. **A1 scope.** The planning step for SIMPLE products too, or only for MODERATE/COMPLEX upholstery?
8. **Test set effort.** Who annotates silhouettes, part ratios and joints? Is a ~60-product untuned held-out set (for a ~5 % bound)
   the goal, or 20 products (~15–28 %)?
9. **Paid verification.** About 5.8 USD after step 1 (armchair ×2, sehpa ×1).

## Appendix: review items

| Review item | Where |
|---|---|
| 1 §2.1 corrections (profiles traced and followed, tube sweep, contacts checked, sweep missing from the text) | §2.1 |
| 2 "This run" claims for A3/G2a and G2b withdrawn | §2.1, §5.5, §5.6, §8 |
| 3 Step 0 (sc-3 pin, ordered versions, harness, presentation diagnosis) | §1.2, §3 |
| 4 Step 1 narrowed to B1, B2, D1; B3 and A5 moved to sc-4 | §4, §5.2, §5.3 |
| 5 Finish version: new runs only, revisions keep their base's mode, owner sign-off | §4.1 |
| 6 B1 fully specified | §4.2 |
| 7 D1 real scope | §4.4 |
| 8 A1 inside `measure`, sweep text, union and part identity | §5.4 |
| 9 A2 relations machine-checkable, refusal and bypass policy | §5.5 |
| 10 A3 independent of the agent, piecewise `taperDeltas` | §5.6 |
| 11 §7 reworked for renoda-veri | §10 |
| 12 No-AI spike before the A track | §5.1 |
| 13 A5 as clay previews, forma first | §5.3 |
| 14 Structured reviewer regions; no metal-view code check | §5.7 |
| 15 A1 cost raised | §5.4 |
| 16 3.8× vs 4.1×, 15 min 34 s, bottom:top | §1.1, §2.1, §2.2 |
| 17 Material-ID pass in C1 | §6 |
