import threading

import pytest

from m9_match.gen import ledger as L
from m9_match.gen.ledger import Ledger, LedgerRefused

SAM = "fal-ai/sam-3/3d-objects"
TRE = "fal-ai/trellis-2"
HUN = "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d"
P_SAM = {"image_url": "u", "box_prompts": [{"x_min": 0, "y_min": 0, "x_max": 5, "y_max": 5}], "export_textured_glb": True, "seed": 1}
P_TRE = {"image_url": "u", "resolution": 512, "seed": 1}
P_HUN = {"input_image_url": "u", "enable_pbr": False}


def led(tmp_path, **kw):
    return Ledger(tmp_path / "gen" / "ledger.jsonl", **kw)


def test_reserve_comes_before_submit_and_counts(tmp_path):
    l = led(tmp_path)
    action, call = l.begin("o1", SAM, P_SAM)
    assert action == "submit" and l.committed() == 0.02
    assert l.calls()[call.id].state == "pending-unknown"  # reserved, nothing submitted yet


@pytest.mark.parametrize("ep,params", [
    ("fal-ai/flux/dev", {"image_url": "u"}),
    (TRE, {**P_TRE, "resolution": 1024}),
    (TRE, {**P_TRE, "resolution": "512"}),
    (TRE, {**P_TRE, "texture_size": 4096}),
    (HUN, {**P_HUN, "enable_pbr": True}),
    (HUN, {"input_image_url": "u"}),
    (SAM, {**P_SAM, "export_textured_glb": False}),
    (SAM, {k: v for k, v in P_SAM.items() if k != "box_prompts"}),
])
def test_unknown_endpoint_or_params_refused(tmp_path, ep, params):
    l = led(tmp_path)
    with pytest.raises(LedgerRefused):
        l.begin("o1", ep, params)
    assert l.committed() == 0


def test_budget_refuses_and_plan_total_fits(tmp_path):
    l = led(tmp_path)
    for i in range(3):
        l.begin(f"t{i}", TRE, P_TRE)
        l.begin(f"h{i}", HUN, P_HUN)
    for i in range(10):
        l.begin(f"s{i}", SAM, P_SAM)
    assert l.committed() == 1.625
    l.begin("t9", TRE, P_TRE)  # 1.875: one retry fits
    with pytest.raises(LedgerRefused, match="budget"):
        l.begin("t10", TRE, P_TRE)  # 2.125
    assert l.committed() == 1.875


def test_duplicate_paid_call_refused_unless_retry(tmp_path):
    l = led(tmp_path)
    _, c = l.begin("o1", TRE, P_TRE)
    l.submitted(c.id, "r1", {})
    l.finish(c.id, False, {"error": "x"})
    with pytest.raises(LedgerRefused, match="already paid"):
        l.begin("o1", TRE, P_TRE)
    action, c2 = l.begin("o1", TRE, P_TRE, retry=True)
    assert action == "submit" and c2.id != c.id and l.committed() == 0.5  # the failed run stays counted


def test_done_call_is_not_resubmitted(tmp_path):
    l = led(tmp_path)
    _, c = l.begin("o1", SAM, P_SAM)
    l.submitted(c.id, "r1", {})
    l.finish(c.id, True, {})
    assert l.begin("o1", SAM, P_SAM)[0] == "done"


def test_restart_resumes_persisted_request_id_without_new_reservation(tmp_path):
    l = led(tmp_path)
    _, c = l.begin("o1", SAM, P_SAM)
    l.submitted(c.id, "req-1", {"status_url": "https://queue.fal.run/x/requests/req-1/status"})
    l2 = led(tmp_path)  # new process
    action, call = l2.begin("o1", SAM, P_SAM)
    assert action == "resume" and call.request_id == "req-1" and call.urls["status_url"].endswith("/status")
    assert l2.committed() == 0.02


def test_pending_unknown_blocks_even_with_retry(tmp_path):
    l = led(tmp_path)
    l.begin("o1", SAM, P_SAM)  # crash right after reserve: no submitted event
    for retry in (False, True):
        with pytest.raises(LedgerRefused, match="pending-unknown"):
            led(tmp_path).begin("o1", SAM, P_SAM, retry=retry)
    assert led(tmp_path).committed() == 0.02  # stays counted


def test_release_frees_the_reservation_and_allows_resubmit(tmp_path):
    l = led(tmp_path)
    _, c = l.begin("o1", HUN, P_HUN)
    l.release(c.id, "HTTP 503 on submit")
    assert l.committed() == 0
    assert l.begin("o1", HUN, P_HUN)[0] == "submit"  # not spend, so no --retry needed


def test_lock_under_concurrency_never_overcommits(tmp_path):
    l = led(tmp_path, budget=1.0)
    results = []

    def worker(i):
        try:
            results.append(Ledger(l.path, budget=1.0).begin(f"o{i}", TRE, P_TRE)[0])
        except LedgerRefused:
            results.append("refused")

    ts = [threading.Thread(target=worker, args=(i,)) for i in range(12)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert results.count("submit") == 4 and results.count("refused") == 8
    assert l.committed() == 1.0
    assert len(l.path.read_text().splitlines()) == 4  # every line complete


def test_ledger_file_is_private_and_hides_image_urls(tmp_path):
    l = led(tmp_path)
    l.begin("o1", SAM, {**P_SAM, "image_url": "https://v3.fal.media/files/secret.jpg"})
    text = l.path.read_text()
    assert "secret.jpg" not in text and (l.path.stat().st_mode & 0o777) == 0o600
