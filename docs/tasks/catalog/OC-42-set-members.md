# OC-42: a set may hold the same product several times

Owner request, 2026-12-24 (showroom pilot "Latte"). Every product, sofa modules and cushions included, is sold alone and in sets.
(A first draft also had "sold only inside a set"; the owner dropped it the same day.)

## Decisions

1. **Repeats are rows.** `bundle_members` already holds one placement per row (offset, rotation, order), so four cushions are four
   rows. The unique index on (set, member) goes; the plain indexes stay. No quantity column: each copy has its own place.
   `BUNDLE_DUPLICATE_MEMBER` is no longer raised.
2. **At most 40 pieces a set** (was 20): the Latte set is 5 modules, the armchair (berjer), 5 small and several large
   cushions; the coffee table and the TV unit are sold on their own. The API, the vendor form and the seed hold the same limit.
3. **Product page.** Equal products are one line, "4 × name"; "includes N pieces" and the card badge count pieces.
4. **Cushions in `addBundle`.** A SURFACE member rests on the fellow member under its X/Z offset, at that member's seat height, so its
   `offsetY` stays unused. Its authored rotation was dropped too; a non-zero rotation is now kept (same frame as every other member)
   when the piece still fits its host (on a wall host it is added to the wall's angle); otherwise, and for 0, it takes the host's angle as
   before. Existing sets with a turned SURFACE member are placed turned from now on. Recessed members are unchanged.
   A cushion that slightly overhangs its seat is pulled onto it. The set is refused when no seat is under a cushion's point, or the seat is
   smaller than the cushion. The message does not name the piece.
5. **Plan limit.** Every piece counts, by the rule a save uses (`countedPlacements`). A set that does not fit whole is refused before
   anything is placed, with the sentence of a single product. "Place in room" on the page of a set places it under the same check.
6. **Two saves at once.** A member replacement locks the product row first, so overlapping saves leave one whole list, not both.
7. **No nested sets**, unchanged. "Modüler Koltuk" = modules + cushions; "Latte Koltuk Takımı" = the same rows + the armchair.

## Prices

A set's card and page show the set's own price. A placed set is independent items, so a room's cost is the **sum of the members' prices**,
as before; if the set is cheaper than its parts, the room total is higher than the set price. Pricing a placed set as one line needs a
group in the scene document and is not part of this. Checkout refuses every set today (`commerce/listing.ts`): a set is sold through an
inquiry, its products also through the cart.

## Setting up cushions

Cushions: category `kirlent`, anchor SURFACE. Hosts: `kanepe`, `moduler-kanepe`, `koltuk`, `berjer`, model height 0.30 to 1.30 m. A cushion larger than the seat
under it, or off every seat, refuses the whole set. The vendor form offers the newest 100 products as members.

## Migration

`20261225090000_oc42_repeated_set_members`: drops the unique index. The rollback file refuses while a set has a repeated member, then restores the index.

## Evidence (2026-12-24, throwaway Postgres, Valkey and S3)

Web unit 10,318 passed; API unit 10,057 passed, one failure caused by the e2e variables in the shell (passes without them); migration chain
passed; rollback applied, and refused while a repeat existed; API e2e 18 files, 238 passed. Not run: the other API e2e files, Playwright, worker and mobile tests, and
saving, costing and sharing a design with the placed set.

Review round (same day): both independent reviews approved the model; their fixes are in. The parallel-save e2e passes 8 rounds and fails with
the row lock taken out (both lists were kept, interleaved). Only the affected unit files and `catalog-bundle.e2e.ts` were run again.
