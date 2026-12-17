# Renoda — interior-designer Pro plan (draft)

Status: **draft, 2026-12-03**. Written at the owner's (Ulaş) request. Builds on
[01-market-and-revenue-strategy.md](01-market-and-revenue-strategy.md). Nothing here is agreed by the team or the advisor
yet, and nothing here changes the SRS.

The inventory in §4 comes from reading the code on `main` (e8698db). The app was not run; items marked _verify_ need a
check in the running app.

## 1. Goal

Give interior designers a reason to run the **client half** of a project in Renoda, end to end:

> survey → concept and mood board → layout → real local products → renders → client approval → samples and vendor
> quotes → DXF hand-off to AutoCAD.

Renoda does not try to replace AutoCAD, Revit or SketchUp for construction documents (the **execution half**: detailed,
dimensioned sheets for site crews and workshops). The DXF export is the bridge to those tools.

## 2. Business model in one paragraph

Renoda is a discovery and visualization layer, not a sales channel (README, SRS 1.2.3): no cart, no checkout, no
commission. Consumers use it free; they are the demand. Vendors and made-to-measure workshops pay for visibility,
qualified inquiries and tools. Interior designers pay a low Pro fee; their real value is that one active designer
furnishes many homes a year and sends large, high-intent inquiries to vendors. Inquiries that come from a verified
professional are priced higher for the vendor. Rendering and AI work is sold as credits to cover GPU and model cost.
Housing developers are a later, separate licence line.

| Payer                     | Pays for                                                                           | Model                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Vendor                    | Showroom, 3D listings, inquiries with room and item list attached, sample requests | Subscription + per-inquiry and per-sample-request fee; higher fee for verified-professional inquiries |
| Made-to-measure workshop  | Rate-card configurator, drawing and cutting list                                   | Higher subscription + set-up fee                                                                      |
| Interior designer         | Pro tools (§5)                                                                     | Low subscription; not expected to carry the company                                                   |
| Any user                  | High-quality renders, AI actions                                                   | Credits                                                                                               |
| Housing developer (later) | Flats for sale shown and furnished in 3D                                           | Licence per project                                                                                   |
| Consumer                  | Room planning with real local products                                             | Free                                                                                                  |

This matches an external precedent: Material Bank charges manufacturers a monthly listing fee plus a fee per sample sent
to a designer, and keeps the service free for designers (§7).

Main weakness: disintermediation. After a few projects, designer and vendor can move to WhatsApp. The defence is that
the **project itself** lives in Renoda: rooms, item list, revisions, approvals, quotes. Every Pro feature below serves
that.

## 3. Account model: plan ≠ profession

Decision proposed: **no new `Role`.** Keep three separate concepts.

| Concept              | Question                                          | Where                                                   |
| -------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| Role                 | What kind of tenant, what may it access?          | `Role` (`END_USER`, `VENDOR_USER`, `ADMIN`) — unchanged |
| Plan                 | What did the user pay for, which features are on? | `PlanDefinition` — add a Pro plan under `END_USER`      |
| Professional profile | Is this person a verified interior designer?      | **New**, optional, admin-reviewed                       |

Why not a new role: roles drive tenant isolation (`TenantGuard`, `TenantService.assertOwned`). A designer acts like an
end user (owns homes, designs, projects; sends inquiries). A new role touches every guard and query for no gain.

Why Pro ≠ professional: home owners, students, sales staff and estate agents may buy Pro too. Three things must only
follow verification, not payment:

1. the "professional inquiry" label and its higher vendor price;
2. professional (trade) prices shown by vendors;
3. any "interior architect" badge. Interior architecture is a regulated profession in Türkiye with its own chamber; the
   wording and the proof accepted (chamber registration number, diploma) must be checked with the chamber or a lawyer.
   Verification documents are personal data (KVKK): store the minimum and set a retention period.

Team accounts for design offices (several designers, one billing) are a later question. If needed, model an
"office" tenant like `vendor_profiles`, with its own role. Not in v1.

## 4. What exists today (base of Pro)

| Area                                                                                              | State  | Where                                                                           |
| ------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| LiDAR capture, multi-room homes, levels, stairs                                                   | Exists | `apps/api/src/{capture,homes}`, `packages/scene-schema/src/home.ts`             |
| Walls, openings, thickness, tray ceilings, ceiling steps, raised floors                           | Exists | `apps/web/src/editor/{designWalls,designOpenings}`, `scene-schema`              |
| Surface finishes, doors, windows, curtains as vendor products                                     | Exists | Catalogue v2                                                                    |
| Kitchen and modular systems with rate-card pricing                                                | Exists | `scene-schema/src/{configTemplates,rateCard,modular}.ts`                        |
| Placement validation and clearances                                                               | Exists | `packages/scene-engine`                                                         |
| Path-traced render in the browser, OIDN denoise, photometric lights, colour temperature, daylight | Exists | `apps/web/src/editor/render`, `scene-engine/src/{photometry,renderDaylight}.ts` |
| Home cost summary and CSV (per room, product, surface, vendor)                                    | Exists | `apps/web/src/rooms/homeDesignCostCsv.ts`                                       |
| DXF plan: ISO 13567 layers, wall hatch, doors/windows, room number/name/area, levels              | Exists | `scene-engine/src/{planDrawing,planDxf}.ts`                                     |
| Share links, copy invites                                                                         | Exists | `apps/api/src/sharing`                                                          |
| Inquiry with design attached, vendor inbox                                                        | Exists | `apps/api/src/messaging`                                                        |
| AI chat: design tools, visual search, `draft_inquiry`, `configure_modular`                        | Exists | `apps/api/src/ai/chat`                                                          |
| Plans, quotas, AI budgets                                                                         | Exists | `PlanDefinition`, `apps/api/src/entitlements`                                   |

## 5. Gaps and phased scope

### 5.1 Pro v1 — team; the client half

Exit criterion: **verified designers send professional inquiries that vendors pay for.** Measure inquiries per
designer and the share that vendors report as sales. Pro subscription revenue is not the success metric.

| #   | Feature                                                          | Notes                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Pro plan + verified professional profile                         | §3. Badge, admin review queue, KVKK minimum                                                                                                                                                                                                                                                          |
| 2   | Clients and projects                                             | A project links a client record, a home and its designs. Needs P3 home model alignment                                                                                                                                                                                                               |
| 3   | Furniture layout plan                                            | Add placed items (outline, number) and an item legend to `PlanDrawing`; today the DXF has no furniture                                                                                                                                                                                               |
| 4   | PDF sheet                                                        | Scale, title block, basic dimensions (room inner sizes), layout plan. `PlanDrawing` is renderer-neutral by design (comment in `planDrawing.ts`); it has no dimension entity yet                                                                                                                      |
| 5   | Client presentation link                                         | Renders + plan + item and cost list in one view; client approves or asks for changes per item                                                                                                                                                                                                        |
| 6   | Bulk quote request                                               | From a project's item list, one inquiry per vendor through existing messaging; "professional inquiry" label when the sender is verified                                                                                                                                                              |
| 7   | Saved cameras, two-point perspective, focal length, batch render | _verify_ what exists; no matches found for saved views or vertical correction                                                                                                                                                                                                                        |
| 8   | **Off-platform products**                                        | Designers can add a product that is not in Renoda (photo, dimensions, price, supplier, link) to a project. Without this, no designer can finish a whole home with local vendors only. Each off-platform product is also a **vendor acquisition lead** ("used in 30 projects — invite this supplier") |

Added after the end-to-end workflow check (numbers come from one counter; they are ids, not order):

| #   | Feature                | Notes                                                                                                                                                                                                                                          |
| --- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 24  | Concept and mood board | Design starts with a concept, not a layout. Board of catalogue products, finishes, palette, inspiration images and off-platform items (8). Items move to the project list and editor in one step. First section of the client presentation (5) |
| 25  | Sample requests        | Designer asks a vendor for a finish or fabric sample. New inquiry type through messaging; shipping stays off-platform. A second billable vendor event (Material Bank model, §7). Delivery address is personal data: shown to that vendor only  |

Out of v1 on purpose: plan import, sections/elevations, electrical plan, new AI agents. They follow in §5.2–5.4.

### 5.2 Pro v2 — owner (Ulaş); bridge to the execution half

Start after v1 has real designer users, and let them rank this list. Likely first: 9, 11 and 12.

| #   | Feature                                          | Notes                                                                                                                                                                                                                   |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9   | DXF import as underlay                           | Architect's plan as a reference layer. Use a parser with a permissive licence (the repo bans GPL/AGPL; check each candidate). DWG needs a paid ODA licence or a cloud conversion service: a cost decision for the owner |
| 10  | PDF / image plan underlay with scale calibration | Pick two points, enter the real distance, trace walls                                                                                                                                                                   |
| 11  | Ceiling plan sheet                               | Tray ceilings, steps and levels are already modelled; draw them as a sheet                                                                                                                                              |
| 12  | Lighting and electrical plan                     | Fixture, socket and switch symbols; switch-to-light links                                                                                                                                                               |
| 13  | Sections and elevations (wall unfoldings)        | Generate 2D drawings from the 3D model **into `PlanDrawing`**, so DXF and PDF output come for free                                                                                                                      |
| 14  | Millimetre input and output                      | `scene-schema` is frozen (additive only), so units stay metres. Round to mm at input and output, show mm in the UI, harden typed lengths and snaps                                                                      |
| 15  | Revision compare                                 | Design versions exist; add "what changed in v2" and a revision number on sheets                                                                                                                                         |
| 16  | Professional (trade) prices                      | Vendors show prices to verified professionals; a paid vendor feature. Legal and client-transparency check first                                                                                                         |
| 26  | Demolition / new-build plan                      | Diff the survey (LiDAR) version against the current design: walls and openings to remove, to build, unchanged. Own layers in `PlanDrawing`; shares the diff engine with 15                                              |

### 5.3 Render — after v1, by value

Target: "good enough to convince the client", not "the best render". Renoda's edge is that every item in the render
is real, local and priced. Today the browser path tracer has OIDN denoise, photometric lights, colour temperature,
daylight, auto exposure with ±2 EV, white balance, ACES tone mapping and firefly clamping, PNG export and a walk mode.
Camera controls are already item 7.

| #   | Feature                                  | Notes                                                                                                                                        |
| --- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 27  | IES light profiles                       | No IES support found. Vendors of lighting upload the maker's IES file; fallback to the current photometric default                           |
| 28  | Light scenarios (LightMix-style)         | Separate HDR contributions per light group; day and evening versions from one render session without tracing again                           |
| 29  | Render passes and basic post-processing  | Contrast, saturation, temperature, vignette in the app; object/material masks and light layers exported for Photoshop                        |
| 30  | Cloud final render, high resolution      | Scene as glTF → worker → Blender Cycles; queue, progress, credits; batch with saved cameras. Depends on Katalog v2 task 5 (Blender headless) |
| 31  | 360° panorama in the client presentation | _verify_: no equirectangular render found. Browser or cloud (30)                                                                             |
| 32  | Catalogue material quality for render    | Checks in the asset pipeline: PBR maps present, texture resolution, UV matches real size; quality score and verified-model badge for vendors |

### 5.4 AI agents — after v1 and v2, by value

Principles for every agent:

- Geometry, quantities and checks run in deterministic code; the model handles intent and orchestration.
- Agents call the same commands as the UI; no separate write path.
- Every change is a reviewable, undoable diff, applied only after the user accepts it.
- Each agent has an eval set (for example 50 real plans with expected output) before release.
- Cost goes through the existing AI budgets and credits.

| #   | Agent                                                                                                                                           | Base in repo                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| 17  | Checker: door swings, walkway widths, cabinet-door clearance, kitchen work triangle, socket heights; the model only explains and proposes fixes | Placement validation, clearances |
| 18  | Quotes and alternatives: runs bulk quotes, compares answers, "find a similar one under 30,000 TL"                                               | `draft_inquiry`, `visual_search` |
| 19  | Natural-language edits ("extend the worktop by 20 cm")                                                                                          | Chat design tools                |
| 20  | Camera and render director: good views per room, morning/evening light, batch render                                                            | Render pipeline                  |
| 21  | Plan digitizer: walls and openings from a PDF or photo plan; always user-confirmed                                                              | Needs 10 first                   |
| 22  | Layout suggestions: 2–3 options from a brief, only real catalogue items, checked by placement rules                                             | Placement validation             |
| 23  | Presentation assembler: renders, plan and item list into the client view                                                                        | Needs 5                          |

Wording: "AI-assisted suggestions", never "interior-architect design" (01 §3.4).

### 5.5 Outside the app, on purpose

With Pro, a designer runs the client half in Renoda and the rest in other tools:

| Work                                                    | Tool                                                  |
| ------------------------------------------------------- | ----------------------------------------------------- |
| Construction documents, fabrication details             | AutoCAD, from Renoda's DXF                            |
| BIM coordination (large projects only)                  | Revit / Archicad                                      |
| Free-form custom furniture                              | Rhino, SketchUp                                       |
| Top-end visualisation when needed, final photo retouch  | Corona / D5, Photoshop                                |
| Labour, workmanship and fabrication costs; progress pay | Spreadsheet or quoting software                       |
| Site management, contracts, invoicing                   | Other tools                                           |
| Critical site measurements                              | Laser meter (LiDAR is centimetre-level, not mm-level) |

## 6. Team decisions before code

1. Account model in §3 (no new role; Pro plan; separate professional profile).
2. Project ↔ home ↔ design relation, aligned with the P3 home model.
3. Verification method, accepted documents, KVKK retention.
4. Order: 01 §6 says "at least one vendor willing to pay" first. Pro v1 should feed that pilot, not replace it.
5. Professional-inquiry pricing for vendors (to be set after interviews, 01 §7).

## 7. Market check (web sources, 2026-12-03)

No direct Turkish equivalent (local multi-vendor 3D catalogue + LiDAR capture + designer Pro tools + vendor-paid
designer leads) was found in a short search. That is not proof that none exists.

| Player                                                                               | What it shows for Renoda                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Houzz Pro](https://pro.houzz.com/for-pros/selections)                               | Closest functional competitor abroad: product clipper from any supplier site, per-item client comments and one-click approval, procurement tracker, LiDAR room scanner and 3D floor planner. Lesson: designers adopt for workflow, and they source from **any** supplier → feature 8 |
| [Material Bank](https://en.wikipedia.org/wiki/Material_Bank)                         | Validates the payer side: free for designers; manufacturers pay a monthly fee plus a fee per sample sent. Raised $325M, valued above $1.9B (May 2022)                                                                                                                                |
| Coohom, Foyr Neo, Planner 5D                                                         | All-in-one design and render tools with large generic libraries, no local vendor network. Planner 5D is available in Turkish and consumer-led                                                                                                                                        |
| [IKEA Kreativ](https://www.ikea.com/us/en/home-design/blog/scan-a-space)             | LiDAR scan + design + cart, but one brand. Shows the consumer flow is table stakes                                                                                                                                                                                                   |
| [Modsy](https://businessofhome.com/articles/modsy-abruptly-shuts-down) (closed 2022) | Consumer e-design with shoppable 3D; raised $72.7M, shut down mid-2022 and was pivoting to a designer SaaS ("Modsy Pro") too late. Laurel & Wolf and Homepolish closed in 2019. Lesson: consumer-led design services burn money; designer- and vendor-led models are steadier        |

## 8. Risks

| Risk                                  | Note                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Supply, not code                      | Value depends on vendor density per category in one city and on accurate 3D models. Vendor sales is the hardest work |
| Disintermediation                     | §2. Charge for on-platform events; keep the project on the platform                                                  |
| Designers leave for AutoCAD too early | Keep the DXF bridge good; do not chase construction documents in v1                                                  |
| Regulated titles, KVKK                | §3                                                                                                                   |
| Scope                                 | Five people. v2 and agents wait for v1 users                                                                         |
| Company, IP, e-commerce law           | 01 §8 still applies                                                                                                  |
