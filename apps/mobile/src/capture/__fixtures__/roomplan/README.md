# Real RoomPlan golden scans

Pending the owner's iPhone 17 Pro recordings. No synthetic scan is presented as a real golden.

Record 2–3 single rooms (a rectangle, an L shape if available, and a furnished room with a door and windows).
Before scanning, measure each floor-outline edge, ceiling height and floor area. On the development review
screen, tap **Share raw scan JSON**, AirDrop the text to the Mac, and save the exact JSON as `room-01.json`, etc.
If the share target saves a `.txt` file, rename it to `.json`; do not wrap it in another JSON object. UUIDs contain
no person identifiers. New recordings use CaptureResult v2 (including story, sections and session), with no
media or addresses. Until M7-06b shares a real `.json` file, the text share above still works. Older v1 recordings
remain supported; manifest `version` defaults to 1 when omitted.

Add one entry per recording to `manifest.json`:

```json
[
  {
    "file": "room-01.json",
    "version": 2,
    "device": "iPhone 17 Pro",
    "recordedAt": "YYYY-MM-DD",
    "wallLengths": [5.0, 4.0, 5.0, 4.0],
    "ceilingHeight": 2.7,
    "floorArea": 20.0,
    "lengthTolerance": 0.25,
    "areaTolerance": 1.0,
    "openingCount": 3,
    "objectCount": 2,
    "warningCodes": []
  }
]
```

The values above demonstrate the format; replace them with tape/laser measurements and the reviewed counts.
`wallLengths` describes the final outline edges; order is ignored so rigid alignment and winding do not matter.
Use metres / square metres. Count the openings and furniture expected to survive normalization. Record expected
warning codes after inspecting omissions. Set measurement tolerances deliberately; do not widen them to hide
bad geometry. Objects are checked by centre with the normalizer's existing 20 cm boundary tolerance.

Run from the repository root:

```bash
pnpm --filter @keyif/mobile test --runInBand captureGolden
```

Until recordings arrive, Jest reports a TODO. Once the manifest is populated, all entries are tested and the suite
requires 2–3 real fixtures. It checks wire fields, measured dimensions, schema/bounds, opening spans on walls,
furniture inside the selected floor, counts and reviewed warnings. Record device QA results separately in
`docs/tasks/mobile/M7-01b-verification.md`.
