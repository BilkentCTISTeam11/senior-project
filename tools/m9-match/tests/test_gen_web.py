import json
import threading
import urllib.error
import urllib.request

import pytest

from m9_match import cli, review
from m9_match.gen import web
from m9_match.gen.common import call_dir, room_dir

ROOM = "roomx"
SAM = "fal-ai/sam-3/3d-objects"
PLAN = {"room_id": ROOM, "objects": [{"object_id": "o1", "category": "seating.chair", "box": {"w": .5, "h": 1, "d": .5}, "azimuth_bin": 0}], "calls": [], "subset": []}


@pytest.fixture
def srv(data_home):
    room_dir(ROOM)
    (room_dir(ROOM) / "plan.json").write_text(json.dumps(PLAN))
    d = call_dir(ROOM, "o1", SAM)
    (d / "fitted.glb").write_bytes(b"glTFxx")
    (d / "fit.json").write_text(json.dumps({"fit": "UNIFORM", "aspect_error": {"w": .1, "h": 0, "d": -.2}, "fitted_tris": 10, "fitted_bytes": 6, "texture_kind": "none"}))
    (d / "call.json").write_text(json.dumps({"price": 0.02}))
    (room_dir(ROOM) / "o1" / "input.jpg").write_bytes(b"\xff\xd8jpeg")
    s = review.make_server("127.0.0.1", 0)
    t = threading.Thread(target=s.serve_forever, daemon=True)
    t.start()
    yield s
    s.shutdown()
    s.server_close()


def req(s, path, method="GET", data=None, headers=None):
    port = s.server_address[1]
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers={"Host": f"127.0.0.1:{port}", **(headers or {})})

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None

    try:
        with urllib.request.build_opener(NoRedirect).open(r, timeout=5) as resp:
            return resp.status, resp.read(), dict(resp.headers)
    except urllib.error.HTTPError as ex:
        return ex.code, ex.read(), dict(ex.headers)


def test_page_has_pinned_three_csp_and_models(srv):
    code, body, h = req(srv, f"/gen/{ROOM}")
    text = body.decode()
    assert code == 200 and "three@0.170.0" in text and f"/gen/{ROOM}/model/o1/{SAM.replace('/', '__')}" in text and "Bunu seç" in text
    csp = h["Content-Security-Policy"]
    assert "https://cdn.jsdelivr.net" in csp and "sha256-" in csp and "unsafe-inline'" in csp.split("style-src")[1] and "script-src 'self'" in csp
    assert csp.count("script-src") == 1 and "unsafe-eval" not in csp
    assert req(srv, "/gen/static/viewer.js")[0] == 200


def test_model_and_crop_served_with_validation(srv):
    slug = SAM.replace("/", "__")
    code, body, h = req(srv, f"/gen/{ROOM}/model/o1/{slug}")
    assert code == 200 and body == b"glTFxx" and h["Content-Type"] == "model/gltf-binary"
    assert req(srv, f"/gen/{ROOM}/crop/o1")[0] == 200
    for bad in (f"/gen/{ROOM}/model/o1/..%2F..%2Fx", f"/gen/{ROOM}/model/o1/not-an-endpoint", f"/gen/{ROOM}/model/../../etc/{slug}", "/gen/otherroom/model/o1/" + slug, f"/gen/{ROOM}/crop/..%2Fo1", "/gen/%2e%2e"):
        assert req(srv, bad)[0] == 404, bad


def test_symlinked_output_outside_gen_dir_is_not_served(srv, tmp_path, data_home):
    slug = SAM.replace("/", "__")
    f = tmp_path / "secret.glb"
    f.write_bytes(b"secret")
    p = room_dir(ROOM) / "o1" / slug / "fitted.glb"
    p.unlink()
    p.symlink_to(f)
    assert req(srv, f"/gen/{ROOM}/model/o1/{slug}")[0] == 404


def test_pick_is_appended_with_host_and_origin_checks(srv):
    port = srv.server_address[1]
    body = f"room={ROOM}&object=o1&endpoint={SAM}".encode()
    assert req(srv, "/gen/pick", "POST", body, {"Host": "evil.example"})[0] == 403
    assert req(srv, "/gen/pick", "POST", body, {"Origin": "http://evil.example"})[0] == 403
    code, _, h = req(srv, "/gen/pick", "POST", body)
    assert code == 303 and h["Location"].startswith(f"/gen/{ROOM}")
    req(srv, "/gen/pick", "POST", f"room={ROOM}&object=o1&endpoint=".encode())  # "Hiçbiri"
    lines = (room_dir(ROOM) / "picks.jsonl").read_text().splitlines()
    assert [json.loads(x)["endpoint"] for x in lines] == [SAM, None]
    for bad in (f"room={ROOM}&object=zzz&endpoint={SAM}", f"room={ROOM}&object=o1&endpoint=fal-ai/other", "room=..&object=o1&endpoint="):
        assert req(srv, "/gen/pick", "POST", bad.encode())[0] == 400
    assert len((room_dir(ROOM) / "picks.jsonl").read_text().splitlines()) == 2


def test_existing_label_page_keeps_its_strict_csp(srv):
    code, _, h = req(srv, "/")
    assert code == 200 and "cdn" not in h["Content-Security-Policy"] and "script" not in h["Content-Security-Policy"]


def test_dot_segments_and_unknown_endpoint_are_rejected(srv):
    for p in ("/gen/..", "/gen/./", f"/gen/{ROOM}/crop/..", f"/gen/{ROOM}/model/../x"):
        assert req(srv, p)[0] == 404
    code, _, _ = req(srv, "/gen/pick", "POST", b"room=%s&object=o1&endpoint=..%%2F..%%2Fx" % ROOM.encode(), {"Content-Type": "application/x-www-form-urlencoded"})
    assert code == 400


def test_gen_csp_scripts_only_from_the_pinned_three_path(srv):
    csp = req(srv, f"/gen/{ROOM}")[2]["Content-Security-Policy"]
    assert "https://cdn.jsdelivr.net/npm/three@0.170.0/" in csp and "https://cdn.jsdelivr.net " not in csp


def test_yaw_store_latest_and_validation(tmp_path, monkeypatch):
    import pytest
    from m9_match.gen import web
    monkeypatch.setattr(web, "room_dir", lambda room: tmp_path)
    web.append_yaw("r", "o1", 90)
    web.append_yaw("r", "o1", 180)
    web.append_yaw("r", "o2", 0)
    assert web.read_yaws("r") == {"o1": 180, "o2": 0}
    with pytest.raises(ValueError):
        web.append_yaw("r", "o1", 45)
