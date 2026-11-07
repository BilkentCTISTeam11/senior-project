# AI-07 E6f — Security review (nearest-size door/window suggestion)

Reviewer: Application Security Engineer sub-agent (Claude), 2026-10-30.
Scope: uncommitted E6f work in `/Users/ulasctmac/projects/keyif-ai` on `feature/ai-assistant` (HEAD `a47257b0`):
`apps/api/src/ai/propose/{opening-resize.ts,pipeline.ts,propose.types.ts}`, `apps/api/src/ai/candidate-query.{service,types}.ts`,
`apps/web/src/editor/ai/{useOpeningResize.ts,ai.api.ts,ai.types.ts,ai.store.ts}`, `apps/web/src/editor/sheets/{AiOpeningResize.tsx,AiApplied.tsx}`,
`apps/web/src/editor/openingInput.ts`, `editor.store.ts` (`fitOpeningProduct`), against spec `docs/tasks/ai/AI-07-E6-spec.md` E6f.
Read-only review: no code run, no edits outside this file.

## Verdict

**APPROVE (no blocking findings).** E6f adds no endpoint and no new write path. The room change goes through the existing
owner-scoped `PATCH /rooms/:id`, and nothing the model writes reaches the PATCH body. Two Low hardening items (L1, L2) are
recommended. Both are cheap and both sit in the new hook. L1 copies a pattern that `StyleSheets.persist` already has.

## What was verified

| Area | Result | Evidence |
| --- | --- | --- |
| Authorisation | OK. The PATCH is `@CustomerOnly` and filtered on `{ id, userId, deletedAt: null }` (a non-owner gets 404). The write is `updateMany` with the same filter plus `updatedAt`. Vendor/admin accounts cannot reach either the propose endpoint or the PATCH (`@CustomerOnly`). Shared/read-only designs: the hook refuses on `readOnly` (`useOpeningResize.ts:69,82`), and the card only renders once this user's `['room', id]` query resolved (`AiOpeningResize.tsx:129-130`). | `rooms.controller.ts:79-86`, `rooms.service.ts:193-195,286-298`, `propose.controller.ts:16,22` |
| No bypass endpoint | OK. `openingFit: 'ANY_SIZE'` is set only inside the pipeline (`pipeline.ts:494`). `alternatives.service.ts:72` builds its context from server-derived `{openingId, openingKind}` only. No DTO accepts `openingFit`. | grep of `openingFit`/`ANY_SIZE` in `apps/api/src` |
| Model influence (prompt injection → room edit) | OK. `slot.openingId`/`openingKind` come from `room.openings` in code (`slots.ts:168`). `from`/`to` are computed by `opening-resize.ts` from the room and the catalogue frame size. The product is revalidated against `editorBatch` (`pipeline.ts:555`). Haiku only influences whether a door/window slot exists at all. The worst a hostile brief can do is make a suggestion card appear, and applying it still needs a user tap (plus a second confirmation when `designCount > 1`). No model text appears in the card: the product name is catalogue data, and the sizes are formatted numbers rendered as React text (no `dangerouslySetInnerHTML`). | `opening-resize.ts:31-49,56-76`, `AiOpeningResize.tsx:33-45` |
| Server-side validation of a crafted PATCH | Pre-existing and acceptable. The DTO bounds width/height to 0.3–6 m, sill to 0–3 m and offset to ≥ 0. `buildOpenings` keeps only ids that already belong to this room. The document is checked for wall fit (`OPENING_TOO_WIDE`), overlap, schema, `validateStructures` and `validateStructureOpenings`. An owner can already set any valid size on their own room through the openings sheet, so E6f adds no capability. | `room.dto.ts:36-63`, `rooms.service.ts:540-565,677-692,700-721` |
| Optimistic concurrency / races | Mostly OK. A double tap is blocked by a ref (`useOpeningResize.ts:148`). Two cards running at once compute payload and `baseUpdatedAt` in one synchronous block, so the second gets a 409 → refresh → "stale". The server's `updateMany ... updatedAt: existing.updatedAt` closes the read-then-write window. See L1 for the case where the payload and the token come from different sources. | `useOpeningResize.ts:80-121`, `rooms.service.ts:286-298` |
| Replay of stored receipts | OK. Receipts are user-scoped (`aiProposalReceipt(userId, …)`) and re-validated with the strict `ProposalResponseSchema` (≤ 6 rows). A replay after the room changed is handled by `openingResizeState` (FROM/TO/STALE). The server PATCH re-runs every room check. The input hash does not include the room, so a replay can show an outdated suggestion. That is handled as STALE, apart from the product drift in L2. | `propose.service.ts:81,166-174`, `useOpeningResize.ts:25-34` |
| Rate limits / allowance | OK. No AI call. E6f adds at most one candidate query per `NO_FIT` opening slot (bounded by `MAX_OPENING_SLOTS`, gated by `inTime()`) and one `editorBatch` per proposal, all inside the existing propose throttle (5/min), lease, daily and monthly limits. The approval uses the normal room PATCH, with no AI allowance involved. | `pipeline.ts:488-496,533-564`, `propose.controller.ts:25` |
| Scanned/capture rooms | Behaves as designed. An opening change sets `captureStatus: 'PENDING'` and enqueues capture checks, the same as any manual edit. The card warns about it (`scanned` = `source === 'CAPTURE'`). Share copies without a capture status are not queued (pre-existing logic). | `rooms.service.ts:281-311`, `AiOpeningResize.tsx:89` |
| PII / KVKK, logging | No impact. The receipt gains opening/product ids and sizes in metres, no personal data. E6f adds no logs. | `propose.types.ts:50-58,95-100` |
| Store lock | OK. `fitOpeningProduct` is in neither `AI_ACTIONS` nor `AI_LOCK_EXEMPT`, so it stays locked while a proposal is pending or in review, and the hook also requires `aiPhase === 'idle'`. | `editor.store.ts:1380,1386,2665-2669,3121` |

## Findings

### L1 — Low: the PATCH payload comes from the editor's room, but `baseUpdatedAt` comes from the query cache (possible lost update)

`useOpeningResize.ts:114-116` sends `openings: resized.openings` (built from `useEditorStore.room`) together with
`baseUpdatedAt: qc.getQueryData(['room', roomId])?.updatedAt`. These two can describe different versions of the room.
`OpeningResizeCards` mounts a new `useRoom` subscriber (`AiOpeningResize.tsx:129`). With `staleTime: 30_000`, that subscriber
refetches in the background, and the cache then gets the newer `updatedAt`, while nothing copies the new document into the
editor store (only `EditorPage`'s first load does).

How it goes wrong: the same user edits this room on another device or tab (for example adds a door) after this editor loaded.
On approval, the PATCH passes the optimistic check and **replaces the full opening list with the editor's stale copy**. The
other device's opening is deleted (including its `roomOpening` row and any fitted product or finish keyed by its id in other
designs). No other user is affected, so this is an integrity issue, not a confidentiality one. `StyleSheets.persist`
(`StyleSheets.tsx:577-580`), `DimensionsTab` and `StructuresTab` use the same pattern today, so it is pre-existing.

Fix (cheap, in the hook): take the base document and the token from the **same** source. For example:
```ts
const view = qc.getQueryData<RoomView>(['room', roomId]);
if (!view || JSON.stringify(view.document.openings) !== JSON.stringify(room.openings)
    || JSON.stringify(view.document.structureOpenings ?? []) !== JSON.stringify(room.structureOpenings ?? [])) {
  await refreshRoom(qc, roomId).catch(() => {}); return stale();
}
// ...then baseUpdatedAt: view.updatedAt
```
This also covers L1b. Separately, track the shared-pattern fix as a ClickUp task for the other three call sites, which are
outside E6f.

**L1b (part of L1):** when `baseUpdatedAt` is `undefined` (the cache entry is missing), the server skips the client-staleness
check entirely (`rooms.service.ts:196`). The card's render gate makes this unlikely, but the hook should refuse instead of
sending no token.

### L2 — Low: the approval does not check that the product still has the suggested frame size

The server confirms frame size and price only when the proposal is made (`pipeline.ts:555-557`). On approval, especially of a
replayed receipt, the hook checks only `available` and `openingType` (`useOpeningResize.ts:76`). It then resizes the room to
`resize.to` and fits the product. The server never enforces that a fitted product fits its opening on design save
(`productFitsOpening` is used only in the picker and the AI candidate fit). So if the vendor has changed the product's size
since the receipt, the room is changed to a size that matches no product, and that room change is not undoable. The card also
shows the receipt's `unitPrice` (`AiOpeningResize.tsx:39,72`), not the current price. This is a display-only mismatch: the
scene and cart use the live product.

Fix: after `fetchProductsBatch`, refuse unless `productFitsOpening({ width: product.width, height: product.height }, resize.to)`
(or the product's opening frame size, whichever the picker uses), and show `product.price` when it is known.

### I1 — Info: the model decides whether a suggestion appears

Haiku's slot plan decides whether a window/door slot exists. That is the only model influence. A crafted brief cannot choose
the opening, the size or the product, and applying a suggestion always needs an explicit user action. No change needed. Keep it
that way: never let model output name `openingId`/`productId` for this feature.

### I2 — Info: other designs that use this room are not revalidated

This is documented by the spec and stated on the card (M5d). Other designs keep fitted products that may no longer fit. It is
a product/UX trade-off, not a security issue.

## Recommendation

Fix L1/L1b and L2 in the hook before committing. Each is a few lines and needs one hook test:
- the cache document differs from the editor room → refused, no PATCH;
- the product's frame size changed → refused.

There is nothing on the API side to change.
