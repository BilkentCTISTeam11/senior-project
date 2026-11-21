# M9 N9: generic fallback quality (measurement + spec rev 1, 2026-11-21)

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

**N9a picker (scene-engine, small).** For an axis where the template range is a point (`min === max`), skip the range
gate and rely on the ratio gate. Widen the ratio gate to `[0.5, 2.0]` per axis and add a total cap
`Σ |ln r| ≤ 1.2` over the non-thin axes. Axes with a real range (`min < max`, vendor/team templates) keep today's range
gate unchanged. Ranking unchanged (tier, then distortion, then code). Same behaviour in the editor and the matcher
(shared function), so GENERIC proposals and editor proxies stay consistent.
Tests: point-range template accepts 2.0× / 0.5× and rejects 2.01× / Σ > 1.2; ranged template keeps the ±25 % boundary
test (`proxyPicker.test.ts:98-113`); thin-axis rule unchanged; existing ranking tests pass.

**N9b templates for missing keys (catalogue window).** Request CC0 (Kenney or own Blender) proxies for TV (WALL and
FLOOR), dishwasher, hob (SURFACE), shoe cabinet, lounge chair, kitchen sink, bar table; and a decision for bare
`tables` (ancestor-only key: map to `tables.coffee` by height < 60 cm else `tables.dining`, or keep box). Licence
recorded in `seed/assets/LICENSES.md`.

**N9c demo data (owner).** Load the seed templates into the demo DB so the test round shows them. This writes
`keyif_m9` and the demo bucket, so it is the owner's command (dry run first):
`pnpm --filter @keyif/api proxy-meshes:import --admin <demo admin e-mail> --dry-run`, then without `--dry-run`
(cwd `renoda-demo5`; add `--ensure-bucket` only if the bucket policy may be replaced).

## 4. Out of scope

Kitchen cabinets (N7), photo/vector matching (N6), generated models (parked), live import (deploy decision).

## 5. Risks

- A wider stretch makes some proxies look odd (a chair stretched to 128 cm). The Σ cap keeps two-axis extremes out; the
  owner's screenshots in the test round decide whether to tighten to 0.6–1.67.
- The matcher GENERIC count rises; GENERIC rows say "Uygun ürün yok: genel model", which is correct.
