# OC-17 F0: feasibility of the DETAILED (Sculta agent) engine — results

Date: 2026-12-13. Owner verdict: **pass** ("oha, sen şaka yapıyosun. Harika"). Pass rules were declared before the first
run: `oc17-f0/PASS-RULES.md`. Total paid spend 5.23 USD of the 6 USD cap the owner approved. Model claude-opus-5-5,
effort high, direct Messages API calls with the test-stack key (no app code involved).

## Method that passed (harness v3, `oc17-f0/f0v3.py`, `oc17-f0/final_render.py`)

- Overview photos (1024 px tall) in the first message; the agent then works with tools:
  - `zoom(photo, x0..y1)`: a region of the ORIGINAL photo, enlarged, with a pixel grid (25 px cyan, 100 px yellow) for
    measuring.
  - `build(language, code)`: `python` (stdlib, sandboxed: `--network none`, read-only, 256 MB, 20 s) prints a Forma-Pipe
    script, or `forma` directly. forma 0.4.6 runs sandboxed (`--network none`, 512 MB, 60 s, `--strict --critique --no-fs`)
    and returns the report plus front/left/iso previews.
  - `check()`: an independent reviewer (same model, own zoom tool) lists differences; it may not question the declared
    overall size. The agent must verify each point by zooming and apply only what the photos confirm. At most 2.
  - `finish(swatches)`: the agent names flat patches of patterned materials; the harness tiles them (mirror tiling, to be
    replaced: it makes a diamond pattern) and adds clearcoat to glossy materials, then renders 6 views (Blender, spike only).
- Prompt rules that mattered: measure each part's top and bottom widths separately; trace shaped edges point by point;
  model only what at least two photos show; overlapping pieces of one part are joined with `add()`.

## Runs

| Product | Source | Declared size (mm) | Calls | USD | Ended | Owner |
|---|---|---|---|---|---|---|
| Sehpa v1 (one-shot loop, no tools) | test stack set a7cf8d83 | 640×640×630 | 5 | 0.67 | DONE | fail (regular waves, no flare, foot) |
| Sehpa v2 (zoom + Python + blind checker) | same | same | 15 | 0.95 | finish | better; checker misled the profile |
| Sehpa v3 | same | same | 21 | 1.29 | finish | best so far ("en doğru kıvrım, ayak, uzunluklar") |
| Console (box type) | renoda-veri M60, Erkanlar, 11 video frames | 1800×450×800 (estimated) | — | 0.82 | finish | pass |
| Armchair (curved) | renoda-veri M32, Erkanlar, 11 video frames | 800×800×900 (estimated) | — | 1.50 | cap hit | pass |

The sehpa is contaminated (the orchestrator solved it in the spike); the console and armchair were unseen by the prompt.
renoda-veri was read read-only under the owner's 2026-12-13 permission; frames stay in the session scratchpad, not in git.

## Known defects to carry into OC-17

1. Overlapping same-material solids render black (sehpa apron corners): union same-material parts before export.
2. Mirror tiling of swatches makes a diamond pattern (console top): use a proper seamless method or plain repeat with
   edge blending.
3. The sehpa's flare (apron widening downwards) is still missed; the armchair's wing curve is flatter than the photos.
4. The armchair hit the 1.4 USD cap before finishing: budget per difficulty is needed (owner: model/effort by difficulty).
5. Sizes for the renoda-veri products were estimates; production uses the vendor's declared size.
