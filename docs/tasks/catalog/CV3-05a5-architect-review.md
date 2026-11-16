# CV3-05a5 architect review (spec rev 1)

Reviewer: independent architect, 2026-11-07, read-only, against `998698eb`.

## Verdict: APPROVE WITH CHANGES

The direction is sound: derived thumbnails, a tier-keyed reference card, a pure function in `scene-engine`, estimate kept apart from the vendor total, no migration. Most cited facts check out (the `cost.ts` `configuredLines` skip, `EditorShell.tsx:216-224` showing `cost.total`, the freeze in `configTemplates.ts:237-258`, `tier` unread by the engine, `Sheet.tsx:39/73`). Nothing blocks starting 05a5a, but five Major items change the contract and must be fixed in the spec first.

## Blocking
None.

## Major

**M1. "delta == total change" cannot hold with `priceDelta(... swap option)`.**
`setLook` (`kitchen.store.ts:931-953`) skips slotted appliance items, modules whose `payload.finishKinds` lack the kind, and modules where `reconfigured` refuses. A pure "swap the option on every member of the scope" gives a different number. Mixed values within a scope are also undefined (§3.2 "current selection in that scope"). Fix: compute the delta on the scene that `setLook`/`setRunParts` would actually produce. Add a `preview` flag to `setLook` (as `setCorner` and `setModuleConfig` already have) or extract its reducer as a pure function. Price `after - before` from that. Define the baseline for a mixed scope as "Karışık" with deltas relative to the scope's most common value (the `runMode` rule at `KitchenModuleSheet.tsx:142-151`). Add a golden test with a slotted housing and a refused module.

**M2. Compute deltas per distinct tier, not per option.**
Price depends only on `tier` per kind, so a 64-option kind needs at most 10 evaluations. The "≤ 64 evaluations, < 5 ms" budget in §7 is needlessly pessimistic. Cache the result by `(scope, kind, tier)` and invalidate on settle. This also removes most of the new drag-perf risk.

**M3. The CV3-07 "no rework" claim is overstated.**
CV3-00 §5.2 fixes the rate card as `base + perMetreWidth·w + perM2Front·frontArea + perDrawer·n + perShelf·n + finishTier·k + slotFee + worktop/m + plinth/m`.
The spec's card (§5.1) differs:
- It splits the finish into three per-kind tier tables (front area, handle pieces or metre, carcass width).
- It drops `perDrawer`, `perShelf` and `slotFee`.
- It adds a `unit: 'metre'` flag for gola.

CV3-07 would then have to change the vendor rate-card schema or the function. Fix: either align the spec's card to CV3-00 §5.2 (and say that per-kind tiers amend it), or amend CV3-00 §5.2 in this spec's rev and list the vendor-card schema as `RateCardV1 = { version, source, spreadPct, modules, tiers: {frontFinish, handle, carcass, worktop}, plinthPerM, cornicePerM }`. Make `RENODA_REFERENCE_CARD_V1` and the vendor card the same Zod-validated type now. Also resolve the contradiction in §5.6: web shows the server vendor-median total but local reference deltas, so option deltas and totals would disagree. Rule: deltas and totals always come from the same card. When a server band exists, the picker shows deltas only if the card is also available client-side, otherwise it hides deltas and shows "Dahil / fiyat farkı var". State that explicitly.

**M4. Integer-kuruş and rounding are asserted, not specified.**
Scene widths are float metres (`config.width`); the spec multiplies `rate · width · height`. "Integer arithmetic (no float drift)" (§8) is therefore not achievable as written. Fix: define the conversion once. Use `mm = Math.round(m·1000)`. Area in mm² gives `Math.round(rateKurus · mm / 1000)` per line, then sum the integers. `spreadPct` in basis points with `Math.round`. Display rounding (₺100 totals, ₺50 deltas) happens only at the display layer, never inside the sum. Otherwise a rounded delta will not equal the rounded total change. Also specify the `tier` undefined case: the schema field is optional (`configTemplates.ts:217`), the spec only says "unknown tier -> highest". Undefined should be tier 0, and "unknown" should be a tier that is absent from the table. State both.

**M5. §6 and 05a5d cite call sites that do not behave as described.**
- There is no `designs.service.ts` under `apps/api/src/designs`. The real path is `apps/api/src/rooms/designs.service.ts:226-230, 326-402`. It already calls `summarizeCost(... templates)` in `evaluate` and returns `cost` on every save and read.
- So the "set when `templates` are passed" rule in §5.3 means the estimate silently lands in every save response, and any future persisted cost snapshot that passes templates.
- The public share path calls `summarizeCost(scene, new Map())` without templates (`sharing.views.spec.ts:50`; `publicCost` at `CostSheet.tsx:17`) and so would show no estimate. That is accidental, not enforced.

Fix: make the estimate opt-in, `options: { estimate?: RateCardV1 }`, never inferred from `templates`. Then the web (`costOf.ts:37`) passes the reference card, the API passes it only when explicitly decided (Q6), and a test pins "share and inquiry never carry `estimate`". Correct the file references in §6. Say whether the save response should include the estimate (cost: an extra payload per save, and the client recomputes it anyway; recommended: no).

## minor

**m1. Reference card in the client bundle (Q5): acceptable, with a caveat.**
It is Renoda's own data and the plan's server-only rule is about vendor cards. But CV3-00 §5.2 bounds vendor cards to 0.5-2x the reference. With the reference public, a vendor can see the anchor and the cap and set 2x. Mitigation (already CV3-00's moderation): require >= 3 cards before a vendor-median band is shown, and keep the bound server-side only. Record this in §11. The bundle also goes stale, so every estimate must carry `cardVersion`; show "tahmini" only, never a "güncel" claim.

**m2. "Add or hide only" does not force a separate rate card; the tier design is the simple path.**
`sameEntry` (`configTemplates.ts:238-243`) compares every key except `hidden` and labels, so a price key on the option row would freeze prices, as §5.4 says. A tier-keyed table is the minimal path. Two limits to state in the spec: (a) the manifest tiers are coarse today (fronts 0-1, handles 0-1, carcass 0-1, worktop 0-2 in `renoda-standard-line.v1.json`), so Q1's "price steps visible" requires new tier numbers, which means a card change plus a deploy, not just an option row; (b) the §4.1 claim "adding an option = one row" is only true when it reuses an existing tier. Reword it.

**m3. Reusing main's catalogue sheet.**
Only the look is reusable. `CatalogSheet` is bound to the product API (`useInfiniteProducts`, `useCategoryTree`, `addItem` and friends; `CatalogSheet.tsx:29-149`) and to the store's non-stacked `Sheet`. The spec correctly builds new stacked sheets (§3.3). Reword "reuses the look and behaviour of main's catalogue sheet" to "reuses its card layout and tokens". Extract a small shared `CatalogCard` or grid shell only if main's version can be imported without the product hooks; do not couple to `CatalogSheet`. Also check 05a3's merge from main for the `Sheet` snap behaviour (`sheetSnap.ts:5-9`, stacked default `half`).

**m4. Generated SVG thumbnails: feasible and cheap.**
A pure function `kitchenCardGlyph.ts` over `doors/drawers/shelves` is cheap. Risks: (a) the `doors/drawers/shelves` option keys must be read per `moduleType` from the revision payload, so list the keys per type, and a template without them falls back to the plain box; (b) SVG ids from `useId` or none, to avoid gradient-id collisions across 30 inline SVGs; (c) snapshot tests are brittle, so test structural facts (door count, aspect ratio) instead of the full string. Texture-as-CSS-background (§4.3) is "verify first": drop it from 05a5b unless the texture is already in the bundle.

**m5. a11y of the card grid.**
- Module cards as plain buttons in a `ul`, option cards as a `radiogroup`: right. But a grid with 2D arrow-key navigation needs the column count at runtime. Compute it from the container width via `ResizeObserver` (not the CSS breakpoint) or the arrows go to the wrong card.
- Accessible names carrying price twice (name plus visible text) are read doubly. Use `aria-labelledby` or `aria-describedby` on the existing visible nodes instead of a hand-built string; keep a single source for the translation.
- Announcer text for price changes should be debounced and not repeat on every re-render (the 400 ms rule is there; add that the same text twice is suppressed).
- Tab row: sticky tabs with `role=tablist` inside a modal sheet need the focus-trap tests of `Sheet.tsx:92-112` extended. Esc order (picker before kitchen sheet) needs a test.
- Disabled cards with a reason: keep them focusable (`aria-disabled`), as in `KitchenControls.tsx:62`.

**m6. Perf: no effect on `useFrozenDuringRunDrag`, with one condition.**
The hook (`useFrozenDuringRunDrag.ts`) holds the scene while `runDrag` is active. The new estimate must be derived from the frozen scene (the same selectors `useCostSummary` uses at `CostSheet.tsx:18-22`) and the running-total chip must use `useFrozenDuringRunDrag` too. Otherwise `EditorShell`, which already uses the hook (`:61`), gains a per-frame cost. Add a render-count test: no estimate recompute during a drag. Run the 05a3 fps check on the owner card, which the spec already lists as item 7.

**m7. Security / public surface.**
No new endpoints, so the surface is unchanged: `config-lines` is `@ApiBearerAuth` and under the global throttler (`app.module.ts:81`). Two points to add: (a) "no price from the client is stored" holds only while the API never accepts an `estimate` field. Add a schema test that the design save DTO rejects an unknown `estimate` key (`strict`). (b) The CV3-08 quote request must recompute from the saved design and never read a client number (the spec says so in §5.5; make it a CV3-08 acceptance line). Legal: the plan gates legal text before CV3-07/08, and this spec shows prices earlier. The flag stays off in production, which is fine, but say that the legal approval of the disclaimer is a flag-on gate, not only a 05a5d item.

**m8. Small corrections.**
- The `IndicativeBadge` already exists (`components/catalog/IndicativeBadge`, used in `CostSheet.tsx:6`); reuse it for "tahmini" rather than a new string.
- `CostSheet` is lazy at the sheet level; if the pickers use `React.lazy`, check that the `Sheet` stacked focus return works with a lazily mounted child (§3.3 "focus returns to the opener").
- §3.1 step 4: closing the picker on card tap and leaving "Hedef seçin" matches today's flow, but state what happens if the user taps "+" again while an insert is pending (replace the pending module, do not stack).
- Q2 and Q3 are the right questions. Add Q7: are option prices per m2/per piece shown as "birim" anywhere? (Recommend no.) Q4: also ask who maintains the card after launch.

## Parts and tests
- Order a -> b -> c -> d is right; 05a5a is independent and testable. Add to 05a5a: the shared `RateCardV1` Zod type (M3), the opt-in estimate (M5), the rounding contract (M4).
- 05a5b needs the `setLook` preview or pure reducer (M1) as its first commit, with the slotted/refused golden.
- Parity test (web vs API) is meaningful only if the API path actually calls the function; since the API will not attach an estimate (M5), reduce it to "same fixture, same output from the exported function" plus a test that `summarizeCost` leaves `total`/`vendors` byte-identical.
- Add a test that a stored design with an option `tier` missing, and one with a tier not in the card, never prices at 0.
- Playwright "delta == total change" should use a kitchen with a slotted appliance and one refused module, otherwise it passes trivially.

## Answers to the brief
- Pricing pure, shared, server recompute without client trust: yes after M3-M5.
- CV3-07 hand-over no rework: not yet (M3).
- Shipping the Renoda card to the client: acceptable (m1).
- Freeze forces a separate card: tier-keyed card is the right and simplest path (m2).
- Scene, schema, capability claims: correct; no migration and no new capability needed, old clients are safe because only existing config fields are written (`capabilities.ts:48-54`).
- Reuse of main's catalogue: look only (m3).
