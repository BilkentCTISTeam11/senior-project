import hashlib
import io
import json
import math
import threading
import urllib.request
import urllib.error

import numpy as np
import pytest
from PIL import Image

from m9_match import calibrate as cal
from m9_match import catalog, engine, review, roomdata
from m9_match.cli import main
from m9_match.colour import DominantColour
from m9_match.embed import EmbeddingStore
from m9_match.run import run_room
from conftest import StubBackend, solid_jpeg


def dc(hexs, L, a=0.0, b=0.0, low=False):
    chroma = math.hypot(a, b)
    return DominantColour(lab=(L, a, b), hex=hexs, chroma=chroma, achromatic=chroma < 10, lightness_class="x", share=0.8, background_fraction=0.5, clusters=[], low_confidence=low)


def white():
    from m9_match.colour import lightness_class
    d = dc("#f5f5f5", 96.0)
    d.lightness_class = lightness_class(96.0)
    return d


def red():
    from m9_match.colour import hex_to_lab, lightness_class
    lab = hex_to_lab("#c01818")
    d = dc("#c01818", float(lab[0]), float(lab[1]), float(lab[2]))
    d.lightness_class = lightness_class(float(lab[0]))
    return d


def P(pid, w=2.0, h=0.9, d=0.9, slug="kanepe", fam=None):
    return catalog.ProductRef(pid, f"Kanepe {pid}", w, h, d, slug, fam)


def unit(*v):
    v = np.array(v, dtype=np.float32)
    return v / np.linalg.norm(v)


OBJ = {"id": "o1", "category": "seating.sofa", "rawCategory": "sofa", "width": 2.0, "height": 0.9, "depth": 0.9, "colorHex": "#f0f0f0"}


def match(cands, vecs, thresholds=None, obj=OBJ, slug="kanepe", colours=None, bins=(0, 1, 2), crop_vecs=None, **kw):
    pids = [c.product_id for c in cands]
    gallery = np.stack([vecs[p] for p in pids]) if cands else np.zeros((0, 3), dtype=np.float32)
    return engine.match_object(
        obj, slug=slug, crop_vecs=crop_vecs if crop_vecs is not None else np.stack([unit(1, 0, 0)] * len(bins)), azimuth_bins=list(bins),
        candidates=cands, gallery=gallery, gallery_pids=pids, colours=colours or {}, thresholds=thresholds, **kw)


# ---- gates golden: +-1 % around each tolerance (large furniture 10 %)
@pytest.mark.parametrize("scale,ok", [(1.0 / 1.0999, True), (1.0 / 1.101, False), (1.0 / 0.901, True), (1.0 / 0.899, False)])
def test_golden_width_tolerance(scale, ok):
    # product width 2.0; box = 2.0*scale-ish: object width 2.0 vs product width pw
    pw = 2.0 * scale if scale < 1 else 2.0 * scale
    obj = {**OBJ, "width": 2.0}
    r = match([P("a", w=pw)], {"a": unit(1, 0, 0)}, obj=obj)
    assert r["candidates"][0]["gates"]["size"]["axes"]["w"] is ok


def test_colour_cases_white_sofa_passes_red_vs_beige_fails():
    vecs = {"w": unit(1, 0, 0), "r": unit(1, 0.1, 0)}
    r = match([P("w"), P("r")], vecs, colours={"w": white(), "r": red()}, obj={**OBJ, "colorHex": "#f2f2f2"})
    by = {c["product_id"]: c for c in r["candidates"]}
    assert by["w"]["vetoes"] == [] and by["w"]["colour"]["mode"] == "lightness_class"
    beige = match([P("r")], vecs, colours={"r": red()}, obj={**OBJ, "colorHex": "#d8c8a8"})
    assert beige["candidates"][0]["vetoes"] == ["COLOUR_MISMATCH"]
    assert beige["would_be"] == "COLOUR_MISMATCH"


def test_low_confidence_colour_never_vetoes():
    r = match([P("r")], {"r": unit(1, 0, 0)}, colours={"r": (lambda d: (setattr(d, "low_confidence", True), d)[1])(red())}, obj={**OBJ, "colorHex": "#d8c8a8"})
    assert r["candidates"][0]["vetoes"] == []


def test_material_veto_needs_both_confident_and_different():
    assert engine.material_veto({"wood": 0.7, "metal": 0.3}, {"metal": 0.8, "wood": 0.2})["veto"]
    assert not engine.material_veto({"wood": 0.5, "metal": 0.5}, {"metal": 0.8, "wood": 0.2})["veto"]
    assert not engine.material_veto({"wood": 0.9}, {"wood": 0.9})["veto"]
    assert not engine.material_veto(None, {"wood": 0.9})["veto"]
    r = match([P("a")], {"a": unit(1, 0, 0)}, crop_material={"wood": 0.9}, product_materials={"a": {"metal": 0.9}})
    assert r["candidates"][0]["vetoes"] == ["MATERIAL_CONFLICT"]


def test_not_calibrated_always_abstains_but_lists_factors():
    vecs = {"a": unit(1, 0, 0), "b": unit(1, 1, 0)}
    r = match([P("a"), P("b")], vecs)
    assert r["decision"] == engine.UNCALIBRATED and r["abstain_code"] == "NOT_CALIBRATED"
    assert r["would_be"] == "ACCEPT_CANDIDATE"
    c = r["candidates"][0]
    assert c["product_id"] == "a" and c["s_app_median"] == pytest.approx(1.0) and c["best3_mean"] and c["gates"]["size"]["passed"] and "colour" in c


def test_thresholds_decide_accept_ambiguous_low():
    vecs = {"a": unit(1, 0, 0), "b": unit(1, 0.5, 0)}
    assert match([P("a"), P("b")], vecs, engine.Thresholds(0.9, 0.05))["decision"] == engine.DECIDED
    assert match([P("a"), P("b")], vecs, engine.Thresholds(0.9, 0.5))["abstain_code"] == "AMBIGUOUS"
    assert match([P("a")], vecs, engine.Thresholds(1.01, 0.0))["abstain_code"] == "LOW_CONFIDENCE"


def test_family_exception_for_margin():
    vecs = {"a": unit(1, 0, 0), "b": unit(1, 0.01, 0)}
    fam = [P("a", fam="F"), P("b", fam="F")]
    assert match(fam, vecs, engine.Thresholds(0.9, 0.2))["decision"] == engine.DECIDED
    assert match([P("a"), P("b")], vecs, engine.Thresholds(0.9, 0.2))["abstain_code"] == "AMBIGUOUS"


def test_curtain_no_candidates_and_no_category():
    r = match([], {}, slug="perde", obj={**OBJ, "category": "openings.curtain"})
    assert r["abstain_code"] == "NOT_CALIBRATED" and r["would_be"] == "NO_CANDIDATES" and r["blocking_code"] == "NO_CANDIDATES"
    r = match([], {}, slug=None, obj={**OBJ, "category": "climate.fan"}, thresholds=engine.Thresholds(0.5, 0.0))
    assert r["abstain_code"] == "NO_CATEGORY"


def test_insufficient_evidence_and_size_mismatch_codes():
    t = engine.Thresholds(0.5, 0.0)
    assert match([P("a")], {"a": unit(1, 0, 0)}, t, bins=(0, 0, 0))["abstain_code"] == "INSUFFICIENT_EVIDENCE"
    assert match([P("a")], {"a": unit(1, 0, 0)}, t, bins=(0, 1))["abstain_code"] == "INSUFFICIENT_EVIDENCE"
    assert match([P("a", w=3.0)], {"a": unit(1, 0, 0)}, t)["abstain_code"] == "SIZE_MISMATCH"


def test_facet_conflict_circular_table():
    obj = {"id": "t", "category": "tables.dining", "width": 1.0, "height": 0.75, "depth": 1.0, "attributes": {"tableShapeType": "circularElliptic"}}
    t = engine.Thresholds(0.5, 0.0)
    r = match([P("a", w=1.0, h=0.75, d=1.4, slug="yemek-masasi")], {"a": unit(1, 0, 0)}, t, obj=obj, slug="yemek-masasi")
    assert r["abstain_code"] in ("FACET_CONFLICT", "SIZE_MISMATCH") and r["candidates"][0]["gates"]["facet"]["conflicts"] == ["tableShapeType"]


def test_slug_map_and_descendant_sql():
    m = catalog.capture_slug_map()
    assert catalog.slug_for_capture_key("seating.sofa", m) == "kanepe"
    assert catalog.slug_for_capture_key("climate.fan", m) is None
    assert "RECURSIVE" in catalog.CANDIDATES_SQL and catalog.CANDIDATES_SQL.lstrip().upper().startswith("WITH")
    for w in ("INSERT", "UPDATE", "DELETE", "DROP"):
        assert w not in catalog.CANDIDATES_SQL.upper()


# ---- room data / S3
def test_room_dsn_and_s3_guards():
    with pytest.raises(ValueError):
        roomdata.check_room_dsn("postgresql://u:p@localhost/keyif_m9_catalog")
    with pytest.raises(ValueError):
        roomdata.check_room_dsn("postgresql://u:p@db.example.com/keyif_m9")
    assert roomdata.check_room_dsn(roomdata.DEFAULT_ROOM_DSN)["database"] == "keyif_m9"
    with pytest.raises(ValueError):
        roomdata.S3Reader("https://s3.amazonaws.com", "b", "k", "s")
    seen = {}

    class R:
        def read(self):
            return b"xyz"
        def __enter__(self): return self
        def __exit__(self, *a): pass

    def opener(req, timeout):
        seen["h"] = dict(req.header_items()); seen["u"] = req.full_url
        return R()

    s = roomdata.S3Reader("http://127.0.0.1:9000", "bkt", "AK", "SK", opener=opener)
    assert s.get("u/x/a.jpg") == b"xyz" and seen["u"] == "http://127.0.0.1:9000/bkt/u/x/a.jpg"
    assert "AWS4-HMAC-SHA256 Credential=AK/" in seen["h"]["Authorization"] and "SK" not in json.dumps(seen["h"])


class FakeConn:
    def __init__(self, handler):
        self.handler, self.sql = handler, []
    def run(self, sql, **p):
        self.sql.append(sql)
        return self.handler(sql, p)
    def close(self): pass


# ---- end to end with a stub embedder
@pytest.fixture
def world(tmp_path):
    from m9_match.paths import data_root
    crops = {}
    objs = []
    rows = []
    for oid, cat, rgb in (("11111111-1111-1111-1111-111111111111", "seating.sofa", (240, 240, 240)), ("22222222-2222-2222-2222-222222222222", "openings.curtain", (10, 10, 200)), ("33333333-3333-3333-3333-333333333333", "seating.chair", (0, 0, 0))):
        objs.append({"id": oid, "category": cat, "width": 2.0, "height": 0.9, "depth": 0.9, "colorHex": "#f0f0f0"})
        if oid.startswith("33"):
            continue  # no crops
        for i in range(4):
            body = solid_jpeg(rgb)
            key = f"u/U/rooms/R/crops/{oid}/{i}.jpg"
            crops[key] = body
            rows.append((oid, i, i % 3, key, hashlib.sha256(body).hexdigest(), 64, 64, {"boxInCrop": {"x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}}))
    room_conn = FakeConn(lambda sql, p: [[{"capturedObjects": objs}]] if "FROM rooms" in sql else rows)
    prods = [("pa", "Beyaz", 2.0, 0.9, 0.9, "kanepe", None), ("pb", "Kirmizi", 2.0, 0.9, 0.9, "kanepe", None)]
    cat_conn = FakeConn(lambda sql, p: prods if p.get("slug") == "kanepe" else [])
    store = EmbeddingStore("stub")
    be = StubBackend()
    be.write = None
    store.write_meta(be)
    vecs = be.embed_images([Image.open(io.BytesIO(solid_jpeg((240, 240, 240)))), Image.open(io.BytesIO(solid_jpeg((200, 30, 30))))])
    store.add([{"image_id": f"img{i}", "product_id": p, "category_slug": "kanepe", "sort_order": 0, "sha256": "0" * 64} for i, p in enumerate(("pa", "pb"))], vecs, be.version())
    class Src:
        def get(self, k): return crops[k]
    return roomdata.load_room(room_conn, "R"), cat_conn, Src(), store, be


def test_run_room_report_and_label_flow(world, data_home):
    room, cat_conn, src, store, be = world
    rep = run_room(room, catalog_conn=cat_conn, crop_source=src, backend=be, store=store, colours={"pa": white(), "pb": red()}, slug_map=catalog.capture_slug_map())
    assert rep["n_objects"] == 3 and rep["n_matched_objects"] == 2 and rep["skipped_objects"][0]["reason"] == "no crops"
    sofa, curtain = rep["objects"]
    assert sofa["decision"] == engine.UNCALIBRATED and sofa["candidates"][0]["product_id"] == "pa"
    assert sofa["candidates"][1]["vetoes"] == ["COLOUR_MISMATCH"]
    assert curtain["would_be"] in ("NO_CATEGORY", "NO_CANDIDATES")
    path = data_home / "runs" / "R" / "report.json"
    assert path.is_file() and json.loads(path.read_text())["objects"][0]["candidates"][0]["gates"]
    assert (data_home / "runs" / "R" / "crops" / sofa["object_id"] / "0.jpg").is_file()
    assert not any(w in s.upper() for s in cat_conn.sql for w in ("INSERT", "UPDATE ", "DELETE"))


def test_crop_sha_mismatch_refused(world):
    room, cat_conn, src, store, be = world
    room.crops[0].sha256 = "f" * 64
    with pytest.raises(RuntimeError):
        run_room(room, catalog_conn=cat_conn, crop_source=src, backend=be, store=store, slug_map=catalog.capture_slug_map())


def test_loopback_only_bind_and_label_append(world, data_home):
    with pytest.raises(ValueError):
        review.make_server("0.0.0.0", 0)
    room, cat_conn, src, store, be = world
    rep = run_room(room, catalog_conn=cat_conn, crop_source=src, backend=be, store=store, slug_map=catalog.capture_slug_map())
    srv = review.make_server("127.0.0.1", 0)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        page = urllib.request.urlopen(f"http://127.0.0.1:{port}/room/R").read().decode()
        assert "Aynı" in page and "Değil" in page and "Emin değilim" in page and "Hiçbiri" in page
        assert "http://" not in page.replace(f"http://127.0.0.1:{port}", "") and "<script" not in page
        oid = rep["objects"][0]["object_id"]
        img = urllib.request.urlopen(f"http://127.0.0.1:{port}/crop/R/{oid}/0")
        assert img.headers["Content-Type"] == "image/jpeg"

        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k): return None
        op = urllib.request.build_opener(NoRedirect)

        def post(data, host=None):
            req = urllib.request.Request(f"http://127.0.0.1:{port}/label", data=data.encode(), method="POST")
            if host: req.add_header("Host", host)
            try:
                return op.open(req).status
            except urllib.error.HTTPError as ex:
                return ex.code
        assert post(f"room=R&object={oid}&product=pa&verdict=same") == 303
        assert post(f"room=R&object={oid}&product=pb&verdict=different") == 303
        assert post(f"room=R&object={oid}&product=&verdict=none") == 303
        assert post(f"room=R&object={oid}&product=zzz&verdict=same") == 400
        assert post(f"room=R&object=nope&product=pa&verdict=same") == 400
        assert post(f"room=R&object={oid}&product=pa&verdict=same", host="evil.example") == 403
    finally:
        srv.shutdown(); srv.server_close()
    lines = (data_home / "labels" / "R.jsonl").read_text().splitlines()
    assert len(lines) == 3 and json.loads(lines[0])["verdict"] == "same" and json.loads(lines[0])["ts"]
    review.append_label("R", oid, "pa", "unsure", engine_version="e", thresholds_version=None)
    assert len((data_home / "labels" / "R.jsonl").read_text().splitlines()) == 4 and lines == (data_home / "labels" / "R.jsonl").read_text().splitlines()[:3]


# ---- calibration
def test_clopper_pearson_known_values():
    z = cal.clopper_pearson(0, 59)
    assert z["one_sided_lower_95"] == pytest.approx(0.0) and cal.clopper_pearson(59, 59)["one_sided_lower_95"] == pytest.approx(0.05 ** (1 / 59), abs=1e-6)
    assert cal.clopper_pearson(45, 45)["one_sided_lower_95"] == pytest.approx(0.05 ** (1 / 45), abs=1e-6)
    i = cal.clopper_pearson(8, 10)
    assert i["lower"] == pytest.approx(0.4439, abs=1e-3) and i["upper"] == pytest.approx(0.9748, abs=1e-3)


def _synth_report(n=12):
    objs, labels = [], []
    for i in range(n):
        oid = f"o{i}"
        good = 0.9 - 0.01 * i % 0.05
        cands = []
        for j, (pid, s) in enumerate((("same", 0.9 + 0.001 * i), ("other", 0.6), ("lookalike", 0.8))):
            cands.append({"product_id": f"{pid}{i}", "s_app_median": s, "family_id": None, "vetoes": [], "gates": {"passed": True}})
            labels.append({"object_id": oid, "product_id": f"{pid}{i}", "verdict": "same" if pid == "same" and i % 6 else "different"})
        objs.append({"object_id": oid, "category": "seating.sofa", "evidence": {"passed": True}, "candidates": cands})
    return {"objects": objs}, labels


def test_calibrate_selects_and_reports_interval():
    rep, labels = _synth_report()
    res = cal.calibrate(rep, labels)
    assert res["report_only"] and res["labelled_objects"] == 12
    sel = res["selection_on_all_labels"]
    assert sel and sel["precision"] >= 0.95
    lo = res["leave_one_object_out"]
    assert lo["accepted"] > 0 and lo["interval"]["n"] == lo["accepted"] and 0 <= lo["interval"]["lower"] <= lo["precision"] <= lo["interval"]["upper"] <= 1


def test_calibrate_command_writes_report_only(world, data_home, capsys):
    room, cat_conn, src, store, be = world
    rep = run_room(room, catalog_conn=cat_conn, crop_source=src, backend=be, store=store, slug_map=catalog.capture_slug_map())
    oid = rep["objects"][0]["object_id"]
    review.append_label("R", oid, "pa", "same", engine_version="e", thresholds_version=None)
    assert main(["calibrate", "--room", "R"]) == 0
    assert (data_home / "reports" / "calibration-R.json").is_file() and not (data_home / "thresholds.json").exists()
