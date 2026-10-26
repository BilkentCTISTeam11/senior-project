# A-09c — Renoda room renders for the SAM items (Codex task)

Owner decision (2026-10-26 14:50, A-09 "Owner directives" §1): every admitted SAM item gets a second
catalogue image, a Renoda-generated room render (CC0-1.0, Renoda), like the fixture room renders. The
original source photos are not published.

## Inputs

- **Items:** the SAM items that are in the A-08a universe and not owner-dropped. Read the list from
  `A-08a-evidence-reconciliation.json` (`source_kind == "sam"`, not `owner_drop`). That gives the 16 SAM
  items, the A-08b washer included.
- **Model:** each item's **final primary** from A-06 or the A-08b supplemental A-01 (exact sha256 from
  the result rows), and its A-04 anchor from the cohort contracts.
- **Reference implementation for scenes:** the room part of the fixture generator, scratchpad
  `fixtures/gen_fixture.py` on the root's machine. It is copied to the server as
  `~/seed-fixtures/gen_fixture.py`. Read it for:
  - room context per kind: bath floor/tiles, kitchen floor/wall, plain room;
  - lights, camera framing and resolution;
  - output naming.

## Required

1. **Renderer.** Write a new headless Blender script `tools/catalog-assets/render-sam-room.py` that:
   - imports one GLB **without modifying it**: no transforms applied to the data, and no
     export/save of the model;
   - places it on the floor (or against the wall per anchor) in a simple room:
     - bathroom context for toilets, bathtubs and basins;
     - kitchen context for fridges, cooker, dishwasher and microwave (on a counter box, per its SURFACE
       hint);
     - laundry or plain room for washers;
   - renders one PNG of at least 1600×1200 with a short edge of at least 800 px.

   Reuse the fixture room materials and lights so the catalogue looks consistent. No third-party
   textures; procedural or Renoda-generated only.
2. **Server wrapper.** Write a new `tools/catalog-assets/run-a09c.py`, following the A-03 wrapper
   pattern. It must:
   - create new dirs only: `~/catalog-assets/a09-20261026/sam-room-v1/<id>/room.png`;
   - use the pinned Blender image `renoda/blender:4.2.3` by digest
     (sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163, as A-03 uses);
   - run containers with `--network none`, a read-only rootfs, mounted inputs read-only, CPU, memory
     and pids limits, a timeout and named stop;
   - re-check source hashes before and after;
   - write a receipt per item: source sha256, image sha256, width, height, scene kind, renderer
     sha256, licence CC0-1.0 and author Renoda;
   - write `SUMMARY.json`;
   - hardcode the tool digests.
3. **Tests.** Add tests for the pure parts: item selection, scene-kind mapping, receipt shape and hash
   checks. Run the existing catalog-assets suites; Python uses the detector venv.
4. **QA sheet.** Add a contact-sheet step (as in A-07) so the root can review all room renders visually.

## Restrictions

- Prepare only: no server writes, no docker, no commit. The root reviews and runs it.
- Do not touch A-05c or A-09b files that other panes are editing.
- Report in Turkish with the exact run command.
