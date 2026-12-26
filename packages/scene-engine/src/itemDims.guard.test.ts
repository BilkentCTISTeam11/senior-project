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
  // CV3-05a5/05a6 (main merge 2026-11-16): the palette became KitchenModulePicker + KitchenTargetList, the look code moved from kitchen.store to kitchenLook.
  ["apps/web/src/editor/KitchenModulePicker.tsx", "const lineId = replacing ? (member ? (templates.get(member.productId)?.lineId ?? null) : null) : catalogLineId;", "the replaced member's line (picker filter; no item size)"],
  // CV3-09h: the storage tool reads a member's template (module type, revisions, line carcass), never an item size (the size is its config's).
  ["apps/web/src/editor/KitchenModulePicker.tsx", "const memberType = member ? templates.get(member.productId)?.moduleType : undefined;", "the replaced member's module type: which line's cards the picker lists (no item size)"],
  ["apps/web/src/editor/storage.ts", "const entry = templates.get(i.productId);", "a member's template for the ceiling-fit check (the size read is its config)"],
  ["apps/web/src/editor/storage.ts", "const entry = templates.get(productId);", "a planned member's template for the creation preset (CV3-09m 09m1); no item size"],
  ["apps/web/src/editor/storage.ts", "const entry = templates.get(m.productId);", "a planned member's template for the creation preset and its cards (CV3-09m 09m1); no item size", 2],
  ["apps/web/src/editor/storage.ts", "const entry = templates.get(item.productId)!;", "a member's template for the run's declared choices (no item size)"],
  ["apps/web/src/editor/storage.ts", "const entry = templates.get(item.productId);", "a member's template for the run-wide reducer, the run-wide interior edit and the look rows' parts and the ready layout with a top cupboard (the size read is its config)", 4],
  // CV3-09m (09m2): the wardrobe editor reads a member's template for its interior and module type, never an item size.
  ["apps/web/src/editor/storageInterior.ts", "const entry = templates.get(m.productId);", "a member's template to read its interior (\"Tümü\" compatibility); no item size"],
  ["apps/web/src/editor/StorageEditor.tsx", "const entry = templates.get(m.item.productId);", "a run member's template for the strip's mini front (its interior); the size is its config"],
  ["apps/web/src/editor/StorageInteriorEditor.tsx", "const v = it.config && templates.get(it.productId) ? interiorViewOf(it.config, templates.get(it.productId)!) : null;", "a member's template for its interior view; the size is its config", 2],
  ["apps/web/src/editor/KitchenMemberToolbar.tsx", "const moduleType = templates.get(item.productId)?.moduleType;", "module type: storage or not (no item size)"],
  ["apps/web/src/editor/editorShortcuts.ts", "if (s.templates.get(member.productId)?.moduleType?.startsWith('STORAGE')) s.openStorageEditor(member.id);", "module type: storage or not (no item size)"],
  ["apps/web/src/editor/storage.ts", "const t = templates.get(i.productId)?.moduleType;", "a member's module type: storage or not (no item size)", 2],
  ["apps/web/src/editor/KitchenTargetList.tsx", "const module = products[insert.productId]?.name ?? '';", "product name of the module being placed (no item size)"],
  ["apps/web/src/editor/KitchenTargetList.tsx", "const nameOf = (id: string) => products[scene?.items.find((i) => i.id === id)?.productId ?? '']?.name ?? '';", "product name of a target label (no item size)"],
  ["apps/web/src/editor/kitchen.store.ts", "if (role.entry.lineId !== e.templates.get(m.item.productId)?.lineId) return bail('editor.kitchen.refuse.otherLine');", "member's line vs the new template's (no item size)"],
  ["apps/web/src/editor/kitchenLook.ts", "const entry = templates.get(item.productId);", "template current revision and finish kinds (CV3-05a §5.2 config and look)", 2],
  ["apps/web/src/editor/kitchenLook.ts", "const line = membersOfRun(scene, run.id).map((i) => templates.get(i.productId)).find((x) => x?.lineCarcassKnown);", "line plinth height and toe recess (CV3-05a setRunParts)"],
  ["apps/web/src/editor/kitchenPickerData.ts", "const entry = templates.get(i.productId);", "a member's template for the picker cards (no item size)"],
  ["apps/web/src/editor/kitchenPickerData.ts", "const lineId = (from && templates.get(from.productId)?.lineId) || fallbackLineId;", "the line the picker lists (no item size)"],
  ["apps/web/src/editor/kitchenTargetUi.ts", "const entry = s.templates.get(productId);", "the template's module type for the run kind (CV3-05a §6.2)"],
  ["apps/web/src/editor/kitchenTargetUi.ts", "s.announceRun('editor.kitchen.modulePicker.pickPlace', { name: s.products[productId]?.name ?? productId });", "product name for an announcement (no item size)"],
  ["apps/web/src/editor/kitchenTargetUi.ts", "s.room && s.scene ? insertTargets(s.room, s.scene, s.templates, dimsOf(s.products), productId, s.products[productId]?.width, s.customFurnitureBaseline.runPoses) : [];", "a catalogue template's default width for a module not placed yet"],
  ["apps/web/src/editor/alternatives/DesignAlternativesPanel.tsx", "const productOf = (itemId: string) => { const it = scene?.items.find((i) => i.id === itemId); return it ? (products[it.productId]?.name ?? t('editor.alternatives.itemUnknown')) : t('editor.alternatives.itemUnknown'); };", "product name of an item named in an advisory or route diagnostic (S4.5; no item size)", 2],
  ["apps/web/src/editor/sheets/CostSheet.tsx", "const name = item ? products[item.productId]?.name : undefined;", "product name of a cost row (no item size)"],
  ["packages/scene-engine/src/cost.ts", "const p = products.get(item.productId);", "prices and vendors; a configured item takes its size from its config (CV3-01b §7)", 2],
  // PRO-V1-8: off-platform items: grouping by product, the row the size block is stamped from, and the group's count and price.
  ["packages/scene-engine/src/externalItems.ts", "if (isExternalItem(item)) byId.set(item.productId, [...(byId.get(item.productId) ?? []), item]);", "groups the items of one off-platform product"],
  ["packages/scene-engine/src/externalItems.ts", "const row = rows.get(item.productId);", "the designer's row, the source the item's size block is stamped from"],
  ["packages/scene-engine/src/cost.ts", "for (const item of scene.items) if (isExternalItem(item)) counts.set(item.productId, (counts.get(item.productId) ?? 0) + 1);", "counts the pieces of an off-platform product"],
  ["packages/scene-engine/src/cost.ts", "const row = products.get(productId);", "name and price of an off-platform product"],
  ["apps/api/src/home-designs/home-designs.furniture.ts", "name: p?.name ?? external.get(item.productId)?.name ?? '',", "name of an off-platform product in the plan legend"],
  ["apps/api/src/home-designs/home-designs.rules.ts", "const m = outside.get(l.productId) ?? { ...l, quantity: 0, total: l.unitPrice === null ? null : 0, roomIds: [] };", "merges a cost line of an off-platform product over the rooms"],
  ["apps/api/src/rooms/designs.service.ts", "const refused = fresh.filter((i) => !link || rows.get(i.productId)?.projectId !== link.projectId);", "the reference rule: the project of the designer's row"],
  ["apps/web/src/editor/external/ExternalInfo.tsx", "return item ? s.products[item.productId] : undefined;", "the owner's facts of an off-platform product (name, price, link); its size is the one the editor holds"],
  ["apps/web/src/editor/external/externalItems.ts", "const row = byId.get(item.productId);", "the designer's row of an off-platform product, turned into an EditorProduct"],
  ["apps/web/src/editor/external/externalItems.ts", "const size = dims.get(item.productId);", "builds the EditorProduct of an off-platform product without a row, from the engine's own `withExternalDims`"],
  ["packages/scene-engine/src/cost.ts", "const template = templates?.get(item.productId);", "template line and module type (CV3-01b §7)"],
  ["packages/scene-engine/src/validation.ts", "const spec = finish.productId ? products.get(finish.productId)?.openingSpec : undefined;", "a door/window product's opening spec and outer size, by the opening's finish (CV2-16d0c, again in slidingDoorIds CV2-16g1b-0); never an item's size", 2],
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
  ["packages/scene-engine/src/runs/structural.ts", "const known = templates?.get(m.item.productId);", "run member line kind (a storage run, CV3-09 R10)"],
  ["packages/scene-engine/src/storage/front.ts", "const plan = moduleCarcassPlan(templates.get(member.item.productId), member.item.productId, config);", "the member's template for its door and drawer geometry (CV3-09 §4.8); its size comes from its config"],
  ["packages/scene-engine/src/storage/plan.ts", "const entry = productId === undefined ? undefined : catalog.get(productId);", "a storage template of the plan request (CV3-09 §4.11); no catalogue size is read"],
  // CV3-09s (s-3): a shelf host reads the storage module's template for its module type and carcass plan; the size is its config.
  ["packages/scene-engine/src/storage/shelfHost.ts", "const entry = templates?.get(item.productId);", "a storage host's template: module type (storage or not); no item size"],
  ["packages/scene-engine/src/storage/shelfHost.ts", "const plan = moduleCarcassPlan(templates!.get(item.productId), item.productId, item.config);", "the host's template for its carcass and interior cells (CV3-09s); its size comes from its config"],
  ["packages/scene-engine/src/runs/parts.ts", "const first = l.members.map((m) => templates.get(m.item.productId)).find((e) => e !== undefined);", "run line options and carcass (CV3-04 §3 finishes)"],
  ["packages/scene-engine/src/runs/referencePrice.ts", "const entry = templates.get(item.productId);", "module type, line options and revision of a configured module; the size comes from item.config (CV3-05a5a)"],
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
  ["packages/scene-engine/src/designZoneEdit.ts", "const product = products?.get(suggestion.productId);", "price and surface spec of the suggested paint product for a zone estimate (LV-8e); no item size"],
  ["packages/scene-engine/src/defaultSpotProduct.ts", "const lumen = SPOT_LUMEN_BY_PRODUCT_ID[productId];", "default spot lumen (main CV2-16c2 merge)"],
  ["packages/scene-engine/src/lightProfiles.ts", "? SPOT_ASSET_BY_PRODUCT_ID[input.productId]", "S7-02: spot asset name lookup for downlight classification, not an item's size"],
  ["packages/scene-engine/src/lightSpecs.ts", "return LIGHT_SPEC_BY_PRODUCT_ID[productId];", "a spot product's beam / CCT / accessory options (CV2-20), not an item's size"],
  ["apps/web/src/editor/editor.store.ts", "(next, item) => withSpotStamp(next, item.id, bundleProducts[item.productId] ?? { id: item.productId, fixtureType: 'NONE' }).scene,", "the placement snapshot reads the product's id and fixture type only (CV2-20 20d), never a size"],
  ["apps/web/src/editor/editor.store.ts", "const placedProduct = get().products[item.productId] ?? product;", "the placement snapshot reads the product's id and fixture type only (CV2-20 20d), never a size"],
  ["packages/scene-engine/src/defaultSpots.ts", "const dims = fixtures.get(item.productId);", "fixture type for the illuminance estimate (main CV2-16c2 merge)"],
  ["packages/scene-engine/src/defaultSpots.ts", "const mapped = SPOT_LUMEN_BY_PRODUCT_ID[product.productId];", "spot lumen for the illuminance estimate (main CV2-16c2 merge)"],
  ["apps/web/src/editor/curtainLayerRender.ts", "const size = geometricSize(product);", "the product is effective (`effectiveProduct`); the render plan reads a curtain's own width, depth and height (CV2-21b)"],
  ["apps/web/src/editor/editor.store.ts", "const member = pickCurtainFamilyMember([product, ...(options?.familyMembers ?? []).filter((m) => m.id !== product.id && (m.familyAxis ?? 'SIZE') === 'SIZE')].map((p) => ({ width: geometricSize(p).width, p })), span.end - span.start)?.p ?? product;", "catalogue curtain products with no item yet: the family member to hang on a layer (CV2-21c)"],
  ["apps/web/src/editor/editor.store.ts", "const size = geometricSize(member);", "the catalogue curtain chosen for a new item (CV2-21c addCurtainToLayer)"],
  ["apps/web/src/editor/editor.store.ts", "out.push({ id: item.id, along, width: geometricSize(product).width, role: curtainLayerRole(product), name: product.name });", "the product is effective (`effectiveProduct`); a curtain's width for the legacy split (CV2-21c)"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "const panelBoxes = layerPlan ? openPanelBoxes(geometricSize(product).width, layerPlan.open) : null;", "Draggable's product is the effective one (`effectiveProduct` in PlacedItemMesh); a curtain's own width for its open touch boxes (CV2-21d)"],
  ["packages/scene-engine/src/geometricSize.ts", "export function geometricSize(product: ProductWithBounds): GeometricSize {", "definition"],
  ["packages/scene-engine/src/itemDims.ts", "const catalogued = catalogue.get(item.productId);", "the resolver itself"],
  ["packages/scene-engine/src/kitchenFromScan/index.ts", "const entry = ref ? catalog.templates.get(ref.productId) : undefined;", "template entry of a seed key (M9-1e-A staleness check); module sizes come from the revision payload, never from a product"],
  ["packages/scene-engine/src/kitchenFromScan/lineInfo.ts", "const entry = ref ? catalog.templates.get(ref.productId) : undefined;", "template entry of a seed key (M9-1e-A); module sizes come from the revision payload, never from a product"],
  ["packages/scene-engine/src/itemDims.ts", "...geometricSize(product),", "the resolver itself (CV2-16e0b): a stretched effective product keeps the default size on its other axes"],
  ["packages/scene-engine/src/paramValidation.ts", "const dims = products.get(item.productId);", "reads the stretch spec (axes, kit, host kinds) of the item's product, not a size (CV2-16e0b)"],
  ["packages/scene-engine/src/planCeiling.ts", "const symbol = symbolOfProduct(products.get(item.productId));", "reads the kind of light (fixture type, category) for its symbol; the size is on the item itself, `CeilingPlanItem` (PRO-V2-11)"],
  ["packages/scene-engine/src/__fixtures__/unfoldingKitchen.ts", "item(id, productId, { position: { x, y: 0, z }, anchor: DIMS[productId]?.[4] ?? 'FLOOR', ...extra });", "test fixture: the anchor type of a test product"],
  ["packages/scene-engine/src/planUnfolding.ts", "const p = input.products.get(s.item.productId), name = p?.name.trim() || '-', hidden = s.seen === 'BUILT_IN';", "name, seller and variant of a legend row; the size is `UnfoldingSubject.size`, from itemDims (PRO-V2-13)"],
  ["packages/scene-engine/src/wallUnfolding.ts", "const nameOf = (item: PlacedItem): string => products.get(item.productId)?.name.trim() || 'adsız ürün';", "product name of a note (no item size)"],
  ["packages/scene-engine/src/wallUnfolding.ts", "const entry = templates.get(item.productId), moduleType = entry?.moduleType;", "a module's template: its type and its parts, computed from its config (no item size)"],
  ["packages/scene-engine/src/wallUnfolding.ts", "const { hostItemId, key } = item.slot!, host = byId.get(hostItemId)!, kind = templates.get(host.productId)?.revisions.get(host.config?.templateRev ?? NaN)?.slots?.find((s) => s.key === key)?.kind;", "the kind of the slot an appliance stands in (no item size)"],
  ["packages/scene-engine/src/mountRules.ts", "return Math.max(0, Math.min(CEILING_EDGE_THICKNESS, geometricSize(subject).height - 0.002));", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/mountRules.ts", "if (rail) return Math.max(0, railHeight(rail, room) - geometricSize(product).height);", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/mountRules.ts", "geometricSize(product).height +", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct)"],
  ["packages/scene-engine/src/mountRules.ts", "width: geometricSize(product).width,", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct); the footprint for the LV-5c/5e lowest ceiling under it"],
  ["packages/scene-engine/src/mountRules.ts", "depth: geometricSize(product).depth,", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct); the footprint for the LV-5c/5e lowest ceiling under it"],
  ["packages/scene-engine/src/mountRules.ts", "? geometricSize(product).height - 0.002", "the product passed in is effective (pinFixedItems wraps it in effectiveProduct); a recessed ceiling guest is capped by its own height"],
  ["packages/scene-engine/src/productDims.ts", "...geometricSize(source),", "catalogue mappers; items read them through itemDims / itemRootGeometry"],
  ["packages/scene-engine/src/productDims.ts", "...geometricSize({ width: source.width, depth: source.depth, height: source.height, asset: current }),", "catalogue mappers; items read them through itemDims / itemRootGeometry"],
  ["packages/scene-engine/src/recessPlacement.ts", "const override = overrides?.get(dims.productId);", "withRootGeometry; items reach it through itemRootGeometry"],
  ["packages/scene-engine/src/renderLights.ts", "const dims = item ? input.fixtures.get(item.productId) : undefined;", "S7-02: reads product lightSpec/categorySlug/recessShape for photometric profile resolution, not size"],
  ["apps/web/src/editor/FloorPlanView.tsx", "? products[scene.items.find((i) => i.id === selectedId)?.productId ?? '']", "selected item name"],
  ["apps/web/src/editor/FloorPlanView.tsx", "const size = geometricSize(p);", "effective product"],
  ["apps/web/src/editor/SurfacePlacementUI.tsx", "return host ? s.products[host.productId]?.name : '';", "host name"],
  ["apps/web/src/editor/buildPlacedItem.ts", "const size = geometricSize(product);", "a new placement from a catalogue product (no item yet)"],
  ["apps/web/src/editor/beddingSlots.ts", "removed.set(other.id, { kind, name: products[other.productId]?.name ?? other.productId });", "the replaced product's name for the notice (66-E E6b)"],
  ["apps/web/src/editor/capturedAccessibility.tsx", "return item ? s.products[item.productId]?.name : undefined;", "item name"],
  ["apps/web/src/editor/editor.store.ts", "const size = geometricSize(product);", "effective product (settle, mount, move, height, drop, duplicate, curtains) or a catalogue product for a new placement (add, bundle, replace), an off-platform product for a new one (PRO-V1-8) or the placement-mode question for one (CV2-12a)", 16],
  ["apps/web/src/editor/editor.store.ts", "? (geometricSize(hostProduct).depth + geometricSize(product).depth) / 2 + WALL_RELEASE_STEP", "effective products (standOnFloor)", 2],
  ["apps/web/src/editor/editor.store.ts", "geometricSize(product),", "wall guard: a catalogue product (new placement replace)", 1],
  ["apps/web/src/editor/editor.store.ts", "const wallSize = geometricSize(product);", "wall guard: a swap target (a catalogue product) or an effective product (setItemAnchor), CV2-23 C0d", 2],
  ["apps/web/src/editor/editor.store.ts", "if (product.id === item.productId || !current.familyId || current.familyId !== product.familyId)", "family swap identity"],
  ["apps/web/src/editor/editor.store.ts", "const product = extra.find((p) => p.id === productId) ?? products[productId];", "asset version of a catalogue product a modular module maps to (MOD-3b); reads no size", 2],
  ["apps/web/src/editor/editor.store.ts", "const current = freshCurrent ?? (item ? products[item.productId] : undefined);", "family swap identity"],
  ["apps/web/src/editor/editor.store.ts", "return Boolean(item && state.products[item.productId]?.fixtureType !== 'NONE');", "fixture type"],
  ["apps/web/src/editor/editor.store.ts", "const fixtureType = products[item.productId]?.fixtureType;", "fixture type"],
  ["apps/web/src/editor/KitchenPlanPicker.tsx", "const category = dims.get(item.productId)?.categorySlug;", "no-go category for the wall picker (CV3-05a R5); the size is itemDims"],
  ["apps/web/src/editor/KitchenPlanPicker.tsx", "return [{ id: item.id, corners, name: products[item.productId]?.name ?? category, x: item.position.x, z: item.position.z }];", "product name label"],
  ["apps/web/src/editor/KitchenMemberToolbar.tsx", "const type = templates.get(item.productId)?.moduleType ?? null;", "module type (corner modules do not swap, CV3-05a m10)"],
  ["apps/web/src/editor/KitchenModuleSheet.tsx", "<Sheet title={products[item.productId]?.name ?? t('editor.kitchen.module.title')} onClose={close} testId=\"kitchen-module-sheet\" stacked>", "product name as the sheet title"],
  ["apps/web/src/editor/KitchenModuleSheet.tsx", "const entry = item ? templates.get(item.productId) : undefined;", "template revision, ranges and options of the member (its size is its config)"],
  ["apps/web/src/editor/KitchenModuleList.tsx", "const name = products[m.item.productId]?.name ?? m.item.productId;", "product name of a list row (no item size)"],
  ["apps/web/src/editor/kitchenTargets.ts", "const entry = templates.get(productId);", "the template of a module not placed yet (its ranges)"],
  ["apps/web/src/editor/kitchenTargetUi.ts", "() => (insert && room && scene ? insertTargets(room, scene, templates, dimsOf(products), insert.productId, products[insert.productId]?.width, memory) : []),", "a catalogue template's default width for a module not placed yet"],
  ["apps/web/src/editor/three/KitchenTargetChips.tsx", "const nameOf = (id: string) => products[scene?.items.find((i) => i.id === id)?.productId ?? '']?.name ?? '';", "product name of a target chip label (no item size)"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(i.productId);", "template current revision of a narrowed filler (CV3-05a setCorner); its size is the plan's"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(item.productId);", "setModuleConfig: the template of the edited member, to fit its interior (CV3-09i), no size read"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(m.item.productId);", "resizeModule: the template of the resized member, to fit its interior (CV3-09i), no size read"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(m.productId);", "planned member's template (module type for buildRunMember)"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(productId);", "template role entry for insert/change type (CV3-05a §5.2)"],
  ["apps/web/src/editor/kitchen.store.ts", "const entry = e.templates.get(role!.productId);", "corner role template (CV3-05a setCorner)"],
  ["apps/web/src/editor/kitchen.store.ts", "const product = e.s.products[role!.productId] ?? { id: role!.productId };", "asset version of a corner module; its size is its config"],
  ["apps/web/src/editor/kitchen.store.ts", "const item = buildRunMember(e.room, run, e.s.products[productId] ?? { id: productId }, role.entry, made.config, round4(at), id);", "asset version of a new member; its size is its config"],
  ["apps/web/src/editor/kitchen.store.ts", "const product = e.s.products[productId];", "asset version of the new template (CV3-05a changeModuleTemplate)"],
  ["apps/web/src/editor/kitchen.store.ts", "const name = e.s.products[hit.m.item.productId]?.name ?? '';", "product name for a status message (no item size)"],
  ["apps/web/src/editor/kitchen.store.ts", "const w = width ?? e.s.products[productId]?.width ?? role.payload.params.width.min;", "a catalogue template's default width for a new module (no item yet)"],
  ["apps/web/src/editor/kitchen.store.ts", "items.push(buildRunMember(e.room, run, e.s.products[m.productId] ?? { id: m.productId }, entry, m.config, m.runOffset, m.id));", "asset version of a planned member; its size is its config"],
  ["apps/web/src/editor/openings.ts", "const product = finish?.productId ? products[finish.productId] : undefined;", "door/window finish product, not a placed item"],
  ["apps/web/src/editor/sheets/CostSheet.tsx", "const p = products[l.productId];", "cost line product"],
  ["apps/web/src/editor/sheets/CostSheet.tsx", "indicative={(productId) => products[productId]?.priceIndicative === true}", "cost line price flag (main CV2 merge)"],
  ["apps/web/src/editor/sheets/CostSheet.tsx", "displayOnly={(productId) => products[productId]?.displayOnly === true}", "cost line display-only flag (S5; no item size)"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "if (member.productId === product.id) return undefined;", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "const size = geometricSize(member);", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "const current = fresh.find((p) => p.id === item.productId);", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/FamilyOptionsSection.tsx", "const candidate = fresh.find((p) => p.id === member.productId);", "family identity; a sibling product before the swap"],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "(i) => products[i.productId]?.fixtureType && products[i.productId]!.fixtureType !== 'NONE',", "fixture type and name", 2],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "const product = products[fixture.productId]!;", "fixture type and name"],
  ["apps/web/src/editor/sheets/StyleSheets.tsx", "const product = useEditorStore((s) => (item ? s.products[item.productId] : undefined));", "fixture type and name"],
  ["apps/web/src/editor/sheets/SurfaceCatalog.tsx", "const selected = current.productId === product.id;", "selected surface product"],
  ["apps/web/src/editor/surfaceProducts.ts", "const candidate = ref.productId ? products[ref.productId] : undefined;", "surface material product, not a placed item"],
  ["apps/web/src/editor/three/BeamAngleControl.tsx", "const product = useEditorStore((s) => s.products[item.productId]);", "S7-02: reads fixtureType/categorySlug/lightSpec for allowed light profiles, not size"],
  ["apps/web/src/editor/three/MeasurementOverlay.tsx", "const { width: w, depth: d, height: h } = geometricSize(product);", "effective product (from PlacedItemMesh / itemOutline)"],
  ["apps/web/src/editor/three/MeasurementOverlay.tsx", "const size = geometricSize(product);", "effective product (from PlacedItemMesh / itemOutline)"],
  ["apps/web/src/editor/three/MountSwitch.tsx", "const size = geometricSize(product);", "effective product from the selection toolbar"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "() => (modelHasGlow === false && CEILING_PROXY_TYPES.has(fixtureType as FixtureType) ? fixtureProxyShape(geometricSize(props.product), fixtureType) : null),", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9; SurfacePicker / the toolbar pass one in)"],
  ["apps/web/src/editor/three/fixtureHalo.ts", "const categorySlug = draft.productId === undefined ? undefined : products[draft.productId]?.categorySlug;", "S1-03b halo strength: the category (a ceiling fan glows less), never a size"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "const size = geometricSize(product);", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9; SurfacePicker / the toolbar pass one in)", 6],
  ["apps/web/src/editor/three/Viewport.tsx", "const product = products[item.productId];", "the store product for PlacedItemMesh, which applies effectiveProduct itself (CV3-02 §9 memo); fixtureProps reads only fixture facts"],
  ["apps/web/src/editor/three/ConfiguredItemMesh.tsx", "const entry = useEditorStore((s) => s.templates.get(item.productId));", "template catalogue entry (revisions, line options, carcass); the size comes from the config (CV3-02 §9)"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "isRecessGuest(dimsOf(s.products).get(s.surfacePick.guest.productId)),", "recess-guest capability of the picked guest (resolvedRecessDepth), not its size (main CV2-15 merge)"],
  ["apps/web/src/editor/three/SurfacePicker.tsx", "const raw = useEditorStore((s) => pick && s.products[pick.guest.productId]);", "raw store selection, sized with effectiveProduct on the next line"],
  ["apps/api/src/admin/admin-model-requests.controller.ts", "rows.map((r) => ({ ...r, deliveredAsset: r.deliveredAssetId ? (byId.get(`${r.deliveredAssetId}:${r.productId}`) ?? null) : null })),", "delivered asset lookup"],
  ["apps/api/src/ai/chat/design-tools.ts", "const itemName = catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : undefined);", "product name for the chat design summary"],
  ["apps/api/src/ai/chat/design-tools.ts", "const dims = catalogue.dims.get(item.productId);", "AI-25 chat summary category and rough catalogue size for the model (necessary-condition screen, not placement)"],
  ["apps/api/src/ai/chat/design-tools.ts", "return { itemId: item.id, productId: item.productId, name: text(catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : 'Unavailable product')), category: text(dims?.categorySlug ?? 'unknown'),", "product name for the chat design summary"],
  ["apps/api/src/ai/chat/design-tools.ts", "const occupiedItems = floorItems.reduce((sum, item) => { const dims = catalogue.dims.get(item.productId); return sum + (dims ? dims.width * dims.depth : 0); }, 0);", "AI-25 check_fit rough free-floor estimate from catalogue footprints (necessary-condition screen, not placement)"],
  ["apps/web/src/editor/useChatPlacement.tsx", "const product = products.find((item) => item.id === intent.productId);", "AI-25 P2b replace: the fetched replacement product, sized by replaceItem; AI-37 opening product: the fetched door/window product, sized by effectiveFit against the opening", 2],
  ["apps/api/src/ai/propose/seating-group.ts", "const categories = args.working.items.map((i) => args.products.get(i.productId)?.categorySlug ?? '');", "AI-29: category slug of existing items to detect a seating group (no size read)"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const d = ctx.input.products.get(seat.productId)!, angle = seat.rotationY;", "AI-29 seating generator: plain FLOOR products only (hosted, configured or non-FLOOR members return an explicit reason code), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const dims = input.products.get(item.productId)!, shape = ctx.shapeOf(item);", "AI-29 seating generator: plain FLOOR products only (hosted, configured or non-FLOOR members return an explicit reason code), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const dims = input.products.get(item.productId);", "AI-29 seating generator: plain FLOOR products only (hosted, configured or non-FLOOR members return an explicit reason code), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== 'hali';", "AI-29: category slug only (rugs are not solid)"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const seatItems = items.filter((i) => SEAT_SLUGS.includes(ctx.input.products.get(i.productId)?.categorySlug ?? ''));", "AI-29: category slug only (seat detection)"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "footprintCorners(footprintOf(item, input.products.get(item.productId)!, input.room.floorPolygon));", "AI-29 seating generator: plain FLOOR products only (hosted, configured or non-FLOOR members return an explicit reason code), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "for (const seat of items.filter((i) => SEAT_SLUGS.includes(input.products.get(i.productId)?.categorySlug ?? ''))) {", "AI-29: category slug only (seat detection)"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const isArmchair = (ctx: Pick<Ctx, 'input'>, item: PlacedItem) => ['koltuk', 'berjer'].includes(ctx.input.products.get(item.productId)?.categorySlug ?? '');", "Design review 2026-11-29 (aimArmchairs): category slug only (armchair detection)"],
  ["apps/api/src/admin/match-calibration/room-match-calibration.service.ts", "candidates: t.candidates.map((c) => ({ ...c, name: info.get(c.productId)?.name ?? null, thumbnailUrl: info.get(c.productId)?.images[0]?.url ?? null, label: labels.get(`${t.runId}|${t.capturedId}|${c.productId}`) ?? null })),", "calibration page: candidate name and thumbnail (display only), x3", 3],
  ["apps/web/src/editor/match/openingActions.ts", "const product = editor().products[productId];", "P2: the opening product is re-fetched to re-fit it (opening dims, not item dims)"],
  ["apps/web/src/editor/match/surfaceActions.ts", "const chip = unkeyed.get(productId)?.shift();", "P3: tray chip bookkeeping by product id (no dims)"],
  ["apps/web/src/editor/match/surfaceActions.ts", "const usable = wanted.filter((w) => trayable(editor().products[w.productId])).slice(0, Math.max(0, PENDING_TRAY_MAX - editor().pendingPlacements.length));", "P3: a tray chip needs a placeable product (availability, not dims)"],
  ["apps/web/src/editor/match/surfaceActions.ts", "for (const chip of store.pendingPlacements) if (!chip.key) unkeyed.set(chip.productId, [...(unkeyed.get(chip.productId) ?? []), chip]);", "P3: tray chip bookkeeping by product id (no dims)"],
  ["apps/web/src/editor/match/surfaceActions.ts", "if (!trayable(store.products[productId])) {", "P3: a tray chip needs a placeable product (availability, not dims)"],
  ["apps/web/src/editor/sheets/MatchOpeningRow.tsx", "const candidates = visible ? row.candidates.filter((c) => products[c.productId]) : [];", "P2: the card lists candidates whose product is loaded (display)"],
  ["apps/web/src/editor/sheets/MatchOpeningRow.tsx", "const p = products[c.productId]!;", "P2: candidate name, thumbnail and size shown on the card (display)"],
  ["apps/web/src/editor/sheets/MatchSurfaceSection.tsx", "const candidates = isOpen ? row.showcase.filter((c) => products[c.productId]) : [];", "P3: the row lists candidates whose product is loaded (display)"],
  ["apps/web/src/editor/sheets/MatchSurfaceSection.tsx", "const p = products[c.productId]!;", "P3: candidate name, thumbnail and size shown on the row (display)"],
  ["apps/web/src/editor/usePendingPlacements.ts", "const product = byId.get(item.productId);", "P3/B1: the hand-off reads the product's placeability and, for an unkeyed chip, its quota decision (not dims)"],
  ["apps/api/src/commerce/commerce.service.ts", "const product = (await commerceListings(tx, [productId])).get(productId);", "S8: listing eligibility, stock and price for a cart selection"],
  ["apps/api/src/commerce/commerce.service.ts", "const product = products.get(line.productId);", "S5: whether a cart line's product is display-only and hidden from the cart answer (no item size)"],
  ["apps/api/src/commerce/commerce.service.ts", "const product = allProducts.get(line.productId);", "S5: whether a cart line's product is display-only and left out of the order (no item size)"],
  ["apps/api/src/commerce/commerce.service.ts", "const quotes = visible.map((line) => lineQuote(products.get(line.productId), line.selection, line.quantity));", "S8: price and quantity quote for each visible cart line"],
  ["apps/api/src/commerce/commerce.service.ts", "const quotes = lines.map((line) => requireLineQuote(products.get(line.productId), line.selection, line.quantity));", "S8: listing and price revalidation before freezing order lines"],
  ["apps/api/src/commerce/payments/held-order-refund.ts", ": products.find((product) => product.id === productId);", "S8: inventory count before restoring stock"],
  ["apps/api/src/commerce/payments/payment-hold.service.ts", "const quote = lineQuote(products.get(line.productId), line.variantId ?? '', line.quantity, line.quantity);", "S8: listing eligibility and order price before accepting a payment hold"],
  ["apps/api/src/commerce/payments/payment-reservations.ts", "const quote = lineQuote(products.get(productId), variantId ?? '', quantity, quantity);", "S8: listing and reserved quantity before payment dispatch"],
  ["apps/api/src/commerce/payments/payment-reservations.ts", "const quote = requireLineQuote(products.get(line.productId), line.variantId ?? '', line.quantity);", "S8: listing and price before reserving stock"],
  ["apps/api/src/commerce/payments/sandbox-orders.service.ts", "const approval = byProduct.get(line.productId);", "S8: vendor approval and fulfillment mode before returning a hosted payment URL"],
  ["apps/api/src/config-lines/config-lines.service.ts", "const key = `${templates.get(productId)!.lineId}:${kind}`;", "template line of a shared config (CV3-01b-2 review S4)"],
  ["apps/api/src/home-designs/home-designs.furniture.ts", "const p = priced.get(item.productId);", "name, variant and vendor of the furniture plan legend; the size comes from itemDims (PRO-V1-3)"],
  ["apps/api/src/homes/homes.plan-rooms.ts", "const p = listed.get(item.productId);", "fixture type and category of a ceiling item for the plan sheets; the size comes from itemDims (PRO-V2-11)"],
  ["apps/api/src/messaging/design-snapshot.ts", "currency: (lines[0] ? priced.get(lines[0].productId)?.currency : undefined) ?? cost.currency,", "currency"],
  ["apps/api/src/messaging/vendor-inbox.service.ts", "(ownLines[0] ? byProduct.get(ownLines[0].productId)?.currency : undefined) ?? snapshot?.currency;", "currency and product name"],
  ["apps/api/src/messaging/vendor-inbox.service.ts", "const product = byProduct.get(l.productId);", "currency and product name"],
  ["apps/api/src/modular-systems/modular-systems.service.ts", "const p = byId.get(e.productId);", "MOD-1b mapping pre-validation: the catalogue row's own width/depth against the module's nominal footprint (admin authoring, not item size)"],
  ["apps/api/src/modular-systems/modular-systems.service.ts", "const p = dims.get(r.productId);", "MOD-1b footprint re-check of mapped products (admin authoring, not item size)"],
  ["apps/api/src/projects/sample-requests.rules.ts", "const p = products.get(line.productId)!;", "PRO-V1-25: name, stock code and vendor of a sample line (no design item, no size)"],
  ["apps/api/src/projects/sample-requests.service.ts", "const p = products.get(line.productId);", "PRO-V1-25: whether a sample of this product can be asked for, and its name and vendor (no size)"],
  ["apps/api/src/projects/sample-requests.service.ts", "const { vendor } = plan.products.get(v.items[0]!.productId)!;", "PRO-V1-25: the vendor of a sample request (no size)"],
  ["apps/api/src/projects/sample-requests.service.ts", "to: plan.products.get(v.items[0]!.productId)!.vendor.user.email,", "PRO-V1-25: the vendor's mail address for the notice (no size)"],
  ["apps/api/src/reviews/vendor-reviews.service.ts", "const entry = byProduct.get(r.productId) ?? { id: r.product.id, name: r.product.name, ratings: [] };", "review grouping", 2],
  ["apps/api/src/rooms/designs.service.ts", "const p = surfaceRows.find((p) => p.id === ref.material.productId);", "surface / door-window product validation"],
  ["apps/api/src/rooms/designs.service.ts", "const p = openingRows.find((row) => row.id === ref.productId);", "surface / door-window product validation"],
  ["apps/api/src/vendor/vendor-analytics.controller.ts", "if (query.productId && !products.some((p) => p.id === query.productId)) {", "analytics grouping"],
  ["apps/api/src/vendor/vendor-analytics.controller.ts", "const entry = perProduct.get(row.productId) ?? { id: row.productId, name: names.get(row.productId) ?? '', views: 0, favourites: 0, placements: 0, inquiries: 0 };", "analytics grouping", 2],
  // Merge of main c2d8d123 into task 61-H (57/58/60/61 lines); every size read below is of an effective product.
  ["packages/scene-engine/src/ceilingFit.ts", "const size = geometricSize(product);", "effective product (keepHangingDrops / liftUnderCeiling wrap it in effectiveProduct)", 2],
  ["apps/web/src/editor/editor.store.ts", "!(current && tallerThanRoom(room, geometricSize(current).height))", "effective product of the item being swapped (61 S4)"],
  ["apps/web/src/editor/editor.store.ts", "(m) => m.product.anchorType !== 'SURFACE' && tallerThanRoom(room, geometricSize(m.product).height),", "bundle member: a catalogue product for a new placement (61 S4)"],
  ["apps/web/src/editor/editor.store.ts", "const product = item && products[item.productId];", "duplicate: the placement decision (model, quota) reads catalogue facts; the copy is sized by findDuplicatePlacement"],
  ["apps/web/src/editor/editor.store.ts", "const size = geometricSize(hangingProduct);", "effective product (rotateItem keeps a chandelier's drop, 61 N3)"],
  ["apps/web/src/editor/editor.store.ts", "const product = products[entry.productId];", "pending-placements tray (M9-1f): catalogue facts for the placement decision; size comes from addItem's reviewed path"],
  ["apps/web/src/editor/PendingPlacementsTray.tsx", "const name = products[entry.productId]?.name ?? t('editor.pending.unknown');", "tray chip label only (M9-1f)"],
  ["apps/web/src/editor/PendingPlacementsTray.tsx", "if (!useEditorStore.getState().products[entry.productId]) {", "tray: fetch a missing product before placing (M9-1f)"],
  ["apps/web/src/editor/StorageInteriorEditor.tsx", "const entry = item ? templates.get(item.productId) : undefined;", "interior editor: the template catalogue entry of the edited module (CV3-09i), no size read"],
  ["apps/web/src/editor/StorageModuleSheet.tsx", "const entry = item ? s.templates.get(item.productId) : undefined;", "module sheet picker: is this member a storage template (CV3-09i), no size read"],
  ["apps/web/src/editor/roomChangeImpact.ts", "const size = geometricSize(product);", "effective product (61 impact preview)"],
  ["apps/web/src/editor/match/matchPlacement.ts", "const size = geometricSize(product);", "catalogue product placed over a scan (M9-4 P1c; never a configured module: refused upstream)"],
  // Merge of main into the AI room design branch (main-sync).
  ["apps/web/src/editor/three/HumanReference.tsx", "const size = geometricSize(product);", "HUMAN-01 (from main): the human scale reference sizes a catalogue product shown beside the 165 cm figure; display only, no placed item"],
  ["apps/api/src/ai/propose/pipeline.ts", "...working.items.map((i) => dims.get(i.productId)).filter((d) => d && ['kanepe', 'moduler-kanepe'].includes(d.categorySlug ?? '')).map((d) => d!.width),", "AI propose: catalogue dims of products already in the working layout, read for the sofa width (seating-run sizing); no item size is recomputed"],
  ["apps/api/src/ai/propose/pipeline.ts", "const isLamp = (i: Instance) => i.category === 'lambader' || catalog.dims.get(i.productId)?.fixtureType === 'FLOOR_LAMP';", "AI propose: floor-lamp detection reads the catalogue fixture type of a product already in the layout; no item size is recomputed"],
  ["apps/web/src/editor/match/matchPlan.ts", "const product = products[productId];", "the catalogue product a matcher candidate names (M9-4 P1c)"],
  ["apps/web/src/editor/sheets/MatchSheet.tsx", "const candidates = choosing ? entry.candidates.filter((c) => products[c.productId]) : [];", "review sheet: candidate names, sizes and availability for display (M9-4 P1c)"],
  ["apps/web/src/editor/sheets/MatchSheet.tsx", "const choices = rows.filter((r) => r.state === 'open' && r.kind === 'choose' && r.entry.candidates.some((c) => products[c.productId]));", "review sheet: candidate names, sizes and availability for display (M9-4 P1c)"],
  ["apps/web/src/editor/sheets/MatchSheet.tsx", "const p = products[c.productId]!;", "review sheet: candidate names, sizes and availability for display (M9-4 P1c)"],
  ["apps/web/src/editor/match/RetrievalOfferList.tsx", "const rows = offer.candidates.filter((c) => products[c.productId]);", "room-scan catalogue offer: which candidates have a loaded name (RS-03; no item size)"],
  ["apps/web/src/editor/match/RetrievalOfferList.tsx", "const p = products[c.productId]!;", "room-scan catalogue offer: candidate name and thumbnail (RS-03; no item size)"],
  ["apps/web/src/editor/sheets/MatchSheet.tsx", "const placedNow = row.itemIds.some((id) => scene?.items.find((i) => i.id === id)?.productId === p.id);", "review sheet: candidate names, sizes and availability for display (M9-4 P1c)"],
  ["apps/web/src/editor/roomHeight.testFixtures.ts", "anchor: products[productId]!.anchorType,", "test fixture: catalogue products, no configured items"],
  ["apps/web/src/editor/roomHeight.testFixtures.ts", "const depth = products[productId]!.depth;", "test fixture: catalogue products, no configured items"],
  ["apps/web/src/editor/sheets/DimensionsTab.tsx", "return (item && products[item.productId]?.name) || id;", "item name (61-H error list)"],
  ["apps/web/src/editor/three/DropInput.tsx", "const rangeMax = dropCm(dropRange(room, item, geometricSize(product)).max);", "effective product (the item toolbar passes one in)"],
  ["apps/web/src/editor/three/DropInput.tsx", "dropCm(dropOf(room, item, geometricSize(product)));", "effective product (the item toolbar passes one in)"],
  ["apps/web/src/editor/three/windowFillFacts.ts", "curtains.set(item.id, geometricSize(product).width);", "effective product (57-A curtain width, moved out of Lights.tsx by LV-8i-1b)"],
  ["apps/web/src/editor/render/lightingInputs.ts", "const ies = light.productId ? products[light.productId]?.lightSpec?.customIes : null;", "manufacturer photometry digest only (LV-10)"],
  ["apps/web/src/editor/render/lightingInputs.ts", "const product = products[item.productId];", "model identity and availability only, configured items excluded (LV-10)"],
  ["apps/web/src/editor/render/RenderView.tsx", "return (item && state.products[item.productId]?.name) || fallback;", "item name for the render notes (LV-8i-1c)"],
  ["apps/web/src/editor/placedProductName.ts", "return item && products[item.productId]?.name;", "GENEL-25 the name of a placed product for a message, no size read"],
  ["apps/web/src/editor/render/liveScene.testkit.tsx", "const p = products[placed.productId];", "test kit: catalogue product handed to PlacedItemMesh, which applies effectiveProduct itself (LV-8i-1b)"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "{outline && <ItemOutline size={geometricSize(props.product)} selected={outline.selected} variant={outline.variant} />}", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9)"],
  ["apps/web/src/editor/three/PlacedItemMesh.tsx", "localCeiling={localCeilingOver(room, props.item, geometricSize(props.product))}", "effective product (PlacedItemMesh wraps its product in effectiveProduct, CV3-02 §9)"],
  ["apps/api/src/ai/propose/existing-suggestions.ts", "const assetOf = (productId: string) => assets.get(productId) ?? 1;", "asset version of a catalogue product (AI-20a), not a size"],
  ["apps/api/src/ai/propose/pipeline.ts", "const d = baseCatalog.dims.get(productId);", "curtain width of a catalogue product picked for a slot; no item yet (AI-07)"],
  ["apps/api/src/ai/propose/pipeline.ts", "const d = catalog.dims.get(productId);", "curtain width of a catalogue product picked for a slot; no item yet (AI-07)"],
  ["apps/api/src/ai/propose/pipeline.ts", "const isDining = (r: LayoutRequest) => [DINING_TABLE, DINING_CHAIR].includes(catalog.dims.get(r.productId)?.categorySlug ?? '');", "AI-31 T7: category slug only (dining request detection); no item size"],
  ["apps/api/src/ai/propose/pipeline.ts", "const d = catalog.dims.get(item.productId);", "AI-31 T7 mixed groups: footprint of a plain floor item for the cross-group overlap check (catalogue dims, 5 cm margin; the generators it guards take plain FLOOR products only)"],
  ["apps/web/src/editor/ai/ai.store.ts", "fits = validation !== null && newBlockIssues(now.validation, validation).length === 0 && now.products[alt.productId]?.available !== false;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/aiReview.ts", "const product = products[item.productId];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/aiReview.ts", "const variantName = material.variantId ? products[material.productId]?.variants.find((v) => v.id === material.variantId)?.name ?? null : null;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/aiReview.ts", "if (row.kind === 'slot' && row.productId && input.products[row.productId]?.available === false) removedSlots.add(row.id);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "const product = products[item.productId];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "const product = products[swap.productId];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "const product = s.swap ? products[s.swap.productId] : undefined;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "const result = computeReplacement(room, next, products, s.itemId, products[s.swap!.productId]!);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/mergeProposal.ts", "if (!products[item.productId]) throw new AiMergeError('PRODUCT_MISSING', item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/ai/useOpeningResize.ts", "product = (await fetchProductsBatch([resize.productId])).find((p) => p.id === resize.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiAlternatives.tsx", "const product = products[card.productId];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiApplied.tsx", "const picked = applied.picked.filter((row) => row.productId && products[row.productId]);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiApplied.tsx", "const product = products[row.productId!]!;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiForm.tsx", "itemCategorySlugs: (items ?? []).map((item) => products[item.productId]?.categorySlug),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiOpeningResize.tsx", "const product = useEditorStore((s) => s.products[resize.productId]);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)", 2],
  ["apps/web/src/editor/sheets/AiReview.tsx", "<span className=\"min-w-0 flex-1 truncate\">{products[row.productId ?? '']?.name ?? categoryName(row.slot?.category)}</span>", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiReview.tsx", "const current = products[s.from.productId];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/sheets/AiReview.tsx", "const swapTo = s.swap ? products[s.swap.productId] : undefined;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/web/src/editor/GuestToolbarButtons.tsx", "const hostName = products[host.productId]?.name ?? '';", "66-A: the host's name for the button label"],
  ["apps/web/src/editor/editor.store.ts", "if (s.scene && showsGuestList(s.scene, host, host && s.products[host.productId])) return;", "66-A: the host's carry flags (carriesItems, acceptsRecessed, soft-host list) decide whether the guest list stays open"],
  ["apps/web/src/editor/sheets/CatalogSheet.tsx", "return host ? st.products[host.productId] : undefined;", "66-A: the host's carry flags and soft-host categories filter the catalogue"],
  ["apps/web/src/editor/sheets/CatalogSheet.tsx", "return target ? st.products[target.productId]?.categorySlug : undefined;", "66-A: the replaced guest's category stays offered"],
  ["apps/web/src/editor/sheets/GuestListSheet.tsx", "const hostProduct = host ? products[host.productId] : undefined;", "66-A: the host's name and carry flags in the list header"],
  ["apps/web/src/editor/sheets/GuestListSheet.tsx", "const product = products[guest.productId];", "66-A: a guest row's name, thumbnail and price"],
  ["apps/web/src/editor/sheets/AiReview.tsx", "return products[swapped ?? row.productId ?? ''];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/candidates.ts", "const dims = input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/candidates.ts", "const dims = request && input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/candidates.ts", "const dims = target && input.products.get(target.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/candidates.ts", "const hostDims = host && input.products.get(host.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)", 2],
  ["packages/scene-engine/src/layout/cohesion.ts", "const dimsOf = (item: PlacedItem): ProductDims => products.get(item.productId)!;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/cohesion.ts", "if (!anchor || !products.get(anchor.productId)) continue;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/cohesion.ts", "return item && products.get(item.productId) ? [{ ...m, item }] : [];", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/density.ts", "const d = products.get(r.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/effective.ts", "const dims = item && input.products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/effective.ts", "const dims = owner && input.products.get(owner.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/functionalQuality.ts", "if (ctx.products.get(p.item.productId)?.anchorType !== 'SURFACE') continue;", "AI-32 quality gate: reads only the catalogue anchorType (a product property, not a size), so a config never changes it"],
  ["packages/scene-engine/src/layout/groups.ts", "const dims = products.get(entity.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/livingPair.ts", "const dims = input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/livingPair.ts", "const dims = owner && input.products.get(owner.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/livingPair.ts", "const seatDims = seat && input.products.get(seat.productId),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/livingPair.ts", "const width = input.products.get(item.productId)?.width ?? 0;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/livingPair.ts", "tvDims = tv && input.products.get(tv.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/quality.ts", "c = cornersOf(item, products.get(item.productId)!, polygon);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/quality.ts", "const d = products.get(i.productId)!;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)", 2],
  ["packages/scene-engine/src/layout/quality.ts", "const d = products.get(i.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/quality.ts", "const d = products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)", 2],
  ["packages/scene-engine/src/layout/quality.ts", "const kinds = layoutKinds(products.get(item.productId)!, item.anchor);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/quality.ts", "const shape = useZoneShape(item, products.get(item.productId)!, polygon);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/relations.ts", "const dims = host && input.products.get(host.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/relations.ts", "const dims = input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/relations.ts", "const guestDims = input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/relations.ts", "input.products.get(request.productId)?.categorySlug !== 'perde'", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/rules/evaluate.ts", "const slugOf = (productId: string) => ctx.input.products.get(productId)?.categorySlug ?? '';", "AI-31 rule needs: category slug only (is there a TV / dining table), never dimensions"],
  ["packages/scene-engine/src/layout/scoring.ts", "const dims = input.products.get(item.productId)!;", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "const dims = input.products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "const dims = item && input.products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "const dims = request && input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "const dims = target && input.products.get(target.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "const targetDims = target && input.products.get(target.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/scoring.ts", "td = target && input.products.get(target.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "() => footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon)),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "bd = input.products.get(b.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "bd = products.get(second.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const ad = input.products.get(a.productId),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const ad = products.get(first.productId),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const d = input.products.get(i.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const d = input.products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)", 5],
  ["packages/scene-engine/src/layout/solve.ts", "const d = input.products.get(request.productId),", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const d = input.products.get(request.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const fixture = input.fixtures.get(i.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["packages/scene-engine/src/layout/solve.ts", "const itemDims = input.products.get(item.productId);", "AI proposal: a catalogue product the AI picked, swapped or offers; plain products with no config (AI-06/AI-20)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const chosen = paints.find((candidate) => candidate.id === input.productId);", "AI-37 wall finish: a wall paint SURFACE product picked by id, not a placed item"],
  ["apps/api/src/ai/chat/design-tools.ts", "const currentCurrency = catalogue.priced.get(item.productId)?.currency;", "replace card: the current item's price currency for the price difference; reads no size"],
  ["apps/api/src/ai/chat/design-tools.ts", "const currentDims = catalogue.dims.get(item.productId);", "replace card: the current item's catalogue size shown as 'now -> new' (display only, not placement; the live fit uses the editor's computeReplacement)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const resolved = resolveRemoval({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, { itemIds: input.itemIds, targets: input.targets });", "remove card: category of each item to resolve the user's description; reads no size"],
  ["apps/api/src/ai/chat/design-tools.ts", "return { itemId: item.id, name: text(catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : 'Unavailable product')), image: images.get(item.productId) ?? null, ...(line ? { price: line.unitPrice } : {}) };", "remove card: name, image and price of removed items; reads no size", 2],
  ["apps/web/src/editor/replaceFit.ts", "const widthDeltaCm = current ? Math.round((geometricSize(product).width - geometricSize(current).width) * 100) : 0;", "replace card fit row: width change between two catalogue products for display ('20 cm wider'); the verdict itself comes from computeReplacement + validation", 2],
  ["apps/api/src/ai/chat/design-tools.ts", "const resolved = resolveWalls({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, { selectors: input.walls, wallNumbers: input.wallNumbers });", "AI-37 chat wall/target resolvers: category slug of existing items only (no size read)"],
  ["apps/api/src/ai/chat/design-tools.ts", "ctx = { room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };", "AI-37 chat wall/target resolvers: category slug of existing items only (no size read)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const ctx: ResolveContext = { room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };", "S2-S4 chat target resolvers / FIX-01 R3 group check: category slug of existing items only (name-only, no size)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const ctx: ResolveContext = { room: a.room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };", "S2-S4 chat target resolvers / FIX-01 R3 group check: category slug of existing items only (name-only, no size)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const failure = idsGroupFailure({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, [...new Set(namedIds)], turn?.userRequest, turn?.prior);", "S2-S4 chat target resolvers / FIX-01 R3 group check: category slug of existing items only (name-only, no size)"],
  ["apps/api/src/ai/propose/pipeline.ts", "const categoryOf = (item: PlacedItem) => catalog.dims.get(item.productId)?.categorySlug ?? '';", "AI-31 mixed place card: category slug only (which items are seating or dining), no size"],
  ["apps/api/src/ai/propose/pipeline.ts", "const existing = input.working.items.map((i) => catalog.dims.get(i.productId)?.categorySlug ?? '');", "AI-31 mixed place card: category slugs of the existing items to tell a mixed living + dining card, no size"],
  ["apps/api/src/ai/propose/mixed-kitchen-zoning.ts", "const categoryOf = (item: { productId: string }) => args.products.get(item.productId)?.categorySlug;", "AI-31 mixed kitchen zoning: category slug only (dining member or not), no size"],
  ["apps/api/src/ai/propose/place-mixed-dining.ts", "const categoryOf = (item: PlacedItem) => input.products.get(item.productId)?.categorySlug;", "AI-31 mixed place card: category slug only (seating or dining member), no size"],
  ["apps/api/src/ai/propose/seating-group.ts", "const slug = (i: VirtualInstance) => products.get(i.productId)?.categorySlug ?? '';", "AI-29: category slug of items or new products to detect a seating group (no size read)"],
  ["apps/api/src/ai/propose/seating-group.ts", "const slugOf = (r: LayoutRequest) => args.products.get(r.productId)?.categorySlug ?? '';", "AI-29: category slug of items or new products to detect a seating group (no size read)", 2],
  ["apps/api/src/ai/propose/seating-group.ts", "if (!inputGroup.some((i) => args.products.get(i.productId)?.categorySlug === BEDROOM_BED)) return undefined;", "AI-29: category slug of items or new products to detect a seating group (no size read)"],
  ["apps/api/src/ai/propose/seating-group.ts", "if (tv) items.push(make(tv, { parentItemId: unit.requestId }, products.get(unit.productId)?.height ?? 0));", "AI-29: height of the TV unit, a newly selected catalogue product with no item yet (virtual item)"],
  ["apps/web/src/editor/useChatPlacement.tsx", "const product = products.find((item) => item.id === productId);", "AI-37 wall finish: the fetched paint SURFACE product, not a placed item"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const cornersOf = (item: PlacedItem) => footprintCorners(footprintOf(item, products.get(item.productId)!, polygon));", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const dims = products.get(item.productId)!;", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const dims = products.get(lamp.productId)!;", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const od = products.get(other.productId);", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const sd = products.get(seat.productId)!;", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "const slugOf = (item: PlacedItem) => products.get(item.productId)?.categorySlug ?? '';", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/accentPlacement.ts", "return { litFixtureItemIds: lights, unlitFixtureItemIds: scene.items.filter((i) => { const f = args.fixtures!.get(i.productId); return f && f.fixtureType !== 'NONE' && !lights.includes(i.id); }).map((i) => i.id) };", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/bedroomScoring.ts", "const bd = input.products.get(bed.productId)!, r = bed.rotationY, bc: Vec2 = [bed.position.x, bed.position.z];", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/bedroomScoring.ts", "const d = input.products.get(w.productId)!, f: Vec2 = [Math.sin(w.rotationY), Math.cos(w.rotationY)];", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/bedroomScoring.ts", "const shapeOf = (item: PlacedItem): Vec2[] => footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon));", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/bedroomScoring.ts", "const slug = (i: PlacedItem) => input.products.get(i.productId)?.categorySlug ?? '';", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/bedroomScoring.ts", "return items.filter((i) => input.products.get(i.productId)?.categorySlug === BEDROOM_BED).length === 1;", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/diningArchetypes.ts", "const dimsOf = (input: LayoutInput, item: PlacedItem) => input.products.get(item.productId);", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/diningArchetypes.ts", "const isSolid = (item: PlacedItem) => item.anchor === 'FLOOR' && input.products.get(item.productId)?.categorySlug !== DINING_RUG;", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/diningArchetypes.ts", "if (!shape) { shape = footprintCorners(footprintOf(item, input.products.get(item.productId)!, polygon)); shapes.set(key, shape); }", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/diningArchetypes.ts", "return [...map.values()].flatMap((item) => { const dims = input.products.get(item.productId); return dims ? [{ id: item.id, item, dims }] : []; }).sort((a, b) => lexical(a.id, b.id));", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["packages/scene-engine/src/layout/seatingArchetypes.ts", "const blockers = items.filter((i) => ctx.isSolid(i) && (ctx.input.products.get(i.productId)?.height ?? 0) > opening.sillHeight - 0.1);", "AI-29 layout pass over the proposal's plain catalogue products (configured, run and hosted items are refused upstream as LOCKED_OR_UNSUPPORTED), so catalogue dims are the effective dims"],
  ["apps/api/src/ai/chat/design-tools.ts", "const currentName = current ? catalogue.priced.get(current.productId)?.name : undefined;", "AI-37 chat opening card: name of the opening's current finish product (an opening ref, not an item)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const curtained = curtainMode ? curtainedWindowIds(room!, scene!, (productId) => rows.find((row) => row.id === productId)?.width ?? null, layers) : new Set<string>();", "AI-37 curtain search: width of a catalogue curtain row, a product with no item yet (as pipeline.ts curtainWidth)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const resolved = resolveOpening({ room: { ...room, structureOpenings: [] }, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene: design.scene },", "FIX-01 Part 7 opening reference: category slug of existing items only (no size read), wall openings only"],
  ["apps/api/src/ai/chat/design-tools.ts", "const resolved = resolveOpening({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene: design.scene },", "AI-37 chat opening resolver: category slug of existing items only (no size read)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const resolved = resolveOpening({ room, items: scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene }, { openingId: q.openingId, kind: q.openingKind });", "AI-37 chat opening resolver: category slug of existing items only (no size read)"],
  ["apps/api/src/ai/chat/design-tools.ts", "const widthOf = (productId: string) => { const dims = catalogue.dims.get(productId); return dims?.categorySlug === 'perde' ? dims.width : null; };", "AI-37 curtain items are plain catalogue products (CV2-21 section 1.1: no params, config or host), so catalogue width is the hung width; same read as pipeline.ts curtainWidth"],
  ["apps/api/src/ai/chat/design-tools.ts", "if (current?.productId === product.id && report.state === 'EXACT') return fail('ALREADY_FITTED', { hint: 'That product is already fitted in this opening.' });", "AI-37 chat opening card: the opening's finish ref, not a placed item"],
  ["apps/api/src/ai/chat/design-tools.ts", "openingsCount: roomOpenings(room).length, openings: listOpenings(room, design.scene, (productId) => catalogue.priced.get(productId)?.name), ...(doors.length ? { doorsM: doors.map((door) => ({ x: round(door.x), z: round(door.z) })) } : {}),", "AI-37 chat design summary: product name of each opening's finish (an opening ref, not an item)"],
  ["apps/web/src/editor/beddingFit.ts", "return products[guest.productId];", "the catalogue product behind a guest about to be placed or placed: its category and size family; the size comes from itemDims (66-D)"],
  ["apps/web/src/editor/beddingPrefetch.ts", "const product = products[item.productId];", "the bedding guest's catalogue product: its category and family id to prefetch; no size read (66-D)"],
  // CV2-12c-2 wall targets, the table-leg zones and the tucked dining seats.
  ["apps/web/src/editor/editor.store.ts", "const walls = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(choice.product));", "the picked catalogue product of a new placement, no item yet: its size decides which walls can take it (CV2-12c-2)"],
  ["apps/web/src/editor/editor.store.ts", "const walls = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product));", "the picked catalogue product of a new placement, no item yet: its size decides which walls can take it (CV2-12c-2)"],
  ["apps/web/src/editor/editor.store.ts", "const eligible = eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product)).includes(wallIndex);", "the picked catalogue product of a new placement, no item yet: its size decides which walls can take it (CV2-12c-2)"],
  ["apps/web/src/editor/editor.store.ts", "if (!eligibleMountWalls(effectiveRoom(room, scene), geometricSize(pick.product)).includes(index)) {", "the picked catalogue product of a new placement, no item yet: its size decides which walls can take it (CV2-12c-2)"],
  ["apps/web/src/editor/three/PlacementWallTargets.tsx", "() => new Set(effective && pick ? eligibleMountWalls(effective, geometricSize(pick.product)) : []),", "the picked catalogue product of a new placement, no item yet: its size decides which walls can take it (CV2-12c-2)"],
  ["apps/web/src/editor/tableZones.ts", "const product = products[item.productId];", "table zones: the catalogue product whose model url the table draws; no size read"],
  ["apps/web/src/editor/tableZones.ts", "const itemDims = dims.get(item.productId);", "table zones: only the product kind (is this a table), no size read"],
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

/**
 * 66-E E2: `itemDims` trusts the type of its first argument to carry `fold` (optional, so a narrower object would compile and
 * silently judge a folded guest on its draped dims). No caller may pass an object literal without `fold` (or a spread), and no
 * source declares a `Pick<PlacedItem, ...>` with `'productId'`, `'config'` and `'params'` but without `'fold'`.
 */
/** Frozen by hash (`adjudication-freeze.test.ts`): it measures recorded catalogue poses, which never hold a fold. */
const FOLD_FROZEN = new Set(['packages/scene-engine/src/layout/alternatives/adjudication/adjudicate.ts']);

function foldGaps(): string[] {
  const gaps: string[] = [];
  const LITERAL = /\bitemDims\(\s*\{([^}]*)\}/g;
  const PICK = /Pick<PlacedItem,\s*([^>]*)>/g;
  for (const root of ROOTS)
    for (const path of sources(join(REPO, root))) {
      const file = relative(REPO, path).split('\\').join('/');
      if (FOLD_FROZEN.has(file)) continue;
      const text = readFileSync(path, 'utf8');
      for (const m of text.matchAll(LITERAL)) if (!/\bfold\b|\.\.\./.test(m[1]!)) gaps.push(`${file} | itemDims({${m[1]}})`);
      for (const m of text.matchAll(PICK)) if (/'productId'/.test(m[1]!) && /'config'/.test(m[1]!) && /'params'/.test(m[1]!) && !/'fold'/.test(m[1]!)) gaps.push(`${file} | Pick<PlacedItem, ${m[1]!.trim()}>`);
    }
  return gaps.sort();
}

describe('66-E E2 itemDims fold guard', () => {
  it('has no itemDims caller or item type that would ignore `fold`', () => {
    expect(foldGaps()).toEqual([]);
  });
  it('the item argument type of itemDims names `fold`', () => {
    const text = readFileSync(join(REPO, 'packages/scene-engine/src/itemDims.ts'), 'utf8');
    expect(text).toMatch(/item: Pick<PlacedItem, 'productId' \| 'config' \| 'params' \| 'fold'>/);
  });
});
