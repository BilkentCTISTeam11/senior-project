import hashlib
import json
import threading

import pytest

from m9_match.gen import runner as R
from m9_match.gen.common import call_dir, read_json
from m9_match.gen.fal import FalError, FalHttpError
from m9_match.gen.ledger import Ledger

from conftest import solid_jpeg

SAM, TRE, HUN = R.SAM3, R.TRELLIS, R.HUNYUAN


class Clock:
    def __init__(self):
        self.t = 1000.0
        self.lock = threading.Lock()

    def __call__(self):
        with self.lock:
            return self.t

    def sleep(self, s):
        with self.lock:
            self.t += s


class FakeClient:
    def __init__(self, clock, statuses=("IN_QUEUE", "IN_PROGRESS", "COMPLETED"), submit_error=None, result=None):
        self.clock, self.statuses, self.submit_error = clock, list(statuses), submit_error
        self.calls, self.uploads, self.cancelled, self.n = [], 0, 0, 0
        self.result_body = result
        self.cancel_code = 200
        self.lock = threading.Lock()
        self.active = self.max_active = 0

    def redact(self, t):
        return str(t)

    def upload(self, data, ct, name):
        self.uploads += 1
        return f"https://v3.fal.media/files/{name}"

    def submit(self, endpoint, payload):
        if self.submit_error:
            raise self.submit_error
        with self.lock:
            self.n += 1
            n = self.n
            self.calls.append((endpoint, payload))
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        base = f"https://queue.fal.run/{endpoint}/requests/r{n}"
        return {"request_id": f"r{n}", "status_url": base + "/status", "response_url": base, "cancel_url": base + "/cancel"}

    def status(self, url):
        with self.lock:
            s = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        out = {"status": s}
        if s == "COMPLETED":
            out["metrics"] = {"inference_time": 12.5}
            with self.lock:
                self.active -= 1
        return out

    def result(self, url):
        return self.result_body or {"model_glb": {"url": "https://v3.fal.media/files/m.glb", "file_name": "m.glb"}}

    def cancel(self, url):
        self.cancelled += 1
        return self.cancel_code, {}

    def download(self, url):
        return b"glTF" + url.encode()


class Crops:
    def __init__(self, jpeg):
        self.jpeg = jpeg

    def get(self, key):
        return self.jpeg


def make(data_home, client, clock, **kw):
    jpeg = solid_jpeg(size=(200, 160))
    plan = {"room_id": "room1", "objects": [{"object_id": f"o{i}", "crop_key": "k", "crop_sha256": hashlib.sha256(jpeg).hexdigest(), "box_in_crop": [0.1, 0.1, 0.8, 0.8]} for i in range(4)]}
    led = Ledger(data_home / "gen" / "ledger.jsonl", now=clock)
    kw.setdefault("gen_consent", lambda room: True)
    return R.Runner("room1", plan, client=client, ledger=led, crop_source=Crops(jpeg), clock=clock, sleep=clock.sleep, poll_interval=2, **kw), led


def test_prepare_input_is_tight_with_three_percent_margin_and_box_prompt():
    jpeg = solid_jpeg(size=(400, 300))
    out, prompt, size = R.prepare_input(jpeg, [0.1, 0.2, 0.5, 0.5])
    # box = 200 x 150 px; margin 3 % = 6 x 4.5 px each side
    assert abs(size[0] - 212) <= 2 and abs(size[1] - 159) <= 2
    assert 5 <= prompt["x_min"] <= 7 and 3 <= prompt["y_min"] <= 6 and abs(prompt["x_max"] - (size[0] - 6)) <= 2


def test_prepare_input_falls_back_to_whole_crop():
    _, prompt, size = R.prepare_input(solid_jpeg(size=(100, 80)), None)
    assert size == (100, 80) and prompt == {"x_min": 0, "y_min": 0, "x_max": 100, "y_max": 80}


def test_payloads_match_the_whitelist_and_equal_input():
    for ep in (SAM, TRE, HUN):
        from m9_match.gen.ledger import validate_call

        validate_call(ep, R.build_payload(ep, "https://u", {"x_min": 1, "y_min": 1, "x_max": 9, "y_max": 9}))
    assert R.build_payload(SAM, "u", {"x_min": 1, "y_min": 2, "x_max": 3, "y_max": 4})["box_prompts"] == [{"x_min": 1, "y_min": 2, "x_max": 3, "y_max": 4, "object_id": 1}]


def test_full_call_records_times_and_files_and_uploads_once(data_home):
    clock = Clock()
    cl = FakeClient(clock)
    run, led = make(data_home, cl, clock)
    res = R.run_plan(run, [("o0", SAM), ("o0", TRE)])
    assert [r["status"] for r in res] == ["ok", "ok"] and cl.uploads == 1  # same uploaded input for both endpoints
    meta = read_json(call_dir("room1", "o0", SAM) / "call.json")
    assert meta["run_s"] == 12.5 and meta["queue_wait_s"] is not None and meta["bytes"] > 0 and meta["files"][0]["file"] == "model.glb"
    assert (call_dir("room1", "o0", SAM) / "model.glb").stat().st_mode & 0o777 == 0o600
    assert led.committed() == 0.27
    assert (cl.calls[0][1]["image_url"] == cl.calls[1][1]["image_url"])


def test_resume_does_not_resubmit(data_home):
    clock = Clock()
    cl = FakeClient(clock)
    run, led = make(data_home, cl, clock)
    _, c = led.begin("o0", SAM, R.build_payload(SAM, "u", {"x_min": 0, "y_min": 0, "x_max": 5, "y_max": 5}))
    base = "https://queue.fal.run/fal-ai/sam-3/3d-objects/requests/old"
    led.submitted(c.id, "old", {"status_url": base + "/status", "response_url": base, "cancel_url": base + "/cancel"})
    res = run.run_call("o0", SAM)
    assert res["status"] == "ok" and res["request_id"] == "old" and cl.calls == []


def test_rerun_after_success_is_a_noop(data_home):
    clock = Clock()
    cl = FakeClient(clock)
    run, _ = make(data_home, cl, clock)
    run.run_call("o0", SAM)
    assert run.run_call("o0", SAM)["status"] == "already-done" and len(cl.calls) == 1


def test_submit_5xx_and_429_release_the_reservation(data_home):
    for code in (429, 500):
        clock = Clock()
        cl = FakeClient(clock, submit_error=FalHttpError(code, f"HTTP {code}"))
        run, led = make(data_home, cl, clock)
        res = run.run_call("o1", TRE)
        assert res["status"] == "released" and led.committed() == 0
        cl.submit_error = None
        assert run.run_call("o1", TRE)["status"] == "ok"  # free to submit again without --retry
        (data_home / "gen" / "ledger.jsonl").unlink()


def test_gateway_error_on_submit_stays_pending_unknown(data_home):
    for code in (502, 503, 504):
        clock = Clock()
        cl = FakeClient(clock, submit_error=FalHttpError(code, f"HTTP {code}"))
        run, led = make(data_home, cl, clock)
        assert run.run_call("o1", TRE)["status"] == "pending-unknown"
        cl.submit_error = None
        assert run.run_call("o1", TRE)["status"] == "refused" and led.committed() == 0.25
        (data_home / "gen" / "ledger.jsonl").unlink()


def test_transport_failure_leaves_pending_unknown_and_blocks(data_home):
    clock = Clock()
    cl = FakeClient(clock, submit_error=FalError("timed out"))
    run, led = make(data_home, cl, clock)
    assert run.run_call("o1", TRE)["status"] == "pending-unknown"
    cl.submit_error = None
    res = run.run_call("o1", TRE)
    assert res["status"] == "refused" and "pending-unknown" in res["error"] and led.committed() == 0.25


def test_poll_timeout_in_queue_cancels_and_releases(data_home):
    clock = Clock()
    cl = FakeClient(clock, statuses=("IN_QUEUE",))
    run, led = make(data_home, cl, clock, max_poll=60)
    res = run.run_call("o2", HUN)
    assert res["status"] == "released" and cl.cancelled == 1 and led.committed() == 0


def test_poll_timeout_while_running_is_not_cancelled_and_stays_counted(data_home):
    clock = Clock()
    cl = FakeClient(clock, statuses=("IN_PROGRESS",))
    run, led = make(data_home, cl, clock, max_poll=60)
    res = run.run_call("o2", HUN)
    assert res["status"] == "timeout" and cl.cancelled == 0 and led.committed() == 0.225
    assert run.run_call("o2", HUN)["status"] == "refused"  # no automatic resubmit


def test_max_poll_defaults_to_fifteen_minutes_and_four_in_flight():
    assert R.MAX_POLL_S == 900 and R.MAX_IN_FLIGHT == 4


def test_at_most_four_in_flight(data_home):
    clock = Clock()
    cl = FakeClient(clock)
    run, _ = make(data_home, cl, clock, workers=99)
    assert run.workers == 4
    R.run_plan(run, [(f"o{i}", SAM) for i in range(4)] * 1)
    assert cl.max_active <= 4


def test_failed_run_stays_counted(data_home):
    clock = Clock()

    class Failing(FakeClient):
        def status(self, url):
            return {"status": "COMPLETED", "error": "boom", "error_type": "x"}

    run, led = make(data_home, Failing(clock), clock)
    assert run.run_call("o0", SAM)["status"] == "failed" and led.committed() == 0.02


def test_hunyuan_obj_outputs_are_downloaded_with_mtl_and_texture():
    res = {"model_glb": {"url": "https://f/m.obj", "file_name": "m.obj"}, "material_mtl": {"url": "https://f/m.mtl"}, "texture": {"url": "https://f/t.png", "file_name": "../t.png"},
           "model_urls": {"obj": {"url": "https://f/m.obj"}, "mtl": {"url": "https://f/m.mtl"}, "texture": {"url": "https://f/t.png", "file_name": "../t.png"}}}
    out = R.pick_outputs(HUN, res)
    assert [(a, c) for a, _, c in out] == [("model", "model.obj"), ("mtl", "model.mtl"), ("texture", "t.png")]
    res["model_urls"]["glb"] = {"url": "https://f/m.glb"}
    assert R.pick_outputs(HUN, res) == [("model", "https://f/m.glb", "model.glb")]


def test_stale_uploaded_input_is_uploaded_again_before_paying(data_home):
    clock = Clock()
    cl = FakeClient(clock)
    run, led = make(data_home, cl, clock)
    run.ensure_input("o0")
    clock.t += 6 * 24 * 3600  # near the 7-day expiry set at upload time
    run.ensure_input("o0")
    assert cl.uploads == 2


def test_no_consent_means_nothing_is_uploaded_or_submitted_and_nothing_is_reserved(data_home):
    """M9-3b BLOCK 2: the gate is before the first upload and before the ledger; refusals are counted and logged without ids."""
    clock = Clock()
    client = FakeClient(clock)
    lines = []
    runner, led = make(data_home, client, clock, gen_consent=lambda room: False, out=lines.append)
    for oid in ("o0", "o1"):
        res = runner.run_call(oid, R.SAM3)
        assert res["status"] == "refused" and "OBJECT_PHOTOS_GEN" in res["error"]
    assert client.uploads == 0 and client.calls == []
    assert led.committed() == 0
    assert runner.consent_refused == 2
    assert any("consent refused: 2" in x for x in lines) and not any("room1" in x for x in lines)


def test_no_check_wired_fails_closed(data_home):
    clock = Clock()
    runner, led = make(data_home, FakeClient(clock), clock, gen_consent=None)
    assert runner.run_call("o0", R.SAM3)["status"] == "refused"


def test_a_failing_consent_check_is_a_refusal(data_home):
    clock = Clock()

    def boom(room):
        raise RuntimeError("db down")

    runner, led = make(data_home, FakeClient(clock), clock, gen_consent=boom)
    assert runner.run_call("o0", R.SAM3)["status"] == "refused"


def test_v2_input_upload_is_gated_too(data_home):
    clock = Clock()
    runner, led = make(data_home, FakeClient(clock), clock, gen_consent=lambda room: False, variant="v2")
    with pytest.raises(R.ConsentRefused):
        runner.ensure_input_v2("o0")


def test_consent_is_read_on_every_call_so_a_withdrawal_applies_at_once(data_home):
    clock = Clock()
    state = {"ok": True}
    runner, led = make(data_home, FakeClient(clock), clock, gen_consent=lambda room: state["ok"])
    assert runner.run_call("o0", R.SAM3)["status"] == "ok"
    state["ok"] = False
    assert runner.run_call("o1", R.SAM3)["status"] == "refused"


def test_has_gen_consent_asks_for_an_active_row_at_the_required_version_read_only():
    from m9_match import roomdata

    class Conn:
        def __init__(self, rows):
            self.rows, self.sql = rows, []

        def run(self, sql, **params):
            self.sql.append((sql, params))
            return self.rows

    yes, no = Conn([[1]]), Conn([])
    assert roomdata.has_gen_consent(yes, "0198f1a2-0000-7000-8000-000000000002") is True
    assert roomdata.has_gen_consent(no, "0198f1a2-0000-7000-8000-000000000002") is False
    sql, params = yes.sql[0]
    assert sql.lstrip().upper().startswith("SELECT") and "OBJECT_PHOTOS_GEN" in sql and "withdrawn_at IS NULL" in sql and "text_version >= :v" in sql
    assert params == {"id": "0198f1a2-0000-7000-8000-000000000002", "v": roomdata.GEN_CONSENT_REQUIRED_VERSION}
    assert roomdata.has_gen_consent(yes, "x; DROP TABLE rooms") is False and len(yes.sql) == 1  # an unsafe id never reaches SQL
