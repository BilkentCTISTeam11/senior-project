# MOD-2: Admin authoring for modular systems (JSON, mapping matrix and the "Doğrula" preview)

ClickUp: `z8tj1hu2e3`. Parent: [MOD-00](MOD-00-modular-configurator.md) rev 2.5.1 (§3.2, §7, §8). API:
[MOD-1b](MOD-1b-tables-api.md) rev 2.2 (PR #71).
- **Status:** spec rev 2, 2026-11-04, docs only. The owner gave the go on 2026-11-04 ("geç").
- **Review:** rev 1 had an independent architect review (APPROVE WITH CHANGES: 1 blocking, 7 major, 6 minor,
  2 nits); all findings are applied (§11).
- **Depends on:** MOD-1b merged. The UI talks to the MOD-1b admin API plus the small additions in §6.

## 1. Goal and scope
An admin (area `catalog`) can do all of this without SQL:
- create a modular system;
- write and freeze revisions;
- map module × finish to products;
- see each preset laid out in 3D;
- activate the system.

This is the tool used to author Bagley in MOD-5.

Out of scope:
- vendor self-service (MOD-6);
- 3D connector handles (Later);
- the end-user configurator (MOD-3).

Admin authoring is mainly done on desktop. At phone width there is no horizontal page scroll, and the matrix scrolls
inside its own container.

## 2. Pages and navigation
- **Navigation:** a new entry, "Modüler sistemler", in `productsNav` (`apps/web/src/admin/nav.ts`, `areas: ['catalog']`).
- **Routes:** under the `/admin` tree in `router.tsx`, lazy-loaded like the other admin pages.

| Route | Page | Content |
|---|---|---|
| `/admin/modular-systems` | `AdminModularSystemsPage` | `AdminTable` with name, vendor, status chip, current/published rev and `mappingCount`. Filters: status, vendor. A "Yeni sistem" button inside `AdminWrite`. |
| `/admin/modular-systems/new` | create form | Fields: vendor (search), name, slug (auto from name, editable), category (subtree of `moduler-kanepe`). `POST`, then navigate to the detail page. Errors: `MODULAR_SLUG_TAKEN`, `MODULAR_CATEGORY_INVALID`, `MODULAR_VENDOR_INVALID`. |
| `/admin/modular-systems/:id` | `AdminModularSystemPage` with `SubNav` tabs | **Genel**, **Modüller** (revision editor), **Eşleme** (mapping matrix), **Doğrula** (preview). |

**Genel tab**
- Name edit.
- Status actions, each through a `ConfirmModal`:
  - **Yayınla** (DRAFT→ACTIVE) and **Yeniden yayınla** (HIDDEN→ACTIVE): the modal first lists the ACTIVE
    preconditions from `POST validate`.
  - **Gizle** (ACTIVE→HIDDEN): needs no precondition.
- A refusal shows `MODULAR_STATUS_INVALID` with its `reasons` as Turkish lines (§5).
- Facts (`AdminFact`): `currentRev`, `publishedRev`, `contentVersion`, `moderatedVersion`, created/updated.

## 3. Modüller tab: revision editor
The tab authors the next revision's payload (MOD-00 §3.2). It has two synchronised views over one draft.

### 3.1 Form view
- **Module table** (≤ 16 rows):
  - key, `moduleType` (select), TR/EN labels, `w`/`d` in cm (stored in m, rounded to 1e-4);
  - connectors, from the default table. The **"Kaydır"** nudge moves **only z** of a LEFT/RIGHT connector, by at most
    ±10 cm and clamped to |z| ≤ d/2. FRONT connectors are fixed, because `onFace` requires them on their face within
    5 mm (MOD-00 §3.2 note, rev 2.5.1);
  - profile: one per module (default `seat`). A payload whose connectors carry different profiles is shown as
    "özel – JSON'da düzenle", and the form never overwrites it.
- **Finishes table** (≤ 48): key, TR/EN labels and colour, in order. The first finish is marked **"varsayılan"**,
  because ACTIVE coverage needs it.
- **Presets table:** key, TR label, shape, and chain as ordered module keys.
- **Rules:** `maxModules` (1–8), `openEnd` (WARN/BLOCK).

### 3.2 JSON view
A monospace `<textarea>` (`adminControl font-mono`) holds the full payload, including `payloadVersion: 1`. Parse errors
show the line and column.

### 3.3 Default connectors
`defaultConnectors` already exists as test-only code in `compositionTestKit.ts`.
- It moves into `compositions.ts` as the exported `defaultConnectors(moduleType, {w, d}, profile) → Connector[]`, with
  stable keys `l`/`r`/`f`. The test kit then imports it, so there is one copy.
- It implements the MOD-00 §3.2 table, including FRONT `mates`.
- Changing the type or the footprint recomputes the connectors and keeps the z nudge.
- The UI never computes connector positions itself.

### 3.4 Draft and save
- The draft lives in component state. It is also kept in `localStorage` per system id as a convenience, with every
  access wrapped in try/catch.
- **Save is disabled** while the engine's `validateModularRevPayload`, run client-side, reports reasons.
- The client also **pre-checks footprints** against the detail mapping dims (§4), so a change that would break mapped
  products is visible before saving.
- **"Revizyonu kaydet"** posts `{baseRev, payload}`. `baseRev` is the `currentRev` at load, or `null` for the first
  revision.
- **Errors:**
  - 422 `MODULAR_PAYLOAD_INVALID {reasons}`: shown next to the rows when a reason names a key. On an ACTIVE or HIDDEN
    system this includes `footprint:<module>:<finish>` reasons.
  - 422 `MODULAR_ACTIVE_COVERAGE {presets}`: names the presets the change would break.
  - 409 `MODULAR_REVISION_CONFLICT`: offers "Güncel revizyonu yükle".
- A saved revision is **immutable**, and the tab says so ("Kaydedilen revizyon değiştirilemez; yeni revizyon oluşur").
- **Revision history:** a list of (rev, date), each with a read-only JSON view and **"Bundan başla"**, which copies the
  revision into the draft and keeps the loaded `baseRev`.

## 4. Eşleme tab: mapping matrix
### 4.1 Grid
Rows are the modules of the current revision; columns are its finishes. Each cell shows one of:
- the mapped product (thumbnail, name, price) and its footprint delta (`dw`/`dd` in cm; green when ≤ 1 cm);
- "—" when unmapped;
- a retired-key badge, for a row with an older revision's key. It offers only **Kaldır**: the row still holds its
  product, so mapping that product again fails with `taken` until the row is removed.

The deltas are computed **on the client** from `detail.mapping[].product.width/depth` against the payload footprint,
with the same `≤ 0.01 m + 1e-9` rule. ANALYST, who is refused `validate`, therefore still sees correct cells.

### 4.2 Cell picker (modal)
- Search uses the candidates read (§6). A variant select appears when the product has variants.
- Each result shows width × depth and its delta to the module's nominal footprint, so a wrong product is visible
  before saving.

### 4.3 Edits
- Edits collect as a change set of sets and removes, shown as a pending count. A set and a remove on the same key
  collapse on the client; the server would answer 422 `duplicate`.
- **"Eşlemeyi kaydet"** sends **only the changes** (`PUT … {contentVersion, set, remove}`). The server sorts them, and
  unchanged rows are never resent (MOD-1b §6.2).
- **Errors:**
  - `MODULAR_MAPPING_INVALID {entries: [{index, reason}]}` marks the cells and leaves the change set pending. A
    commit-time refusal without an `index` shows a banner instead.
  - 409 `MODULAR_SYSTEM_VERSION_CONFLICT` reloads, then rebases the pending changes: entries whose key is gone are
    dropped, entries already equal on the server are dropped, and the rest are kept.
  - `MODULAR_ACTIVE_COVERAGE` explains which preset would break.
- **"Aileden doldur"** is deferred to MOD-5, and is added only if the Bagley products have families by then.

## 5. Doğrula tab: preview
- **Data:** `POST /admin/modular-systems/:id/validate` returns payload issues, preset layouts (transforms and bounds)
  and the coverage matrix.
- **Finish selector:** the default is the first finish.
- **One 3D tile per preset**, using a lazy `ModularPresetCanvas` on the `components/catalog/ModelCanvas.tsx` pattern:
  - drei `Stage` and `OrbitControls`;
  - each member loads `useGLTF(mobileGlbUrl ?? glbUrl)` from the detail mapping URLs (§6), is cloned per instance and
    placed with the returned transform, in the MOD-00 frame (glTF +Z front);
  - members go through the **editor's model normalisation** (`geometricSize.ts`), and `Stage` never rescales an
    individual member, so the gaps seen here are the ones the editor will show;
  - unmapped members render as a grey box of the nominal footprint, labelled with the module key;
  - an outline of `compositionBounds` with the overall width × depth.
- **Reasons under each tile:** in Turkish, with a per-module coverage row.
  - The validate reasons are layout and payload codes (`polarity`, `unknown`, `overlap`, `preset-*`, …), so they get
    their own texts, `admin.modular.reasons.*`.
  - The same set covers the mapping reasons (including `duplicate`) and the PATCH reasons (`path:`, `no-revision`,
    `payload:`, `coverage:`, `hidden:`, `footprint:`).
- **Top-view toggle:** an orthographic camera, used to check gaps against the 1 cm rule (the MOD-0 A–G check).
- **Phone memory:** at most one canvas is mounted at a time, and tiles stay thumbnails until tapped. On unmount, a
  tile calls `useGLTF.clear` for its URLs and disposes its clones.

## 6. API additions (small, in MOD-2)
There is no general admin products list today; `admin-products.controller.ts` only serves the moderation queue.
- **`GET /admin/modular-systems/:id/candidates?q&page`** (catalog area, read-only, throttled):
  - returns the system vendor's non-deleted products in the system category subtree, using the recursive CTE pattern
    of `catalog/products.service.ts`, at most 50 per page;
  - takes vendor and category from the system, so no filter can be abused;
  - row shape: `{id, name, status, width, depth, price, thumbnailUrl, glbUrl, mobileGlbUrl, variants[{id, name, available}], mappedAt?: {moduleKey, finishKey}}`.
- **Detail mapping rows** gain `thumbnailUrl`, `price`, `glbUrl` and `mobileGlbUrl` (the current asset). They are
  admin-only and are also returned for non-public products. This is an additive response change, and `schema.d.ts` is
  regenerated.
- **Web interfaces** are hand-written (the web does not import `@keyif/api-client`). A test asserts their keys match
  the generated schema for the modular routes.

## 7. Implementation notes
- **Data layer:** `apps/web/src/admin/modular.api.ts`, with react-query hooks on the `admin/products.api.ts` precedent
  (`useCatalogMutation`: invalidate on success, re-invalidate on 409).
- **Errors:** shown through `apiErrorMessage`, with new `admin.errors.MODULAR_*` keys.
- **Read-only roles:** every write control sits inside `<AdminWrite>`, so ANALYST sees read-only pages. `validate` is
  a POST, which ANALYST is refused (MOD-1b §6.2), so the Doğrula tab shows a short notice instead of the button.
- **i18n:** `admin.modular.*` (including `reasons.*`) in `tr.json`/`en.json`. The Turkish copy is plain and short.

## 8. Tests
- **Engine:** the moved `defaultConnectors` reproduces the A–G fixtures in `compositions.test.ts`, and the test kit uses
  the exported copy.
- **Web unit** (vitest, `createRoot` + `act`, hooks mocked as in `AdminPlacementPage.test.tsx`):
  - form ↔ JSON sync, parse errors, cm→m rounding;
  - the z-only nudge;
  - client-side validation blocks save;
  - the footprint pre-check;
  - the change set sends only changes, collapses a set and remove on the same key, and rebases after a 409;
  - `{index, reason}` marks cells, and the banner appears without an index;
  - the retired-row Kaldır;
  - reasons texts;
  - `AdminWrite` read-only rendering.
- **API (candidates):**
  - wrong vendor or category is excluded;
  - paging and `q` work;
  - MODERATOR and VENDOR_OPS get 200, CONTENT_EDITOR gets 403;
  - detail mapping URLs are present.
- **Playwright** (`apps/web/e2e/admin-modular.spec.ts`, mobile + desktop).
  - **Fixture (SQL):** a Bagley-like vendor and products from the MOD-0 Dove footprints. The presets are straight,
    L-right, the corner-sofa L (test D) and the wedge L (test E).
  - **Steps:**
    1. create a system;
    2. author modules in the form;
    3. save rev 1;
    4. map Dove;
    5. Doğrula shows the presets without issues;
    6. Yayınla;
    7. a wrong-footprint product is refused in the matrix.
  - **Assertions:** the tile DOM and its issue rows, not WebGL pixels (fixture products have no GLB and render as grey
    boxes).
  - **ANALYST run:** the pages render, and Doğrula shows the notice.
- **Phone check** (owner, optional): the list and the Doğrula tab at phone width, with no horizontal page scroll.

## 9. Expected Bagley state (MOD-5 readiness)
- The 3 products that fail the 1 cm check stay unmapped, and the picker shows the reason for each:
  - Stone armless chair, 8.2 cm off;
  - Linen armless loveseat, 2.7 cm off;
  - Linen armless sofa, 13 cm off.
- Linen (8 types) and Stone (6) are partial. That is allowed, because ACTIVE needs only the default Dove.
- With Linen or Stone selected, Doğrula shows the missing cells as grey boxes.
- Module types come from the renders (MOD-0 finding 1). For example, the "Left-Facing Sofa Chaise" is arm-right.

## 10. Risks
| Risk | Mitigation |
|---|---|
| Hand-written JSON errors | Form view by default; engine validation client-side; JSON only for power edits. |
| Wrong product in a cell | Delta shown in the picker before saving; server refuses anyway. |
| Phone memory in Doğrula | One canvas at a time; `useGLTF.clear` on unmount; 1024 derivatives. |
| Drift between web interfaces and API | Key-match test against the generated schema. |
| Validate `category` check covers only up to the grandparent | Harmless for the shallow `moduler-kanepe` tree; MOD-1b follow-up. |

## 11. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| 1 BLOCKING no admin products list | §6 `GET …/:id/candidates`; §4.2 picker uses it |
| 2 no URLs or price in detail | §6 detail mapping rows gain thumbnail, price and GLB URLs |
| 3 ANALYST cell deltas | §4.1 client-side deltas |
| 4 nudge vs `onFace` | §3.1 z-only for LEFT/RIGHT, FRONT fixed; MOD-00 note |
| 5 `defaultConnectors` already exists | §3.3 move from the test kit; keys `l`/`r`/`f`; one profile per module |
| 6 save errors | §3.4 footprint reasons, `MODULAR_ACTIVE_COVERAGE`, `baseRev` |
| 7 retired rows | §4.1 Kaldır only |
| 8 reasons i18n + normalisation | §5 `admin.modular.reasons.*`; editor normalisation, no `Stage` rescale |
| 9 list / create / Gizle | §2 `mappingCount`, `MODULAR_VENDOR_INVALID`, Gizle without preconditions |
| 10 change set | §4.3 server sorts, collapse, banner, rebase rule |
| 11 form details | §3 `payloadVersion`, rounding, default finish marker |
| 12 Bagley readiness | §9 |
| 13 GLB cache | §5 `useGLTF.clear` |
| 14 tests | §8 DOM assertions, D/E presets, ANALYST, candidates authz |
| 15 Aileden doldur | §4.3 deferred to MOD-5 |
| 16 validate category depth | §10 risk; MOD-1b follow-up |
