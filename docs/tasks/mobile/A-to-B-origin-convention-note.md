# A → B note: origin convention of A-04-normalised assets (2026-10-25)

For the catalog-v2 orchestrator (B track, `renoda:catalog`). This is information only; the root does not
edit B's worktree.

## What changed on the A side

The A-04 cohort run (`~/catalog-assets/a04-20261024/pilot-v4`, results in `A-04-cohort-v4-results.md`)
normalised **all 253 admitted assets** to one origin rule, `editor_bbox_bottom_center`:
- the XZ centre of the bounding box is at 0;
- min Y is 0;
- the front is local +Z;
- floor, wall and ceiling items all use this rule.

This is the convention the **editor actually applies**, verified by the independent A-04 placement audit
(`A-04-placement-audit.md`):
- `PlacedItemMesh` clones the GLB without correcting the origin;
- WALL items are offset by depth/2 inward;
- CEILING item bottom = ceiling − model height;
- FLOOR and SURFACE use bottom-zero geometry.

A cohort math check with the editor's own `buildPlacedItem` + `validateScene` passed 253/253: floor
contact, wall back-plane and ceiling reach.

## Conflict with CV2-05a (architect clarification M3)

M3 expects the source origins that existed before A-04:
- ABO wall items centred on the back face;
- fixture/SAM wall items with the back face at 0 and the bottom at 0.

After A-04 these no longer hold. Every admitted asset is bottom-centre, and B's gate would block or
mis-place them if it used the old per-source rules.

**Proposed resolution (B's decision):** for records whose primary comes from the A-04 manifest, set the
origin rule to `editor_bbox_bottom_center` for every mount, checked from bounds with the same epsilon,
and keep M3's old rules only for raw, non-normalised inputs. The A final manifest will state
`origin_policy: editor_bbox_bottom_center` and link each A-04 receipt.

Openings (doors/windows) and the built-in oven/hobs are **not** normalised. They are quarantined on the
A side, and their procedural-frame rule stays as M3 describes.

## Still to come from A

- **A-06:** final A-01 on the staged outputs; the primary is preserved, a new 25k/1024 mobile derivative
  is built from the normalised primary, and the old pre-A-04 mobiles must not be used.
- **A-03:** new evidence against the final primary hashes.
- **Gated final manifest:** accepted, rejected and curated records with licence/credit and receipt links.
- **Rejected by the owner:** `toaster-2-slot`, `fan-pedestal`, `sink-kitchen-steel`.
- **Fixed:** AC and fan brand marks (A-05); fridge-combi texture remnant (A-05b).
