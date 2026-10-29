# CV2-09a2 independent API and security review

Reviewer: independent API/security reviewer (did not write the code), 2026-10-27, branch `feature/catalog-v2`, base `458c18b`, uncommitted tree.
Scope: `apps/api/src/rooms/designs.service.ts`, `apps/api/src/catalog/recess-gate.spec.ts`, `apps/api/test/recess-engine.e2e.ts`,
`recess-engine-gate-off.e2e.ts`, `test/helpers/recess-fixture.ts`, and the engine entry points the API reaches
(`packages/scene-engine/src/recessPlacement.ts`, `productDims.ts`, `validation.ts`), against CV2-09a2-recess-engine.md, CV2-09-recessed-items.md,
the owner decisions D1-D8/E1/E2 in CV2-09-architect-review.md and CV2-09a2-validation.md.
Nothing edited except this file; nothing committed.

## Verdict: ACCEPT WITH FIXES

No exploitable server-side defect. The gate holds and the server trusts only catalogue data. The fixes below are one process item (the
enable-step preflight), one cheap amplification bound, and test and helper hardening. None blocks merging with `RECESS_ENABLED` off.
R-01 must be done before the gate is turned on.

## What I ran (evidence)

| Check | Result |
| --- | --- |
| `apps/api` `pnpm test` (vitest unit) | 29 files, **426 passed** |
| `recess-engine.e2e.ts` + `recess-engine-gate-off.e2e.ts` via `vitest.e2e.config.ts`, `DATABASE_URL` swapped to `keyif_catalog_e2e`, `REDIS_URL=redis://localhost:6379/6`, `RATE_LIMIT_ENABLED=false` | 2 files, **8 passed** (6 gate on, 2 gate off) |
| Leftover rows after the run (`cv2-09a2*` users, products, categories, rooms, designs, assets_3d) in `keyif_catalog_e2e`, read-only count | **0 in every table** |
| Throwaway DoS probe (scratchpad, engine source only, no DB) | see R-02 |

Only `keyif_catalog_e2e` and Redis DB 6 were used. `keyif_catalog`, `keyif_mobile*`, `keyif_editor` and API 3100 were not touched.
The DB URL was derived in the shell from `.env` and the password was never printed.

## Confirmed good (checked, not just read)

**Gate off is unchanged.**
- Every new branch in `validation.ts` is entered only through `isRecessGuest(p.dims)`, which needs `recessEligible === true` and a positive
  depth. With the gate off, `assembleRecess` returns `ORDINARY_RECESS` (0, false, null) before `productDimsOf` sees it (`recess.ts:37-42`).
- `acceptsRecessed`, `recessShape` and the asset ids are populated while the gate is off, but they are read only inside the recessed branch
  (`validation.ts:327-346`), the wall-host check, and `recessPlacement`. None is reachable for an ordinary guest.
- `p.dims.recessPlacementReason` (`:348`) is null when off.
- The rewritten pair loop is equivalent to the old one: `continue` on a different host, then the legacy overlap test when not both guests are recessed.
- The unit test asserts byte-identical `validateScene` JSON. The gate-off e2e proves the same over HTTP: the top is valid, the recessed base
  is `base-height`, the 2 cm overhang is allowed, the legacy `ITEM_OVERLAP` warning is kept and five guests carry no cap.

**The server trusts no client recess data.**
- Depth, eligibility, shape and the asset ids come only from `catalogFor`. It queries `assets: { isCurrent: true, status: 'VALIDATED' }`, orders by
  version desc and takes 1, then runs `assembleRecess` (`pickCurrentValidated`) over that row. Root geometry is the same strict-current row.
- `evaluate()` (`designs.service.ts:292-300`) never passes `recessRootGeometry`. That option is reachable only from the web editor.
- The request body is `SceneDocumentSchema`-parsed. `PlacedItemSchema` is a plain `z.object` (no `passthrough` or `catchall`), so extra keys such as
  `resolvedRecessDepth`, `recessEligible` or a root pose are stripped before validation. The stripped object is what gets persisted.
- A root's pose comes from the scene's own item, which is client-controlled by nature. Its geometry, capability and slug come from the DB.
- There is no way to inject a depth or a root pose.

**Graph strictness.** Every relation goes through the unchanged `surfaceHostOf` over an index of the same `scene.items`. Duplicate, unknown,
nested and self parents never resolve. `recessGroups` and `recessedHosts` therefore cannot count a guest the validator rejected.

**API contract.**
- No new `IssueCode`: `git diff` on `validation.ts` shows none, and `details.reason` stays free-form.
- `packages/api-client/openapi.json` and the DTOs are unmodified (`git status` clean for `packages/api-client`). No regeneration is needed.
- The `catalogFor` return type is unchanged (`dims`, `priced`, `recess`) and `messaging.service.ts:356` only reads `priced`.
- The `recess` map is derived from `dims` through `recessFieldsOf`, so the 09a1 parity is preserved.

**`details.reason` values** are the nine fixed strings in `RECESS_ISSUE_REASONS` plus the existing support and graph reasons. Messages are
constant English text. `itemIds` echo only ids the client sent. No coordinates, depths, asset ids or SQL-derived text are returned.

## Findings

### R-01 Medium (process, blocks the gate flip, not the merge): no executable enable-step preflight for the saved-design flip

Where: `designs.service.ts:292-300` (`evaluate`, used by `get` :85, `save` :143, `check` :194), `validation.ts:327-346` and `:348`,
CV2-09a2-validation.md "Open items and risks".

Scenario:
1. The gate is turned on (D1 or D5 step).
2. Any stored design that has an ordinary sink at `topY` on a product that now resolves a positive depth gets `ANCHOR_SURFACE base-height` BLOCK.
3. Any ordinary SURFACE guest of a product with a positive category default and no current asset gets `recess-depth` BLOCK, with no saved-tuple warning exemption.
4. `PUT /designs/:id` then returns 400 `PLACEMENT_BLOCKED` for every save of that design, including an autosave that touches an unrelated item.
5. `GET` stays readable, with the issue in `validation`.
6. The 09a2 validation doc records only the store-resnap risk (09b1). The saved-design preflight exists only as prose in
   CV2-09a1-validation.md ("Saved SURFACE items/designs ... as already required"). There is no query or script, and 09a2 does not carry it forward.

D5 accepts the BLOCK. What is missing is knowing the blast radius before the flip.

Fix:
- Add a read-only dry-run (a scratchpad or `scripts/` script, run on a DB snapshot or the target DB read-only). It would load every non-deleted
  design and room, build dims with `catalogFor(scene)` under `RECESS_ENABLED=true`, run `validateScene`, and list design id, item id and reason
  for every new `base-height`, `recess-*` or `cutout-limit` BLOCK that the gate-off run did not have.
- Record the counts in the enable-step validation doc.
- Restate in CV2-09a2-validation.md that the flip makes every stale saved sink a save-blocker until relevel.
- State explicitly that an old client's autosave fails with 400 (already accepted for stale tabs in index section 1).

### R-02 Low: the four-opening cap does not bound `validateScene` work or response size; the pair loop is quadratic and the new BLOCK pairs go into the 400 body

Where: `validation.ts:568-583` (pair loop), `designs.service.ts:144-151` (`PLACEMENT_BLOCKED` with `details: validation`).

The cap does bound `recessCutoutsByHost` and `recessPlacement` (at most four geometry calls per host). It does not bound `validateScene`.
That function still evaluates all n recessed guests and emits one `recess-overlap` BLOCK per overlapping pair.

Measured with engine source in a scratchpad harness: 400 tiny recessed sinks on one counter, from a request body of about 70 KB (inside the
Express default 100 KB limit).

| Run | Time | Issues | Serialized size |
| --- | --- | --- | --- |
| Recess path | 120 ms | 55,801 | 8.3 MB |
| Gate-off baseline (legacy `ITEM_OVERLAP` warnings) | 95 ms | 56,201 | 8.4 MB |
| Spread over 100 hosts | 64 ms | about 1,000 | not measured |
| 1,500 guests on one host (engine only, beyond the body limit) | about 0.9 s | 787k | not measured |

So the amplification (about 120x) and the cost already exist and the slice does not worsen them. Two things change on the gate-on path:
- `PUT` now returns those pairs as BLOCK inside a 400 body instead of a 200 with warnings.
- `/check` has no placement quota (only `save` calls `assertUser('design.place')`).

An authenticated user can make a 70 KB request cost about 0.1 s of CPU and about 8 MB of response, repeatedly.

Fix (cheap, keeps all contracts):
- In the pair loop, skip recessed-recessed pairs for a host that already has the `cutout-limit` BLOCK. The host is blocked anyway, so this bounds
  the new BLOCKs to at most 6 per host after the cap.
- Truncate `details.issues` in the `PLACEMENT_BLOCKED` body the way `SCENE_INVALID` already does (`slice(0, 10)`), or cap the total issue count (for example 200) with a final aggregated issue.
- Optionally apply `assertUser('design.place', scene.items.length)` to `check` as well.

### R-03 Low (spec-sanctioned, document it): an unchanged saved tuple lets a legacy ordinary guest become recessed on a root that never accepted recess, with only a WARNING

Where: `validation.ts:325-334`.

`previousSurfaceBindings` proves only persistence, as the code comment in `surfaceBindings.ts` says. Scenario:
1. A saved sink sits on a worktop with `carriesItems` true and `acceptsRecessed` false, at the ordinary top.
2. After the gate is on, a crafted `PUT` moves the sink to `baseY` and keeps the same product, parent and host product.
3. The server answers `SURFACE_HOST_NO_LONGER_ALLOWED` WARNING and saves, although that root was never admitted for recess.

Geometry, margin, depth and cap still apply. This follows 09a2 spec section 4 ("same saved tuple may retain a capability downgrade WARNING"), so
it is not a defect. The warning text also says the surface "no longer accepts new items", which is misleading for the recess case.

Fix, either:
- Accept and note it in the validation doc, or
- Give recess its own text ("This supporting surface no longer accepts recessed items.") and restrict the exemption to guests whose saved
  tuple exists. A saved-y or saved-recessed flag in `PreviousSurfaceBindings` would be a larger change; do not take it in this slice.

### R-04 Low: e2e gaps on the server trust boundary

Where: `apps/api/test/recess-engine.e2e.ts`.

The e2e covers these:
- gate on and off
- derived base accepted, then saved and reloaded
- ordinary top blocked
- margin boundary at 0.82 and 0.83
- overlap BLOCK with no WARNING
- tap warning once, and edge contact clean
- five-child `cutout-limit` with ordered ids
- downgrade WARNING versus a changed tuple
- non-current asset not borrowed

It does not cover these:
1. A request that injects recess data. Send placed items with extra keys (`resolvedRecessDepth`, `recessEligible`, `recessShape`, `rootGeometry`)
   on a product that is ordinary, either gate-off or non-current. Assert an identical verdict with and without the keys, and that `GET` returns
   the item without them.
2. The server reasons `recess-wall-host`, `recess-depth`, `recess-shape`, `recess-clearance` and `cutout-size` over HTTP. They are unit-tested
   in the engine only. At least `recess-depth` and `recess-shape` (invalid current asset) should be asserted through the real `catalogFor`.
3. The stale-client flip: a design saved gate-off with the sink at the ordinary top, then read, checked and saved gate-on. Assert `GET` 200 with
   a `base-height` issue and `PUT` 400 `PLACEMENT_BLOCKED`. This is the R-01 scenario; the current test only uses `check`.
4. A root with no current asset (listing geometry in the recess path), which the unit tests cover but the e2e does not.

### R-05 Low: e2e helper hygiene

Where: `apps/api/test/helpers/recess-fixture.ts:40-154`, `recess-engine*.e2e.ts` `beforeAll`/`afterAll`.

- `createRecessWorld` builds the user, categories, products and assets incrementally but returns the `cleanup` closure only at the end. If any
  step throws, `w` is undefined and `afterAll` calls `w?.cleanup()`, which does nothing, so rows leak. A mid-setup failure (a constraint, or an
  absent approved vendor) leaves stamped rows in the shared DB.
  Fix: wrap the body in try/catch, run the same cleanup on failure, then rethrow.
- Nothing stops a run against `keyif_catalog`. `global-setup.ts` loads `.env`, whose `DATABASE_URL` is the dev DB. The validation doc gives no
  exact command, and the AGENTS.md rule is `keyif_catalog_e2e` only. Fix: add the exact command with the URL and Redis overrides to the validation
  doc, and add a one-line guard in the helper that refuses unless the database name ends in `_e2e`.
- Refresh-token keys in Redis DB 6 and the vendor FK prerequisite (`findFirstOrThrow` APPROVED vendor) are not cleaned or created. This is
  harmless but worth a comment.

### R-06 Info: tenancy of the diagnostic reasons (pre-existing; now carries recess state)

Where: `designs.service.ts:239` (`where: { kind: 'OBJECT', id: { in: ids }, deletedAt: null }`).

`catalogFor` has no `status` or vendor filter. Any authenticated user can place any known productId, including a non-ACTIVE product, in a scene
passed to `/check` and read reasons. Existing reasons (`footprint`, `uneven`, `base-height`) already expose geometry. With this slice,
`recess-depth` and `recess-shape` also expose "this product has a positive or invalid recess configuration". Product ids are UUIDv7, so exposure
requires knowing the id. No action in this slice. If product visibility is tightened later, filter `catalogFor` by public status, which also
removes the probe.

### R-07 Info

- `RECESS_WALL_NON_HOSTS` hard-codes the category slugs `mutfak-dolabi` and `lavabo-dolabi` (`recessPlacement.ts:36`). `categorySlug` is admin-editable. A
  rename silently re-admits wall kitchen or vanity units as hosts. Fix: a seed test pinning the two slugs, or a rule flag in a later slice.
- `recessPlacement` checks `cutout-limit` before `recess-overlap`, so a fifth overlapping opening reports the limit. This is already noted in the
  validation doc and has no security effect.
- The saved-scene `recess-depth` BLOCK for an ordinary guest (`validation.ts:348`) has no warning exemption. This is intended ("never degrades
  silently") and falls under R-01.

## Residual risk accepted by decision (not findings)

D5: no snapshot, so a stale tab gets `base-height` until it reloads. E1/E2: the rectangular flange assertion is vendor- or admin-supplied and
metadata stored before the flip is inert. The gate must stay off until 09b1+09b2 are deployed (the store still resnaps with ordinary support).

## Required before merge or flip

- Before the gate flip: R-01 (the dry-run script and a doc update).
- Before merge (cheap): R-05 helper cleanup and exact command, R-04 items 1 and 3, R-02 pair-loop skip and `details` truncation. R-03, R-06 and R-07 can be notes.

Verdict: **ACCEPT WITH FIXES.**
