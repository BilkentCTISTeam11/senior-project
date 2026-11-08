import json

from m9_match import cli
from m9_match.gen.common import call_dir, room_dir
from m9_match.gen.ledger import Ledger
from m9_match.roomdata import CropRef, RoomData

SAM = "fal-ai/sam-3/3d-objects"


class FakeRoomConn:
    def __init__(self):
        self.sql = []

    def run(self, sql, **kw):
        self.sql.append(sql)
        if "FROM rooms" in sql:
            return [[json.dumps({"capturedObjects": [{"id": "a", "category": "seating.chair", "width": .5, "height": 1, "depth": .5}, {"id": "b", "category": "storage.cabinet", "width": 1, "height": 1, "depth": .5}]})]]
        if "room_object_crops" in sql and "azimuth_bin" in sql:
            m = json.dumps({"score": 5, "sharpness": 100, "visibility": 1, "boxInCrop": [0, 0, 1, 1]})
            return [["a", 0, 0, "k/a", "s", 10, 10, m], ["b", 0, 1, "k/b", "s", 10, 10, m]]
        return []

    def close(self):
        pass


def test_plan_is_read_only_and_prints_exact_total(data_home):
    conn, lines = FakeRoomConn(), []
    rc = cli.main(["gen", "plan", "--room", "r1"], room_conn=conn, out=lines.append)
    text = "\n".join(lines)
    assert rc == 0 and "TOTAL" in text and "nothing was submitted" in text
    assert all(s.lstrip().upper().startswith("SELECT") for s in conn.sql)
    assert (room_dir("r1") / "plan.json").is_file()


def test_run_without_yes_is_a_dry_run_and_touches_nothing(data_home):
    cli.main(["gen", "plan", "--room", "r1"], room_conn=FakeRoomConn(), out=lambda *_: None)
    lines = []

    class NoClient:
        def __getattr__(self, n):
            raise AssertionError("fal must not be touched")

    rc = cli.main(["gen", "run", "--room", "r1"], client=NoClient(), out=lines.append)
    assert rc == 0 and any("dry run" in l for l in lines) and not (data_home / "gen" / "ledger.jsonl").exists()


def test_report_and_purge_with_fakes(data_home):
    cli.main(["gen", "plan", "--room", "r1"], room_conn=FakeRoomConn(), out=lambda *_: None)
    plan = json.loads((room_dir("r1") / "plan.json").read_text())
    oid = plan["objects"][0]["object_id"]
    d = call_dir("r1", oid, SAM)
    (d / "call.json").write_text(json.dumps({"price": 0.02, "request_id": "req9", "queue_wait_s": 3, "run_s": 10, "download_s": 1, "t_submit": 100.0, "bytes": 5}))
    (d / "fit.json").write_text(json.dumps({"fit": "BOX", "aspect_error": {"w": .05, "h": 0, "d": -.1}, "raw_tris": 100, "fitted_tris": 90, "fitted_bytes": 2000, "texture_kind": "none", "fitted_at": 130.0, "fit_s": 1}))
    led = Ledger(data_home / "gen" / "ledger.jsonl")
    _, c = led.begin(oid, SAM, {"image_url": "u", "box_prompts": [{}], "export_textured_glb": True, "seed": 1})
    led.submitted(c.id, "req9", {})
    led.finish(c.id, True, {})
    lines = []
    assert cli.main(["gen", "report", "--room", "r1"], ledger=led, out=lines.append) == 0
    rep = json.loads((room_dir("r1") / "report.json").read_text())
    assert rep["spent_usd"] == 0.02 and rep["rows"][0]["max_aspect_error"] == 0.1 and rep["projection"][SAM]["extrapolated"] is True
    deleted = []

    class C:
        def delete_payloads(self, rid):
            deleted.append(rid)
            return 403, "forbidden"

        def redact(self, t):
            return str(t)

    assert cli.main(["gen", "purge", "--room", "r1", "--yes"], client=C(), out=lines.append) == 0
    assert deleted == ["req9"] and json.loads((room_dir("r1") / "purge.json").read_text())["results"][0]["http"] == 403
