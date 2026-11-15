# Review of ae3b7546: surface guests as MATCH (earned/kept)

Independent code + security review. Read-only; ran the changed vitest specs (api 103, web 65, scene-engine 83: all pass). No e2e, no DB.
Verdict: **no BLOCK**. The rule is sound for forged ids, stale parents, deleted runs, relabelling of MANUAL guests and the 64 cap (all fail closed into demote-and-retry). Two quota holes and two UX gaps below.

## SHOULD

**S1. Server never checks the parent's origin or product: one counted host buys up to 63 free guests.**
`designs.service.ts:911-913,919-923,957-961`. `isGuest`/`linkIdOf` only need `capturedEdits[parent] -> carrier in room` and a candidate of `surface[carrierId]`. A MANUAL (counted) table that the user "replaced a scan with" (a normal UI action) passes. The web demands a MATCH host (`carrierPlacement.ts:74`), the server does not, so a client can skip the web rule. Bounded by the 64 cap and ROOM_DETECTOR, but the owner's rule says "guest of the MATCH item that replaced the carrier".
Fix: for an earning guest also require the submitted parent item to exist with `origin === 'MATCH'` (kept path may stay lenient: the web demotes a swapped host while its guests stay). Then fail guests whose parent is in `failing` in the same pass, otherwise the single demote-and-retry (`EditorPage.tsx:181`, `demoted` flag) demotes only the host, and the retry 422s on the guests. Test: MANUAL parent WITH a link + MATCH guest (today only "parent with no link" is tested, spec :1030); host failing for `product` + its guest.

**S2. No per-carrier or per-entry bound: 1 `surface[]` entry (say "Kirlent x 2") backs up to 64 identical free guests.** Same lines. Candidates of ALL entries with that `carrierId`, across up to 10 runs (incl. SUPERSEDED), merge into one set (`collect`), while the web gates per entry key. Fix: bound guests per carrier by the sum of the entries' item counts for that carrier in the newest backing run (or a flat per-host cap such as 8), and say so in P1c section 12. Add a test with 20 identical guests on one carrier.

**S3. Hand-off still applies the plan quota to keyed chips, so the exemption is unreachable at the limit.** `usePendingPlacements.ts:112-118`: `placeDecision(product, used, limit) !== 'place'` skips the chip (`skipped`++) and `used += 1` per queued chip. A user at quota never gets the chip whose placement would be free. Fix: for keyed chips check only `trayable`/no-3D at hand-off (the quota decision is already redone in `placePendingPlacement`, `editor.store.ts:3665-3690`). Not covered by any test (the store tests call `placePendingPlacement` directly).

**S4. Re-parent / anchor change keeps MATCH, so the first save 422s.** `editor.store.ts:3839` (`moveSurfaceGuest` onto another host), `:1820/:1832/:5467` (guest becomes a WALL/FLOOR root or curtain) keep `origin: 'MATCH'`. Server: parent change is not "kept" (`:917`), root has no link (`:931`) -> 422 -> `editor.match.demoted` after the user only dragged, and with a full plan the demoted item can turn into QUOTA_EXCEEDED and `autosaveOff`. Swap and duplicate already demote (`:1989,:2472,:3028,:5141`). Fix: demote on those transitions unless the new host is a MATCH host whose carrier lists the product (reuse `carrierGuestOrigin`).

**S5. P1c spec section 12 (line 161) and P1c V9/PLACE line 40 still state "every MATCH item replaces a scanned object" with no guest clause.** P3 rule 2 and B1 section 3 were updated, P1c was not; the 422 copy (`tr.json:90`, `en.json:90`) also says "can only replace scanned objects". Add one line to P1c 12 pointing at P3 rule 2 (and S1/S2 outcomes).

## NIT

- N1. 64 guests block matcher replacements: `matchPlan.ts:166` `skip(..., 'limit')` counts all MATCH, guests included.
- N2. `web/e2e/match-surface.spec.ts:159` only flips an assertion on the mocked store; the `PUT` mock (`:82`) accepts anything, so no test shows the web's origin decision is accepted by the server. Assert the PUT body `origin` and add one real-API e2e that places via the same candidate list (the API e2e is hand-built JSON).
- N3. `sharing.copy-features.spec.ts` and `place-events.spec.ts` new cases pass without the commit (`demoteMatchOrigin` and `placeEventItems` unchanged): fine as pins, they do not prove this change.
- N4. Cap test (`designs-capabilities.spec.ts` "the cap counts guests") asserts `not.toMatchObject(MATCH_ORIGIN_INVALID)` for 32+32; assert the actual outcome (OK).
- N5. Guest on a carrier that no `surface[]` entry names returns reason `product` (`:957`); `not-a-scan-replacement` fits better for the log, though the client treats both alike.
- N6. `itemDims.guard.test.ts`: three identical allowlist rows for one line, use the optional count (`["...", "...", "...", 3]`). The commit message calls this "updated for P2/P3/P1d": unrelated to guests, ok but call it out.

## Checked, no finding

Forged `parentItemId` (guest-of-guest, unknown id, parent without link: all `not-a-scan-replacement`); stale parent (re-pointed link, carrier gone from room: refused, kept guest too); MANUAL to MATCH relabel (earned path, needs candidate); guest that is also a replacement (replacement rules apply); `countedPlacements` (`matchFree` excludes slot/run/composition/config, cannot go negative since `placementCount` counts a plain surface guest as 1); place-event skip; revert-all (host with guests is kept, no orphan, guests kept, count text "n eşya kalacak" is right); flag off (`carrierLookupFor` undefined when disabled, server `FEATURE_DISABLED` for new MATCH, kept guests unaffected); deleted run (kept free, earned refused as `product`, demote); design copy demotes guests; web cap (`>= 64` before add matches server `> 64`); no-3D rule kept for MATCH guests.
