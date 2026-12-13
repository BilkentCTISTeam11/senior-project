# Object capture: deferred owner requests

Requests the owner made that are deliberately left until after the 25 Dec launch. Each needs its own spec and
architect review when picked up.

## B1. More photo slots (owner, 2026-12-13, phone test)

- Request: the review grid offers only FRONT, DIAGONAL_LEFT, DIAGONAL_RIGHT, SIDE, BACK and CLOSEUP. The owner asked
  for TOP and UNDER (bottom), and diagonal-back views (DIAGONAL_BACK_LEFT, DIAGONAL_BACK_RIGHT).
- Decision 2026-12-13: not before the launch (estimated 1–1.5 days: server slot enum and validation, the photo-model
  prompt's slot handling, mobile slot picker and strings, web `vendorPhotoModel` labels, tests). Until then top/bottom
  photos can be sent as CLOSEUP.
- Touch points to check: `POST /vendor/products/:id/photo-set` slot validation, `apps/api/src/photo-model/prompts.ts`,
  `apps/mobile/src/objectCapture/photoSlots.ts`, tr/en strings, the web photo-set form.

## B2. Use a stored capture for a product (owner, 2026-12-13, phone test)

- Request: finished captures without a product binding show only "Sil"; the owner wanted to use them for the selected
  product ("Bu ürün için kullan").
- Decision 2026-12-13: after the launch. The vendor build cannot make unbound captures (start needs a product), so only
  pre-P2 and test-build captures are affected; phones drop them after 14 days.
- Spec ready: `OC-16b-stored-captures-spec.md` §3 (architect: approve with changes; keep rebind with it). Owner already
  approved the sentence N1 "Bu ürün için kullan" / "Use for this product", the optional hint N2, and uploading old
  captures under the product-photos consent.
