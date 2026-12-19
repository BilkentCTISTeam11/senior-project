# S7-06e — Bake product / UX follow-ups (owner decisions)

Status: spec only (2026-12-14). Each item needs Ulaş's decision before implementation.

1. **Default spot distribution.** The default spot ("Sıva Üstü İnce LED Spot Ø100", `defaultSpotProduct.ts`) uses
   `downlight-darklight.ies`, which sends almost nothing sideways: walls and ceiling live on bounce light only. After
   S7-06a the ceiling is dark, not black, but likely more than 30/255 under the walls. Options: a wider default IES
   (e.g. a 60–90° flood profile), or a "duvar yıkama" (wall-wash) suggestion when a room's walls fall under a threshold
   in the bake key.
2. **Auto-bake on desktop.** When WebGPU bake capability is present (desktop), start a bake 3 s after the last edit
   that invalidates the current one (S7-04 signature), cancel on further edits. Mobile keeps the manual button.
3. **Pre-bake light preview.** Shadowless, distance-limited `SpotLight`s for fixtures in the live view before a bake.
   This changes the S1-03 display-rig decision ("legibility, not realism"): owner call.
4. **Desktop sample count.** 64–128 spp on desktop (32 today), mobile unchanged; measure bake time on the reference
   room first.
