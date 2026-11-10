"""`gen run`: upload the equal tight crop once per object, submit through the write-ahead ledger, poll, download.

Everything paid goes through Ledger.begin() first. Tests use a fake client; nothing here talks to fal unless a real FalClient is
passed in by the CLI.
"""
from __future__ import annotations

import hashlib
import io
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit

from .common import call_dir, endpoint_slug, read_json, room_dir, safe, write_json, write_private
from .fal import FalError, FalHttpError
from .ledger import Ledger, LedgerRefused

MARGIN = 0.03
MAX_POLL_S = 15 * 60
MAX_IN_FLIGHT = 4
INPUT_MAX_AGE_S = 5 * 24 * 3600
SEED = 1234
SAM3 = "fal-ai/sam-3/3d-objects"
TRELLIS = "fal-ai/trellis-2"
HUNYUAN = "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d"


def prepare_input(jpeg: bytes, box_in_crop, margin: float = MARGIN) -> tuple[bytes, dict, tuple[int, int]]:
    """The same input for every endpoint: the crop cut to boxInCrop plus a 3 % margin. Returns (jpeg, box_prompt inside it, size)."""
    from PIL import Image

    im = Image.open(io.BytesIO(jpeg))
    im.load()
    im = im.convert("RGB")
    W, H = im.size
    try:
        x, y, w, h = (float(v) for v in box_in_crop)
        if w <= 0 or h <= 0:
            raise ValueError
    except (TypeError, ValueError):
        x, y, w, h = 0.0, 0.0, 1.0, 1.0
    l, t, r, b = x * W, y * H, (x + w) * W, (y + h) * H
    mx, my = (r - l) * margin, (b - t) * margin
    cl, ct, cr, cb = max(0, int(l - mx)), max(0, int(t - my)), min(W, int(r + mx + 0.999)), min(H, int(b + my + 0.999))
    if cr - cl < 16 or cb - ct < 16:
        cl, ct, cr, cb = 0, 0, W, H
    out = im.crop((cl, ct, cr, cb))
    buf = io.BytesIO()
    out.save(buf, "JPEG", quality=95)
    prompt = {"x_min": max(0, int(l) - cl), "y_min": max(0, int(t) - ct), "x_max": min(out.size[0], int(r + 0.999) - cl), "y_max": min(out.size[1], int(b + 0.999) - ct)}
    if prompt["x_max"] <= prompt["x_min"] or prompt["y_max"] <= prompt["y_min"]:
        prompt = {"x_min": 0, "y_min": 0, "x_max": out.size[0], "y_max": out.size[1]}
    return buf.getvalue(), prompt, out.size


def build_payload(endpoint: str, image_url: str, box_prompt: dict, mask_url: str | None = None) -> dict:
    if endpoint == SAM3:
        if mask_url:  # input v2: the SAM 2.1 object mask replaces the box prompt
            return {"image_url": image_url, "mask_urls": [mask_url], "export_textured_glb": True, "seed": SEED}
        return {"image_url": image_url, "box_prompts": [dict(box_prompt, object_id=1)], "export_textured_glb": True, "seed": SEED}
    if endpoint == TRELLIS:
        return {"image_url": image_url, "resolution": 512, "seed": SEED}
    if endpoint == HUNYUAN:
        return {"input_image_url": image_url, "enable_pbr": False}
    raise LedgerRefused(f"unknown endpoint {endpoint!r}")


class ConsentRefused(LedgerRefused):
    """The crop owner has no current OBJECT_PHOTOS_GEN consent (or it could not be checked): nothing is uploaded or submitted."""


class Runner:
    def __init__(self, room_id: str, plan: dict, *, client, ledger: Ledger, crop_source, gen_consent=None, retry: set[str] | None = None, only: str | None = None, variant: str = "",
                 workers: int = MAX_IN_FLIGHT, poll_interval: float = 3.0, max_poll: float = MAX_POLL_S, clock=time.time, sleep=time.sleep, out=print):
        self.room_id, self.plan, self.client, self.ledger, self.crops = safe(room_id), plan, client, ledger, crop_source
        self.retry, self.only, self.variant = retry or set(), only, variant
        self.workers = max(1, min(int(workers), MAX_IN_FLIGHT))
        self.poll_interval, self.max_poll, self.clock, self.sleep, self.out = poll_interval, max_poll, clock, sleep, out
        self._input_locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()
        self.results: list[dict] = []
        # M9-3b BLOCK 2: room_id -> bool, True only when the crop owner has a current OBJECT_PHOTOS_GEN row. None = no check wired = refuse.
        self.gen_consent = gen_consent
        self.consent_refused = 0

    def _require_consent(self) -> None:
        """Called before anything leaves the machine (upload, submit). Fail closed; a refusal is counted and logged without ids."""
        try:
            ok = bool(self.gen_consent is not None and self.gen_consent(self.room_id))
        except Exception:
            ok = False
        if not ok:
            with self._guard:
                self.consent_refused += 1
                n = self.consent_refused
            self.out(f"consent refused: {n} call(s) not sent (no current OBJECT_PHOTOS_GEN consent for the crop owner)")
            raise ConsentRefused("the crop owner has no current OBJECT_PHOTOS_GEN consent: nothing was sent to fal.ai")

    # -- inputs ------------------------------------------------------------------------------------------------------
    def _object(self, oid: str) -> dict:
        return next(o for o in self.plan["objects"] if o["object_id"] == oid)

    def ensure_input_v2(self, oid: str) -> dict:
        """Input v2: enhanced crop + SAM 2.1 mask (built offline, then uploaded once; free)."""
        from .enhance import write_v2_files

        self._require_consent()
        with self._guard:
            lock = self._input_locks.setdefault(oid + "@v2", threading.Lock())
        with lock:
            d = room_dir(self.room_id) / safe(oid)
            d.mkdir(mode=0o700, exist_ok=True)
            meta = read_json(d / "input_v2.json")
            if meta and meta.get("file_url") and self.clock() - float(meta.get("uploaded_at") or 0) < INPUT_MAX_AGE_S:
                return meta
            if not (meta and (d / "input_v2.jpg").is_file() and hashlib.sha256((d / "input_v2.jpg").read_bytes()).hexdigest() == meta.get("sha256")):
                if (d / "input.jpg").is_file():
                    base = (d / "input.jpg").read_bytes()
                else:
                    o = self._object(oid)
                    body = self.crops.get(o["crop_key"])
                    if hashlib.sha256(body).hexdigest() != o["crop_sha256"]:
                        raise RuntimeError(f"crop for {oid}: sha256 differs from the database row")
                    base = prepare_input(body, o.get("box_in_crop"))[0]
                meta = write_v2_files(d, base)
            t0 = self.clock()
            meta["file_url"] = self.client.upload((d / "input_v2.jpg").read_bytes(), "image/jpeg", f"{oid}-v2.jpg")
            meta["mask_url"] = self.client.upload((d / "mask_v2.png").read_bytes(), "image/png", f"{oid}-v2-mask.png") if meta.get("mask_used") and (d / "mask_v2.png").is_file() else None
            meta.update({"upload_s": round(self.clock() - t0, 3), "uploaded_at": self.clock()})
            write_json(d / "input_v2.json", meta)
            return meta

    def ensure_input(self, oid: str) -> dict:
        if self.variant == "v2":
            return self.ensure_input_v2(oid)
        self._require_consent()
        with self._guard:
            lock = self._input_locks.setdefault(oid, threading.Lock())
        with lock:
            d = room_dir(self.room_id) / safe(oid)
            d.mkdir(mode=0o700, exist_ok=True)
            meta = read_json(d / "input.json")
            if meta and meta.get("file_url") and self.clock() - float(meta.get("uploaded_at") or 0) < INPUT_MAX_AGE_S:
                return meta  # an older upload is near the 7-day expiry set at upload time: upload again (free) rather than pay for a dead URL
            o = self._object(oid)
            body = self.crops.get(o["crop_key"])
            if hashlib.sha256(body).hexdigest() != o["crop_sha256"]:
                raise RuntimeError(f"crop for {oid}: sha256 differs from the database row")
            jpeg, prompt, size = prepare_input(body, o.get("box_in_crop"))
            write_private(d / "input.jpg", jpeg)
            t0 = self.clock()
            url = self.client.upload(jpeg, "image/jpeg", f"{oid}.jpg")
            meta = {"file_url": url, "box_prompt": prompt, "size": list(size), "sha256": hashlib.sha256(jpeg).hexdigest(), "upload_s": round(self.clock() - t0, 3), "uploaded_at": self.clock()}
            write_json(d / "input.json", meta)
            return meta

    # -- one call ----------------------------------------------------------------------------------------------------
    def run_call(self, oid: str, endpoint: str) -> dict:
        key = f"{oid}={endpoint}" + (f"@{self.variant}" if self.variant else "")
        rec: dict = {"object_id": oid, "endpoint": endpoint, **({"variant": self.variant} if self.variant else {})}
        try:
            self._require_consent()  # before the ledger too: a refused call reserves nothing
            inp = self.ensure_input(oid)
            payload = build_payload(endpoint, inp["file_url"], inp["box_prompt"], inp.get("mask_url"))
            action, call = self.ledger.begin(oid, endpoint, payload, retry=(key in self.retry), variant=self.variant)
        except LedgerRefused as ex:
            return {**rec, "status": "refused", "error": str(ex)}
        except (FalError, RuntimeError, OSError) as ex:
            return {**rec, "status": "error", "error": self.client.redact(ex)}
        if action == "done":
            return {**rec, "status": "already-done", "request_id": call.request_id}
        t_submit = self.clock()
        if action == "submit":
            try:
                urls = self.client.submit(endpoint, payload)
            except FalHttpError as ex:
                if ex.status in (502, 503, 504):  # a gateway error may hide an accepted request: stay pending-unknown
                    return {**rec, "status": "pending-unknown", "error": self.client.redact(ex)}
                # answered with an error by fal itself (4xx, 500): nothing was accepted, nothing is billed
                self.ledger.release(call.id, f"HTTP {ex.status} on submit")
                return {**rec, "status": "released", "error": self.client.redact(ex)}
            except FalError as ex:  # no answer: fal may have accepted it; keep the reservation (pending-unknown)
                return {**rec, "status": "pending-unknown", "error": self.client.redact(ex)}
            self.ledger.submitted(call.id, urls["request_id"], {k: urls[k] for k in ("status_url", "response_url", "cancel_url")})
            call.request_id, call.urls = urls["request_id"], urls
        else:
            self.out(f"resume {oid[:8]} {endpoint} request {call.request_id}")
            t_submit = call.submitted_ts or t_submit
        return {**rec, **self._poll_and_fetch(call, inp, t_submit)}

    def _poll_and_fetch(self, call, inp: dict, t_submit: float) -> dict:
        rid, urls = call.request_id, call.urls
        t_first_run = None
        last = "IN_QUEUE"
        deadline = self.clock() + self.max_poll
        st: dict = {}
        while True:
            try:
                st = self.client.status(urls["status_url"])
            except FalHttpError as ex:
                if ex.status in (429, 500, 502, 503, 504):
                    st = {}
                else:
                    self.ledger.finish(call.id, False, {"request_id": rid, "error": self.client.redact(ex)})
                    return {"status": "failed", "request_id": rid, "error": self.client.redact(ex)}
            except FalError:
                st = {}
            last = st.get("status") or last
            if last == "IN_PROGRESS" and t_first_run is None:
                t_first_run = self.clock()
            if last == "COMPLETED":
                break
            if self.clock() >= deadline:
                return self._timeout(call, last, rid, urls)
            self.sleep(self.poll_interval)
        t_done = self.clock()
        if st.get("error"):
            info = {"request_id": rid, "error": self.client.redact(st.get("error")), "error_type": st.get("error_type")}
            self.ledger.finish(call.id, False, info)  # stays counted: fal may bill a failed run
            return {"status": "failed", **info}
        try:
            result = self.client.result(urls["response_url"])
            t_dl0 = self.clock()
            files, nbytes = self._download(call, result)
        except (FalError, OSError, ValueError) as ex:
            info = {"request_id": rid, "error": self.client.redact(ex)}
            self.ledger.finish(call.id, False, info)
            return {"status": "failed", **info}
        t_end = self.clock()
        inf = (st.get("metrics") or {}).get("inference_time")
        meta = {
            "status": "ok", "request_id": rid, "endpoint": call.endpoint, "variant": call.variant, "price": call.price, "params": call.params, "seed": call.params.get("seed"),
            "t_submit": t_submit, "t_first_in_progress": t_first_run, "t_completed": t_done, "t_downloaded": t_end,
            "queue_wait_s": None if t_first_run is None else round(t_first_run - t_submit, 3),
            "run_s": None if inf is None else round(float(inf), 3), "poll_to_complete_s": round(t_done - t_submit, 3), "download_s": round(t_end - t_dl0, 3),
            "bytes": nbytes, "files": files, "upload_s": inp.get("upload_s"), "ts_input_uploaded": inp.get("uploaded_at"),
        }
        write_json(call_dir(self.room_id, call.object_id, call.endpoint, call.variant) / "call.json", meta)
        self.ledger.finish(call.id, True, {"request_id": rid, "bytes": nbytes})
        return meta

    def _timeout(self, call, last: str, rid: str, urls: dict) -> dict:
        info = {"request_id": rid, "error": f"no result after {self.max_poll:.0f} s (last status {last})"}
        if last == "IN_QUEUE":
            code, _ = self.client.cancel(urls["cancel_url"])
            if code == 200:  # removed from the queue before running: not billed
                self.ledger.release(call.id, "cancelled while IN_QUEUE after poll timeout")
                return {"status": "released", **info, "cancelled": True}
        self.ledger.finish(call.id, False, {**info, "counted": True})  # a running request is billed and stays counted
        return {"status": "timeout", **info}

    def _download(self, call, result: dict) -> tuple[list[dict], int]:
        d = call_dir(self.room_id, call.object_id, call.endpoint, call.variant)
        write_json(d / "result.json", _scrub(result))
        wanted = pick_outputs(call.endpoint, result)
        if not wanted:
            raise ValueError("fal result contains no model file")
        files, total = [], 0
        for role, url, name in wanted:
            data = self.client.download(url)
            write_private(d / name, data)
            files.append({"role": role, "file": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
            total += len(data)
        return files, total


def _scrub(result: dict) -> dict:
    return json.loads(json.dumps(result, default=str))


def _safe_name(name: str | None, default: str) -> str:
    base = Path(urlsplit(name or "").path).name if name else ""
    base = "".join(ch for ch in base if ch.isalnum() or ch in "._-")[:80]
    return base if base and not base.startswith(".") else default


def pick_outputs(endpoint: str, result: dict) -> list[tuple[str, str, str]]:
    """[(role, url, local file name)]. GLB when the endpoint gives one, else OBJ + MTL + texture (Hunyuan)."""
    def furl(f):
        return f.get("url") if isinstance(f, dict) and isinstance(f.get("url"), str) else None

    out = []
    if endpoint == HUNYUAN:
        mu = result.get("model_urls") or {}
        glb = furl(mu.get("glb"))
        if glb:
            return [("model", glb, "model.glb")]
        mg = result.get("model_glb")
        name = (mg or {}).get("file_name", "") if isinstance(mg, dict) else ""
        if furl(mg) and name.lower().endswith(".glb"):
            return [("model", furl(mg), "model.glb")]
        obj = furl(mu.get("obj")) or furl(mg)
        if obj:
            out.append(("model", obj, "model.obj"))
            mtl = furl(mu.get("mtl")) or furl(result.get("material_mtl"))
            tex = mu.get("texture") or result.get("texture")
            if mtl:
                out.append(("mtl", mtl, "model.mtl"))
            if furl(tex):
                out.append(("texture", furl(tex), _safe_name((tex or {}).get("file_name"), "texture.png")))
        return out
    f = result.get("model_glb")
    if furl(f):
        out.append(("model", furl(f), "model.glb"))
    return out


def run_plan(runner: Runner, objects_endpoints: list[tuple[str, str]]) -> list[dict]:
    """Run the calls with at most `workers` in flight; the first-submit time starts the room clock."""
    t0 = runner.clock()
    with ThreadPoolExecutor(max_workers=runner.workers) as ex:
        futs = [ex.submit(runner.run_call, o, e) for o, e in objects_endpoints]
        results = [f.result() for f in futs]
    summary = {"first_submit_at": t0, "finished_at": runner.clock(), "wall_s": round(runner.clock() - t0, 3), "workers": runner.workers, "calls": results}
    prev = read_json(room_dir(runner.room_id) / "run-summary.json", {"runs": []})
    prev["runs"].append(summary)
    write_json(room_dir(runner.room_id) / "run-summary.json", prev)
    return results
