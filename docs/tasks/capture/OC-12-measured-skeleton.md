# OC-12 — The measured-skeleton route: a product model fitted to measurements

Owner decision: plan rule 39 (2026-11-26). Branch `feature/object-capture`. Research and the option table were given to the
owner in the session of 2026-11-26 (sources there): photogrammetry and splatting give only the seen surface and carry
AGPL/GPL/research-only parts in their default builds; image-to-3D models are not faithful to a specific product (Home3D
furniture F1@0.01 about 0.6 after scale normalisation); LiDAR gives metric scale (about ±1 cm) but is sparse on thin parts.

## 1. Idea

A scan and the photos are **measurements**, not the model. Claude picks a **category template** (its parts and how they
join); fixed code **fits** the template's numbers to the measurements; the surfaces come from our **material list**; an
unseen side is closed by the template itself and labelled. The judge, the gate, admin review and the refinement layer's
tube measurement stay.

## 2. Stages (one commit each, tests with each)

| Stage | Content | Proof without the owner |
| --- | --- | --- |
| S0 | Plan rule 39, this spec | — |
| S1 | `packages/photo-model/src/fit/`: templates (cantilever chair, four-leg chair, box cabinet), the fitter (declared size + metric point cloud + per-view silhouettes later), the material choice per part, the "not shot" label, a fit report | Synthetic products: a known template sampled to points with noise and with only a 90° arc visible; the fit recovers the size and the tube radius |
| S2 | The cost model with the price as a variable (`fit/cost.ts`) | Unit tests; numbers from measured calls (OC-08, OC-10a, the 2026-11-26 run) |
| S3 | Fitted parts → GLB (the scene-engine mesh layer), the six renders, the judge on it | A synthetic chair GLB passes `validateGlb` and the existing review renders |
| S4 | Test-stack ARKit capture screen: frames, depth maps, camera poses (behind a flag) | Unit tests of the JS side; the Swift side compiles |
| S5 | Server: depth + poses → metric point cloud → S1 fit; Claude chooses the template and the material per part | The owner's stored 2026-11-26 scan as a recorded input (no new shot) |
| S6 | Experiments D2–D6 within 8 to 12 USD | Numbers per experiment |
| Last | The owner's hand tests, in one list: tape measurements (D1), a scan with the new screen, other people trying it (D7) | — |

## 3. S1 contract

- **Coordinates:** glTF, metres, y up, the product on y = 0, centred in x and z. The front faces +z.
- **Templates:** `cantilever_chair` (two sled runners joined by a front bend, two uprights, a seat slab, a back slab),
  `four_leg_chair` (four legs, seat, back), `box_cabinet` (a box body, optional plinth, optional doors). Every part is a
  primitive the fitter can measure distance to exactly: an axis-aligned box, or a round tube along a polyline.
- **Parameters:** each template has a small set of numbers (overall width, depth, height, seat height, tube radius, slab
  thickness and so on) with bounds. The template computes its parts from them.
- **Fit:** minimise a robust point-to-part distance (Huber, δ = 1 cm) over the points, plus a penalty pulling the model's
  bounds to the declared size (weight set so a 1 % size miss costs about as much as a 1 cm point residual). Deterministic
  coordinate search with shrinking steps, no randomness, a bounded number of evaluations.
- **Unseen side:** points cover only what was seen. The template fills the rest; the report lists which template faces
  had fewer than a set share of points near them (`unseen`), and those carry the label.
- **Report:** fitted parameters; the fitted size against the declared one per axis; residual RMS on the points; unseen
  faces; the material per part with its source; evaluations used.
- **Materials:** one list entry per part from our material list (`@keyif/scene-engine` `MATERIAL_LOOKS` presets), chosen
  by a hint per part (Claude's in S5; given in the tests). Never a texture taken from a model.

## 4. Acceptance of S1 (synthetic)

- Full view, noise ±3 mm: size within 1 cm per axis, tube radius within 2 mm, residual RMS under 4 mm.
- Only a 90° front-left arc seen (back and right side unseen): the same size limits, helped by the declared size; the
  back and right faces are reported unseen.
- No points, declared size only: the template at the declared size, every face unseen.
- A wrong declared size (20 % too deep) with full points: the fit follows the points, and the report flags the declared
  size as disagreeing (more than 3 %).

## 5. Out of scope now

Silhouette fitting from photos (S5), Android depth, soft shapes (sofas), the GLB and the vendor UI (S3, later), any
change on the live server.
