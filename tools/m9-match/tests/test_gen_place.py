import json
import re

import pytest

from m9_match import cli
from m9_match.gen import place as P
from m9_match.gen.common import call_dir, read_json, room_dir

SAM = "fal-ai/sam-3/3d-objects"
TRE = "fal-ai/trellis-2"
ROOM = "01a1bb98-549e-743f-9d8a-2edfa809f817"
O1, O2, O3 = "11111111-aaaa-bbbb-cccc-000000000001", "11111111-aaaa-bbbb-cccc-000000000002", "11111111-aaaa-bbbb-cccc-000000000003"


class FakeConn:
    def __init__(self, doc):
        self.doc, self.log = doc, []

    def run(self, sql, **kw):
        self.log.append((sql.split()[0], sql, kw))
        if sql.startswith("SELECT"):
            return [[json.dumps(self.doc)]]
        if sql.startswith("UPDATE"):
            self.doc = json.loads(kw["doc"])
        return []

    def close(self):
        pass


class FakeS3:
    def __init__(self):
        self.puts = []

    def put(self, key, body, ct):
        self.puts.append((key, body, ct))


def doc():
    return {"schemaVersion": 3, "walls": [1], "capturedObjects": [{"id": o, "category": "seating.chair", "width": .5, "height": 1, "depth": .5, "rotationY": 0.1} for o in (O1, O2, O3)]}


def plan():
    return {"room_id": ROOM, "objects": [{"object_id": o, "category": "seating.chair", "box": {"w": .5, "h": 1, "d": .5}, "azimuth_bin": 0} for o in (O1, O2, O3)]}


def fitted(object_id, ep, fit="UNIFORM", body=b"glTF-fake"):
    d = call_dir(ROOM, object_id, ep)
    (d / "fitted.glb").write_bytes(body)
    (d / "fit.json").write_text(json.dumps({"fit": fit, "aspect_error": {"w": 0, "h": 0, "d": 0}}))


def test_place_writes_only_the_named_object_backs_up_first(data_home):
    fitted(O2, SAM, "BOX")
    conn, s3 = FakeConn(doc()), FakeS3()
    original = json.loads(json.dumps(conn.doc))
    res = P.place(ROOM, {O2: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    new = conn.doc
    gm = new["capturedObjects"][1]["generatedModel"]
    assert set(gm) == {"key", "source", "fit"} and gm["source"] == "SAM3D" and gm["fit"] == "BOX"
    assert re.fullmatch(r"gen/[0-9a-f-]{36}/[0-9a-f-]{36}\.glb", gm["key"]) and gm["key"].startswith(f"gen/{ROOM}/")
    for i in (0, 2):
        assert new["capturedObjects"][i] == original["capturedObjects"][i]
    assert {k: v for k, v in new.items() if k != "capturedObjects"} == {k: v for k, v in original.items() if k != "capturedObjects"}
    assert s3.puts == [(gm["key"], b"glTF-fake", "model/gltf-binary")]
    backup = json.loads(open(res["backup"]).read())
    assert backup["document"] == original
    # backup file exists before the UPDATE statement was issued, transaction used
    kinds = [k for k, _, _ in conn.log]
    assert kinds == ["START", "SELECT", "UPDATE", "COMMIT"]
    assert "FOR UPDATE" in conn.log[1][1]


def test_replace_same_file_is_idempotent_and_no_second_upload(data_home):
    fitted(O1, SAM)
    conn, s3 = FakeConn(doc()), FakeS3()
    P.place(ROOM, {O1: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    first = json.loads(json.dumps(conn.doc))
    P.place(ROOM, {O1: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    assert conn.doc == first and len(s3.puts) == 1
    assert [k for k, _, _ in conn.log].count("UPDATE") == 1  # unchanged document is not rewritten


def test_changed_pick_uploads_new_key(data_home):
    fitted(O1, SAM)
    fitted(O1, TRE, body=b"other")
    conn, s3 = FakeConn(doc()), FakeS3()
    P.place(ROOM, {O1: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    P.place(ROOM, {O1: TRE}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    assert conn.doc["capturedObjects"][0]["generatedModel"]["source"] == "TRELLIS2" and len(s3.puts) == 2


def test_refuses_unknown_object_missing_fit_and_rolls_back(data_home):
    conn, s3 = FakeConn(doc()), FakeS3()
    with pytest.raises(ValueError, match="not in the plan"):
        P.place(ROOM, {"nope": SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    with pytest.raises(ValueError, match="gen fit"):
        P.place(ROOM, {O1: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    assert conn.log == [] and s3.puts == []
    fitted(O1, SAM)
    d = doc()
    d["capturedObjects"].pop(0)
    conn = FakeConn(d)
    with pytest.raises(ValueError, match="not in the room document"):
        P.place(ROOM, {O1: SAM}, plan=plan(), conn=conn, s3=s3, out=lambda *_: None)
    assert [k for k, _, _ in conn.log] == ["START", "SELECT", "ROLLBACK"] and s3.puts == []


@pytest.mark.parametrize("dsn", ["postgresql://u:p@localhost:5432/keyif_mobile", "postgresql://u:p@localhost:5432/keyif_m9_catalog",
                                 "postgresql://u:p@db.example.com:5432/keyif_m9", "postgresql://u:p@localhost:5432/keyif"])
def test_cli_refuses_any_dsn_but_loopback_keyif_m9(data_home, dsn, capsys):
    fitted(O1, SAM)
    room_dir(ROOM)
    (room_dir(ROOM) / "plan.json").write_text(json.dumps(plan()))
    touched = []

    class Boom:
        def run(self, *a, **k):
            touched.append(1)

    rc = cli.main(["gen", "place", "--room", ROOM, "--pick", f"{O1}=sam3d", "--room-dsn", dsn], write_conn=Boom(), s3=FakeS3())
    assert rc == 2 and touched == []


def test_cli_place_default_pick_and_alias(data_home):
    for o in (O1, O3):
        fitted(O1 if o == O1 else O3, SAM)
    (room_dir(ROOM) / "plan.json").write_text(json.dumps(plan()))
    conn, s3 = FakeConn(doc()), FakeS3()
    lines = []
    rc = cli.main(["gen", "place", "--room", ROOM], write_conn=conn, s3=s3, out=lines.append)
    assert rc == 0 and [o.get("generatedModel") is not None for o in conn.doc["capturedObjects"]] == [True, False, True]


def test_s3_put_is_signed_with_content_type_and_loopback_only():
    from m9_match import roomdata

    seen = {}

    class R:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b""

    def opener(req, timeout=None):
        seen.update(method=req.get_method(), data=req.data, headers=dict(req.header_items()), url=req.full_url)
        return R()

    s = roomdata.S3Reader("http://127.0.0.1:9000", "bkt", "AK", "SK", opener=opener)
    s.put("gen/a/b.glb", b"abc", "model/gltf-binary")
    assert seen["method"] == "PUT" and seen["data"] == b"abc" and seen["url"] == "http://127.0.0.1:9000/bkt/gen/a/b.glb"
    h = seen["headers"]
    assert h["Content-type"] == "model/gltf-binary" and "content-type" in h["Authorization"] and "Credential=AK/" in h["Authorization"]
    import hashlib

    assert h["X-amz-content-sha256"] == hashlib.sha256(b"abc").hexdigest()
    with pytest.raises(ValueError):
        roomdata.S3Reader("https://s3.amazonaws.com", "b", "k", "s").put("k", b"", "x")


def test_update_bumps_updated_at_so_a_concurrent_api_patch_conflicts(data_home):
    """The API saves with `WHERE updated_at = <value it read>`; without a bump a stale PATCH would overwrite generatedModel."""
    fitted(O2, SAM, "BOX")
    conn = FakeConn(doc())
    P.place(ROOM, {O2: SAM}, plan=plan(), conn=conn, s3=FakeS3(), out=lambda *_: None)
    upd = next(sql for k, sql, _ in conn.log if k == "UPDATE")
    assert "updated_at = GREATEST(" in upd and "updated_at + interval" in upd
