# Renoda — market and revenue strategy (draft)

Status: **draft, 2026-11-03**. Written at the owner's (Ulaş) request as input for a team decision. Nothing here is
agreed by the team or the advisor yet, and nothing here changes the SRS or the Initial Plan.

Context:

- [Business Model Canvas V1](../deliverables/Team11_Business_Model_Canvas_V1.pdf) (2026-10-05).
- [P3 multi-room / multi-storey draft](../tasks/mobile/P3-multi-room-draft.md).
- [M9 faithful look plan](../tasks/mobile/M9-00-plan.md).
- [Catalogue v2 plan](../tasks/catalog/CV2-00-catalog-plan.md).

## 1. The goal as stated by the owner

The team wants to grow the market and the sales channels so that:

- the app reaches the quality **architects** would use;
- the app reaches the quality **interior architects** would use;
- the furniture looks close to reality.

The features named for this:

- from building to room (a whole home or building, not one room);
- custom (made-to-measure) furniture;
- many more room-design options than competitors;
- AI-made, high-quality interior designs.

More than three furniture vendors are ready to join. The aim is to attract customers, hold furniture products, and also
take a role in architecture and interior architecture work.

## 2. Where the repository stands today (checked on `main` f0fbe09)

| Area                                                               | State                                              | Evidence                                           |
| ------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------- |
| Multi-vendor catalogue, vendor portal, plans and quotas            | Implemented                                        | `apps/api/src/{catalog,vendor,plans,entitlements}` |
| One-room editor: walls, openings, surfaces, lighting, cost summary | Implemented                                        | `apps/web/src/editor`, `packages/scene-engine`     |
| Inquiry messaging with the design attached; design sharing         | Implemented                                        | `apps/api/src/{messaging,sharing}`                 |
| Several rooms, levels, a whole home                                | **Draft only**; ten team decisions open            | `P3-multi-room-draft.md`                           |
| Realistic captured items and room surfaces                         | **Plan only**; legal (KVKK) and GPU decisions open | `M9-00-plan.md`                                    |
| Made-to-measure (parametric) furniture                             | **No spec found**                                  | `docs/` search                                     |
| CAD/BIM exchange (DWG, DXF, IFC)                                   | **None**                                           | no matches in `apps/`, `packages/`                 |
| Dimensioned drawings or PDF sheets for clients or workshops        | **None**                                           | no matches in `apps/`, `packages/`                 |
| Architects / interior architects as a customer segment             | **Absent** from the Business Model Canvas          | BMC V1                                             |
| Prices for any plan                                                | **Not set** ("to be decided")                      | BMC V1                                             |

The ~7,500 Amazon Berkeley Objects products (CC BY) imported in Catalogue v2 are demo content. They are not stock that a
Renoda vendor sells and must not be presented as "our products".

## 3. Assessment per target

### 3.1 Architects: do not target them as users

- Architects work in Revit, Archicad, AutoCAD, SketchUp and Rhino. Their needs:
  - millimetre precision;
  - layers;
  - sections and elevations;
  - dimensioned sheets;
  - DWG/IFC exchange;
  - permit (ruhsat) work.
- None of this exists in Renoda, and building it is a multi-year effort.
- RoomPlan/LiDAR capture is accurate to centimetres, not millimetres.
- **Recommendation:** treat architects as a **channel**, not as users.
  - The architect, or a developer, supplies the plan of a flat or building.
  - Renoda turns it into rooms.
  - Their client furnishes those rooms with real vendor products.
  - This is where "from building to room" creates the most value.

### 3.2 Interior architects and designers: realistic, and the strongest wedge

- Their daily problems:
  - presenting to a client with real, local, purchasable products;
  - producing a cost and quantity list;
  - measuring the space.
- Renoda already has the base of all three: the multi-vendor catalogue, the cost summary and LiDAR capture.
- Missing for a paid "Pro" use:
  1. Several rooms per project (P3 decisions).
  2. Project sharing with the client. Design sharing exists; a project or client view does not.
  3. A quantity and cost list export (PDF and spreadsheet).
  4. A dimensioned floor-plan export.
  5. Render quality good enough for a client presentation.

### 3.3 Made-to-measure furniture: the largest revenue opportunity, if started narrow

- Made-to-measure furniture is a large market in Türkiye:
  - kitchen cabinets, wardrobes and TV units;
  - workshop clusters such as Siteler (Ankara), İnegöl and Kayseri.
- A workshop needs a **parametric configurator**:
  - width, height, depth, modules and materials chosen by the user;
  - the price computed from the workshop's own rules (per module, per m², per material);
  - a dimensioned drawing and cutting list sent to the workshop.
- **Recommendation:** start with **one category with one workshop**, for example wardrobes. "Everything is
  customisable" will not be finished.

### 3.4 "AI-made interior-architect designs": wording and quality risk

- **Quality:** LLM layouts are plausible but inconsistent. The Initial Plan already names AI output quality as the
  biggest risk. Every suggestion stays limited to real catalogue products and is checked by the placement rules.
- **Wording:** architecture and interior architecture are regulated professions with their own chambers in Türkiye.
  - Use "AI-assisted layout suggestions", not "interior-architect design".
  - The exact legal limits must be checked with the chambers or a lawyer; this note is not legal advice.
- **Taking a role in architecture / interior-architecture work** needs licensed partners. A booking or matching
  service ("hire an interior architect on Renoda") is a cleaner revenue source than a furniture commission, because
  the service is bought on the platform.

### 3.5 Realistic furniture: a liability question as much as a quality one

- Image-to-3D output (SAM 3D) and on-device captures drift in dimensions, colour and fabric. This is not sales-grade
  for every product.
- When a customer says "it looked different in the app", Renoda is the party they blame.
- Needed:
  - **verified dimensions** on every listed product;
  - a visible "representative model" note on generated models;
  - a premium tier for vendors who supply exact, verified models.

### 3.6 Three vendors are a pilot, not a market

- A consumer does not install an app for three stores' catalogues.
- The marketplace needs dozens of vendors per category in **one city** before consumer marketing makes sense.
- Until then the three vendors are the pilot that proves inquiries turn into sales.
- The Açık Katalog (ABO) products that fill the catalogue meanwhile are display-only (CC BY 4.0, by catalogue rule). They may
  appear in marketing pictures with a credit (owner decision, 2026-12-24), but never as something to buy and never with their estimated
  prices: see [`docs/legal/abo-display-only.md`](../legal/abo-display-only.md), section 5.

## 4. Proposed positioning

**"The 3D platform where interior designers and furniture makers sell to their clients."**

Not "an architecture app". Consumers stay free; they are the demand that the paying sides want to reach.

## 5. Who pays, and for what

| Payer                         | Value                                                                             | Proposed model                                                     |
| ----------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Furniture vendor              | Showroom, 3D models, qualified inquiries with the room attached                   | Monthly subscription and/or pay-per-inquiry                        |
| Made-to-measure workshop      | Configurator; drawing and cutting list sent to the workshop                       | Higher subscription plus a set-up fee for entering its price rules |
| Interior designer / architect | Projects with several rooms, client presentation, quantity and cost list, sharing | "Pro" subscription                                                 |
| Developer (housing project)   | Flats on sale shown in 3D; buyers furnish them; vendors sell to them              | Licence per project                                                |
| Consumer                      | Room planning with real local products                                            | Free; a premium plan is extra revenue, not the core                |
| Licensed partner designers    | Clients booked through Renoda                                                     | Commission on the booked service                                   |

The developer line is the strongest new idea:

- Türkiye has a steady flow of new housing projects, and their sales offices have marketing budgets.
- "From building to room" sells directly to this customer.

Prices are left open on purpose. They come from the interviews in §7, not from guesses.

### 5.1 Reference prices (unverified, third-party sources)

These figures come from aggregator sites, are partly contradictory, and only show the order of magnitude:

| Item                                  | Reported price                                                                                                                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planner 5D (consumer)                 | about $5–20 per month, sources disagree; a free tier exists ([vendor support page](https://support.planner5d.com/en/articles/15128965-planner-5d-subscription-types), [aggregator](https://zoftwarehub.com/products/planner-5d/pricing)) |
| Roomle (B2B configurator)             | about €99–140 per month, estimated ([GetApp](https://www.getapp.com.au/compare/126475/2064601/roomle/vs/cylindo))                                                                                                                        |
| Threekit (enterprise)                 | about $30k–100k+ per year, estimated                                                                                                                                                                                                     |
| One 3D product model made by a studio | about €500–5,000, estimated                                                                                                                                                                                                              |

The last two figures come from the same [pricing guide](https://www-vsl-dev.pages.dev/3d-product-configurator-cost).

The last row is the vendor pain Renoda answers: small stores cannot pay studio prices for every product.

### 5.2 Architecture fees in Türkiye (context only)

The Chamber of Architects' minimum fees are computed from a few inputs:

- the ministry's yearly approximate unit building cost (for 2026, Resmî Gazete 3 February 2026);
- the floor area;
- a service ratio;
- a regional coefficient.

Renoda does not sell architecture services, so this matters only when pricing a partner-designer marketplace.

## 6. Proposed phases

| Phase | When                          | Work                                                                                                                            | Exit criterion                              |
| ----- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 0     | Now → graduation              | Finish the core. Pilot with the ready vendors. Measure inquiries → sales.                                                       | At least one vendor willing to pay          |
| 1     | Now → graduation, in parallel | Configurator pilot: **one category, one workshop**                                                                              | The workshop accepts real orders through it |
| 2     | After P3 decisions            | Interior-designer Pro: several rooms per project, client project view, PDF/spreadsheet quantity and cost list, dimensioned plan | Paying designers                            |
| 3     | Later                         | Plan import (DWG/DXF/IFC or PDF → rooms) for architects and developers; developer project licence                               | First developer pilot                       |

Phase 3 depends on P3 (data model for homes and levels). Do not start it before P3 decision 1 is made.

## 7. Validation before more code

Interview, in person where possible:

- 5 interior architects or designers;
- 5 furniture vendors or made-to-measure workshops (Ankara Siteler is close to campus);
- 1–2 housing developers or their sales offices.

Ask each one:

1. How do you do this today, and what does it cost you in time and money?
2. Which of the features above would you use in the next month?
3. What would you pay per month for it? A concrete number, not "maybe".

A feature that no one puts a number on waits.

## 8. Risks

| Risk                       | Note                                                                                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Focus                      | An architect tool, a designer tool, a marketplace, a configurator and AI design at once is too much for five people. Choose one wedge (proposal: interior designers + vendors). |
| Disintermediation          | With no checkout, users and vendors can move to WhatsApp. Charge for what happens on the platform (subscription, inquiries, configurator, bookings), not for the sale.          |
| Chicken and egg            | No vendors, no users; no users, no vendors. Concentrate on one city and a few categories.                                                                                       |
| Model accuracy             | Wrong dimensions or colours cause disputes. Verify dimensions; label generated models.                                                                                          |
| AI cost                    | AI calls cost money per user. Quotas per plan and a monthly cap (already in the BMC).                                                                                           |
| Regulated titles           | No "interior architect" or "architect" claims for app output; licensed partners for services.                                                                                   |
| KVKK                       | Room scans and images are personal data. M9 already requires legal review.                                                                                                      |
| Ownership and team         | Five authors, university project. Agree in writing who owns the code and how the team continues before any company is set up; check Bilkent's policy on project IP.             |
| Company and e-commerce law | Charging money needs a company. As an intermediary platform, e-commerce law (Law 6563, ETBİS registration) may apply. Check with an accountant or lawyer.                       |

## 9. Decisions for the team

1. Positioning: interior designers + vendors as the first wedge (proposed), or another choice.
2. Architects as a channel (plan import), not as direct users (proposed).
3. The configurator pilot category and workshop.
4. The interview owners and the date by which the interviews are done.
5. P3 decision 1 (home / levels data model), because phases 2 and 3 depend on it.
6. When prices are set, and by whom, after the interviews.
