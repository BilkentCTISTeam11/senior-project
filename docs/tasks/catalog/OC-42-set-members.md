# OC-42: a set may hold the same product several times

Owner request, 2026-12-24 (showroom pilot "Latte"). Every product, sofa modules and cushions included, is sold alone and in sets.
(A first draft also had "sold only inside a set"; the owner dropped it the same day.)

## Decisions

1. **Repeats are rows.** `bundle_members` already holds one placement per row (offset, rotation, order), so four cushions are four
   rows. The unique index on (set, member) goes; the plain indexes stay. No quantity column: each copy has its own place.
   `BUNDLE_DUPLICATE_MEMBER` is no longer raised.
2. **At most 40 pieces a set** (was 20): the Latte set is 5 modules, armchair, coffee table, TV unit, 5 small and several large cushions.
3. **Product page.** Equal products are one line, "4 × name"; "includes N pieces" and the card badge count pieces.
4. **Cushions in `addBundle`.** A SURFACE member rests on the fellow member under its X/Z offset, at that member's seat height, so its
   `offsetY` stays unused. Its authored rotation was dropped too; a non-zero rotation is now kept (same frame as every other member)
   when the piece still fits its host (on a wall host it is added to the wall's angle); otherwise, and for 0, it takes the host's angle as
   before. Existing sets with a turned SURFACE member are placed turned from now on. Recessed members are unchanged.
5. **No nested sets**, unchanged. "Modüler Koltuk" = modules + cushions; "Latte Koltuk Takımı" = the same rows + the other products.

## Prices

A set's card and page show the set's own price. A placed set is independent items, so a room's cost is the **sum of the members' prices**,
as before; if the set is cheaper than its parts, the room total is higher than the set price. Pricing a placed set as one line needs a
group in the scene document and is not part of this. Checkout refuses every set today (`commerce/listing.ts`): a set is sold through an
inquiry, its products also through the cart.

## Setting up cushions

Cushions: category `kirlent`, anchor SURFACE. Hosts: `kanepe`, `moduler-kanepe`, `koltuk`, `berjer`, model height 0.30 to 1.30 m. If any
cushion does not fit wholly on one host, the whole set is refused. The vendor form offers the newest 100 products as members.

## Migration

`20261225090000_oc42_repeated_set_members`: drops the unique index. The rollback file refuses while a set has a repeated member, then restores the index.

## Evidence (2026-12-24, throwaway Postgres, Valkey and S3)

Web unit 10,318 passed; API unit 10,057 passed, one failure caused by the e2e variables in the shell (passes without them); migration chain
passed; rollback applied, and refused while a repeat existed; API e2e 18 files, 238 passed. Not run: the other API e2e files, Playwright, worker and mobile tests, and
saving, costing and sharing a design with the placed set. No independent architect or code review yet.
