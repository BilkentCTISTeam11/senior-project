"""CV2-24 step 4j: the SIZE-family e2e fixture for the editor window (pure Python, no bpy; spec CV2-24 rev 15 4.2a.4 / 4.2b.7).

Writes `apps/web/e2e/fixtures/bedding-family.sql`, a sibling of `family-variants.sql`: five synthetic SIZE families of bedding products with the version-4 drape columns, so the three skipped
placeholders of `apps/web/e2e/bedding-fit.spec.ts` (180 duvet -> 160 member, 2'li pillow stays 2'li, bed replace 160 -> 120) and the sheet / throw flows can run.

    python3 bedding_family_fixture.py --params params-24b2.json --out apps/web/e2e/fixtures/bedding-family.sql      # (--check compares the committed file)

* Families (one colourway each, all `axis = SIZE`): `e2e-bedfam-duvet` (6 frozen-duvet widths, drape version 4 + folded model), `e2e-bedfam-bedspread` (6 frozen-bedspread widths, drape
  version 4 + folded model, step 4m-b), `e2e-bedfam-sheet` (6 fitted-sheet widths, drape version 4,
  side = foot = 0, no fold), `e2e-bedfam-throw` (battaniye, 2 sizes, flat) and `e2e-bedfam-pillow` (yastik, 1 adet / 2'li, flat).
* Every number comes from `drape-v1.json` (measured bounds, drape, reference mattress, fold dims) and the generator's footprints; nothing is typed here. Prices, file sizes and GLB URLs are
  PLACEHOLDERS (the URLs point at `http://localhost:5274/cv224-assets/<assetId>.glb`, which a Playwright spec answers or aborts, like `recess-ceiling.sql`).
* The product, its listing size and its asset bounds are the outer bbox (spec 4.2a.4); the drape columns satisfy every CHECK of migration 20261114120000.
* Safety: the file REFUSES any database whose name does not end in `_e2e` (the guard of `family-variants.sql`), refuses to run when a bedding leaf is missing or when the soft-host rule of
  `yatak` / `cocuk-karyolasi` does not list every bedding guest (those come from the migrations: it never writes rules or categories), and removes only its own rows (`e2e-bedfam-%`).
  Run it AFTER `prisma migrate deploy` and the production bootstrap (it needs the `vendor_free` plan), e.g. on `keyif_catalog_e2e`.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_bedding as GB  # noqa: E402

PREFIX = "e2e-bedfam"
FIXTURE_REL = os.path.join("apps", "web", "e2e", "fixtures", "bedding-family.sql")
GUESTS = ("yastik", "yorgan-nevresim", "yatak-ortusu", "carsaf", "battaniye")  # every guest the two bed hosts must list (carsaf from migration 20261119120000)
HOSTS = ("yatak", "cocuk-karyolasi")
GLB_BASE = "http://localhost:5274/cv224-assets"
VENDOR_ID = f"{PREFIX}-vendor"
VENDOR_USER_ID = f"{PREFIX}-vendor-user"
# family: (leaf, colourway). Placeholder prices (TRY, whole liras, owner sets the real ones, spec section 6).
FAMILIES = (("duvet", "yorgan-nevresim", "ranforce-gri"), ("bedspread", "yatak-ortusu", "pike-beyaz"), ("sheet", "carsaf", "ranforce-gri"), ("throw", "battaniye", "orgu-krem"), ("pillow", "yastik", "ranforce-gri"))
PRICES = {"yorgan-nevresim": {"90": 1500, "100": 1650, "120": 1900, "140": 2250, "160": 2600, "180": 3000},
          "yatak-ortusu": {"90": 1100, "100": 1250, "120": 1500, "140": 1800, "160": 2100, "180": 2400}, "battaniye": {"kucuk": 450, "buyuk": 750}, "yastik": {"1adet": 300, "2li": 550}}
PLACEHOLDER_BYTES_PER_TRIANGLE = 52  # file_size placeholder (> 0)


def q(text):
    return "'" + str(text).replace("'", "''") + "'"


def num(v):
    return repr(round(float(v), 6)).rstrip("0").rstrip(".") if isinstance(v, float) else str(v)


def rows(inputs, bed_params):
    """The product / asset / family-member rows, in family then ascending size order. Pure; every drape and bounds number from `drape-v1.json`."""
    p, sizes, drape = inputs["base"]["params"], inputs["base"]["sizes"], inputs["base"]["drape"]
    sheet = inputs["sheet"]
    sheet_asset_ids = {a["assetId"] for a in sheet["assets"]}
    out = []
    for fam_key, leaf, cid in FAMILIES:
        fam = GB.family_members(p, p["assets"], leaf, cid, sizes, drape if leaf in GB.V4_LEAVES else None)
        for order, m in enumerate(fam):
            aid = m["assetId"]
            asset = next(a for a in (sheet["assets"] if aid in sheet_asset_ids else p["assets"]) if a["assetId"] == aid)
            row = {"family": f"{PREFIX}-{fam_key}", "leaf": leaf, "assetId": aid, "member": m["member"], "sort": order, "default": order == len(fam) - 1 if fam_key in ("throw", "pillow") else m["member"] == "160",
                   "w": m["w"], "d": m["l"], "h": m["outerH"] if "outerH" in m else None, "drape": None, "fold": None}
            if leaf in GB.V4_LEAVES:
                e = drape["assets"][aid]
                row.update({"drape": dict(e["drape"], version=drape["version"], refW=e["ref"]["w"], refL=e["ref"]["l"]), "h": e["outer"]["h"]})
                if leaf in GB.FOLDED_V4_LEAVES:
                    fd = GB.FD.load_frozen(m["member"], leaf=leaf)
                    row["triangles"] = fd["mesh"]["counts"]["tris"]
                    f = e["fold"]
                    row["fold"] = {"w": f["w"], "d": f["l"], "h": f["h"], "triangles": GB.fold_triangles(p, asset, sizes)}
                    row["label"] = f"{e['realSize']['w'] * 100:.0f}×{e['realSize']['l'] * 100:.0f} ({m['member']} yatak)"
                    row["name"] = GB.title_tr(p, asset, sizes)
                    row["price"] = PRICES[leaf][m["member"]]
                else:
                    model = GB.sheet_model(inputs, bed_params, m["member"])
                    row["triangles"] = GB.FS.triangle_count(model["mesh"]["faces"])
                    row["label"] = f"{m['member']} yatak için"
                    row["name"] = GB.FS.title_tr(sheet, p, asset)
                    row["price"] = GB.FS.placeholder_prices(sheet)[aid]
            else:
                fp = GB.footprint(p, asset, sizes)
                row.update({"w": fp["w"], "d": fp["l"], "h": fp["h"], "triangles": GB.asset_triangles(p, asset, sizes), "name": GB.title_tr(p, asset, sizes), "price": PRICES[leaf][m["member"]]})
                row["label"] = GB.asset_view(p, asset)[0]["members"][m["member"]]["titleTr"] if leaf == "battaniye" else ("1 adet" if m["member"] == "1adet" else "2'li")
            row["name"] = "E2E " + row["name"]
            assert len(row["label"]) <= 40 and row["label"] == row["label"].strip(), row["label"]
            out.append(row)
    for fam_key in ("duvet", "bedspread"):
        if len({r["label"] for r in out if r["family"] == f"{PREFIX}-{fam_key}"}) != 6:
            raise GB.ContractError(f"{fam_key} family labels must be unique")
    return out


def sql_text(inputs, bed_params):
    rs = rows(inputs, bed_params)
    drape_version = inputs["base"]["drape"]["version"]
    guests = ", ".join(q(g) for g in GUESTS)
    products = []
    assets = []
    members = []
    for r in rs:
        pid = f"{PREFIX}-{r['assetId']}"
        products.append(f"    ({q(pid)}, {q(r['leaf'])}, {q(r['name'])}, {q(pid)}, {r['price']}, {num(r['w'])}, {num(r['d'])}, {num(r['h'])})")
        d, f = r["drape"], r["fold"]
        cols = [num(d["version"]), num(d["side"]), num(d["foot"]), num(d["down"]), num(d["refW"]), num(d["refL"])] if d else ["NULL"] * 6
        fcols = ([q(f"{GLB_BASE}/{r['assetId']}.fold.glb"), q(f"{GLB_BASE}/{r['assetId']}.fold.mobile.glb"), num(f["w"]), num(f["d"]), num(f["h"]), str(f["triangles"]), str(f["triangles"] * PLACEHOLDER_BYTES_PER_TRIANGLE)]
                 if f else ["NULL"] * 7)
        assets.append(f"    ({q(pid + '-asset')}, {q(pid)}, {q(GLB_BASE + '/' + r['assetId'] + '.glb')}, {r['triangles']}, {r['triangles'] * PLACEHOLDER_BYTES_PER_TRIANGLE}, {num(r['w'])}, {num(r['d'])}, {num(r['h'])}, "
                      + ", ".join(cols + fcols) + ")")
        members.append(f"    ({q(pid)}, {q(r['family'])}, {q(r['label'])}, {'true' if r['default'] else 'false'}, {r['sort']})")
    families = sorted({r["family"] for r in rs})
    return f"""-- GENERATED by tools/catalog-cv216/blender/bedding_family_fixture.py from drape-v1.json (version {drape_version}) and params-24b2.json. Do not edit; test_bedding_family_fixture.py compares the bytes.
-- CV2-24 step 4j / 4m-b e2e fixture: five synthetic SIZE families of bedding products (spec CV2-24 rev 15 4.2a.4, 4.2b.7), for the editor window's bedding-fit.spec.ts placeholders.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/e2e/fixtures/bedding-family.sql
--
-- Only ever run it on a scratch / e2e database, AFTER `prisma migrate deploy` and the production bootstrap (`vendor_free` plan). Idempotent: it removes its own rows (`{PREFIX}-%`) first.
--
--   {PREFIX}-duvet   yorgan-nevresim, ranforce-gri: the 6 frozen-duvet widths, drape version {drape_version} (measured side / foot / down), folded model, default = the 160 member
--   {PREFIX}-bedspread yatak-ortusu, pike-beyaz: the 6 frozen-bedspread widths, drape version {drape_version} (measured), folded model, default = the 160 member
--   {PREFIX}-sheet   carsaf, ranforce-gri: the 6 fitted-sheet widths, drape version {drape_version}, side = foot = 0, down = bounds height - 0.007, no folded model
--   {PREFIX}-throw   battaniye, orgu-krem: 2 flat sizes (kucuk, buyuk)
--   {PREFIX}-pillow  yastik, ranforce-gri: 1 adet and 2'li (flat)
--
-- Product size = the outer bbox; the asset bounds repeat it; the drape numbers are the measured ones of drape-v1.json. PLACEHOLDERS: prices, file sizes and the GLB URLs
-- ({GLB_BASE}/<assetId>.glb, answered or aborted by the Playwright spec like recess-ceiling.sql). The soft-host rules and the categories come from the migrations (this file
-- never writes them): the carsaf category stays HIDDEN, exactly as migrated.
-- Refuse anything but a scratch e2e database (CI never runs this file; a dev or live database must never see it).
DO $$
BEGIN
  IF current_database() !~ '_e2e$' THEN
    RAISE EXCEPTION 'bedding-family.sql refuses to run on database "%": its name must end in _e2e', current_database();
  END IF;
END $$;

BEGIN;

DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(g, ', ') INTO missing FROM unnest(ARRAY[{guests}]) AS g WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = g);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'bedding-family.sql: category leaf(s) missing: % (migrate to head first)', missing;
  END IF;
  SELECT string_agg(h.slug, ', ') INTO missing FROM categories h
    LEFT JOIN category_placement_rules r ON r.category_id = h.id
   WHERE h.slug = ANY(ARRAY[{", ".join(q(h) for h in HOSTS)}]) AND NOT (coalesce(r.soft_host_guests, '{{}}'::text[]) @> ARRAY[{guests}]);
  IF missing IS NOT NULL OR (SELECT count(*) FROM categories WHERE slug = ANY(ARRAY[{", ".join(q(h) for h in HOSTS)}])) <> {len(HOSTS)} THEN
    RAISE EXCEPTION 'bedding-family.sql: the soft-host rule of % does not list every bedding guest (migrate to head: soft-host v2 and carsaf)', coalesce(missing, 'a bed host');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plan_definitions WHERE code = 'vendor_free') THEN
    RAISE EXCEPTION 'bedding-family.sql: plan vendor_free missing (run the production bootstrap first)';
  END IF;
END $$;

DELETE FROM product_family_members WHERE product_id IN (SELECT id FROM products WHERE slug LIKE '{PREFIX}-%');
DELETE FROM product_families WHERE id LIKE '{PREFIX}-%';
DELETE FROM assets_3d WHERE product_id IN (SELECT id FROM products WHERE slug LIKE '{PREFIX}-%');
DELETE FROM products WHERE slug LIKE '{PREFIX}-%';
DELETE FROM vendor_profiles WHERE id = {q(VENDOR_ID)};
DELETE FROM users WHERE id = {q(VENDOR_USER_ID)};

INSERT INTO users (id, email, password_hash, role, name, email_verified, updated_at)
VALUES ({q(VENDOR_USER_ID)}, '{PREFIX}-vendor@test.local', 'x', 'VENDOR_USER', 'E2E Yatak Tekstili (test)', true, now());
INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at)
SELECT {q(VENDOR_ID)}, {q(VENDOR_USER_ID)}, 'E2E Yatak Tekstili Test', '{PREFIX}-vendor', '4444444444', id, 'APPROVED', now()
  FROM plan_definitions WHERE code = 'vendor_free';

-- (product id = slug, leaf, name, slug, price, width, depth, height): kind OBJECT, anchor SURFACE, fixture NONE, ACTIVE
INSERT INTO products (id, vendor_id, category_id, name, slug, description, price, currency, width, depth, height, kind, anchor_type, fixture_type, status, updated_at)
SELECT t.id, {q(VENDOR_ID)}, c.id, t.name, t.slug, 'E2E bedding family fixture (CV2-24 step 4j).', t.price, 'TRY', t.w, t.d, t.h, 'OBJECT', 'SURFACE', 'NONE', 'ACTIVE', now()
  FROM (VALUES
{(","+chr(10)).join(products)}
  ) AS t(id, leaf, name, slug, price, w, d, h)
  JOIN categories c ON c.slug = t.leaf;
UPDATE products SET moderated_version = content_version, moderated_at = now() WHERE slug LIKE '{PREFIX}-%';

-- (asset id, product, GLB url, triangles, file size, bounds w / d / h, drape version / side / foot / down / ref w / ref l, fold GLB / mobile GLB / w / d / h / triangles / file size)
INSERT INTO assets_3d (id, product_id, tier, source_format, glb_url, triangle_count, file_size, bounds_width, bounds_depth, bounds_height, version, status, is_current,
                       drape_version, drape_side, drape_foot, drape_down, drape_ref_w, drape_ref_l,
                       fold_glb_url, fold_mobile_glb_url, fold_bounds_width, fold_bounds_depth, fold_bounds_height, fold_triangle_count, fold_file_size, updated_at)
SELECT t.id, t.product_id, 'TIER1_TEAM', 'GLB', t.glb_url, t.tris, t.bytes, t.bw, t.bd, t.bh, 1, 'VALIDATED', true,
       t.dv::smallint, t.ds::float8, t.df::float8, t.dd::float8, t.rw::float8, t.rl::float8,
       t.fg, t.fm, t.fw::float8, t.fd::float8, t.fh::float8, t.ft::integer, t.fs::integer, now()
  FROM (VALUES
{(","+chr(10)).join(assets)}
  ) AS t(id, product_id, glb_url, tris, bytes, bw, bd, bh, dv, ds, df, dd, rw, rl, fg, fm, fw, fd, fh, ft, fs);

INSERT INTO product_families (id, vendor_id) VALUES
{(","+chr(10)).join(f"  ({q(f)}, {q(VENDOR_ID)})" for f in families)};
INSERT INTO product_family_members (product_id, family_id, label, axis, colour_hex, is_default, sort_order)
SELECT t.product_id, t.family_id, t.label, 'SIZE'::"FamilyAxis", NULL, t.is_default, t.sort
  FROM (VALUES
{(","+chr(10)).join(members)}
  ) AS t(product_id, family_id, label, is_default, sort);

DO $$
BEGIN
  IF (SELECT count(*) FROM products WHERE slug LIKE '{PREFIX}-%') <> {len(rs)}
     OR (SELECT count(*) FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE p.slug LIKE '{PREFIX}-%' AND a.drape_version = {drape_version}) <> {sum(1 for r in rs if r['drape'])}
     OR (SELECT count(*) FROM assets_3d a JOIN products p ON p.id = a.product_id WHERE p.slug LIKE '{PREFIX}-%' AND a.fold_glb_url IS NOT NULL) <> {sum(1 for r in rs if r['fold'])}
     OR (SELECT count(*) FROM product_family_members WHERE family_id LIKE '{PREFIX}-%') <> {len(rs)} THEN
    RAISE EXCEPTION 'bedding-family.sql: fixture rows missing';
  END IF;
END $$;

COMMIT;
"""


def main(argv):
    parser = argparse.ArgumentParser(prog="bedding_family_fixture.py")
    parser.add_argument("--params", required=True)
    parser.add_argument("--out", help="write the SQL here (default: stdout)")
    parser.add_argument("--check", metavar="FILE", help="exit 1 when FILE differs from the generated SQL")
    args = parser.parse_args(argv)
    sheet_path = os.path.join(os.path.dirname(os.path.abspath(args.params)), "params-24i.json")
    inputs = GB.read_sheet_inputs(args.params, sheet_path)
    _, bed_params = GB.read_json_bytes(os.path.join(os.path.dirname(os.path.abspath(args.params)), inputs["base"]["params"]["bed"]["paramsFile"]))
    text = sql_text(inputs, bed_params)
    if args.check:
        with open(args.check, "r", encoding="utf-8") as fh:
            return 0 if fh.read() == text else 1
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
