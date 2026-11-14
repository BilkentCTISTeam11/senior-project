# LV-3s — Provenance on areas and the capture contract (spec)

Status: rev 2, 2026-11-13 (software-architect review applied, §10). Schema and API step that LV-3 and LV-5a need before any app change. Independent of the
LV-1 device run. Specs only until the owner says otherwise. Part of `LV-00-plan.md` (row LV-3s, correction 4).

## 1. Goal

A raised area, a dropped-ceiling area or a ceiling frame that came from a scan says so, and keeps saying so until a
person changes its geometry. The capture routes accept the ceiling frame. Nothing visible changes for rooms drawn by
hand.

## 2. Current state (verified on main 59a93340)

- `packages/scene-schema/src/index.ts`: `AreaBaseSchema {id, x, z, width, depth, elevation, polygon?}`;
  `RaisedAreaSchema` adds `split?`; `CeilingAreaSchema` adds `split?`, `transition?`; `CeilingFrameSchema {width,
  elevation, transition?}`. No provenance field anywhere. `RoomDocumentSchema` is a non-strict `z.object`, so an
  unknown key is stripped.
- `apps/api/src/rooms/dto/room.dto.ts`: `CaptureRoomDto` accepts `raisedAreas`, `ceilingAreas`, `structures` as
  `@Allow() unknown` and validates with Zod in the service; it has **no `ceilingFrame`**. The create and update DTOs
  have it.
- `rooms.service.ts update`: stale-client guards `keepStoredAreaSteps`, `keepStoredCeilingTransitions`,
  `keepStoredFrameTransition` restore `split` and `transition` that an older client dropped; they compare at
  centimetre precision because the web editor rounds rectangles and the frame to whole centimetres on every save
  (`DimensionsTab.tsx`, `cm()`).
- Mobile capture: `flow.ts` sends `raisedAreas: [level.savedArea]` only when the person enabled the level card
  (M8-11: one low `stairs` box → one wall-attached rectangle). `captureFlow.test.tsx` pins the exact key lists.
- Web `DimensionsTab` rebuilds areas from a draft on save: any field it does not know is lost.

## 3. Schema

```ts
AreaOriginSchema = z.object({
  source: z.enum(['SCAN', 'USER']),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']).optional(),   // of the scan reading; kept after a USER edit
  scanElevation: z.number().finite().min(-5).max(5).optional(),   // what the scan measured, m; never changed after capture
  analysis: z.string().regex(/^[a-z0-9-]{1,24}$/).optional(),     // extractor family and revision, e.g. "lv2-1", "m8-11"
})
```

- `origin?: AreaOrigin` on `AreaBaseSchema` (so on raised and ceiling areas) and on `CeilingFrameSchema`. Optional,
  additive, no `schemaVersion` bump. Absent means "drawn by hand, or older than this field".
- `analysis` is a short string, not a number, so a floor extractor and a ceiling extractor can evolve separately.

## 4. Server rules

0. **Strip step.** Once the schema knows `origin`, `buildDocument` would store whatever a client sends. So on the
   create and PATCH routes `origin` is removed from every incoming area and from the frame **before** the schema
   parse, in one helper with a test per route. "Ignored" below means this step.
1. **Capture routes** (single room and home capture): `origin` is accepted from the client only here, after
   validation. `source` may be `SCAN` (the person tapped Doğru) or `USER` (the person corrected the reading with
   Düzelt before saving; `scanElevation` still carries the reading). The value is descriptive, not a permission:
   nothing on the server trusts it.
2. **Create routes** (configurator, polygon, template): a client `origin` is ignored.
3. **Update (PATCH)**: a client `origin` is ignored. For each incoming area the server finds the stored area with the
   same `id`:
   - found and the geometry is **unchanged at centimetre precision** → the stored `origin` is kept as is;
   - found and the geometry differs → the stored `origin` is kept with `source: 'USER'` (`scanElevation`,
     `confidence`, `analysis` stay, so the first reading is not lost);
   - not found (a new id) → no `origin`.
   The frame has no id: it is compared with the stored frame.
4. **Geometry compared** (each value rounded to the centimetre on both sides first): `x, z, width, depth, elevation`;
   `split.a`, `split.b`, `split.side`; `polygon` vertices in order for a free polygon (a polygon the server derives
   from a `split` is not compared); `transition.kind` and `transition.run`; for the frame `width`, `elevation`,
   `transition`. A change of anything else in the room (name, ceiling height, openings, another area) flips nothing.
5. **Frames.** `update()` already brings the stored areas into the frame the client sent
   (`storedRaisedFrames`, `storedCeilingFrames`, used by the stale-client guards). The comparison uses those same
   values, so a room whose origin moved does not look like a geometry change.
6. The rule lives in one helper next to the stale-client guards and runs after them (a restored `split` must not
   count as a change). `split: null` from a client is normalised to "no split" before comparing (`stripNullSplit`
   runs later, in `buildDocument`).
7. **Copies.** `copyDocument` (a room copied into a design or a share copy) drops `origin`: provenance belongs to
   the scanned room.
8. **OpenAPI.** `RAISED_AREA_ITEM_SCHEMA`, `CEILING_AREA_ITEM_SCHEMA` and a new frame item schema in `room.dto.ts`
   describe `origin`, so the regenerated client types can carry it on the capture routes.

## 5. Capture contract

- `CaptureRoomDto` and the home-capture room DTO gain `ceilingFrame` (`@Allow() unknown`, validated with
  `CeilingFrameSchema` and `validateCeilingAreas` in the service, passed to `create` where `undefined` goes today).
- A capture may therefore create a ceiling frame: derived room geometry the person confirmed, the same consent basis as the
  areas. The frame counts as the ceiling concept of a capture: a frame together with a ceiling area is refused
  (`CAPTURE_AREAS_UNSUPPORTED`, "either a ceiling frame or a ceiling area").
- The mobile payload adds keys **only when non-empty** (`origin` inside an area that is sent, `ceilingFrame` when
  LV-5a has a confirmed frame). Until LV-3 and LV-5a land the payload is byte-identical to today's, and
  `captureFlow.test.tsx` proves it.
- The M8-11 candidate (stairs box → rectangle), when the person enables it, is sent with
  `origin {source: 'SCAN', confidence: 'LOW', scanElevation, analysis: 'm8-11'}`.

## 6. Readers

- **Web editor.** `DimensionsTab` carries `origin` through its draft untouched (it is server-owned, so losing it in
  the request is harmless, but the local document must not drop it between saves). One quiet line under a scanned
  area's fields: "Taramadan ölçüldü (≈ 30 cm)" while `source` is `SCAN`; "Taramadan, elle düzeltildi (tarama: ≈ 30
  cm)" for `USER` with a `scanElevation`. Shown **only** when `analysis` names a depth extractor (`lv…`): an M8-11
  area comes from a RoomPlan box, is known to be wrong in the owner's salon, and must not be presented as measured.
  No other UI.
- **Phone room plan and editor WebView**: nothing to do (the WebView is the web editor).
- **Engine**: `origin` is ignored by validators, extrude, placement and LV-FP. A test proves a document with and
  without it renders the same geometry.
- **Share and export projections** (`sharing.views.ts`, plan exports): `origin` is left out, with a test.
- **Other windows.** M9 and Katalog v2 read areas through engine helpers; the field is additive. They are told when
  it merges.

## 7. Deploy order

API first, then web, then the app. An older API strips `origin` (non-strict object) and rejects nothing; an older
web client sends areas without it and the server keeps the stored value by rule 3. Forward-only.

## 8. Tests

- **Schema**: valid and invalid origins; absent stays absent.
- **API unit and e2e** (`keyif_roomplan_e2e`, Redis DB 13):
  - capture with a SCAN area and with a frame → stored;
  - PATCH with the same geometry rounded to the centimetre (the web editor's behaviour) → still `SCAN`;
  - PATCH changing the height by 1 cm, the split line, a polygon vertex, the transition → `USER`, `scanElevation` kept;
  - PATCH of the room name only, of the ceiling height only, of another area only → unchanged;
  - an origin change of the room frame → unchanged;
  - a client `origin` on PATCH and on create → ignored;
  - a new area id → no origin; deleting and re-adding an area → no origin;
  - an older client that drops `split` (stale-client guard restores it) → unchanged.
- **Web**: the draft round-trip keeps `origin`; the two lines.
- **Mobile**: payload key lists unchanged without a candidate; M8-11 candidate carries the origin.
- `api-client` regenerated from an swc build in a temp dir (never `nest build` or `pnpm openapi:export` in a shared
  worktree).

## 9. Out of scope

Provenance on walls, openings, structures and objects (objects already have `source` and `userCorrected`); showing
confidence; any change to how areas are validated.

## 10. Review record (rev 1 → rev 2, software architect)

1. "Ignored" needed an explicit strip before the schema parse; capture may carry `USER` after Düzelt; bounds on
   `scanElevation` and `analysis` (§3, §4.0–§4.1).
2. Comparison reuses the stored frames of `update()`; `split: null`; OpenAPI item schemas; `copyDocument` (§4.5–§4.8).
3. The "Taramadan ölçüldü" line only for depth extractors (§6).
