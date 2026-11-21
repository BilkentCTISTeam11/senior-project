# M9 N9: generic fallback quality (measurement + spec rev 2, 2026-11-21)

Goal: a scanned object with no catalogue product shows a stretched category model (proxy template) instead of a grey
box, as long as the stretch still looks like the category. Plan: `M9-NEXT-plan-2026-11-21.md` N9; measure of done 2
(≥ 80 % product or exact-size category model).

## 1. How the fallback works today (verified)

- Templates: `ProxyMeshTemplate` rows with `status = ACTIVE`, served by `GET /api/v1/proxy-meshes`
  (`apps/api/src/catalog/proxy-meshes.controller.ts:34-46`).
- One picker for both sides: `pickProxyTemplate` (`packages/scene-engine/src/proxyPicker.ts:38`), used by the editor
  (`apps/web/src/editor/three/CapturedObjectsMesh.tsx:85`) and by the matcher GENERIC tier
  (`apps/worker/src/room-match/proposal.ts:175,191`).
- Gates: key/ancestor/category tier, anchor, **range gate** (each axis within `[0.75·min, 1.25·max]` of the template's cm
  range) and **ratio gate** (scan size / template bounds within `[0.6, 1.67]` per axis; thin axes < 5 cm skipped).
- Render: the GLB is stretched non-uniformly to the exact scanned size (`fitCapturedProxy`,
  `capturedProxyModel.ts:109-127`). So the gates only decide how distorted the model may look.
- Seed: 34 Kenney CC0 templates in `seed/proxy-meshes/manifest.json` (M8-13). **Every one has a point range
  (min = max on every axis)**, so the range gate is ±25 % of one size and is the binding gate.

## 2. Measurement (local demo `keyif_m9`, SELECT only; picker run offline on the stored captured objects)

- `proxy_mesh_templates` in `keyif_m9` is **empty** and `GET /api/v1/proxy-meshes` on the demo returns `[]`. Today the
  demo shows boxes for every object without a product. Live state not checked (the public URL redirects through
  Cloudflare).
- With the 34 seed templates loaded, kitchen cabinet keys (`kitchen.*_cabinet`, N7) excluded:

| rule | real scans (85 objects) | demo home rooms (58) |
|---|---|---|
| today (range ±25 %, ratio 0.6–1.67) | 19 (22 %) | 8 (14 %) |
| ratio 0.6–1.67 only | 61 (72 %) | 33 (57 %) |
| **ratio 0.5–2.0 and Σ\|ln r\| ≤ 1.2** | **66 (78 %)** | **40 (69 %)** |
| ratio 0.4–2.5 | 72 (85 %) | 42 (72 %) |

  The offline run reproduces the current picker exactly (19 = 19 on real scans).
- Keys with no template at all (11 real / 11 home objects): `electronics.television`, `appliances.dishwasher`,
  `appliances.hob`, `entrance.shoe_cabinet`, `seating.lounge_chair`, `kitchen.sink`, `tables.bar`, bare `tables`.
- Still out at the proposed rule: kitchen-run-sized `storage.cabinet` (216×64×97, 92×48×251, 36×61×119), a 132×98 and a
  48×42 coffee table, a 133 cm wide washing machine, a 84×89 "corner sofa" fragment. These look wrong stretched; a box
  is the honest answer.

## 3. Changes

**N9a picker (scene-engine, small; rev 2 after architect review "ready with changes").**
- A template is *point-range* when every axis has `|max − min| ≤ 0.5 cm` (rounding noise in stored rows). Only those
  get the new rule; ranged and mixed templates (any axis with a real range) are bit-for-bit on the M8-13 rule
  (range ±25 %, ratio 0.6–1.67, no total cap).
- Point-range rule: skip the range gate on non-thin axes; ratio per axis `[0.5, 2.0]` inclusive; `Σ |ln r| ≤ 1.2`
  (+1e-9) over the non-thin axes. Thin axes (scan or bound < 5 cm: rug height, mirror depth) keep the range gate.
- Non-finite or ≤ 0 scan sizes return no template before any gate; non-finite or ≤ 0 bounds reject the template.
- Anchor gate, tiers and ranking (tier, distortion, code) unchanged. Same function in editor and matcher; in the matcher
  it only decides GENERIC vs KEEP (`proposal.ts:186-191`), after the product branches, so CHOOSE/AUTO cannot change.
- Tests: `proxyPicker.test.ts` "point-range templates (M9 N9)" (0.5/2.0 inclusive, 2.01/0.49 out, Σ boundary, 0.5 cm
  epsilon, mixed and ranged unchanged incl. a Σ ≈ 1.53 ranged case, thin rug/mirror, WALL TV at 2× and anchor
  mismatch, NaN/∞/0/negative); the M8-13 boundary test now uses a ranged depth axis;
  `apps/worker/src/room-match/proposal-generic.test.ts` (sofa KEEP → GENERIC, chair tier unchanged).
- Verified after the change (offline, same data): real scans 66/85 (78 %), demo home rooms 40/58 (69 %). The
  measurement script stays in the scratchpad (one-off; `tools/m9-replay` is not shipped).

**N9b templates for missing keys (catalogue window).** Request CC0 (Kenney or own Blender) proxies for TV (WALL and
FLOOR), dishwasher, hob (SURFACE), shoe cabinet, lounge chair, kitchen sink, bar table; and a decision for bare
`tables` (ancestor-only key: map to `tables.coffee` by height < 60 cm else `tables.dining`, or keep box). Licence
recorded in `seed/assets/LICENSES.md`.

**N9c demo data (owner; done 2026-11-21: 34 created, API serves 34, GLB 200).** Load the seed templates into the demo DB so the test round shows them. This writes
`keyif_m9` and the demo bucket, so it is the owner's command (dry run first):
`pnpm --filter @keyif/api proxy-meshes:import --admin <demo admin e-mail> --dry-run`, then without `--dry-run`
(cwd `renoda-demo5`; add `--ensure-bucket` only if the bucket policy may be replaced).

## 4. Out of scope

Kitchen cabinets (N7), photo/vector matching (N6), generated models (parked), live import (deploy decision).

## 5. Risks

- A wider stretch makes some proxies look odd (a chair stretched to 128 cm). The Σ cap keeps two-axis extremes out; the
  owner's screenshots in the test round decide whether to tighten to 0.6–1.67.
- The matcher GENERIC count rises; GENERIC rows say "Uygun ürün yok: genel model", which is correct.
