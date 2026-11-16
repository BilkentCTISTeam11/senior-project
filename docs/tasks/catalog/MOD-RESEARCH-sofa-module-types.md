# Modular sofa module types — market vs. Renoda (2026-11-11)

Asked by the owner (Ulaş, via Dilara): "farklı koltuk çeşitlerini de araştır", with an example photo: a curved sofa whose
two seat modules are joined by a **low table module with a wooden top in the middle of the run**.

## 1. Module types on the market
Sources: retailer and guide pages listed in §5. Common components of a modular sectional:

| Type | What it is | Where it sits |
|---|---|---|
| Armless seat (chair / loveseat / sofa widths) | the basic block | anywhere in a run |
| Left / right arm seat | handed seat with one arm | end of a run |
| Separate arm piece | an arm only, clipped onto any seat end | end of a run |
| Square corner | 90° turn | joint of two runs |
| Wedge / rounded corner | curved turn, usually > 90° | joint of two runs |
| Arc / curved segment | a seat on a curve (e.g. 22.5° or 45° per piece) | in a curved run |
| Chaise | long seat for lounging | end (or middle if open both sides) |
| Bumper / cuddler | chaise-like end with a curved arm | end only |
| **Console / block table / storage box** | non-seat block, table top, storage, sometimes USB | **between two seats** (most common) or at an end |
| Ottoman / footrest | free block, footrest, extra seat or coffee table | in front, not joined |
| Corner armchair | a single corner seat (club systems) | corner or end |

Typical systems ship 6–9 component types (one retailer: left arm, right arm, armless, corner, arc, wedge, ottoman, block
table, storage box).

## 2. What our live catalogue has (renoda.app public API, read 2026-11-11)
- **Bagley (Stone & Beam):** arm seats L/R (loveseat, sofa), armless chair/loveseat/sofa, corner, wedge, chaise, corner
  sofas. ACTIVE on the test env; MOD-5 brings it live.
- **Elvas (Alkove), 10 modules:** seat 93, narrow seat 70, chaise (two shapes), corner, grand footrest 93×93×33, two
  "high footrest" 40×93×47 (narrow and low — the same proportion as the owner's table module; to be confirmed by a model
  render). Six of the ten sit in `kanepe` and need moving to `moduler-kanepe` (MOD-7 §6a).
- **City Club, 4 modules (category `koltuk`):** corner armchair, left-arm and right-arm armchairs (turquoise, black),
  68×68 cm. A small club-armchair system; no armless piece found.
- **Everything else in `moduler-kanepe` (≈ 85):** complete sectionals (Andover, Edgewest, Emerly, Hoffman, Carrigan…), not
  modules; they stay single products.

## 3. Mapping to our engine (`ModularModuleType`)
| Market type | Today | Gap |
|---|---|---|
| Armless seat, arm seats, square corner, chaise | ARMLESS, ARM_LEFT/RIGHT, CORNER, CHAISE | none |
| Separate arm piece | ARM_LEFT/RIGHT with a narrow footprint | none (labels only) |
| Wedge (90° visual) | CORNER (Bagley "Pah köşe") | none |
| Bumper | CHAISE with one connector (admin profile) | none to check: admin connector profile per module |
| Corner armchair (City Club) | CORNER | none |
| Ottoman / footrest | OTTOMAN + `free` in schema, not in the engine | **MOD-7 7b** |
| **Console / table between seats** | could be faked as ARMLESS | **new type `CONSOLE`**: joined (LEFT/RIGHT), not a seat, allowed mid-run and at ends; own label/icon; excluded from any future seat count |
| Arc / curved segment, wedge > 90° | not possible: connectors and joins are 90°-based | **bigger change** (angled connectors, layout and clamp on non-orthogonal chains) — later |

## 4. Recommendation
1. Add **`CONSOLE`** as a small part of MOD-7 (7c): schema enum + `defaultConnectors` (LEFT/RIGHT, like ARMLESS) + admin
   type list + labels; no layout change. It covers the owner's photo and likely the Elvas 40×93 pieces.
2. Finish **7b** (free ottoman) as planned.
3. **City Club** as a third small series after Elvas (corner + arm armchairs); needs only data, plus a check whether an
   armless piece exists.
4. **Arc / curved runs** later, as their own spec, if a vendor series needs it (none in the catalogue today).
5. **MOD-8** catalogue series card + colour selector (owner request) after 7b.

## 5. Sources
- [Living Spaces — modular sectionals](https://www.livingspaces.com/departments/furniture/living-room/sofas-and-sectionals/sectional-sofas?design_type=Modular)
- [Raymour & Flanigan — The Modulars](https://raymourflanigan.com/custom-categories/the-modulars)
- [Sundays — What is a modular sofa](https://www.sundays-company.com/blogs/sundays-guide/what-is-a-modular-sofa)
- [1stDibs — What is a modular sofa](https://www.1stdibs.com/blogs/the-study/what-is-a-modular-sofa/)
- [Family Leisure — Build your own sectional](https://www.familyleisure.com/Blog/Build-Your-Own-Sectional/)
- [Living Spaces — Kendall curved modular sectional with wood tray storage console](https://www.livingspaces.com/pdp-kendall-159-inch-beige-wicker-cloud-like-6-piece-curved-l-shaped-modular-sectional-with-wood-tray-storage-console-351501)
- [Rooms To Go — ModularOne with media console](https://www.roomstogo.com/furniture/product/beige-3-pc-modularone-with-media-console/1164137P)
- [Koçtaş — Frida modüler köşe modül](https://www.koctas.com.tr/s-home-design-concept-frida-moduler-kose-modul-sol-modul/p/5001571848)
- [Koçtaş — Angelo orta modül](https://www.koctas.com.tr/erduran-mobilya-angelo-orta-modul-moduler-koltuk-keten-kumas-gri/p/5000789544)
