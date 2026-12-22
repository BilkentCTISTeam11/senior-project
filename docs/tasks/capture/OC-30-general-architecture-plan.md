# Integrated plan: photo-to-3D furniture pipeline after batch 1

Chief architect's critique and synthesis of proposals A (representation), B (perception) and C (materials).
Date: 2026-12-21. No repo edit and no paid AI call was made for this document.

Inputs read in full: `00-verified-findings.md`, `A-representation.md`, `B-perception.md`, `C-materials.md`,
`batch1/eval-result.json` (17 evaluations and the synthesis), `batch1/*/ai_calls.csv`, OC-27 §5.0i, OC-29 §7.7 and §9,
three of C's spike sheets (M49, M20, M19), and the code of worktree `oc27-step2b` at `477c811e2` where a claim could
be checked.

Owner requirements added on 2026-12-21 after the material spike ("the tested materials fit very well; is that all?"),
binding for this plan: (1) a **Materials area** in the app for vendors, interior architects and Pro users, with admins
managing the library; (2) **all** CC0 materials of both sources are ingested (about 2,950), not a curated subset;
(3) a vendor can change a part's material on a model with no AI cost. These are planned in §11 and in steps L1–L6.

How to read the numbers:
- **measured**: counted from the batch files or read in the code for this document;
- **proposal**: taken from A, B or C and not re-checked;
- **estimate**: mine, not measured. Every estimate has an offline or paid measurement named for it.

---

## 0. The plan in one page

1. **Materials ship first** (finish `f4`, C's library). Texture was missing on all 17 products, the fix costs almost no
   AI money, and C's spike already shows grain, veins and weave on six batch-1 builds. Two things in C are not proven
   and are the gates: the automatic variant pick (C chose variants by eye) and the colour region (C drew them by hand
   and still hit floor and shadow).
2. **The render exposure is part of the materials work, not a side question.** With the library applied, renders are
   still 7 to 22 L* lighter than the colour they were tinted to (C, measured), and the M20 bed still reads near-white
   on C's own sheet. The owner will keep seeing "washed out" until this is decided.
3. **Run-control fixes that no proposal owns come before everything** (step 0): the review cut by the call cap, the
   Opus review on cheap products, escalation on trivial remarks, the cold-cache gaps. They are already specified in
   OC-27 §5.0i and OC-29 §7 and they are the largest cost lever.
4. **B's code-only checks (V1) ship next.** They catch buried parts, non-identical mirrored parts and drift after the
   review on today's builds, with no camera, no model and no compiler. They cover what A's static checks S4, S5 and S9
   promise, about three weeks of engineering earlier.
5. **One reviewer design**: B's shape (one call, no tools, closed questions, reserved in the call budget, Sonnet for
   SIMPLE and MODERATE), without matched cameras for now.
6. **Segmentation service** (B step 2) comes after materials: SAM 2.1 only, prompted by a box from the existing Haiku
   precheck. It gives product crops and code-chosen colour regions. No detector model, no depth model, no camera model
   in the first version.
7. **A's `wall` and `pad` generators** are tried as prelude helpers after a spike. **A's form spec and compiler are not
   started** until that spike and a hand-encoding of three upholstered products convince the owner's eye. This is the
   only track that addresses rakes, C-curves and one-piece bodies at the root, and also the most expensive and least
   proven one.
8. **Cameras stay off the critical path.** No rung of B's ladder has evidence (0 of 17 fitted; hand marks 40–80 mm
   off). The durable answer is two numbers from the phone (focal length and gravity), which needs a mobile release.
9. **Cost, said plainly:** box-like products can reach the targets. Upholstered products that the classifier sends to
   the Opus tier will not reach 0.60 with anything in A, B or C; expect 1.2–1.8 USD (estimate). See §6.
10. **Paid plan:** about 50 USD planned in six stages, about 10 for re-runs after a fix, 20 held back (§10).
11. **The library is ingested in full and becomes a product feature** (§11): about 2,950 CC0 materials with a licence
    record each, tags, filters and hidden-by-default for terrain and the like; a Materials area on web and mobile; a
    vendor changes a part's material and gets a new model version with no AI call. Order: finish f4 first (the AI uses
    a reviewed pool), the full ingest in parallel, the vendor-facing area after. Storage is about 15–30 GB and well
    under 1 USD a month; the real costs are 28–37 working days and the visual review of the materials.

---

## 1. Critique

### 1.1 Proposal A (typed part graph, `form` tool, compiler)

What is right: the trace of the owner's eight geometry gaps to missing fields (§1.4 of A) is the best diagnosis in the
three documents. The measure table has no position, no orientation, no relation and no surface part (checked:
`MeasureRow` in `agent-gates.ts` holds part, top, bottom, height, z0, taper, widths and the shape fields, nothing else). M32's accepted rows do say "two upright boxes".

What does not hold, or is not shown:

| # | Claim in A | Finding |
|---|---|---|
| A1 | The representation is the root of most defects | A's own table: 9 of 100 defects carry the cause "representation"; "reading" is 32. The re-attribution ("18 of 24 construction defects concern something §3 gives a field") is the author's reading of the evaluations, not a measurement. |
| A2 | A `wall` on forma `sheet` | One success exists (M05), written by hand, scored shape 3 by the evaluator. The two-surface build, rolled tops, rounded ends, tucked bases and variable thickness are all "untested" in A's own table. `cut` on a loft fails strict; `add` on swept pieces fails strict. Every curved-host feature is unproven. |
| A3 | Displacement features for quilting and seams | A's own arithmetic: about 77,000 triangles for one sofa back; the cap is 50,000 (checked: `AGENT_MAX_TRIANGLES`, `agent-checks.ts:26`). The feature that should fix "fine details" does not fit the budget on the products that need it. |
| A4 | Agents will fill a richer grammar well | Evidence points the other way: the helpers of §5.0c were used 32 times against 59 plain primitives; 5 of 17 agents never filled the joint list; 8 of 17 ignored the marks request. A `wall` needs a plan path, and no photo is taken from above. The lean is still read by eye (A says ±4–6°). |
| A5 | Cost | A states it honestly: the replaced payloads are 12–27 % of a COMPLEX run's output, the direct saving is 0.2–0.5 USD, and the COMPLEX target is not met. A longer grammar in the system prompt (3.0–3.5 KB) may lengthen thinking; nothing offline can measure that. |
| A6 | "About equal" prompt size | Not counted (A says "by reading"). The tool list has 295 bytes left and `measure` 12 characters (§5.0i item 0). A loose `spec: object` schema moves all validation into our own error text. |
| A7 | Static check S7 (evidence consistency) | A admits the M49 and M14 figures are the evaluator's readings, not the agent's. The check catches bookkeeping slips, not misread pixels. Dropped (§9). |
| A8 | Reviewer by id, from a checklist generated from the spec | This is the anchoring that B's RC2 documents: the reviewer judges against the builder's own claims. M20 and M54 were passed "ok" by exactly that kind of review. |
| A9 | Engineering effort | Not stated. A resolver, a compiler, four generators with fuzz suites, nine checks, a new tool contract and a version matrix: my estimate is 25–40 working days before the first paid run. |
| A10 | Migration step 1 (helpers only) | A's own caveat: availability alone has under-delivered. It is still the right first step because it is the only cheap test of the generators in real builds. |

Verdict: correct diagnosis, unproven cure, highest cost. Keep the spike (A's E1, E2), the helpers-first step and the
decisive experiment E5, reduced from 17 products to 3. Do not start the compiler before that gate.

### 1.2 Proposal B (masks, camera ladder, photo-anchored checks)

What is right: the central point is correct and is the most important sentence in the three proposals: every check
today compares the build with the agent's own reading, so a misreading passes every gate. "Reading" is the largest
cause (32 of 100 defects, 9 major). The V1 code-only checks are solid and need nothing new.

What does not hold, or is not shown:

| # | Claim in B | Finding |
|---|---|---|
| B1 | A camera ladder with grades | No rung has any evidence on these photos. Known facts all point against: 0 of 17 fitted; hand marks at 8–11 mm RMS gave overlays 40–80 mm off (§5.0h); single-photo PnP on the most box-like product gave 28–33 mm. B says so itself ("I do not know which rung reaches grade A"). Everything in V2a–V2e, the size-proportion check, the matched pairs, the control pair and "no paid review when all agree" depends on it. |
| B2 | Grade B (≤ 5°, ≤ 60 mm) from one photo | GeoCalib is trained on ordinary photos; batch 1 is 1080×1920 video frames from 25–40° above, with clutter. Unmeasured. Yaw and position still come from the mask and the declared box, which is the pm-5 outline fit that missed by 43/1000 on a chair. |
| B3 | Multi-view pose (VGGT) on 3–6 wide-baseline photos of white-on-white products | Unmeasured. The commercial checkpoint is behind an application form with terms not read (checked today on the project page). Not something to plan a schedule around. |
| B4 | Net cost per tier (0.22–0.33 / 0.40–0.63 / 1.00–1.26) | The builder figures inside it (SIMPLE 0.18–0.25, COMPLEX 0.75–1.00) are other tracks' assumptions. OC-29's own replay puts the armchair at 1.83 with lean mode, 1.34 if the build phase stays on Sonnet. B's own contribution is the review: from 0.13–0.35 to about 0.10. |
| B5 | "30–50 % fewer zooms" from product crops | Estimate; plausible; to measure in the first paid run. |
| B6 | Blind readings (R1) by a model | Whether a model answers "does the back lean?" correctly from a showroom crop is unknown, and it is the same model family as the builder. B's E7 needs a person to answer the catalogue for 17 products first. A new call on every run (0.02–0.06 USD). |
| B7 | Hidden-part rule: "or that the table places on an outer face" | The table has no face or position field (A's §1.2, checked). Only the first half of the rule ("was visible in an earlier build of the round") can be built today. |
| B8 | Four to six new models in one service | Detector, segmenter, depth, calibration, matcher, multi-view. Each is a licence record, a weight download, GPU memory on a 12 GB card shared with Blender, and an operations burden. The first version needs one of them. |
| B9 | Effort | No days given. My estimate for B's steps 1–4: 30–45 days, most of it in cameras that may not work. |

Verdict: right principle, wrong centre of gravity. Take V1 now, the reviewer's call shape now, masks next, and treat
cameras as a research item with a kill criterion.

### 1.3 Proposal C (CC0 material library, finish f4)

What is right: it is the only proposal with a working spike on batch-1 builds, the cost is near zero, the licence
evidence is saved, and it removes the swatch-size trap (verified finding 1) by not needing a 600 px swatch at all.
I looked at three sheets: M49 (oak knots and veined marble against a flat yellow box) and M19 (walnut streaks against
a copper slab) are clear wins. M20 (bouclé) shows the texture but the bed is still almost white.

What does not hold, or is not shown:

| # | Claim in C | Finding |
|---|---|---|
| C1 | "The spike did exactly this" | It did the tint and the apply. The **variant was picked by eye** and the **regions were drawn by hand** (C §0, §7.3). The two parts that replace the agent's judgement are untested. |
| C2 | "`combineColourRegions` returns none today" on a spread | Wrong against the code. With three regions it already returns the median region by lightness with code `REGION_SPREAD` (`swatch-tile.ts:691-693`); only the two-region case returns null. The change needed is smaller than C says. |
| C3 | Colour match | C's own validation: library ΔE00 is worse than batch 1 on M19 walnut (17.6 against 8.4) and M49 marble (12.0 against 4.4), both from lightness. The gain is pattern and chroma, not lightness. Lightness is off by +7 to +22 L* on every library material. |
| C4 | "Never plain, whatever `plain` says" for wood, fabric, stone | Conflicts with the owner's rule that the model must output what it sees, and with §5.0i 1(c), which lets the agent confirm "plain". A painted wooden chair or a plain cotton would get grain it does not have. The photo's measured contrast must decide, not the family name (§3.3 below). |
| C5 | About 170 variants, 5–7 days for 140 of them with visual QA | The owner has since asked for far more (all of both sources). My objection moves from breadth to **trust**: C's own spike found names that lie (`wool_boucle` is a plaid, `coated_pine` is the best rustic oak) and most ambientCG assets carry no real-world size (checked: `dim` is `[0, 0]` in the saved listing). So the catalogue needs two levels: everything is *ingested* for people to browse; only *reviewed* materials are picked by the AI (§11.2). 45 of C's rows are generators we would write, 6 are gaps. |
| C6 | Prompt version "`sc-4g` or whichever is next" | `sc-4g` is reserved for the joint refusals (§5.0i "Versions"). The family sentence needs its own version (§4). |
| C7 | Viewer | Not tested at all (C says so). `/embed` has `environment="none"` (checked: `ProductPreviewPage.tsx:91`), where metals and mirrors render near black. The DETAILED render world is a flat dim grey (checked: `DETAILED_WORLD_STRENGTH = 0.25`), so chrome is featureless. Without these two fixes f4 makes chrome and mirror look worse than a flat colour does. |
| C8 | Cost | Sound: one cached sentence plus at most one or two extra `finish` turns. Agreed. |
| C9 | Glossy dark materials | Solved by a rule of thumb (10th percentile, class default). One product (M49 marble) is the evidence. Keep, but record it as unvalidated. |

Verdict: ship it first, with the automatic pick and the region as explicit gates, and with exposure, reflection and
the viewer inside the scope.

### 1.4 Licence claims

Checked today (2026-12-21) on the projects' own pages or in the saved files:

| Item | Claim | Result |
|---|---|---|
| Poly Haven, ambientCG | CC0 1.0, pages saved | Files present in `matlib/licences/`; sha256 match the values in C §1; the CC0 statements are in the saved pages. OK. |
| SAM 2.1 | Apache-2.0, code and checkpoints | Confirmed: "The SAM 2 model checkpoints, SAM 2 demo code … and SAM 2 training code are licensed under Apache 2.0". OK. |
| GeoCalib | code Apache-2.0, weights CC-BY-4.0 | Confirmed. Attribution needed. Not needed in the first service version. |
| VGGT | commercial checkpoint by application | Confirmed: commercial use allowed excluding military; the original checkpoint is non-commercial; the commercial one needs an application form. The licence text itself was not read. Do not plan on it. |
| Grounding DINO | weights licence not stated | Confirmed: the page states Apache-2.0 for the repository and nothing for the checkpoints. Excluded. |

Terms for pulling the whole catalogue (needed by §11, read today):
- **Poly Haven API terms**: free "for any purpose, including commercial use"; every request must carry an identifying
  User-Agent; a visible "Powered by Poly Haven" credit is asked only of products built on the **live** API, not for
  downloaded, self-hosted CC0 assets; activity that degrades the API is forbidden; a "bulk snapshot" is offered under
  optional funding. No general right to bulk download is stated.
- **ambientCG API page**: states no terms, limits or bulk rules, and warns that the API is a hobbyist service that may
  not be stable enough for enterprise use.
- Consequence: the ingest is paced, identifies itself, and runs once; we self-host and never call the sources at run
  time. Asking both projects first, and sponsoring them, is decision D22.

Not checked today (from memory or from the proposals only): OWLv2, Depth Anything V2 Small, BiRefNet, LightGlue,
ALIKED, and every row of B's excluded list. None of them is in this plan's first service version.

Other licence points:
- Nothing GPL enters the shipped app in any proposal. forma and Blender stay server-side tools as today.
- CC0 covers the texture files, not a third party's pattern design (C says so): no logo fabrics, no designer prints.
- The project rule "licence of every third-party asset is recorded" is met by C's manifest fields. Keep them mandatory
  in the ingest tool.

### 1.5 Overlaps and conflicts, and the ruling

| # | Topic | A | B | C | Ruling |
|---|---|---|---|---|---|
| 1 | What a build is checked against | the model's own spec, before the build (S1–S9) | the photos, after the build (V1, V2) | — | Not rivals: A checks that the model is consistent, B that it is right. Only B's kind reaches the largest cause (reading). B's V1 also delivers S4 (mirrors), S5 (buried features) and S9 (dropped parts) on today's builds. V1 ships first; S-checks exist only if the form spec is ever built. |
| 2 | Reviewer | per-id verdicts against a checklist generated from the spec | closed questions, blind to the table, one call without tools | — | B's shape. A's checklist is the anchoring B documents. If a spec exists later, its ids label the answers; it never supplies the claims to confirm. |
| 3 | Colour regions | — | chosen by code from masks | drawn by the agent, small | One interface, two sources (§3.3). Agent regions first, because they need no new service; mask regions replace them when the service exists and beats them offline. |
| 4 | Finish name | "f4 or the library's own version" | — | f4, because f3 exists | f3 stays as it is (the swatch content guard, commit `8009cb6ed`). The library is **f4** = f3 + library. |
| 5 | Prompt version names | `sc-5a…` | `sc-5a…` | `sc-4g` | Collision three ways. One table in §4. |
| 6 | Fine surface pattern (quilting, channels, reeds) | displacement of the mesh, normal map as fallback | — | normal maps per material | Material stage first: a pattern under about 40 mm pitch is a normal map from the library (no triangles). Mesh displacement only for large seams and only if step 7 proves it. This removes A's triangle-budget problem for most cases. |
| 7 | Material classes and grain | 12 classes, grain from part kind | — | 15 classes, grain from the part's principal axes | C's taxonomy and C's PCA axis. They work on today's free meshes. |
| 8 | The `measure` tool | replaced by `form` | new `measure` without marks | unchanged | The agent's tool contract changes at most once. B's "measure without marks" is not built as its own version; marks simply stop being asked for. |
| 9 | Marks and the front camera | optional, not relied on | removed from the path | not relied on | §5.0i's `sc-4f` marks gate (first build refused once while no camera fits) is **not shipped**: it spends a turn on every run for a camera that fitted on 0 of 17 and that §5.0h and the PnP test say will not fit. See decision D9. |
| 10 | Cameras | "no dependence" | the centre of the design | only for pattern scale | Off the critical path. Research item with a kill criterion (step 9). |
| 11 | System prompt bytes | +3.0–3.5 KB grammar | lines and a ledger | +300–450 tokens | Budgeted per step; each step's offline gate includes a byte count against the caps. |
| 12 | Paid batches | 2–3 | 2 | 1 | 80 USD buys about three batches of 17. One shared plan in §10. |
| 13 | Savings claimed twice | reviewer output, M19/M28 escalations | reviewer, the same escalations | swatch turns | Counted once in §6: the reviewer and escalation savings belong to step 0 and step 5. |

---

## 2. Target architecture

One picture. The solid boxes are what ships in steps 0–6. The dashed boxes are gated (steps 7–9).

```
 photos (3–6) + category + declared size
        │
        ▼
 ┌─────────────────────────── PERCEPTION PACK (code, once per photo set, no AI spend) ─────────┐
 │ precheck (Haiku, exists) → product box per photo                                            │
 │ SAM 2.1 mask per photo → product crop, cut-off / "unknown" border, quality numbers          │
 │ colour clusters inside the mask → candidate colour regions per material                     │
 │ ┄ camera per photo with a stated error (phone focal + gravity first; server fit if proven) ┄│
 └──────────────┬──────────────────────────────────────────────────────────────────────────────┘
                │ crops, instance line, region candidates          (numbers stored; masks cached, not stored)
                ▼
 ┌────────────── FORM (the agent's statement of the product) ───────────────┐
 │ today: `measure` table + free Python program (sc-4f)                     │
 │ + helpers `wall`, `pad`, `lean` in prelude p3 (step 7)                   │
 │ ┄ later: typed form spec + patches, program written by a compiler ┄      │
 └──────────────┬───────────────────────────────────────────────────────────┘
                ▼
 ┌────────────── BUILD (worker: prelude + program → forma → GLB, unchanged contract) ──┐
 └──────────────┬──────────────────────────────────────────────────────────────────────┘
                ▼
 ┌────────────── CHECKS (API, CPU, lines first) ────────────────────────────────────────┐
 │ existing: size, strict, form, joints (false alarms fixed), symmetry                  │
 │ V1 new: part became hidden · left/right twins differ · drift since the reviewed build│
 │         · joint read on the whole contact footprint                                  │
 │ ┄ V2: outline and lean against the photo, only with a camera of known error ┄        │
 └──────────────┬───────────────────────────────────────────────────────────────────────┘
                ▼
 ┌────────────── REVIEW (one call, no tools, reserved in the call budget) ──────────────┐
 │ closed structural questions on product crops + clay views; answers compared in code  │
 │ Sonnet for SIMPLE and MODERATE, Opus for COMPLEX                                     │
 └──────────────┬───────────────────────────────────────────────────────────────────────┘
                ▼
 ┌────────────── MATERIALS (finish f4, API, CPU) ───────────────────────────────────────┐
 │ agent: names the family (oak, bouclé, brass…) and gives small colour regions         │
 │ code: region guard + median → colour · family → variant pick from photo features     │
 │       tint in linear light · real-mm scale · grain along each part · maps +extensions│
 │ photo swatch only for one-off prints, under the f3 guard                             │
 └──────────────┬───────────────────────────────────────────────────────────────────────┘
                ▼
 ┌────────────── RENDER + MATERIAL CHECK (worker) ──────────────────────────────────────┐
 │ f4 look token: decided exposure + room reflection for metal, gloss and glass         │
 │ per material: chroma and hue against the reference, pattern present, grain direction │
 └──────────────┬───────────────────────────────────────────────────────────────────────┘
                ▼
        version → vendor accept / revise (unchanged flow)
                │
                └─ vendor picks another library material for a part (Materials area, §11)
                   → MATERIALS and RENDER run again on the same geometry → new version. No agent, no AI call.
```

Rules that hold across the picture:
1. Every new behaviour is behind a version string; older versions stay byte-identical (the existing test pattern).
2. A new check produces lines first. It may refuse only after its false-alarm rate is measured on a second batch.
3. No tool description grows. New text goes into the system prompt, answers and refusal lines, and each step counts
   its bytes against `maxToolDescriptionChars` and `maxToolsJsonBytes`.
4. The perception service is never required: if it does not answer, the run goes on as today and says so once.
5. Whatever the photo measures wins over a default: measured colour over typed colour, measured contrast over the
   family's "always textured" rule.

---

## 3. Design decisions inside the steps

### 3.1 Finish and prompt versions

| Name | Content | State |
|---|---|---|
| `f1`, `f2`, `f3` | unchanged; f3 = f2 + swatch content guard | exist; f3 is flag-only |
| **`f4`** | f3 + material library | step 1–3 |
| `sc-4f` | §5.0i run-control and finish fixes, **without the marks gate** | step 0 |
| `sc-4g` | reserved by §5.0i for joint refusals; not used by this plan | — |
| **`sc-4h`** | sc-4f + family sentence + regions for every material (requires f4) | step 2 |
| **`sc-5a`** | sc-4f + V1 lines in build results (as built; no material selection) | step 4 |
| **`sc-5b`** | sc-5a + closed-question review; its gate failed, production refuses it | step 5, parked |
| ~~`sc-5c`~~ | struck out: sorts below `sc-5e`. Never built, never to be used | — |
| `sc-5d` + prelude **`p3`** | reserved: `wall`, `pad`, `lean` helpers | step 7, not built |
| **`sc-5e`** | sc-5a + sc-4h's material selection (requires f4), without sc-5b's review | integration, §3.1a |
| **`sc-5f`** | sc-5e + product masks: the precheck's box, regions held to the mask, product crops | step 6 |
| `sc-6*` | form spec and compiler | not started; gate in step 8 |

#### 3.1a Integration: `sc-5e` (2026-12-21, branch `feature/oc30-integration`)

Joins step 0 and step 4 (`feature/oc27-step2c`), OC-31 (`feature/oc30-models56`) and steps 1 and 2 (`feature/oc30-f4` at `ad10b1b27`).
- **Rules.** Tools, system prompt and gates are sc-4h's; build lines and joint rules sc-5a's; the reviewer sc-4f's. It has no text of its
  own, so sc-4h's and sc-5a's pins cover it. Without a library release (empty pool) a round runs as sc-5a.
- **By name, never by order.** `PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS` = sc-4h, sc-5e. `PHOTO_MODEL_CLOSED_REVIEW_VERSIONS` = sc-5b:
  that review was asked as "sc-5b or later", which sc-5e (4.05) would have taken. V1 stays "sc-5a or later".
- **`sc-5c` and `sc-5d` sort below sc-5e.** Step 6 was built on top of sc-5e as `sc-5f` and `sc-5c` is struck out, so that no name has two meanings.
  Step 7 takes a name after `sc-5f` in the same way; `sc-5d` stays only a placeholder for it.
- **One rule of its own.** V1 treats a see-through material as not hiding what is behind it, by an English word list. sc-4h asks for
  names "in English or Turkish", and a build's glass often has no alpha (batch 1: one of two), so a `buzlu_cam` door would have given
  false "hidden" lines. With material selection V1 reads the name's family (`isSeeThroughName`); sc-5a and sc-5b are unchanged.
- **Unknown configured versions fail.** One list (`config/photo-model-versions.ts`) feeds the env schema and the config; the config throws on a
  value it does not know, for the prompt and the finish version. `prompt-versions.spec.ts` holds every configurable version to every list.
  Not covered: a *stored* version from a newer API (after a rollback) is still read by order, and an unknown stored finish as f1, silently.
- **Finish.** sc-5e and sc-4h need f4 on every stack while DETAILED is on (OC-31's rule for pairings). Production takes f3 or f4 for
  sc-4f and sc-5a.

**Flags, test stack:** `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5e`, `PHOTO_MODEL_FINISH_VERSION=f4`, `MATERIAL_LIBRARY_VERSION=v1`,
`AI_CAPTURE_BUILD_MODEL=claude-opus-5-6`, `AI_CAPTURE_JUDGE_MODEL=claude-opus-5-6`, `AI_CAPTURE_REFINE_MODEL=claude-opus-5-6` (or the three lines absent),
with DETAILED's existing switches; `PHOTO_MODEL_COST_MODE` and `PHOTO_MODEL_MARKS_GATE` as step 0 decided.

**Deploy order.** (1) 30-day retention checked for Opus 5.6 (OC-31 §7); no DETAILED round in progress. (2) Backup, then the additive
`20261221180000_library_material` migration. (3) The library rows, REVIEWED and `ai_pickable`, and the `matlib/v1/` objects in `S3_BUCKET`.
(4) The API with the 5.6 model lines, still on sc-4f with f3. (5) The three flags of sc-5e and f4 together. `infra/deploy.sh` runs (2) and (4) in
one go, which is safe: no version but sc-4h and sc-5e reads the table. An empty or missing library is not an error: rounds run as sc-5a.
**Production has no way to do (3) yet:** `matlib-ingest.ts` refuses anything but the test stack.
Rollback: the version back to sc-4f and the finish to f3, let every sc-5e round end (an older API would read one by order and give it sc-5b's
review), then the API. On it a correction of a finished sc-5e product reads f4 as f1 and ignores its picks. The table stays.

Standing owner rulings and how f4 relates to them:
- "f2 only after the fix": f2 is never made the default. f4 contains f3's guard and replaces the f2 path for almost
  every material. f4 becomes the default only after the gates of steps 1–3 and the owner's look at the sheets.
- "The model must output what it sees": handled by rule 5 above and §3.3.

### 3.2 What the agent does for materials

As C §3.1, with two changes:
- the family sentence goes into the system prompt of `sc-4h`;
- §5.0i 1(b) and 1(c) (swatch size rule, "plain on a patterned name" question) stay for the photo-swatch route only.
  For library families the question of 1(c) is answered by the measured contrast, not by a second `finish` turn.

### 3.3 Colour regions: one interface, two sources

```
RegionSource = 'agent' | 'mask'
region → content guard (f3: "far" share, bimodal) → measured colour + features
regions of one material → median by lightness when they spread (already in combineColourRegions for 3;
                          add the 2-region case: keep the one nearer the family's band and record REGION_SPREAD)
```

- Step 2 uses `agent` regions (1–3 per visible material, small).
- Step 6 adds `mask` regions: the largest clean rectangles inside one colour cluster of the product mask. They replace
  the agent's only if they beat them on the offline comparison of step 6.
- The report records the source and every refused region.

**Plain or textured** (replaces C's "never plain"):
- contrast of the accepted regions ≥ the pattern threshold → library texture, whatever the agent said;
- contrast below the family's floor and the name carries a species or weave word → the family's quiet variant;
- contrast below the floor and the name is generic ("wood", "white", "panel") → flat measured colour, class
  parameters (roughness, clearcoat) still applied;
- no accepted region → the family's default variant in its default colour band, recorded `NO_REGION`.

### 3.4 Library size: everything ingested, a reviewed pool for the AI

The whole of both sources is ingested (§11). The AI does not pick from all of it. It picks from the **reviewed pool**:
materials an admin has seen on a QA board, with a verified real-world size and grain angle.

The pool at f4's launch is about 36: C's 12 from the spike, plus natural oak, light oak, walnut natural, beech or
maple, pine, black-wood, white and beige marble, travertine, linen, coarse weave, chenille, brown and black leather,
rattan, brushed steel, gold, clear and smoked glass, mirror, and the parametric lacquer, melamine, plastic and
powder-coat rows. Every run logs the family it asked for and the fallback it got; the pool grows from that log and
from admin review sessions (step L6) towards a few hundred. A vendor may choose any visible material, reviewed or not.

### 3.5 The review

One call, no tools, fixed output schema, reserved when the round starts (B §2.7 "Calls"). Input: product crops (full
overviews until step 6) and the clay views. No table. Questions from B's catalogue, the structural ones first: one
piece or separate blocks; back leans or upright; arms flare; left equals right; seat meets the arms; panel continuous
or stepped; counts of repeats; recess present on a face. Each answer has "cannot tell". Code compares the answers with
the same attribute measured on the build and returns lines.

Not taken from B for now: matched cameras, the control pair, skipping the review when gates agree.

### 3.6 What V1 contains

1. **Hidden part**: a part no view shows (part-id buffer, 6 axis views + 8 diagonals; glass drawn in a second pass
   that does not write depth) that lies just under or inside another part's solid, or that showed in an earlier build of
   the round. Other hidden parts are only counted for the admin log. (Step 4 spec S4.2: "inside a solid" replaces B's
   "the table row places it on an outer face"; M09's display was buried from b2 on, so "became hidden" alone misses it.)
2. **Twin identity**: parts that are mirror images by name or position are reflected across x = 0 and compared.
3. **Drift since review**: part list, visibility and boxes of the finished build against the reviewed build.
4. **Joint footprint**: the joint is read over the whole contact area, through an intermediate part, and a joint that
   names no part says so (verified finding 7). The 5 mm tolerance is not widened.

Needs one new export from `agent-overlay.ts` (part id and depth per pixel) with sc-4e's overlay bytes pinned.

---

## 4. Ordered steps

Days are working days for one implementer plus the usual spec, architect review and code review. AI cost is the
change per run against batch 1. "Offline gate" means no paid call.

### Step 0. Run-control and cost hygiene (`sc-4f`, lean mode on the test stack)

- **Work (3–4 days).** §5.0i items 2, 4–6, J and the metrics fix as amended by its architect review; the stashed
  `sc-4f` WIP is reviewed, not discarded. Kept from that review: the review cap computed from the calls left (item 6),
  the f3 pairing (item 2), single-photo PnP deferred (item 9). Changed: the marks gate (item 8) sits behind its own
  switch and stays off (D9); the deferred drift check (item 7) is step 4. All `measure` refusals in one answer.
  Escalation only on a structural difference, never on a count of remarks. Worker concurrency or queueing such that a
  round does not sit idle over 5 minutes between calls.
- **Lean mode, lever by lever.** OC-29's own replay shows the built lean rules can cost more (the sehpa went from 0.90
  to 1.07 because an Opus review follows a three-difference Sonnet review). So step 0 turns on only the levers its
  replay shows cheaper on the 17 recorded runs; the Sonnet review is the candidate, the Opus re-review rule is not.
- **AI cost per run:** −0.10 to −0.45 USD (estimate; §6).
- **Offline gate:** `oc29-replay.ts` on the 17 recorded runs with the new rules: no run dearer than recorded; the M49
  dresser and M60 reviews complete inside the cap; M19 and M28 do not escalate; joint lines on the recorded builds:
  the 3 true alarms kept, at most 2 false ones left; version pins for sc-3…sc-4e unchanged.
- **Stop/go:** go if the replay shows a median saving ≥ 0.10 USD and no lost true alarm.

#### Step 0 specification (`sc-4f`, 21 Dec, no AI call)

Verified in the code at `8ef1ec40e` and on batch 1's files (`/home/ulas/work/oc27-tmp/batch1/<id>/`). Numbers are measured
unless marked as an estimate.

**S0.1 What really cut the M49 and M60 reviews, and made the idle gaps.** Every batch-1 run counted more round calls than it
made: the version reports' `roundCalls` against the ledger rows are 24/10 (M49 dresser), 24/12 (M60), 33/21 (M28), 22/15
(M09) and 2 to 14 more on every other run. The extra counts come one a minute inside the gaps (M60 7 in 10 min, M09 7 in 8,
M32 5 in 9), which is the runner's 60 s BUSY retry (`PHOTO_MODEL_BUSY_RETRY_MS`): `converse` takes one lease per vendor
(`vendor:<id>:build`, `ai.client.ts`), batch 1 ran 5-6 rounds per test vendor at once, and a call refused `AI_BUSY` before it
is sent stays counted (`note()` gives a count back only for `AiNotSentError`). So M49's review started at round call 12 of 24,
made two calls (13, 14), and the round reached 24 with no further call sent: "review unavailable", then `CALL_CAP`. M60 was told
to finish at "3 left" with 12 real calls. The same BUSY loop is the cause of the >5 min gaps (each gap holds 1-7 refused tries)
and of the 11-20 min before some first calls. The review cap alone (item 6) would not have saved either review.

**S0.2 Run control (`sc-4f` rounds unless said otherwise).**
1. *A call not sent is not a call.* `AI_BUSY` (the vendor lease) and `AI_RATE_LIMITED` (the provider's 429, not billed) give back
   the count `note()` wrote (`unnoteAgentCall`), in the agent and in the reviewer path, and release the row after 15 s
   (`PHOTO_MODEL_BUSY_RETRY_MS_SC4F`; the provider's `retry-after` when longer), uncounted. One log line per refusal (code only).
2. *Admission per vendor (all DETAILED rounds, the claim).* A DETAILED run at `PREPARE` is not due while its vendor already has
   `PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR` (new env, 1-8, default 2) DETAILED runs in a claimable status at `CLASSIFY`, `AGENT`,
   `AGENT_BUILD` or `AGENT_CHECK`. A held run has made no paid call and has no cache to lose; with one lease per vendor, two
   rounds wait at most one call of the other (agent calls ≤ 300 s, batch 1's median ≈ 15 s). Other steps and FAST are not
   affected. Real-database test in `test/photo-model-runs.db-check.ts` on a throwaway container (never `oc-test-postgres` or
   `keyif-prod-*`).
3. *The review's calls reserved at its start* (WIP, §5.0i item 6): `min(4, callCap − roundCalls − AGENT_FINISH_NOW_CALLS − 1)`,
   under 1 waived (`work.reviewWaived`, finish's check gate lifted while the cap is the same), stored in `check.maxCalls`; the
   lean Opus re-review (kept only for a refused Sonnet review, S0.4) recomputes it at its own start.
4. *A forced final answer.* The reviewer call that reaches `maxCalls`, or after which the round's own calls left would be under
   the reserve, is sent with `tool_choice: none` (as OC-29 F): a review cut by its cap still gives a verdict.
5. *The marks gate* (§5.0i item 8, WIP) moves behind its own switch `PHOTO_MODEL_MARKS_GATE` (default off, owner D9), recorded
   per round at PREPARE (`work.marksGate`); off, sc-4f never refuses a build for marks. *Marks kept on a resend* (item 3(b),
   WIP): a full `measure` resend without marks keeps the accepted table's.

**S0.3 Escalation on a structural difference only.** sc-4f's reviewer answer asks each difference's `kind`: `structure` (a part
missing or extra, or parts joined or placed in a different arrangement: what stands on what, one piece or several), `size`
(a dimension or position) or `detail` (a groove, slot, pattern or edge on a part that exists). The reviewer text is a user
message (no tool description grows). A MODERATE round's review escalates (REVIEW_DIFFERENCES) only when it lists at least one
structural difference: a difference marked `structure`, or a `missing`/`invented` entry that names no part of the reviewed
build (its words, less position words, match no part name's). Never by a count. The other triggers (two different build
failures, budget or calls with no passing build) are unchanged. Batch 1: M19's review lists 8 size differences and M28's two
details plus two `missing` entries that name its pedestals (a slot, a pattern): neither escalates (recorded: both did, +0.70 and
+0.32 USD Opus).

**S0.4 Lean levers in sc-4f.** `PHOTO_MODEL_COST_MODE=lean` on an sc-4f round turns on one lever only: a SIMPLE or MODERATE
round's review on Sonnet medium (OC-29 decision 2) **without** the Opus re-review at three differences. Its refusal fallback (a
Sonnet review refused by the model is asked of Opus once) stays. Not in sc-4f: the lean texts and tools, effort medium for the
agent (D, an assumption the replay cannot price), the COMPLEX Sonnet build phase (E, quality unmeasured; D10 keeps COMPLEX on
Opus) and the lean escalation threshold (replaced by S0.3). Standard mode: sc-4f's reviewer is the tier's, as before.

**S0.5 `measure` refusals in one answer.** A thickness row refused for its kind, its range or both gets one line naming the kinds
that fit its name and hold its value (`top_band: use glass (4-19 mm) or trim (3-40 mm), which hold 12 mm`), or saying that none
does (measure it again). New kind `trim` (3-40 mm: a band, strip, edge or moulding), allowed for every named family, in sc-4f's
schema enum only (7 bytes; the tool list stays within `maxToolsJsonBytes`, no description grows). Batch 1: M19 spent three
`measure` calls on `top_band` (apron → other → glass/top) and M32 two on `seat_base`.

**S0.6 Joint lines (§5.0i J as amended; `JointRules.sc4f`, sc-4d/sc-4e probes unchanged).** Replayed on all 38 recorded
builds with joints: the rules before sc-4f reproduce every recorded verdict and value. Three fixes, each product-neutral:
- *A name no part answers to* is "not read" (`unmatched`, a line of its own, never JOINT_UNMET): M18 b1 (3 lines), M49 b1.
- *A part between them*: a gap that other parts fill, touching both along the probe line within the tolerance, is met via that
  part (`via`): M19 b2 (top over `top_band`), M14 b2 (body over `ledge`).
- *The far end of a sloped body*: a top/bottom joint reads a body at its end next to b; the far end only gives the bodies the
  near end lacks (a short leg of a set). The line through a splayed or sloped body's far-end centre leaves it through its side:
  M54 b1-b5 (81-104 mm, the near-end probe reads −1/−2), M14 b4 (80 mm, near end 0). The "ring read at its centre" diagnosis
  of the synthesis does not hold on the files: the ring is never probed at its centre.
- The 5 mm tolerance is not widened. Left false: M47 b2 (side rails 40 mm into the front legs, a butt joint) and M20 b2
  (−5.5 mm). True alarms kept on all three products: M05 b3 (9.5 mm), M24 b1 (4 lines), M47 b1 (the back cushion, 16.7 mm).
  Lost: M47 b1's two bracket lines (220 mm), which are the same far-end reading as M54's (the bracket's foot touches the rail,
  −1 mm; its top leans back): reported, not hidden.

**S0.7 Metrics.** An sc-4f version's report adds `measurements.joints`, `measurements.marks` and `measurements.frontCamera`
(the accepted table's), and `jointsChosen` (`met`, `unmet`, `unread`, `unmatched` of the finished build). The batch tool
(`batch1/tools/summarize_batch.py`, not in git) reads them instead of the last JOINT_UNMET log line and any `marks` key.

**S0.8 Offline gate (`scripts/oc30-step0-replay.ts`, `scripts/lib/oc30-step0.ts`).** Per run, from the ledger, the runner's
"round calls" lines and the transcripts, without the sc-4c steps batch 1 already ran: each step is a *decision* (the code's
own functions on the recorded inputs), a *rate* (recorded tokens at other prices or cache states) or an *assumption*. Counted
toward the stop/go: decisions and rates. Additions priced too: the extra reviewer calls of a review that now completes (M49),
the rebuild a reviewed finding gets when calls are left (M60), sc-4f's swatch and plain-name `finish` turns where the recorded
finish inputs would draw them, each at its recorded turn's tokens.

**S0.9 Versions, flags and deploy.** sc-3…sc-4e pins byte-identical; `AT_SC4F` pins the sc-4f tools and reviewer text. Env:
`PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-4f` (production needs `PHOTO_MODEL_FINISH_VERSION=f3`), `PHOTO_MODEL_MARKS_GATE`
(default false), `PHOTO_MODEL_DETAILED_ROUNDS_PER_VENDOR` (default 2), `PHOTO_MODEL_COST_MODE=lean` on the test stack. API only,
no migration. Deploy the API, then the flags; rollback: flags first, then the API (§5.0i's rollback rule; an older API drops
`maxCalls`, `reviewWaived`, `marksGate`, `jointsChosen`).

**S0.10 Not reached in step 0, recorded.** §5.0i items 4 (soft forms: a zero crown/edge radius needs `flat`/`sharp` or a zoom;
the reviewer's soft-part line) and 6 (typical sizes as an estimate band) change what the agent and reviewer are told and cannot
be checked offline: the next paid batch. Item 5 beyond `trim` (repeated parts sharing one zoom as finish's evidence, an earlier zoom counting) needs the
evidence gate's two-photo rule re-read against M47's lines: deferred with them. The single-photo PnP and the drift check stay
deferred (§5.0i items 9 and 7, step 4).

**Architect review of the step 0 spec (21 Dec), applied; it supersedes S0.1-S0.10 where they differ.**
1. S0.1's cause is *inferred from the count gaps* (no BUSY line was logged: `logRefusal` logs only invalid requests; the ledger
   holds only `success` rows, so no 429 happened). sc-4f now logs one line per call the model did not answer.
2. A given-back count needs its own bound: `work.notAnswered` counts them, `AGENT_NOT_ANSWERED_MAX` (30) then finish-or-fail;
   the retry backs off 15, 30, 60 s. Kept to sc-4f (no transcript changes, but older rounds keep their exact run control).
   Not done, recorded: other client-side refusals before the send (the reserve's `AI_BUDGET_EXCEEDED`, the lease store down,
   a stop between note and send) still count; checking the vendor lease before `resolve()`/`note()`; `paidCalls` given back.
3. Admission: inside the `due` CTE before `LIMIT 1` (as written); `WAITING_BUDGET` not counted; a *soft* bound (two claims
   at once may admit one more); **default 0 = off**, so the API deploy changes no claim until the flag is set. FAST runs share
   the vendor lease and each API process still serves three rows a tick, so the 5-minute bound is not a guarantee: the next
   batch measures the gaps. Real-database test on a throwaway container (`test/photo-model-runs.db-check.ts`, 68/68).
4. S0.4 has its own stored key: an sc-4f lean round records `work.leanReview`, never `work.lean`; `leanRules` is sc-4c…sc-4e
   only, so an sc-4f round's texts, tools, effort, build phase and escalation are the standard ones byte for byte; an older API
   reading the round as sc-4e sees no `lean`.
5. S0.3 on recorded answers is partly by construction (they carry no `kind`); the `missing`/`invented` test is the decision the
   replay can check: an entry is a detail when a part name of the build follows a placing word (on, of, at, in, along…);
   `between` is not one ("a shelf between the legs" is a part). M28's two entries name its pedestals that way: no escalation.
6. `trim` only for names with a band, strip, edge, moulding, lip or bead word (a top or a seat keeps its own range);
   `THICKNESS_KINDS` and its texts are unchanged for older versions (a separate `THICKNESS_RANGES`). The early `no()` returns of
   `measure` (a malformed row) stay one-at-a-time: they are shape errors of the call, not refusals of a reading.
7. Review cap: under 2 calls the review is waived (a 1-call review would have no zoom); the "calls left" rule is
   `reviewCapOf(noted run) < 1`, i.e. `callCap − roundCalls < AGENT_FINISH_NOW_CALLS + 2` (the review then leaves exactly
   `AGENT_FINISH_NOW_CALLS + 1` calls: a rebuild and the finish margin).
8. Joints: the chain walk leaves out parts made of a's or b's meshes. M47 b1's two bracket lines (the foot touches the rail at
   −1 mm; the 220 mm comes from the far end of a leaning bracket) are counted as false alarms removed; M47 b1 stays a true alarm
   through its back-cushion line.
9. Rollback: an older API drops `unmatched`, `via`, `notAnswered`, `leanReview`, `jointsChosen`; it reads a stored `trim` row as
   an unknown kind (the row is left out of the table on read). Drain or end in-flight sc-4f rounds before an API rollback.
10. §5.0i item 1(b)/(c) (the overview swatch cap and size rule, "plain on a patterned name") were in the stashed WIP. Priced on
    the recorded finish inputs they fire on 15 of 17 runs and make M05, M47 and M54 dearer than recorded (+0.05 to +0.06 each,
    an Opus `finish` turn) against the gate "no run dearer". **Taken out of sc-4f**; they belong to the photo-swatch route of
    `sc-4h` (§3.2), where step 2's replay prices them against f4's region gates. The WIP diff is kept at
    `/home/ulas/work/oc27-tmp/step0/sc4f-wip-original.diff`.

**Code review of the step 0 commits (21 Dec), applied.** An sc-4f lean round lowered the COMPLEX and escalated reviewers to
medium through `leanReviewerTier`: sc-4f now uses `sc4fLeanReviewerTier` (Sonnet medium for a SIMPLE or MODERATE round's own
review only; every other review is the tier's). Without the reviewed build's parts no structural decision is made (no
escalation). The classifier falls back to its default tier at the refusal bound. `jointsChosen` reads the chosen build's try.
The replay prices a Sonnet review only before a kept escalation, takes a review as completing at a cap of 2 or more, and
reads sc-4f's range-only line. Recorded, not changed: "a drawer in the cabinet" reads as a detail of the cabinet (no
escalation); the next batch shows whether that misses a real missing part.

**Replay result (`scripts/oc30-step0-replay.ts /home/ulas/work/oc27-tmp/batch1`, exit 0).** Recorded 20.315 USD, sc-4f 17.428
(decisions, rates and the priced additions), 17.400 with the one assumption (S0.5's dropped re-refusal on M19). Median
saving 0.131 USD a run; no run dearer; M49's review answers inside its cap of 4 and M60's finding gets its rebuild (both priced
in); M19 and M28 do not escalate; joint lines: 3 of 3 true alarms kept (M05 b3, M24 b1, M47 b1), 2 false cases left (M20 b2
−5.5 mm, M47 b2 −40 mm butt joints). **Gate: go.**

### Step 1. Material library core (`f4`, offline only)

- **Work (6–7 days).** Ingest tool built for the full catalogue from the start (§11.3), run first on the reviewed
  pool of about 36 with QA boards; the `LibraryMaterial` table (§11.4) instead of a manifest file in the repo, with the
  library version recorded in every finish report; tint (gain, two-point, contrast, hue-move rule); apply (three maps,
  extensions) written so that applying to an already finished GLB replaces the slot (needed by step L2); grain from
  the part's principal axes; size ladder; report. Offline path through `oc27-refinish.ts --finish f4`.
- **AI cost per run:** 0.
- **Offline gate:**
  1. f1, f2, f3 fixtures byte-identical.
  2. All 17 batch-1 builds re-finished with hand regions and hand families: every textured material has contrast
     ≥ 0.03 and chroma within 6 C* of its reference; GLB ≤ 6 MB on all 17; `normalizeGlb` keeps all extensions.
  3. Owner looks at the 17 photo-against-render sheets and at the QA boards.
- **Stop/go:** go if the owner calls at least 12 of 17 sheets "material reads right" apart from lightness. Fewer:
  fix variants before step 2.

#### Step 1 specification (2026-12-21, verified against `8ef1ec40e`)

Rules that apply: the capture workflow (verify, spec, architect review, implement, review, local commit), evidence-based
reporting, no push, no PR, no paid AI call, no sudo, no production write. Test stack only: database `oc_test_oc27`
(`oc-test-postgres`, 127.0.0.1:5443), bucket `oc27-seed` on `oc-test-s3` (127.0.0.1:9000), prefix `matlib/` only (the bucket
already holds `light-profiles/` and `products/`). Production containers run on the same host: every writing tool refuses to
start unless the database name is `oc_test_oc27`, the bucket is `oc27-seed` and the endpoint host is loopback.

Verified facts this spec relies on:
- `FinishVersion` is `'f1' | 'f2' | 'f3'` (`swatch-tile.ts:64`); `finishFromF2` covers f2 and f3. The literal unions that
  f3 touched are in `env.schema.ts`, `app-config.service.ts`, `agent-loop.ts` (4 places), `runner-fakes.ts`,
  `refinish-pack.ts` and `oc27-refinish.ts`.
- `finishAgentGlb` is pure (bytes in, bytes out) and runs in `finish-thread.ts`; its f1–f3 outputs are pinned by
  `agent-finish.spec.ts`. Baseline for gate 1 recorded before any edit: f1/f2/f3 GLB and report sha256 of the 17 batch-1
  packs (`oc27-tmp/f4/base/pristine-sha.txt`).
- Batch 1 is not a refinish pack; a private adapter (`oc27-tmp/f4/scripts/make-packs.ts`) builds packs from it (symlinks).
  The finish input is the chosen build's `out-*.glb`, not `evidence/build.glb` (already f2-finished on 12 of 17).
- Licence pages fetched today hash exactly as C §1 recorded (`eb743810…`, `86d690c1…`): the hash check is stable.
- ambientCG's downloads are `https://ambientcg.com/get?file=<id>_2K-JPG.zip` (zip of maps); Poly Haven's are listed by
  `https://api.polyhaven.com/files/<id>` and served from `dl.polyhaven.org`. Saved listings: `matlib/api/`.

**S1. Versions.** `FinishVersion` gains `f4`; `FINISH_VERSIONS` lists it; `finishFromF2(f4)` is true (f4 = f3 + library). New
helper `finishVersionOf(value)` (unknown → `f1`) replaces the literal checks. Env `PHOTO_MODEL_FINISH_VERSION` accepts `f4`;
the production rule "sc-4a… needs f2" accepts f4 as it accepts f3. Hooks outside the finish (minimal, listed in the commit):
`agent-loop.ts` (DetailedWork type, `detailedWorkOf`, round start, revision base: the same four lines f3 changed),
`app-config.service.ts`, `env.schema.ts`, `runner-fakes.ts`. In the loop f4 is f3 plus `report.version: 'f4'` and the
library version; no library material is chosen in the loop until step 2 (`input.library` absent → f3's bytes with the
version field changed). New env `MATERIAL_LIBRARY_VERSION` (string, default `v1`) is read only by the offline tools in
step 1.

**S2. Library rows.** Prisma model `LibraryMaterial` (table `library_material`), additive migration, applied with
`prisma migrate deploy` to `oc_test_oc27` only. Fields as §11.5 with these choices: unique (`slug`, `libraryVersion`);
`source` enum `POLYHAVEN | AMBIENTCG | GENERATED | PARAMETRIC`; licence fields named as `CatalogSourceTexture`'s
(`licenceId`, `licenceUrl`, `author` → `authors` text[], `sourceUrl`, `changes`) plus `licencePageSha256`,
`licenceFetchedAt`, `fileShas` (json: file name → sha256 of each downloaded master); `class`, `family`, `nameTr`, `nameEn`,
`tags` text[]; `colourLab` float[3], `contrast`, `anisotropy`, `grainAngleDeg` (nullable), `features` json;
`repeatWidthMm`, `repeatHeightMm`, `scaleEstimated`; `tintMode` enum `GAIN | TWO_POINT | FIXED | FACTOR`; `params` json
(roughness, metallic, normalScale, chromaKeep, contrastMatch, extensions, base colour for parametric, two-point defaults);
`maps` json `{ colour?, normal?, mr? : { key, sha256, px, bytes, mime } }`; `masterKeys` json (local paths of masters, not in
the bucket, §11.4 recommendation); `thumbKey`, `sphereKey`; `level` enum `INGESTED | REVIEWED`; `visible`, `hiddenReason`,
`aiPickable`; `duplicateOfId`, `variationGroup`; `reviewedById`, `reviewedAt`. The starter pool is written as
`INGESTED`, `aiPickable false`: only the owner's look at the boards makes them `REVIEWED` (a later one-line update).
No `PhotoModelVersionMaterial` and no favourites table in step 1 (L2/L3).

**S3. Objects.** Runtime pack and thumbnails in the bucket, content-addressed: `matlib/<libraryVersion>/<sha256>.<ext>`.
Masters (2K as downloaded) on disk under `/home/ulas/work/oc27-tmp/matlib-masters/<source>/<assetId>/`, sha256 recorded.
A re-run never overwrites: an existing key with the same sha is skipped; a row with the same slug and version and the same
file shas is left as is; a different sha under the same slug and version stops the run (a new version is needed).

**S4. Ingest tool** `apps/api/scripts/matlib-ingest.ts` (+ `scripts/lib/matlib/*`), offline, resumable, built for all
2,949 assets; this step runs it with `--pool starter` only.
- *List*: from the saved listings (`--listing-dir`, default `matlib/api/`); `--live-list` re-lists (paced) for L1.
- *Licence*: fetch each source's licence page once per run; sha256 must equal the recorded value, else stop
  (`--licence-read <sha>` after a person read the new page). The CC0 legal code is recorded by its sha too.
- *Hosts*: an allowlist (`api.polyhaven.com`, `dl.polyhaven.org`, `ambientcg.com`, `docs.ambientcg.com`,
  `polyhaven.com`, and `acg-download.struffelproductions.com`, where `ambientcg.com/get` redirects: checked today with
  one HEAD request) checked on every URL and on every redirect (redirect: manual, each hop re-checked).
- *Pacing*: one connection, at least `--pace-ms` (default 4000) between requests to a host, 2 retries with back-off,
  User-Agent from `MATLIB_USER_AGENT` (default a generic `matlib-ingest/0.1 (offline CC0 import; paced)`; the owner
  sets the identifying one before L1). Download state is a resumable journal (`<masters>/journal.jsonl`).
- *Download*: Poly Haven 2K JPG `diff`, `nor_gl`, `rough`, `arm` (metal from `arm`'s B when present), `disp`, `AO`;
  ambientCG `_2K-JPG.zip`, unzipped with the system `unzip` into a fresh directory, only names of the expected pattern
  (`<id>_2K-JPG_(Color|NormalGL|Roughness|Metalness|Opacity|Displacement|AmbientOcclusion).jpg`) are kept.
- *Normalise*: colour 1024 JPEG q85 sRGB; normal 512 JPEG q85, OpenGL convention (ambientCG `NormalGL`, Poly Haven
  `nor_gl`); MR 512 JPEG q82 (R 255, G roughness, B metallic); alpha (Opacity) kept as a PNG mask key when present.
  Generated maps (fluted normal 128×8 PNG) by a seeded generator recorded in `params.generator`.
- *Measure*: mean colour (linear → Lab), `logContrast` (spike, moved into the repo), grain angle and coherence
  (`grainOf` of `swatch-grain.ts`), hue spread (circular std of hue over pixels with C* > 8), blob and vein shares
  (stored in `features`, not used for picking in step 1).
- *Classify*: a mapping table from Poly Haven categories/tags and ambientCG categories to class, family, visible/hidden
  with a reason, and skipped (overlay maps). For the starter pool the curated entry (S5) overrides class, family, names,
  tint mode, repeat and params.
- *tintMode* when not curated: `FIXED` if hue spread > 35° (multi-colour), `TWO_POINT` for veined marble/onyx, else `GAIN`.
- *Size*: Poly Haven `dimensions` (mm); ambientCG a per-category default (fabric 300, leather 400, wood 1000,
  stone 1500, metal 300, wicker 250, other 1000) with `scaleEstimated true`.
- *Dedup*: exact sha256 of the colour master; ambientCG variation links as `variationGroup`; a 64-bit DCT hash of a 32 px
  grey copy, same class, Hamming ≤ 6 → `duplicateOf` (the one with a real size stays visible).
- *Thumbnails*: flat tile 256 px JPEG (in the bucket); the lit sphere comes from the QA board renders (cropped per
  material) and is stored as `sphereKey`.
- *Write*: rows via Prisma, objects via the S3 client, guarded as above; a JSON ingest log per run
  (`oc27-tmp/f4/ingest/<run>.json`) lists each asset as written, unchanged, skipped (reason) or failed.

**S5. Starter pool** (`scripts/lib/matlib/starter-pool.ts`, 36 rows, curated by hand from C's spike and §3.4):
wood: teak (`ph:teak_veneer`), walnut streaky (`ph:smoked_walnut_veneer`), walnut natural (`ph:walnut_veneer`),
oak rustic (`ph:coated_pine`), oak light (`ph:white_oak_veneer`), oak natural (`ph:oak_veneer_01`), maple/beech
(`ph:white_maple_veneer`), pine (`acg:Wood098`), dark wood (`ph:dark_wood`);
stone: black-veined marble (`acg:Marble016`, two-point), white-grey marble (`acg:Marble012`, two-point), beige marble
(`acg:Marble014`), travertine (`acg:Travertine003`);
fabric: bouclé (`ph:curly_teddy_natural`), fine woven (`acg:Fabric030`), velvet (`ph:velour_velvet`), linen
(`ph:rough_linen`), coarse weave (`acg:Fabric061`), chenille (`acg:Fabric041`);
leather: brown (`ph:brown_leather`), black (`acg:Leather026`); weave: rattan (`acg:Wicker010A`);
metal: brushed brass and brushed steel (both `acg:Metal009` maps, preset F0);
parametric: chrome, polished gold, powder coat, clear glass, smoked glass, fluted glass (generated normal), mirror,
lacquer gloss / satin / matt, melamine matt, plastic matt.
Class parameters per C §2.1 (roughness, metallic, normal scale, chroma-keep, contrast match on for wood and stone,
extensions: fabric specular 0.25, bouclé and velvet sheen, clearcoat on gloss lacquer and polished stone, glass
transmission + ior 1.5 + volume thickness).

**S6. Tint** (`material-tint.ts`, pure, on linear float pixels):
- `GAIN`: out = target × ratio, ratio = (1 − k)·(Y/Ȳ) + k·(c/c̄); k = chroma-keep. **Hue-move rule**: gains g_c = target_c /
  c̄; spread = max g / min g; k × clamp((3 − spread)/1.5, 0, 1) (k falls to 0 between spread 1.5 and 3). **Contrast**:
  ratio^γ, γ = photo contrast / asset contrast clamped to [0.35, 1.1], only where `contrastMatch` (wood, stone) and a photo
  region was read; otherwise γ = 1. Two passes rescale each channel so its mean equals the target (clipped share
  recorded); clipped share > 1 % → the target's luminance is lowered until ≤ 1 % (recorded `clipLimited`).
- `TWO_POINT`: asset luminance between its median and 99.5th percentile maps base → vein (t^1.2). Base = the measured
  reference when its L* is within the row's base band, else the reference with its L* clamped to the band (glossy dark
  surfaces measure the room: M49's marble); vein = the row's vein colour. Recorded.
- `FACTOR`: no colour texture; base colour factor = target (parametric lacquer, melamine, plastic, powder coat).
- `FIXED`: the colour map as it is (plaids, prints); not in the starter pool.
- Metals, glass, mirror: preset F0 / attenuation from the row, never the measured mean.
- Target (reference) order: pin → revised → measured colour regions (f2's `referenceOf`, the median region on a
  spread as §3.3: the existing three-region median plus the two-region case — the region nearer the row's L* band) →
  the material's declared colour (recorded `DECLARED`).

**S7. Apply** (`library-apply.ts`, pure, behind `finish === 'f4'`):
- Input `AgentFinishInput.library?: { material, row (the LibraryMaterial fields the finish needs), libraryVersion,
  maps: { colour?, normal?, mr? } bytes, scale? (0.5–2), rotationDeg? (0 | 90) }[]`. The loop or the tool resolves the
  bytes; the finish never reads storage.
- A material with a library entry: its swatches are not used (`SWATCH_LIBRARY` in the swatch report) and it takes no
  f1 clearcoat by the F0 rule (the row decides clearcoat); a pin still sets its colour (the tint target).
- **Replace the slot**: the material's base colour, metallic-roughness, normal, occlusion and emissive textures and all
  its extensions are cleared first; textures no longer used are pruned. The new colour (JPEG), normal and MR textures
  share TEXCOORD_0 (REPEAT, linear mipmaps); extensions from the row are written, never marked required.
- UVs (`partFrameUvs`, new, beside `boxProjectUvs`, which stays unchanged): per primitive the area-weighted principal
  axes of its world triangles. Elongated (λ1 ≥ 2 λ2) → the long axis anchors the frame; flat (λ2 ≥ 4 λ3) → the normal
  anchors it; else the world frame. The anchor replaces the world axis nearest to it; the other two are Gram-Schmidt
  orthonormalised from their world axes; an anchor within 3° of its world axis is snapped to it (axis-aligned parts keep
  f2's world box exactly). Then f2's `faceUv`/`faceTarget`/`turnTo` in that frame, with the row's grain angle and the
  class rule (wood, brushed metal, rattan: long axis; fabric: vertical; others: none). A per-part UV offset from a hash
  of the node name (deterministic). Repeat = the row's repeat × scale.
- **Size ladder** (f4 only; f1–f3 keep theirs): (colour 1024, N/MR 512) → (1024, 256) → (512, 256) → (512, 128) →
  library textures dropped (factors kept). Swatch tiles of other materials follow the colour edge. Report the rung.
- **Report** (f4): `version: 'f4'`, `library: { version, materials: [{ material, slug, source, sourceAssetId, tintMode,
  reference (source, sRGB), target linear, gains, chromaKeep, contrast { photo, asset, gamma }, clipped, base/vein (two-point),
  repeatMm, scale, frame counts (pca / flat / world), extensions, bytes per map, primitives }] }`. No photo pixel.

**S8. Offline path.** `oc27-refinish.ts --finish f4 --library <material>=<slug> … [--library-version v1]` reads the rows from
`DATABASE_URL` (refused unless `oc_test_oc27`) and the bytes from the bucket through a sha256-checked local cache
(`MATLIB_CACHE_DIR`, default `oc27-tmp/matlib-cache`); `--colour-region` works under f4 as under f2/f3 (also for
materials without a swatch). `refinish-pack.ts` passes the regions under f4 for every material named by `--library`.

**S9. QA boards.** `scripts/matlib-board.ts`: six materials per board on a sphere, a 0.24 m panel and a slab, through the
same apply path, rendered with the worker's `oc27-refinish-glb.ts --render` (DETAILED, exposure unchanged); a labelled
montage with the row's slug, source and repeat; sphere crops become `sphereKey`.

**S10. Gate measurement** (offline, `oc27-tmp/f4/scripts/`, not shipped): per product the f4 GLB is rendered (six views) and
a second render of the same GLB with each material replaced by a distinct flat unlit colour gives a material mask per view
(eroded 3 px). Per textured material (colour texture from the library: wood, stone, fabric, leather, rattan) on the views
where its mask holds ≥ 400 px: `logContrast` over the masked pixels ≥ 0.03; |C*render − C*target| ≤ 6; ΔL reported, not
gated (D2). Size gate on the API GLB and on the worker's normalised `model.glb` (≤ 6 MB); extensions listed before and
after `normalizeGlb` must match. If the mask render cannot be made, hand boxes on the views as in C §4.5.

**S11. Tests.** Byte identity f1/f2/f3 (existing fixtures + the 51 recorded pack hashes); f4 with no library = f3 bytes
except the report's version; tint units (mean = target ± 0.5 %, hue-move k, contrast clamp, two-point band clamp, clip
limit); PCA frame (axis-aligned box → world frame exactly; leaning bar → long axis; flat tilted panel → normal);
apply twice = same bytes as once; replace clears an f2 swatch's texture; extensions survive `normalizeGlb`-like
`dedup/flatten/prune` in a unit test; ladder order; ingest units (host allowlist incl. redirects, licence hash stop,
zip name filter, tintMode rule, dedup hash, write guard refuses non-test DB/bucket/endpoint).

**Architect review (2026-12-21) and what changed.** All seven MUST items and the SHOULD items are taken, as follows; they
override S1–S11 where they differ.
- A1 (versions): every literal site changes — `swatch-tile.ts` content guard (`finishFromF3`: f3 and f4), `agent-finish.ts`
  (report version, the version passed to `swatchTextureOf`), `photo-model.runner.ts:301`, and `agent-loop.ts` at five
  places (334, 460, 936, 1059, 2881) through one helper `laterFinishOf`. The "f4 without library = f3 bytes" test includes
  a mixed swatch, so a lost content guard shows as a byte difference.
- A2: the two-region rule is a new f4-only function (`libraryReference`); `combineColourRegions` is untouched.
- A3: two-point has a per-row `veinPolarity` (`LIGHT`: median → 99.5th percentile; `DARK`: median → 0.5th percentile) and
  the base keeps its own variation (base × Y / Y_median on the base side). Unit test for each polarity.
- A4: idempotence is defined on the slot (`applyLibrarySlot` twice = once). Under f4 the pre-finish base colour, roughness
  and metallic of each library slot are kept in the material's `extras.f4Base`, and a re-apply reads them. L2 applies to the
  version's `build.glb`, never to the worker's `model.glb` (`normalizeGlb` re-centres it).
- A5: the gate's contrast is read per face region (material mask ∩ one face direction from a normal pass, largest connected
  component) and the f3 GLB of the same product goes through the same measurement as a negative control; the gate is valid
  only if flat materials read < 0.03 there.
- A6: the migration is additive but it is a live schema change the next deploy of this branch would apply (D16). It is
  committed with that warning; the owner's go is needed before merge. It is applied by hand only through a guard script that
  checks database name, host and port (`oc_test_oc27`, 127.0.0.1:5443) before `prisma migrate deploy`.
- A7: no declared-colour fallback. Without a region the target is the row's default colour (`params.defaultLinear`),
  recorded `NO_REGION` (§3.3).
- A8 (pins): a pin's colour is the tint target; a split copy `<material>_<hex>` inherits its material's row and gets its own
  tint; the row's roughness and metallic win except on a pinned or released metal, which keeps the pin and takes no library
  material (`LIBRARY_PINNED_METAL`); library slots are excluded from the F0 clearcoat and the fabric specular lists.
- A9 (frame): per part (node), from triangle second moments; when a part is both elongated and flat (a slat) the full frame
  is used (long axis, normal, their cross product); eigenvector signs face the world axis they replace; the thresholds are
  on variances (λ1 ≥ 2 λ2 is an extent ratio of about 1.41).
- A10 (clip): γ is lowered first (to 0.35), then the target's luminance, recorded; clip-limited cases are exempt from the
  mean = target test.
- A11: γ is recorded as uncalibrated across scales (photo box against a 1K tile) and relies on its clamp.
- A12 (replace): alphaMode `OPAQUE` (`MASK` only for a row with alpha), doubleSided kept, base alpha kept, emissive factor
  black; only textures that no other property uses are disposed (no document-wide prune).
- A13: each material is tinted once at 1024; the rungs only resize. Without library input the ladder is exactly
  `TEXTURE_EDGES`. A test with eight library materials stays inside the finish thread's 30 s and 256 MB.
- A14: the finish's caller gets a `LibraryResolver`; the offline path reads a file export (`library.json` rows + maps,
  sha256-checked: `scripts/matlib-export.ts` writes it from the test database and bucket), so `oc27-refinish.ts` keeps "no
  database, no storage". `MATERIAL_LIBRARY_VERSION` stays a CLI flag.
- A15 (data model): stable `slug` (unique) plus `revision` (int) and `libraryVersion` (the release tag the revision belongs
  to); `source`, `tintMode`, `level` are strings with TypeScript unions (as `PhotoModelVersion.origin`); `author` a string as
  in `CatalogSourceTexture`; brushed brass and steel are two slugs with `derivedFrom` (the shared asset); a check constraint:
  `ai_pickable` implies `level = 'REVIEWED'`; master paths relative to a masters root.
- A16 (ingest safety): https only, at most 3 redirects each re-checked, a response size cap; zips listed (`unzip -Z1`) and
  sized before extraction, only expected names, no `/` or `..`; licence pages hashed on their extracted text; the write
  guard pins 127.0.0.1:5443 / `oc_test_oc27` and 127.0.0.1:9000 / `oc27-seed`.
- A17 (load): step 1 reuses the spike's downloads in `matlib/raw/` (sha256 recorded; their resolution is recorded as the
  master's) and fetches only the 8 missing assets from the CDN hosts (`dl.polyhaven.org` by its fixed path pattern,
  `ambientcg.com/get`); no `api.polyhaven.com` call in step 1.
- A18 (chroma target): the gate compares with the photo reference and reports the tint target beside it, with the reason when
  they differ (clip limit, band clamp); two-point compares with the tinted texture's mean; render colours are read with
  `measureColourRegion`'s band median; views combine by the median over views with ≥ 400 px.
- Nits taken: the report records `rotationDeg` and the target's origin; the size and extension check also runs on the mobile
  derivative; the roughness map is rescaled to the class mean at ingest, `roughnessFactor` 1 with a map.

**Step 1 offline results (2026-12-21, branch `feature/oc30-f4`).** Evidence under `/home/ulas/work/oc27-tmp/f4/` (private:
vendor photos; not in git).
- Gate 1 (met): f1, f2, f3 GLB and report sha256 identical on all 17 batch-1 packs (51 re-finishes, `base/pristine-sha.txt`
  against `cmp/now-sha2.txt`, after the review fixes); the unit fixtures pass; f4 without library entries gives f3's bytes.
  The 17 f4 GLBs behind the sheets were re-made at HEAD: same sha256.
- Ingest: 36 starter rows in `oc_test_oc27` (INGESTED, not AI-pickable), 105 objects (6.1 MB) in `oc27-seed/matlib/v1/`.
  8 assets came from the CDN hosts (2 Poly Haven, 6 ambientCG zips); the 6 zips were fetched twice, because the first run
  could not parse the zip listing and discarded them. Requests over four runs: 38 (20 + 14 + 2 + 2). 28 masters are the
  spike's 1K downloads, not 2K. Masters on disk 272 MB. A re-run changes nothing (2 requests: the licence pages).
  `--plan-all` on the saved listings: 1,224 visible, 1,677 hidden, 48 skipped of 2,949.
- Gate 2, hand regions and families (`picks.json`: 46 materials, 80 regions, all `MEASURED`) — **not met as written**:
  - size: met; every f4 GLB ≤ 6 MB (largest 1.90 MB, M24; 1.74 MB after `normalizeGlb`);
  - extensions: met; all kept by `normalizeGlb`, none required. Two maps are dropped there, the black and white marble
    normal maps, which are perfectly flat (one value) and which `prune` removes as solid textures (no visual change; the
    ingest should not store flat maps);
  - contrast ≥ 0.03: 16 of 21 measurable textured slots (4 more, thin legs and piping, have under 400 px in every view).
    Below: M20 mattress cover 0.003, M24 mattress 0.003, M35 lamp-shade linen 0.005, M24 bouclé 0.025, M47 canvas 0.025
    (fine weaves that do not resolve at render scale, or near-white fabric). The reading is not the one 0.03 was calibrated
    on (C §4.5: `logContrast` on hand boxes); it is a 6 px masked high-pass on the largest one-direction face region
    (`scripts/gate-measure.ts`). Its control (the f3 render, same pixels) is invalid on 4 slots where f3 applies a photo
    swatch (M05, M09g, M18, M26) and reads ≥ 0.03 from shading on 6 more, so it is clean on 11 of 17;
  - chroma within 6 C* of the photo reference: 19 of 21 (M24 walnut plinth −7.9 on 2 shaded views, from its default colour:
    no clean region; M54 oak −6.8);
  - lightness (not gated, D2): render minus photo reference ΔL* median +7.8, range −8.5 to +22.1; near-white tops clip to
    L* 100 (M18 marble top, as in f3).
- Gate 3 (owner): 17 sheets `sheets/<key>-photo-vs-render.jpg` and 6 QA boards `sheets/board-<n>.jpg`.
- Shared test database: `oc_test_oc27` now holds `20261221180000_library_material`, which branches without it lack; no
  `migrate dev` or reset against it.

### Step 2. Automatic selection and regions (`sc-4h` with `f4`)

- **Work (4 days).** Family synonym table (Turkish and English); region features; variant pick; the plain-or-textured
  rule of §3.3; the two-region spread case; gates `family:` and `region:` (once each, never near the round's end);
  system prompt sentence.
- **AI cost per run:** +0.003 to +0.06 USD (proposal C); likely net negative because swatch refusals stop.
- **Offline gate:**
  1. **Automatic pick against the by-eye pick** on the 17 builds with hand regions: same variant, or one the owner
     accepts on the sheet, on ≥ 80 % of materials.
  2. **Region robustness**: for each material, 5 jittered and 2 deliberately bad regions (floor, shadow, another part):
     the guard refuses the bad ones; the tint colour stays within ΔE00 5 across the accepted ones on ≥ 85 % of
     materials.
  3. The four batch-1 runs that gave regions (M05, M09g, M18, M26) replayed with the agent's own regions.
  4. Prompt bytes within the caps.
- **Stop/go:** go to the paid smoke (§10, P0 and P1) when 1–4 pass. If gate 2 fails, step 6's mask regions move ahead
  of the paid batch.

#### Step 2 specification (2026-12-21, verified on `2c1844c87` = step 1 + step 0 at `b5c156f2e`)

Rules as step 1: test stack only, no paid call, no push. Private evidence under `/home/ulas/work/oc27-tmp/step2/`.

**Measured before writing this.**
- Photo contrast (`logContrast`) on the 80 by-eye regions does not separate plain from textured by itself: lacquer reads
  0.004–0.21 on ordinary boxes and up to 1.17 on near-black ones (noise, reflections), oak 0.07–0.54, woven fabric
  0.02–0.97 (folds). Boxes under about 24 px on their short side read the shading across the part, not a pattern. So
  contrast decides only where the name leaves the question open, and only from regions large and light enough.
- The colour distance between a region and the build's declared colour, with lightness weight 4 (`deltaE2000(…, 4)`), is
  ≤ 11.0 on all 80 by-eye regions. f2's existing limit is 12 (`SWATCH_F2_GUARDS.measured`); it is used unchanged.
- A white floor under a cream chair is within 3 of that chair's own regions on the same scale. No colour rule can refuse it.
- Batch-1 names: 8 of 46 materials name no family (`white`, `white2`, `black`, `dark`, `taupe`, `trim`, `vent`, `blacktop`).
- A material's name lives in the build's script: asking for a new name would cost a rebuild (0.04–0.13 USD). `finish`
  already has `plain`, a list of strings, in first rounds.

**S2.1 One predicate.** `runner-rules.ts` gains `sc-4h` and `selectsMaterials(version, finish)`: true only when `version` is in
`PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS` (`['sc-4h']`, an explicit list, never "sc-4h or later") and `finish` is `f4`. Every rule of
this step asks it. `sc-5a` exists on `feature/oc27-step2c` and sorts above sc-4h; it must not take these rules by order. The
version that joins both is a new one, added to the list on purpose. All places it touches are listed in S2.9.
sc-4h keeps every sc-4f rule through the existing ordered comparisons.

**S2.2 Families** (`material-families.ts`, pure). About 45 family words with Turkish and English synonyms, matched on
`normaliseMaterialName` as whole tokens (`_`, `-`, digits and case split a name) plus `wood`/`metal` as a token ending
(`legwood`). Result: `{ family, specific, finish }`; `specific` is false for class words (`wood`, `stone`, `fabric`, `metal`,
`glass`); `finish` is a finish word (gloss, satin, matt, brushed, polished, fluted, smoked, frosted, rustic, veined, light,
dark, natural). Two families of different classes, or none: unmapped. A material whose metallic factor is ≥ 0.4 and whose name says
nothing is a metal.

**S2.3 Region guard** (`material-pick.ts`). A region is accepted when, in order: it reads (`measureColourRegion`, unchanged); its
eroded crop passes f3's content guard (`mixedShare` ≤ 0.03: `REGION_MIXED`; not applied under L* 30 and not to veined stone); its
colour is within 12 of the declared colour, lightness weight 4 (`REGION_COLOUR`). **The photo beats the declaration**: when every
readable region of a material fails only `REGION_COLOUR` and at least two of them, from different photos, agree within
`COLOUR_REGION_MAX_SPREAD` at weight 4, they are accepted (`declaredFar` recorded). A pinned or revised material's regions only
give features. Every region's verdict is in the report.

**S2.4 Features** from accepted regions: L*, C*, hue; contrast = the lower median over regions whose eroded short side is
≥ 24 px (at a 1080 px photo) and L* ≥ 30; `pattern` = the largest such contrast; both null when no region qualifies.

**S2.5 Plain or textured** (D5):
- a plain class (lacquer, melamine, paint, plastic, ceramic, metal, glass, mirror): never textured; a `pattern` ≥ 0.06 there is
  recorded, not acted on (reflections read the same);
- a specific textured family (oak, bouclé, marble…): always a texture; low contrast picks the quietest variant;
- a class word: `fabric` takes the fine weave (a fabric is never physically flat); `wood` and `stone` take a texture when `pattern`
  ≥ 0.06 or is unknown, else the flat measured colour with the class's roughness;
- unmapped: the flat measured colour, sub-variant by the finish word or the build's roughness (≤ 0.2 gloss, ≤ 0.42 satin, else
  matt). `plain` from the agent does not override a specific family (recorded).

**S2.6 Variant.** Candidates: the family's rows in the pool. Each textured row has a signature (L*, C*, contrast) in code, keyed by
slug; the distance is |ΔL|/40 + |ΔC|/15 + |ln(contrast ratio)|/1.0, terms without a reading left out; ties by slug. For stone L*
is the lower of measured and declared: polish reflects the room. A finish word that names a variant wins. Metals: by family, dark
(declared L* < 35) iron, steel or unnamed metal → powder coat; brass and gold by roughness (≥ 0.2 brushed). Glass by its finish
word, else clear, or smoked when the declared L* is < 50. A family with no row in the pool falls back inside its class
(recorded `FAMILY_FALLBACK`), then to the flat measured colour. The signatures were set knowing the 17 products, so gate 1 is
in-sample for them; the paid smoke is the first outside test.

**S2.7 Colour.** One region: its colour. Within the spread: the median. Two apart: the one nearer the row's default L* for wood,
stone and weave, nearer the declared L* for dyed or painted classes (they have no natural lightness); three: the median. No accepted
region: wood, stone, weave and leather take the row's default colour (`NO_REGION`); dyed or painted classes (fabric, lacquer,
melamine, plastic, powder coat) take the declared colour (`NO_REGION_DECLARED`), because a black lacquer must not become the row's
white. This narrows step 1's A7.

**S2.8 The round.**
- *System prompt* (sc-4h): one sentence naming the family words, and step 4's swatch text replaced by regions for every
  material. *`finish`* (sc-4h's own object) loses the swatch-size and swatch-per-pattern text and says: colour regions for every
  visible material; a swatch only for a one-off print; `plain` takes `"name: material"`. It must be shorter than sc-4f's.
- *Pick at `finish`*, in the finish thread (`kind: 'pick'`), from the library's rows only. FINISH picks again from the same
  inputs, reads the chosen maps (sha256 checked) and applies them.
- *Gates*, first rounds only, through the bounded gate state: `family` asks about unmapped materials whose `pattern` ≥ 0.06 (a
  plain one needs no question); `region` asks about non-metal, non-glass materials that cover ≥ 3 % of the surface and have no
  accepted region. One refusal each, **both in one answer**, never near the round's end; a second call is never asked. Under
  the predicate the older per-material region lines, the C9 `noSwatch` gate and the swatch refusals of library materials do not
  run, so the new gates replace turns and do not add to them.
- *Swatch items moved here.* 1(c) is answered by the measured contrast: no turn. 1(b) (120 px least side, overview cap 0.4)
  applies only to a material whose name says a print; on batch 1 that is none.
- *Library access*: rows with `libraryVersion` = the round's, `level` REVIEWED, `aiPickable`, `visible`. The version
  (`MATERIAL_LIBRARY_VERSION`, default `v1`) is recorded at PREPARE; a revision keeps its base's. An empty pool finishes as f3.
  A failed read at FINISH retries; at the tool it skips the gates.
- *Revisions*: the families the agent named and the accepted regions are stored in the draft and carried.

**S2.9 Every place `selectsMaterials` touches** (for the merge with sc-5a): listed below, after the reviews.

**S2.10 Offline gate, fixed before the code.** Inputs: `picks.json` (by eye, step 1) and `bad-boxes.json`
(sha256 `9f2f1aef…`, drawn before the guard).
1. *Pick*: batch-1 names, declared colours and roughness, by-eye regions, over all 46 materials. Reported: same slug; "same
   look" (both flat parametric with roughness within 0.15, or listed as acceptable in step 1's own notes); disagreement. Every
   disagreement goes on a sheet for the owner; none is counted as accepted by me.
2. *Regions*: per material with regions, five seeded jitters of its first region (centre ±15 % of the side, size 0.8–1.2) and the
   two frozen bad boxes. Good: every bad box refused, each tried alone and with the material's own regions; largest pairwise
   ΔE00 of the accepted jitters ≤ 5 on ≥ 85 % of materials. For every bad box that passes, the colour error it causes is given.
3. *Replay* of M05, M09g, M18, M26 with the agents' own regions through the same pick and finish; compared with the by-eye f4.
4. *Bytes*: every description ≤ 4,000 characters, tools ≤ 13,312 bytes, sc-3 to sc-4f pins unchanged.

**Architect review (2026-12-21) and what changed; this overrides S2.1–S2.10 where they differ.**
- *One gate.* `family` and `region` are two lines of one gate, `materials`, limit 1. It refuses by itself only when no material that
  needs a region has a usable one (or a print's swatch box cannot be used); otherwise its lines ride on a refusal that is
  happening anyway. A missing name never costs a turn.
- *No override.* "The photo beats the declaration" is dropped: two boxes on one floor agree with each other too.
- *Contrast* is the geometric mean of the regions, not the largest. `wood` alone and a species under a lacquer follow it; stone
  and fabric always keep a texture. Without a readable contrast, knots and streaks are not picked.
- *The pick is stored* (`work.finish.picks`, the draft's `library`) with slug, revision and colour. FINISH applies it; a forced finish
  picks from the last regions and answers given. A revision keeps its base's picks.
- *Never fails a paid round.* An unreadable map leaves that material as built (`unreadable` in the draft). An empty library is seen
  at PREPARE and the round runs as sc-4f.
- *Names.* `cam` is glass or pine by the build's look; a species beats the board it is printed on.
- *sc-4h needs f4 on every stack.*
- **Open for the owner (M9).** §3.3 says a contrast over the threshold gives a texture "whatever the agent said". Built: a
  material named lacquer, melamine, plastic or metal is never textured, because reflections and shading read the same
  contrast (plain `vent` 0.12, bouclé 0.07–0.09) and no texture could be chosen for it.

**Code review (2026-12-21), applied** (`152bb20b9`). A colour change in a revision was lost, and one that worked was undone by the next
revision: each pick now stores the build's colour and roughness, and a changed one becomes the tint's target from then on. A partly
pinned material keeps its colour guard. A colour word beside another material word is only a colour (`ash_grey_fabric`). A print's box
shares the one refusal. Answers may be Turkish and are kept over revisions.

**S2.9 Every place material selection touches** (for the merge with sc-5a; done as `sc-5e`, §3.1a). The predicate is `selectsMaterials(version, finish)` in
`runner-rules.ts`, over the explicit list `PHOTO_MODEL_MATERIAL_SELECTION_VERSIONS`; the loop asks it through
`materialSelection(run, work)`, which also needs a recorded library release. In `agent-loop.ts`:
1. `open`: the release is looked up and recorded (`work.library`).
2. The agent call: the system prompt (`MATERIAL_NAMES_SC4H`, step 4's text).
3. The agent call: the tools (`finish`'s description).
4. The `finish` tool: print swatches only, the pick, the `materials` gate; the older region lines and the C9 `noSwatch` gate are off.
5. FINISH: the stored picks applied, the draft's `library`.
6. `swatchRefusals`: the 600 px size rule is off for prints.
7. `afterBuild` (`sc-5e` only): V1 reads see-through materials by family name.

Also changed, but reached only through those: `agent-gates.ts` (gate `materials`), `finish-thread.ts` and `photo-model-builder.ts` (the
pick in the thread), `agent-finish.ts` (`library[].reference`), `storage.service.ts` (`getLibraryMap`), the runner's host. The version that
joins sc-4h and sc-5a is a new one, `sc-5e`: on the list, with no text of its own (the parents' pins cover it), both parents as they were.

**Step 2 offline results (2026-12-21).** Evidence: `/home/ulas/work/oc27-tmp/step2/` (private). `out/gates-final.txt` is the last run.
- **Gate 1, met in-sample:** same variant on 37 of 46 (80.4 %), the same look on 3 more (both flat, roughness within 0.15), and M54's
  fine weave, which step 1's notes list as acceptable: 41 of 46 (89 %). The first run, before the review's rules, was 35 + 3. Rules and
  signatures were set knowing these products. Not matched: M49b oak (a real miss: the photo has knots), M60 glass (the name does not
  say fluted; sc-4h asks for that word), M18 base, M09c trim, M49b black top. Sheets: `sheets/*-auto-vs-eye.jpg`.
- **Gate 2, NOT met.** Bad regions refused: 35 of 68. Of the 33 accepted, 25 would move the colour by more than ΔE00 5 (largest 27)
  if they were the only region. Beside the material's own regions 1 of 33 does. Most are a white or grey floor or another pale part
  against a pale material: colour cannot tell them apart. The other half is met: the tint stays within ΔE00 5 on 33 of 34
  materials (M35's thin legs: 1 of 5 jitters readable). By-eye regions wrongly refused: 4 of 80.
- **Gate 3, done:** M05, M09g, M18 and M26 replayed with the agents' own regions, all accepted. The four materials the agents gave
  regions for: ΔE00 2.1, 1.8, 0.0 and 2.6 from the by-eye colour; three have the same variant, M26 takes light oak for rustic (its one
  region is calm). Materials nobody gave a region for differ by 4 to 15. Sheets: `sheets/*-agent-regions.jpg`.
- **Gate 4, met:** largest description 3,988 of 4,000 characters (`measure`, unchanged); largest tool list 11,969 of 13,312 bytes (sc-4f
  13,024); system prompt +147 characters. sc-3 to sc-4f pins unchanged.
- **Turns:** with by-eye regions the gate refuses on 0 of 17 products. How often real sc-4h rounds give no region is not known
  offline: 13 of 17 batch-1 runs gave none, but were not asked to.
- **Test database:** the 36 starter rows are REVIEWED and `ai_pickable` in `oc_test_oc27` only. The real service read all 36 rows and
  71 maps (sha256 checked).
- **Stop/go:** gate 2 failed, so by this plan step 6's mask regions move ahead of the paid batch. P0 and P1 are not started.

**Deploy order** (not done). The API needs step 1's migration, the library rows and `matlib/` objects in its main bucket
(`S3_BUCKET`; on the test stack `oc27-seed`), then the API, then the flags together: `PHOTO_MODEL_FINISH_VERSION=f4`,
`PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-4h`, `MATERIAL_LIBRARY_VERSION=v1`. The worker does not change. Rollback: flags first, let
sc-4h rounds end, then the API; an older API reads f4 as f1 and does not know the stored picks.

**Step 2 follow-up: the name says the pattern (2026-12-21).** After the coordinator's look at the sheets (M49b, M26, M60).
- *The agent names what it sees.* sc-4h's system prompt asks for the pattern in the material's name (knotty, straight or cathedral
  grain, veined, fluted, ribbed, tufted, frosted), and `finish`'s `plain` takes it without a rebuild ("top: knotty oak"). The words,
  Turkish and English, choose the variant; the photo's statistics decide only when the name says none. Largest description still
  3,988 (`measure`), `finish` 1,106; tools 12,007 bytes; system prompt +279 characters over sc-4f.
- *Decors.* A wood or stone on a board, a veneer or behind a picture word (`meşe melamin`, `ceviz kaplama`, `mermer desenli`,
  `marble-look MDF`) always shows. Before: `desenli` sent it to the photo swatch, a calm photo made `ahşap desenli melamin` flat, and
  `marble-look lacquer` was not read. Plain boards, lacquer, plastic and metal stay flat; paint over wood stays paint.
- *No knot detector.* The dark-blob score of the by-eye regions: knotty boards 3.6–14.5, other woods 0–14.8 (teak 14.8, a thin walnut
  leg 11.7), M26's own 3.6–5.5. It does not separate them.
- *Library gaps seen:* frosted glass (the build's own glass stays, clear glass would be wrong), knotty walnut (the knotty oak board
  in walnut's colour), ribbed or tufted cloth (geometry, no map).
- *Gates 1 and 2 with the batch-1 names: unchanged* (37 + 3 of 46; 35 of 68).
- *If* the agent writes "knotty oak" and "reeded glass", M26, M49b and M60 take the by-eye variant: `sheets/*-assumed-pattern-name.jpg`.
  The names are assumed.
- *M26's paleness is the render light.* Photo tabletop L* 76, C* 10; region 76/12 by eye, 79/10 the agent's; texture in the GLB equal
  to its target; rendered top L* 95 (by eye) and 97 (agent's region), C* 12 and 10. So +19 and +18 L* come from the light and
  exposure (D2), +3 from the agent's brighter region, none from the tint. Chroma is not lost. Side faces: rim 86, legs 77.
- *Only a real sc-4h round can show:* whether the agent writes the pattern, and rightly (a wrong "knotty" is now believed); how often
  it answers in `plain`; how often it gives no region and pays the one extra turn; whether its regions are as good when asked for
  every material.

### Step 3. Look and material check (`look` token for f4 versions, worker first)

- **Work (3–4 days).** Exposure for f4 versions as the owner decides (D2); room reflection seen by glossy rays only
  (FAST look's method) for metal, clearcoat and glass; a material-id pass; per-material chroma, hue, pattern and grain
  checks, recorded as `INFO`. Viewer: room environment on `/embed` when the model carries metal, sheen, clearcoat or
  transmission; transmission fallback on weak phones; USDZ fallbacks (glass to opacity, velvet to plain rough).
- **AI cost per run:** 0. Render time: one extra cheap pass.
- **Offline gate:** harness renders of six products including the approved sehpa and two near-white products (M20,
  M24) at the candidate exposures; grey-card offsets measured per face direction; chrome and mirror on the board show
  a reflection; earlier versions render byte-identical; three.js viewer checked in a real browser on desktop and on
  one mid-range Android; a USDZ opened in Quick Look.
- **Stop/go:** the owner signs the look on the harness sheet. Without a signature f4 may still ship, but the paid
  batch then excludes near-white products from its colour criterion.

**Step 3 light candidates (2026-12-21, offline; D2 and D3 still open, nothing is a default).** Evidence (private) under
`/home/ulas/work/oc27-tmp/step3/`: `sheets/`, `numbers.json`, `scripts/`.
- *Cause: the sum of the lights.* Grey card (matte 20 % box in four product sizes; render over albedo, linear, 1.0 = the colour
  survives), front / left / right / back / top: today 1.34 / 0.99 / 1.10 / 0.87 / 1.64. On the top: key 0.85, rim 0.33, fill 0.24,
  world 0.20. The floor's bounce adds 0.25–0.34 to every side and nothing to the top. The view transform is `Standard` at exposure
  0 and adds nothing; the size does not matter (the lights scale with the product).
- *Candidates* (`render.py` `DETAILED_BALANCES`, token `light=<name>[+room]`, harness `--light`; the render job sends none):
  B `mild` (all light × 0.76), C `strong` (× 0.62), D `balanced` (lower and weaker lights, world 0.4, floor albedo 0.7), which
  measures 0.93 / 0.79 / 0.81 / 0.81 / 1.01.
- *Render minus texture, L\*, the matte materials of six products* (M20, M24, M26, M49d, M54, M60; gloss is left out), as A / B / C / D: median +10.1 / +1.4 / −4.7 /
  −2.5; median size of a region's gap 8.6 / 5.7 / 6.5 / 3.5; worst +29.2 / +22.2 / −21.6 / +15.9; darkest side −8.8 / −15.7 /
  −21.6 / −13.5; pure white pixels 16.3 / 0.1 / 0.1 / 0.2 % (M20 alone 35 % under A).
- *Recommendation: D, without the room.* Cost: flatter shading, near-white products read a little greyer, and dark gloss
  tops are veiled more at a low angle (sehpa L* 50 → 59 at `front_left`; M49d's black marble +28 → +40 over its texture), though
  darker from above (sehpa 62 → 52, marble +36 → +27).
- *The room* helps chrome, mirror and glass but turns gloss tops white from behind (sehpa L* 100): limit it to metal and glass first.
- *Identity:* image data byte-identical before and after on M60 for DETAILED, `light=top`, FAST, close-ups and masks (the PNG files
  differ only in Blender's date and time fields), and with 8 or 16 threads.
- *Left in step 3:* the owner's choice and the f4-only wiring, the viewer, the material check, the USDZ fallbacks.

### Step 4. Code-only checks V1 (`sc-5a`)

- **Work (3–4 days).** §3.6.
- **AI cost per run:** about 0; a line may cause one extra rebuild (0.04–0.13 USD) on the runs where it fires.
- **Offline gate** on the 53 stored GLBs: flags M09's display and slot in b3 (restated in S4.1: and in every build that
  buries them, b2 included; the owner signs the restated item); flags nothing on M35, M26 and the M49 bookcase; twin check silent on mirrored parts built by one call and firing on a seeded 15 mm asymmetry;
  joint lines as in step 0's gate; M54's ring no longer a false alarm.
- **Stop/go:** go as lines if there is at most 1 false line on the three clean products. Refusals are not part of
  this plan.

#### Step 4 specification (`sc-5a`, 21 Dec, no AI call)

Verified in the code at `b5c156f2e` and on batch 1's stored builds (`/home/ulas/work/oc27-tmp/batch1/<id>/evidence/builds/b<k>/`,
53 GLBs). Numbers are measured unless marked as an estimate. Working tables: `/home/ulas/work/oc27-tmp/step4/`.

**S4.1 The M09 premise does not hold, and the gate is restated.** The gate's "M09's display and slot in b3 and not in b2" comes
from the batch-1 evaluation, which says b2's display "stood 0.5 mm proud". The files say otherwise; the front is −y:

| build | body front (y min) | display y | handle_slot y | vent y |
|---|---|---|---|---|
| b1 | −280 | −279.5..−276.5 (x 140..340: it runs past the body's side at x 294) | −279.5..−276.5 | −279.5..−277.5 |
| b2 | −278 | −277.5..−274.5 | −277.5..−274.5 | −278.5..−276.5 |
| b3 | −268 | −267.5..−264.5 | −267.5..−264.5 | −268.5..−266.5 |

Display and slot lie 0.5 mm behind the body's front face in b2 exactly as in b3 (b2's script puts the 3 mm display and slot
at y −276 with the body's front at −278; b3 moves the body and both of them by 10 mm together). b2's own clay front render
(`s3/a/.../b2/wmxx8klq5-1/front.png`) draws the display and slot as outlines on body colour, the same as b3's. B's own text says
"0.5 mm inside the body". So no visibility rule can flag b3 and not b2. The gate is restated as: **flags display and slot in b3,
and in every build where the geometry buries them** (b2: display and slot; b1: slot and vent; the b1 display shows at the side).
The other gate items stand.

**S4.2 Hidden part (V1.1, `agent-visibility.ts`, `agent-v1.ts`).**
- *Reading.* The build's raw parts (pieces apart, as the GLB holds them) drawn orthographically from 14 directions (6 axes, 8
  corner diagonals), 256 px on the longer side of the build's bounding sphere (2.6–12.5 mm a pixel on batch 1), a part-id and depth
  buffer per view. Parts with a transparent material (alpha blend under 1, `KHR_materials_transmission`, or a material name with
  glass/acrylic/perspex/transparent/clear) do not write depth (M09's `door_glass`, M60's two glass doors). A part is seen where it
  is the surface seen; a part no pixel shows is read once more with its own depth, so a face flush with another's (within 0.1 mm)
  that lost the draw order counts as seen. Scanline rasteriser: the work is the pixels covered; bound 40 M pixel tests, past it
  "not read" (no line). Batch 1: 38–1,082 ms a build for visibility alone (M24 b1, 98k triangles, is the slowest). The sc-4e
  overlay (`agent-overlay.ts`) is not touched: a separate orthographic raster instead of a new overlay export, so the sc-4e
  overlay bytes cannot change.
- *Lines (a hidden part gives one when):*
  (a) *under a face*: at least 50 % of its pixels in its best view lie within 5 mm under the surface seen, the surface seen there
  is one part (`over`), and the hidden part's box centre lies inside `over`'s solid (a vertical line's crossings) — a face feature
  built a hair behind the face it belongs on; or
  (b) *became hidden*: an earlier build of the round showed it (at least 8 px in one view; thinner parts flicker below that) and no
  view shows it now.
  Any other hidden part (a hub inside a shade, a drawer box behind its front, a core behind reeds) is counted for the admin log
  only. A hidden part under 8 px in every view is not read.
- *Batch 1 (all 53 builds):* hidden parts only on M09: b1 handle_slot and vent, b2 display and handle_slot, b3 display and
  handle_slot, each 0.5 mm under `body` (front view, 100 % of its pixels). No other part of any build is hidden (M35's hub and
  spokes show from below). So rule (a) fires on M09 only and rule (b) never fires on batch 1 (the display showed in b1 by its
  overhang, so rule (a) catches it in b2 first anyway).

**S4.3 Twin identity (V1.2, `agent-twins.ts`).**
- *Pairs.* By name: tokens with left↔right (or l↔r) swapped name another part (`arm_left`/`arm_right`, `leg_back_left`/
  `leg_back_right`). By position, for the parts left: a part off the centre plane (box centre |x| > 5 mm), the same triangle count,
  box sizes within 50 % of each other, its mirrored box centre within max(50 mm, half its largest size) of the other's, and **no
  other candidate within that reach** (a row or ring of like parts, M19's 38 ribs and M18's rods round a base, is not a set of
  twins: those pairings gave 7 and 11 false lines a build before this rule).
- *Compare.* The right twin reflected across x = 0; 400 deterministic surface points (triangle centroids and corners) of each,
  the distance to the other's surface (point-triangle, a uniform grid); the largest of both ways. A line when it exceeds max(3 mm,
  0.5 % of the pair's box diagonal). Parts over 20,000 triangles are not compared; at most 12 pairs a build.
- *Batch 1:* 229 pairs over 53 builds, 0 lines. Name pairs differ by 0 mm on 145 of 157 readings, at most 1.7 mm; position pairs
  at most 0.6 mm. *Seeded* (the right twin of every pair of the last build of M35, M26, M49 bookcase, M47, M54 and M05 moved out
  by 15 mm, or its outer half widened by 15 mm): 40 of 40 fire.

**S4.4 Drift since the review (V1.3).** Named `reviewDrift`, apart from a revision's `driftOf`.
- *What is compared.* The last reviewed build's parts (name, box rounded to 0.1 mm, seen or not) against the current build's.
  A line lists: parts **removed**, parts the reviewed build showed that are **hidden** now, and parts whose box side moved by more
  than 5 mm that **the review did not name** (its differences', its not-ok parts', its missing and invented entries' part
  strings, matched loosely as the table's rows are). Parts added are recorded, not lined (a review usually asks for them). At
  most 6 names a list, then a count.
- *Batch 1:* M09 b3 "since review b2: moved body, handle_slot, top_lid, vent (y min −278 → −268 …)": the move that buried the
  display and slot in b3 (the review asked the ring to stand out; the agent moved the body back). Other lines: M05 b5 (piping),
  M19 b4–b5 (38 ribs removed for one `fluting`), M20 b3 (headboard pieces renumbered), M24 b5–b6 (8 parts 60 mm narrower), M47 b3
  (side rails' ends, the joint fix), M35 b6 (legs 46 mm taller after the review named only the hub). M35 b6 is the one line on the
  clean three (see S4.8).

**S4.5 Joints (`JointRules.sc5a`, sc-4d/sc-4e/sc-4f rules unchanged result for result).**
- *Whole footprint.* Each probe of a mounted_on joint is also read on a grid over a's cut there (5 × 5 over its end for top and
  bottom, 5 across the band otherwise; the same line reading as the centre's, chain included). It **touches** when at least 20 %
  (and at least one) of the lines read touch (within the tolerance; a top/bottom sink not through b). A probe that touches is met.
  A footprint that does not touch **adds nothing**: the centre's reading stands, or "not read" when the centre missed b. (Letting
  the footprint read a centre that missed made M20 b2's wing joints new −97 mm lines: the wings stand beside the headboard and
  the agent declared them in front of it. A footprint never adds a line.)
- *Hidden end (butt joint, tenon).* A side-face probe that reads a embedded beyond the tolerance, not through b and not via a
  chain, is met when b hides a's end whole: halfway into the sink, on a 5 × 5 grid over a's section (across the face at the probe
  × a's whole height), wherever a has material b has it too. M47 b2's side rails (40 mm into the front legs) and M20 b2's foot rail
  (5.5 mm into the side rail) are met this way.
- The 5 mm tolerance is not widened. `JointProbe` gains `footprint {read, touching}`, `touch` and `hidden` (sc-5a probes only).
- *Batch 1 against step 0 (per joint, all 38 builds with joints):* true alarms kept on all three (M05 b3 1 line, M24 b1 4, M47 b1
  1: the same lines). False cases 2 → 1: M47 b2 gone; M20 b2 keeps the mattress line (33.5 mm; the agent declared the mattress on
  the rail, which the evaluation calls a wrongly declared joint), its foot-rail line is gone. False lines 4 → 1. Changed verdicts:
  2 unmet → met (above), 20 unread → met (M47's cushion on its slats, M54's front legs on the ring, M32's headrest, M14's top on its
  wedge, M54 b5's body on the ring); none met → unmet, none unread → unmet.

**S4.6 In the loop (`sc-5a` rounds, first rounds only — a revision's lines stay as they are).**
- After a build's own result and its joints (the sc-3 branch, a BUILT build), one V1 block, **lines only**: never "Must be fixed
  before finish", never part of `passed`, of a gate or of escalation; at most 8 lines (hidden first, then twins, then the drift),
  each line capped, so `RESULT_TEXT_MAX` never cuts the lines before it. Texts in a new pinned block `SC5A_TEXT` (agent-prompts),
  product-neutral; tools, system prompt and reviewer texts are sc-4f's byte for byte. A reading that fails or passes its bound is
  one "not read" line and a log warning, never a failed run.
- State (in `gates`, read defensively, absent on older rounds): `seen` (parts seen in this round's builds and the last build each
  showed in, ≤ 128), `lastSight` (the last build's parts, ≤ 96, for the review), `reviewed` (`lastSight` copied when a review starts
  on that build) and `reviewNamed` (the parts its answer names, set when it ends). Build log: `v1 { hidden, others, twins, drift,
  unread }` (names and counts). Version report: `v1Chosen` (the chosen build's entry). One API log line per build with V1 lines,
  and the admin count of other hidden parts.
- `jointsOf` passes `sc5a: true` for sc-5a rounds.

**S4.7 Versions, flags, cost and deploy.**
- `PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5A = 'sc-5a'` (order 4.01, above sc-4f's 3.06). Note: `sc-4g`/`sc-4h` would order 3.07/3.08,
  below sc-5a, so an sc-5a round has their ordered rules; `sc-4h`'s material selection is asked by name and is not among them (§3.1a). sc-3…sc-4f byte-identical (pins unchanged); new `AT_SC5A` pins `SC5A_TEXT` and that sc-5a's tools,
  system prompt and reviewer text equal sc-4f's.
- Env: `PHOTO_MODEL_DETAILED_PROMPT_VERSION` accepts `sc-5a` (app-config too); production needs `PHOTO_MODEL_FINISH_VERSION=f3`
  or `f4` for sc-5a as for sc-4f. No other flag: the version is the switch. API only, no migration, no worker change.
- **Cost per run: about 0 USD** (CPU only: 40 ms–1.7 s a build on batch 1, the slowest M24 b1 at 98k triangles). Where a line
  fires the agent may rebuild once: **+0.04–0.13 USD** on those runs (estimate, a build call's recorded price). On batch 1 a line
  would have fired on M09 (b1–b3) and the drift lines above.
- Deploy: the API, then `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5a` on the test stack. Rollback: the version back to sc-4f first,
  then the API; drain or end in-flight sc-5a rounds before an API rollback (an older API orders `sc-5a` by its pattern, 4.01,
  so it runs such a round as sc-4f, and drops `seen`, `lastSight`, `reviewed`, `reviewNamed`, `v1`, `v1Chosen` and the probes'
  `footprint`/`touch`/`hidden`).

**S4.8 Offline gate (`scripts/oc30-step4-replay.ts`, `scripts/lib/oc30-step4.ts`), result.** M09 display and slot flagged in b3
(and in b2, S4.1). On the clean three, 1 line: M35 b6's drift (legs 46 mm taller, the review named only the hub); nothing else
(no hidden part, no twin, no joint line). Twins: 0 lines on 229 pairs, 40 of 40 seeded asymmetries fire. Joints: no worse than
step 0 (S4.5). **Stop/go: go** (1 false line on the clean three, the bound; 0 after the architect review below).

**S4.9 Not done, recorded.** No refusal (the plan's rule). The slit and depth-step census (B's fourth V1 check) is for step 5's
questions, not here. The reviewer does not get the V1 lines in sc-5a (step 5). Parts hidden from their first build are only
counted; whether the agent should be told (B: M35's "invented hidden parts") is for the next batch.

**Architect review of the step 4 spec (21 Dec), applied; it supersedes S4.1-S4.9 where they differ.**
1. *M09 gate* (S4.1 confirmed independently): §3.6 and the step's gate text now carry the restated item; **the owner signs
   it** (the restatement was made after the code existed, so it is not self-approved here).
2. *Hidden part*: (a) a part inside one other part's solid at any depth is a line too (`inside`: at least 90 % of 48 of its
   points inside that solid; a feature buried 6-30 mm is the same defect deeper; seeded: M09 b2's display pushed 10.5 mm in is
   lined); (b) "inside a solid" is the majority of three axis lines, not one vertical line (open or doubled shells); (c) the
   `under` view needs at least 8 of the part's pixels; (d) "became hidden" is not said when the part that hides it now was
   never shown before (doors added in front of shelves); (e) glass is a see-through *word* of the material name (`clearcoat`,
   `lacquer` are not glass). Reading bounded by wall clock too (1.5 s, then "not read", said once a round).
3. *Twins*: a name pair whose box sizes differ by more than max(50 %, 25 mm) on an axis is not compared (a chaise, unequal
   doors). A build whose box centre is more than 10 mm off x = 0 gets one line ("centred at x = …, twins not compared")
   instead of a line per pair (finish already refuses such a build). Seeds: 40 of 40 fire (offset and widening); the clean
   three moved 30 mm give no twin line and one offset line each; a tapered twin fires (unit test).
4. *Drift* (was blocking): `moved` is the build log's only (a review's fix moves other parts: M47's joint fix, M35's legs);
   the line says parts **removed** (not named by the review) and parts **hidden now** (no pixel, the hidden rule's own test,
   having shown at least 8 px in the reviewed build), **once** a reviewed build (`reviewed.lined`). An answer that does not
   read gives no drift (unknown is not "nothing asked"). Batch 1: one drift line left, M19 b5 (38 ribs removed for one
   `fluting`).
5. *Joints*: the footprint is read only where the centre line misses b, touches at 20 % **of the whole grid** (and at least
   two lines), never overrides a centre reading. The hidden end needs a to come out of b's face (a part sunk whole is not a
   butt joint), with b's material within the tolerance counting as covered (M20's square foot rail end under the side rail's
   rounded top). *sc-4d/e/f unchanged*: every joint result's JSON on the 38 builds, HEAD `b5c156f2e`'s `agent-joints.ts`
   against the working tree, without and with the sc-4f rules: 76 of 76 identical; `oc30-step0-replay.ts` output identical.
6. *Loop*: tested live (an sc-5a round: the buried part's line, the build log's `v1`, `v1Chosen`; a second round where the
   build after the review drops a part: the drift line once, `reviewed.named` and `lined` persisted; sc-4f: none of it). The
   lines' header counts lines past 8.
7. *Versions*: option (c). `sc-4g` (joint refusals) and `sc-4h` (step 2) would order 3.07/3.08, below sc-5a (4.01), so an sc-5a
   round would take their rules. (Settled otherwise for `sc-4h`: its rules are asked by name, §3.1a.) **Whichever of them ships after sc-5a must rebase sc-5a onto it (or take a version above
   4.01)**: the version list test fails on any new entry, so this is a reviewed step. Rollback **must** set the version back
   to sc-4f before the API (an older API maps an unknown configured version to sc-3; a stored sc-5a run it orders as 4.01 and
   runs as sc-4f).
8. *Gate*: each item sets the exit code; negative and burial seeds added. **Every line on all 17 products** (V1 and
   joints): V1 8 lines, 7 true (M09 b1 slot, vent and the off-centre display overhang; b2 and b3 display and slot), 1 false
   (M19 b5's drift); joints 7 lines, 6 true (M05 b3, M24 b1 ×4, M47 b1), 1 false (M20 b2's mattress, a joint declared
   wrong). The thresholds were set on these 53 builds: the next batch is the held-out check before any refusal.
   Not done, recorded: a worker thread for V1 (CPU stays on the API thread, wall-clock bounded); seeds of a local dent.

**Replay result after the review (`scripts/oc30-step4-replay.ts /home/ulas/work/oc27-tmp/batch1`, exit 0):** M09 display and
slot flagged in b3 (and b2); **0 lines on the clean three**; 0 twin lines on 229 pairs, 40 of 40 seeds fire, off-centre
negatives silent; joints: true alarms 3 of 3 kept, false cases 2 → 1 and false lines 4 → 1 against step 0; slowest build
0.7 s. **Gate: go.**

**Code review of the step 4 commits (21 Dec), nothing blocking; applied.** The drift line keeps its slot at the 8-line cap (it
was marked as said while cut). V1 is pushed after every older line, so the result's text cut never drops one of those for it.
One 1.5 s budget covers all of V1 on a build (past it the inside test and the twins stop; an unread build is logged). The joint
footprint is computed only where the centre line misses. A part too small for the raster is not "hidden now". A part name a
stored sight cannot hold (non-ASCII, over 64 characters) is left out alone: such a part gets no drift, its hidden and twin lines
stay. `seen` keeps the newest 128. Tests added: the cap, the stored state read back (older, malformed), unread builds, and an
sc-5a result equal to sc-4f's byte for byte before the V1 block. Not covered by a loop test: a fault thrown inside V1, a review
that fails, revision rounds (excluded by the code's own condition). A second review of the same build may say its drift again.
Gate re-run after the fixes: same lines, exit 0.

### Step 5. Closed-question review (`sc-5b`)

- **Work (4 days).** §3.5; attribute measurement on the build (lean from slice centres, slit census, part counts,
  ratios).
- **AI cost per run:** review falls from 0.13–0.35 USD to about 0.03–0.06 (Sonnet) or 0.06–0.12 (Opus) (estimate from
  B's token counts); one extra rebuild when a finding is accepted.
- **Offline gate:** B's E7: one person answers the catalogue from the photos for the 17 products; the answers
  contradict the final build on ≥ 60 % of the evaluator's major reading and construction defects, and "cannot tell"
  stays under 30 %. The measured attributes agree with the person's answers on the three clean products.
- **Stop/go:** paid measurement R (§10): the model's answers agree with the person's on ≥ 75 % of answered questions.
  Below that, the old review stays (with step 0's reservation) and this step is dropped.

#### Step 5 specification (`sc-5b`, 21 Dec, no AI call through the app)

Verified in the code at `f6a6395fb`. **Order of work, so that the offline gate means something:** the catalogue `q1` and the
comparison bands of S5.3 were written before any answer existed and before the author read `eval-result.json` past its first
entry (M09); the author had read B's text, which quotes some batch-1 defects, and the owner's complaint list, so the
questions are informed by the failure *classes*, not blind to them. Changes after that point are listed in S5.8 with their reason.

**S5.1 What the review becomes.** The agent's `check` starts it as today (one review a round, on a passing build, `sc-4c`'s rules).
In an sc-5b first round the reviewer's one message holds the overview photos and the catalogue's text (`reviewQuestionsText`,
`review-questions.ts`), nothing else: no render, table, part, size, product name or category. This departs from §3.5 ("and the clay
views"): the reviewer that sees the build is the one that approved M20 and M54. One paid call with `tool_choice: none`: the
client needs at least one tool, so the zoom tool is declared and cannot be used. The answer is read by `parseReviewAnswers`
(leniently, unknown questions and values dropped), compared in code with the build, and becomes the check's result.

**S5.2 One predicate.** `closedReview(run, work)` = version in `PHOTO_MODEL_CLOSED_REVIEW_VERSIONS` (`sc-5b`; by name since §3.1a) and not a revision round (a revision changes parts away
from the photos on purpose: its review stays the old one). Places it is asked, all in `agent-loop.ts`: `startCheck` (the
message and the reserved calls), the `check` tool's waiver test (`reviewMinCalls`), `check` (one call, no tools; the reviewer row; an
empty or unreadable answer is "review unavailable"), `endReview` (comparison instead of difference counting) and `afterBuild`
(the stored answers compared with each later build). Step 2's `sc-4h` touches none of these.

**S5.3 Attributes measured on the build (`agent-readings.ts`, pure).** Six orthographic depth-and-part maps (front, back, left, right, top,
bottom; 512 px on a view's longer side) of the build's parts, bounded in pixel tests and wall clock (past it: no comparison, one
line). Only the SEAT, leaves, handles, face features and a top board are found by the words of part names; the BACK (the
surface seen from the front above the seat, behind its middle), the SIDES (what stands beyond the seat's edges at its mid
depth), the BODY zone and the legs are found by geometry. A reading that cannot be made compares nothing. Percentages are of
the overall height H or width W. An answer contradicts the build only where the reading is *clearly* outside it:

| Question | Reading on the build | The answer contradicts the build when |
|---|---|---|
| `back_lean` | front face's slope over 15–80 % of the back's height, and the slope of its mid-plane | both are outside: upright ±5°; slight 1–11°; clear 6–20°; strong ≥ 12°; forward ≤ 0° |
| `side_lean` | outer face's slope, 20–90 % of the side's height | upright: over 6°; outward: under +1.5°; inward: over −1.5° |
| `leg_lean` | each floor part's centre at 10 % and 90 % of the under-gap, away from the footprint's centre | vertical: over 5°; outward: under 1.5°; inward: over −1.5° (median leg) |
| `front_plan` | sagitta of the body's front edge over the middle 70 % | straight: over 4 % of W; bowed_out: under 1 %; curved_in: over −1 % |
| `back_plan` | sagitta of the back's front face at mid height, grooves bridged | straight: over 5 % of its width; gentle: under 1 %; wraps: under 5 % |
| `back_profile` | largest offset of the front face from its chord, 10–85 % | straight: over 4 % of its length; curved: under 1 % |
| `body_profile` | front widths at 20, 50, 80 % of the body zone | constant: they differ over 6 % of W; the others: the named difference is under 1 % |
| `front_pieces`, `side_pieces` | slit census: grooves ≥ 3 mm deep, ≤ 60 mm wide, or open slits, on 3 lines across the body zone | one: a groove on 2 of 3 lines; separate: none; seams: never. Not read behind doors or drawers |
| `back_columns`, `back_tiers` | the same census on 3 lines across (up) the back, + 1 | the count is on none of the 3 lines |
| `seat_columns` | grooves across the seat's top + 1, and the number of seat parts side by side | neither is the count |
| `sides_same` | the left map against the mirrored right map | same: over 3 % of its pixels differ by over 10 mm; different: under 0.5 % |
| `side_thickness` | the outermost solid beside the seat, at mid height above the seat and of the whole side | both differ by over 4 points and over 35 % |
| `side_reach` | the outer face from the side's top down | unbroken: a step over 15 mm, or open under it; stepped: no step over 5 mm; open: material under it |
| `seat_to_sides` | the open distance from the seat to the side at the seat's mid height, 3 depths | touching: over 3 mm at 2 of 3; gap: under 0.5 mm at all |
| `seat_front` | the seat's front against the sides' front | flush: over 40 mm; forward: under 5 mm; set_back: over −5 mm |
| `front_surface`, `side_surface` | rib count (≥ 1.5 mm), largest ledge, any relief ≥ 1 mm | plain: ≥ 8 ribs or a ledge ≥ 20 mm; ribbed: under 4 ribs; framed: no relief; stepped: no jump ≥ 5 mm |
| `back_surface` | the largest lasting jump up the back's middle | continuous: ≥ 20 mm; stepped: under 8 mm |
| `seat_crown` | rise of the seat's middle over its edge zone (12 % in), of its shorter side | flat: over 6 %; gentle: under 0.3 % or over 10 %; domed: under 1.5 % |
| `leg_count` | separate floor contacts (none over 20 % of the footprint), and the parts named legs | neither is the count |
| `front_leaves`, `handle_count` | parts named doors or drawers; handles and knobs, those within 30 mm as one | the count differs |
| `face_features` | *visible* parts named so (a hidden part does not count); for a niche also a pocket in a depth map | a feature named has no visible part |
| `seat_height`, `side_height`, `under_gap` | heights of the seat's top, the sides' top, the underside (the lower quartile of the footprint's columns) | over 6, 7, 5 points |
| `top_overhang` | the top board's half width less the body's under it | flush: over 1.5 % of W and 10 mm; overhangs: under 3 mm; set_back: over −3 mm |
| `plan_shape` | the top silhouette's share of its box, and its aspect | rectangle: under 0.90; rounded: over 0.995 or under 0.80; round: over 0.90 or aspect over 1.2; oval: over 0.95; other: never |

`none` contradicts only a count (legs, leaves, handles). `cannot_tell` never contradicts.

**S5.4 How a contradiction reaches the agent.** The check's result lists, at most 10: the question's subject, the photos' answer with
its photo numbers, the build's reading with the parts read, and "zoom to confirm, then rebuild it as the photo shows"; then how
many answers agree and which the photos do not show. With them, unchanged, the code's own thickness, taper and joint differences
that today join the reviewer's answer. The count goes to `gates.claims`, so the existing verify gate holds (a zoom before the
next build, `responses` to each point). The answers are kept (`gates.answers`, ≤ 30 closed entries), so **every later build of
the round is compared again at no cost**: one line block, lines only, never must-fix and never part of `passed`. Contradictions name
their parts to V1's drift (`reviewed.named`). **They never escalate a round** (the reviewer's structural count is 0): §4's rule 2, and an
Opus escalation is 0.30–0.70 USD on an unmeasured false-alarm rate; the build-failure and budget triggers stay.

**S5.5 Budget.** Step 0's reservation with a cap of 1: `min(1, callCap − roundCalls − AGENT_FINISH_NOW_CALLS − 1)`; under 1 the review
is waived as in sc-4f. The one call is made whole or not at all, so the call cap cannot cut it; `AI_BUSY` and a 429 give the count
back (S0.2.1). The money reserve is checked before it as today. No second ask and no Opus re-review: an answer that does not read,
or a refusal, is "review unavailable; continue". Reviewer row: Sonnet medium for SIMPLE and MODERATE rounds, Opus medium for
COMPLEX, escalated ones included, whatever `PHOTO_MODEL_COST_MODE` says.

**S5.6 Versions, flags and deploy.** `PHOTO_MODEL_PROMPT_VERSION_DETAILED_SC5B = 'sc-5b'` (order 4.02); sc-3…sc-5a byte-identical;
`AT_SC5B` pins the question text, the reviewer's system line and the line texts; the agent's tools and system prompt are sc-5a's.
The env enum accepts `sc-5b`; production refuses it. API only, no migration, no worker change. Default unchanged; **sc-5b is
not set on any stack before paid measurement R passes.** Rollback: the version to sc-5a, drain in-flight rounds, then the API.

**S5.7 Offline gate: how it is scored (fixed now).**
1. *Answers.* 17 fresh sub-agents, one per product, each given only the text of S5.1 and that product's overviews as the loop makes
   them (1024 px, rulers), under neutral file names. **They are not a person**: they are the reviewer's own model family, so
   agreement with them is weaker evidence than the plan's; every result below is provisional until the owner checks
   `step5/owner-check.md`. Each agent's tool calls are audited for reads outside its folder.
2. *Labels before answers.* The denominator is every defect of `eval-result.json` with severity major and cause reading or
   construction. Before the answers are opened, each gets the questions that would name it (possibly none: it stays in the
   denominator as a miss). A defect is **caught** when one of its questions contradicts the finished build.
3. *"Cannot tell"* over all questions not answered `none`; also given over all 510.
4. *Clean three* (M35, M26, M49 bookcase): agreeing, contradicting and unread comparisons.
5. *False findings*: contradictions, on all 17, whose question no evaluator defect of any severity or cause is labelled with.
6. The gate holds at ≥ 60 % caught, under 30 % cannot tell, and the clean three agreeing.

**Architect review of the step 5 spec (21 Dec), applied before any answer existed; it supersedes S5.1-S5.7 where they differ.**
1. *Catalogue `q2`* (`q1` was never answered): `none` allowed on every question; BODY defined without SIDES, legs, plinth and top board
   (a bed's foot rail, a legs-only table's top; none for a lamp, an open frame, open shelves); front defined for beds and tables;
   sets (count over all, shape of the largest); `side_surface`, `side_pieces` and `side_reach` limited to the BODY; a runner, plinth or
   pedestal is not a leg; a glass door is not a display; the rulers explained.
2. *Readings:* underside from the body's own parts, or with a seat the lowest tenth of the underside without legs; `plan_shape` on the largest horizontal part alone; an open gap
   between solids is a groove at any width; pieces are not read on a face with 8 or more ribs; leaves inside a larger leaf are one;
   only touching handles merge, hidden ones do not count; the top board found by position, not by name; no named leaf or handle is
   unread, not 0; `leg_count` unread when a contact is long or large. Maps 768 px; the seat gap and side thickness measured on the
   mesh. Bands changed: `under_gap` 7 points; `seat_to_sides` touching: over 5 mm, a mattress over 15 mm; both `back_lean` slopes
   must miss on the same side.
3. *A back or sides the photos show and the build lacks* is said once. One fact asked twice (back shape, body front, body side,
   side height) counts once in `gates.claims`.
4. *Loop:* the reviewer's own row (`closedReviewerTier`), one call reserved, no Opus re-review after a refusal. A later build says only
   what is new in full; the rest by subject, and what now agrees. The unmet joints did not join the old answer (they were
   questions to it): the check's result now lists them. `reviewed.named` is the contradicting parts and the code differences' parts,
   `[]` when all agree, unset when nothing was compared.
5. *Gate:* the readings, the bands and the labels hashed and committed before the answers were opened (`23823221f`, `3f6c41e23`); an
   entry that does not parse counts as "cannot tell"; at most 1.0 false finding a product and none on the clean three. *Not
   taken:* Sonnet answerers: the owner's sub-agents run on Opus, so the answers stand in for a careful reader, not for the Sonnet
   reviewer R would test.
6. After the first run of the readings on the builds, still before any answer was opened, the readings (not the bands) were corrected against
   the builds' own boxes: a bed's underside, a stepped back read as a lean, the bookcase without a body, a rounded rail read as a gap.

**S5.8 Offline gate, result (21 Dec): NOT PASSED.** `scripts/oc30-step5-gate.ts /home/ulas/work/oc27-tmp/batch1 /home/ulas/work/oc27-tmp/step5`
(exit 1; output `step5/gate-v0.txt`). **The answers are 17 sub-agents' (claude-opus-5-6), one per product, not a person's: provisional.** Their tool calls were
audited: none read outside its own folder.

| Item | Result | Gate |
|---|---|---|
| Major reading/construction defects contradicted | **6 of 17 (35 %)** by the rule fixed before; **4 to 5 (24-29 %)** when a catch must describe the defect: M09 armchair's `back_plan` does not, and M54's 5.1 mm seat slot (band 5) is only part of its defect | ≥ 60 % |
| "Cannot tell" | 9 of 283 answers other than `none` (3 %); 2 % of all 510 | < 30 % |
| Clean three (M35, M26, M49 bookcase) | 16 agree, 0 contradict, 9 unread | agree |
| False findings, all 17 | 11 (0.6 a product), on 7 products | ≤ 1.0 a product |

- *Caught:* M09's buried display, M24's headboard columns, M49's short base, M54's back (lean and curve), M54's seat in a slot, M09 armchair (loosely).
- *No question names it (5):* M18's base colour, M28's arch motif and metal strip, M24's flat headboard bands, M20's boxy foot rolls. So
  `q2` could reach 12 of 17 at most (71 %).
- *Asked but missed (6):* M20's split side rails: the photos' answer was `seams`, which S5.3 lets never contradict, though the build has six
  blocks with deep grooves (the owner's "one-piece body split in two"); M54's arms: `unbroken` against a 13 mm step, the band is 15; M20's
  wing: read `straight`; M05's narrow seat, M32's scrolled arm ends and M09's too shallow relief: the question is too coarse for the defect.
- *The best case after fixing the two band misses is 8 of 17 (47 %)*: bands alone cannot pass the gate.
- *The clean three say little:* they have no seat, back or sides, and the bookcase leaves 8 questions unread.
- *A weakness of "cannot tell" at 3 %:* sub-agents of the reviewer's family seldom decline; a person may.
- *Known reading errors, left as they are:* M14's recessed plinth reads as a 50 mm gap; M47's slatted back is read on its cushion; M18's touching tops are read as
  one two-piece table. Nothing was changed after the answers were opened.

**S5.9 Decision this leaves (stop/go).** By the plan's rule the step does not go on to paid measurement R with `q2`. `sc-5b` is in the code, selectable on test stacks,
refused in production, default nowhere; the old review stays. A next catalogue (`q3`) would need questions for soft fullness (flat, crowned, round), for how deep a groove or
relief is, for whether the seat reaches the sides' outer faces and for a side's top edge (straight, rolled, flared), and `seams` against
deep grooves. Those ideas come from these 17 products, so **`q3` must be gated on products it was not written from** (the 8 unseen
products of P4, with their own evaluation), not on this batch again.

**S5.10 Cost (estimate).** The call: 4-6 overviews and the questions, about 7-9k input tokens; 1.1k answer tokens and 1-3k of thinking. Sonnet medium
0.04-0.06 USD, Opus medium 0.07-0.11. Batch 1's review: 0.134-0.353 a run, median 0.234, 3.85 in all. A contradiction may cost one rebuild (0.04-0.13).
CPU: 40-760 ms a build on the API thread, bounded in pixels and at 4 s for the maps.

**Code review of the step 5 commits (21 Dec), applied.** No blocker for sc-5a or older rounds. Fixed in the loop, with the gate's scores identical after it:
under 20 answers of 30 is "unavailable", and unanswered questions are listed; an unmeasured build keeps the code's own differences and their count; new contradictions past 10 are
counted; the catalogue's version is stored with the answers and another version's are dropped on read; the maps share one wall-clock budget, now a 4 s backstop
(at 1.5 s a loaded machine gave no reading: the pixel bound is the real one); only builds that passed are compared; the gate script's exit also holds the false-finding limit.
*Recorded for `q3`, not changed in `q2`:* a smooth concave surface tighter than about 340 mm radius reads as a groove (M05's back "has 2": a false
finding); `seams` and `plan_shape: other` should read "not compared", not "agree"; a worker thread for the readings. *Limits of the gate:* that the answers were unopened before the
labels is the author's statement (the files were on disk 8 minutes earlier); M32 excuses eight questions; M35 rests on 2 agreements.
*Not covered by a test:* the waiver at 0 calls left, a short money reserve, a crash between the answer and the comparison (by reading: the stored answer is compared again, no second payment).

**S5.11 Merge notes for step 2 (`sc-4h`).** Everything new is behind `closedReview(run, work)` in `agent-loop.ts`: `startCheck`, the `check` tool's
waiver (`reviewMinCalls`), `check` (row, system line, no re-review), `endReview` → `endClosedReview`, `afterBuild`'s last block, the version
report's `reviewAnswers` and `readingChosen`. New files: `review-questions.ts`, `agent-maps.ts`, `agent-readings.ts`. Shared lines that can conflict: the version lists (`runner-rules.ts`,
`env.schema.ts`, `app-config.service.ts`), `GateState`, `BuildEntry`. No finish, swatch or material code is touched. sc-5b (4.02) does not take
`sc-4h`'s rules: material selection is asked by name (§3.1a).

### Step 6. Perception service v1 (`sc-5f`, new service `apps/gpu-perception`)

- **Work (6–8 days).** Service on the `gpu-sf3d` pattern with a NOTICE file; SAM 2.1 only, prompted by a product box
  that the Haiku precheck returns per photo; cut-off flag where the mask touches the border; quality numbers; product
  crops as overviews, with the crop boxes stored as numbers so the prompt cache prefix never changes; the instance
  line; mask-sourced colour regions.
- **AI cost per run:** 0 new; fewer zooms (estimate −0.03 to −0.15 USD on long runs).
- **Offline gate** (GPU on this server, no AI spend, hand boxes in place of the precheck box):
  1. masks on all batch-1 photos against 20 hand outlines: median outline distance ≤ 1.5 % of product height; cut-off
     photos (M20 front, M54 extra1) flagged; the M54 two-chair photo recorded as ambiguous;
  2. mask regions against step 2's hand regions: tint colour within ΔE00 5 on ≥ 85 % of materials, and no region on
     floor or background;
  3. GPU memory beside a Blender render within the 12 GB card; CPU fallback time recorded.
- **Stop/go:** go if 1 and 3 pass. Mask regions become the default source only if 2 beats the agent regions measured
  in the paid batch P2.

#### Step 6 specification (`sc-5f`, 2026-12-21, verified on `67c573b57`; also OC-32 C1)

No paid call, no push. Private evidence: `/home/ulas/work/oc27-tmp/step6/` (`PREREG.md` fixes the gate's definitions and every constant before the first mask).

**Found in the code.**
- The "Haiku precheck" of a DETAILED round is its CLASSIFY step (`capture-precheck`, `agent-tier.ts`): it runs after PREPARE has stored the first message
  (transcript seq 0) and before any agent call. A revision has no CLASSIFY, so it has no box.
- A `zoom` image reference is already a crop held as numbers and a sha, re-cut from the stored photo on every call. Crops need no new kind of reference.
- Every build ends a claim, so nothing kept in memory at CLASSIFY is there at `finish`. Masks are made again from the stored boxes.

**S6.1 The service** (`apps/gpu-perception`, the `gpu-sf3d` pattern: standard-library HTTP, key, one job at a time, never evicts anybody).
`POST /v1/mask` `{image_b64, box}` → `{width, height, mask_png_b64, crop_box, outline[{points, hole}], quality{score, pieces, stability, box_iou, area_share}, flags{cut, ambiguous, occluded}, device, timings}`.
SAM 2.1 large, box prompt. `flags.occluded` is `null`: a photo alone cannot say it. The caller projects a posed capture's box itself, so curves and
depth (OC-32 C3, C6) use the same call; `outline` and `mask` are what they need. When the card has not enough free memory the job runs on the CPU
(`PERCEPTION_CPU_FALLBACK=1`) or is refused.

**S6.2 Flags.** `cut`: the mask reaches the frame. `ambiguous`: low score, many pieces, a mask that changes when the box moves by 3 %, or a mask that does not
fill its box. What a photo cannot say: whether something hides the product; which of two like products is meant when the box is on the wrong one (the mask is then clean and wrong).
Both are asked of the precheck (`covered`, `single`), and that answer is not measured before a paid run.

**S6.3 The box** (`sc-5f`'s own classifier text and schema; every other version's stay byte-identical). After tier, features and reason the answer lists per photo
`{photo, box [x0,y0,x1,y1] in the shown image's pixels, single, covered}`. Each image's size is stated, because marks on portrait photos once used the width's units for y.
An unreadable list drops the boxes, never the tier. The new text is used only when the service answered `/health` within 2 s; otherwise the call is today's, byte for byte.

**S6.4 Consumers.**
1. *Regions* (`material-pick.ts`): a region with under 90 % of its eroded pixels on a usable mask is refused as `REGION_OFF_PRODUCT` and says why in the materials gate's
   lines. Unusable (ambiguous, no answer, other size): the region is read as today. Two or more regions on one photo with none on its mask: that mask is not believed.
2. *Regions chosen by code* (`source: 'mask'`; **dropped, gate 4 failed**): only for a material without an accepted region: the largest rectangle of mask pixels whose colour is nearer this
   material's declared colour than any other's and within the existing limit, at most one a photo and three in all, then the same guards. Built, and
   switched on only if gate 4 passes.
3. *Crops*: after CLASSIFY and before the first agent call the first message is written once more as seq 1: overviews, then up to three product crops, then the text. The overviews stay.
   Nothing was sent before it and nothing edits it after, so the prefix is byte-stable. Crop boxes are numbers with a sha.

**S6.5 Without the service.** No URL: no health call, no new text. Down, slow (30 s for a whole round's photos), busy, unreadable: `work.perception` records `off` with a code, it is not
asked again in that round, one warning is logged, and the round is sc-5e's.

**S6.6 Version.** `sc-5f` = `sc-5e` + this step, asked by name (`PHOTO_MODEL_PERCEPTION_VERSIONS`). `sc-5c` is struck out: it would sort below `sc-5e`. Needs f4, as sc-5e.

**S6.7 Stored:** boxes, crop boxes, flags and quality numbers in `work.perception` and the build report. No mask, no crop (D8).

**Architect review (2026-12-21) and what changed; this overrides S6.1–S6.7 where they differ.**
- *No key named `score`*: the run store refuses it at any depth, so every round with a mask would have failed. It is `confidence`.
- *Order inside CLASSIFY*: the paid answer and the boxes are saved first (`state: asked`), outside the vendor's lease; then masks, crops, seq 1, one advance. A claim
  that finds `asked` goes on with `off: INTERRUPTED`. A failed write of seq 1 keeps seq 0. The consent is asked again right before a photo goes to the service.
- *Boxes never cost the tier*: the list is read apart; an answer cut off or misshaped is followed by today's call (one more Haiku call, about 0.01 USD, only then). A
  second call every time, which the review preferred, was not taken: D15 is a prompt change without a new call.
- *A mask asks, it does not overrule.* A clean mask can be the wrong chair or miss a part. It is used only if the precheck said `single`, it is not ambiguous,
  and at least one of the agent's regions on that photo lies on it. An off-product region is left out only beside a majority on the product that agrees. When half or more of a material's regions are off, they are all used as in
  sc-5e and the agent is asked once (the `materials` gate's one refusal); what it answers is believed. Worst case of a wrong mask: one extra turn.
- *A mask fault never costs the picks*: a pick that fails with masks is made again without them. The crops share PREPARE's bound on image data.
- *Revisions*: no box, no health call, no masks, no crops.
- `covered` is not asked: nothing would use it yet. `flags.occluded` stays null.
- *Production refuses `sc-5f`* until its boxes are measured in a paid batch.
- Not taken: shadow mode first. The rule above asks before it loses a colour, so a shadow run would only delay the evidence.

**Step 6 offline results (2026-12-21).** SAM 2.1 large, 72 photos. Boxes, labels and outlines were drawn by sub-agents who saw no mask: **provisional, not a person's**. Hand-quality boxes; **the
real Haiku box is unmeasured**. Files: `out/gate1.txt`, `gate3.txt`, `gate4.txt`, `jitter.json`; sheets `sheets/maskeler-1..6.jpg`.
- **Outline, met:** median over 20 photos 0.27 % of the height (bar 1.5 %); 19 of 20 photos and 12 of 12 whole ones under it. Two annotators differ by 0.10–0.22 % on four photos. *Weakness:*
  a median forgives a missing part. M20 front reads 0.25 % while its mask leaves out all the bedding (IoU 0.45); M18's set is lost (IoU 0, flagged). IoU ≥ 0.9 on 11 of 12 whole photos.
- **Cut, met:** 48 of 48 labelled photos flagged, one false flag (M26 diagonal, 2 px from the frame). T3's ten and M20 front are among them. M54 extra1 is whole in the photo and not flagged:
  the plan's label was wrong (its neighbour is cut).
- **Ambiguous, NOT met taken alone:** neither labelled photo is flagged (M09g side and M54 side: a second chair overlaps the product), nor M20 front, diagonal and extra3, whose masks drop the bedding cleanly.
  Counted together with cut photos, as C1 words it, 2 of 50 are unflagged by the labels, 5 of 50 with M20's three: inside the kill line only because cut photos dominate. **I read it as the line met for ambiguity: masks serve materials
  and crops, not curves, until the precheck's `single` is measured.** Service flags fired on 18 photos (mostly M18, M47, M49b, close views).
- **Step 2's gate 2 with masks:** 53 of 68 bad regions are off the product or refused by colour (35 before). Floor and background: 35 of 38 (18 before); the other three lie on ambiguous masks. Another part of the
  same product: 18 of 30 (17 before), as expected. In a round's own rules, with the other materials' regions given: 46 of 68 refused or asked about when it is the material's only region (29 of 38 floor and background; a
  one-material product has nothing that speaks for its mask), 54 of 68 beside its own (49 refused, 5 asked about).
- **Good regions:** 5 of 80 lie off a usable mask (M20 bedding twice, M54's twin once, two thin legs at the edge). None is lost: one material would be asked about (M20's bedding), no tint changes. *After the first run* two rules were
  added for safety: nothing is left out when the remaining regions disagree (before it, M54's cream moved by ΔE00 11), or when they are not the majority (code review). In-sample.
- **Regions chosen by code, NOT met:** tint within ΔE00 5 on 16 of 34 materials (47 %, bar 85 %); 27 found. The declared colour alone gives 15. Not built: consumer 2 of S6.4 is dropped, the agent's regions stay the only source.
- **Memory, met:** service 2.0 GB and Blender (OptiX) 1.6 GB together, card peak 3.6 of 12 GB. **Time:** 0.15 s a photo (median), 4–10 s for the first after a start. CPU: 3–6 s a photo with 8 threads, 7–11 s with 4,
  so four to six photos may pass the 30 s limit on the CPU; the masks that came are kept. GPU and CPU masks agree (IoU ≥ 0.998 on four photos).
  The container's masks equal the gate's (IoU ≥ 0.989 on all 72); one flag differs (M24 front, near the piece limit). An idle service keeps 0.46 GB on the card.
- **A poor box (no bar):** sides moved by up to 5 % keep a median IoU of 0.995, 10 % 0.98, 15 % 0.85. Of the 71 masks that went wrong (IoU under 0.9), 70 were flagged ambiguous. A box on the wrong object is not covered by this.
- **Cost per run:** crops about 2,000 tokens on average, 0.01 USD on Sonnet and 0.02 on Opus over 25 calls (at most 0.05); boxes under 0.001. Fewer zooms are hoped for, not shown.
- **Stop/go:** the paid batch can start on the test stack; the service is optional for it. What it must measure first: Haiku's boxes and `single`, from `buildReport.perception`.

**Code review (2026-12-21), applied.** Two blockers: a wrong mask could leave out two good regions and keep the bad one (now a majority is needed, else the agent is asked); a move to the GPU
that failed half-way left the model on both devices (now brought back or loaded again, and any GPU failure is repeated on the CPU). Also: the paid answer is written with a second try; a refusal of the
boxes text is followed by today's call, once per round; an error inside the service is a 500, not "bad input"; at most four materials are asked about and only those are believed; the report tells an outage
(`NOT_READY`, `REFUSED` for a wrong key) from a deployment without the service. Open: a clean mask of the wrong object still gives an enlarged crop of it, beside the untouched overviews.

**Deploy needs (owner's decision, not done).** The image (9.8 GB) builds from `apps/gpu-perception`; `compose.staging.yml` runs it on `renoda-staging-net` with the GPU through CDI, 6 GB RAM, 4 CPUs, no published port; the 0.9 GB
checkpoint is fetched once and checked by sha256. Then `PERCEPTION_URL` and `PERCEPTION_KEY` for the API, then `PHOTO_MODEL_DETAILED_PROMPT_VERSION=sc-5f` with f4. Production needs its own compose entry, which does not exist.
Rollback: the version back to sc-5e, let sc-5f rounds end (an older API would read them by order, without material selection), then the service.

### Step 6b. Two material defects before the paid smoke, and the light choice (2026-12-21, no AI call)

#### Specification (rules written before scoring; branch `feature/oc30-integration`)

Seen before writing, so not blind: M26's and M47's by-eye colours, the wood photos of the 17 products, the sizes of their wood parts, and `grainOf` on the 27
wood regions (23 read clearly). The constants below come from the reasoning beside them and are not moved after scoring. All 17 products are in-sample.

**B1. A glare veil on a colour region** (`material-pick.ts`, every `f4` pick).
- *Reasoning.* A lamp that is more or less strong multiplies a matt colour: in Lab, C\*/(L\*+16) stays the same (the cube root takes the factor out of all three). A lamp
  mirrored on the surface adds a near-white share: L\* goes up and C\*/(L\*+16) goes down. So **shade and glare can be told apart**: shade keeps the ratio, a veil lowers it.
- *Rule.* For a material with two or more accepted regions that do not agree (today's spread test), of any class but stone, metal, glass and mirror, whose colour nobody
  chose: the region with the highest ratio is the clear one (only if its C\* ≥ 8 and L\* ≥ 30: a grey has no ratio to compare). Another region is **veiled** when it is lighter than the clear one
  and its ratio is under 3/4 of it. A veiled region is not dropped: its diffuse part is read by least squares as `region = k · clear + v · white` (linear, k > 0, v ≥ 0) and `k · clear` takes its
  place; without such a fit it is left out. Then today's rules combine the set as before (median by lightness of three, the pair rule of two).
- *Why not drop it:* the clear region is often clear because it is in shade; its hue is right and its lightness is not. The veiled one still knows how much light there is.
- *One region only:* nothing to compare. `sc-5f`'s `finish` text asks for one patch away from the light's sheen. No gate, no turn.

**B2. Grain direction** (new `grain-direction.ts`; `f4` wood rows with a long-axis rule only).
- *What a wood part is*, from its extents e1 ≥ e2 ≥ e3 in its own frame: e2 ≤ 120 mm, a **member** (leg, rail, slat, knob): sawn along its grain, today's rule, never changed. Else e3 ≤ e2 / 4,
  a **board**: *upright* or *flat* by the way its thin side points. Else a **body** (carcass, column): upright faces, and a top unless another part covers ≥ 90 % of it.
- *Measured.* `grainOf` (f2's streak reading, unchanged) on each accepted region, eroded, short side ≥ 24 px at 1080 (as the contrast), L\* ≥ 30. A camera is upright, so on an **upright** face
  streaks within 30° of the image's vertical are vertical, more than 45° off are horizontal (level edges slope in perspective), between is unknown. On a **flat** face only a FRONT photo tells: within 30° of
  the image's horizontal is side to side, within 30° of its vertical front to back; other photos say nothing. Readings of one material that contradict each other are no reading.
- *Which face the region is on:* the part the agent names (`part`, an optional word of a colour region, `sc-5f`); without it, only when the material leaves no choice (all its faces that are not
  members' are of one kind, members under 5 % of its surface).
- *Said.* Without a clear reading: the words in the material's name or `plain` answer: vertical / dikey, horizontal / yatay, front to back / önden arkaya, side to side.
- *Neither:* today's rule. A direction holds for every upright (or flat) board and body face of the material. Upright boards with vertical grain share one pattern offset, so the figure runs on over drawers.
- *Rejected:* the photo's camera (batch 1 had none on 17 of 17 products), a new question, a guess that fronts are vertical.

**B3. Light.** `f4` versions take `PHOTO_MODEL_F4_LIGHT` in `photo-model-render.ts`, `null` today (= today's look and arguments). The owner's choice is that one line. f1 to f3 never read it.

**Versions.** *Changed:* `f4` (B1, B2: picks and UVs), so `sc-4h`, `sc-5e`, `sc-5f` runs pick by the new rules; `sc-5f`'s `finish` text and schema (its own pin). *Unchanged, byte for byte:* the prompts and tools of sc-3 to
sc-5e, f1, f2, f3. None of `f4`, `sc-4h`, `sc-5e`, `sc-5f` has run for real.

**Architect review (2026-12-21), taken before scoring; this overrides B1 to B3 where they differ.**
- *A pale floor is no veil.* The fit is used only with white at most half of the region's light, k ≥ 1 (a face a lamp shines on has no less light than the clear one) and a residual of at most 5 %; else
  the region is left out. The clear region is believed only if it is nearer the declared colour, lightness aside, than every region it speaks against (first only against two that agree; code review). A veiled region has no say in the contrast. The mask's rule tests agreement after the veils are off.
- *A squeezed face looks streaked.* A figure without direction seen 60° off reads a coherence of up to 0.6, side to side on tops, up and down on turned faces: a reading that way needs more than 0.6. On other than FRONT photos "vertical"
  is within 20°.
- *Per facing.* Directions are kept for front boards, side boards, bodies and flat faces apart; a reading says nothing of another facing; only words speak for all upright faces. A board's narrow edges keep today's rule.
- *Members* are also compact parts four times, and boards eight times, longer than their second extent. A named part that is not in the build leaves the face unknown.
- *The worker* reads `build_report.finish.version`; only `f4` with DETAILED takes the light.
- **Changed after the first scoring run** (a fault of the rule, no constant moved): the set left without its veils went back to "median of three, nearer the row's default of two". With one region left out that is a pair, and the
  pair rule took the *shaded* one on both products it met (M47 ΔE00 15 to the leg in shade, M26 to L\* 51). What still separates regions without a veil is shade, and shade only darkens, so when a veil was found and
  the rest disagree **the lightest of the rest** is used. It touches only materials with a veil: two of the 17. First run kept in `smoke/out-first-run/`.
- *Not taken:* words over measurement (the task prefers a clear measurement; the bars above are the answer to its bias). *Known gaps:* mixed warm and cold light, sapwood beside heartwood (both read as a veil); a drawer front under 120 mm
  keeps the longer side; a vendor's request to turn the grain is not read.

**Offline results (2026-12-21), all 17 products, in-sample.** By-eye regions of step 1; "before" is `f4` at `9353aa70f`. Private: `/home/ulas/work/oc27-tmp/smoke/` (`sheets/`, `out/`, `out-first-run/`). f1, f2, f3 on the 17
packs: GLB and report identical to the pristine list, 51 of 51.
- *Veil* found on 2 materials of 46: **M26** L\* 76 C\* 12 → 62 / 14 (ΔE00 12; one region dropped, one corrected by 38 %), nearer the shelf and the edge of the photo; **M47** no
  change (byte-identical): the lit arm is dropped and the lightest unveiled region is the old median. No other colour moves. Step 2's gates: gate 1 loses M26 (40 of 46 with the same or like look, 41 before by the same count), gate 2 unchanged.
- *Loser:* **M26 under its batch-1 name** (`wood`) now picks streaky walnut instead of the knotty board: without the glare the measured contrast doubles (0.21 → 0.39). Colour better, pattern worse. If the agent says "knotty oak", as the prompt asks,
  the pattern is right. Not repaired by moving a constant.
- *With the agents' own batch-1 regions* M26 does not change at all: they gave one region, and one region has nothing to compare with. The new sentence in `sc-5f` is the only help there, and it is untested.
- *Grain without part names* (as batch 1 answered): **M19**'s top runs front to back as in the photo, **M18**'s bases run up (the big one lay across before), M60's top confirmed along its width. **M49d is unchanged**: its oak is on fronts and on the
  carcass, so the face is not known.
- *Grain with part names* (**assumed**: the names I would give): M49d's three fronts run up and the figure goes on across them; M49b's drawer front runs up, shelves confirmed.
- *Still wrong:* M49b's lower box sides (vertical in the photo, along the length in the model: no region on them; the words would fix it). Wood of M24, M35, M47, M54 and all legs: unchanged, no board of it reads.
- *M60's fluted glass is dark because glass casts a full shadow in the render.* Cycles lets no light of the lamps through refracting glass, so the white inside is unlit. Grey level of the pane (front view, 0–255): shipped 164; glass not casting a shadow 234; glass
  removed 250; without the flutes 190; `balanced` 143; `balanced` with glass not casting a shadow 196. Not the volume depth or the colour, and not the interior. *Recommendation:* in `render.py`, glass objects take no part in shadows (`visible_shadow = False`), read only with the owner's f4 light, so that no
  older version moves; with today's bright lights it nearly clips, with `balanced` it comes near the photo. Built since, below.

**Code review (2026-12-21), applied.** Blocker: with two regions the veil rule threw out a lit white or pale oak patch, the declared colour itself, for a warm shaded one; the clear region now has to be the nearer to the declared colour, always. Also: the mask
rule leaves a region out only beside two that agree after the veils are off; a region found to be something else has no say in the grain; the prompt shows both directions on the material's one line (one answer per material is kept; `sc-5f`'s pin
moved again); answers keep 96 characters instead of 48; `dikey damarlı` is a direction and not a streaky pattern; the report no longer counts turned parts when the size ladder dropped the maps. After it M54 no longer changes; M26 and M47 as before it.

**Glass and the light (2026-12-21), built.** With an f4 light other than today's, `render.py` makes a transmissive material (transmission ≥ 0.5, not a metal) a clear filter of its own colour for shadow rays (`light_through_glass`). By material, not by
object, as first recommended: an opaque part in the same mesh keeps its shadow, and a smoked pane still darkens what is behind it. `PHOTO_MODEL_F4_LIGHT` stays `null`, and today's look, `light=today` and every other finish keep their pixels (checked
against `855457b1e` on six scenes, all views). Checked under `balanced`: clear pane, smoked pane, five glass shelves, a glass-top table (legs still cast their shadows), M60; a mirror, chrome and gloss lacquer do not change by a pixel. Sheet
(private): `smoke/sheets/glass-lets-light-through.jpg`. P1's `MATERIAL_FLAT` is not a check in the code: it is read by eye from the list of materials without a colour texture.

### Step 7. Curved-surface helpers (`p3`, `sc-5d`)

- **Work.** Spike 3–4 days, then 6–8 days if it passes.
  - Spike = A's E1 and E2 on the pinned forma binary: `wall` (open path with varying height, closed tub; lean −10° to
    +25°; thickness 20–200; flat, round and rolled top; cut and rounded ends) and `pad` with a plan derived from a wall.
  - Then M54, M32 and M20 written by hand with these helpers, built, and set beside batch 1 in clay.
- **AI cost per run:** about equal to today (proposal A). No saving is claimed.
- **Offline gate:** ≥ 95 % of the spike grid strict-clean and each refusal has a rule the helper can state; triangles
  ≤ 50,000 on the three products; p1 and p2 hashes unchanged.
- **Stop/go:** the owner prefers the hand-built clay of at least 2 of the 3 products over batch 1. If not, the
  geometry track stops here and the reason is written down. If yes, the helpers ship and the paid arm P3 measures
  whether agents use them.

### Step 8. Form spec and compiler (`sc-6*`): decision point, not scheduled

Started only if all three hold: step 7's owner gate passed; in P3 agents used `wall` or `pad` on at least half of the
upholstered products; and the remaining geometry defects in P3 are of the kind a spec removes (lost on rewrite,
unanswered lean, unmirrored arm), not misreadings. Scope then: A's steps 2 and 3 with features on flat hosts only,
S1–S4, S8, S9. Estimate 20–30 days. Not inside the current budget.

### Step 9. Cameras: research with a kill criterion

- **Mobile (2–3 days, next release):** send focal length and the gravity vector with each in-app still (D7).
- **Offline (3–4 days, only after step 6):** B's E2 on the three ARKit captures with true poses and on synthetic
  renders of batch-1 GLBs: gravity + focal from metadata, yaw and position from the mask and the declared box.
- **Kill criterion:** if the true error is over 60 mm or 5° on more than 30 % of photos, or the stated error
  underestimates the true one, no outline or lean check against photos is built, and the review of step 5 stays the
  only photo-anchored check.

### Steps L1–L6. Full library and the Materials area

Specified in §11.8 (work, days, dependencies, offline gates, stop/go). They start after step 1 (L1) and step 3 (L2
onwards), cost no AI money, and run beside steps 4–7.

### Calendar

| Order | Step | Days | Running total |
|---|---|---|---|
| 1 | 0 hygiene | 3–4 | 4 |
| 2 | 1 library core | 6–7 | 11 |
| 3 | 2 selection | 4 | 15 |
| 4 | 3 look, check, viewer | 3–4 | 19 |
| 5 | 4 V1 checks | 3–4 | 23 |
| 6 | 5 review | 4 | 27 |
| 7 | 6 perception v1 | 6–8 | 35 |
| 8 | 7 helpers (spike, then build) | 9–12 | 47 |

Materials-area track (§11.8), second implementer, beside steps 4–7:

| Order | Step | Days | Depends on |
|---|---|---|---|
| a | L1 full ingest (about 2,950 materials) | 5–6 + overnight runs | step 1's ingest tool and table |
| b | L2 assignment per part, material-only version | 4–5 | steps 1–3 |
| c | L3 web: picker on the model, Materials page, admin | 7–9 | L1, L2, step 3's viewer work |
| d | L4 mobile: browse and change on the model | 4–5 | L3's API; a mobile release |
| e | L5 Pro and professionals: library materials on room surfaces | 5–7 | L3; the catalogue editor's finish path |
| f | L6 reviewed pool from 36 to a few hundred | 3–5, spread out | L1, L3's admin screen |
| | **Track total** | **28–37** | |

Steps 4 and 7's spike can run beside steps 1–3 if a second implementer is free; step 0 and step 1 can run in
parallel. Nothing here reaches vendors by 25 December except, at best, step 0 and the step 1 sheets (D12).
With one implementer the two tracks together are about 75–80 working days; with two, about 45.

---

## 5. What ships first, and why

| Rank | Step | Owner-visible gain | AI cost | Days | Proof today |
|---|---|---|---|---|---|
| 1 | 1–3 materials | texture on every product; colour/material was ≤ 3 on 15 of 17 (mean 2.3 of 5) | ≈ 0 | 13–15 | spike on 6 builds |
| 2 | 0 hygiene | review findings applied; cost down | negative | 3–4 | replays exist |
| 3 | 4 V1 checks | buried recesses, unequal arms, regressions after review | ≈ 0 | 3–4 | none yet; cheap to get |
| 4 | 5 review | structural misreadings named (one piece, lean, seat-to-arm) | negative | 4 | none; needs a paid measurement |
| 5 | 6 masks | cleaner regions, fewer zooms, right instance | ≈ 0 | 6–8 | none; offline gate decides |
| 6 | 7 helpers | rakes, C-curves, one-piece bodies | ≈ 0 | 9–12 | one hand-written shell |
| — | L1–L4 Materials area | the vendor fixes a wrong material alone, in seconds, free; a wide catalogue to choose from | 0 | 20–25 | the spike's apply step; no UI yet |

Which owner gap each step touches (expectation, to be measured in P2 and P3):

| Owner's gap | Step 4 (V1) | Step 5 (review) | Step 7 (helpers) | Left open |
|---|---|---|---|---|
| texture missing | — | — | — | solved by steps 1–3 |
| rakes and leans | — | asked and compared | `lean`, `wall` stations | angle read by eye |
| C-curves built flat | — | asked | `wall` path, `pad` | plan curve without a top view |
| one-piece bodies split | — | asked first | one `wall` | agent may still choose boxes |
| mirrored arms not identical | caught | — | — | — |
| seat corners not joined | slit census feeds the question | asked | `pad` inside a wall | — |
| panels stepped | — | asked | wall stations; seams as normal map | deep seams |
| appliance recesses missing or buried | buried: caught | missing: asked | — | host-relative features (step 8) |
| fine details | — | counts asked | — | small low-contrast details |

---

## 6. Cost model per class

Measured base, batch 1, from `ai_calls.csv`, grouped by the **owner's difficulty label** (not the classifier's tier):

| Class | Products | Cost per run USD | Build model | Review (Opus) |
|---|---|---|---|---|
| SIMPLE | 6 | 0.37, 0.39, 0.40, 0.70, 0.77, 1.38 (median 0.55) | Sonnet; M19 escalated to Opus (+0.70) | 0.15–0.30 |
| MODERATE, box-like | 4 (M14, M18, M28, M60) | 0.48, 0.52, 0.65, 0.74 | Sonnet; M28 escalated (+0.32) | 0.13–0.19 |
| MODERATE, upholstered | 5 (M05, M09g, M24, M32, M47) | 1.69, 1.92, 2.04, 2.06, 2.32 | **Opus (classified COMPLEX)** | 0.18–0.35 |
| COMPLEX | 2 (M20, M54) | 1.94, 1.95 | Opus | 0.26–0.27 |

Where the money is (measured): output tokens 0.14–0.50 USD on Sonnet-built runs and 0.73–1.21 on Opus-built runs;
all cache writes 0.16–0.42 and 0.59–0.90. 16 gaps longer than 5 minutes between calls of one conversation occurred in
13 of the 17 runs; the rewrite premium is about 2.2 USD by my count (the evaluator says 2.9–3.0), 0.05–0.32 per run.

Levers, each counted once:

| Lever | Step | SIMPLE | MODERATE box | Upholstered (Opus build) | Basis |
|---|---|---|---|---|---|
| No idle gap over 5 minutes | 0 | −0.05 to −0.11 | −0.08 to −0.14 | −0.09 to −0.32 | measured premium |
| Sonnet single-call review | 0, 5 | −0.08 to −0.20 | −0.07 to −0.12 | −0.10 to −0.20 (Opus kept, one call) | review cost measured; new cost estimate |
| No escalation on remarks | 0 | −0.70 where it happened | −0.32 where it happened | — | measured |
| Refusals in one answer, fewer failed builds | 0 | −0.02 to −0.08 | −0.03 to −0.10 | −0.05 to −0.20 | evaluator's estimate |
| Library instead of swatches | 2 | −0.02 to +0.03 | same | −0.05 to +0.06 | proposal C |
| V1 lines, extra rebuild when they fire | 4 | 0 to +0.08 | 0 to +0.08 | 0 to +0.13 | estimate |
| Product crops, fewer zooms | 6 | −0.01 to −0.05 | −0.02 to −0.08 | −0.03 to −0.15 | proposal B, unmeasured |

Expected cost after steps 0–6 (estimate, to be measured in P2):

| Class | Target | Batch 1 | Expected | Verdict |
|---|---|---|---|---|
| SIMPLE | ≤ 0.30 | 0.37–1.38, median 0.55 | 0.25–0.50, median about 0.33 | about half inside the target; the median just above it |
| MODERATE, box-like | ≤ 0.60 | 0.48–0.74 | 0.38–0.60 | inside |
| MODERATE, upholstered | ≤ 0.60 | 1.69–2.32 | 1.2–1.8 | **missed by two to three times** |
| COMPLEX | ≤ 1.20 | 1.94–1.95 | 1.3–1.6 | missed by 0.1–0.4 |

What would close the gap on upholstered products, and why it is not promised:
- a Sonnet build phase for the Opus tier (OC-29 E). OC-29's replay puts one armchair at 1.34 if the build stays on
  Sonnet and 1.83 with the built rules. Still above 0.60, and quality on soft forms with Sonnet is unmeasured;
- shorter thinking (medium effort): an assumption nothing measures offline;
- A's form spec: 0.2–0.5 USD by A's own count.

None of A, B or C changes this class's cost by more than about a quarter. This is decision D10.

---

## 7. Owner decisions needed

Each with my recommendation.

| # | Decision | Recommendation |
|---|---|---|
| D1 | **Finish name.** The brief called the library f3; f3 already exists (swatch guard). | Keep f3 as it is. The library is **f4**. No stored row changes meaning. The spec also records that f3 in production needs your go (f2 ran in batch 1 against your ruling); the same go covers f4 after its gates. |
| D2 | **Render exposure.** Library renders are 7–22 L* lighter than the tinted colour; near-white products still look white. The spec's open item D2 (about −0.5 EV) darkens the approved sehpa look. | Approve a lower exposure **for f4 versions only**, chosen by you on one harness sheet (sehpa, two white products, three others, at three exposure values). Older versions keep today's look. |
| D3 | **Reflections in the render and the viewer** for chrome, mirror, gloss and glass. | Approve the room reflection for f4 versions (render) and for `/embed` when the model needs it. Without it chrome and mirrors look flat or black. |
| D4 | **Library size** (decided by you: all CC0 materials of both sources, about 2,950). Open part: what the AI may pick. | People browse everything that is visible. The AI picks only from materials an admin has reviewed (36 at first, growing). Otherwise a wrongly named or wrongly sized texture lands on vendors' models unseen. |
| D5 | **Plain against textured.** C wants wood, fabric and stone always textured. | The photo decides: texture when the photo region shows one, a quiet variant when the name is specific, flat colour when both say plain. |
| D6 | **GPU segmentation service** on the server (new container, SAM 2.1, Apache-2.0). | Yes, after materials (step 6), one model only. No depth, detector or multi-view model until an offline test shows a need. |
| D7 | **Capture metadata in the app:** focal length and the gravity direction with each in-app photo (two numbers, not personal). AR poses later. | Yes, in the next mobile release. It is the only camera source that does not depend on the agent or on research. Library photos stay stripped. |
| D8 | **Stored masks.** Masks are derived from vendor photos. | Do not store. Recompute and cache for the round; store only the crop boxes as numbers. |
| D9 | **Marks gate of `sc-4f`** (first build refused once without a front camera). | Do not ship it. It costs a turn on every run for a camera that has never fitted. Marks stay optional. |
| D10 | **Cost target for upholstered products.** They run on the Opus tier at 1.7–2.3 USD and are labelled MODERATE (target 0.60). | Price upholstered seating and beds as COMPLEX (≤ 1.20) and accept 1.2–1.8 for now; or allow a paid test of a Sonnet build phase on two of them (in §10's reserve). Not both targets and today's quality. |
| D11 | **Model licences beyond SAM 2.1:** GeoCalib weights (CC-BY-4.0, attribution), VGGT commercial checkpoint (application form, terms unread). | Nothing to accept now. GeoCalib only if step 9 needs it. No VGGT application until then. |
| D12 | **The 25 December date** for fidelity before launch. | It cannot be met for geometry. By 25 December: step 0 and the step 1 sheets for your eye. Materials in vendors' hands: about three working weeks. Please confirm the date moves or say what must be cut. |
| D13 | **Paid plan** of §10: 60 USD in stages, 20 USD reserve. | Approve stage by stage; P0 and P1 (about 5 USD) first. |
| D14 | **Form spec and compiler** (A): 20–30 days after the helpers. | Decide after step 7's clay comparison, with your own eye, not now. |
| D15 | **Haiku precheck returns a product box** per photo (prompt change to an existing call). | Yes; it removes the need for a detector model. |
| D16 | **Library upload to the bucket and the new database tables** (live writes). | Your go when step 1's QA boards are approved; test bucket and test database until then; a manual backup before the live migration, as the working agreement asks. |
| D17 | **Who may open the Materials area** (§11.5). In the code today: roles `END_USER`, `VENDOR_USER`, `ADMIN`; user plans Free, Plus, Pro, Studio; vendor plans Free, Application, Satıcı Pro, Satıcı Business; a separate admin-approved professional profile. There is no "interior architect" role. | Vendors: every approved vendor on any plan except "application". Users: Pro and Studio (the existing `proTools` flag). Interior architects: users with an **approved professional profile**, even on a cheaper plan. This last point changes a rule the code states on purpose (the badge gives no paid tools), so it needs your yes. |
| D18 | **Material-only changes are free.** A render still costs server time (about 30 s). | Free, no credits, with a daily limit per model (suggest 20 saved versions) to stop abuse. |
| D19 | **Share with the catalogue's surface finishes** (paint, parquet, tile as vendor products) or keep separate. | Keep the tables separate (a system asset is not a priced vendor product) and share what is common: licence record fields, map format and size convention, one picker and one viewer material builder. A link from a surface product to a library material can come later. |
| D20 | **Named colour systems** (RAL, NCS, Pantone) for the plain-colour families. | Do not use their names or tables (they are licensed). Offer a free colour picker and our own named palette. |
| D21 | **Hidden materials** (terrain, asphalt, snow, signs…). | Ingest and keep them, hidden by default; an admin can show any of them. Skip only maps that are not materials at all (fingerprint and scratch overlays), with the reason logged. |
| D22 | **Pulling about 2,950 assets from two free projects.** Poly Haven's terms allow commercial use and ask not to load the API; ambientCG states no terms and calls its API a hobbyist service. | Write to both before the run, pace the download over one or two nights, and sponsor each with a small monthly amount. It is courtesy and it protects the source we depend on. |

---

## 8. Risks

| # | Risk | Why it is real | Mitigation |
|---|---|---|---|
| 1 | The agent's colour regions are as bad as its swatches were | C hit floor and shadow by hand; M47 teak moved 36 L* with one region | content guard, median, spread code; offline jitter gate; paid P0 before any full run; mask regions as the second source |
| 2 | Automatic variant pick is wrong | never run; variants were chosen by eye | step 2 gate 1; small library keeps the choice coarse; the tint carries the colour |
| 3 | Exposure stays undecided | it touches the approved sehpa look | f4-only look token; the decision is one sheet; P2 runs without the lightness criterion if needed |
| 4 | f4 looks worse in the viewer than in the render | three.js path untested; `/embed` has no environment | step 3 includes a real browser and a phone check before any vendor sees f4 |
| 5 | Library texture is "close but not it" | sparse marble veins, specific decors | photo-swatch route stays for clean close-ups; variants added from misses; report says which route was used |
| 6 | Wrong family on painted or plain parts | names are loose | §3.3: measured contrast decides |
| 7 | More lines, more turns, more cost | every line can cost a rebuild | at most 8 lines a build; lines only; cost per run tracked per step in P2 |
| 8 | Closed-question review answers badly | same model family; showroom clutter | paid measurement R before it replaces the old review; "cannot tell" allowed; kill rule in step 5 |
| 9 | Helpers exist and agents do not use them | happened with §5.0c | P3 measures use; step 8 only if used |
| 10 | forma cannot carry `wall` | one hand-written success | spike with a grid and a pass bar before any product code |
| 11 | No camera ever | all evidence so far | plan does not depend on one; D7 is the durable source |
| 12 | GPU contention with Blender | one 12 GB card | one model, single-job lock, free-memory test, CPU fallback |
| 13 | All tuning on the same 17 products | no held-out set used so far | P4 runs unseen products; thresholds stay lines until then |
| 14 | Geometry gaps stay after 80 USD | the geometry track is gated, not promised | said here: the budget buys materials, checks, the review and a verdict on helpers; not the compiler |
| 15 | Version sprawl (sc-4f…sc-5d, f1…f4, p1…p3) | each is a test matrix row | one flag per step; the version-matrix test; old versions byte-identical |
| 16 | Licence drift | sites change terms | hash and date per asset; ingest refuses on a changed hash; NOTICE per model weight |
| 17 | 2,950 materials nobody has looked at | names lie; ambientCG gives no size; some maps are not materials | two levels (ingested, reviewed); size marked "estimated" with a scale slider for the vendor; a 100-asset audit as L1's gate |
| 18 | A vendor picks a material that misrepresents the product | free choice from a wide catalogue | the change is a new version that goes through the same accept step; the report records who chose what; admins can see it |
| 19 | The Materials area and the catalogue's surface finishes grow into two libraries | two windows, two specs | D19; one shared picker and builder; the catalogue track's owner reviews L5's spec |
| 20 | Library edits change existing models | a material is re-tagged, replaced or removed | models embed their textures at finish time and record the library version; a material in use can be hidden but never deleted |
| 21 | Browse is slow or heavy on phones | thousands of thumbnails, three maps a preview | small thumbnails, paged lists, the 1K pack only on the detail view; measured on a mid-range Android in L4 |

---

## 9. Explicitly dropped

From A:
- the form spec, resolver and compiler **for now** (step 8 is a decision point, not a commitment);
- evidence consistency check S7 and the `ev` readings;
- reviewer by id from a spec-generated checklist;
- mesh displacement for quilting and fine channels (a normal map from the library instead);
- revisions by patch; a Blender geometry backend;
- hand re-encoding of all 17 products (three instead).

From B:
- camera rungs C1 and C2 (multi-view and silhouette coherence), VGGT, LightGlue, COLMAP;
- outline, interior-line, material-layout and depth checks against photos (V2a–V2e) until step 9 passes;
- the detail ledger (V3) and the control pair;
- "no paid review when gates agree";
- refusals from any new check (B's step 5);
- open-vocabulary detector, monocular depth model, BiRefNet, Grounding DINO;
- a separate `measure` version without marks.

From C:
- the repo manifest file (a database table instead, §11.4);
- generators for the hard rows (rustic oak bake, shaggy pile, calacatta) until a miss asks;
- letting the AI pick from materials nobody has reviewed;
- "never plain" by family name;
- KTX2; the two-step variant pick with an image sheet;
- pattern-frequency matching (needs a camera).

From §5.0i and the evaluator's synthesis:
- the `sc-4f` marks gate and single-photo PnP against the declared box (28–33 mm on the best case);
- the blur gate (already shown not separable).

---

## 10. Paid validation inside 80 USD

Rules for every stage:
- pass criteria are fixed here, before the run;
- runs on one model start at least 6 minutes apart, and no more than the worker can build without queueing
  (OC-29 §9.1), so the cold-cache cost does not blur the comparison;
- same evaluator rubric as batch 1 plus the owner's eye on photo-against-render sheets;
- a stage that fails stops the plan until its cause is written down.

| Stage | After step | What runs | Products | Runs | Budget USD |
|---|---|---|---|---|---|
| ~~**P0**~~ finish probe (**recommended to skip**, below) | 2 | one Sonnet call per product outside the pipeline: system sentence + overviews + the build's material list → family names and regions; then the offline f4 finish and render | all 17 | 17 | 1 |
| **P1** smoke | 6b (3 if signed) | full runs, `sc-5f` + `f4`, Claude 5.6, masks on (was `sc-4h`) | M49 dresser (wood + gloss stone), M19 (walnut + brass), M60 (oak + fluted glass), M09g (fabric) | 4 | 5 |
| **R** review measurement | 5 offline gate | the closed-question call on the final batch-1 builds, Sonnet | all 17 | 17 | 1.5 |
| **P2** full batch | 0–5 | full runs, `sc-5e` + `f4` (was `sc-5b`, whose gate failed) | the same 17 | 17 | 18 |
| **P3** geometry arm | 7 | full runs, `sc-5d` + `p3` (not built; §3.1a on its name) | the 7 upholstered (M05, M09g, M20, M24, M32, M47, M54) | 7 | 14 |
| **P4** unseen | after P2 passes | full runs, the best configuration | 8 products not in batch 1, from the 40 + 20 set: 3 box-like, 3 upholstered, 1 glass or metal, 1 appliance | 8 | 10 |
| | | | | **planned** | **49.5** |
| Re-runs | | after a fix; optionally two upholstered runs with a Sonnet build phase (D10) | | | 10.5 |
| Reserve | | not to be spent without a new decision | | | **20** |

Budget estimates use batch 1's cost per product (20.32 USD for 17) less the measured savings of step 0; P3's per-run
figure is batch 1's Opus-tier average (about 2 USD).

Pass criteria:

- **P0.** Family named and mapped for ≥ 90 % of visible materials. Regions accepted by the guard for ≥ 80 % of
  materials on the first answer. On the rendered result: pattern present (contrast ≥ 0.03) on every material the photo
  shows as textured; chroma within 6 C* of a hand reference on ≥ 80 %. If regions fail, mask regions (step 6) come
  before P1.
- **P1.** All four READY. No `MATERIAL_FLAT` on a textured material. Owner calls the material "right" on at least 3 of
  4. Cost of each run not above its batch-1 cost + 0.06 USD. At most one extra `finish` turn per run from the new gates.
- **R.** The model's answers match the person's on ≥ 75 % of answered questions; "cannot tell" under 30 %; at least 6
  of the evaluator's 17 major reading-or-construction defects produce a line. Cost ≤ 0.06 USD per product.
- **P2.**
  - Colour/material: mean ≥ 3.5 (batch 1: 2.3) and no product at 1.
  - Showable: ≥ 6 of 17 (batch 1: 1).
  - Shape and proportions: mean not below batch 1 by more than 0.2 (no regression from new lines).
  - Review: 0 reviews cut by the cap; 0 findings lost for lack of calls.
  - V1: M09-type burial does not ship; at most 1 false line on the clean products.
  - Cost: SIMPLE median ≤ 0.40; MODERATE box-like ≤ 0.60 each; no run dearer than its batch-1 run; batch total
    ≤ 17 USD.
- **P3.** `wall` or `pad` used on ≥ 4 of 7. `curves_soft_forms` mean up by ≥ 0.75 on the seven (batch 1: 2.3).
  Owner prefers the new clay on ≥ 4 of 7. Cost per run not above batch 1's. Fewer than 4 preferred: step 8 is not
  started.
- **P4.** Colour/material mean ≥ 3.5 and showable share within 15 points of P2's on products the pipeline was never
  tuned on. This is the only number that says the fixes are general.

**State before P1 (2026-12-21, nothing paid yet).** P1 runs `sc-5f` (newest, unreleased) with `f4`, Opus 5.6 and Sonnet 5.6, the precheck on Haiku 5.5, product masks on the test stack, and today's light unless
the owner has chosen. Its criteria above are unchanged. Checklist and tools (private): `/home/ulas/work/oc27-tmp/smoke/RUNBOOK.md`. Order M49d, M60, M19, M09g, one at a time; expected 3 to 5 USD (batch 1's four cost 4.59, of which 0.70 was an
escalation `sc-4f` no longer makes); hard stop 6 USD.
- *P0: skip it, saves about 1 USD.* Its one decision was "if regions fail, mask regions come before P1". Masks are built, regions chosen by code were tried and dropped, so no result of P0 would change what comes next. A single call
  without the build, the tools and the product crops is also not how `sc-5f` asks. P1 records the same numbers (families mapped, regions accepted on the first answer) in the real setting. *What is lost:* breadth, 4 products instead of 17, M26
  not among them; P2 gives that. If the owner wants breadth before P2's 18 USD, P0 is the cheap way to get it; its script is not written.
- *P1 must also show, without a bar:* whether the agent names the pattern and the part of a patch, says the grain, gives a patch out of the sheen; Haiku's boxes and `single`; prefix mismatches (expected none); cut-offs.

What 80 USD does not buy: a paid test of the form spec and compiler, a camera-based check, and the 40 + 20 set in
full (OC-27 §10 puts that at 400–800 USD).

---

## 11. The material library at full scale and the Materials area

### 11.1 What the owner decided

- The AI picks library materials when it builds a model (finish f4).
- A vendor changes a part's material on their own model from the library: a material-only revision, no AI cost.
- Admins manage the library.
- Users of the area: manufacturers and vendors, interior architects, and users on the Pro plan.
- Everything CC0 in Poly Haven and ambientCG is ingested, with tags and filters; non-furniture assets are hidden by
  default, not dropped.

### 11.2 Scale (measured from the saved listings in `matlib/api/`)

| Source | Assets | Real-world size given | Notes |
|---|---|---|---|
| Poly Haven textures | 877 | yes (mm, per asset) | 511 tagged outdoor, 131 terrain; 139 wood, 43 fabric, 25 metal, 6 leather |
| ambientCG materials | 2,072 | mostly no (`dim` 0) | 95 categories. Wood 105, Metal 102, Fabric 91, Wood Floor 74, Planks 60, Leather 50, Marble 26, Plastic 25, Terrazzo 21, Wicker 19, Carpet 16, Onyx 15, Travertine 14, Granite 14; Tiles 164, Concrete 62; and Paving Stones 157, Bricks 132, Ground 128, Rock 67, Asphalt 46 |
| **Total** | **2,949** | | plus our parametric families (colour × finish) |

Estimate from the category counts: about 1,100–1,300 visible by default (furniture and interior surfaces), about
1,500–1,700 hidden by default (terrain, ground, rock, paving, road, snow, bark, signs), about 60–120 skipped because
they are not surface materials (ambientCG "Surface Imperfections", "Fingerprints", "Smear", "Scratches", "Footsteps"
are overlay maps). L1 replaces this estimate with counts.

Three levels per material:
- **skipped**: not a material; listed in the ingest log with the reason, nothing stored;
- **ingested**: stored with automatic metadata; visible or hidden; people may browse and choose it;
- **reviewed**: an admin saw it on a QA board and confirmed class, size and grain angle; only these are `aiPickable`.

Parametric families are not files: lacquer, melamine, paint, powder coat, plastic, glass, mirror and plain metals are
a colour (free picker, or our own named palette) × a finish (matt, satin, gloss, brushed, frosted, smoked). They give
an unlimited number of plain materials at no storage cost. No RAL, NCS or Pantone names (D20).

### 11.3 Ingest pipeline (`apps/api/scripts/matlib-ingest.ts`, offline, resumable)

1. **List** both APIs; refuse any host but the two; save the listing with its date.
2. **Licence record per asset** (same field set as the existing `CatalogSourceTexture`: source, asset id, licence id,
   licence URL, author, source URL, changes), plus the licence page's sha256 and fetch date and each downloaded file's
   sha256. The run stops if a licence page's hash differs from the recorded one until a person has read it.
3. **Download** the 2K set (colour, normal, roughness, metalness, opacity; displacement and AO kept as masters only),
   two connections at most, paced.
4. **Normalise**: OpenGL normal convention; roughness and metalness packed into one map; colour in sRGB; alpha kept
   for masks; runtime pack at 1K for all three maps (JPEG; PNG for tiny generated normals); masters untouched.
5. **Measure**: mean colour (Lab), contrast, anisotropy and grain angle (`swatch-grain.ts`), blob and vein density,
   colour variety. From these: `tintMode` = gain (one dominant hue), two-point (veined stone), fixed (plaids, stripes,
   multi-colour terrazzo, prints) or factor (plain).
6. **Classify**: a mapping table from the sources' categories and tags to our class, family, tags (Turkish and
   English names for class and family; source tags kept in English with a Turkish synonym table) and to
   visible / hidden with a reason.
7. **Size**: Poly Haven's dimensions as given; ambientCG's by a default per category (fabric 300 mm, wood 1,000 mm,
   stone 1,500 mm …) and marked `scaleEstimated` until reviewed.
8. **Dedup** (records are kept, duplicates are hidden and linked):
   - exact: sha256 of the colour map;
   - families inside ambientCG: its own variation links (for example Leather035A–D) become one group shown as swatches;
   - near-duplicates across the two sources: a 64-bit perceptual hash of the 64 px colour map, same class, small
     distance → `duplicateOf`; the one with a real size stays visible. Few are expected (different authors).
9. **Thumbnails**: a flat tile at 256 px and a lit sphere at 512 px (one Blender batch, the spike's `board.ts`).
10. **Write** rows and objects under a new library version; nothing is overwritten.

Time (estimate): 15–30 GB to download (the 2K sets, which are the masters of §11.4) and about 2,950 × (3 s
processing + 5 s sphere render): one or two overnight runs on the server, paced and identified by a User-Agent
(§1.4). No AI call.

### 11.4 Storage and cost at full scale (estimates; L1 measures them on the first 100 assets)

| Item | Per material | Total for 2,949 |
|---|---|---|
| Masters (2K, as downloaded, 5–7 maps) | 5–10 MB | 15–30 GB |
| Runtime pack (1K colour + normal + roughness/metal) | 0.3–1.2 MB (spike at 1K/512: 0.14–0.58 MB) | 1–3 GB |
| Thumbnails (tile + sphere) | about 0.1 MB | 0.3 GB |
| Database rows | about 2 KB | 6 MB |
| **Object store total** | | **about 17–33 GB** |

- Monthly cost: object storage of this size is well under 1 USD a month at the usual R2 price (about 0.015 USD per
  GB-month, no egress fee; price from memory, to confirm on the account). One-time writes: about 35,000 objects, cents.
- If masters are not kept in the live bucket (they are only needed to rebuild packs), the live bucket holds 1.5–3.5 GB
  and the masters sit on the server disk with a backup. Recommended.
- API server: a local cache directory with a size cap (2 GB), filled on first use, sha256-checked.
- A model's GLB embeds its own tinted textures as today (+0.2 to +0.7 MB per product in the spike, cap 6 MB), so the
  library's size does not change per-model size or load time, and later library edits never change a stored model.
- Search: Postgres only (tag array index, trigram on names, ranges on Lab colour and contrast). No search service.

### 11.5 Data model

New tables (names are proposals for the spec):

```
LibraryMaterial
  id, slug (unique), libraryVersion
  source: POLYHAVEN | AMBIENTCG | GENERATED | PARAMETRIC      sourceAssetId, sourceUrl
  licenceId ("CC0-1.0" | "OWN"), licenceUrl, licencePageSha256, licenceFetchedAt, authors, fileShas
  class, family, nameTr, nameEn, tags[]
  colourLab, contrast, anisotropy, features (json)             -- for search, "similar" and the AI pick
  repeatWidthMm, repeatHeightMm, scaleEstimated, grainAngleDeg
  tintMode: GAIN | TWO_POINT | FIXED | FACTOR                  params (roughness, metal, extensions, normal scale)
  maps { colour, normal, mr, alpha } each { key, sha256, px }  masterKeys, thumbKey, sphereKey
  level: INGESTED | REVIEWED      visible, hiddenReason       aiPickable
  duplicateOfId, variationGroup    reviewedById, reviewedAt

LibraryMaterialFavourite   userId, materialId                  -- like the existing Favorite for products

PhotoModelVersionMaterial                                      -- the assignment per part on a model version
  versionId, slot (the GLB material name), parts[] (node names; empty = every part of that slot)
  source: LIBRARY | SWATCH | FLAT        libraryMaterialId?, libraryVersion
  tint { mode, colour (linear), origin: MEASURED | PIN | REVISED | VENDOR }
  scale (0.5–2), rotationDeg (0 | 90), params overrides
  chosenBy: AI | VENDOR | ADMIN, chosenById?
```

The assignment is a table, not a JSON column, so "which models use this material" is one query; an admin needs it
before hiding a material, and a material in use is never deleted.

**A vendor's change makes a new version without AI.** `PhotoModelVersion` today has `origin` FIRST, CORRECTION,
ANSWER or PHOTOS_ADDED, a `layer` (FRAME, PARTS, SURFACE), a unique `roundId` and a `parentVersionId` (checked in the
schema). The change adds origin **`MATERIAL`** (layer SURFACE):

1. The vendor opens a version, picks a part or a material slot, picks a library material, and optionally a colour,
   a scale and a 90° turn. The viewer previews it at once from the 1K pack (client side, no server work).
2. "Save" posts the changed assignments. The API copies the parent version's script, draft, frame and build report
   unchanged, writes the new assignment rows, and runs the **finish only** (f4 apply on the parent's GLB: the slot's
   textures are replaced, geometry bytes untouched). No conversation, no `ai_calls` row, no credits.
3. The worker renders the six views as for any version (about 30 s); status RENDERING → READY.
4. Accepting the new version is the existing accept flow, including the "replace" confirmation for a model that
   already made an asset.

To verify in the spec, not checked here: how a round id is minted without an agent round (`round-store.ts`), whether
the parent's pre-finish geometry or its finished GLB is the better input, and the charge code path that must not fire.

**Existing code this touches or sits beside:**

| Existing | Where | Relation |
|---|---|---|
| Surface finishes as vendor products | `ProductSurfaceSpec` on `Product` kind `SURFACE` (targets floor/wall/ceiling, price unit, repeat size, colour/normal/roughness map URLs, paint hex); specs `docs/tasks/catalog/CV2-03*.md` | **Keep separate, share the lower layer** (D19). A library material has no vendor, price or moderation; a surface product has all three. Shared: the map triple and repeat convention, the licence record fields, the picker component, the viewer's material builder. A later optional `libraryMaterialId` on the surface spec lets a vendor list a real product with a library look. |
| Licence record of imported textures | `CatalogSourceTexture` (source, assetId, licenceId, licenceUrl, author, sourceUrl, changes) | Same field names in `LibraryMaterial`, so one admin view and one audit cover both. |
| Scene finishes | `MaterialRef` in `packages/scene-schema` already has `key` ("key into the platform material library"), `productId`, `variantId` and a free colour | L5 uses `key` with a library slug behind a new capability; old clients keep reading the fallback. Never priced, like the free colour. |
| Hardcoded editor materials | `apps/web/src/editor/materials.ts` (per CV2-03 §1; not re-read here) | Replaced by library keys in L5, with the catalogue track's review. |
| Photo-model versions and corrections | `PhotoModelVersion`, `PhotoModelCorrection`, `finish-thread.ts`, `agent-finish.ts` | New origin, new assignment table, a finish-only path. |
| Entitlements | `entitlements.service.ts` (`proTools`), `professional.service.ts`, `admin-access.ts` | §11.6. |

The catalogue track belongs to another window under the working agreement; L5's spec is reviewed there before any
shared file is edited.

### 11.6 Access: what exists and how the area maps onto it (checked in the schema and the API)

What exists:
- **Roles** (`Role`): `END_USER`, `VENDOR_USER`, `ADMIN`. Vendor members are `OWNER` or `MEMBER`.
- **Admin roles** (`AdminRole`, areas in `admin/admin-access.ts`): `SUPER_ADMIN` (all), `MODERATOR` (moderation,
  catalog, users, audit), `VENDOR_OPS` (vendors, catalog, audit), `CONTENT_EDITOR` (content, audit), `ANALYST` (all,
  read only).
- **User plans** (`billing/catalogue.ts`): Free, Plus, Pro, Studio. `proTools` is true for Pro and Studio only, and
  `entitlements.service.ts` gives it only to customer accounts ("vendor and admin accounts never get END_USER Pro
  tools").
- **Vendor plans**: `vendor_free`, `vendor_application` (waiting for approval), Satıcı Pro, Satıcı Business.
- **Professionals**: no role. An `END_USER` may hold a `ProfessionalProfile` (title: interior architect, interior
  designer, architect, other) that an admin approves. The code says on purpose that the plan flag "never makes anyone
  verified" and the badge gives no paid tools.

Mapping (D17):

| Who | Rule in code | Browse, search, favourites | Change material on a photo model | Use on room surfaces (L5) | Manage library |
|---|---|---|---|---|---|
| Manufacturer / vendor | `VENDOR_USER`, member of an approved vendor, plan not `vendor_application` | yes | yes, on the vendor's own models (existing tenancy guard) | — | no |
| User on Pro or Studio | `END_USER` with `proTools` | yes | — | yes | no |
| Interior architect | `END_USER` with an approved professional profile, any title | yes (needs D17) | — | yes (needs D17) | no |
| Free and Plus users | `END_USER` without either | no (the area shows what the plan would add) | — | no; they keep today's finishes | no |
| Admin | `SUPER_ADMIN`, `CONTENT_EDITOR` (a new `materials` area, or under `content`); `ANALYST` reads | yes | yes, through the admin photo-model view | — | yes |

One new entitlement action (`materials.library`) in the existing `assert` switch, true for `proTools` or an approved
profile; a separate role branch for vendors, because vendors never receive `proTools`.

### 11.7 Browse and search UI

One shared picker, used in three places: the Materials page, the "change material" panel on a photo-model version, and
(L5) the editor's finish sheets.

- **Filters**: class (wood, fabric, leather, stone, metal, glass, weave, laminate and lacquer, ceramic, concrete, rug,
  other), family, colour (hue buckets and light/dark from the measured Lab), pattern strength (plain, quiet, strong),
  finish (matt, satin, gloss, brushed), tintable or fixed, source, reviewed only, favourites, recently used.
  Admins also: hidden, duplicates, size estimated, not reviewed.
- **Search**: Turkish and English, over names, family synonyms (ceviz, meşe, kadife, mermer …) and tags.
- **Grid**: flat-tile thumbnails, paged; a material's colour variations as small swatches on one card.
- **Detail**: lit sphere, real-size preview on a 1 m panel, licence and source line, "similar materials" (nearest in
  the measured feature space), colour tint (for tintable ones), scale slider, 0°/90° grain.
- **On a model**: the part list of the version on the left (parts grouped by material slot), the picker on the right,
  live preview in the 3D viewer, "Save as new version".
- **Web**: Materials page for vendors and for Pro users; the panel inside the vendor's photo-model page
  (`VendorPhotoModelPage.tsx`); admin list with bulk edit (visible, tags, size, reviewed, AI-pickable) and the ingest
  log. **Mobile**: the same picker as a sheet in `apps/mobile/src/objectCapture` (model accept and revise) and, in L5,
  in `apps/mobile/src/editor`; thumbnails only in lists, the 1K pack on the detail view.

### 11.8 Steps

**L1. Full ingest.** Flag: a new `MATERIAL_LIBRARY_VERSION`; rows are invisible to every client until it is
switched. 5–6 days and overnight runs. Depends on step 1.
- Offline gate: every source id is ingested or skipped with a reason (counts reconcile with the listings); 100 % of
  rows carry the full licence record; an audit of 100 random materials by a person finds class and visible/hidden
  right on ≥ 95; storage within §11.4; a second run changes nothing (resumable and idempotent).
- Stop/go: go when the audit passes. Below 95, fix the mapping table and re-run; nothing is public until then.

**L2. Assignment per part and the material-only version.** Flag: `PHOTO_MODEL_MATERIAL_EDIT` (off by default). 4–5
days. Depends on steps 1–3.
- Scope: versions of the DETAILED engine whose finish is f4. An older version is first re-finished to f4 as a
  material-only version (the AI's or the vendor's choice per slot), which the vendor sees before saving. FAST-engine
  models are out of scope until asked for.
- To verify in the spec: whether a slot finished as a flat colour carries UVs; if not, the finish writes them (box
  projection in mm) and the client preview needs the same projection, which is the main risk to L3's days.
- Offline gate: applying the same assignment twice gives the same GLB bytes; geometry buffers of the new version are
  byte-identical to the parent's; an integration test shows no AI call and no credit entry; a material-only version
  can be the parent of a normal AI revision and the reverse; older API reads such a row without error.
- Stop/go: go when all pass on the six spike products and on M35.

**L3. Web: picker on the model, Materials page, admin.** Flag: the `materials.library` entitlement plus a web
feature switch. 7–9 days. Depends on L1, L2 and step 3's viewer work.
- Offline gate: end-to-end test (vendor changes fabric to velvet on a stored model → new READY version, same
  geometry); access matrix of §11.6 tested for every row; the preview and the saved render agree by eye on the board
  materials; list and search respond under 300 ms on the full catalogue.
- Stop/go: owner tries it on three of the spike models.

**L4. Mobile.** 4–5 days and a release. Depends on L3's API.
- Flag: the same entitlement; the screen ships dark and is switched on per account first (`UserFeature`).
- Offline gate: the picker and a material change on one mid-range Android and one iPhone; memory and frame rate
  recorded.
- Stop/go: go if the list scrolls smoothly and a change saves on both phones; otherwise mobile gets browse only and
  the change stays on web.

**L5. Pro and professionals: library materials on room surfaces.** 5–7 days. Depends on L3 and on the catalogue
editor's finish path; spec reviewed with the catalogue track.
- Flag: a new scene capability (in the style of `material-color-v1`), so old clients keep their fallback.
- Offline gate: an old scene loads and saves unchanged; a scene with a library key renders on web and mobile and falls
  back on an old client; never priced.
- Stop/go: go only with the catalogue track's sign-off on the spec; without it L5 waits and L1–L4 are unaffected.

**L6. Reviewed pool.** 3–5 days of admin review sessions, spread out. Depends on L1 and L3's admin screen.
- Flag: `aiPickable` per material; nothing else changes.
- Target: every family in the visible set has at least one reviewed variant; the 200 most used and most searched
  materials are reviewed. The AI's pool grows only through this step.
- Stop/go per session: the offline pack of step 2 (17 builds) is re-run with the larger pool; the pool is published
  only if no material that read right before now reads wrong.

AI cost of L1–L6: none. Paid validation: none needed; the material-only path is tested offline. P1 and P2 (§10)
already measure the AI's use of the reviewed pool.

---

## 12. File index

- Proposals and findings: `/home/ulas/work/oc27-tmp/arch/{A-representation,B-perception,C-materials}.md`,
  `/home/ulas/work/oc27-tmp/arch/00-verified-findings.md`
- Material spike: `/home/ulas/work/oc27-tmp/matlib/` (sheets in `sheets/`, licence pages in `licences/`,
  numbers in `out/validate.json`)
- Batch 1: `/home/ulas/work/oc27-tmp/batch1/` (`eval-result.json`, `<product>/ai_calls.csv`,
  `<product>/evidence/builds/`). `summary.md`'s "joints unmet" and "marks given" columns are wrong; not used here.
- Code read: `/home/ulas/work/object-capture/.claude/worktrees/oc27-step2b/apps/api/src/photo-model/`
  (`swatch-tile.ts`, `agent-gates.ts`, `agent-checks.ts`, `agent-overlay.ts`, `agent-prompts.ts`),
  `apps/worker/src/photo-model/render.py`, `apps/web/src/pages/ProductPreviewPage.tsx`
- Specs: `docs/tasks/capture/OC-27-upholstered-fidelity-spec.md` §5.0–§5.0i, `OC-29-detailed-cost-spec.md` §7, §9
- Source listings used for §11.2: `/home/ulas/work/oc27-tmp/matlib/api/ph-textures.json`, `acg-index.json`
- Access and data model read: `apps/api/prisma/schema.prisma`, `apps/api/src/billing/catalogue.ts`,
  `apps/api/src/entitlements/entitlements.service.ts`, `apps/api/src/admin/admin-access.ts`,
  `packages/scene-schema/src/index.ts`, `docs/tasks/catalog/CV2-03-surface-products.md`
- Owner summary in Turkish: `/home/ulas/work/oc27-tmp/arch/OZET-TR.md`

## Owner decisions (2026-12-21)

- No 25 December deadline: continue the normal work in the normal order.
- D17 access: approved vendors on every plan except "application"; Pro and Studio users; users with an approved
  professional profile (interior architects) even on a cheaper plan.
- D10: upholstered seating and beds are priced as COMPLEX (≤ 1.20 USD); 1.2–1.8 USD is accepted for now.
- All other recommendations in §7 are accepted as written: D1 f4, D4 AI pool admin-reviewed, D18 free material edits with
  20 saved versions per model per day, D20 no RAL/NCS/Pantone, D22 write to and sponsor both sources, D8 masks not stored,
  D13 paid plan stage by stage starting with P0 and P1. Visual choices (D2 exposure, D3 reflections) are made by the owner on
  sample sheets. Live database and bucket writes (D16) still need a separate go with a backup first.
- Source proposals (not in git): /home/ulas/work/oc27-tmp/arch/{A-representation,B-perception,C-materials}.md.

## Step 1 owner review (2026-12-21)

The owner looked at the 17 photo / batch 1 / f4 sheets and the six QA boards and said the material looks right on all
of them ("malzeme doğru görünüyor"). Stop/go for Step 1: **go** (17 of 17, lightness excluded as agreed). The 36 starter
materials may be marked REVIEWED in the test database; `aiPickable` follows when Step 2's automatic pick is in.

## Owner decisions (2026-12-22)

- D2 light: the owner likes B (`mild`) and D (`balanced`). `PHOTO_MODEL_F4_LIGHT` is `balanced`, which keeps the texture's
  colour best; it applies to DETAILED versions finished with f4 only. Changing to `mild` is that one line.
- The owner asked for everything so far to go to `main` by pull request and to be deployed. DETAILED stays off in production.
