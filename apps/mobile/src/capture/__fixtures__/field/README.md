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
