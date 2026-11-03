# Field-scan regressions

These unchanged CaptureResult v2 exports were shared by the owner from an iPhone 17 Pro
scan on 2026-10-09. They describe the floor plan of the owner's own home. The owner has
explicitly consented to committing them as regression fixtures.

- `open-plan-2026-10-09.json`: living/dining/kitchen, sunken seating area and stairs.
- `ground-floor-2026-10-09.json`: multi-room ground floor.

They contain geometry only: no images, location data or world anchoring. Transforms and
polygon corners use local scan coordinates. The unchanged v2 whitelist checks their
contract; field tests assert normalization warnings and scan hints.

These are hint and contract regressions, **not measured single-room goldens**. Do not add
them to `../roomplan/manifest.json` or use them as measured accuracy references.

`salon-interior-walls-2026-11-01.json` is different: the saved room document of the owner's
"Yeşiltepe salon" home review (2026-11-01), reduced to `floorPolygon`, `ceilingHeight`,
`openings`, `structures` and `structureOpenings` (geometry only, owner consent Q7), plus one captured
object, the `kitchen.tall_cabinet` (id, category, position, size and rotation only). It backs the
P3-2g-f interior-wall edit tests (S1 2.73 m with 3 openings, S2 1.03 m with 1 opening; the tall cabinet that
is really a wall, part C).

`salon-room-2026-11-03.json` is the raw CaptureResult v2 of the same salon, scanned again on 2026-11-03
(owner consent to geometry-only fixtures). It is reduced to geometry: `session` (duration and coaching
data) and every object's `attributes` are removed, and the scan has no colours or marks. Walls, openings,
floors, sections and object boxes (category, transform, dimensions, confidence, story) are kept unchanged.
It backs the P3-2g-g tests: the 0.32 m thick wall given as two faces, the walls by the stairs, the kitchen
line left out as open plan, and the R13 walkway check.
