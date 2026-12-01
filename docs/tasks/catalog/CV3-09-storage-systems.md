# CV3-09 — "Dolap sistemleri": made-to-measure wardrobe and bookcase (storage engine + interior grid)

Status: spec rev 2 + independent architect review applied (§16, `CV3-09-architect-review.md`), 2026-11-16, docs only. Rev 1 was self-reviewed as an architect would
(§15); every finding is applied in this body. An independent architect review is still required before 09a starts
(AGENTS.md workflow). No code, no push.

Sources read: `origin/main` 01436e08 (CV3-00 rev 3.2, CV3-01a/01b/02/03/04 specs, `packages/scene-schema`,
`packages/scene-engine/src/{carcass,runs}`, MOD-9) and `origin/feature/cv3-01a` (HANDOFF-CV3-dilara, CV3-CD-00,
CV3-05a5/05a6, `apps/web/src/editor/Kitchen*`, `kitchen*.ts`, `packages/scene-schema/src/rateCard.ts`).
Reference images from the owner: a vendor "giyinme odası" board (module set, cam/sunta kapak, sunta / metal / cam
colours), a wardrobe door-style trend sheet, a bed headboard trend sheet (beds are out of scope, §2.3).

## 0. Owner decisions this spec relies on

| Ref | Decision |
|---|---|
| CV3-00 D2, D3, D5 | Capability on existing vendors; indicative range only; Renoda standard line first. |
| CV3-00 D9 | One run counts as one placement; its modules are free. |
| CV3-00 D10 | Run modules fade with their wall. |
| CV3-00 D11 | The CV3-09 interior grid later also serves kitchen modules (one interior system). |
| CV3-CD-00 §6 Q1/Q2 | After the kitchen: wardrobe + TV unit + vestiyer as "Dolap sistemleri" with sliding doors, in CV3-09. |
| CV3-CD-00 §6 Q3 | One `CUSTOM_PRODUCTION` capability with type tags; storage uses the tag `storage`. |
| CV3-CD-00 §6 Q9 | "Renoda tahmini, bağlayıcı değildir" range from owner-approved reference rates. |
| Owner 2026-11-16 (this task) | (1) wardrobe and bookcase are one system and one tool; (2) the interior is configurable per bay; (3) doors and drawers open and close in the editor with an animated transition; (4) decorative interior fill is visible when open; (5) finishes in the spirit of the vendor board; (6) wall treatments follow CV3-09. |

Not owned here: the AI design assistant (no AI hooks in this spec), live data and deploy, vendor quote internals
(CV3-07/08), beds.

## 1. Goal

A user picks a wall (or two or three walls), gets a made-to-measure storage wall on it, and configures it: module
widths, height up to the ceiling with a top box, hinged or sliding fronts, and for every bay an interior of shelves,
hanging rails and drawers behind doors or open. The same engine and the same tool produce a wardrobe, a bookcase, a
TV unit and a vestiyer; they differ only in template defaults and ranges. Doors and drawers open with a short
animation and show a decorative fill. A "Renoda tahmini" range updates while configuring.

## 2. Scope

### 2.1 v1 (this spec)
- Module types `STORAGE`, `STORAGE_SLIDING`, `STORAGE_CORNER`, `STORAGE_FILLER`, `STORAGE_END_PANEL` (§3.1).
- Interior grid: 1–6 bays per module, 1–8 zones per bay; zone kinds `SHELVES`, `HANG`, `DRAWERS`; zone front
  `OPEN`, `DOOR`, `GLASS` (§3.2).
- Fronts: hinged doors, sliding panels (2–4), external and internal drawers, top box.
- Front styles `flat`, `shaker`, `fluted`, `cane`; glass doors with a tint; mirror sliding panels. `arched` is
  declared in the registry and delivered by the optional part 09l (§12).
- Placement on wall runs (straight, L, U) through the existing run engine (§5).
- Templates (Renoda storage line): hinged wardrobe, sliding wardrobe, open wardrobe (walk-in), corner wardrobe,
  bookcase, TV unit (low), vestiyer, filler, end panel (§8).
- Open/close with animation, interior fill, estimate range, hub entry, phone and desktop UX.

Must-haves if time runs short: hinged wardrobe + bookcase + sliding wardrobe. TV unit and vestiyer are seed data
on the same generator and cost only template rows and card art.

### 2.2 How TV unit and vestiyer ride on the model
- **TV unit:** a low `STORAGE` module (height 0.35–0.60 m, depth 0.35–0.50 m, 1–4 bays, zones `SHELVES` open or
  `DRAWERS`). Tall side units are ordinary `STORAGE` modules in the same run; runs already allow mixed heights.
- **Vestiyer:** a shallow `STORAGE` module (depth 0.30–0.40 m) whose default interior is drawers below, an open
  `HANG` zone and a closed top zone.
- Wall-hung parts (floating upper shelves, hook panel, TV back panel) need a wall-run mounting height that
  kitchens take from `wallUnitBottom`; they are later (§2.3) and the back panel belongs to wall treatments.

### 2.3 Later (not in this spec)
`STORAGE_WALL` (wall-hung units), storage that stands free of a wall (room-divider bookcase, island), `SHOE`,
`PULLOUT`, vanity niche and lighting zones, hooks, curved carcasses, sloped (under-stair) tops, per-zone depth,
vendor-own storage lines, interior grid on kitchen modules (D11: reuse §3.2 and §4.1 as is), drawings and cut
lists (CV3-10), quote flow (CV3-07/08), beds and headboards, loose bedroom pieces of the vendor board (şifonyer,
ada, puf, komodin, yatak) which are ordinary catalogue products.

**Hand-off after CV3-09:** wall treatments (slat panels, then boiserie; CV3-CD-00 §2.2 class B). They take the
next capability key (`custom-furniture-v4`; CV3-CD-00 pencilled `v3`, which this spec uses) and reuse the Part
format, the hub registry (§7.1), the instancing helper (§7.5) and the storage rate-card shape (§7.6).

## 3. Data model (additive)

### 3.1 Module types
`ConfigModuleTypeSchema` (`packages/scene-schema/src/configTemplates.ts`) and the Prisma enum `ConfigModuleType`
gain five values. All are `FLOOR` in `CONFIG_MODULE_ANCHOR`.

| Value | What | Envelope |
|---|---|---|
| `STORAGE` | Grid carcass with bays and zones; hinged doors, drawers or open. Any height. | W × H × D; plinth zone, no worktop zone |
| `STORAGE_SLIDING` | Grid carcass behind 2–4 sliding panels on two tracks | as above; depth includes the track zone |
| `STORAGE_CORNER` | L carcass, two legs | width = leg A length, depth = leg B length (CV3-02 corner rule) |
| `STORAGE_FILLER` | Scribe strip between a module and a wall, full height | W 0.03–0.15 m |
| `STORAGE_END_PANEL` | Visible side panel, floor to top | W = panel thickness |

Naming differs from CV3-00 §4.1 ("STORAGE later: BOOKCASE, TV_UNIT, WARDROBE"). Reason: the owner's directive 1.
A module type names a generator; "wardrobe" or "bookcase" is a template preset. A separate filler and end-panel
type (instead of reusing `FILLER`/`END_PANEL`) keeps every "is this a storage member?" test a pure function of
the module type, with no line lookup and no API change.

`export const STORAGE_MODULE_TYPES` and `isStorageModuleType(type)` live next to the schema.

### 3.2 Scene: `PlacedItem.config.interior`
`PlacedItemConfigSchema` gains one optional strict field. Nothing else in the scene changes: storage reuses
`config`, `runId`, `runOffset` and `kitchenRuns` as they are.

```ts
// packages/scene-schema/src/storageInterior.ts  (new; imported by index.ts and configTemplates.ts)
export const STORAGE_BAYS_MAX = 6;
export const STORAGE_ZONES_MAX = 8;
export const StorageZoneKindSchema = z.enum(['SHELVES', 'HANG', 'DRAWERS']);
export const StorageZoneFrontSchema = z.enum(['OPEN', 'DOOR', 'GLASS']);

export const StorageZoneSchema = z.object({
  kind: StorageZoneKindSchema,
  /** Clear height in whole millimetres. Absent on exactly one zone of a bay: that zone takes the rest. */
  h: z.number().int().min(100).max(3000).optional(),
  /** SHELVES: shelves inside the zone, 0..8 (0 = an empty compartment). DRAWERS: drawers, 1..5. HANG: absent. */
  n: z.number().int().min(0).max(8).optional(),
  front: StorageZoneFrontSchema.default('DOOR'),
}).strict();

export const StorageBaySchema = z.object({
  /** Clear width in whole millimetres. Absent = an equal share of what the fixed bays leave. */
  w: z.number().int().min(200).max(1500).optional(),
  /** Bottom to top. */
  zones: z.array(StorageZoneSchema).min(1).max(STORAGE_ZONES_MAX),
  /** Hinge side of a single-leaf door of this bay. */
  hinge: z.enum(['L', 'R']).optional(),
}).strict();

/** Left to right. */
export const StorageInteriorSchema = z.object({ bays: z.array(StorageBaySchema).min(1).max(STORAGE_BAYS_MAX) }).strict();

// index.ts
PlacedItemConfigSchema += { interior: StorageInteriorSchema.optional() }
```

Rules (Zod shape only above; these are `resolveConfig` rejections, never clamps, §4.2):
- Units are integer millimetres so that two clients never disagree on rounding; the engine converts to its 0.1 mm
  grid.
- Per bay exactly one zone has no `h`. All bays without `w` share the remainder equally; at least one bay has no
  `w`.
- `DRAWERS` with `front: 'OPEN'` are external drawers (visible fronts with handles). `DRAWERS` with `DOOR` or
  `GLASS` are internal drawers behind the door (lower fronts, no handle, a finger gap).
- `STORAGE_SLIDING`: the panels cover every zone, so every `front` must be `OPEN` (the editor writes it so).
- `STORAGE_CORNER`: exactly two bays (leg A, leg B); all fronts `OPEN` or all `DOOR`.
- `STORAGE_FILLER`, `STORAGE_END_PANEL`: `interior` must be absent.
- Size bound (§16 R5): at most 24 zones per module (`STORAGE_ZONES_TOTAL_MAX`); `validateScene` refuses a serialised `interior` above
  1.5 kB (`CONFIG_INVALID`, reason `interior-shape`; 09a also refuses both in `StorageInteriorSchema`). The run member limit (60) and run limit (8) are unchanged.
  What the per-module bound buys (measured in 09a, `payload.test.ts`): 60 worst-case storage members plus the 8 runs of the CV3
  worst case and 100 captured edits stay under `DESIGN_BODY_LIMIT` (192 kB) − 32 kB. It does **not** hold for 60 worst interiors
  plus the full CV3 worst case (192 ordinary placements, 60 appliance guests, 150 edits): about 237 kB, above the body limit.
  Such a save is refused by the body limit (413), not by `validateScene`. No cheap per-scene budget fixes it (the CV3 worst
  case alone leaves under 10 kB for interiors); see Q11.
- The editor always writes `interior` explicitly when it creates a storage module (the template default,
  materialised), so a storage scene always needs the new capability (§3.5). The engine still accepts an absent
  `interior` and reads the revision's default.

### 3.3 Options (declared per revision; no schema change)
All other choices are declared options in `config.options` and finish ids, exactly like kitchen modules. New
well-known keys (engine registry, §4.3):

| Key | Type / values | Read by | Meaning |
|---|---|---|---|
| `frontStyle` | enum `flat`, `shaker`, `fluted`, `cane`, `arched` | STORAGE, SLIDING, CORNER | Door, drawer-front and panel style |
| `glassTint` | enum `clear`, `bronze`, `fume` | STORAGE, SLIDING | Tint of `GLASS` fronts and glass sliding panels |
| `metal` | enum `chrome`, `black`, `bronze` | all but filler/end panel | Colour of rails, tracks, glass-door frames |
| `topBox` | integer mm, values `0, 300, 350, …, 600` | STORAGE, SLIDING, CORNER | Height of the top box; 0 = none |
| `panels` | integer `2, 3, 4` | SLIDING | Sliding panel count |
| `panelMix` | enum `same`, `alt-mirror`, `alt-glass` | SLIDING | Every second panel a mirror or tinted glass |
| `legDepth` | integer mm, one declared value, 300-800 | CORNER | Envelope depth of each leg |
| `decor` | enum `auto`, `none` | STORAGE, SLIDING, CORNER | Decorative interior fill (§7.5); not priced |

Finish ids stay `frontFinish`, `handle`, `carcass` from the line's option catalogue. `ConfigLineOptionsSchema`
and the finish fields of `config` are **not** extended: both are `.strict()`, and a new key in a line read would
make a stale client fail to parse the kitchen line. Metal colour and glass tint are therefore declared options
whose values map to engine material keys (`metal.<value>`, `glass.<value>`), with labels in the web i18n. They
are not priced by tier (§7.6). Revisit only when vendor-own lines need their own metal or glass catalogue.

### 3.4 Template revision payload version 2
`ConfigRevisionPayloadV1Schema` forbids `layout`. Storage needs declared interior bounds, so:

```ts
export const ConfigRevisionPayloadV2Schema = ConfigRevisionPayloadV1Schema.extend({
  interior: z.object({
    bays: z.object({ min: int 1..6, max: int 1..6 }).strict(),
    bayWidth: z.object({ min: mm, max: mm }).strict(),          // clear width, mm
    zonesMax: int 1..8,
    zoneKinds: z.array(StorageZoneKindSchema).min(1),
    fronts: z.array(StorageZoneFrontSchema).min(1),              // SLIDING: ['OPEN']
    default: StorageInteriorSchema,                              // used when a config has no interior
  }).strict().optional(),
}).strict();
configRevisionPayloadSchemaFor(2) → V2;  CONFIG_PAYLOAD_VERSION stays 1 for kitchen templates.
```
- (§16 R9) `configRevisionPayloadSchemaFor` returns `ConfigRevisionPayloadAnySchema | undefined` (V1 | V2), every caller
  is updated; the admin write path uses `configPayloadVersionFor(moduleType)` (2 for the three storage carcass types).
- The admin API writes version 2 only for a template whose module type is `STORAGE`, `STORAGE_SLIDING` or
  `STORAGE_CORNER`, and then `interior` is required. Kitchen revisions keep version 1 byte for byte.
- Write-time checks (extend `configRevisionPayloadIssues` for v2): `bays.min ≤ bays.max`, `bayWidth.min ≤ max`,
  the default passes its own bounds, and the default configuration is feasible (engine, as today).
- A client that does not know version 2 gets `undefined` from `configRevisionPayloadSchemaFor`, has no revision
  for the template and draws the proxy box (existing behaviour).

### 3.5 Capability key and feature flag
- New scene capability **`custom-furniture-v3`**: required when any item has `config.interior`.
  `requiredSceneCapabilities` adds `interior = scene.items.some((i) => i.config?.interior !== undefined)`; such a
  scene needs `v1` and `v3`.
- Server enforcement is not registry-driven (§16 R3): `designs.service.ts` gets `SCENE_FEATURE_CHECKS['custom-furniture-v3'] = 'assertCustomStorage'`: a new or changed item whose template's module type is a storage type, or a new/changed `interior`, needs the flag (422 `FEATURE_DISABLED`); unchanged stored content stays saveable. The web learns the flag from `DesignDetail.features.customStorage`.
- New flag **`CUSTOM_STORAGE_ENABLED`** (server env + web, default off). `FeatureFlagKey` gains it and
  `SCENE_CAPABILITY_FLAGS['custom-furniture-v3'] = 'CUSTOM_STORAGE_ENABLED'`. The env schema refuses
  `CUSTOM_STORAGE_ENABLED=true` with `CUSTOM_FURNITURE_ENABLED=false` at boot. Precedent: CV3-CD-00 §3 ("one flag
  per type"), MOD-1a §2.3.
- Vendor capability tag for later matching (CV3-07): `capabilityKinds` value `storage`. Nothing to build here.

### 3.6 Compatibility with older clients
| Client | Behaviour |
|---|---|
| Web bundle without v3, storage scene | `PlacedItemConfigSchema` is strict, so the scene fails to parse; the editor shows its existing "update required" state. It cannot save anyway (409 `SCENE_CAPABILITY_REQUIRED`). Same class as `KitchenRun.worktop` in CV3-04. |
| Web bundle without v3, kitchen scene | Unchanged. Line reads of kitchen lines carry no new key; kitchen revisions stay payload version 1. |
| Stale kitchen palette | Reads `GET /config-lines/renoda-standart` only; storage templates are on another line and never appear. |
| Mobile WebView | Loads the server-served web page, so it follows the web deploy. Native screens do not read scenes. |
| Public share / copy | No new rule: `interior` travels inside `config`. Share filtering of run-owned items is unchanged. |
| Server rollback | API first; no rollback below the build that knows v3 once a v3 scene is stored (CV3-00 §9 rule). |
| `RateCardV1` | `modules` is `z.record(ConfigModuleTypeSchema, …)`; in Zod 4 an enum-keyed record is exhaustive, so parsing (at import) fails when the enum grows, refine or not. 09a adds `KitchenModuleTypeSchema` and keys `modules` and its refine by it, in the same commit as the enum, after `feature/cv3-01a` is on `main` (§16 R1). |

## 4. Engine (`packages/scene-engine`)

New folder `src/storage/`: `constants.ts`, `interior.ts`, `parts.ts`, `motion.ts`, `fill.ts`, `plan.ts`,
`index.ts`. Pure TypeScript, no three.js, deterministic, integer 0.1 mm geometry as CV3-02a.

### 4.1 Shared builder (refactor first)
`carcass/parts.ts` keeps `Builder`, `frameOf`, `cells`, `single`, `stacked`, `equal`, `carcassBox`, `shelves`,
`handleFor`, `doors`, `drawers`, `standalone` private. Move them to `carcass/builder.ts` and export them; the
kitchen generators import from there. This is a pure move: the kitchen golden snapshots must not change by a
byte.

### 4.2 Interior resolution (`storage/interior.ts`)
```ts
interface ResolvedZone { key: string;  /* `b${bay}z${zone}`, 1-based */ kind; front; n: number;
                         y0: number; y1: number; /* clear span, units */ }
interface ResolvedBay  { index: number; x0: number; x1: number; zones: ResolvedZone[]; hinge: 'L' | 'R' }
interface ResolvedInterior { bays: ResolvedBay[]; topBox: [number, number] | null }

resolveInterior(input: { moduleType, declared: PayloadV2['interior'], interior: StorageInterior | undefined,
                         clearW: number, clearH: number, panelT: number })
  : { ok: true, interior: ResolvedInterior } | { ok: false, issues: CarcassIssue[] }
fitInterior(interior, from: {clearW, clearH}, to: {clearW, clearH}, declared): StorageInterior
```
- Clear width = envelope width − 2 sides − (bays − 1) vertical dividers. Clear height = carcass inner height
  below the top box. Zone boundaries are fixed horizontal divider panels (thickness `panelT`), which are taken
  out of the clear height before zones are laid out.
- Rejections (`CarcassIssueReason` additions, surfaced as `CONFIG_INVALID` with `details.reason`):
  `interior-shape` (bay count or bay width outside the declared range, more zones than `zonesMax`, zero or two
  remainder zones, widths do not sum), `zone-kind` (kind not offered), `zone-front` (front not offered, or the
  §3.2 sliding/corner rule), `zone-height` (a zone below its minimum or the remainder ≤ 0), `zone-count` (`n`
  missing or out of range for the kind).
- Minimum clear heights (`storage/constants.ts`): `SHELVES` `(n + 1) × 0.12 + n × panelT` (shelf pitch ≥ 0.12 m
  as CV3-02); `HANG` 0.80 m; `DRAWERS` `n × 0.12` and at most `n × 0.32`.
- `fitInterior` is what the editor calls before it commits a width, height or top-box change: fixed `h` and `w`
  values scale proportionally, are rounded to millimetres, and the remainder zone and bays absorb the rest. If
  the result still fails `resolveInterior`, the editor refuses the resize with the issue text. The server never
  calls it (reject, never clamp: CV3-00 §4.2).
- `resolveConfig` gains the interior step for storage module types and returns the resolved config with
  `interior` filled from the revision default when absent.
- As built in 09b1: `resolveInterior` takes its sizes in 0.1 mm units (`clearW` between the sides, `clearH` between the bottom and
  top panel below the top box; dividers are taken out inside) and returns spans relative to that clear box; `storageClearOf`
  derives the clear box from the envelope. The 09a size bound (`storageInteriorSizeIssues`) is mapped to `interior-shape`.
  `resolveConfig` rejections read `interior.<reason>` (reason `infeasible`), like `carcass.<reason>`. `partsToMeshSet` returns
  `{ meshes, partRanges }`; `partsToMeshData(parts, filter?)` is its `meshes`. A corner's two legs are provisional until 09c.

### 4.3 Registry
`WELL_KNOWN_OPTIONS` gains the §3.3 keys with their module types; `CarcassVariant` gains `storage`,
`storage-sliding`, `storage-corner`, `storage-filler`, `storage-end-panel`; `carcassVariantOf` maps the five
module types; `CARCASS_VARIANT_OPTIONS` lists the keys each reads. `wellKnownOptionIssues` then refuses a wrong
declaration at write time, as for kitchens. `CarcassInput` gains `interior?: ResolvedInterior`.

### 4.4 Part format additions (CV3-02 format, additive)
```ts
PartRole     += 'HANGING_RAIL' | 'DRAWER_BOX' | 'SLIDING_PANEL' | 'TRACK' | 'MIRROR'
MaterialSlot += 'metal'                       // rails, tracks, glass-door frames; MATERIAL_SLOTS has 5 entries
Part         += { zone?: string,              // resolved zone key, or 'top' for the top box; absent = shell
                  group?: string }            // motion group key (§4.7); absent = static
```
- Kitchen parts carry neither new field and never use `metal`, so kitchen meshes, budgets and goldens are
  unchanged.
- `Part.visible` (reserved in CV3-02 for drawer boxes) is now used: `DRAWER_BOX` parts are `visible: false`.
  They are in the Part list (future cut list) and are drawn only while their motion group is open (§7.4).
- `partsToMeshData(parts, filter?)` gains an optional predicate (replacing the `visible` test; default `p => p.visible`) so the web can build the closed, static and
  per-group meshes from one Part list. It also returns per slot `partRanges: {key, start, count}[]` (triangle ranges) so a raycast `faceIndex` resolves to a part key and its `Part.group` (§16 R6).

### 4.5 Generators (`storage/parts.ts`)
Common shell: sides, bottom, top, back (`backT`), plinth zone `[0, plinthH]` (drawn by the run when `inRun`),
vertical bay dividers, zone divider panels, optional top box (a second compartment across the full width between
`H − topBox` and `H`, with its own bottom panel and one door set per bay).

| Variant | Parts |
|---|---|
| `storage` | Shell + per zone: `SHELVES` → `n` shelves at equal pitch (`shelf-b1z2-1`); `HANG` → one `HANGING_RAIL` (metal, 25 × 15 mm bar) 80 mm under the zone top; `DRAWERS` → `n` drawer fronts, each with a hidden `DRAWER_BOX` set (two sides, back, bottom). Fronts per bay: consecutive zones with the same `DOOR` or `GLASS` front share one door set (one leaf up to 0.60 m clear bay width, two above); `OPEN` zones have none. Glass doors = frame (metal slot, 20 mm) + `GLASS_PANE`. Handles from `handleFor`, placed at 1.05 m above the floor for doors taller than 1.4 m. |
| `storage-sliding` | Shell with the carcass front set back by `SLIDING_TRACK_ZONE` (0.085 m); `panels` × `SLIDING_PANEL` alternating on the front and back track with a 25 mm overlap; top and bottom `TRACK` (metal); `panelMix` turns every second panel into a `MIRROR` or tinted glass panel in a 20 mm metal frame; an edge grip (`HANDLE`, metal) per panel. Interior as `storage`, all zones open behind the panels. |
| `storage-corner` | The CV3-02 `cornerL` L carcass at `legDepth`, plinth to top; each leg's zones as `storage` (shelves stop at the leg boundary; the rail of a `HANG` zone runs along its leg); fronts: none (`OPEN`) or one hinged leaf per leg (two independent leaves, not a linked bi-fold), split at the top box. Open L corner only: no blind-corner variant in v1 (a blind corner needs a run-side filler and a blind panel; revisit with 09d run corners). |
| `storage-filler` | CV3-02 `fillerStrip`, plinth to top. |
| `storage-end-panel` | One carcass panel, floor to top. |

Front styles (`frontStyle`), box-only geometry:
- `flat`: one panel. `shaker`: four frame members (70 mm) proud of a 6 mm recessed panel. `cane`: the shaker
  frame with the recessed panel flagged `Part.inset` (drawn with the cane look, `front-inset`; a flag, not a key convention
  or a new slot: the web maps it, §7.3). `fluted`: one panel; the relief is a material effect
  (§7.3), not geometry, to keep triangles flat. `arched`: as `flat` until part 09l adds an arch profile.
- Mirror and glass sliding panels ignore `frontStyle`.

Feasibility (`storage/constants.ts`):
| Constant | Value | Rule |
|---|---|---|
| `STORAGE_DOOR_MAX_H` | 2.40 m | A hinged door set taller than this is `front-height`; the fix is a top box or an `OPEN`/split zone. Replaces the kitchen `FRONT_MAX_H` (1.4 m) for storage variants only. |
| `DOOR_LEAF` | 0.25–0.60 m | unchanged (CV3-02) |
| `SLIDING_PANEL_W` | 0.55–1.25 m | `panel-width` when `W / panels` (plus overlap) is outside |
| `SLIDING_PANEL_MAX_H` | 2.70 m | `front-height` above it; fix = top box |
| `TOP_BOX` | 0 or 0.30–0.60 m | `top-box` when the box leaves less than 1.20 m below it |
| `STORAGE_BAY_W` | 0.20–1.50 m clear | hard engine bound under the template's `bayWidth` |

Every panel stays inside the envelope; handles and sliding grips may stand proud by `HANDLE_OVERHANG_MAX`.

### 4.6 Placement: wall runs, not single units
Decision: **storage modules are members of the existing runs (`SceneDocument.kitchenRuns`), one module per
`PlacedItem`.** A wardrobe wall is a run; a single bookcase is a run with one member and an `inset`.

Why runs:
- Everything the kitchen already solved applies unchanged: wall identity and reflow on room edits
  (`applyRunPoses`), snap and ripple along the wall, fillers for gaps, L and U corners with the ± 5° rule,
  door and window conflicts, fade with the wall (D10), one placement per run (D9), the continuous plinth, share
  and copy rules, and the editor shell on `feature/cv3-01a` (wall pick, plan picker, module sheet, replace
  picker, estimate chip).
- Made-to-measure storage is fitted between walls; workshops build it as carcass modules of one or two doors
  plus scribe fillers, which is exactly the run model.
- No new scene collection and no new capability beyond `interior`.

Why not one placed unit with all bays inside: it would duplicate run reflow, corners and opening checks inside a
single item, cap the wall at `CONFIG_DIMENSION_MAX.width` (6 m), make L/U walk-ins a special case and give the
kitchen (D11) nothing to reuse. Sliding fronts are the one thing that spans bays, so `STORAGE_SLIDING` is a
multi-bay module (up to 3.6 m, 2–4 bays) instead of a run-level part.

Cost of the decision, accepted: storage always stands on a wall or interior-wall face in v1 (§2.3), and the
field is still called `kitchenRuns`. The name is internal; no rename (a rename would be a breaking scene change).

Run integration (`runs/structural.ts`, `runs/issues.ts`, `runs/corners.ts`, `runs/parts.ts`):
- `BASE_RUN_TYPES` gains the five storage types (floor runs, `kind: 'BASE'`). No storage type joins a `WALL` run.
- A run is a **storage run** when its line kind is `STORAGE` (`ConfigLine.kind`, carried on the run entry; §16 R10); with no known template the run derives no parts. `RUN_LINE_MIXED` (existing)
  already forbids kitchen and storage templates in one run, because they are on different lines.
- A storage run derives **no worktop and no cornice**. `worktop` or `cornice` set on a storage run is
  `RUN_PART_INVALID` (reason `not-applicable`). The plinth is derived as today over every member with a plinth
  zone; its height is the storage line's `plinthH`.
- Tall/base predicates: `isTall` already falls back to `height > FLOOR_TALL_MIN_HEIGHT`; the base-family test
  must exclude storage types (they have no worktop zone). A low storage member under a window is checked
  against its own height: sill lower than the module top → `RUN_OPENING_CONFLICT` (existing code, same message
  key with a storage text, §7.7). A storage member taller than the sill → `WALL_UNIT_OVER_WINDOW` is not used;
  it is `RUN_OPENING_CONFLICT`.
- Corners: `CORNER_FAMILY`, `isLCorner`, the corner-side helper and `CORNER_TYPES` gain `STORAGE_CORNER` (an L
  corner at the run start, like `BASE_CORNER_L`). Leg depths come from the member (`legDepth`), not from
  `BASE_LEG_DEPTH`: every place that reads that constant for a corner member must read the member's own leg
  depth (the implementer lists them in the 09d report).
- Envelope: `carcassEnvelope` returns `worktop: null` and `plinth: [0, P]` for all storage types.

### 4.7 Height, ceiling and top box
- `fitToCeiling(entry, config, headroom): { config } | { refusal }` (pure, `storage/plan.ts`): sets `height` to
  `headroom − CEILING_FIT_GAP` (0.004 m); when the door (or sliding panel) would exceed its maximum, it sets the
  smallest declared `topBox` that brings the door within the maximum; then `fitInterior`. Refusal when the
  height leaves the template range or no declared top box works.
- `headroom` is the minimum clear height over the module footprint from the existing ceiling helpers
  (`localCeilingOver(room, item, size)` in `ceilingFit.ts`, review R11; `headroom.ts` holds only constants). A sloped or
  stepped ceiling therefore fits to its lowest point. No scribe-to-ceiling part in v1; the request text says
  "ölçü ve uygulama keşifte doğrulanır".
- The existing ceiling validation applies to storage members like any item. Verify with a test that a member
  fitted with the 4 mm gap raises no ceiling issue.

### 4.8 Validation codes
Reused unchanged: `CONFIG_INVALID` (with the new reasons of §4.2 and §4.5), `CONFIG_REQUIRED`,
`CONFIG_REVISION_RETIRED`/`STALE`, every `RUN_*` and `CORNER_*` code, `RUN_LINE_MIXED`, `RUN_ITEM_LIMIT`.

New:
| Code | Severity | Rule |
|---|---|---|
| `STORAGE_FRONT_BLOCKED` | WARNING | A hinged door leaf (a corner's leaves included) or an external drawer cannot open: the swing rectangle (leaf width × leaf width in front of the leaf, or drawer width × 0.45 m) overlaps a wall, a structure or a FLOOR item taller than 0.15 m that is not a member of the same run. Computed from static geometry, **never from the editor's open state**. `details: { runId, zone }`. Sliding panels never raise it. |

Explicit non-rules: open doors and drawers never change the envelope, `itemDims`, `ITEM_OVERLAP`, walkway or any
other check (§7.4 I1).

### 4.9 Motion groups (`storage/motion.ts`)
As built in 09c (Rev 2; replaces the first sketch). All lengths are 0.1 mm units, like the Part list.
```ts
type MotionKind = 'HINGE' | 'SLIDE' | 'PULL';
interface MotionGroup {
  key: string;                 // the Part.group: 'door-b1-1', 'top-b2-1', 'drawer-b1z1-2', 'panel-2'
  kind: MotionKind;
  partKeys: string[];          // fronts, their handles and grips, glass, frame members, drawer boxes
  zones: string[];             // zone keys this group uncovers (door: its front set; panel: the bays whose centre it is the front-most panel over)
  pivot?: [number, number];    // HINGE: vertical hinge axis (x, z) at the leaf's hinge edge, back face
  sign?: 1 | -1;               // HINGE: rotation.y = sign * angle swings the free edge to the front of the leaf (-1 side L, +1 side R)
  maxAngle?: number;           // HINGE: radians, 95°
  travel?: number;             // PULL: along +Z, min(0.75 x drawer box depth, 0.40 m)
  track?: 0 | 1;               // SLIDE: 0 = front track (odd panels), 1 = rear track (even panels)
  range?: [number, number];    // SLIDE: allowed X offsets, min <= 0 <= max; bounded by the sides and by the next panel on the same track
  strideLeft?: number | null;  // SLIDE: x0 distance to the left / right neighbour (other track); null at the ends
  strideRight?: number | null;
}
storageMotion(layout: Pick<CarcassLayout, 'parts'>, interior?: ResolvedInterior): MotionGroup[]  // [] for filler, end panel, all-open modules
slidingPose(groups, exposedBay: number | null): Record<groupKey, number>                       // X offset per SLIDE group, 0 = at rest
```
- The generators set `Part.group` and `Part.motion` (`hinge` with `side`, `slide` with `travel`, `track` with `track`, `min`, `max`);
  `storageMotion` only reads the Part list, so geometry and motion never disagree. Order is stable (Part order: bays left to
  right, bottom to top). Without `interior`, `zones` are the Part `zone` tags only (a sliding panel then uncovers nothing).
- A corner's two leaves are two independent `HINGE` groups (`door-b1-1` on a Z plane, `door-b2-1` on an X plane, hinged at
  its front end); there is no linked bi-fold group and no 170° leaf in v1.
- Sliding panels cannot all be open at once. `slidingPose` exposes one bay: the panel listing `b<bay>z1` in `zones` (the
  front-most panel over the bay centre) moves towards its neighbour on the other track, right first, else left, by one stride
  or as far as its `range` allows (with 3-4 panels the next panel on its own track stops it `SLIDING_OVERLAP` short); all
  other panels stay. 09g animates `position.x += offset` for every part of the group.
- Kitchen modules return `[]` in v1. The function is variant-agnostic on purpose: giving kitchen doors a `group`
  later needs no new mechanism (D11).

### 4.10 Interior fill (`storage/fill.ts`)
```ts
interface FillInstance { kind: 'BOX' | 'GARMENT'; zone: string;
                         positionMm: [x, y, z]; sizeMm: [w, h, d]; tint: number /* palette index 0..15 */;
                         rotYDeg: 0 | 90; rotZDeg: number }
storageFill(layout: { parts: Part[] }, interior: ResolvedInterior, seed: string,
            options?: { decor?: 'auto' | 'none'; caps?: { box?: number; garment?: number } /* default 160, 24 */ }): FillInstance[]
```
- Deterministic: a small seeded PRNG (mulberry32) keyed by `seed = item.id` and the zone key. The same item
  shows the same fill on every device and reload. Changing a zone re-rolls only that zone.
- `SHELVES` cells: by a seeded pick per cell — a row of books (boxes 18–45 mm thick, 180–260 mm high, standing,
  sometimes a leaning last book or a lying stack), folded stacks (boxes 250 × 60–180 × 350 mm) in modules at
  least 0.45 m deep, a storage box, or empty (about one cell in five stays empty). Depth ≤ 0.40 m prefers books;
  deeper prefers folded stacks and boxes.
- `HANG` zones: garments on the rail every 55–90 mm, 60 % of the rail used, lengths 0.6–1.1 m clipped to the
  zone.
- `DRAWERS`: no fill in `storageFill` (v1). One folded-stack box per pulled-out drawer needs the open pose and is deferred to 09g (counted in the cap there).
- Caps are per module and independent of the device, so the layout is identical everywhere; when a cap is
  reached, later zones (top first) stay empty. `decor: 'none'` returns `[]`.
- Not catalogue products, not Parts, not in the cut list, not priced, not selectable, never in validation.

### 4.11 Auto-fill plan (`storage/plan.ts`)
`planStorage(request): StoragePlan | refusal` — the storage counterpart of the kitchen plan the tool previews.
Input: run frame(s), the free span on each wall (openings and existing runs removed, by the kitchen planner's exported span helpers from `runs/plan.ts`, not a copy; §16 R7),
the chosen preset (template seed keys), target height. Output: members with `runOffset`, width and config.
- Hinged/bookcase/vestiyer preset: `n = ceil(span / templateMaxW)` modules of equal width rounded down to the
  millimetre, two bays per module when the width exceeds 0.60 m; a remainder inside `FILLER_RANGE`
  (0.03–0.15 m) becomes a `STORAGE_FILLER` at the wall end, a smaller one is spread into the widths.
- Sliding preset: one `STORAGE_SLIDING` up to 3.6 m with panels = `clamp(round(W / 0.9), 2, 4)`; a longer span
  gets two equal modules.
- TV preset: one low module centred on the span, width `min(span, 2.4 m)`.
- L and U: a `STORAGE_CORNER` at each linked vertex when the angle is within tolerance, else fillers (the
  kitchen rule).

## 5. Reference price (`runs/referencePrice.ts`, on `feature/cv3-01a` until merged)
`referencePrice` gains storage lines per module; the scene, the client-only rule and the AST guard are unchanged
(HANDOFF §7.6: the estimate never enters save, share or inquiry payloads). Quantities come from the Part list:

| Line | Quantity | Rate key (§7.6) |
|---|---|---|
| Carcass | elevation area W × H (m²) × depth factor | `carcassPerM2Kurus[carcass tier]`, `shallowFactorBp` when D ≤ 0.45 m |
| Module base | 1 | `modules[moduleType].baseKurus` |
| Fronts | area of DOOR / drawer-front / SLIDING_PANEL parts (m²) | `tiers.frontFinish[tier].perM2Kurus` × `frontStyleBp[style]` (glass, mirror: `glassPerM2Kurus`, `mirrorPerM2Kurus`) |
| Sliding system | panels; track metres | `slidingPerPanelKurus`, `slidingTrackPerMKurus` |
| Interior | shelves (count × bay width m), rails (m), drawers (count) | `shelfPerMKurus`, `railPerMKurus`, `drawerKurus` |
| Handles | pieces or metres | `tiers.handle` (kitchen shape) |
| Plinth | run metres | `plinthPerMKurus` |
| Filler / end panel | height m / area m² | `fillerPerMKurus`, `endPanelPerM2Kurus` |

Decorative fill, metal colour and glass tint do not change the price.

## 6. API (`apps/api`)
- **Migration** (forward-only, `lock_timeout`): `ALTER TYPE "ConfigModuleType" ADD VALUE` × 5 (own migration in 09a,
  values not used in the same transaction; MOD-9 precedent). In 09f: a second reserved category leaf `dolap-modulu`
  ("Dolap modülü", hidden, under `depolama`); `CREATE OR REPLACE` of **both** `config_module_category_guard` and
  `config_template_consistency` (which hard-codes `mutfak-modulu`) with the kind→leaf map `KITCHEN → mutfak-modulu`,
  `STORAGE → dolap-modulu`, same constraint names (§16 R4).
- `packages/scene-schema`: `CONFIG_MODULE_CATEGORY_SLUGS = { KITCHEN: 'mutfak-modulu', STORAGE: 'dolap-modulu' }`;
  `CONFIG_MODULE_CATEGORY_SLUG` stays exported as the kitchen value. `isReservedCategorySlug` and the vendor,
  CSV, importer and worker refusals (`reserved-category.ts`, `vendor-products.controller.ts`,
  `vendor-imports.service.ts`, `apps/worker/src/catalog-import/reserved-categories.ts`, `apps/web/src/editor/costOf.ts`)
  accept both. A template's category must be the leaf of its line's kind.
- **Admin config-lines API**: accepts payload version 2 for storage module types (§3.4), runs the v2 write
  checks and the default-configuration feasibility through the engine. Storage flag off → storage templates are
  not creatable and not listed publicly.
- **Design save / check**: `validateScene` already runs `resolveConfig` per item; with the engine change it
  validates `interior`. Capability guard and flag guard through the registry (§3.5). No new endpoint.
- **Reads**: `/config-templates/revisions` returns `payloadVersion` 2 rows as stored; `/config-lines/:slug`
  works for the storage line; the public line read is hidden while `CUSTOM_STORAGE_ENABLED` is off.

## 7. Web (`apps/web/src/editor`)

Depends on the kitchen editor of `feature/cv3-01a` being on `main` (CV3-05a5/05a6). The storage tool reuses
that shell; it does not fork it.

### 7.1 Entry: the "Özel tasarım" hub
- The menu entry "Özel tasarım" (CV3-05a6 F4) today opens the kitchen sheet. It now opens **`CustomDesignHub`**
  (a sheet): cards **Mutfak**, **Gardırop**, **Kitaplık**, **TV ünitesi**, **Vestiyer**, and "yakında" cards
  for Duvar paneli and Lambri. One-line promise and "tahmini aralık" hint per card; 44 px targets; a vertical
  list at phone width.
- Registry `customDesignTypes.ts` (client constant in v1; CV3-CD-00 sketched a server list, which can replace it
  without UI change): `{ key, group, tool: 'kitchen' | 'storage', preset?, flag, cardArt }`. A card shows only
  when its flag is on. With only the kitchen flag on, the entry opens the kitchen sheet directly, as today.
- "Tasarımımdaki özel işler": the hub lists the scene's runs (kitchen and storage) with a tap to select.
- The existing catalogue-branch card "Mutfak tasarla" stays; add "Dolap tasarla" under `depolama`.

### 7.2 Tool flow and store
1. Card → preset (`wardrobe-hinged`, `wardrobe-sliding`, `wardrobe-open`, `bookcase`, `tv`, `vestiyer`).
2. **Wall pick**: the kitchen's target step (`KitchenTargetList`, `KitchenTargetChips`, `KitchenPlanPicker`)
   with storage copy: one wall, or L / U for wardrobes and bookcases.
3. **Preview and create**: `planStorage` (§4.11) drawn with `KitchenGhost`; "Oluştur" commits one undo step.
4. **Run sheet** `StorageSheet`: look row (front finish, front style, handle, carcass, metal, glass tint),
   height with **"Tavana kadar"** (§4.7) and top box, "Modül ekle", module list, estimate, warnings.
5. **Module sheet** `StorageModuleSheet`: width chips + custom width, depth, front type (replace picker between
   hinged / sliding / open templates), sliding panel count and mix, and the interior editor (§7.6).

Store: a thin `storage.store.ts` slice (tool state only: preset, draft, open sheet, selected bay and zone). All
scene writes go through the existing run actions (`commitRun`, `insertModule`, `moveModule`, `resizeModule`,
`setModuleConfig`, `changeModuleTemplate`, `removeModule`, `setLook`). Required generalisations of the kitchen
code, each a small refactor with the kitchen tests kept green:
- `kitchenCatalog` (one line) → line catalogues keyed by slug: `loadLineCatalog(slug)`; `KITCHEN_LINE_SLUG`
  stays, `STORAGE_LINE_SLUG = 'renoda-dolap'` is added.
- `ModuleConfigPatch` gains `interior`; `setModuleConfig` and `resizeModule` call `fitInterior` before
  `resolveConfig` for storage members.
- `KitchenMemberToolbar` shows for storage members too, with the open/close button (§7.4). Drag along the run,
  swap, replace and the deselect X work unchanged.
- `KitchenOptionPicker`, `KitchenSwatch`, `KitchenEstimateChip` take their title and scope as props (they read
  kitchen i18n keys directly today). Declared-option pickers (front style, metal, glass tint) reuse the same
  picker with values from the revision and swatches from the material registry.
Limits: `KITCHEN_RUN_LIMIT` (8) and `KITCHEN_MEMBER_LIMIT` (60) are scene-wide and shared with kitchens; the
refusal texts get a neutral wording.

### 7.3 Rendering (`three/ConfiguredItemMesh.tsx`, new `three/StorageItemMesh.tsx`)
A storage item has two representations built from one Part list; the item is one selectable object in both.

| Representation | When | Meshes |
|---|---|---|
| **Closed** | no motion group of the item is open or animating | One merged mesh per material slot (≤ 5). Parts of a zone whose fronts are all opaque (`DOOR`, or an opaque sliding panel in front) are **not meshed** (interior culling). `OPEN` and `GLASS` zones are meshed. |
| **Open** | any group open or animating | Static mesh per slot (all non-group parts, interior included) + one `THREE.Group` per motion group holding its parts merged per slot (front + handle, plus glass when present; hidden drawer boxes included). |

- The geometry key gains the interior hash; the two representations are memoised separately; switching is a
  swap in the same frame the animation starts (closed → open) or ends (open → closed).
- Materials: `cabinetLookOf` gains `metal.chrome|black|bronze`, `glass.clear|bronze|fume`, `glass.mirror`,
  `front.cane` and a `fluted` variant of every front look (a tiling normal map, U across the door width, pitch
  30 mm; generated once per pitch, shared). Storage front and carcass colours are line options with
  `colourHex`/`materialKey` as for kitchens (§8).
- Fade through walls (D10): the item's fade opacity is applied to the static meshes, every group and the fill;
  at opacity 0 all are `visible = false`.
- Selection highlight, hover and raycast: groups and static meshes report the same item id. Fill instances do
  not raycast (`raycast = () => null`).
- Shadows: static meshes and groups as kitchen modules; fill casts and receives none.
- `RunPartsLayer` draws the storage run's plinth with the existing code path.

### 7.4 Open and close

**Where the state lives.** View state, not scene: `storageView.store.ts` (zustand, not persisted, not in undo,
not sent to the server):
```ts
interface StorageViewState {
  open: Record<string /* itemId */, { groups: Record<string, boolean>; exposedBay: number | null; auto?: boolean }>;
  toggleItem(itemId): void;            // all hinged doors (not drawers); sliding: expose the next bay, then close
  toggleGroup(itemId, groupKey): void; // one door set or one drawer
  exposeZone(itemId, zoneKey): void;   // interior editor: open exactly what uncovers this zone
  closeAll(): void;
}
```
Reasons it is not saved: it is not design content, it would dirty the design and create undo steps, shared
copies and renders must be reproducible, and validation must not depend on it. A shared or reloaded design
starts closed. A screenshot captures what is on screen.

**Invariants (tests enforce them).**
- I1: no engine function takes the open state; `validateScene`, `itemDims`, collisions, snapping, walkway, cost
  and save payloads are identical for any open state. An import guard test (like the estimate AST guard) fails
  when a file outside `three/Storage*`, the storage UI and the store imports `storageView.store`.
- I2: entries are dropped when the item is removed, its template or interior changes its group keys, or the
  design is switched.
- I3: at most `MAX_OPEN_ITEMS` items are in the open representation: **2 on phones** (coarse pointer or the
  existing low-tier render profile), **6 on desktop**. Opening one more closes the oldest (animated).

**Controls.**
- Selection toolbar (`KitchenMemberToolbar`): button "Aç" / "Kapat" (`aria-pressed`, icon `DoorOpen` /
  `DoorClosed`), shown when `storageMotion` is not empty. Shortcut `O` on desktop (09h verifies it is free in
  `editorShortcuts`; otherwise it picks a free key and documents it).
- Tap or click on a front **of the already selected item** toggles that group (hit part → `Part.group`). The
  first tap on an unselected item only selects it; a drag still moves the module. This keeps selection and
  dragging exactly as they are.
- Interior editor: selecting a zone calls `exposeZone` and marks the entry `auto`; closing the module sheet
  closes auto-opened items.
- Run sheet: "Hepsini kapat" when anything is open.
- Screen readers: `KitchenAnnouncer` says "Kapaklar açıldı" / "Kapaklar kapandı" / "Çekmece açıldı".

**Transition.**
| Group | Motion | Duration |
|---|---|---|
| `HINGE` | rotate the group about its vertical hinge axis to `maxAngle` | 350 ms |
| `SLIDE` | translate along the track by `travelMm` | 400 ms |
| `PULL` | translate along +Z by `travelMm` | 300 ms |
- Easing `easeInOutCubic`; "open all" staggers groups by 40 ms left to right, total at most 600 ms.
- Interruptible: a new target starts from the current value.
- `prefers-reduced-motion: reduce` (read with `matchMedia`, live): duration 0, no stagger; the state still
  changes.
- Implementation: one `useFrame` in `StorageItemMesh` per open item; it returns immediately when every group is
  at its target, so idle open items cost no work. Progress lives in refs, never in React state or the store.
- Pivot: a group's object origin is its hinge axis (`pivotMm`); its geometry is built in pivot-local
  coordinates, so the animation only sets `rotation.y` or `position`.

**Interactions.**
| With | Rule |
|---|---|
| Selection, drag, resize | Unchanged. Dragging or resizing an open module keeps it open; a resize that changes group keys closes it (I2). |
| Collisions and validation | Envelope only (I1). `STORAGE_FRONT_BLOCKED` warns about blocked fronts from static geometry whether or not they are open. An open door may pass visually through a neighbour; that is accepted. |
| Fade through walls | Open items fade like closed ones (§7.3). |
| Camera | `exposeZone` from the interior editor frames the module front (reuse `kitchenCamera.ts`). The toolbar toggle does not move the camera. |
| Walkthrough / render / share view | Start closed; the toolbar toggle is available wherever the selection toolbar is. |

### 7.5 Interior fill rendering
- `StorageFillLayer` inside `StorageItemMesh`: at most **two `InstancedMesh` per item** — a unit box (12
  triangles) with per-instance scale and colour for books, stacks and boxes, and one low-poly garment (hanger
  bar + tapered body, ≤ 28 triangles) — from `storageFill` (§4.10). One shared unlit-ish standard material per
  kind, a 16-colour muted palette indexed by `tint`.
- A zone's fill is drawn when the zone is `OPEN`, or `GLASS` with `glassTint: 'clear'`, or uncovered by an open
  group (shown from the first animation frame, hidden after the closing one). Otherwise its instances are left
  out (instance count is set, not just hidden).
- Scene cap: `FILL_SCENE_CAP` 800 instances on phones, 3000 on desktop. When the visible total exceeds it, the
  items farthest from the camera target drop their fill; evaluated when the camera settles, not per frame.
- The instancing helper (`three/instancedBoxes.ts`) is written to be reused by slat panels (next track).

### 7.6 Interior editor (`StorageInteriorEditor`, in `StorageModuleSheet`)
A 2D front elevation of the module (SVG, to scale, from `resolveInterior`): bays as columns, zones as cells with
an icon and height in cm, doors as a hatch overlay, the top box as a band.

Desktop (side sheet):
- Click a zone → it is selected (and exposed in 3D); the **zone panel** below shows: kind chips (Raf / Askı /
  Çekmece), count stepper (shelves or drawers), height field in cm with ± steppers (step 1 cm; the remainder
  zone shows "kalan"), front segmented control (Açık / Kapaklı / Camlı), "Üstüne bölme ekle", "Sil".
- Drag a horizontal divider to change two neighbouring heights (snap 1 cm, 32 mm system not enforced); drag a
  vertical divider to change bay widths. Keyboard: arrows move the selection, `+`/`−` change the count,
  `Alt`+arrows move a divider by 1 cm.
- Bay header: "Bölme ekle", "Bölmeyi sil", "Eşit dağıt", "Bu bölmeyi kopyala → tüm bölmeler", hinge side for a
  single leaf.
- Presets row: "Uzun askı", "Çift askı", "Raflı", "Çekmece + askı", "Kitaplık", "Alt kapaklı kitaplık" replace
  the selected bay's zones in one undo step.

Phone (bottom sheet, 390 px):
- The elevation is the top of the sheet (max 40 % of the viewport height, pinch-free); every zone is a tap
  target of at least 44 × 44 px (a zone drawn smaller gets an enlarged invisible hit box; when bays are narrower
  than 44 px the elevation scrolls horizontally with bay snap).
- No divider dragging on phones: heights and widths change with the steppers in the zone panel (44 px buttons).
- The zone panel is a second detent of the same sheet; bay actions are in a "Bölme" overflow menu.
- Every edit is one undo step, previews through `setModuleConfig(..., { preview: true })` first and shows the
  refusal text of `resolveInterior` issues inline (never a silent clamp).

### 7.7 Cost range and copy
- Rate card: `StorageRateCardV1` and `RENODA_STORAGE_REFERENCE_CARD_V1` in `packages/scene-schema/src/rateCard.ts`
  (keys of §5; `frontStyleBp` per style; `cardVersion`, `effectiveFrom`, `source`, `spreadBp` as V1). Numbers in
  integer kuruş excl. KDV. The **proposed** values (every one a [guess] until the owner approves, §13 Q1):

  | Key | Proposed (TL excl. KDV) |
  |---|---|
  | `modules.STORAGE.baseKurus` / `STORAGE_SLIDING` / `STORAGE_CORNER` | 1.000 / 1.500 / 2.500 |
  | `carcassPerM2Kurus` tier 0 / 1 / 2 | 2.800 / 3.400 / 4.200 per m² of elevation; `shallowFactorBp` 8500 |
  | `tiers.frontFinish` | the kitchen table (1.400 / 2.600 / 4.800 / 8.000 per m²) |
  | `frontStyleBp` flat / shaker / fluted / cane / arched | 10000 / 11500 / 13000 / 14000 / 14000 |
  | `glassPerM2Kurus` / `mirrorPerM2Kurus` | 5.500 / 3.800 |
  | `slidingPerPanelKurus` / `slidingTrackPerMKurus` | 3.500 / 900 |
  | `shelfPerMKurus` / `railPerMKurus` / `drawerKurus` | 300 / 350 / 1.200 |
  | `plinthPerMKurus` / `fillerPerMKurus` / `endPanelPerM2Kurus` | 350 / 500 / 1.800 |
  | `spreadBp` | 2000 (CV3-CD-00: storage quotes vary more than kitchens) |

  Sanity check against CV3-CD-00 §1.1: a 1.80 × 2.40 × 0.58 m hinged wardrobe (2 modules, 6 shelves, 2 rails,
  3 drawers, tier-0 flat fronts, plinth) comes to **26.845 TL excl. KDV ≈ 32.200 TL incl.** (marketplace sample
  33.500; review R16 corrected the earlier "about 24.000"); the sliding 1.80 × 2.50 × 0.65 m with 2 panels comes to
  **34.936 TL excl. ≈ 41.900 incl.** (sample 45.000; the earlier "about 33.000 / 39.500" was a hand estimate). Both
  figures are pinned in `storagePrice.test.ts` (computed from the rates, see the 09j as-built note).
- `kitchenPrice.ts` `priceOfScene` passes both cards; `scopedTotal` works per run and per module as is.
- Estimate chip: "+ Dolap ~₺X–Y" beside the kitchen chip; CostSheet section "Dolap (tahmini)" with the
  disclaimer "Fiyatlar Renoda referans oranlarıyla hesaplanan tahminlerdir, bağlayıcı değildir." Option pickers
  show the delta of each choice, as in the kitchen.
- Copy: storage texts for the run codes ("Bu dolap bir kapının önünde", "Dolap duvarın sonunu aşıyor", …) are
  chosen by `isStorageModuleType` of the affected member; engine messages stay English.

### 7.8 As built after CV3-09m (storage editor UX redesign)
The web flow of §7.2 and the interior editor of §7.6 were redesigned in CV3-09m (`CV3-09m-storage-ux-redesign.md`, sections 13 to 15 "As built"); where
this section and that one differ, that one is current:
- Creation is four steps (Duvar, Tür ve ölçü, İç düzen, Görünüm) with picture cards for the wardrobe type and the interior presets; the run step is the
  wardrobe editor (bölüm strip with "Tümü", tabs İç düzen / Görünüm / Ölçüler, sticky footer with the estimate line and "Bitti"). `StorageModuleSheet` no
  longer holds a sheet: it only forwards a storage member to the editor.
- Vocabulary in storage copy: a module is a "bölüm", a bay a "sütun", a zone an "alan"; the verbs are "Yatay böl" / "Dikey böl"; the no-door front is
  "Kapaksız"; the top box is "Üst dolap"; the front style "Şeker" is "Çerçeveli" and "Çizgili" is "Oluklu".
- The storage estimate is a line in the editor's footer while the editor is open; the floating pill is short ("~₺63–95 bin") below 400 px.

## 8. Admin and seed

Data file `packages/catalog-manifest/data/renoda-storage-line.v1.json` (same shape as the kitchen line file,
payload version 2), seeded by the existing CLI (`config-lines/seed/cli.ts`) with a `--line` argument. Dry run
first, `--apply` after review (HANDOFF §7.4). Line: slug `renoda-dolap`, name "Renoda Dolap", kind `STORAGE`,
`carcassDefaults { panelT 0.018, backT 0.008, plinthH 0.08, worktopT 0, toeRecess 0.02, wallUnitBottom 1.45 }`
(the last two keys are unused by storage but required by the six-key rule).

Templates (ranges in metres; `std` = standard chips):

| seedKey | Name | Type | Width | Height | Depth | Interior bounds and default |
|---|---|---|---|---|---|---|
| `gardirop-kapakli` | Kapaklı gardırop | STORAGE | 0.40–1.20 (std 0.40 0.50 0.60 0.80 0.90 1.00 1.20) | 2.00–2.80 (std 2.20 2.40 2.60) | 0.50–0.65 (std 0.58) | bays 1–2; all kinds; fronts DOOR, GLASS, OPEN; default: drawers 2 (DOOR) + long HANG + shelf zone |
| `gardirop-surgulu` | Sürgülü gardırop | STORAGE_SLIDING | 1.20–3.60 | 2.00–2.80 | 0.60–0.68 (std 0.65) | bays 2–4; all kinds; fronts OPEN; `panels` 2–4; `panelMix` |
| `gardirop-acik` | Açık gardırop (giyinme odası) | STORAGE | 0.40–1.20 | 2.00–2.80 | 0.45–0.58 | bays 1–2; fronts OPEN, GLASS; default: shelves + HANG |
| `gardirop-kose` | Köşe gardırop | STORAGE_CORNER | 0.85–1.10 | 2.00–2.80 | 0.85–1.10 | 2 bays; kinds SHELVES, HANG; `legDepth` 580 |
| `kitaplik` | Kitaplık | STORAGE | 0.40–1.20 | 0.80–2.80 | 0.25–0.40 (std 0.30 0.35) | bays 1–2; kinds SHELVES, DRAWERS; fronts OPEN, DOOR, GLASS; default: all open shelves |
| `tv-unitesi` | TV ünitesi (alt) | STORAGE | 0.80–2.40 | 0.35–0.60 | 0.35–0.50 | bays 1–4; kinds SHELVES, DRAWERS; one zone per bay by default |
| `vestiyer` | Vestiyer | STORAGE | 0.60–1.20 | 1.80–2.60 | 0.30–0.40 | bays 1–2; default: drawers 1 (OPEN) + open HANG + closed top |
| `dolap-dolgu` | Dolgu | STORAGE_FILLER | 0.03–0.15 | 0.35–2.80 | 0.25–0.68 | — |
| `dolap-yan-panel` | Yan panel | STORAGE_END_PANEL | 0.018 | 0.35–2.80 | 0.25–0.68 | — |

Option lists (line catalogue, add-or-hide only as CV3-01b):
- `carcass` ("sunta rengi"): beyaz, parlak krem, kum beji, açık meşe, ceviz, antrasit, vizon, kaşmir.
- `frontFinish`: the carcass colours as matt melamine (tier 0), matt lake beyaz / krem / kaşmir / adaçayı yeşili
  (tier 1), meşe kaplama / ceviz kaplama (tier 2), parlak lake (tier 3).
- `handle`: çubuk krom / siyah / bronz, düğme krom / siyah / bronz (tier 0), kenar profil kulp siyah / bronz
  (tier 2), kulpsuz bas-aç (tier 0, draws no handle), gola is not offered on storage.
- Declared options per template: `frontStyle` (flat, shaker, fluted, cane; arched hidden until 09l), `glassTint`
  (clear, bronze, fume), `metal` (chrome, black, bronze), `topBox`, `decor`, and for sliding `panels`, `panelMix`.
- `worktop`: empty.
New material keys are added to `CABINET_MATERIAL_KEYS` (front, carcass, handle) plus the new `metal` and `glass`
entries; `lineOptionsPriceIssues` is run against the storage card.

Admin UI: the existing config-line admin screens list the storage line; the revision form shows the v2 `interior`
block as JSON with the write-time issues (a visual template editor is not in scope).

## 9. Tests

**Unit (scene-schema):** interior schema bounds; `PlacedItemConfigSchema` accepts and strips nothing; payload v2
parse and `configRevisionPayloadSchemaFor`; capability: a scene with `interior` requires `v1` + `v3`, a kitchen
scene does not; flag map complete; kitchen rate card still parses after the enum grows.

**Unit (scene-engine):** `resolveInterior` accept and each rejection reason; `fitInterior` round trip; each
generator's golden Part list (new `__golden__` files; kitchen goldens byte-identical); envelope containment;
feasibility limits; registry refusals; `storageMotion` keys, pivots and travel; `slidingPose` for 2, 3, 4
panels; `storageFill` determinism and caps; `planStorage` on straight, L, U and with a door on the wall;
`fitToCeiling` including the top-box choice and refusals; run integration (no worktop, plinth, corner with
`legDepth`, window and door conflicts); `STORAGE_FRONT_BLOCKED`; `referencePrice` storage lines.

**Property tests (fast-check, as the CV3-03 run tests):**
- For any interior that `resolveInterior` accepts: zones tile the clear height exactly, bays tile the clear
  width exactly, every Part is inside the envelope, no two panels of one module overlap by volume, Part keys
  are unique and independent of width.
- `fitInterior(x, a, b)` either resolves at `b` or fails with an issue; it never returns a shape outside the
  declared bounds.
- Every `Part.group` names a motion group and every motion group has at least one front part; a group at any
  progress in [0, 1] keeps its hinge edge fixed.
- `storageFill` instances lie inside their zone's clear box, and the same seed gives the same list.
- Mesh budgets (§10) hold for random feasible configs.

**Added by the architect review:** rate card parses after enum growth; flag-off storage-filler save → 422; 60
worst-case members under the body limit; face→part mapping; empty storage run derives nothing.

**API:** migration chain fixture; reserved category for both slugs and both triggers (`config_module_category_guard`,
`config_template_consistency`) in both refusal directions; admin write of a v2 revision (accept,
each refusal); design save with `interior` (accept, `CONFIG_INVALID` reasons, 409 without the capability, flag
off); seed dry run and apply on the e2e database; `cost-estimate.guard` still green.

**Web (vitest + RTL + vitest-axe):** hub cards by flag; tool flow reducers; `StorageSheet`, `StorageModuleSheet`
and interior editor interactions on desktop and at 390 px (44 px targets asserted on computed boxes); refusal
texts; `storageView.store` (toggle, expose, I2, I3); the I1 import guard; reduced-motion path (duration 0);
`StorageItemMesh` R3F smoke: closed vs open mesh counts, culling of opaque zones, fill instance counts, fade.

**Playwright (`e2e/storage-editor.spec.ts`, desktop + mobile projects, `--workers=1`):** create a hinged
wardrobe on a wall; fit to ceiling adds a top box; edit a bay (add a drawer zone, change a height); switch to
sliding by replace; open and close from the toolbar and by tapping a door; reload → closed and the design
unchanged (no dirty flag from opening); bookcase with fill visible; L wardrobe with a corner; estimate chip
shows a range; a stale-capability save is refused.

## 10. Phone performance gate

Budgets (unit-tested in the engine and asserted in the R3F smoke through `renderer.info`):

| State | Draw calls | Triangles |
|---|---|---|
| Module closed, opaque fronts (≤ 2 bays) | ≤ 5 | ≤ 600 |
| `STORAGE_SLIDING` closed (≤ 4 bays) | ≤ 5 | ≤ 700 |
| Module with visible interior, static part (open-front, glass or opened; ≤ 2 bays / 4 bays) | ≤ 5 | ≤ 1 400 / ≤ 2 400 |
| Motion groups of one open item | ≤ 12 groups, ≤ 2 draws each (3 with glass) | counted in the row above |
| Fill of one item | ≤ 2 (instanced) | ≤ 160 boxes + 24 garments ≈ 2 600 |

Scene fixture `storage-perf` (seeded on the local perf design; ask the owner before re-seeding it): a 4.0 × 3.5 m
bedroom with a 3.4 m sliding wardrobe (3 panels), a 2.4 m hinged wardrobe (3 modules), a 2.4 m open bookcase
wall (3 modules, filled) and a TV unit.

| Scene state | Storage draw calls | Storage triangles |
|---|---|---|
| S0 all closed (bookcase fill visible) | ≤ 60 | ≤ 14 000 |
| S1 one hinged module open with fill | ≤ 85 | ≤ 18 000 |
| S2 phone cap: the sliding wardrobe and one hinged module open | ≤ 100 | ≤ 22 000 |

Frame rate on the reference iPhone, measured with the existing `perf` message and `?perf=1` (same gate as CV3-02
and the handoff §5): **Low Power mode p50 ≥ 29 fps and p10 ≥ 25 fps; normal mode p10 ≥ 45 fps**, during (a) an
orbit in S0, (b) five open/close transitions in a row, (c) a module drag in S2. `window.__storagePerf` exposes
draw calls, triangles and the transition frame times. Results go to `CV3-09-validation.md`. Fallbacks if the
gate fails, in order: phone `MAX_OPEN_ITEMS` 1; fill scene cap 400; merge closed storage modules per run.

## 11. Constraints
- Licences: own TypeScript on three/R3F (MIT); no new dependency; textures (cane, fluting normal map) generated
  procedurally in code, no third-party assets.
- No paid services. No AI hooks. Nothing user-facing without `CUSTOM_STORAGE_ENABLED`.
- Workflow: each part gets an independent architect check of its slice when it deviates from this spec, the
  reviewers of AGENTS.md (code; web/editor and a11y for web parts; API/security for 09f), fixes, checks, a local
  commit. No push or PR without the owner. Dev stack and databases: HANDOFF §4 (`keyif_cv3`, ports 3400/5473).

## 12. Parts

Order: 09a → 09b1 → 09b2 → 09c → 09d → 09e → 09f → 09g → 09h → 09i → 09j → 09k (→ 09l). The whole track starts after
`feature/cv3-01a` is on `main` (§16 R1, R7).
09g–09j need the kitchen editor (`feature/cv3-01a`) on `main`. 09e may run in parallel with 09d; 09j in
parallel with 09g–09i once 09d is in. Every part ends with typecheck, eslint on changed files, its tests and a
local commit.

### 09a — Contracts
- **Build:** §3.1 module types and helpers; §3.2 `storageInterior.ts` and `config.interior`; §3.4 payload v2;
  §3.5 capability `custom-furniture-v3`, flag `CUSTOM_STORAGE_ENABLED` (schema map, API env schema with the
  dependency rule, web flag plumbing); the Prisma enum migration (values only); narrow the `RateCardV1` refine
  to kitchen types: `KitchenModuleTypeSchema`, `RateCardV1Schema.modules` keyed by it (Zod 4 exhaustive record); storage
  cases in `carcassVariantOf` returning `null`, `CONFIG_MODULE_ANCHOR`, admin write path refusing storage types until
  09f; payload-version helpers (R9); `assertCustomStorage` + `features.customStorage` (R3); body-size cap and test (R5).
- **Files:** `packages/scene-schema/src/{configTemplates,storageInterior,index,capabilities}.ts` + tests;
  `apps/api/prisma/schema.prisma` + migration; `apps/api/src/config/env.schema.ts`; `packages/scene-schema/src/rateCard.ts`;
  `packages/scene-engine/src/carcass/options.ts`; `apps/api/src/config-lines/**`; `apps/api/src/rooms/designs.service.ts`
  (+ `DesignDetail.features`); the web reader of `features`.
- **Depends on:** `feature/cv3-01a` merged to `main`.
- **Done when:** schema tests of §9 pass; `RENODA_REFERENCE_CARD_V1` parses after the enum grows; flag-off save of a
  storage filler → 422; a kitchen-only scene needs the same capabilities as before; all
  existing scene-schema, scene-engine and API tests pass (code may change, tests may not); the migration applies on `keyif_cv3_e2e`.

### 09b1 — Engine: builder refactor, interior resolution, Part format
- **Build:** §4.1 move; §4.2 `resolveInterior`, `fitInterior`, `resolveConfig` step; §4.3 registry for all storage
  variants (excluding the kitchen `hinge` and `glass` keys); §4.4 Part additions, `metal` slot, the mesh filter and
  `partRanges`.
- **Files:** `packages/scene-engine/src/carcass/{builder,parts,options,constants,mesh}.ts`, `src/storage/{constants,interior,index}.ts`,
  `src/config.ts`, tests, a storage line test kit.
- **Depends on:** 09a.
- **Done when:** kitchen goldens are byte-identical; the §9 interior property tests pass; `partRanges` cover each
  slot's index buffer exactly.

### 09b2 — Engine: `storage` generator, filler, end panel
- **Build:** §4.5 `storage`, filler, end panel, top box, front styles flat/shaker/cane/fluted, internal and external
  drawers with hidden boxes; envelope.
- **Files:** `src/storage/{parts,constants}.ts`, `src/carcass/{feasibility,plan}.ts`, goldens and tests.
- **Depends on:** 09b1.
- **Done when:** storage goldens exist for the hinged wardrobe, bookcase, TV unit and vestiyer defaults; the §9
  parts property tests pass; closed and interior budgets of §10 hold.
- **As built (09b2):** `src/storage/parts.ts` holds the `storage`, filler and end panel generators, `frontSetsOf` (door sets per bay) and
  `closedStorageFilter` (the closed-representation mesh filter, §7.3). Group keys: `door-b<bay>-<n>` (one per leaf), `top-b<bay>-<n>`,
  `drawer-b<bay>z<zone>-<i>`; `Part.zone` of a door set is its lowest zone, `top` for the top box; a leaf's hinge is opposite its handle.
  The `cane` inset panel was keyed `<door>-inset` (09c replaced that with the `Part.inset` flag). `topBox` is the clear height of the box compartment (its floor is one more
  panel). `CarcassInput.interior` is required to draw `storage` (`interior-shape` otherwise); `resolveConfig`, `carcassFeasibility` and
  `moduleCarcassPlan` resolve it (`storage/resolve.ts`). New issue reason `top-box`. Closed-state budgets of the four default presets:
  <= 396 triangles; static interior <= 228.
  Every part of a motion group carries `Part.motion`: `{ kind: 'hinge', side }` (axis: the `side` edge of the group's DOOR parts at
  their back face) or `{ kind: 'slide', travel }` (drawer box depth, 0.1 mm units); 09g reads it instead of inferring from handles.
  Budget decision: the §10 limits (closed 600, interior 1400) are tested on the default presets in every front style; the engine
  does not cap drawers, so a user config with many external drawers may exceed 600 (the editor merges by slot; revisit in 09g if
  phone frame time suffers). `arched` draws as `flat` until 09l.

### 09c — Engine: sliding, corner, motion groups
- **Build:** `storage-sliding` and `storage-corner` generators; `panels`, `panelMix`, `legDepth`; §4.9
  `storageMotion` and `slidingPose` for all variants (`Part.group` set by the generators of 09b and 09c).
- **Files:** `src/storage/{parts,motion,constants}.ts`, `src/carcass/options.ts`, goldens and tests.
- **Depends on:** 09b2.
- **Done when:** goldens for sliding (2, 3, 4 panels, mirror mix) and corner; motion property tests pass;
  budgets hold.

- **As built (09c):** `storage/sliding.ts`, `storage/corner.ts`, `storage/motion.ts`; `CARCASS_VARIANTS_WITHOUT_GENERATOR` is empty.
  09b2 review fixes: the hinged leaf count and the pitch check use the **clear bay width** (exactly 0.60 m clear = one leaf; the four
  goldens did not change); the cane inset is flagged `Part.inset` (key `<door>-panel`, as shaker's; `FRONT_INSET_SUFFIX` removed).
  - *Sliding:* sides, top, bottom and back as `storage`; the interior stops at `zS = zC - 0.085 m`; panels 20 mm thick in `[zS, zC]`
    recessed between the sides (front track faces 10-30 mm and rear track faces 40-60 mm behind `zC`), odd panels on track 0 (front),
    even on track 1; neighbours overlap exactly 25 mm, all panels one width (the rounding remainder is gap at the right side);
    `track-bottom` / `track-top` (`TRACK`, metal) span both tracks. `panelMix` frames panels 2, 4 (metal, 20 mm) around `MIRROR` or
    `GLASS_PANE` (glass slot). One metal `grip-<i>` (`HANDLE`, always drawn: the line's handle style does not apply) per panel, at 1.05 m;
    front-track panels have it at the edge towards the neighbour, rear-track panels in the middle (uncovered there). Drawers are
    internal (flat front inside the interior, no handle). The top box keeps its hinged door sets above the top track. New reason
    `panel-width` (panel 0.55-1.25 m, overlap included); `front-height` above 2.70 m. Keys `panel-<i>`, group `panel-<i>`.
  - *`Part.motion` track:* `{ kind: 'track', track: 0 | 1, min, max }`, offsets along X in 0.1 mm from the closed position, `min <= 0 <= max`,
    on every part of the panel's group. Over `[min, max]` every part stays between the inner faces of the sides (property-tested), so
    09g can place a panel anywhere in it; a pose target is a neighbour's position (one stride).
  - *Corner:* leg A (bay 1) runs the full width `x` from the inner face of the left back panel to the inner face of the end side and owns the
    corner square; a vertical `divider-v-1` closes it towards leg B (bay 2), which runs to the end panel. `cornerLegsOf`:
    `clearA = W - backT - panelT`, `clearB = D - Dc - 2 panelT`, `Dc = legDepth - frontT - frontGap`; `resolveStorageInteriorOf` uses it, so a
    corner is `envelope` without a valid `legDepth` option and `interior-shape` when a leg is under `STORAGE_BAY_W.min` (0.20 m). Contents per leg
    (SHELVES, HANG; `DRAWERS` is `zone-kind`); fronts `OPEN` or one leaf per leg (`door-b1-1` hinged at its outer end, side R; `door-b2-1` on
    the X plane hinged at its front end, side L as seen from in front of it; handles at the corner end), split at the top box
    (`top-b1-1`, `top-b2-1`). Leaf pitch is `W - legDepth` / `D - legDepth` (`door-width` outside 0.25-0.60 m). `legDepth` range **corrected
    from the provisional 300-1200 to 300-800 mm** (`LEG_DEPTH_MM`): under 300 mm a leg holds nothing, above 800 mm it is deeper than anything
    reachable and, with `door-width`, no corner of up to 1.2 m keeps a bi-fold leaf (`W - legDepth`).
  - *Motion (`storageMotion(layout, interior?)`, `slidingPose`):* groups are read from the Part list (Part order = bays left to right,
    bottom to top). Deviations from the §4.9 sketch: sizes are 0.1 mm units (not mm); `HINGE` carries `pivot` (x, z at the leaf's back face),
    `sign` (`rotation.y = sign x angle` swings the free edge to the front; `-1` for side L, `+1` for R) and `maxAngle` 95 degrees; the corner's
    two leaves are separate groups (no `bifold` key); `PULL.travel = min(0.75 x box depth, 0.40 m)`; `SLIDE` carries `track`, `range`,
    `strideLeft`, `strideRight`; `slidingPose` returns the **offset** of every panel (0 = at rest) instead of `0 | 1`, because the displacement
    depends on the exposed bay (the front-most panel over the bay centre, `zones`, goes towards the right neighbour, else the left, clamped to `range`; review fix: `range` stops at the next panel on the same track, so with 3-4 panels the move is one stride less `SLIDING_OVERLAP`). §4.9 is rewritten to match.
  - *Budgets:* `closedStorageFilter(interior, behindPanels)` culls every zone's contents behind opaque sliding panels (pass `false` for
    `alt-glass`). Sliding closed <= 700 (<= 2400 with `alt-glass`), static interior <= 2400; corner closed <= 600, static <= 1400.

### 09d — Engine: runs, ceiling, validation, plan
- **Build:** §4.6 run integration; §4.7 `fitToCeiling`; §4.8 `STORAGE_FRONT_BLOCKED`; §4.11 `planStorage`.
- **Files:** `src/runs/{structural,issues,corners,parts,layout}.ts`, `src/storage/plan.ts`,
  `src/customFurniture.ts` (issue registry), tests and run goldens.
- **Depends on:** 09c; kitchen planner (`runs/plan.ts`) on `main`.
- **Done when:** existing run tests and goldens are unchanged; new tests cover a straight, L and U storage run,
  a mixed kitchen/storage scene, no worktop on storage runs, corner offsets with `legDepth`, opening conflicts,
  ceiling fit under a flat and a sloped ceiling; the report lists every `BASE_LEG_DEPTH` call site changed and
  the headroom helper used.

- **As built (09d):**
  - *Storage run (R10):* `TemplateCatalogEntry.lineKind` (`ConfigLineKind`, from the product read or the line rows; `isStorageEntry` falls back to the module type only when no kind is carried) and `RunLayout.lineKind` (the first known member's line). A storage run draws no worktop and no cornice (`runParts` skips `WORKTOP_STUB` cells and the cornice); `worktop` or `cornice` on it is `RUN_PART_INVALID` reason `not-applicable`; an empty run derives nothing. `BASE_RUN_TYPES` and `CORNER_TYPES` gain the storage types, `isLCorner`/`CORNER_FAMILY`/`cornerSide` `STORAGE_CORNER` (always at the run start); a storage end panel caps the plinth like the kitchen one. A run never crosses a door (existing `RUN_OPENING_CONFLICT`), so a door splits storage into two runs on the wall.
  - *Windows:* a storage member is judged by its own top (`RUN_OPENING_CONFLICT`, `details.line = 'storage'`, never `WALL_UNIT_OVER_WINDOW`); `RunObstacle.blocksAbove` (a window or frame span that blocks only members whose top is above the sill or frame) is what `runObstaclesIn` returns for a storage run, `runObstacleHit` honours it, `gapExplained` ignores it.
  - *`BASE_LEG_DEPTH` call sites:* the run engine never reads it for a corner: `cornerOffsets`/`resolvePair` take the member's own `width x depth` (the joiner reserve of a storage corner is its envelope depth `D`, whatever `legDepth` is) and the run plinth reads the Part list (leg B plinth at `legDepth`). The only reads are the CV3-02 kitchen `cornerL` generator (`carcass/parts.ts`), the line toe-recess check (`carcass/constants.ts`) and `BLIND_PART_W`; none changed. `PLANNED_CORNER_LEGS` stays kitchen-only: `planStorage` passes the corner template's own size to `planCorner(..., ends)`.
  - *Ceiling:* `fitToCeiling(entry, config, headroom)` and `storageHeadroom(room, pose, size)` (`localCeilingOver` less the floor under the module; R11) in `storage/plan.ts`. The height is `headroom - 0.004 m` on the template step; the config's own top box is kept when the door set stays buildable, else the smallest declared one; every candidate passes `resolveConfig`. Refusals: `revision`, `not-storage`, `height-range` (also a ceiling above the template maximum: the planner then clamps to the maximum itself), `top-box`.
  - *`STORAGE_FRONT_BLOCKED`* (`storage/front.ts`, called from `validateScene`): one WARNING per hinged leaf (top box and corner leaves included) or external drawer (a drawer behind a door or sliding panel is covered by that front); `details: { runId, zone, group }`. Swing rectangle from the motion groups and the member's derived pose (leaf x leaf, drawer x 0.45 m, shrunk 1 mm); blockers: the room boundary, structures, opening frame volumes over the leaf's height band, and FLOOR items taller than 0.15 m outside the run (members of other runs and free items). No open state is an input.
  - *`planStorage`* (`storage/plan.ts`): reuses `kitchenChain`, `runObstaclesIn` + `runObstacleHit` (judged at the planned height), `subtract` (exported), `planCorner`, `wallEndClearance`, `newModuleConfig`'s role (own `buildConfig`), `defaultIds`, `sceneWithPlan`. Request: `preset` (`HINGED` | `SLIDING` | `TV`), template product ids (`main`, `filler`, `corner`), `picks`, `height` (a number or `'ceiling'`). Deviations from the sketch: one run per stretch between doors; modules of equal width on the template step with the step remainder spread, then a filler of 0.03-0.15 m at the wall end; the corner offsets are rounded up to the millimetre and the stored `inset` and `runOffset` round down (a member never leaves the wall); a raised floor blocks the whole extent of its band (no step crossing); an L corner needs both legs free at the corner depth, its owner is the run it starts, and it falls back to a plain corner (longer wall owns) when a leg is blocked, the angle is outside 5 degrees, the template is missing, or the corner module would be its wall's end member.
  - *09c MINORs:* `MotionGroup.bays` (1-based bays a sliding panel fronts) replaces the `b<bay>z1` zone lookup in `slidingPose`; the left shell side is read by role with no zone or group; the corner leaf `door-width` check uses the drawn leaf width.

### 09e — Engine: interior fill
- **Build:** §4.10 `storageFill` with the seeded PRNG, caps and `decor`.
- **Files:** `src/storage/fill.ts` + tests.
- **Depends on:** 09b2 (09c for sliding/corner fixtures).
- **Done when:** determinism, containment and cap tests pass; a snapshot of the fill of the bookcase default.

- **As built (09e):** `storage/fill.ts`, `storage/fillMesh.ts`. `storageFill(layout, interior, seed, { decor, caps })` (the resolved interior is
  needed for zone kinds and heights; `decor: 'none'` gives `[]`). Instances are 0.1 mm integers, centres and even sizes, with `rotYDeg`
  (90 on a corner's second leg, which runs along Z) and `rotZDeg` (only the leaning last book); `fillExtent` is the world size.
  Zone clear boxes are read off the Part list by role, `Part.zone` and geometry, never by part key (a test renames every key; 09e review): sides, bottom, back, dividers, shelves, rails, 10 mm of air to every panel, so fill never
  intersects a Part. Shelves: cells between shelves, each seeded per `seed|zone|cell` (about 1 in 5 empty; 
  clear depth <= 340 mm prefers books, deeper prefers stacks and boxes). `HANG`: 60 % of the rail, pitch 55-90 mm, 0.6-1.1 m long.
  **`DRAWERS` zones get no fill** (§4.10; the one-stack-per-drawer fill needs the pulled-out pose, so 09g). Caps are
  per kind (160 BOX, 24 GARMENT), zones top first. `fillGroups` gives at most two draws (BOX, GARMENT) as column-major metre matrices
  plus tints; `FILL_BOX_MESH` (12 triangles) and `FILL_GARMENT_MESH` (24) are unit-cube mesh data. Goldens: `__golden__/fill-{wardrobe,bookcase}.txt`.

### 09f — API and seed
- **Build:** §6 (category leaf + trigger migration, reserved-category helpers, admin v2 write path, flag
  gating); §8 data file, seed CLI `--line`, material keys; storage rate-card price-shape check if the card
  exists.
- **Files:** `apps/api/prisma/migrations/*`, `apps/api/src/catalog/reserved-category.ts` and its callers,
  `apps/api/src/config-lines/**`, `apps/worker/src/catalog-import/reserved-categories.ts`,
  `packages/catalog-manifest/data/renoda-storage-line.v1.json`, `packages/scene-engine/src/carcass/constants.ts`.
- **Depends on:** 09d.
- **Done when:** API unit and e2e tests of §9 pass against `keyif_cv3_e2e`; seed dry run prints the plan and
  `--apply` is idempotent on `keyif_cv3`; every seeded template's default configuration is feasible; an
  API/security review is recorded.

- **As built (09f):**
  - *Migration* `20261202120100_cv3_storage_module_leaf`: the leaf `dolap-modulu` ("Dolap Modülü", HIDDEN, depth 1 under `depolama`, product-decides placement rule) after a fail-closed preflight; then `CREATE OR REPLACE` of `config_module_category_guard` (both reserved slugs) and `config_template_consistency` (reads `config_lines.kind`: a template's category is the leaf of its line's kind, each leaf holds template products only; an unknown kind maps to no leaf and is refused). Same trigger and constraint names; no trigger recreated. Chain scenario `s3StorageLeaf` covers both leaves and both refusal directions; S2's catalogue delta counts the new leaf.
  - *scene-schema:* `CONFIG_MODULE_CATEGORY_SLUGS`, `isConfigModuleCategorySlug`, `lineKindOfModuleType`; the audited callers (vendor product create, vendor import category list, worker importer, admin category and placement routes, web `costOf`) accept both leaves.
  - *Admin write path:* 09a's `CONFIG_MODULE_TYPE_UNAVAILABLE` is gone. `createTemplate` reads the line kind: a module type of the other kind is 400 `CONFIG_MODULE_TYPE_LINE_MISMATCH`; the category is the leaf of the line kind. Without the storage flags (`CUSTOM_STORAGE_ENABLED` and `CUSTOM_FURNITURE_ENABLED`) an HTTP create of a storage type is 409 `FEATURE_DISABLED`; the seed CLI (it passes `seedKey`) is exempt, so a line can be seeded before the flag is on (its templates are invisible while it is off). The public palette of a STORAGE line is 404 while the flag is off; revision reads stay flag-independent. Version 2 plumbing (`configPayloadVersionFor`, `configRevisionPayloadSchemaFor`, `interior` write checks, engine feasibility) was already in place from 09a.
  - *Seed:* `renoda-storage-line.v1.json`, `config-line:seed --line renoda-dolap` (default `renoda-standart`; dry run, `--apply`, `--activate`, summary line `applied: ...`). `resolvePayload` parses with the schema of the module type's payload version.
  - *Data deviations from the §8 table (all forced by full-cross-product feasibility, 20 000 combinations at most):* (1) the sliding template is split in two: `gardirop-surgulu` (W 1.70-2.40, `panels` 2 or 3) and `gardirop-surgulu-genis` (W 2.30-3.60, `panels` 3 or 4), because a panel is 0.55-1.25 m wide, so no single width range holds 2, 3 and 4 panels; ten templates in all. (2) `topBox` declares `0, 400` (corner: `400` only, its fronts must be all `DOOR`, and a door set is at most 2.40 m); the default wardrobe interior ends in an `OPEN` shelf zone so a 2.80 m bay stays under that limit without a top box. (3) Sliding `frontStyle` is `flat` or `shaker`. (4) The TV unit default is three open compartments (a drawer zone cannot be valid over the whole 0.35-0.60 m height range). (5) `glassTint` is declared on the wardrobe, sliding, open wardrobe and bookcase only; `metal` not on the TV unit.
  - *Material keys:* `CABINET_MATERIAL_KEYS` gained 6 front, 5 carcass and 2 handle keys (flat colours; the web `CABINET_MATERIALS` defines them); the kitchen line data test now compares its keys to the leading entries (the lists are add-only).

### 09g — Web: rendering, open/close, fill
- **Build:** §7.3 `StorageItemMesh` (closed/open representations, culling, materials, fade, raycast); §7.4
  `storageView.store`, animation, reduced motion, I1–I3, toolbar button and tap-to-toggle, announcements; §7.5
  fill layer and scene cap; `window.__storagePerf`.
- **Files:** `apps/web/src/editor/three/{ConfiguredItemMesh,StorageItemMesh,StorageFillLayer,instancedBoxes,cabinetMaterials}.tsx|ts`,
  `apps/web/src/editor/{storageView.store,materials,KitchenMemberToolbar}.ts(x)`, i18n, tests.
- **Depends on:** 09c, 09e, 09f (seeded line to look at); kitchen editor on `main`.
- **Done when:** a storage item placed by a test fixture renders, opens and closes on desktop and at 390 px;
  the R3F smoke asserts the §10 per-item budgets; the import guard and reduced-motion tests pass; kitchen
  rendering tests are unchanged; web/editor and a11y reviews recorded.

- **As built (09g):** `three/StorageItemMesh.tsx` (dispatched from `ConfiguredItemMesh` when the plan has a resolved interior), `storageMeshes.ts` (closed/open builders, `applyPose`, face -> group), `storageAnimation.ts` (`StorageAnimator`: 350/400/300 ms, easeInOutCubic, 40 ms stagger capped at 600 ms, interruptible, reduced motion read at each transition), `storageFillState.ts` + `StorageFillLayer.tsx` + `instancedBoxes.ts` (fill, drawer stacks, scene cap), `storagePerf.ts` (`window.__storagePerf`), `storageView.store.ts` (+ `storageView.guard.test.ts`: only `storage*` files in `editor/` and `editor/three/` may import it), `StorageOpenButton` (in `KitchenMemberToolbar`) and `StorageAnnouncer` (in `KitchenAnnouncer`). Deviations: (1) the cane inset and mirrors are extra mesh variants (`inset`, `mirror`), so a cane or mirror module draws up to 6-7 meshes instead of 5; (2) fill materials are per item (item fade writes material opacity, a shared one would fade every item); (3) the `O` shortcut and `exposeZone` camera framing are left to 09h/09i (the store action exists); (4) `fluted` is a generated normal map (pitch 30 mm) on the front material; glass tints, mirror and cane are web-only looks in `materials.ts` (no engine key list change); (5) drawer stacks count against the 160 BOX cap and are appended after the engine fill; (6) the open-item cap uses `deviceTier()` (coarse pointer).

### 09h — Web: hub and tool
- **Build:** §7.1 hub and registry; §7.2 flow steps 1–4, `storage.store`, line catalogues by slug, the generic
  props of the shared pickers, `StorageSheet` with look pickers, "Tavana kadar", top box, module palette and
  replace picker, neutral limit texts, storage copy for run codes.
- **Files:** `apps/web/src/editor/{CustomDesignHub,customDesignTypes,StorageSheet,storage.store,storage}.ts(x)`,
  edits in `kitchen.ts`, `kitchen.store.ts`, `KitchenOptionPicker.tsx`, `KitchenSwatch.tsx`,
  `KitchenEstimateChip.tsx`, `KitchenTargetList.tsx`, `KitchenPlanPicker.tsx`, `three/KitchenGhost.tsx`, i18n.
- **Depends on:** 09d, 09f, 09g.
- **Done when:** with both flags on, a wardrobe, a sliding wardrobe, a bookcase, a TV unit and a vestiyer can be
  created on a wall and restyled; with only the kitchen flag on the entry behaves as today; all kitchen UI tests
  and Playwright kitchen specs pass unchanged.

- **As built (09h):**
  - *Hub:* `customDesignTypes.ts` (registry: kitchen; wardrobe, bookcase, TV unit, vestiyer; "yakında" Duvar paneli and Lambri; `visibleDesignTypes(flags)`, `hubEnabled`), `CustomDesignHub.tsx` (`sheet === 'customDesign'`, cards grouped Mutfak / Dolap ve depolama / Duvar tasarımı, "Tasarımımdaki özel işler" with a tap that selects the run and opens its tool). The editor menu entry ("Özel tasarım") opens the hub when `features.customStorage` is on, the kitchen sheet as before when only `features.customFurniture` is. A storage card is "yakında" once the line is read and lacks the preset's template (Q2: all four launch; nothing is hidden for a missing template, it is "yakında"). The catalogue's `depolama` branch has "Dolap tasarla" (opens the tool on the wardrobe).
  - *Tool on the kitchen shell:* the storage tool is `sheet === 'kitchen'` with `storageTool` set (`storage.store.ts`: `storageTool {preset, runId}`, `storageDraft`, `openStorageTool`), so the camera rig, the ghost, the member toolbar, the stacked pickers and the sheet-height report follow it unchanged; leaving the sheet clears tool and draft (`openSheet`). `StorageSheet.tsx`: wall step (`KitchenPlanPicker`, storage copy and shape names), setup step (wardrobe type chips Kapaklı / Sürgülü / Açık, height chips with "Tavana kadar", the three look rows, the `planStorage` summary and warnings, the 3D ghost via `storagePreview.ts`), then the run sheet (height and "Tavana kadar", depth, front style, top box, sliding panel count, metal and glass tint chips with the registry's colour dot, decor toggle, look rows, module list, "Modül ekle", "Hepsini kapat", "Yeni dolap"). No interior editor or module sheet (09i), no prices (09j: the storage pickers show none).
  - *Store:* the kitchen channel gains `loadLineCatalog(slug)` (`renoda-standart` into `kitchenCatalog`, `renoda-dolap` into `storageCatalog` with `seedKeys`; `loadKitchenCatalog` is `loadLineCatalog(KITCHEN_LINE_SLUG)`), `previewStorage(draft)`, `createStorage(draft, limit)` (one undo step, the kitchen's limits and quota) and `setStorageRun(runId, patch, {preview})` (`storage.ts` `applyStorageRun`: height, `'ceiling'` through `fitToCeiling`, depth and declared options for every storage member of the run; a member that cannot take it is skipped and counted, the interior is fitted when the height or top box changes). Storage actions need `customFurnitureEnabled && customStorageEnabled`. The check that `setModuleConfig({ preview: true })` exists: it does (and `resizeModule`, `changeModuleTemplate`, `removeModule`), so 09i can use it for the interior editor.
  - *Generalised kitchen code (kitchen behaviour and tests unchanged):* `KitchenOptionPicker` / `KitchenLookRow` take `target.tool: 'storage'` (own draft, own line catalogue, run and module scopes only, `editor.storage.picker.*` texts first), `KitchenModulePicker` and `moduleCards` take the groups of the line they list (`STORAGE_MODULE_GROUPS`), `KitchenModuleList` takes `only`, the ghost reads either preview, `useSheetHeightReport` is the shared hook, `ChipRadios` labels are nodes, `KitchenEstimateChip` and `KitchenSwatch` are NOT changed (the storage estimate is 09j; swatches are not needed because metal and glass use colour dots). `KITCHEN_RUN_LIMIT` / `KITCHEN_MEMBER_LIMIT` texts and "this wall already has a run" are neutral.
  - *09g MINORs:* `StorageAnimator.step` reuses one record (no per-frame allocation); the open button names doors / drawers / panels (`editor.storage.openLabel.<noun>`); a transient null plan no longer forgets an open item (the entry goes with the item: `StorageItemMesh` forgets only when the item left the scene, `StorageLifecycle` prunes the rest); `StorageLifecycle` (mounted in `EditorShell`) calls `closeAll` when the design changes or the tool sheet is left and `closeAuto` when the module sheet closes; the toggle is also in the generic `SelectionToolbar` (a locked storage member outside run-edit mode; the spec allows it: "wherever the selection toolbar is"); `O` toggles the selected item on desktop (the key was free in `editorShortcuts`). `exposeZone` camera framing stays with 09i.
  - *Deviations:* (1) `GET /config-lines/:slug` rows carry `seedKey` (additive API change, one select and one field): the web has no other stable key to map presets to templates (names and slugs are free text). (2) `fitInterior` (engine, `storage/interior.ts`) keeps a scaled drawer zone within its count's bounds (`n × 0.12`–`n × 0.32 m`); before, the vestiyer's one-drawer 300 mm zone scaled past 320 mm at any height above its default and `fitToCeiling` refused it (`zone-height`). A first fix retried `fitToCeiling` with the unscaled interior; the review moved it to `fitInterior`, the root cause, which also covers the run-wide height change. (3) "Tavana kadar" on a ceiling above a template's maximum fits to that maximum (the planner's rule) instead of refusing. (4) Size chips are the template's standard sizes plus both ends of its range (a template with one standard depth still offers its limits). (5) A sliding wardrobe tries the standard and the wide template and keeps the plan that fills most of the wall. (6) The wardrobe is one hub card; its three types are chips in the setup step. (7) Metal and glass tint are chip rows with a colour dot, not swatch pickers. (8) The first commits of this part (up to `refactor(web): option picker, module picker...`) are not type-clean on their own (`tsc -b` was only run from the editor-store commit on); the branch tip is.
  - *How to try it locally* (use the local CV3 database, never `keyif`; ports as in `docs/tasks/catalog` handoffs): in `.env` set `CUSTOM_FURNITURE_ENABLED=true` and `CUSTOM_STORAGE_ENABLED=true` (the API refuses to boot with storage on and furniture off). Then `pnpm db:deploy` (migrations up to `20261202120100_cv3_storage_module_leaf`), `pnpm seed` (development seed: admin account and the kitchen line `renoda-standart`, activated), and the storage line: `pnpm --filter @keyif/api config-line:seed --actor-email <the seeded admin> --expect-database <your local database name> --line renoda-dolap --apply --activate` (drop `--apply` for the dry run; `--activate` is needed, the palette serves ACTIVE lines only). Start `pnpm dev`, sign in, open a design, Özelleştir menu, "Özel tasarım": the hub lists the four storage cards. With only `CUSTOM_FURNITURE_ENABLED` the entry opens the kitchen sheet as before.
  - *Needs a visual check in a browser:* the hub list at 390 px and desktop; the wall pick and the ghost of a wardrobe, an L bookcase and a TV unit; the run sheet at 390 px (height 45 % rule, chips wrapping, the sheet height report keeping the run above the panel); "Tavana kadar" under a flat, a stepped and a sloped ceiling; the open button and `O` with the sheet open; the metal and glass tint dots; "Hepsini kapat"; leaving the tool closes open doors.

### 09i — Web: module sheet and interior editor
- **Build:** §7.2 step 5 and §7.6 (`StorageModuleSheet`, `StorageInteriorEditor`, zone panel, presets, desktop
  divider drag, phone steppers, `exposeZone` wiring, `ModuleConfigPatch.interior` with `fitInterior`).
- **Files:** `apps/web/src/editor/{StorageModuleSheet,StorageInteriorEditor,StorageZonePanel,storageInterior}.ts(x)`,
  `kitchen.store.ts` (patch), i18n, tests.
- **Depends on:** 09h.
- **Done when:** the §9 web tests for the editor pass on desktop and at 390 px with 44 px targets; every refusal
  reason has a Turkish and English text; vitest-axe is clean; a11y review recorded.

- **As built (09i):**
  - *Files:* `storageInterior.ts` (pure edits: kind, count, front, zone height, divider moves, bays, zones, presets, reset; the R5 caps and the revision's own limits; `interiorViewOf`, `zoneFrameOf`, `hitBox`), `StorageInteriorEditor.tsx` (elevation, drag, keys), `StorageZonePanel.tsx` (zone and bay panels), `StorageModuleSheet.tsx` (`ModuleSheet` picks it for storage members; the shell mounts `ModuleSheet`). `KitchenModuleSheet` gains an `extra` slot: the storage sheet IS the kitchen module sheet (width chips and custom width, depth, declared options such as panel count and mix, look rows, "Türünü değiştir") plus the interior group, so nothing is forked.
  - *Store:* `ModuleConfigPatch.interior`; `setModuleConfig` (an option change such as the top box) and `resizeModule` fit the interior to the new clear size (`fitInteriorOf`, shared with the run-wide reducer) unless the patch carries its own; `reconfigure` returns `editor.storage.interior.reason.<reason>` for the engine reasons of a storage module (`interior-shape`, `zone-kind`, `zone-front`, `zone-height`, `zone-count`, and the carcass reasons `door-width`, `front-height`, `drawer-height`, `shelf-pitch`, `top-box`, `panel-width`, `envelope`) instead of the bare `refuse.config`. `storage.store` gains `storageSelection` (UI state, not guarded: it writes no scene). No new run action, so `RUN_ACTION_NAMES` is unchanged; `setModuleConfig`/`resizeModule` are in it and refuse in a read-only editor and during an AI phase (tested).
  - *exposeZone:* selecting a zone (click, arrows) calls `exposeZone` (re-called after an edit that re-registers the motion groups) and `kitchenCamera.frameCamera` (new `registerCameraFramer`; the rig flies there in orbit mode only, `frameDistance`). On a zone with no front (OPEN) an earlier auto-opening closes. `StorageLifecycle` closes auto-opened items (and drops the selection) when the module sheet closes or retargets.
  - *Drag:* dividers snap to 1 cm (`DRAG_SNAP_MM`, whole millimetres), stop at the bounds of both neighbours (drawer `n × 12-32 cm`, hang 80 cm, shelf pitch, bay width), and a move is checked with `setModuleConfig({ interior }, { preview: true })` (a refused move keeps the last good draft and shows the reason); the release commits one undo step. Steppers and Alt/arrow keys coalesce (`STEP_COALESCE_MS`). A bay divider drag fixes every free bay but the last first, so the pair keeps its sum.
  - *Deviations:* (1) a kind or count change pulls a fixed zone height into the bounds of the new kind (the editor's own edit, shown in the panel), where a plain resize never clamps; (2) a corner module's bay widths are not editable (its legs decide) and its front change applies to every zone (§3.2); (3) the template's default top box values and `fitInterior` can refuse a top box on a short wardrobe (`zone-height`): the refusal text is shown, nothing is clamped; (4) phone widths below 44 px per bay widen the drawing and scroll sideways, without a snap; (5) STORAGE_FRONT_BLOCKED (a WARNING) is listed under the elevation with its bay and zone and the zone is outlined; it never blocks an edit.
  - *Needs a visual check in a browser:* the elevation at desktop and 390 px (proportions, hatch, glyphs, the top box band), divider drag feel and cursor, the 3D opening and the camera flight on selecting a zone (hinged, drawer, sliding, corner), closing the sheet closing the doors, the phone detent (elevation at most 40 % of the viewport, the panel under it), horizontal scrolling with many narrow bays.

### 09j — Pricing
- **Build:** §5 `referencePrice` storage lines; §7.7 card schema, the proposed reference card (values marked
  pending until Q1), chip, CostSheet section, option deltas.
- **Files:** `packages/scene-schema/src/rateCard.ts`, `packages/scene-engine/src/runs/referencePrice.ts`,
  `apps/web/src/editor/{kitchenPrice,KitchenEstimateChip}.ts(x)`, the CostSheet, tests.
- **Depends on:** 09d; kitchen pricing (CV3-05a5) on `main`.
- **Done when:** price unit tests cover each line of §5; the two sanity examples of §7.7 are tests; the estimate
  never enters a save, share or inquiry payload (existing AST guard and e2e extended to storage); the card ships
  behind the flag with `cardVersion` marked `-draft` until the owner approves the numbers.
- **As built (09j):**
  - *Card:* `StorageRateCardV1Schema`, `RENODA_STORAGE_REFERENCE_CARD_V1`, `isDraftStorageCard` in `packages/scene-schema/src/rateCard.ts`, next to the kitchen card (`RateCardV1` and its parsing are untouched). `modules` is keyed by a new `StorageRateModuleTypeSchema` (`STORAGE`, `STORAGE_SLIDING`, `STORAGE_CORNER`; fillers and end panels have no base fee), `frontStyleBp` by `StorageFrontStyleSchema` (a Zod 4 record over the enum is exhaustive). `carcassPerM2Kurus` is a tier table (tier "0" required); `tiers.frontFinish` and `tiers.handle` are the kitchen's tables. The proposed values are the §7.7 table in kuruş; `cardVersion` is `renoda-storage-ref-2026-11-23-draft`, `spreadBp` 2000. Pending owner question Q1: replace the numbers, drop `-draft`, deploy.
  - *Price lines (`runs/storagePrice.ts`, called by `referencePrice(scene, templates, runLines, kitchenCard, storageCard?)`):* quantities come from `carcassParts(moduleCarcassPlan(...).input)` (the pinned revision, the resolved interior), one `Math.round` per line over integer 0.1 mm quantities. `parts` keys: `base`, `carcass` (W x H x tier rate, `shallowFactorBp` at D <= 0.45 m), `fronts`, `glass`, `mirror`, `sliding` (per panel), `track`, `shelves`, `rails`, `drawers`, `handles`, `filler`, `endPanel`. Storage lines carry `storage: true`. A storage run's plinth is priced from `storageCard.plinthPerMKurus`. Without a storage card no storage module and no storage run plinth is priced; **the kitchen card never prices a storage run** (before 09j, `referencePrice` priced a storage run's plinth at the kitchen rate; kitchen scenes are unaffected).
  - *Band:* `ReferencePrice.low/mid/high` are the sums over both families (kitchen lines at the kitchen spread, storage lines at 2000 bp, each rounded once); a scene with storage lines also carries `storage: { low, mid, high, cardVersion }`; the kitchen band is the difference. A kitchen-only scene returns exactly what it did (no `storage` key). `summarizeCost` options gain `estimateStorage` (with `estimate`); the API passes neither.
  - *Deviations from §5 (all numeric reading choices):* (1) fronts are the **outer rectangle of each motion group** (a shaker or glass door is one front, not its frame pieces and panel added up), and an internal drawer front set back behind a door or sliding panel is not front area: its drawer line covers it. (2) A glass door or glass sliding panel is priced at `glassPerM2Kurus` over its whole front instead of the finish rate (`frontStyleBp` applies to the finish rate only), a mirror panel at `mirrorPerM2Kurus`. (3) Track metres = the longest `TRACK` part (the top and bottom tracks are one set; a sliding grip is part of the panel price, not a handle). (4) Shelves and rails are priced by their summed length; a corner's second bay (leg B) runs along Z. (5) A per-metre handle (gola) has no `HANDLE` part: it is charged per metre of module width when the module has a hinged or drawer front. (6) The corner carcass is W x H like the others (leg B is in the corner's base fee).
  - *Metal colour, glass tint and decorative fill do not change the price (tested);* the "option deltas for glass/metal" of the task text are therefore only the front-kind choices (a `GLASS` zone, `panelMix` mirror or glass) and the finish pickers; there is no metal or tint delta.
  - *§7.7 sanity (R16):* the hinged 1.80 x 2.40 x 0.58 m wardrobe (two 0.9 m modules, 6 shelves, 2 rails, 3 drawers, tier-0 flat doors, plinth) comes to **26.845 TL excl. KDV (about 32.200 TL incl.)**, not 24.000: carcass 12.096, bases 2.000, fronts 5.759, shelves 1.555, rails 0.605, drawers 3.600, handles 600, plinth 630. The sliding 1.80 x 2.50 x 0.65 m (2 panels, same interior, plinth) comes to **34.936 TL excl. (about 41.900 incl.)** (§7.7 now quotes these two figures). The tests derive each line from the card and pin both totals.
  - *Web:* `KitchenEstimateChip` and `KitchenEstimateGroup` take `family` (`kitchen` default, or `storage`): the chip "+ Dolap ~₺X-Y tahmini" (`data-testid="running-total-storage"`, title "Renoda tahmini, bağlayıcı değildir") beside the kitchen chip, the group "Dolap (tahmini)" (`cost-estimate-storage`) with its own excluded note, range, run numbering ("Dolap n") and the shared disclaimer; texts in `editor.storage.estimate.*` with the kitchen's as fallback. `priceOfScene(state, scene, card, storageCard = RENODA_STORAGE_REFERENCE_CARD_V1)`, `familyBand`, `inFamily`, `scopedTotal(..., family?)`. The storage option picker is priced now (`priced` no longer excludes the storage tool): deltas per choice and the scope total at the storage spread; the module picker and the kitchen scope total ignore storage lines. The storage card rides with the kitchen card in `useComputedCost` (owner-editor only, flag on).
  - *Guards:* `apps/api/src/rooms/cost-estimate.guard.spec.ts` names the storage engine surface and pins that `estimateStorage` is outside the `{ runLines }`-only options; new `apps/web/src/editor/estimate.payload.guard.test.ts` (TypeScript AST) allow-lists the web files that may name the price surface and forbids it, and any price module import, in every `*.api.ts`, the openings persist hook, the share and messaging code, and pins the save mutation's body shape. **Not done:** the HTTP e2e of `kitchen-runs.e2e.ts` is not extended to a storage scene (it needs the e2e stack and the seeded storage line; the structural guards above cover the same payloads, since a storage scene takes the same `summarizeCost` calls); do it in 09k.
  - *Needs a visual check in a browser:* the two chips side by side at 390 px and desktop (wrapping, tap targets, clear of the sheets), the "Dolap (tahmini)" group under the kitchen group, the storage picker with prices (card height with the delta line), the chip title (a tooltip; not available on touch).


### 09k — End-to-end, performance gate, validation
- **Build:** §9 Playwright spec; the `storage-perf` fixture; the phone test artifact checks for the owner
  (iPhone Safari and desktop Chrome); `CV3-09-validation.md` with draw calls, triangles and fps per state.
- **Depends on:** 09g–09j.
- **Done when:** Playwright passes on desktop and mobile projects; the automated budgets pass; the owner's
  phone round meets the §10 frame-rate gate or a listed fallback is applied and re-measured.

- **As built (09k):** `docs/tasks/catalog/CV3-09-validation.md` holds the numbers. Files: `apps/api/test/storage-scene.e2e.ts` (the HTTP storage scene e2e that 09j deferred), `apps/web/e2e/{storageEditor,storagePerfFixture}.ts`, `storage-editor.spec.ts`, `storage-perf.spec.ts`. Deviations: (1) the §9 spec name is `e2e/storage-editor.spec.ts` as written; its tests are the §9 list plus reduced motion, the open-item cap, the flag off and a kitchen smoke through the hub; the "L wardrobe with a corner" and "a stale-capability save is refused" items are covered elsewhere (09c/09d unit tests; the API e2e for the 409), not by Playwright. (2) The `storage-perf` fixture is built in the test through the real tool flow, not seeded on the owner's local perf design (so nothing of the owner's is re-seeded); storage draws are the frame minus the same view with storage hidden, worst of five camera views. (3) The new API suite runs on any `*_e2e` database (`assertE2eDatabase`), not only `keyif_cv3_e2e`. (4) One bug fixed: tap-to-toggle on touch (the press is read on the canvas, the finger lands on the touch hit box first). (5) The fps gate is left to the owner's real-iPhone round (no GPU in the test browser); the draw and triangle budgets pass with no fallback.

### 09l — Optional: arched fronts
- **Build:** an arch profile for `frontStyle: 'arched'` (a raised frame whose top rail is a 12-segment arc; one
  new optional `Part.profile`), mesh support, golden, price factor already present; un-hide the option in the
  line data (a new template revision).
- **Depends on:** 09g. **Done when:** goldens and budgets (≤ 120 extra triangles per door) pass.

## 13. Open questions for the owner

| # | Question | Recommendation |
|---|---|---|
| Q1 | Approve the storage reference rates of §7.7 (and spread ± 20 %)? | Approve as "Renoda tahmini" v1; recalibrate after the first 3–5 workshop interviews. **Pending** (09j ships `renoda-storage-ref-2026-11-23-draft`; on approval replace the numbers, drop `-draft`, update the two §7.7 totals pinned in `storagePrice.test.ts`). |
| Q2 | Launch cards: all four (Gardırop, Kitaplık, TV ünitesi, Vestiyer) or wardrobe + bookcase first? | All four if 09h finishes them; otherwise TV and vestiyer as "yakında". |
| Q3 | Storage only on walls in v1 (no free-standing divider bookcase)? | Yes; free-standing later. |
| Q4 | Tap on a door of the selected item opens it, plus the toolbar button? | Yes, both. |
| Q5 | Decorative fill on by default, stored per item as `decor`? | Yes ("auto"); a run-level "Dekoru gizle" switch. |
| Q6 | Arched fronts in v1 (09l) or after wall treatments? | After; flat, shaker, fluted, cane, glass and mirror cover the trend sheet's main looks. |
| Q7 | Module type names `STORAGE_*` instead of CV3-00's BOOKCASE / TV_UNIT / WARDROBE? | Accept (one engine, presets as templates). |
| Q8 | Run limit 8 per scene is shared by kitchen and storage runs. Enough? | Keep 8 for v1; raise with data. |
| Q9 | Separate go-live flag `CUSTOM_STORAGE_ENABLED`, switched on after the phone gate? | Yes. |
| Q10 | May 09a–09e start before `feature/cv3-01a` is merged? | No (architect review R1, R7): 09a must change `rateCard.ts` and 09d reuses `runs/plan.ts`, both only on that branch. Start right after the merge. |
| Q11 | A storage-heavy design plus the full CV3 worst case (~237 kB) exceeds `DESIGN_BODY_LIMIT` (192 kB); the per-module 1.5 kB bound cannot prevent it. Accept a 413 at that extreme, add a per-scene interior byte budget (it would have to be small, < 10 kB, or the scene limits shrink), or raise the design body limit? | Accept for v1 (the extreme needs 60 six-bay modules and 192 other placements in one room); the editor should show the 413 as "tasarım çok büyük"; revisit with real payload sizes after 09f. Owner/architect decision. |

## 14. Deliverable checklist
Goal §1 · scope §2 · decisions §0 · data model §3 · engine §4 · price §5 · API §6 · web §7 · seed §8 ·
tests §9 · performance gate §10 · constraints §11 · parts §12 · owner questions §13 · self-review §15.

## 15. Architect self-review (rev 1 → rev 2)

Verdict on rev 1: APPROVE WITH CHANGES. Findings and what changed in the body above.

| # | Finding in rev 1 | Severity | Disposition (applied) |
|---|---|---|---|
| A1 | Rev 1 added `metal` and `glass` finish kinds to `ConfigLineOptionsSchema` and to `config`. Both schemas are `.strict()`; an API that returns a kitchen line with the new keys (even empty) breaks every stale web tab's kitchen, not only storage. | Blocker | Dropped. Metal colour and glass tint are declared options (§3.3). The only scene change is `config.interior`. |
| A2 | Rev 1 placed a wardrobe as a single item with all bays inside. It duplicated reflow, corners and opening checks and contradicted CV3-CD-00 ("class A = modules on a wall run, no new schema beyond module types"). | Major | Runs (§4.6) with the reasoning and the accepted costs written down; sliding became a multi-bay module. |
| A3 | Capability key: CV3-CD-00 §3 pencilled `custom-furniture-v3` for wall-surface layouts. | Minor | This spec takes `v3`; the hand-off note (§2.3) gives wall treatments `v4`. CD-00 is research, not a contract; tell the next spec's author. |
| A4 | Module type names contradict CV3-00 §4.1 (BOOKCASE / TV_UNIT / WARDROBE). | Minor | Kept, justified in §3.1, raised as Q7. CV3-00 gets a rev note when 09a lands. |
| A5 | CV3-00 §10 says CV3-09 depends on CV3-07 and CV3-08. Rev 1 silently ignored it. | Major | Stated: design and estimate do not need the quote flow; storage reaches vendors when CV3-07/08 ship, with the `storage` tag (§3.5). Parts 09a–09k have no 07/08 dependency. The order "kitchen 05b/06 before 09" is the owner's call, not a technical one. |
| A6 | Adding enum values makes `RateCardV1Schema`'s "every module type needs a rate" refine throw at import, taking the kitchen estimate down. | Blocker | §3.6 and 09a/09j: narrow the refine to kitchen types in the same commit; a test parses the kitchen card after the enum grows. |
| A7 | Kitchen `FRONT_MAX_H` (1.4 m) would reject every wardrobe door. | Blocker | Storage-only `STORAGE_DOOR_MAX_H` 2.4 m and the top-box rule (§4.5); kitchen constant untouched. |
| A8 | Open state: rev 1 split every storage item into per-front meshes always. A closed 3-module wardrobe would cost about 40 draws instead of 12. | Major (perf) | Two representations (§7.3); the split one only while open or animating; phone cap of 2 open items (I3); interior culling when fronts are opaque. Budgets and fallbacks in §10. |
| A9 | Fill: rev 1 scaled density by device tier, which broke "deterministic per item", and had no scene cap. | Major | Fixed per-item caps independent of the device; a scene cap that drops whole items' fill by distance; two instanced draws per item (§4.10, §7.5). |
| A10 | "Open state must not change validation" was a sentence, not a mechanism. | Major | I1 with an import guard test; `STORAGE_FRONT_BLOCKED` computed from static geometry so the useful warning does not depend on what is open (§4.8, §7.4). |
| A11 | Rev 1 let the server clamp zone heights on resize. CV3-00 §4.2: reject, never clamp. | Major | `fitInterior` is an editor helper called before commit; `resolveConfig` only rejects (§4.2). |
| A12 | Payload: CV3-02 chose "layout lives in options, no payload v2" and V1 has `layout: z.never()`. An interior grid cannot be flat options (32 keys, scalars). | Major | Payload version 2 only for storage templates, read by its own schema; kitchen rows stay version 1 (§3.4). The 4 kB bound per `interior` keeps the design body small (48 zones ≈ 2 kB; a 60-member scene ≤ 120 kB worst case, to be checked against the API body limit in 09f). |
| A13 | Stale clients: rev 1 claimed "old clients show a proxy box". With a strict `config` they fail to parse the scene. | Major | §3.6 states the real behaviour (same as `KitchenRun.worktop`), and that kitchen scenes are unaffected. |
| A14 | Corner modules: the kitchen leg depth is an engine constant (`BASE_LEG_DEPTH`); a 0.58 m wardrobe corner would resolve corner offsets wrongly. | Major | `legDepth` declared option and the 09d task to replace constant reads for corner members, with a report (§4.6). |
| A15 | A storage run with low fillers would be treated as base family and get a worktop. | Major | Dedicated `STORAGE_FILLER` / `STORAGE_END_PANEL` types and the "storage run derives no worktop or cornice" rule (§3.1, §4.6). |
| A16 | The web plan edits many `Kitchen*` files while `feature/cv3-01a` is being merged. | Risk | Engine parts first (no UI files); web parts start only after the merge; each generalisation keeps kitchen tests green (§7.2, §12). |
| A17 | Reserved category: storage templates in `mutfak-modulu` would show a kitchen category on product cards and favourites. | Minor | Second reserved leaf `dolap-modulu` and a generalised guard (§6). Costs one trigger migration; the security reviewer checks the trigger in 09f. |
| A18 | Wall-hung TV shelves and vestiyer hook panels need a wall-run mounting height that storage lines do not have. | Scope | Moved to "later" with the reason (§2.2, §2.3); v1 TV unit and vestiyer are floor modules. |
| A19 | Tap-to-open could steal the tap that selects or starts a drag. | Risk | Only on the already selected item, drags unchanged, button always available (§7.4); raised as Q4; Playwright covers select → tap → drag. |
| A20 | Reference rates were invented. | Risk | Marked [guess], card version `-draft`, sanity-checked against the only published samples, owner approval is Q1 and a 09j exit condition. |

Residual risks, not removed by rev 2:
- **Interior editor complexity on phones.** The grid has many states; 09i is the largest web part. If it does not
  fit one session, split it into (i) zone panel + steppers and (ii) presets + desktop divider drag.
- **`STORAGE_FRONT_BLOCKED` false positives** (a rug or a low pouf is ignored by the 0.15 m rule, a bed is not).
  It is a WARNING and can be muted per run later if the owner finds it noisy.
- **Fluted and cane as material effects** look flat at grazing angles; real relief geometry is an option for
  desktop only, after the phone gate.
- **Sloped ceilings:** fitting to the lowest point leaves a wedge gap; a sloped top panel is listed under later.
- **Kitchen interior (D11):** the grid and motion groups are variant-agnostic, but kitchen generators are not
  touched here; converting them is its own spec.
- **Independent review still due.** This self-review does not replace the architect sub-agent review that
  AGENTS.md requires before implementation.

## 16. Rev 2 — architect review changes

Independent review: `CV3-09-architect-review.md` (1 BLOCKER, 9 MAJOR, 12 MINOR). Applied here:
- R1 (BLOCKER): Zod 4 enum records are exhaustive; `RateCardV1.modules` keyed by a new `KitchenModuleTypeSchema` in
  09a; the track starts after `feature/cv3-01a` is on `main` (§3.6, 09a, Q10).
- R2: 09a scope covers every compile break of the enum growth (`carcassVariantOf`, anchors, admin DTO).
- R3: explicit `assertCustomStorage` server check keyed on storage templates, `features.customStorage` for the web (§3.5).
- R4: `config_template_consistency` replaced with `config_module_category_guard` in 09f (§6).
- R5: 24 zones / 1.5 kB per interior; body-size test against `DESIGN_BODY_LIMIT` (§3.2).
- R6: `partRanges` from `partsToMeshData` for tap-to-toggle (§4.4).
- R7: `planStorage` reuses the kitchen planner; 09d depends on the merge (§4.11, 09d).
- R8: 09b split into 09b1 and 09b2.
- R9: payload-version helpers and widened `configRevisionPayloadSchemaFor` (§3.4).
- R10: storage run decided by line kind (§4.6).
MINOR findings R11–R22 are for the part implementers (see the review).
