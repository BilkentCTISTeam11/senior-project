/**
 * CV3-01a Part C guard: a configured module's size lives on the item, so a size read keyed by `productId` (or a
 * `geometricSize` of a product picked for an item) silently uses the template's default size. Every such read must go
 * through `itemDims` / `effectiveProduct` / `itemRootGeometry` (itemDims.ts). This test fails on any NEW product-keyed
 * lookup or `geometricSize` call in the engine, the web editor or the API. The allow-list below names each remaining
 * line by its text, with the reason it reads no item size. When it fails, route the new read through itemDims.ts, or,
 * for a non-size fact or a catalogue product with no item yet, add the line here with the reason.
 *
 * Recognised lookups: `x[<…productId…>]` (index access, optional chaining and `??` included), `.get(<…productId…>)`,
 * `.id === <…>.productId` and `productId === <…>.id`. A lookup that is directly the second argument of
 * `effectiveProduct(item, …)` is sized and exempt; any other lookup on the same line still counts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = join(__dirname, '../../..');
const ROOTS = ['packages/scene-engine/src', 'apps/web/src/editor', 'apps/api/src'];
const INDEX = /(?<=[\w$\])])\[[^\][]*\bproductId\b[^\][]*\]/g;
const KEYED = [INDEX, /\.get\([^()]*\bproductId\b[^()]*\)/g, /\.id === [\w.?!]*\bproductId\b/g, /\bproductId\b === [\w.?!]*\.id\b/g];
const GEOMETRIC = /\bgeometricSize\(/g;
/** The text before an index lookup that makes it the second argument of `effectiveProduct(`. */
const SIZED = /effectiveProduct\(\s*[^,()]+,\s*[\w$.?()]*$/;

/** [file, trimmed line, why it reads no item size, occurrences (default 1)]. */
const ALLOWED: [string, string, string, number?][] = [
  ["packages/scene-engine/src/cost.ts", "const p = products.get(item.productId);", "prices and vendors; a configured item takes its size from its config (CV3-01b §7)", 2],
  ["packages/scene-engine/src/cost.ts", "const template = templates?.get(item.productId);", "template line and module type (CV3-01b §7)"],
  ["packages/scene-engine/src/runs/layout.ts", "const entry = templates?.get(item.productId);", "run member module type and line (CV3-03 §5.2); its size comes from its config"],
  ["packages/scene-engine/src/runs/layout.ts", "const known = members.filter((m) => m.moduleType !== null && templates?.get(m.item.productId)?.lineCarcassKnown === true);", "line carcass known (CV3-03 m6)"],
  ["packages/scene-engine/src/runs/layout.ts", "const bottom = templates!.get(known[0]!.item.productId)!.lineCarcass.wallUnitBottom;", "line wall-unit bottom (CV3-03 I5)"],
  ["packages/scene-engine/src/runs/obstacles.ts", "const d = dims.get(item.productId);", "no-go item category and size (CV3-05a ADR-05a-3, R5)"],
  ["packages/scene-engine/src/runs/plan.ts", "const entry = catalog.get(productId)!;", "kitchen roles of a line (CV3-05a §4.1)"],
  ["packages/scene-engine/src/runs/plan.ts", "const panelT = opts.panelT ?? templates.get(l.members[0]!.item.productId)?.lineCarcass.panelT ?? 0.018;", "line panel thickness for end panels (CV3-05a M4)"],
  ["packages/scene-engine/src/runs/plan.ts", "return (item && ctx.dims?.get(item.productId)?.categorySlug) ?? '';", "no-go category for the planner summary (CV3-05a R5)"],
  ["packages/scene-engine/src/runs/structural.ts", "const moduleType = templates?.get(item.productId)?.moduleType ?? null;", "run member module type (CV3-03 §6.2)"],
  ["packages/scene-engine/src/runs/structural.ts", "const line = templates?.get(m.item.productId)?.lineId;", "run member line (RUN_LINE_MIXED)"],
  ["packages/scene-engine/src/runs/structural.ts", "code: 'RUN_LINE_MIXED', itemIds: members.filter((m) => templates?.get(m.item.productId)).map((m) => m.item.id),", "members with a known line (RUN_LINE_MIXED)"],
  ["packages/scene-engine/src/runs/structural.ts", "const entry = lines.size === 1 ? members.map((m) => templates?.get(m.item.productId)).find((e) => e?.lineCarcassKnown) : undefined;", "line plinth height and options (RUN_PLINTH_MISMATCH, RUN_PART_INVALID)"],
  ["packages/scene-engine/src/runs/parts.ts", "const first = l.members.map((m) => templates.get(m.item.productId)).find((e) => e !== undefined);", "run line options and carcass (CV3-04 §3 finishes)"],
  ["packages/scene-engine/src/runs/runCost.ts", "const lineId = l.members.map((m) => templates.get(m.item.productId)?.lineId).find((id): id is string => id !== undefined);", "run line (CV3-04 §7)"],
  ["packages/scene-engine/src/runs/runCost.ts", "return { guestId, categorySlug: (productId === undefined ? undefined : dims?.get(productId)?.categorySlug) ?? null };", "cutout guest category (CV3-04 §7 cost hook)"],
  ["packages/scene-engine/src/runs/parts.ts", "const entry = templates.get(m.item.productId);", "member template for the shared module plan (CV3-04 §4.2); its size comes from its config"],
  ["packages/scene-engine/src/customFurniture.ts", "const line = templates?.get(item.productId)?.lineId;", "stored run line (CV3-04b review mn-3)"],
  ["packages/scene-engine/src/customFurniture.ts", "const categoryId = products.get(item.productId)?.categoryId;", "slot guest category id (CV3-01b §6.4)"],
  ["packages/scene-engine/src/customFurniture.ts", "const slot = templates.get(host.productId)?.revisions.get(host.config!.templateRev)?.slots?.find((s) => s.key === item.slot!.key);", "host template slots (CV3-01b §6.4)"],
  ["packages/scene-engine/src/templateCatalog.ts", "const byRev = revisions.get(row.productId) ?? new Map<number, ConfigRevisionPayload>();", "template revisions (CV3-01b §6.1)"],
  ["packages/scene-engine/src/templateCatalog.ts", "const entry = templates.get(item.productId);", "template line, status and revisions (CV3-01b §6.3)"],
  ["packages/scene-engine/src/templateCatalog.ts", "const template = templates.get(item.productId);", "template current revision (CV3-01b §5)"],
  ["packages/scene-engine/src/cost.ts", "const p = products.get(ref.productId);", "prices and vendors; configured items are skipped"],
  ["packages/scene-engine/src/cost.ts", "const p = products.get(line.productId)!;", "prices and vendors; configured items are skipped", 2],
  ["packages/scene-engine/src/cost.ts", "const p = products.get(ref.material.productId);", "prices and vendors; configured items are skipped"],
  ["packages/scene-engine/src/geometricSize.ts", "export function geometricSize(product: ProductWithBounds): GeometricSize {", "definition"],
  ["packages/scene-engine/src/itemDims.ts", "const dims = catalogue.get(item.productId);", "the resolver itself"],
  ["packages/scene-engine/src/mountRules.ts", "return Math.max(0, Math.min(CEILING_EDGE_THICKNESS, geometricSize(subject).height - 0.002));", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/mountRules.ts", "if (rail) return Math.max(0, rail.height - geometricSize(product).height);", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/mountRules.ts", "geometricSize(product).height +", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/productDims.ts", "...geometricSize(source),", "catalogue mappers; items read them through itemDims / itemRootGeometry"],
  ["packages/scene-engine/src/productDims.ts", "...geometricSize({ width: source.width, depth: source.depth, height: source.height, asset: current }),", "catalogue mappers; items read them through itemDims / itemRootGeometry"],
  ["packages/scene-engine/src/recessPlacement.ts", "const override = overrides?.get(dims.productId);", "withRootGeometry; items reach it through itemRootGeometry"],
  ["apps/web/src/editor/FloorPlanView.tsx", "? products[scene.items.find((i) => i.id === selectedId)?.productId ?? '']", "selected item name"],
  ["apps/web/src/editor/FloorPlanView.tsx", "const size = geometricSize(p);", "effective product"],
  ["apps/web/src/editor/SurfacePlacementUI.tsx", "return host ? s.products[host.productId]?.name : '';", "host name"],
  ["apps/web/src/editor/buildPlacedItem.ts", "const size = geometricSize(product);", "a new placement from a catalogue product (no item yet)"],
  ["apps/web/src/editor/capturedAccessibility.tsx", "return item ? s.products[item.productId]?.name : undefined;", "item name"],
  ["apps/web/src/editor/editor.store.ts", "const hung = curtainOnRail(rail, wall, along, geometricSize(product).height);", "curtain: effective product (hangCurtains, moveItem)"],
  ["apps/web/src/editor/editor.store.ts", "const size = geometricSize(product);", "effective product (settle, mount, move, height) or a catalogue product for a new placement (add, bundle, replace)", 7],
  ["apps/web/src/editor/editor.store.ts", "? (geometricSize(hostProduct).depth + geometricSize(product).depth) / 2 + WALL_RELEASE_STEP", "effective products (standOnFloor)", 2],
  ["apps/web/src/editor/editor.store.ts", "geometricSize(product),", "wall guard: a catalogue product (new placement or swap target) or an effective one (setItemAnchor)", 3],
  ["apps/web/src/editor/editor.store.ts", "if (product.id === item.productId || !current.familyId || current.familyId !== product.familyId)", "family swap identity"],
  ["apps/web/src/editor/editor.store.ts", "if (!hd || !hostEligible(host, products[host.productId], guest, gd)) return [];", "host capability (carriesItems / acceptsRecessed)"],
  ["apps/web/src/editor/editor.store.ts", "return scene.items.some((host) => index.get(host.id) === host && hostEligible(host, products[host.productId], guest, guestDims))", "host capability (carriesItems / acceptsRecessed)"],
  ["apps/web/src/editor/editor.store.ts", "if (!hostEligible(host, bundleProducts[host.productId], guest, guestDims)) continue;", "host capability (carriesItems / acceptsRecessed)"],
  ["apps/web/src/editor/editor.store.ts", "const current = freshCurrent ?? (item ? products[item.productId] : undefined);", "family swap identity"],
  ["apps/web/src/editor/editor.store.ts", "const hung = curtainOnRail(rail, curtainWall, along, geometricSize(product).height);", "curtain: effective product (hangCurtains, moveItem)"],
  ["apps/web/src/editor/editor.store.ts", "return Boolean(item && state.products[item.productId]?.fixtureType !== 'NONE');", "fixture type"],
  ["apps/web/src/editor/editor.store.ts", "const fixtureType = products[item.productId]?.fixtureType;", "fixture type"],
  ["apps/web/src/editor/KitchenPlanPicker.tsx", "const category = dims.get(item.productId)?.categorySlug;", "no-go category for the wall picker (CV3-05a R5); the size is itemDims"],
  ["apps/web/src/editor/KitchenPlanPicker.tsx", "return [{ id: item.id, corners, name: products[item.productId]?.name ?? category, x: item.position.x, z: item.position.z }];", "product name label"],
  ["apps/web/src/editor/KitchenMemberToolbar.tsx", "const type = templates.get(item.productId)?.moduleType ?? null;", "module type (corner modules do not swap, CV3-05a m10)"],
  ["apps/web/src/editor/KitchenModuleSheet.tsx", "<Sheet title={products[item.productId]?.name ?? t('editor.kitchen.module.title')} onClose={close} testId=\"kitchen-module-sheet\" stacked>", "product name as the sheet title"],
  ["apps/web/src/editor/KitchenModuleSheet.tsx", "const entry = item ? templates.get(item.productId) : undefined;", "template revision, ranges and options of the member (its size is its config)"],
  ["apps/web/src/editor/KitchenPalette.tsx", "aria-pressed={insert?.productId === item.id}", "palette choice state (no item size)"],
  ["apps/web/src/editor/KitchenPalette.tsx", "const entry = s.templates.get(productId);", "the template's module type for the run kind (CV3-05a §6.2)"],
  ["apps/web/src/editor/KitchenPalette.tsx", "insert?.productId === item.id ? 'border-emerald-500 bg-emerald-50' : 'border-ink-200 bg-white hover:bg-ink-100',", "palette choice state (no item size)"],
  ["apps/web/src/editor/kitchenTargets.ts", "const entry = templates.get(productId);", "the template of a module not placed yet (its ranges)"],
  ["apps/web/src/editor/three/KitchenTargetChips.tsx", "() => (insert && room && scene && !dragging ? insertTargets(room, scene, templates, dimsOf(products), insert.productId, products[insert.productId]?.width, memory) : []),", "a catalogue template's default width for a module not placed yet"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(i.productId);", "template current revision of a narrowed filler (CV3-05a setCorner); its size is the plan's"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(item.productId);", "template current revision and finish kinds (CV3-05a §5.2 config and look)", 2],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(m.productId);", "planned member's template (module type for buildRunMember)"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(productId);", "template role entry for insert/change type (CV3-05a §5.2)"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(role!.productId);", "corner role template (CV3-05a setCorner)"],
  ["apps/web/src/editor/kitchen.store.ts", "const product = e.s.products[role!.productId] ?? { id: role!.productId };", "asset version of a corner module; its size is its config"],
  ["apps/web/src/editor/kitchen.store.ts", "const item = buildRunMember(e.room, run, e.s.products[productId] ?? { id: productId }, role.entry, made.config, round4(at), id);", "asset version of a new member; its size is its config"],
  ["apps/web/src/editor/kitchen.store.ts", "const line = membersOfRun(scene, run.id).map((i) => e.templates.get(i.productId)).find((x) => x?.lineCarcassKnown);", "line plinth height and toe recess (CV3-05a setRunParts)"],
  ["apps/web/src/editor/kitchen.store.ts", "const product = e.s.products[productId];", "asset version of the new template (CV3-05a changeModuleTemplate)"],
  ["apps/web/src/editor/kitchen.store.ts", "const w = width ?? e.s.products[productId]?.width ?? role.payload.params.width.min;", "a catalogue template's default width for a new module (no item yet)"],
  ["apps/web/src/editor/kitchen.store.ts", "items.push(buildRunMember(e.room, run, e.s.products[m.productId] ?? { id: m.productId }, entry, m.config, m.runOffset, m.id));", "asset version of a planned member; its size is its config"],
  ["apps/web/src/editor/openings.ts", "const product = finish?.productId ? products[finish.productId] : undefined;", "door/window finish product, not a placed item"],
  ["apps/web/src/editor/sheets/CostSheet.tsx", "const p = products[l.productId];", "cost line product"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "if (member.productId === product.id) return undefined;", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "geometricSize(member),", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "const current = fresh.find((p) => p.id === item.productId);", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "const candidate = fresh.find((p) => p.id === member.productId);", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "(i) => products[i.productId]?.fixtureType && products[i.productId]!.fixtureType !== 'NONE',", "fixture type and name", 2],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "const product = products[fixture.productId]!;", "fixture type and name"],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "<span>{products[f.productId]!.name}</span>", "fixture type and name"],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "const product = useEditorStore((s) => (item ? s.products[item.productId] : undefined));", "fixture type and name"],
  ["apps/web/src/editor/sheets/SurfaceCatalog.tsx", "const selected = current.productId === product.id;", "selected surface product"],
  ["apps/web/src/editor/surfaceProducts.ts", "const candidate = ref.productId ? products[ref.productId] : undefined;", "surface material product, not a placed item"],
  ["apps/web/src/editor/three/MeasurementOverlay.tsx", "const { width: w, depth: d, height: h } = geometricSize(product);", "effective product (from PlacedItemMesh / itemOutline)"],
  ["apps/web/src/editor/three/MeasurementOverlay.tsx", "const size = geometricSize(product);", "effective product (from PlacedItemMesh / itemOutline)"],
  ["apps/web/src/editor/three/MountSwitch.tsx", "const size = geometricSize(product);", "effective product from the selection toolbar"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "() => (lit && modelHasGlow === false && CEILING_PROXY_TYPES.has(fixtureType as FixtureType) ? fixtureProxyShape(geometricSize(props.product)) : null),", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9; SurfacePicker / the toolbar pass one in)"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "const size = geometricSize(product);", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9; SurfacePicker / the toolbar pass one in)", 7],
  ["apps/web/src/editor/three/Viewport.tsx", "const product = products[item.productId];", "the store product for PlacedItemMesh, which applies effectiveProduct itself (CV3-02 §9 memo); fixtureProps reads only fixture facts"],
  ["apps/web/src/editor/three/ConfiguredItemMesh.tsx", "const entry = useEditorStore((s) => s.templates.get(item.productId));", "template catalogue entry (revisions, line options, carcass); the size comes from the config (CV3-02 §9)"],
  ["apps/web/src/editor/three/SurfacePicker.tsx", "const raw = useEditorStore((s) => pick && s.products[pick.guest.productId]);", "raw store selection, sized with effectiveProduct on the next line"],
  ["apps/web/src/editor/three/fixtureLights.ts", "...geometricSize(product),", "catalogue map; resolveFixtureLights reads it through itemDims"],
  ["apps/api/src/admin/admin-model-requests.controller.ts", "rows.map((r) => ({ ...r, deliveredAsset: r.deliveredAssetId ? (byId.get(`${r.deliveredAssetId}:${r.productId}`) ?? null) : null })),", "delivered asset lookup"],
  ["apps/api/src/config-lines/config-lines.service.ts", "const key = `${templates.get(productId)!.lineId}:${kind}`;", "template line of a shared config (CV3-01b-2 review S4)"],
  ["apps/api/src/messaging/messaging.service.ts", "currency: (lines[0] ? priced.get(lines[0].productId)?.currency : undefined) ?? cost.currency,", "currency"],
  ["apps/api/src/messaging/vendor-inbox.service.ts", "(ownLines[0] ? byProduct.get(ownLines[0].productId)?.currency : undefined) ?? snapshot?.currency;", "currency and product name"],
  ["apps/api/src/messaging/vendor-inbox.service.ts", "const product = byProduct.get(l.productId);", "currency and product name"],
  ["apps/api/src/reviews/vendor-reviews.service.ts", "const entry = byProduct.get(r.productId) ?? { id: r.product.id, name: r.product.name, ratings: [] };", "review grouping", 2],
  ["apps/api/src/rooms/designs.service.ts", "const p = surfaceRows.find((p) => p.id === ref.material.productId);", "surface / door-window product validation"],
  ["apps/api/src/rooms/designs.service.ts", "const p = openingRows.find((row) => row.id === ref.productId);", "surface / door-window product validation"],
  ["apps/api/src/vendor/vendor-analytics.controller.ts", "if (query.productId && !products.some((p) => p.id === query.productId)) {", "analytics grouping"],
  ["apps/api/src/vendor/vendor-analytics.controller.ts", "const entry = perProduct.get(row.productId) ?? { id: row.productId, name: names.get(row.productId) ?? '', views: 0, favourites: 0, placements: 0, inquiries: 0 };", "analytics grouping", 2],
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') &&
      entry.name !== 'recessTestKit.ts' && !entry.name.endsWith('.testkit.ts')
      ? [path]
      : [];
  });
}

function found(): string[] {
  const hits: string[] = [];
  for (const root of ROOTS)
    for (const path of sources(join(REPO, root))) {
      const file = relative(REPO, path).split('\\').join('/');
      for (const raw of readFileSync(path, 'utf8').split('\n')) {
        const line = raw.trim();
        for (const pattern of KEYED)
          for (const match of raw.matchAll(pattern))
            if (pattern !== INDEX || !SIZED.test(raw.slice(0, match.index))) hits.push(`${file} | ${line}`);
        for (const _ of raw.matchAll(GEOMETRIC)) hits.push(`${file} | ${line}`);
      }
    }
  return hits.sort();
}

describe('CV3-01a item size guard', () => {
  it('has no product-keyed lookup or geometricSize call outside the reviewed lines', () => {
    const allowed = ALLOWED.flatMap(([file, line, , n = 1]) => Array.from({ length: n }, () => `${file} | ${line}`)).sort();
    expect(found()).toEqual(allowed);
  });

  it('recognises the lookup forms and exempts only the effectiveProduct argument', () => {
    const hits = (line: string) =>
      KEYED.flatMap((pattern) => [...line.matchAll(pattern)].filter((m) => pattern !== INDEX || !SIZED.test(line.slice(0, m.index))))
        .length;
    expect(hits("products[x?.productId ?? '']")).toBe(1);
    expect(hits('products[productId]')).toBe(1);
    expect(hits('dims.get(guest.productId)')).toBe(1);
    expect(hits('list.find((p) => p.id === item.productId)')).toBe(1);
    expect(hits('effectiveProduct(item, products[item.productId])')).toBe(0);
    expect(hits('effectiveProduct(host, useEditorStore.getState().products[host.productId])')).toBe(0);
    expect(hits('effectiveProduct(item, products[item.productId]) ?? products[other.productId]')).toBe(1);
    expect(hits('fetchProductsBatch([item.productId])')).toBe(0); // an array literal, not a lookup
  });
});
