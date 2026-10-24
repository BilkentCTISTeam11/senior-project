# A-04 initial placement audit — independent architect evidence

2026-10-23. Read-only Software Architect verdict: NO-GO for placement/import readiness.
Numeric budgets do not prove correct pivots. No files/assets/services were changed by the audit.

Verified application convention: XZ bbox centre and minY=0, local+Z front. PlacedItemMesh clones
GLB without correcting origin and applies item position/yaw. WALL offsets centre depth/2 inward;
CEILING item bottom=ceiling-modelHeight; FLOOR/SURFACE also use bottom-zero geometry. Openings
have a separate procedural centre/wall-plane frame; anchor enums do not establish built-in binding.

Residual (cx,minY,cz) from266 pre-substitution inventory rows:

| Diagnostic residual |ABO/214|fixtures/36|SAM/16|total/266|
|---|---:|---:|---:|---:|
|any component>1cm|93|35|0|128|
|any component>1mm|127|36|0|163|

These thresholds are diagnostics only, not acceptance rules. All11 ABO ceiling-category hints
and32wall-category hints exceed1cm. These hints are not independently approved mount decisions.
Source pivots can be legitimate conventions and still incompatible with today's editor.

Examples: pendantB0711Q7WK7 Y=-1.7642..0; mirrorB07255WMBH Y=-1.0155..+1.0155,Z=0..0.0252;
floorlampB082JHMPP2 cx=+0.1821,cz=-0.2474; kitchen bases Z=0..0.596; wall radiators cz~+0.064.
Island hood's residual~2.5mm does not establish its CEILING contract.

Minimum recommended stage: explicitly approved ordinary placement/front contracts, translation
parent only; source/shape/material/texture/yaw preserved and complete serialized lineage; exclude
unresolved openings/built-ins; revalidate numerical/mobile/height-map and hash-linked final renders;
confirm representative placement before import. Source-code evidence: apps/worker/src/glb.ts:385,
PlacedItemMesh.tsx:443/518/969, buildPlacedItem.ts:32/74, scene-engine/geometry.ts:20,
OpeningMesh.tsx:40 in existing trees. No hypothetical new editor offset compensation was assumed.
