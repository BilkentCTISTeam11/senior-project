# Stairs, stairwell and railings: owner's house + research (2026-11-09, from the M9 window for roomplan / P3)

Owner request (2026-11-09): "merdivenim hem spiral hem korkuluklu; merdiven arası açıklık oluşturup oraya kolon koyabilmeli ya da o
arayı doldurabilmeliyiz. İnternetten merdiven tasarımlarını incele." Stairs are roomplan's P3 track; this note is input, not a spec.

## 1. The owner's stair (Yeşiltepe house video, frames viewed and deleted per the owner-video rule)
- Half-turn (U) stair with **winders** (balansmanlı, pie-shaped treads) instead of landings; it turns around a central core between floors.
- **The well is closed:** a low curved white wall with vertical boarding fills the turn, a curved handrail on top. This is the owner's
  "fill the gap" case. On the upper floor the stairwell opening is open and guarded by the same balustrade (the living room is visible below).
- Railing: white turned balusters (torna dikme), thick **newel posts with ball finials** at the start and at the turns, a continuous
  curved handrail; on the wall side a separate wall handrail on metal brackets. A white stepped skirting/stringer follows the treads on the wall.
- Finish: white treads and risers, closed stringer.

## 2. Turkish rules (Planlı Alanlar İmar Yönetmeliği, consolidated 01.07.2026, Md. 31 stairs, Md. 38 railings, Md. 30 ramps)
| Item | Rule |
|---|---|
| Width | >= 1.00 m inside a dwelling; common stairs >= 1.20 m (1.50 m other buildings) |
| Riser a | <= 0.16 m without a lift, <= 0.18 m with a lift |
| Going b | 2a + b = 60-64 cm, b >= 0.27 m |
| Winders | tread >= 0.10 m at the narrow end, >= 0.27 m at mid-tread |
| Nosing | none (çıkıntısız) |
| Under-stair | closed where clear height < 1.80 m |
| Railings | required at balconies, terraces, **galeri boşluğu**, landing edges, open stairs > 1 step; height >= **1.10 m**; openings <= **0.10 m** |
| Handrail | both sides per accessibility; 0.90 m / 0.70 m and 32-45 mm (ramp/landing rule, Md. 30) |
No Turkish spiral-stair or stair-headroom figure was found; ~2.00 m headroom is a UK/DIN convention (unverified for TR).
Spiral (US/DIN, secondary): min diameter ~1.52 m, walkline 15 cm in from the inner edge with going >= 10 cm there, rotation per riser 360°/N.
Source PDF: https://www.alomaliye.com/wp-content/uploads/2017/07/planli-alanlar-01-07-2026.pdf

## 3. Types and parameters
Common: floor-to-floor H, riser count N (R = H/N), width W, going G (2R+G check), nosing 0.
- Straight: run = (N-1)·G, start, direction.
- L: turn left/right, landing (side >= W) or 3 winders, flight split n1/n2.
- U: turn, landing depth >= W or 2-3 winders per quarter, **wellWidth** (gap between flights, may be 0), n1/n2.
- Spiral (central column): poleDiameter, outerRadius, rotation per riser or total angle, cw/ccw, startAngle, wedge treads.
- Helical (open well): outerRadius, wellRadius > 0, total angle 180-360°+, no pole.
Revit computes actual riser/tread read-only from max riser / min tread (Autodesk help).

## 4. Well, slab opening, column, infill
- Slab opening = stair footprint projected through the upper floor (+0-5 cm), headroom check (~2.0 m).
- Chief Architect "Auto Stairwell": drawing the stair makes an "Open Below" room on the floor above with automatic, editable railings;
  edges draggable. Live Interior 3D: opening polygon with handles, created by the stair.
- Centre newel/column in the well (Chief: automatic, removable). **Infill** closes the well (owner's house: low curved wall + handrail;
  or a full infill / slab).
- Planner 5D / Floorplanner / HomeByMe: no public docs found (unknown).

## 5. Suggested data model (for roomplan to adapt)
```
Stair { id, levelFromId, levelToId, type: straight|L|U|spiral|helical, heightH, riserCount, width, going,
        turn: left|right|cw|ccw, origin{x,z}, rotation, landing{kind: landing|winders, depth, winderCount},
        flights[{n, start, dir}], radial{outerR, innerR, totalAngle, startAngle, poleDia}, wellWidth, nosing: 0, material }
StairWell { stairId, polygon[], margin, mode: open|column|infill,
        column{kind: column|newel, shape, size, pos, material},
        infill{kind: lowWall|full, height, materialId, handrailOnTop}, headroomMin }
Railing { stairId, side: inner|outer|wall|well, kind: baluster|glass|bar|wall, height (0.90 flight / 1.10 well and landing edges),
        maxGap: 0.10, newels{at: start|turns|end, finial: ball|flat}, handrailDia: 0.04, material }
```
Computed, not user-set: riser, tread, 2R+G, compliance report, slab opening polygon, railing path (constant offset along the
inner/outer stringer curve, height from the nosing line, one baluster per tread or even spacing, 0.10 m sphere test at the widest gap).

## Sources
Planlı Alanlar İmar Yönetmeliği PDF (above); Autodesk Revit stair properties
https://help.autodesk.com/cloudhelp/2016/ENU/Revit-Model/files/GUID-721680B4-A321-4973-BD4A-E7AF402611F7.htm ; Chief Architect stairwell
https://www.homedesignersoftware.com/support/article/KB-00125/creating-a-stairwell-for-your-staircase.html and staircase KB-00420 ; Live Interior 3D
https://www.livehome3d.com/support/help/win/en/working-with-objects-staircases ; DIN 18065 summary https://heinze.de/m2/82/65382/pdf/80/15230980px595x842.pdf ;
spiral stairs https://www.arch2o.com/?p=626222
