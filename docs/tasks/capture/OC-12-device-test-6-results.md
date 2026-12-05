# OC-12 device test 6 — results (2026-12-05)

Commit under test: `f212fd91` (P2.5 recorder build). Phone: owner's LiDAR iPhone, Release build, test-stack addresses on
ai-server (192.168.1.101: API 3300, web 5473, storage 9000). Product: beige dining chair, tape-measured **50 W × 60 D ×
101 H cm**. Mode: turn mode (the owner stands still and turns the chair; no walking around).

**Acceptance: NOT met.** No model came back. The phone's measured size was about 40 × 50 × 100 cm, so width and depth
were about 10 cm short.

## Server-side facts (API log, OC-12 ledger)

| Time (local) | Call | Status | Response |
|---|---|---|---|
| 18:30:35 | `vendor/consents/object-capture/grant` (v2, mobile) | 200 | — |
| 18:30:49, 18:37:42 | free probe `product-captures/ai` (`{}`) | 400 | recorder enable path, as designed (§13.1) |
| 18:38:37 | `ai` recognise | 200 | 411 B |
| 18:39:13 – 18:41:25 | `ai` guide × 7 | 200 | 242–273 B each |
| 18:40:39, 18:41:01, 18:41:26 | `skeleton?model=glb` (uploads 1.7 / 2.0 / 2.2 MB) | 200 | **261 B each: no GLB in any response** |

- AI spend: 8 calls, 0.001307 USD in total, on the D4b ledger line (capture-ai recognise + guide, Haiku).
- No `capture_skeleton.fusion` log line for any of the three skeleton calls, so the turn-mode fusion never returned.
- No "Onaya gönder" (submit) call.
- The server does not log the skeleton result. Whether the three runs were `failed` or `done` with `templateMatch: false`
  cannot be read from the log; both fit 261 B.

## Owner's report (summary)

1. The AI seemed to read the chair's orientation correctly, but the directions on screen were not sensible, also while
   standing in the right place in front of the product.
2. Size and contents are asked before the capture. The owner expects the size to be understood during the capture.
3. LiDAR gave about 40 × 50 × 100 against the tape's 50 × 60 × 101.
4. The top-view directions were wrong. The owner expects the AI to inspect the product and ask for the underside,
   close-ups, and material and detail shots.
5. The end page showed "measured, parts, material, check" all done at once, then asked for one point to be shot again.
6. No model at the end.

## Causes found in the code (read at f212fd91; two independent reviews, key lines re-checked)

Verified bugs:
- **B1, the re-shoot drops its side.** `singleRequest` names a side (`skeletonResult.ts:161-165`), but `requestPhoto`
  → `draftRunning` resumes without it (`GuidedCaptureScreen.tsx:454-469`). The resumed capture asks whatever the phone's
  rules choose, ends after one still and measures again. The 7 → 8 → 9-frame uploads fit this loop (inference).
- **B2, the turn-mode "settling" line can stick.** After a "Çevirdim" tap, left/right prompts show
  `turn.settling` (`guidedController.ts:533-535`) until the tracker finds the turned product or the 20 s fallback
  fires. This holds even when the vendor stands in the right place.
- **B3, the quarter-turn wording has no direction cue.** "Ürünü çeyrek tur sola çevir" does not say where the front
  should end up; the W2.2 wording did. A turn the other way puts the ±20° tracker window in the wrong place
  (effect inferred). The −45° opening uses full-turn words for a 45° target.
- **B4, the end card misleads.**
  - The four steps (Ölçüldü → Parçalar → Malzeme → Kontrol) are cosmetic: the route is one synchronous ~1 s call and
    all four tick on `done` (`skeletonResult.ts:55-61`).
  - The title "Ölçülerinden şablon modeli kuruldu" also shows on a `done` result whose template did not match
    (`SkeletonResultCard.tsx:69-73`).

By design, or a deferred spec item:
- **D1, movement directions come from the phone's rules and the turn tracker, not from the AI.**
  - `guide` gets one still, the product name, the parts, the sides seen and the confirmed size. It gets no pose,
    azimuth, capture mode or current request (`packages/photo-model/src/fit/capture-ai.ts:266-320`).
  - Its `next` is advisory: one of 6 sides or 11 part roles.
  - The turn tracker is ambiguous for chair side and back views (device test 5 §2.1). Its replacement, P3, is not built.
- **D2, no close-up, underside or material step.**
  - "Top" is a geometric pose (55° elevation).
  - The underside is never asked: a fresh start sends `bottomVisible: false`.
  - The material close-up plan (`shotPlan()`, `materialParts()` in `shotPlan.ts:109-117`) is not called anywhere.
  - The spec marks material close-ups "later" (measured-skeleton §2, §20.2).
- **D3, size is measured once, from one view, then frozen.**
  - "Doğru" stores the live box of one Vision frame as `declared`.
  - Nothing re-measures during the capture.
  - The server fits the template to `manifest.declared ?? extent` (`skeleton.ts:533`), so a short phone box comes back
    as the "fitted" size.
  - Causes of short W/D are known from t4/t5 (§13, measured-skeleton §22.9–§22.10.1): confidence-2 depth only, the
    leg span seen only at confidence 1, front-only extent for depth, and no masks on the server.
  - Why t6 gave about 40 cm rather than t4/t5's 46.5 cm is not known from the code.
- **D4, a real 3D model is out of scope for this flow.**
  - Flow v2 ends at a parametric template GLB: untextured primitives fitted to the measured size (`blueprint.ts:1-6`).
  - It is returned only for a `done` run whose template matches (`skeleton-thread.ts:19`).
  - The flow is not wired to the OC-10a photo model (Blender + LLM) or to Apple Object Capture.

## Open (needs the phone's data, kept 7 days)

To settle the four inferences:
- which result the three runs had (`failed` reason or `templateMatch: false`);
- whether the manifest's `captureMode` was `turn`;
- why the width came out at 40 cm;
- whether B1 looped.

What is needed: the capture folder (`manifest.json`, `NNN.depth`, `NNN.conf`) and `ProductDepthRecordings/<id>/`
(`events.jsonl`, frames), taken with Xcode "Download Container". The skeleton can then be rerun offline with
`packages/photo-model/experiments/oc12/sizes-replay.ts` (`OC12_SIZES_CAPTURES="t6=<folder>"`), re-applying the confirm
sheet and the AI face labels from `events.jsonl`.

## Next steps (owner decision; nothing started)

Fixes B1–B4 are small. D1–D4 are product decisions:
- what "the result" of a capture must be: metric size, a textured likeness, or an editor-ready asset;
- whether the AI should direct the shoot (pose and mode in its input, close-up, underside and material requests);
- whether size should be measured from fused depth during the capture, rather than from one confirmed frame.
