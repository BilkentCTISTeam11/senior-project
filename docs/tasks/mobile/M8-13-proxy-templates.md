# M8-13 — Proxy meshes for scanned items

Status: open (architect-reviewed; owner decisions 2026-10-13). Branch `feature/mobile-m8`, worktree
`~/projects/keyif-mobile-m8`.

**Read first:**
- [M8-00-plan.md](M8-00-plan.md): decision 3 (scanned contents are represented **by appearance**, not as catalogue
  products) and plan item 9 (the "wrapper": type + attribute selects a `ProxyMeshTemplate` (A23), scaled to the box;
  fallback to a box; seed starter templates from the team's models);
- [M8-12-captured-edits.md](M8-12-captured-edits.md) and its verification (effective objects, the facing open
  question);
- [M8-20-capture-categories.md](M8-20-capture-categories.md) (`catalogCategoryForCaptureKey`).

**Rules:**
- no new runtime dependencies;
- API e2e only through a guarded `/tmp` wrapper on `keyif_mobile_e2e` + Redis db 5; never the dev DB; no seed;
  migrations may be applied to `keyif_mobile_e2e` only; write the migration file only for the owner;
- never start servers; no browser e2e; `/tmp/keyif-m8-13-*` paths;
- do not upload anything to the shared bucket; the asset import is a script the owner runs;
- no `.expo` symlink or `.gitignore` edits; do not edit `M8-qa-status.md`; do not commit.

## Owner decisions (2026-10-13, via the orchestrator)
1. A public read of **ACTIVE** `ProxyMeshTemplate`s.
2. Pick by kind + subtype + size, scale to the box, else a box.
3. Start with **Kenney CC0** models plus the team's models.

## Today (verified)
- **Model:** `ProxyMeshTemplate` (`schema.prisma`): `code`, `name`, `categoryId?`, `glbKey`, measured bounds (m),
  intended size ranges (cm, min/max per axis), `anchorType`, `fixtureType`, `status` (ACTIVE/INVALID/ARCHIVED),
  `checks`.
- **Admin only:** `admin-proxy-meshes.controller.ts` lists, uploads (GLB ≤ 10 MB, checks decide ACTIVE/INVALID),
  edits and presigns a link. No public endpoint; nothing in the editor reads templates.
- **Editor:** `CapturedObjectsMesh.tsx` draws effective captured objects as translucent boxes (M8-12), coloured by the
  effective `colorHex`. Placed items load GLBs in `PlacedItemMesh.tsx` with a proxy fallback (FR-DSN-14).
- **Mapping:** `catalogCategoryForCaptureKey` (M8-20) gives a category slug for a capture key.
- **Mobile** has no native 3D editor (WebView), so no mobile change.

## Design

### 1. Subtype on the template (migration)
Add `captureKeys String[] @default([]) @map("capture_keys")` to `ProxyMeshTemplate`: the capture keys this template
is drawn for (e.g. `["seating.corner_sofa"]`). Empty means "any key in the category". Admin create/edit accepts it
(each must be a live registry key). Migration `2026101320xxxx_proxy_capture_keys`: additive column only.

### 2. Public read
`GET /api/v1/proxy-meshes` (authenticated users, like the catalogue): every ACTIVE template as
`{ id, code, categorySlug, captureKeys, anchorType, fixtureType, bounds{w,d,h}, ranges{…cm}, glbUrl }`. `glbUrl` uses the
same public asset URL scheme as product GLBs (not a presigned admin link). Cached by the client for the editor
session (React Query, long stale time). OpenAPI + api-client regenerated.

### 3. Picker (`@keyif/scene-engine`, pure)
`pickProxyTemplate(object, templates, categoryAncestors)`:
1. Candidates: same `anchorType` as `effectiveAnchor(object)`.
2. Score tiers, best first: (a) `captureKeys` contains the object's key; (b) template category = the object's mapped
   slug; (c) template category is an ancestor of that slug (from the public category tree).
3. Within a tier, the object's size (cm) must fall inside the template's ranges with a 25 % tolerance; prefer the
   smallest aspect-ratio distortion `Σ |log(objectAxis / boundsAxis)|`.
4. Ties by `code` (deterministic). No candidate → undefined (box).
Structure, opening and surface roles never get a proxy (boxes stay).

### 4. Rendering (web editor)
- `CapturedObjectsMesh` renders the picked GLB scaled **non-uniformly** to the object's width/depth/height (bounds →
  box), bottom on the object's y, rotated by `rotationY`; the GLB front is +Z (same convention as products; see the
  M8-12 facing question). Box fallback while loading, on error, or with no template.
- Material: the effective `colorHex` tints the mesh (multiply on the base colour, opacity 1); without a colour the
  template's own materials. Selected outline and picking rules from M8-12 stay (the GLB group carries the captured
  marker so items still win clicks).
- Performance: load each template GLB once (cache by id); instance per object; a cap of 150 objects (the schema
  max).

### 5. Starter assets
- **Kenney "Furniture Kit" (CC0)**, a curated subset for the most common scanned kinds: sofa, corner sofa, armchair,
  chair, stool, dining/coffee/side table, bed, nightstand, wardrobe, cabinet/shelf/bookcase, TV unit, desk, office
  chair, fridge, oven/cooker, washing machine, dishwasher, toilet, basin/vanity, bathtub, shower, lamp, plant, rug.
  Target ≤ 40 GLBs, ≤ 300 KB each.
- Process (by Codex, network access approved per command): download the official kit, keep its licence file, convert
  to GLB with Blender (installed) or the existing worker GLB tools: metres, origin bottom-centre, front +Z, no
  textures above 512 px. Commit them under `seed/proxy-meshes/` with `manifest.json` (code, name, category slug,
  captureKeys, anchor, ranges) and `LICENSE-kenney.txt`.
- **Import script** `pnpm --filter @keyif/api proxy-meshes:import`: reads the manifest, runs the same checks as the
  admin upload, uploads each GLB to the bucket and inserts the template **only if its `code` does not exist**
  (create-only, never overwrites an admin edit). The owner runs it on dev; it is not part of the seed. It prints what
  it did.
- Team models: the team adds them through the admin page (with `captureKeys`); no code needed.

## Tests
- scene-engine: picker tiers, anchor filter, size tolerance, distortion ranking, determinism, structures get none.
- API: unit test for the manifest (every slug and key exists, ranges ordered); e2e (isolated) for the public list
  (ACTIVE only, fields, no `glbKey`) and admin `captureKeys` validation; the import script's create-only logic with a
  stubbed storage client.
- Web: proxy chosen and scaled to the box; tint; fallback box while loading and on error; picking priority unchanged.

## Verify
Builds; scene-engine tests; web typecheck, lint, unit; API lint, typecheck, isolated e2e (apply the new migration to
`keyif_mobile_e2e` only), `api-client check`; mobile typecheck/jest (shared packages). Write
`docs/tasks/mobile/M8-13-verification.md` with the owner's dev steps (apply the migration, run the import script,
check the editor) and browser/phone checks (a scanned sofa, fridge and bed look like their kind, scaled to the scan,
facing the room).

## Architect review (must follow; overrides anything above)
1. **Corrections to "Today".**
   - Proxy GLBs are stored under `proxy-meshes/` with `private, max-age=0` (`admin-proxy-meshes.controller.ts` ≈ 187–188,
     276–277); the dev bucket policy makes only `products/*` public (`apps/api/prisma/seed/catalog.ts` ≈ 174–190), so
     `publicUrlFor(glbKey)` (`storage.service.ts` ≈ 79–81) returns 403 for proxies in dev. Prod's R2 public domain
     serves the whole bucket (`docs/ops/deploy.md` ≈ 21).
   - `capturedObjects` has no 150 cap (`scene-schema/src/index.ts` ≈ 182): drop that sentence.
   - 16 Kenney Furniture Kit GLBs are already converted (baked scale, no node transforms, 5–24 KB) with a licence
     register `seed/assets/LICENSES.md`. §5 builds on that register; no separate `LICENSE-kenney.txt`.
2. **Keep the `captureKeys` migration** (categories are too coarse: sofa/corner sofa/sofa bed → `kanepe`, coffee/side
   → `sehpa`, oven/range → `firin`). Store **canonical** keys only (`resolveCaptureKey`; reject `unknown`, deprecated
   keys and `structure`/`opening`/`surface` roles). Admin create is multipart: accept a JSON or comma-separated string.
   Add the field to `AdminProxyMeshesPage.tsx`.
3. **Public endpoint:** `@Public()` like `categories`/`products` (the M6 vendor/admin read-only editors must work); no
   pagination, ordered by `code`; never return `glbKey`, `checks`, `createdById`, `fileSize`; return `categorySlug`
   (null without a category). `glbUrl = publicUrlFor(glbKey)` (no presigned URLs). For dev, the import script and
   `ensureBucket` add `proxy-meshes/*` to the public-read policy; admin create/replace uploads switch to
   `public, max-age=31536000, immutable` (replace always writes a new key, ≈ 276). Client query `staleTime: Infinity`
   (like `editor.api.ts` ≈ 86).
4. **Picker** `packages/scene-engine/src/proxyPicker.ts`, pure, exported from the index:
   - input: `CapturedObject` (m) and templates (cm ranges, m bounds); convert ×100 in one place;
   - no `categoryAncestors` parameter and no public tree (it hides HIDDEN subtrees; slugs are a soft contract);
   - tiers: (a) canonical key (`toCaptureKey(category, undefined, rawCategory)`) in `captureKeys`; (a′) one of its
     `captureKeyAncestors` in `captureKeys`; (b) `catalogCategoryForCaptureKey(key)` = template slug with empty
     `captureKeys`; (c) an ancestor key's slug = template slug with empty `captureKeys`; an empty tier falls through;
   - anchor must equal `effectiveAnchor(object)`; size: every axis in `[min·0.75, max·1.25]` cm; rank by
     Σ|log(obj/bounds)|, then `code`; **any single axis ratio outside [0.6, 1.67] → no proxy** (box);
   - `unknown`, `structure`, `opening`, `surface` → undefined; fixtures (toilet, radiator) allowed.
5. **Rendering:** fit by measured `Box3` per template (computed once): scale the box to the effective w/h/d, bottom-
   centre at `capturedObjectBox` (`capturedObjects.ts` ≈ 34–43), then `rotationY`. WALL templates are not z-centred
   (`glb-inspect.ts` ≈ 118), so `Box3` fitting is required.
6. **Picking stays box-based** (`capturedPicking.ts` ≈ 22 requires a `captured-object-` name at `intersections[0]`):
   keep the named box as the only ray target, invisible via `colorWrite={false}` + `depthWrite={false}` (not
   `visible={false}`); `raycast={() => null}` on **every** GLB node; keep `Edges` on the box.
7. **Tint:** reuse the clone-and-tint pattern (`PlacedItemMesh.tsx` ≈ 461–500), copying `colorHex` onto materials (no
   multiply). Tint only materials named `Tint` (the conversion renames the fabric material); if none, tint all. No
   `colorHex` → the template's own materials. Cache cloned materials per (template id, colour); clone the scene per
   object, share geometry; no `InstancedMesh`.
8. **Fallback:** extract `ModelErrorBoundary` (`PlacedItemMesh.tsx` ≈ 429) to a shared file; `Suspense` with today's
   box; the box also when no templates, the query errors, or nothing is picked.
9. **Facing:** one helper maps captured yaw → GLB front, shared with M8-12 replace, so a later correction fixes both;
   no guessed offset; owner steps check sofa, fridge and bed facing.
10. **Assets:** reuse the existing converted seed models where they fit. New ones come from a committed `tsx` script
    that takes the kit path as an argument (no Blender), using `@gltf-transform/core` (already an API dependency) and
    baking per-axis scale into vertices (`inspectGlb` ignores node transforms, `glb-inspect.ts` ≈ 1–5). Record source
    file and scale in `seed/assets/LICENSES.md` in its table format. Caps: ≤ 100 KB per GLB, ≤ 2 MB total, ≤ 5k
    triangles each. The downloaded zip is untrusted: its own directory, nothing executed from it.
11. **Import script:** import `inspectGlb`, `proxyChecks`, `allPassed` from `apps/api/src/admin/glb-inspect.ts`;
    validate the manifest with the DTO rules (≈ 32–63, `assertRanges` ≈ 94–98) and the canonical-key rule; require
    `--admin <email>` for `createdById` and write an audit row `proxy_mesh.import`; create-only by `code`; checks
    before upload; upload then insert, on P2002 delete the object (mirror ≈ 214–218); `--dry-run`; refuse when
    `NODE_ENV=production` unless `--yes`; print created / skipped / invalid.
12. **Scope cuts:** no 2D plan change, no mobile code, no template thumbnails, no per-design template override, no
    admin usage count for scans.
13. **Tests to add:** picker alias/deprecated keys, ancestor tier, null category, distortion cap, WALL anchor; API
    e2e: endpoint without a token, INVALID/ARCHIVED excluded, `glbUrl` uses `ASSET_PUBLIC_URL`, multipart
    `captureKeys` parsing, rejects `structure.*` and `unknown`; web: GLB subtree never at `intersections[0]`, `Box3`
    fit for an off-centre WALL template, tint only on `Tint`; unit: `ensureBucket` includes `proxy-meshes/*`.

## Owner decisions after the review (2026-10-13; override anything above)
1. **Look:** proxies are **opaque and slightly desaturated** (mix the tint/base colour 20 % towards grey) and cast no
   shadow, so they read as "your item", not a catalogue product. The box fallback stays translucent.
2. Sharing a model with a seeded catalogue product is fine.
3. Template edits/archives may change how existing designs look on the next load (no per-design pinning).
4. The owner runs the import script on dev and prod (prod only with `--yes`).
5. Downloading the official Kenney Furniture Kit (CC0) is allowed, one network-approved command, into its own
   directory under `/tmp/keyif-m8-13-kenney/`; prefer the 16 existing converted models first and add only what the
   list in §5 still lacks.
