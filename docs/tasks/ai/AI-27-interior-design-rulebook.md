# AI-27 Interior Design Layout Rulebook

Status: draft v1 (research + synthesis, no code touched).
Audience: the layout solver (constraints/scoring), the benchmark scorer, and the LLM prompt author.

## 0. Conventions and sources

- All lengths in **cm**, angles in degrees. `W` = item width (left-right as seen from its front), `D` = depth, `H` = height. The item's **front** is the side people use (sofa seat side, desk chair side, wardrobe doors, TV screen side).
- `gap(a,b)` = minimum distance between two footprints (0 = touching). `wall_gap(a)` = distance from item to nearest wall edge.
- **Front zone** of an item = rectangle `W x d_f` projected from its front face, where `d_f` is the required clearance for that category.
- **Tall** = `H >= 140`. **Medium** = `60 <= H < 140`. **Low** = `H < 60`.
- "min" = hard floor (below it the layout is unusable or unsafe). "rec" = what a professional would target. Where sources disagree, both are listed and the engine should aim for rec and only accept min when the room forces it.
- Rule weights/severity: H = hard fail (layout rejected / must be repaired), P(n) = penalty weight n out of 10.

Sources (cited per section as [tag]):
- [Neufert] Neufert, Architects' Data (clearances, human dimensions, bed/table/kitchen modules).
- [NKBA] NKBA Kitchen Planning Guidelines with Access Standards (work aisle 107 cm one cook / 122 cm two cooks, work triangle legs 122-274 cm and sum <= 792 cm, walkway >= 91 cm). Secondary sites quote 91 cm aisle for one cook; this rulebook uses 107 rec / 91 min.
- [ADA] ADA / accessibility turning space 150 cm, clear passage 91 cm (used for "main path" targets).
- [Ergo] Anthropometric/ergonomic standards (desk height 72-76 cm, monitor 50-70 cm, seat 43-46 cm; ISO 9241-5 / BIFMA guidance).
- [Design] Reputable design guidance: Apartment Therapy "ideal living room measurements", Havenly, HouseLogic, Room & Board (dining), Homes & Gardens (bedroom clearances), Ballard Designs, Emily Henderson (coffee table gap 35-45 cm), Rayon design knowledge base.
- [AV] Display viewing distance: THX ~40 degree (about 1.2x diagonal), SMPTE ~30 degree (about 1.6x diagonal); mainstream design guides 1.5-2.5x diagonal.
- [Light] Pendant height 76-91 cm above table top (Room & Board, lighting retailers); three layers ambient/task/accent.
- Web search during this task confirmed: coffee table gap 35-45 cm; front legs of seating on rug; dining clearance 91 cm; pendant 76-91 cm; bed side clearance min 60 cm, optimum 70-80 cm; nightstand top about equal to mattress top (+-5 cm); NKBA aisles. It did NOT confirm any "8 ft conversation circle" as a formal rule; the 210-300 cm figure below is a design-convention synthesis (flagged in section 3.1).

---

## 1. The designer's process, as an ordered algorithm

The engine should mirror this order. Each step produces constraints for the next; if a step fails, back off to the previous step's second-best option before dropping furniture.

**Step 0 - Read the room.**
1. Compute usable polygon, area `A`, bounding box `L x S` (long, short side), aspect `L/S`.
2. Build **keep-out zones**: door swing sector for every door (approximate with a square `door_w + 5` on the swing side; add the door clear-width strip out to 90 cm on the entry side), window/balcony-door access zones, known radiators, known sockets.
3. Build the **wall inventory**: each wall segment with length, features on it (door, window, radiator), and "free length" (length minus openings and 10 cm margins). Rank walls by free length, then by solidity (no window).
4. Compute the **entry vector**: door centre and the inward normal; the straight path from door to the opposite wall.

**Step 1 - Classify the brief.** Room type, required items (must-have: bed, sofa, dining table, desk, wardrobe), optional items, and which items are "anchors" (largest, define the room: bed, sofa, dining table, desk, kitchen run).

**Step 2 - Choose the focal point.** One per zone.
- Living: TV wall / fireplace / best window view (see 3.1 for tie-breaks).
- Bedroom: the bed is the focal point; its wall is chosen in step 5.
- Dining: the table itself (centred under a pendant) with a secondary focus on a sideboard wall.
- Office: window (view) is the preferred "side" light source, not the sit-facing focal point.
- A room with two equally strong foci (TV wall and a window wall) picks the one that keeps the screen perpendicular to the window (glare).

**Step 3 - Zone the plan.** Split the room into functional zones (sit, sleep, eat, work, store, transit). Allocate area proportional to need and place zones so that: noisy/active zones are near the entrance, quiet zones (sleep, work) are far from it; zones are separated by furniture backs, rugs or shelving rather than empty strips.

**Step 4 - Reserve circulation.** Draw the main path (door -> each zone entry; door -> window/balcony door; door -> door) as polylines with width 90 (min 75), and secondary paths 60-75. These corridors become soft keep-outs for floating furniture; they may touch but not be crossed by anchors.

**Step 5 - Place anchor pieces.** Order: bed / sofa / dining table / desk / kitchen run (largest first). For each: choose the archetype (section 3), then the wall by the wall-choice rules, with axis alignment and visual centring on the wall/zone.

**Step 6 - Place secondary pieces relative to anchors.** Coffee table, armchairs, side tables, nightstands, TV unit (aligned to focal point), chairs around the table, desk chair, sideboard. All placed with explicit relations (`in_front_of`, `beside`, `facing`, `centered_on`) and the numeric gaps below.

**Step 7 - Storage and tall pieces.** Wardrobes, bookcases, tall cabinets go to the ends of walls or into corners, away from windows and door swing, and with open front zones. Keep tall mass on one side so the room does not feel top-heavy where the entry view lands.

**Step 8 - Balance and symmetry pass.** Check weight distribution (section 2.8). Symmetric pairs (nightstands, flanking armchairs, sconces) must be actually matched in size and offset. Use asymmetric balance (large piece vs two small pieces) when symmetry is impossible.

**Step 9 - Scale and proportion pass.** Verify sizes match: TV unit vs TV, coffee table vs sofa, rug vs group, headboard vs nightstands, pendant vs table. Replace candidates (smaller/larger SKU) before moving things.

**Step 10 - Lighting layers.** Ambient (ceiling/pendant), task (desk lamp, reading light, under-cabinet), accent (floor lamp, wall washer). Rule: at least one non-ceiling light source per sitting group and per bed side if lamps exist in the catalogue; pendant centred over dining table.

**Step 11 - Finishing.** Rugs (size to group), art/mirrors (centred over anchors, 145 cm eye-line centre), plants (corners and window sides, never in paths), curtains (frame the window, not blocked by tall items).

**Step 12 - Verify and repair loop.** Run the checker (section 4). Repair order: hard fails first (door swing, overlaps, path blocked), then clearance penalties, then style penalties. If still infeasible: swap SKU for smaller, then drop items by **drop priority**: decorative plants/art -> side tables -> second armchair -> floor lamp -> coffee table (replace with small side table) -> extra storage -> chair count. Never drop a must-have anchor silently; report it instead.

---

## 2. Global rules

### 2.1 Circulation [Neufert, ADA, NKBA, Design]

| Path type | min | rec | Notes |
|---|---|---|---|
| Main path (entry -> zones, door -> door, to balcony door) | 80 | 90-100 | 120 in hallways of rooms > 25 m2. Wheelchair-accessible target is 91 min. |
| Secondary path (to wardrobe, around bed foot, between sofa and wall) | 60 | 70-75 | One person sideways minimum is 45-50, not acceptable as a design target. |
| Between two pieces of seating/table (no one sits there) | 45 | 60-75 | |
| Turning/pivot space in a room (a single clear circle) | 120 | 150 | Required once per room > 9 m2; place near the entry. |
| Passing behind a pulled-out dining chair | 90 | 100-110 | See 3.3. |

Measure paths as the **clear width of the widest straight corridor** connecting door to each zone entrance (skeleton/medial axis or grid flood fill with a disk of radius `w/2`).

### 2.2 Door swing and door access [Neufert, Design]

- Each hinged door reserves its swing sector. Approximation for checks: the quarter-disc of radius `door_w` (plus 5 cm) on the swing side. Nothing with `H > 5` may intersect it (rugs excluded). Hard fail.
- Reserve a strip of **60 cm** on the latch side and **90 cm** depth in front of the door on the push side for people arriving (soft).
- Sliding or pocket doors: reserve the door width plus 10 cm in front, nothing on the sliding path wall side.
- Balcony/terrace doors (very common in Turkish apartments) are doors: swing zone clear + 90 cm access in front; a sofa back may not touch the glass door leaf plane within the opening width.
- Wardrobe doors and appliance doors may open **into** the swing sector of the room door only if the two cannot be open simultaneously blocking each other; the solver should simply forbid overlap (conservative).

### 2.3 Window access and light [Design, Neufert]

- Keep the opening zone of each window clear: window width plus 10 cm each side, 30 cm deep (for curtains/opening sash).
- **Tall items (H >= 140) may not stand in front of a window** (overlap in plan with the window opening extended by 15 cm). Hard for H >= 140, P(6) for medium items whose top exceeds the sill height (default sill 90 cm if unknown; mark `H > sill - 10`).
- Low items (`H <= sill - 10`, e.g. low sideboard, daybed, radiator cover, bench, desk) may sit under a window. A sofa back under a window is acceptable if `H_sofa <= sill + 5`; otherwise P(3).
- Prefer **one window kept visible from the entry** (sightline, 2.9).
- Radiators (under the window in most Turkish apartments): the radiator zone is its footprint plus 30 cm in front, 10 cm on the sides. No upholstered, medium or tall item inside it (P(7)); low items allowed with >= 10 cm gap. Never put a bed headboard against a radiator wall section (P(4)); a sofa back may be at 15+ cm from the radiator if `H <= 90`, else P(4).
- Sockets/switches (if known): do not cover; keep 5 cm of free wall in front of a socket for tall items (reject), and place TV unit and bedside tables within 150 cm of a socket (P(2)).

### 2.4 Distance from walls: against the wall vs floating [Design, Neufert]

| Item | Default | Floating allowed when | Wall gap |
|---|---|---|---|
| Bed | headboard to wall (0-3 cm) | never floating unless room is a studio divider | sides see 3.2 |
| Wardrobe, bookcase, tall cabinet | flat to wall (0-2 cm) | never | |
| Dresser, sideboard, TV unit, console | to wall (0-5 cm; allow 3 cm for baseboard/cables) | | |
| Sofa | back to wall (5-15 cm) OR floating | floating only if room min dimension >= 360 and the sofa back faces a path/zone boundary; then >= 90 cm behind (or 45 cm if a console sits behind) | |
| Armchair | floating at 30-45 deg to the group, or against wall if the corner | >= 300 cm min dimension | back >= 10 cm from wall if floating at an angle |
| Dining table | floating, see 3.3 | | |
| Desk | against wall (side or back) or floating in a studio | | |
| Coffee table | floating in front of sofa | | |

- General rule: **small rooms (A < 12 m2 or short side < 300) push everything to the walls; large rooms (short side >= 400) float anchor groups**. Between those, only one floating group (usually the sofa group or the dining table).
- Leave 5 cm to a wall for items with cables/ventilation (TV, fridge) and 2-3 cm for baseboards if not otherwise known.

### 2.5 Axis alignment and angles [Design]

- Every item's orientation must be parallel/perpendicular to the **nearest wall edge** (polygonal rooms: the edge it is closest to along its back). Tolerance +-2 deg. Hard-ish: P(8) otherwise.
- Allowed deliberate exceptions (each must be tagged by the engine with a reason):
  - Armchairs in a conversation group may be rotated 15-45 deg toward the group centre (only when the room short side >= 300).
  - Sofa/chair facing a focal point that is itself rotated (TV in a corner: 45 deg corner unit).
  - A corner desk or L-shaped unit at 45 deg in an empty corner (studio only).
  - Items against a non-orthogonal wall follow that wall.
- Groups (sofa + coffee table + rug) must share a **common axis** (centre line); offsets > 5 cm between the sofa centre line and the coffee table centre line are a penalty.
- Items on the same wall should share a front-face line (flush) when they are the same category (nightstands, wardrobe set).

### 2.6 Visual balance and symmetry [Design]

Define visual weight `vw(i) = footprint_area(i) * (0.6 + H/200)` (clamped H at 200).
- `balance_offset = |centroid_of_weights - room_centroid| / min(L, S)`. Rec <= 0.15, penalty above 0.25.
- No single wall carries > 65 % of total weight in rooms with 3+ items, except in narrow rooms (aspect > 2) where it is allowed up to 80 %.
- If tall mass (wardrobe/bookcase) sits on one side of the focal axis, put a mass of >= 50 % of its `vw` on the other side (a window with curtains, a second tall item, a pair of low pieces, or a mirror/art).
- Symmetric pairs: equal size, equal distance (+-3 cm) from the axis.
- Avoid "wall of backs" in the first view from the door (2.9).

### 2.7 Scale and proportion: fill ratio [Neufert, Design]

`fill = sum(footprint_area of all items excluding rugs and wall art) / (A - door_swing_area)`.

| Room type | Under-furnished (P) | Target | Over-furnished (P / H) |
|---|---|---|---|
| Living room | < 0.18 | 0.25-0.35 | > 0.45 (P) / > 0.55 (H) |
| Bedroom | < 0.22 | 0.30-0.42 | > 0.50 (P) / > 0.60 (H) |
| Dining room | < 0.20 | 0.28-0.40 | > 0.50 / > 0.58 |
| Home office / study | < 0.15 | 0.22-0.35 | > 0.45 / > 0.55 |
| Kids room | < 0.15 | 0.25-0.35 | > 0.45 / > 0.55 (needs play floor) |
| Studio | < 0.22 | 0.30-0.42 | > 0.50 / > 0.60 |
| Hallway/entry | < 0.05 | 0.08-0.18 | > 0.25 / > 0.35 (path width governs) |

- **Free floor rule**: at least 40 % of the usable area (excluding keep-outs) must remain walkable-clear in living/dining/studio, 35 % in bedrooms.
- Scale match: no item longer than 60 % of its wall unless it is a wardrobe wall; sofa length <= 75 % of the wall it stands on (floating: <= 65 % of the zone's longer dimension).
- Mixed heights: within a zone, the eye profile should step (low -> medium -> tall) not alternate; tall pieces at the periphery.

### 2.8 Tall item placement [Design]

- Tall items (`H >= 140`): not in front of windows, not within 60 cm of the door hinge side opposite swing (keep the latch side free), not inside the first 100 cm of the entry sightline, and not as the first object seen from the door unless it is a deliberate storage wall in an entry/hallway.
- Placement preference: far corners, the end of a wall, or flanking the focal point symmetrically.
- Do not stack tall items on both sides of the same window (boxing in); a tall item next to a window needs >= 20 cm gap to the opening edge.

### 2.9 Sightlines from the entrance [Design]

Cast a ray from the door centre along the inward normal, and a fan +-25 deg. The first things hit should be, in order of preference: window/outside view, focal wall (art, TV unit, bed headboard is acceptable), a pleasant piece (console, plant). Avoid: **back of a sofa within 150 cm of the door, the foot of the bed pointing at the door in a line (feet toward door), a wardrobe front within 250 cm, toilet**.
- "Commanding position" for bed/desk: user can see the door without being directly in line with it.

---

## 3. Room-type rules

Typical Turkish apartment context to assume when data is missing: ceiling 260, interior doors 80-90 wide opening inward, entry door 100, windows 120-180 wide with sill 90, radiators under windows, balcony door in living room (and sometimes in a bedroom), double bed 160x200, wardrobe depth 60.

### 3.1 Living room

**Focal point choice** (priority): (1) fireplace/built-in focal feature if marked; (2) TV wall: the free wall with the longest unbroken length (>= TV unit width + 60), not containing the door, not a window wall (glare) unless the window is on the side wall; (3) if the room has a dominant window/balcony view and no TV: the view; (4) if TV and a window are on the same wall, put the sofa perpendicular to the windows and TV on a solid wall.

**TV and viewing distance** [AV]
- Viewing distance `dv` = eye to screen. TV diagonal `dg` (cm) = `W_tv / 0.87` for 16:9 (or catalogue value).
- Min `1.2 * dg`; rec `1.5-2.5 * dg`; avoid > 3.5 * dg. 55 in (140 cm) -> 170-350; 65 in (165 cm) -> 200-410. For 4K/large-room settings the lower half of the range is fine.
- Eye height seated 100-110; TV centre 100-120 cm above floor (so TV on a unit with `H_unit + stand` fits that). Viewing angle off-axis <= 30 deg.
- TV unit width: `W_unit >= W_tv + 20`, rec `W_unit = 1.3-1.8 * W_tv`; unit length <= 60 % of its wall; unit centred on the sofa axis or the focal wall centre.

**Sofa**
- Sofa faces the focal point (angle between sofa front normal and vector to the focal point <= 10 deg; <= 25 deg in L/U layouts for secondary seats).
- Sofa-to-TV distance as above, measured from the sofa seat centre to the screen.
- Sofa size: 2-seat 150-190, 3-seat 190-240, corner/L 250-300 x 160-180. Sofa length rec <= 2/3 of wall.
- Sofa back against a wall: 0-15 cm; floating: back gap >= 90 to a path, or console behind (30-40 deep) with 45 cm gap.

**Coffee table** [Design]
- Gap sofa front to table: **35-45 cm** (min 30 / max 50). Armchair/other seating to table: 35-50.
- Length ratio `W_ct / W_sofa` = **0.50-0.67** (min 0.4, max 0.75); depth 50-70 (round/oval diameter 70-100). Height `H_ct` = seat height -5..+0 cm, i.e. 38-45; never > seat height.
- Centred on the sofa centre line (offset <= 5 cm), parallel to sofa.
- Pathways around the table: >= 45 on any open side (60 rec).
- Small rooms (short side < 330): replace with round table 60-80, or nested tables, or two small tables.

**Conversation area** (synthesis; no formal source)
- Seat-to-seat (facing) distance: **210-300** (min 150 for intimate, max 360). Largest diameter of the seating group (bounding circle of seating centres) <= 360 in normal rooms.
- All seats must have an unobstructed line to at least two other seats and (for TV rooms) to the screen.
- Seats at angle: two seats at 90 deg to each other share a side table (gap 35-45 to the corner between them).

**Archetype layouts** (when-to-use):

| ID | Name | Use when | Description |
|---|---|---|---|
| LR-A | **Sofa-opposite-TV (facing)** | Rectangular room, short side 300-420, TV on a short wall | Sofa on the opposite short wall (or floating at dv), coffee table between, optional 1-2 armchairs on the long side. Default. |
| LR-B | **L-shape** | Corner free, short side < 360, a corner/L sofa or sofa + armchair | Sofa along long wall, armchair/loveseat perpendicular at the end; TV on the wall visible from both. |
| LR-C | **U-shape / conversation** | Short side >= 380 and area >= 20 m2, no TV or TV as secondary | Sofa + two armchairs around coffee table; gaps 35-45; one open side for circulation/entry. |
| LR-D | **Parallel (two sofas facing)** | Long narrow rooms (aspect >= 1.5), area >= 18 m2, no TV or TV on the short wall | Two sofas or sofa + two armchairs facing, table between, rug under all; 210-300 between seats. |
| LR-E | **Window-oriented** | View/balcony is the focal point, TV optional | Sofa floats or lines up with the side wall, parallel to the window; armchair at 30-45 deg toward view; TV on a swivel/side wall only if there is a solid wall. |
| LR-F | **Compact single-wall** | Short side < 300 or area < 12 m2 | Sofa on the long wall, TV unit opposite or on the side wall, small coffee table or none; keep the main path 80+. |
| LR-G | **Corner TV (rotated)** | Room with a free corner and no solid TV wall | TV unit in a corner at 45 deg, sofa facing along the diagonal; allowed rotation exception. |

**Armchairs** [Design]
- Angle 15-45 deg toward the sofa/coffee table centre; distance between chair front and table 35-50; no chair back toward the door within 150 cm.
- Pair of armchairs: symmetric about the coffee table axis or sofa axis (+-3 cm).
- Reading chair near the window with a floor lamp (see below).

**Side tables / lamps / console**
- End table beside sofa arm: height <= arm height + 5 (or same), distance to sofa 0-10, depth 35-50.
- Floor lamp: next to the sofa end or armchair, 10-30 cm from the seat edge, not in a path, not in the window opening.
- Console behind a floating sofa: length <= sofa length, 30-40 cm deep, height ~ sofa back height (+0/-10), gap to sofa 5-10 (or 45 when people pass).

**Rug** [Design, Havenly, HouseLogic]
- Three standard systems (choose by room size):
  1. **All legs on**: rug extends >= 20 cm beyond the sofa on both sides and under every seat; target for rooms with short side >= 400. Rug size at least `sofa_W + 40` x `table_D + 2*sofa_D_front_on`.
  2. **Front legs on** (default): rug under the front 20-30 cm of each seating piece and entire coffee table; rug width >= `sofa_W - 20` and >= `coffee_table_W + 60`.
  3. **Floating** (coffee table only, small rooms): rug at least coffee table + 40 each side; only if no seating can sit half-on (avoid).
- Rug edge to wall: 20-50 (min 10). Rug aligned with sofa axis (offset <= 5), parallel to walls.
- Common SKUs: 160x230 for room short side < 330, 200x290 for 330-430, 240x340 above. Prefer a rug that leaves 20-50 cm margin to the walls.
- Rugs do not count toward fill ratio or door-swing intersection (low pile only).

### 3.2 Bedroom [Neufert, Design, Homes & Gardens]

**Bed sizes**: single 90x200, double 140x190 / 160x200, king 180x200. Headboard width = bed width.

**Choosing the bed wall**
1. Candidate walls: any wall with free length >= bed_W + 2*nightstand clearance (rec bed_W + 2*55; min bed_W + 60 for one side).
2. Reject: wall with the door within 60 cm of the bed envelope, or where bed foot points straight at the door line (door centre within the bed width projection and < 250 cm) -> P(4).
3. Prefer: a solid wall **not directly in line with the door**, with the bed head in view from the doorway side (commanding position).
4. Window: **bed headboard under a window = P(3)** (draft, light at the pillow, curtain interference); allowed if sill >= 100 and no radiator and no other solid wall. Bed head against a radiator wall section: P(4).
5. Prefer the bed on the **longest wall that is not the window wall**; if the bed must go on the long wall (narrow rooms), headboard on the long wall -> bed side faces the room.

**Clearances**
- Both long sides: **rec 70-90, min 60**; a single-sided bed (one side against a wall) is allowed only for single beds, kids, or rooms with short side < 330 (accept min 55 on the free side). Hard fail if < 50.
- Foot of bed: rec 90 (min 70) if it is the main route to a window/wardrobe; min 60 otherwise. Hard fail if < 50.
- Nightstands: pair, each W 40-60, D 35-45, height = mattress top +-5 (typ. 50-60); flush to the headboard wall, 0-10 cm from the bed side; centred on bed side of the headboard; same size left/right. One nightstand is OK when one side is a wall or the room is a single-bed room.
- Bedside table must not block the path along that side; if the side clearance is < 60, drop the nightstand and use a wall shelf (or a narrow 30 cm one).
- Headboard and nightstand axis: bed centred on the wall segment when the wall is free (offset <= 10 cm) or centred between two openings/features.

**Wardrobe** [Neufert]
- Hinged doors: front clearance = door width (typ. 50-60) + 40 -> **rec 100, min 80** (min 70 if sliding).
- Sliding doors: front clearance 70-90 (just standing room).
- Wardrobe depth 55-65; keep 5 cm to the wall; not within the door swing, not between bed and window with < 90 clearance.
- Wardrobe placement priorities: wall adjacent to the entry door (hidden when entering), on the wall perpendicular to the bed, or opposite the foot of the bed with 100+ gap. Tall items go to a corner or the wall end; not blocking the window.
- Multiple wardrobe modules form a run: flush alignment, no gap > 3 cm.

**Dresser / chest** [Design]
- 40-50 deep, drawers need 90 cm front clearance (min 75). Placed at the foot (if gap >= 100) or on a free wall; top surface for a mirror/art centred.
- Do not put a dresser where the drawer front interferes with the door swing.

**Archetypes**

| ID | Name | Use when | Description |
|---|---|---|---|
| BR-A | **Headboard on short wall, centred** | Rect room, short side >= 330, bed 160 | Bed centred on the short wall opposite or perpendicular to the door; nightstands both sides; wardrobe on a long wall; free long wall for dresser/desk. |
| BR-B | **Headboard on long wall** | Narrow room (short side < 330), width 2.8-3.2 | Bed along the long wall with one side to the wall (single) or centred if >= 160+2*60; wardrobe on the opposite short wall; keep a 70+ walkway. |
| BR-C | **Corner bed (one side against wall)** | Small room < 9 m2, single/double 140 | Bed in a corner, one nightstand on the open side; wardrobe opposite the foot with 80 clearance or sliding. |
| BR-D | **Window-flanked** | Window is centred on the wall opposite the door, no radiator | Headboard on the wall adjacent to the window wall; avoid headboard under window unless forced. |
| BR-E | **Suite with desk/sitting nook** | Area >= 16 m2 | A + desk/armchair by the window (desk in 3.4), reading chair at the foot. |
| BR-F | **Two-bed (kids/guest)** | Two singles | Beds parallel with 60+ between and nightstand/shared table, or L-shaped corner beds; see 3.6. |

### 3.3 Dining [Room & Board, Neufert, Design]

- **Table size per seats** (rectangle): 2 seats 70x70; 4 seats **80x120 (min 70x110)**; 6 seats **90x160-180**; 8 seats 100x200+; round: 4 seats 100-110 dia, 6 seats 130-150, 8 seats 150-180. Per-person edge width 60 cm (min 55); table width >= 75 for two-sided seating.
- Chair: 45x50 footprint, seat height 45. The chair pull-out space beyond the table edge: **60-75** (to push back and stand).
- Clearance from table edge to wall/furniture: **rec 100-110, min 91** where people sit and need to pass behind the chair; min 75 if no passing behind (wall directly behind chairs, chairs only slide 60); 120 if a buffet/sideboard is behind (drawers).
- Table centred in the dining zone (offset <= 10 cm), aligned with the room's long axis (rectangular table long side parallel to the long wall unless the room is nearly square).
- Sideboard/buffet: against a wall, 45-50 cm deep, length <= 2/3 of wall; table-to-sideboard 100-120.
- **Pendant**: centred over the table (offset <= 5 cm), bottom 76-91 cm above the table top (ceiling 260: cord drop ~ 95-110 cm), width 1/2-2/3 of table width (for long tables use two or three).
- Rug under dining (optional): extends >= 60 beyond the table on all sides so chairs stay on the rug when pulled out (table + 120 each dimension).
- Dining table not in front of a door swing; keep door-to-table path 90.

**Archetypes**

| ID | Name | Use when |
|---|---|---|
| DR-A | Centred table | Dedicated dining room, short side >= table_short + 2*100 |
| DR-B | Table against wall (one long side) | Small kitchens/living-dining, short side < table_short + 2*91; bench on the wall side; chairs on the free side |
| DR-C | Table perpendicular to wall (end against wall) | Narrow rooms; one end 75 from wall, other end open |
| DR-D | Corner bench (banquette) | Nook of 2 walls + table; seat depth 45 |
| DR-E | Round table in square room | Room nearly square, round table diameter <= short side - 200 |

### 3.4 Home office / study [Ergo, Neufert]

- Desk height 72-76; desk size 120-160 x 60-80 (min 100x50); keyboard-to-monitor distance 50-70; the user's eyes ~ arm's length from the screen.
- **Chair clearance behind the desk: rec 100, min 80** (to push back and rise). If the chair is at a wall: 75 min.
- **Desk/window relation**: preferred **desk perpendicular to the window** (light from the side, left for right-handers, opposite for left-handers), second best desk facing the window wall at 60+ cm (view and light in front; screen perpendicular), worst: back to the window (glare on screen from front, light behind user) or monitor directly facing the window. Penalty: screen axis within 25 deg of the window normal -> P(6); user's back to a window -> P(4).
- Desk and "commanding position": user sees the door if possible, but not directly in line with it (P(3) for desk back to the door within 200 cm).
- Bookshelves: depth 25-35, access clearance 80 min (rec 90); height up to 200+; not in front of window; place at the sides of the desk within arm's reach (<= 120 from the chair) for frequently used items.
- Study 3x3: desk on one wall (side to window), shelves above/at the end wall; chair clearance 80 min; no bed/sofa unless daybed 190x80 along the opposite wall and path 70.
- Lighting: desk lamp on the side opposite the writing hand; no light behind the screen.

**Archetypes**: OF-A **Wall desk, side to window** (default), OF-B **Desk facing window** (>= 60 cm gap to sill wall), OF-C **L desk in corner** (corner away from the door, room >= 10 m2), OF-D **Island desk centred** (room short side >= 350, desk back to the room's solid wall behind), OF-E **Daybed + desk** (guest/study).

### 3.5 Kitchen basics [NKBA]

(Applies when the catalogue contains kitchen fixtures; most apartment rooms treat kitchen as fixed.)
- Work triangle (sink-cooktop-fridge): each leg **120-270**, sum **360-790**; no through traffic in the triangle.
- Work aisle: **107 (one cook), 122 (two cooks)**; min 91.
- Walkway (non-work): 91 min.
- Counter depth 60, height 90; landing space >= 38 next to the cooktop and 38-60 beside the sink/fridge.
- Dining nook table in a kitchen: table edge to counter: 107 (min 91 with sitters).
- Layouts: galley (aisle 107-122), L-shape, U-shape (min internal width 150 + 2*60 = 270 for aisle 150), one-wall (aisle 107+).

### 3.6 Kids' room

- Bed against a wall, never beside a window with accessible sill (window latch height) and never beside a radiator; low beds under 120 H preferred for under-6; tall bunks need H clearance > 130.
- Play floor: **free clear rectangle >= 100x100 (rec 120x120) or 25 % of floor, whichever greater**, not crossed by the door swing; keep it continuous (do not fragment).
- Desk by the window, perpendicular, chair clearance 80 min; storage low (H <= 120) within reach; tall units (wardrobe/shelves) anchored to walls, away from the bed head.
- No climbable furniture (stool, low cabinet) under windows (P(6)).
- Furniture corners: keep >= 60 cm between bed side and wall if two beds; for shared rooms: beds head-to-wall, parallel with 60 cm walkway, or L-corner.
- Archetypes: KR-A **Bed + desk + wardrobe, play rug** (area >= 10 m2), KR-B **Bunk + desk under** (area < 10 m2), KR-C **Shared** (two beds, shared storage).

### 3.7 Entry / hallway

- Clear width **90 min, 100-120 rec**; furniture depth <= 35 (shoe cabinet/console) in hallways; a hallway under 120 wide: one side only.
- Total clear width after furniture >= 90; bench 40-45 deep (only if width >= 160).
- Nothing in front of the entry door; coat storage near the door (within 150), mirror on the side wall, not facing the door directly.
- Shoe cabinets: stand next to the entry on the hinge side; do not block the door swing; swing of the cabinet doors (if hinged) + 60 -> total.
- Lighting: ambient + accent over console; do not leave dark ends.

### 3.8 Studio / multi-zone rooms

- Zoning: sleep zone farthest from the entrance and kitchen (>= 250 cm from the door when possible); sit zone near the window/balcony; eat zone adjacent to the kitchen; work zone by the window.
- Separators: **sofa back toward the sleep zone** with 90 cm behind (or console), open bookshelf 30-35 deep and <= 160 high (keeps light), curtain track, or a rug boundary (distinct rug per zone, 20+ cm apart).
- Do not mix functions across a path: the main path (door -> window) runs **between** zones, not through the bed or the table; width 90.
- Bed visible from the door: use a screen/wardrobe back to hide it (the wardrobe back or shelving 2.9).
- Typical 5x6 studio (30 m2): kitchen along one short wall near the door, dining/work table at the kitchen end, sofa+TV zone mid-room, bed zone at the far end with wardrobe along the far wall, window on the far/side wall for the sit zone.
- Archetypes: ST-A **Linear** (entry-kitchen-living-sleep along the long axis), ST-B **L-split** (bed in the L corner behind a wardrobe/shelf), ST-C **Open square** (centre sofa floating as divider, bed in a corner against two walls).

---

## 4. Quality score

### 4.1 Structure
- Input: room geometry (polygon, doors+swing, windows, radiators, sockets), placed items (footprint, rotation, H, category, relation tags).
- Output: `score = 100 - sum(weight_i * violation_i)` clipped to [0, 100]; any **hard fail** forces `score = 0` and `valid = false` (the solver must repair, not trade).
- `violation_i in [0,1]` is a normalised magnitude: `clamp((threshold - value) / (threshold - hard_limit), 0, 1)` unless otherwise stated. Where a check applies per item, average violation across applicable items, then multiply by weight.
- Weights are out of 100 total across penalty checks (budget ~ 100 in aggregate when all are maximally violated; typical layouts lose 5-25).
- Applicability key: LR living, BR bedroom, DR dining, OF office, KR kids, KT kitchen, ST studio, HL hall, ALL.

### 4.2 Hard fails (valid = false)

| ID | Applies | Check |
|---|---|---|
| OVERLAP | ALL | Any two item footprints overlap by > 1 cm, or an item crosses a wall (outside polygon). |
| DOOR_SWING_CLEAR | ALL | Any item (H > 5) intersects a door's swing sector (+5 cm) or the sliding door path. Includes balcony doors. |
| MAIN_PATH_BLOCKED | ALL | No path with clear width >= 60 from the door to every anchor-usable side / to other doors. |
| WINDOW_BLOCKED_TALL | ALL | A tall item (H >= 140) overlaps the window opening + 15 cm margin in plan. |
| FILL_OVER_HARD | ALL | `fill` above the hard limit in 2.7. |
| BED_SIDE_HARD | BR, KR, ST | Bed long side clearance < 50 on a side that is not against a wall (accessible side) or foot clearance < 50. |
| SEAT_BLOCKED | LR, DR, OF | A seat (sofa, chair) cannot be sat on: its front zone (45 cm) is blocked by an obstacle < 20 cm away. |
| CHAIR_OUTSIDE_ROOM | DR, OF | Pulled-out chair (60 cm from table) leaves the room or hits the door swing (H). |

### 4.3 Soft checks (penalties)

Weights are suggested starting values for tuning on the benchmark.

**Circulation and access**

| ID | Applies | Formula | Threshold | Weight |
|---|---|---|---|---|
| MAIN_PATH_WIDTH | ALL | min clear width of the main path (2.1) | rec >= 90, hard-ish min 80; violation = (90 - w)/30 | 8 |
| SECONDARY_PATH_WIDTH | ALL | min width to wardrobe/side/nightstand | >= 70 rec, 60 min | 4 |
| TURNING_CIRCLE | ALL, area >= 9 m2 | largest free circle radius >= 75 (diameter 150) | | 2 |
| DOOR_ACCESS_ZONE | ALL | clear 90 cm in front of the door push side, 60 latch side | | 3 |
| BALCONY_ACCESS | LR, BR | balcony door has >= 80 wide path to it | | 4 |
| WINDOW_BLOCKED_MEDIUM | ALL | medium item above sill - 10 within window zone | | 4 |
| RADIATOR_BLOCKED | ALL | item (H>=40) in radiator zone (footprint+30 front) | | 6 |
| ENTRY_SIGHTLINE | ALL | first hit of the fan ray is a sofa back / wardrobe front / bed foot within 250 | | 2 |
| TALL_NEAR_DOOR | ALL | tall item within 60 of the door (latch side) or inside entry zone | | 3 |

**Relations**

| ID | Applies | Formula | Threshold | Weight |
|---|---|---|---|---|
| SOFA_FACES_FOCAL | LR, ST | angle(sofa front, vector to TV/focal) | <= 10 deg ok, 25 deg 50 %, >= 45 deg full | 8 |
| SOFA_FOCAL_DISTANCE | LR, ST | `dv` seat-to-screen / `dg` TV diagonal | in [1.5, 2.5] ok; < 1.2 or > 3.5 full | 6 |
| TV_UNIT_WIDTH | LR | `W_unit / W_tv` | [1.3, 1.8] ok; < 1.15 full | 2 |
| COFFEE_TABLE_CENTERED | LR | offset of table centre vs sofa centre line / sofa W | <= 0.05 ok, >= 0.2 full | 4 |
| COFFEE_TABLE_GAP | LR | gap sofa-table in cm | [35, 45] ok; < 25 or > 60 full | 5 |
| COFFEE_TABLE_RATIO | LR | `W_ct / W_sofa` | [0.5, 0.67] ok; < 0.35 or > 0.8 full | 3 |
| COFFEE_TABLE_HEIGHT | LR | `H_ct - H_seat` | <= 0 ok; > +10 full | 1 |
| CONVERSATION_DISTANCE | LR | max seat-to-seat distance in the group | <= 300 ok; >= 400 full; min 150 | 3 |
| SEAT_ISOLATED | LR, ST | seat has no neighbour seat/table within 150 and not facing a focal | any seat | 4 |
| RUG_COVERAGE | LR, BR, DR | fraction of seating front legs on rug, or bed 2/3 on rug, or dining chairs inside the rug; rug margin to walls 10-50 | front legs on rug >= 100 % ok, < 50 % full; rug smaller than coffee table + 60 full | 4 |
| RUG_ALIGNED | LR, BR, DR | rug centre offset vs group centre / group size; rotation | <= 10 cm; 0 deg | 2 |
| ARMCHAIR_ANGLE | LR | angle to group centre | 15-45 deg ok; 0 deg also ok if aligned | 1 |
| CONSOLE_BEHIND_SOFA | LR | floating sofa with gap behind > 20 and < 90 and no console | | 2 |
| BED_SIDE_CLEARANCE | BR, KR, ST | min side clearance on accessible sides | >= 70 ok; 60 = 50 %; < 50 hard | 6 |
| BED_FOOT_CLEARANCE | BR, KR | foot gap | >= 90 ok; 60 = 50 % | 3 |
| BED_NOT_UNDER_WINDOW_PREFERENCE | BR, KR | headboard overlaps window opening | yes = full | 3 |
| BED_DOOR_ALIGNMENT | BR | foot of bed toward the door within 250, door centre in bed width | | 3 |
| BED_HEAD_WALL | BR, KR, ST | headboard within 3 cm of a wall | else full | 5 |
| NIGHTSTAND_PAIR | BR | nightstands both sides when both clearances >= 60; same size; height = mattress +-5 | | 3 |
| WARDROBE_FRONT_CLEAR | BR, KR, HL | front clearance (hinged 90, sliding 70) | | 5 |
| DRESSER_FRONT_CLEAR | BR | 90 front | | 2 |
| DINING_CHAIR_CLEARANCE | DR, ST, KT | min distance table edge -> any wall/obstacle (91 min, 100 rec) | | 6 |
| DINING_TABLE_SIZE | DR | seats vs table: `per_seat_w >= 55` and area vs room | | 2 |
| DINING_PENDANT_CENTERED | DR | pendant centre vs table centre; height 76-91 | | 1 |
| DESK_WINDOW_RELATION | OF, BR | desk perpendicular to window (ok), facing window (50 %), back to window or screen toward window (full) | | 4 |
| DESK_CHAIR_CLEARANCE | OF, BR, KR | gap behind chair | >= 100 ok; 80 = 50 %; < 70 full | 5 |
| DESK_DOOR_COMMAND | OF | desk back toward door within 200 | | 1 |
| PLAY_FLOOR | KR | largest free rectangle >= 100x100 (and 25 %) | | 5 |
| CLIMBABLE_UNDER_WINDOW | KR | low furniture H 30-90 under a window | | 6 |

**Form and composition**

| ID | Applies | Formula | Threshold | Weight |
|---|---|---|---|---|
| AXIS_ALIGNED | ALL | fraction of items whose rotation deviates from the nearest wall by > 2 deg with no tagged exception | | 6 |
| FLUSH_RUN | ALL | same-category items on one wall not flush (front line deviation > 3 cm) | | 1 |
| BALANCE | ALL | `balance_offset` (2.6) | <= 0.15 ok; >= 0.3 full | 4 |
| WALL_SHARE | ALL | wall carrying > 65 % of weight | | 1 |
| FILL_RATIO | ALL | see 2.7 | under/over target band; violation = distance outside the target band / band width | 6 |
| FREE_FLOOR | ALL | usable area clear fraction | LR/DR/ST >= 40 %, BR >= 35 % | 3 |
| WALL_HUG | ALL | items with gap to the wall > 5 and < 30 (no use) | | 2 |
| FLOAT_JUSTIFIED | ALL | floating anchor in a room with short side < 300 | | 3 |
| SCALE_MATCH | ALL | length of item vs wall (> 60 % except wardrobe) | | 2 |
| ZONE_SEPARATION | ST | sleep zone within the sit zone with no divider; bed visible from the door | | 5 |
| ZONE_FUNCTION_MIX | ST | path crosses a zone | | 3 |
| LIGHT_COVERAGE | ALL | each seat group / bed has a non-ceiling light source | | 1 |
| MISSING_REQUIRED | ALL | required anchor not placed | | 15 (and report) |

### 4.4 Interpretation
- 90-100: reads as designer-quality; 75-89: livable with 1-2 fixable issues; 50-74: noticeable problems; < 50 or `valid = false`: reject.
- Benchmark metric: mean score, hard-fail rate, and per-check violation histogram across the benchmark set (section 6).

---

## 5. Prompt guidance (<= 25 lines) for the LLM

```
You arrange furniture like a professional interior designer. Think in this order:
1. Find the focal point (TV wall / bed / window / dining table) and the entry path.
2. Place the anchor first (sofa, bed, dining table, desk), against the best solid wall or centred in its zone.
3. Add secondary pieces by relations (in_front_of, beside, facing, centered_on), never by guessing coordinates.
4. Keep paths >= 90 cm main / 70 cm secondary; never block door swing or windows; tall pieces go in corners, never in front of windows.
5. Align everything to the walls (0/90 deg). Rotate armchairs 15-45 deg toward the sofa only in big rooms.
Living: sofa faces the TV at 1.5-2.5x the TV diagonal; coffee table centred, 35-45 cm in front of the sofa, about 60% of the sofa length;
 rug under the front legs of all seating; armchairs at 30-45 deg; TV unit 1.3-1.8x the TV width.
Bedroom: headboard on a solid wall (not under a window), 70+ cm both sides (60 min), 90 at the foot, nightstands matching the mattress height,
 wardrobe with 100 cm in front (hinged) or 70 (sliding).
Dining: 100 cm around the table (91 min), 60 cm of table width per person, pendant 76-91 cm above the table, centred.
Office: desk perpendicular to the window, 100 cm behind the chair, never screen toward the window.
Studio: separate sleep/sit/eat zones with sofa backs, shelves or rugs; bed farthest from the door.
Small rooms: wall-hug everything, drop side tables/armchairs/extra rugs first; fill ratio 25-40%.
Balance the room (not everything on one wall); symmetry for pairs; asymmetry with equal visual weight.
When the room cannot satisfy a rule, say which rule you relaxed and use the min value, never invent a tighter-than-min gap.
Output relations first, then let the solver compute coordinates.
```

---

## 6. Benchmark room set (28 rooms)

Notation: room `W x D` in metres (W along the N/S walls, D along E/W walls). Walls: N (y=0), S, W (x=0), E. Doors/windows given as `wall@offset` = distance in metres from the wall's start (N: from W corner; E: from N corner; S: from W corner; W: from N corner), with width. Doors swing into the room unless stated. Windows sill 90 and radiator under each window unless "no rad". Furniture uses catalogue-typical sizes in cm.

| # | Type | Size | Door | Window(s) | Furniture | Tests |
|---|---|---|---|---|---|---|
| 1 | Bedroom | 3.5 x 4 | S@0.6 (85) | N@1.75 (140) + rad | bed 160x200, 2 nightstands 45x40, wardrobe 180x60 (hinged), dresser 100x45 | Default BR-A; bed wall choice |
| 2 | Bedroom | 3.5 x 4 | E@1.5 (85) | W@1.5 (140) + rad, balcony door N@0.5 (90) | bed 160x200, 2 nightstands, wardrobe 200x60 sliding, desk 120x60 + chair | Door mid-ish wall, balcony door keep-out |
| 3 | Bedroom (small) | 3.0 x 3.0 | S@0.5 (80) | N@1.5 (120) + rad | bed 140x190, 1 nightstand, wardrobe 120x60 | Min clearances; BR-C corner bed |
| 4 | Bedroom (narrow) | 2.8 x 6.0 | S@0.5 (85) short wall | N@1.4 (140) + rad | bed 160x200, 2 nightstands, wardrobe 180x60, dresser 120x45, armchair | Narrow room (aspect 2.1), BR-B |
| 5 | Master bedroom | 4.2 x 4.5 | W@2.0 (90) | E@2.1 (180) no rad | bed 180x200, 2 nightstands 55x40, wardrobe 240x60, dresser 140x45, armchair+ottoman, desk 120x60 | Door in the middle of the W wall; BR-E |
| 6 | Bedroom with sloped corner (polygon) | L-ish 3.5x4 with 1x1 cut at SE | N@0.5 (85) | W@1.5 (140) + rad | bed 160x200, 2 nightstands, wardrobe 150x60 | Polygon; non-rect corners |
| 7 | Bedroom, two windows | 3.5 x 4 | S@0.6 (85) | N@0.8 (100), N@2.7 (100), both with rad | bed 160x200, 2 nightstands, wardrobe 180x60 | Window-dominant wall; bed placement not under a window |
| 8 | Kids room | 3.0 x 3.5 | S@0.5 (80) | N@1.5 (120) + rad | single bed 90x200, desk 120x60, wardrobe 100x55, toy shelf 80x30 | Play floor, window safety |
| 9 | Shared kids room | 3.2 x 4.0 | S@2.2 (80) | N@1.6 (140) + rad | 2 single beds, wardrobe 150x55, desk 100x55 | Two-bed archetype; door in the middle of S wall |
| 10 | Living room | 4 x 5 | S@3.3 (90) near corner | N@2.0 (180) + rad, balcony door N@0.4 (90) | sofa 3-seat 220x95, coffee table 110x60, TV unit 160x40, 55 in TV, 1 armchair, side table, rug 200x290 | Default LR-A, TV opposite |
| 11 | Living room | 4 x 5 | E@2.5 (90) in the middle of the E (long) wall | W@2.0 (180) + rad | sofa 220x95, coffee table, TV unit 180x40 + 65 in TV, 2 armchairs, sideboard 140x40 | Door in the middle of the long wall |
| 12 | Living room (small) | 3.2 x 4.0 | S@0.5 (85) | N@1.1 (140) + rad | 2-seat sofa 170x90, coffee table 90x50, TV unit 140x40, 43 in TV | LR-F compact |
| 13 | Living room (large) | 5 x 7 | S@0.7 (100) | N@1.5 (180), N@4.5 (180), balcony door E@1.0 | L sofa 280x170, coffee table 120x70, TV unit 200x45, 2 armchairs, console 140x35, floor lamp, rug 240x340 | LR-C U-shape; floating sofa |
| 14 | Living room window wall | 4 x 5 | S@0.4 (90) | N@0.5-3.5 (300 window wall) + radiators, balcony door at N@3.5 | sofa 220x95, coffee table, TV unit 160x40, armchair | Window wall with radiator; TV not on the window wall |
| 15 | Living room, narrow | 2.8 x 6 | S@0.5 (90) short wall | N@1.0 (140) + rad | sofa 210x90, coffee table 100x55, TV unit 150x40, armchair, side table | Narrow room parallel layout LR-D / LR-F |
| 16 | Living room with corner | 4.5 x 4.5 | W@0.5 (90) | N@2.2 (180), E@1.0 (balcony door) | corner sofa 270x160, coffee table round 80, TV unit 140x40 (corner), armchair | LR-G, rotation exceptions |
| 17 | Living + dining | 5 x 7 | S@0.6 (100) | N@1.5 (180) + rad, N@4.5 (180) + rad | sofa 220x95, coffee table, TV unit, armchair, dining table 90x160 + 6 chairs, sideboard 160x45 | Two-zone; dining clearance |
| 18 | Living + dining (open plan) | 4.5 x 7.5 | E@0.5 (90) | W@1.5 (180), W@5.5 (140), balcony door W@3.5 | sofa, coffee table, TV unit, dining table 80x140 + 4 chairs, sideboard | Zoning with sofa back |
| 19 | Dining room | 3.5 x 4 | S@1.5 (90) | N@1.75 (140) + rad | table 90x170 + 6 chairs, sideboard 150x45 | DR-A clearance |
| 20 | Dining room (tight) | 3.0 x 3.5 | S@0.5 (85) | N@1.5 (120) + rad | table 80x120 + 4 chairs, sideboard 120x40 | DR-B/DR-C against wall |
| 21 | Study | 3 x 3 | S@0.5 (80) | N@1.5 (120) + rad | desk 140x70 + chair, bookcase 80x30 x 200, daybed 190x80 | Study; desk perpendicular to window |
| 22 | Home office | 3.5 x 4 | E@0.5 (85) | N@1.75 (160) no rad | desk 160x80 + chair, 2 bookcases, filing cabinet, armchair | Glare / window relation; OF-D |
| 23 | Studio | 5 x 6 | S@0.5 (100) | N@2.5 (200) + rad, balcony door N@4.2 (90) | bed 160x200, 2 nightstands, wardrobe 200x60, sofa 200x90, coffee table, TV unit, dining table 80x120 + 4 chairs, desk | Zoning; bed vs living separation |
| 24 | Studio (narrow) | 3.5 x 7 | S@0.5 (90) short wall | N@1.0 (140) and N@5.5 (140) | bed 140x190, sofa 180x90, wardrobe 150x60, TV unit, small table + 2 chairs | Linear zoning ST-A |
| 25 | Hallway | 1.3 x 5 | S@0.2 (100) entry; 3 doors on E/W walls | none | shoe cabinet 80x35, console 100x30, coat rack | Entry/hall: 90 clear |
| 26 | Entry foyer | 2.0 x 2.5 | S@0.5 (100) + inner door E@0.5 (90) | none | bench 100x40, shoe cabinet 90x35, mirror | Door swings conflict; small area |
| 27 | Open kitchen + dining | 3.0 x 4.5 | S@0.5 (90) | N@1.5 (120) + rad | fixed kitchen run L-shape 2.4 + 1.8, dining table 80x120 + 4 chairs | Aisle 107 rec; dining nook with counter |
| 28 | Tricky: door mid long wall + window wall with radiator + balcony door | 4 x 5.5 | E@2.7 (90) mid long wall | N@0.4-3.6 (3 x 120 + rads), balcony door N@3.6 (90) | sofa 220x95, 2 armchairs, coffee table, TV unit 180x40 + 65 in TV, sideboard 140x40, rug | Stress test: keep-outs from door and radiators, TV wall choice |

Optional extension: 4 more rooms with an L-shaped polygon, a room with a column/protrusion, a room with an inward-opening door onto the only free wall, and a "too much furniture" case (fill > 0.55 -> check that the engine drops items by priority and reports).

Each benchmark row should be stored as JSON with: room polygon (cm), `doors[]` (wall, offset, width, swing side, hinge side), `windows[]` (wall, offset, width, sill, radiator flag), `items[]` (id, category, W, D, H, count), and `expected_archetype` (one or more of the IDs from section 3). The scorer reports `valid`, `score`, per-check violations, and the archetype the engine inferred.

---

## 7. Known uncertainties

- Conversation circle diameter (210-300 seat-to-seat) is design convention, not an independent standard.
- TV distance: sources range 1.2x (THX) to 2.5x diagonal; 4K screens favour the lower end. The score uses 1.5-2.5 as "ok" and only penalises fully outside 1.2-3.5.
- NKBA aisle 107 vs 91: secondary sources disagree; rulebook uses 107 rec / 91 min.
- Bed clearance 60 vs 70-80: min 60, rec 70-90; hard limit 50 is conservative.
- Window "sill" default of 90 and the radiator-under-window assumption are Turkish apartment conventions; the engine must read real data where available.
- Weights in 4.3 are initial values to be tuned against the benchmark (suggest fitting on 10 human-rated layouts).
