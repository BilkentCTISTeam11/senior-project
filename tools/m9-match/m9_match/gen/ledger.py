"""Write-ahead spend ledger (spec: Prices / hard guard).

One JSON line per event in <gen>/ledger.jsonl, guarded by an flock on ledger.lock so concurrent workers (threads or processes)
never over-commit. Order of events for a call: reserve (price committed) -> submitted (request id persisted) -> done|failed,
or reserve -> released (not spend: 429/5xx, rejected, cancelled while queued). A reserve with neither submitted nor released is
`pending-unknown` (crash between submit and persist): it stays counted and blocks resubmission until a human appends a
`submitted` (found the request in fal's dashboard) or `released` (confirmed nothing was accepted) event by hand.
"""
from __future__ import annotations

import contextlib
import fcntl
import json
import os
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

BUDGET = 2.00
EPS = 1e-9

# price per call and the only parameter sets that may be submitted
ENDPOINTS: dict[str, dict] = {
    "fal-ai/sam-3/3d-objects": {"price": 0.02, "allowed": {"image_url", "box_prompts", "mask_urls", "export_textured_glb", "seed"}, "required": {"image_url"}, "one_of": {"box_prompts", "mask_urls"}, "fixed": {"export_textured_glb": True}},
    "fal-ai/trellis-2": {"price": 0.25, "allowed": {"image_url", "resolution", "seed"}, "required": {"image_url", "resolution"}, "fixed": {"resolution": 512}},
    "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d": {"price": 0.225, "allowed": {"input_image_url", "enable_pbr"}, "required": {"input_image_url", "enable_pbr"}, "fixed": {"enable_pbr": False}},
}


class LedgerRefused(Exception):
    pass


class KillSwitch(LedgerRefused):
    """The STOP file (next to the ledger) exists or M9_GEN_STOP is set: no new reservation, hence no new paid submit."""


def kill_switch_reason(ledger_path) -> str | None:
    stop = Path(ledger_path).with_name("STOP")
    if stop.exists():
        return f"kill switch: {stop} exists (remove it to allow new submits)"
    if os.environ.get("M9_GEN_STOP", "") not in ("", "0"):
        return "kill switch: M9_GEN_STOP is set"
    return None


def validate_call(endpoint: str, params: dict) -> float:
    spec = ENDPOINTS.get(endpoint)
    if spec is None:
        raise LedgerRefused(f"endpoint {endpoint!r} is not in the whitelist")
    extra = set(params) - spec["allowed"]
    if extra:
        raise LedgerRefused(f"parameters not allowed for {endpoint}: {sorted(extra)}")
    missing = spec["required"] - set(params)
    if missing:
        raise LedgerRefused(f"missing parameters for {endpoint}: {sorted(missing)}")
    one_of = spec.get("one_of")
    if one_of and len(one_of & set(params)) != 1:
        raise LedgerRefused(f"{endpoint}: exactly one of {sorted(one_of)} is required")
    for k, v in spec["fixed"].items():
        if params.get(k) != v or type(params.get(k)) is not type(v):
            raise LedgerRefused(f"{endpoint}: {k} must be {v!r}")
    return spec["price"]


@dataclass
class Call:
    id: str
    object_id: str
    endpoint: str
    price: float
    params: dict = field(default_factory=dict)
    state: str = "pending-unknown"  # pending-unknown | submitted | released | done | failed
    request_id: str | None = None
    urls: dict = field(default_factory=dict)
    info: dict = field(default_factory=dict)
    submitted_ts: float | None = None
    variant: str = ""
    reserved_ts: float | None = None

    @property
    def counted(self) -> bool:
        return self.state != "released"


def _fold(events: list[dict]) -> dict[str, Call]:
    calls: dict[str, Call] = {}
    for e in events:
        ev = e["event"]
        if ev == "reserve":
            calls[e["id"]] = Call(e["id"], e["object_id"], e["endpoint"], float(e["price"]), e.get("params") or {}, variant=e.get("variant") or "", reserved_ts=e.get("ts"))
            continue
        c = calls.get(e["id"])
        if c is None:
            continue
        if ev == "submitted":
            c.state, c.request_id, c.urls, c.submitted_ts = "submitted", e["request_id"], e.get("urls") or {}, e.get("ts")
        elif ev == "released":
            c.state, c.info = "released", {"reason": e.get("reason")}
        elif ev in ("done", "failed"):
            c.state, c.info = ev, e.get("info") or {}
    return calls


class Ledger:
    def __init__(self, path: Path, budget: float = BUDGET, now=time.time):
        self.path, self.budget, self._now = Path(path), budget, now
        self.lock_path = self.path.with_name(self.path.name + ".lock")
        # Extra refusals evaluated inside begin() under the same lock, AFTER the base rules: callables (calls, price, now, object_id) that
        # raise LedgerRefused. `gen watch` adds the per-room and the daily cap here; they can only make begin() stricter.
        self.guards: list = []

    @contextlib.contextmanager
    def _locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.lock_path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def _events(self) -> list[dict]:
        if not self.path.is_file():
            return []
        return [json.loads(x) for x in self.path.read_text(encoding="utf-8").splitlines() if x.strip()]

    def _append(self, rec: dict) -> None:
        rec = {"ts": self._now(), **rec}
        fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

    def calls(self) -> dict[str, Call]:
        with self._locked():
            return _fold(self._events())

    def peek(self) -> dict[str, Call]:
        """Read-only view for dry runs: no lock file, no directory, nothing created."""
        return _fold(self._events())

    def committed(self) -> float:
        return round(sum(c.price for c in self.calls().values() if c.counted), 6)

    def begin(self, object_id: str, endpoint: str, params: dict, retry: bool = False, variant: str = "") -> tuple[str, Call]:
        """Decide what to do for (object, endpoint, variant) and, for a new call, reserve the price BEFORE anything is submitted.

        Returns ("submit", call) with the reservation written, ("resume", call) for a persisted request id, or ("done", call).
        Raises LedgerRefused otherwise.
        """
        price = validate_call(endpoint, params)
        if variant not in ("", "v2") or (variant and endpoint != "fal-ai/sam-3/3d-objects"):
            raise LedgerRefused(f"variant {variant!r} is not allowed for {endpoint}")
        with self._locked():
            calls = _fold(self._events())
            mine = [c for c in calls.values() if c.object_id == object_id and c.endpoint == endpoint and c.variant == variant and c.counted]
            if any(c.state == "pending-unknown" for c in mine):
                raise LedgerRefused(f"{object_id}/{endpoint}{'@' + variant if variant else ''}: pending-unknown reservation; resolve it by hand in {self.path}")
            live = [c for c in mine if c.state == "submitted"]
            if live:
                return "resume", live[-1]
            if mine and not retry:
                last = mine[-1]
                if last.state == "done":
                    return "done", last
                raise LedgerRefused(f"{object_id}/{endpoint}{'@' + variant if variant else ''}: already paid once ({last.state}); pass --retry {object_id}={endpoint}{'@' + variant if variant else ''} to pay again")
            why = kill_switch_reason(self.path)
            if why:
                raise KillSwitch(why)
            committed = sum(c.price for c in calls.values() if c.counted)
            if committed + price > self.budget + EPS:
                raise LedgerRefused(f"budget: reserved+spent ${committed:.3f} + ${price:.3f} would exceed ${self.budget:.2f}")
            for guard in self.guards:
                guard(calls, price, self._now(), object_id)
            cid = uuid.uuid4().hex
            self._append({"event": "reserve", "id": cid, "object_id": object_id, "endpoint": endpoint, "price": price, "params": _public_params(params), **({"variant": variant} if variant else {})})
            return "submit", Call(cid, object_id, endpoint, price, params, "pending-unknown", variant=variant)

    def submitted(self, call_id: str, request_id: str, urls: dict) -> None:
        with self._locked():
            self._append({"event": "submitted", "id": call_id, "request_id": request_id, "urls": urls})

    def release(self, call_id: str, reason: str) -> None:
        with self._locked():
            self._append({"event": "released", "id": call_id, "reason": reason})

    def finish(self, call_id: str, ok: bool, info: dict) -> None:
        with self._locked():
            self._append({"event": "done" if ok else "failed", "id": call_id, "info": info})


def _public_params(params: dict) -> dict:
    """The ledger keeps the parameters but not the (signed, short-lived) image URL."""
    return {k: ("<uploaded>" if k in ("image_url", "input_image_url", "mask_urls") else v) for k, v in params.items()}


def day_start(now: float) -> float:
    """Local midnight before `now` (the daily cap resets with the owner's day)."""
    t = time.localtime(now)
    return time.mktime((t.tm_year, t.tm_mon, t.tm_mday, 0, 0, 0, 0, 0, -1))


def room_cap_guard(object_ids, cap: float):
    ids = set(object_ids)

    def guard(calls, price, now, object_id):
        if object_id not in ids:
            return
        spent = sum(c.price for c in calls.values() if c.counted and c.object_id in ids)
        if spent + price > cap + EPS:
            raise LedgerRefused(f"room cap: ${spent:.3f} already committed for this room + ${price:.3f} would exceed ${cap:.2f}")

    return guard


def daily_cap_guard(cap: float):
    def guard(calls, price, now, object_id):
        since = day_start(now)
        spent = sum(c.price for c in calls.values() if c.counted and (c.reserved_ts or 0) >= since)
        if spent + price > cap + EPS:
            raise LedgerRefused(f"daily cap: ${spent:.3f} committed today + ${price:.3f} would exceed ${cap:.2f}")

    return guard
