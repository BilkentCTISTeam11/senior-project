import argparse
import datetime as dt
import hashlib
import io
import json
import math
from pathlib import Path

import numpy as np
import pytest
import trimesh
from PIL import Image

from m9_match import roomdata
from m9_match.gen import fullplan, mvrun, watch as Wt
from m9_match.gen import multiview as MV
from m9_match.gen.common import call_dir, read_json, room_dir
from m9_match.gen.ledger import Ledger, LedgerRefused, daily_cap_guard, room_cap_guard
from m9_match.roomdata import CropRef

from test_gen_multiview import look_at, scene  # noqa: F401
from test_gen_runner import Clock, FakeClient

SAM = "fal-ai/sam-3/3d-objects"
ROOM = "01a1bb98-549e-743f-9d8a-2edfa809f817"
CHAIR, RUG, WALL, NOGEN, SMALL = (f"22222222-aaaa-bbbb-cccc-00000000000{i}" for i in range(1, 6))
CHAIR_BOX, CHAIR_POSE = {"w": 0.6, "h": 0.8, "d": 0.5}, {"x": 2.0, "y": 0.0, "z": 3.0, "rotationY": 0.7}
RUG_BOX, RUG_POSE = {"w": 1.6, "h": 0.03, "d": 1.0}, {"x": 4.0, "y": 0.0, "z": 1.5, "rotationY": -0.3}
NOW = 1_800_000_000.0


def jpeg(arr):
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, "JPEG", quality=95)
    return buf.getvalue()


def silhouette_mask(img, box, point):
    return np.abs(img.astype(int) - 90).max(-1) > 12  # the synthetic photos have a flat grey background


class World:
    """A synthetic room: a chair (SAM 3D) and a rug (flat proxy), each with 4 GEN photos rendered from known poses."""

    def __init__(self):
        self.crops, self.rows, self.model_glb = {}, [], None
        self.objects = []
        tex = (np.indices((384, 384)).sum(0) % 256).astype(np.uint8)
        true = np.stack([tex, tex[::-1], np.full_like(tex, 90)], -1)
        for oid, cat, box, pose, azs, elev, dist in ((CHAIR, "seating.chair", CHAIR_BOX, CHAIR_POSE, (0, 90, 180, 270), 20, 2.2), (RUG, "textiles.rug", RUG_BOX, RUG_POSE, (0, 90, 180, 270), 55, 3.0)):
            self.objects.append({"id": oid, "category": cat, "width": box["w"], "height": box["h"], "depth": box["d"], "position": {"x": pose["x"], "y": pose["y"], "z": pose["z"]}, "rotationY": pose["rotationY"], "visible": True})
            mesh, M, views, _ = scene(None, azs, (elev,) * 4, tex_true=true, box=box, pose=pose, dist=dist)
            if oid == CHAIR:
                m = trimesh.Trimesh(vertices=mesh.vertices, faces=mesh.faces, process=False)
                m.visual = trimesh.visual.TextureVisuals(uv=mesh.visual.uv, material=trimesh.visual.material.PBRMaterial(baseColorTexture=Image.fromarray(MV.solid_texture((120, 120, 120), 128))))
                self.model_glb = trimesh.Scene(geometry=[m]).export(file_type="glb")
            for i, v in enumerate(views):
                body = jpeg(v.image)
                key = f"u/x/rooms/{ROOM}/crops/{oid}/gen-{i}.jpg"
                self.crops[key] = body
                ys, xs = np.nonzero(v.mask)
                H, W = v.image.shape[:2]
                rect = [xs.min() / W, ys.min() / H, (xs.max() - xs.min()) / W, (ys.max() - ys.min()) / H]
                meta = {"kind": "GEN", "quadrant": i, "azimuthDeg": i * 90 + 10, "cameraToWorld": v.cam_to_room.T.reshape(-1).tolist(),
                        "intrinsics": {"fx": v.fx, "fy": v.fy, "cx": v.cx, "cy": v.cy, "width": W, "height": H}, "objectRectInCrop": rect,
                        "sharpness": 30.0 + i, "visibility": 0.9, "score": 1.0, "frame": {"rotation": 0, "minX": 0, "minZ": 0, "floorY": 0}}
                self.rows.append((oid, i, i, key, hashlib.sha256(body).hexdigest(), W, H, meta, "GEN", dt.datetime.fromtimestamp(NOW - 100, dt.timezone.utc).replace(tzinfo=None)))
        self.objects += [
            {"id": WALL, "category": "structure.wall", "width": 3, "height": 2.5, "depth": 0.1, "position": {"x": 0, "y": 0, "z": 0}, "rotationY": 0, "visible": True},
            {"id": NOGEN, "category": "storage.cabinet", "width": 1, "height": 1, "depth": 0.5, "position": {"x": 1, "y": 0, "z": 1}, "rotationY": 0, "visible": True},
            {"id": SMALL, "category": "decor.vase", "width": 0.03, "height": 0.04, "depth": 0.03, "position": {"x": 1, "y": 0, "z": 1}, "rotationY": 0, "visible": True},
        ]
        for oid in (WALL, SMALL):  # they do have photos; the skip rules still apply
            self.rows.append((oid, 0, 0, f"u/x/rooms/{ROOM}/crops/{oid}/gen-0.jpg", "0" * 64, 64, 64, {"sharpness": 10, "visibility": 1}, "GEN", dt.datetime.fromtimestamp(NOW - 100, dt.timezone.utc).replace(tzinfo=None)))
        self.rows.append((CHAIR, 0, 0, "match-key", "1" * 64, 64, 64, {"sharpness": 99, "visibility": 1, "score": 9}, "MATCH", dt.datetime.fromtimestamp(NOW - 100, dt.timezone.utc).replace(tzinfo=None)))
        self.doc = {"schemaVersion": 3, "capturedObjects": self.objects}


class Crops:
    def __init__(self, w):
        self.w, self.gets = w, 0

    def get(self, key):
        self.gets += 1
        return self.w.crops[key]


class ReadConn:
    def __init__(self, w, kind_column=True, rows=None, last_upload=NOW - 100, manifest=True):
        self.w, self.kind, self.sql = w, kind_column, []
        self.last = dt.datetime.fromtimestamp(last_upload, dt.timezone.utc).replace(tzinfo=None)
        self.manifest = manifest

    def run(self, sql, **kw):
        self.sql.append(sql)
        if sql == roomdata.KIND_COLUMN_SQL:
            return [[1]] if self.kind else []
        if sql == Wt.READY_SQL:
            n = sum(1 for r in self.w.rows if r[8] == "GEN")
            return [[ROOM, self.last, n, n if self.manifest else n - 1]]
        if sql == roomdata.ROOM_SQL:
            return [[json.dumps(self.w.doc)]]
        if sql == roomdata.CROPS_KIND_SQL:
            return [list(r[:9]) for r in self.w.rows]
        if sql == Wt.GEN_TIMES_SQL:
            return [[r[0], r[1], r[9]] for r in self.w.rows if r[8] == "GEN"]
        raise AssertionError(f"unexpected SQL on the read connection: {sql[:60]}")

    def close(self):
        pass


class WriteConn:
    def __init__(self, doc):
        self.doc, self.log = doc, []

    def run(self, sql, **kw):
        self.log.append(sql.split()[0])
        if sql.startswith("SELECT"):
            return [[json.dumps(self.doc)]]
        if sql.startswith("UPDATE"):
            self.doc = json.loads(kw["doc"])
        return []

    def close(self):
        pass


class S3:
    def __init__(self):
        self.puts = []

    def put(self, key, body, ct):
        self.puts.append(key)


class GlbClient(FakeClient):
    def __init__(self, clock, glb):
        super().__init__(clock)
        self.glb = glb

    def download(self, url):
        return self.glb


def args(**kw):
    d = dict(owner_email="m9-detector@keyif.local", once=True, dry_run=False, poll_s=0, quiet_s=20.0, room_dsn=roomdata.DEFAULT_ROOM_DSN, gen_cmd="watch")
    d.update(kw)
    return argparse.Namespace(**d)


@pytest.fixture
def fake_enhance(monkeypatch):
    """No Real-ESRGAN / SAM 2.1 weights in tests: input v2 is the plain crop."""
    from m9_match.gen import enhance

    def write(obj_dir, jpg, **kw):
        (obj_dir / "input_v2.jpg").write_bytes(jpg)
        rec = {"mask_used": False, "box_prompt": {"x_min": 0, "y_min": 0, "x_max": 9, "y_max": 9}, "sha256": hashlib.sha256(jpg).hexdigest(), "size_enhanced": [10, 10]}
        (obj_dir / "input_v2.json").write_text(json.dumps(rec))
        return rec

    monkeypatch.setattr(enhance, "write_v2_files", write)


@pytest.fixture(scope="module")
def world():
    return World()


def run_watch(world, data_home, *, dry=False, conn=None, ledger=None, clock=None, **kw):
    clock = clock or Clock()
    clock.t = NOW
    lines = []
    conn = conn or ReadConn(world)
    wc, s3, crops = WriteConn(json.loads(json.dumps(world.doc))), S3(), Crops(world)
    client = GlbClient(clock, world.model_glb)
    deps = dict(room_conn=conn, ledger=ledger or Ledger(data_home / "gen" / "ledger.jsonl", budget=50.0, now=clock), out=lines.append, clock=clock, sleep=clock.sleep,
                client=client, crops=crops, write_conn=wc, s3=s3, mask_fn=silhouette_mask, ctx=None, gen_consent=lambda room: True)
    deps.update(kw)
    rc = Wt.watch_once(args(dry_run=dry), **deps)
    return rc, lines, dict(conn=conn, wc=wc, s3=s3, crops=crops, client=client, clock=clock, ledger=deps["ledger"])


# -- plan / skip rules -------------------------------------------------------------------------------------------------------
def crop(oid, i, meta, kind="GEN"):
    return CropRef(oid, i, i, f"k/{oid}/{i}", "a" * 64, 100, 100, meta, kind)


def test_skip_rules_have_reasons_and_nothing_is_capped():
    objs, crops = [], []
    for n in range(25):  # 25 chairs: no 10-object and no per-category cap
        oid = f"c{n:02d}"
        objs.append({"id": oid, "category": "seating.chair", "width": .5, "height": 1, "depth": .5, "position": {"x": 1, "y": 0, "z": 1}, "rotationY": 0})
        crops.append(crop(oid, 0, {"sharpness": 10 + n, "visibility": 0.8, "score": 1, "azimuthDeg": 100, "objectRectInCrop": [0.1, 0.2, 0.5, 0.6]}))
    cases = {
        "wall": ({"category": "structure.stairs"}, {"sharpness": 5, "visibility": 1}, "structure"),
        "hidden": ({"category": "seating.sofa", "visible": False}, {"sharpness": 5, "visibility": 1}, "not visible"),
        "tiny": ({"category": "decor.vase", "width": .03, "height": .04, "depth": .03}, {"sharpness": 5, "visibility": 1}, "too small"),
        "nophoto": ({"category": "storage.cabinet"}, None, "no GEN photos"),
        "blurry": ({"category": "storage.cabinet"}, {"sharpness": 0, "visibility": 1}, "no usable"),
    }
    for oid, (o, meta, _) in cases.items():
        objs.append({"id": oid, "width": 1, "height": 1, "depth": .5, "position": {"x": 0, "y": 0, "z": 0}, "rotationY": 0, **o})
        if meta:
            crops.append(crop(oid, 0, meta))
    crops.append(crop("c00", 0, {"sharpness": 99, "visibility": 1}, "MATCH"))  # MATCH crops never count
    plan = fullplan.build_full_plan(roomdata.RoomData("R", {"capturedObjects": objs}, crops))
    assert len(plan["objects"]) == 25 and plan["n_sam3d"] == 25 and plan["total_usd"] == 0.5
    why = {s["object_id"]: s["reason"] for s in plan["skipped"]}
    for oid, (_, _, text) in cases.items():
        assert text in why[oid]
    best = plan["objects"][0]
    assert best["object_id"] == "c24" and best["azimuth_bin"] == 2 and best["box_in_crop"] == [0.1, 0.2, 0.5, 0.6] and best["crop_key"] == "k/c24/0"


def test_flat_categories_and_panels_get_a_proxy_not_sam3d():
    objs = [{"id": "rug", "category": "textiles.rug", "width": 2, "height": .02, "depth": 1.5}, {"id": "cur", "category": "textiles.curtain", "width": 1.5, "height": 2.4, "depth": .1},
            {"id": "art", "category": "decor.wall_art", "width": .8, "height": .6, "depth": .03}, {"id": "mir", "category": "decor.mirror", "width": .5, "height": 1.5, "depth": .04},
            {"id": "tv", "category": "electronics.tv", "width": 1.2, "height": .7, "depth": .06}, {"id": "sofa", "category": "seating.sofa", "width": 2, "height": .9, "depth": .9},
            {"id": "pen", "category": "decor.pen_holder", "width": .08, "height": .12, "depth": .08}]
    crops = [crop(o["id"], 0, {"sharpness": 5, "visibility": 1}) for o in objs]
    for o in objs:
        o.update(position={"x": 0, "y": 0, "z": 0}, rotationY=0)
    plan = fullplan.build_full_plan(roomdata.RoomData("R", {"capturedObjects": objs}, crops))
    by = {o["object_id"]: o["strategy"] for o in plan["objects"]}
    assert by == {"rug": "FLAT", "cur": "FLAT", "art": "FLAT", "mir": "FLAT", "tv": "FLAT", "sofa": "SAM3D", "pen": "SAM3D"}
    assert plan["n_sam3d"] == 2 and len(plan["calls"]) == 2 and plan["total_usd"] == 0.04


def test_object_rect_formats():
    assert fullplan.rect_of({"objectRectInCrop": [0.1, 0.2, 0.3, 0.4]}) == [0.1, 0.2, 0.3, 0.4]
    assert fullplan.rect_of({"objectRectInCrop": {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4}}) == [0.1, 0.2, 0.3, 0.4]
    assert fullplan.rect_of({"objectRectInCrop": {"x0": 0.1, "y0": 0.2, "x1": 0.4, "y1": 0.6}}) == pytest.approx([0.1, 0.2, 0.3, 0.4])
    assert fullplan.rect_of({}) is None and fullplan.rect_of({"objectRectInCrop": "bad"}) is None


# -- ledger caps -----------------------------------------------------------------------------------------------------------------
def test_ledger_guards_refuse_before_reserving(tmp_path):
    clock = Clock()
    led = Ledger(tmp_path / "l.jsonl", budget=50.0, now=clock)
    params = {"image_url": "u", "mask_urls": ["m"], "export_textured_glb": True, "seed": 1}
    led.guards = [room_cap_guard([f"o{i}" for i in range(80)], 0.06), daily_cap_guard(0.04)]
    led.begin("o0", SAM, params, variant="v2")
    led.begin("o1", SAM, params, variant="v2")
    n = len((tmp_path / "l.jsonl").read_text().splitlines())
    with pytest.raises(LedgerRefused, match="daily cap"):
        led.begin("o2", SAM, params, variant="v2")
    assert len((tmp_path / "l.jsonl").read_text().splitlines()) == n  # nothing reserved
    led.guards = [room_cap_guard(["o0", "o1", "o2"], 0.04)]
    with pytest.raises(LedgerRefused, match="room cap"):
        led.begin("o2", SAM, params, variant="v2")
    led.begin("zz", SAM, params, variant="v2")  # an object of another room is not affected by this room's cap
    clock.t += 2 * 86400
    led.guards = [daily_cap_guard(0.04)]
    led.begin("o9", SAM, params, variant="v2")  # a new day


# -- watch ----------------------------------------------------------------------------------------------------------------------------
def test_missing_kind_column_says_so_and_exits_cleanly(world, data_home):
    rc, lines, d = run_watch(world, data_home, conn=ReadConn(world, kind_column=False))
    assert rc == 0 and any("kind does not exist" in x for x in lines)
    assert d["client"].calls == [] and not (data_home / "gen").exists()


def test_waits_for_quiet_period_and_manifest(world, data_home):
    rc, lines, d = run_watch(world, data_home, conn=ReadConn(world, last_upload=NOW - 5))
    assert rc == 0 and any("waiting for 20 s of quiet" in x for x in lines) and d["client"].calls == []
    rc, lines, d = run_watch(world, data_home, conn=ReadConn(world, manifest=False))
    assert any("without manifest" in x for x in lines) and d["client"].calls == []
    assert not (data_home / "gen").exists()


def test_dry_run_never_writes_spends_or_creates_files(world, data_home, fake_enhance):
    rc, lines, d = run_watch(world, data_home, dry=True)
    assert rc == 0 and any("dry run: would spend up to $0.02" in x for x in lines)
    text = "\n".join(lines)
    assert "textiles.rug" in text and "FLAT" in text and "structure" in text and "no GEN photos" in text and "too small" in text
    assert d["client"].calls == [] and d["client"].uploads == 0 and d["crops"].gets == 0 and d["s3"].puts == []
    assert d["wc"].log == [] and all(s.startswith(("SELECT",)) for s in d["conn"].sql)
    assert not (data_home / "gen").exists() and not (data_home / "gen" / "ledger.jsonl").exists()


def test_dry_run_reports_cap_refusal_without_touching_the_ledger(world, data_home):
    led_path = data_home / "gen" / "ledger.jsonl"
    led_path.parent.mkdir(parents=True)
    ev = [{"ts": NOW - 60, "event": "reserve", "id": f"x{i}", "object_id": f"other{i}", "endpoint": SAM, "price": 0.02, "params": {}, "variant": "v2"} for i in range(250)]
    led_path.write_text("\n".join(json.dumps(e) for e in ev) + "\n")
    before = led_path.read_bytes()
    rc, lines, d = run_watch(world, data_home, dry=True, ledger=Ledger(led_path, budget=50.0, now=lambda: NOW))
    assert any("DEFERRED" in x and "daily cap" in x for x in lines)
    assert led_path.read_bytes() == before and not (data_home / "gen" / "ledger.jsonl.lock").exists()


def test_full_pipeline_places_every_object_and_is_idempotent(world, data_home, fake_enhance):
    rc, lines, d = run_watch(world, data_home)
    assert rc == 0, "\n".join(lines)
    text = "\n".join(lines)
    # one SAM 3D call (the chair), the rug is a flat proxy, the rest is skipped with a reason
    assert len(d["client"].calls) == 1 and d["client"].calls[0][0] == SAM, text
    assert d["ledger"].committed() == 0.02
    doc = d["wc"].doc
    gm = {o["id"]: o.get("generatedModel") for o in doc["capturedObjects"]}
    assert gm[CHAIR]["fit"] == "BOX" and gm[RUG]["fit"] == "BOX" and gm[NOGEN] is None and gm[WALL] is None
    assert len(d["s3"].puts) == 2 and all(k.startswith(f"gen/{ROOM}/") for k in d["s3"].puts)
    rep = read_json(room_dir(ROOM) / "watch-report.json")
    assert rep["status"] == "placed" and rep["placed_objects"] == 2 and rep["spent_usd"] == 0.02
    assert set(rep["stages_s"]) == {"plan", "download", "enhance", "sam3d", "fit", "multiview", "place"}
    assert rep["wall_last_upload_to_placed_s"] >= 100.0  # last upload was 100 s before "now"
    assert rep["texture_coverage_mean"] > 0.5
    assert {s["reason"] for s in rep["skipped"]} >= {"structure", "no GEN photos", "too small"}
    assert "last GEN upload -> room placed" in text and "skipped" in text
    # multi-view texture really replaced the SAM 3D grey on the chair
    mvj = read_json(room_dir(ROOM) / CHAIR / "multiview.json")
    assert mvj["applied"] and mvj["coverage"] > 0.7 and mvj["views_used"] == 4 and mvj["overlay"] == "overlay.jpg"
    glb = trimesh.load(str(call_dir(ROOM, CHAIR, SAM, "v2") / "fitted.glb"), force="scene")
    tex = np.asarray(next(iter(glb.geometry.values())).visual.material.baseColorTexture.convert("RGB")).astype(float)
    assert tex.std() > 20  # the flat grey SAM 3D texture became the photo texture
    assert (room_dir(ROOM) / RUG / "views" / "overlay.jpg").is_file()
    assert Wt.load_state()["done"][ROOM]["status"] == "placed"

    # second poll: the room is done; nothing is fetched, paid, uploaded or written
    calls, puts, logs = len(d["client"].calls), len(d["s3"].puts), list(d["wc"].log)
    gets = d["crops"].gets
    rc, lines2, d2 = run_watch(world, data_home, ledger=d["ledger"])
    assert rc == 0 and any("no new room" in x for x in lines2)
    assert d2["client"].calls == [] and d2["s3"].puts == [] and d2["wc"].log == [] and d2["crops"].gets == 0
    assert d["ledger"].committed() == 0.02 and (calls, puts, gets) == (1, 2, d["crops"].gets)


def test_room_cap_refuses_and_remembers(world, data_home, fake_enhance):
    big = World.__new__(World)
    big.crops, big.model_glb = {}, None
    big.objects = [{"id": f"s{i:03d}", "category": "seating.chair", "width": .5, "height": 1, "depth": .5, "position": {"x": 1, "y": 0, "z": 1}, "rotationY": 0, "visible": True} for i in range(80)]
    big.rows = [(o["id"], 0, 0, f"k{i}", "a" * 64, 10, 10, {"sharpness": 5, "visibility": 1}, "GEN", dt.datetime(2026, 1, 1)) for i, o in enumerate(big.objects)]
    big.doc = {"capturedObjects": big.objects}
    rc, lines, d = run_watch(big, data_home)
    text = "\n".join(lines)
    assert rc == 0 and "REFUSED" in text and "room cap" in text and "$1.60" in text
    assert d["client"].calls == [] and d["crops"].gets == 0 and d["s3"].puts == [] and d["wc"].log == []
    assert not (data_home / "gen" / "ledger.jsonl").exists()
    assert ROOM in Wt.load_state()["refused"]
    rc, lines, _ = run_watch(big, data_home)
    assert "REFUSED" not in "\n".join(lines)  # remembered: not re-evaluated every poll


def test_daily_cap_defers_without_marking_done(world, data_home, fake_enhance):
    led_path = data_home / "gen" / "ledger.jsonl"
    led_path.parent.mkdir(parents=True)
    ev = [{"ts": NOW - 60, "event": "reserve", "id": f"x{i}", "object_id": f"other{i}", "endpoint": SAM, "price": 0.02, "params": {}, "variant": "v2"} for i in range(250)]
    led_path.write_text("\n".join(json.dumps(e) for e in ev) + "\n")
    rc, lines, d = run_watch(world, data_home, ledger=Ledger(led_path, budget=50.0, now=lambda: NOW))
    assert any("DEFERRED" in x and "daily cap" in x for x in lines)
    assert d["client"].calls == [] and d["crops"].gets == 0
    assert ROOM not in Wt.load_state()["done"] and ROOM not in Wt.load_state()["refused"]


def test_a_failing_room_is_retried_a_limited_number_of_times(world, data_home, fake_enhance):
    class Boom(Crops):
        def get(self, key):
            raise RuntimeError("bucket down")

    for _ in range(Wt.MAX_ATTEMPTS + 2):
        rc, lines, d = run_watch(world, data_home, crops=Boom(world))
        assert rc == 0
    st = Wt.load_state()
    assert st["failed"][ROOM]["attempts"] == Wt.MAX_ATTEMPTS and ROOM not in st["done"]
    assert d["client"].calls == []


def test_cli_wiring_parses_watch():
    from m9_match import cli

    a = cli.build_parser().parse_args(["gen", "watch", "--owner-email", "m9-detector@keyif.local", "--once", "--dry-run"])
    assert a.gen_cmd == "watch" and a.once and a.dry_run and a.quiet_s == 20.0
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(["gen", "watch"])


def test_kill_switch_file_and_env_block_new_reservations(tmp_path, monkeypatch):
    from m9_match.gen.ledger import KillSwitch

    led = Ledger(tmp_path / "ledger.jsonl", budget=10)
    params = {"image_url": "u", "mask_urls": ["m"], "export_textured_glb": True, "seed": 1}
    (tmp_path / "STOP").write_text("")
    with pytest.raises(KillSwitch):
        led.begin("o1", SAM, params, variant="v2")
    (tmp_path / "STOP").unlink()
    monkeypatch.setenv("M9_GEN_STOP", "1")
    with pytest.raises(KillSwitch):
        led.begin("o1", SAM, params, variant="v2")
    monkeypatch.delenv("M9_GEN_STOP")
    assert led.begin("o1", SAM, params, variant="v2")[0] == "submit"


def test_lifetime_default_is_conservative_and_configurable(monkeypatch):
    monkeypatch.delenv("M9_GEN_LIFETIME_USD", raising=False)
    assert Wt.lifetime_usd(argparse.Namespace(lifetime_usd=None)) == 10.0
    assert Wt.lifetime_usd(argparse.Namespace(lifetime_usd=3.0)) == 3.0
    with pytest.raises(ValueError):
        Wt.lifetime_usd(argparse.Namespace(lifetime_usd=0))


def test_second_watch_instance_refuses(tmp_path, monkeypatch):
    monkeypatch.setenv("M9_MATCH_DATA", str(tmp_path))
    with Wt.single_instance():
        with pytest.raises(LedgerRefused):
            with Wt.single_instance():
                pass


def test_views_without_fit_are_not_projected(tmp_path, monkeypatch):
    import json
    import numpy as np
    from PIL import Image
    from m9_match.gen import mvrun
    monkeypatch.setattr(mvrun, "views_dir", lambda room, oid: tmp_path)
    Image.fromarray(np.zeros((8, 8, 3), np.uint8)).save(tmp_path / "gen-0.jpg")
    (tmp_path / "gen-0.json").write_text(json.dumps({"fitApplied": False}))
    notes = []
    assert mvrun.load_views("r", {"object_id": "o", "views": [{"index": 0}]}, notes=notes) == []
    assert "fitApplied false" in notes[0]


def test_watch_sends_nothing_to_fal_without_the_owners_gen_consent(world, data_home, fake_enhance):
    """M9-3b BLOCK 2: a room whose owner has no current OBJECT_PHOTOS_GEN row: no upload, no submit, no spend, nothing placed."""
    rc, lines, d = run_watch(world, data_home, gen_consent=lambda room: False)
    assert d["client"].calls == []
    assert d["ledger"].committed() == 0
    assert any("consent refused" in x for x in lines)
