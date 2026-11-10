"""`gen watch`: the unattended full-room pipeline (M9-1c2-b).

Polls keyif_m9 READ-ONLY for rooms of one account whose GEN photos finished uploading, then per new room:
plan (every object with GEN photos) -> download -> enhance (input v2) -> SAM 3D on the best view -> fit -> multi-view texture ->
place -> report. Paid calls go through the write-ahead ledger with two extra caps on top of its rules (per room, per day).

--dry-run reads the database (and the local ledger/state files) and prints the plan and the cap decisions. It never creates a
file, never talks to fal, never writes the database or the asset bucket.
"""
from __future__ import annotations

import contextlib
import datetime as dt
import fcntl
import os
import time
from dataclasses import dataclass
from pathlib import Path

from .. import roomdata
from ..paths import data_root
from .common import call_dir, gen_root, read_json, room_dir, write_json
from .fullplan import SAM3, SAM3_PRICE, build_full_plan, render_full_plan
from .ledger import KillSwitch, Ledger, LedgerRefused, daily_cap_guard, day_start, kill_switch_reason, room_cap_guard

ROOM_CAP_USD = 1.50
DAILY_CAP_USD = 5.00
WATCH_LIFETIME_USD = 10.0  # conservative default backstop for ALL spend in the ledger (--lifetime-usd / M9_GEN_LIFETIME_USD); the trial's $2 cannot hold a $5/day pipeline
QUIET_S = 20.0
POLL_S = 15.0
MAX_ATTEMPTS = 3

READY_SQL = (
    "SELECT r.id, MAX(c.created_at), COUNT(*), COUNT(c.meta) FROM rooms r JOIN users u ON u.id = r.user_id "
    "JOIN room_object_crops c ON c.room_id = r.id WHERE u.email = :email AND r.deleted_at IS NULL AND c.kind = 'GEN' "
    "GROUP BY r.id ORDER BY MAX(c.created_at)"
)
GEN_TIMES_SQL = "SELECT object_ref, \"index\", created_at FROM room_object_crops WHERE room_id = :id AND kind = 'GEN'"


@dataclass
class Candidate:
    room_id: str
    last_upload: float  # epoch of the newest GEN crop row
    crops: int
    with_manifest: int


class Stopped(Exception):
    """Kill switch hit mid-room: the room is neither done nor failed; it is picked up again once the switch is removed."""


def lifetime_usd(a=None) -> float:
    v = getattr(a, "lifetime_usd", None)
    if v is None:
        v = float(os.environ.get("M9_GEN_LIFETIME_USD") or WATCH_LIFETIME_USD)
    if not (0 < float(v) < 1000):
        raise ValueError(f"lifetime budget {v!r} is not sensible")
    return float(v)


@contextlib.contextmanager
def single_instance():
    """Two watch processes on one data dir would race on state and rooms: the second one refuses to start."""
    gen_root()
    fd = os.open(peek_root() / "watch.lock", os.O_RDWR | os.O_CREAT, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise LedgerRefused("another `gen watch` already runs on this data directory") from None
        yield
    finally:
        os.close(fd)


def peek_root() -> Path:
    """<data>/gen WITHOUT creating it (dry runs must not touch the disk)."""
    return data_root() / "gen"


def state_path() -> Path:
    return peek_root() / "watch-state.json"


def load_state() -> dict:
    return read_json(state_path(), {"done": {}, "failed": {}, "refused": {}})


def save_state(st: dict) -> None:
    gen_root()
    write_json(state_path(), st)


def _epoch(v) -> float:
    if isinstance(v, dt.datetime):
        return (v.replace(tzinfo=dt.timezone.utc) if v.tzinfo is None else v).timestamp()
    return dt.datetime.fromisoformat(str(v)).replace(tzinfo=dt.timezone.utc).timestamp()


def find_candidates(conn, owner_email: str, now: float, quiet_s: float = QUIET_S) -> tuple[list[Candidate], list[str], str | None]:
    """(ready rooms, waiting notes, fatal note). A missing `kind` column is reported, not an error."""
    if not roomdata.has_kind_column(conn):
        return [], [], "room_object_crops.kind does not exist in this database yet (the M9-1c2 API migration is not applied); nothing to watch"
    ready, waiting = [], []
    for rid, last, n, nm in conn.run(READY_SQL, email=owner_email):
        c = Candidate(str(rid), _epoch(last), int(n), int(nm))
        if c.with_manifest < c.crops:
            waiting.append(f"{c.room_id[:8]}: {c.crops - c.with_manifest}/{c.crops} GEN crop(s) without manifest yet")
        elif now - c.last_upload < quiet_s:
            waiting.append(f"{c.room_id[:8]}: last GEN crop {now - c.last_upload:.0f} s ago (waiting for {quiet_s:.0f} s of quiet)")
        else:
            ready.append(c)
    return ready, waiting, None


def gen_times(conn, room_id: str) -> dict:
    return {(str(r[0]), int(r[1]), "GEN"): r[2].replace(tzinfo=dt.timezone.utc).isoformat() if isinstance(r[2], dt.datetime) else str(r[2]) for r in conn.run(GEN_TIMES_SQL, id=room_id)}


def ledger_room_spend(calls: dict, object_ids) -> float:
    ids = set(object_ids)
    return round(sum(c.price for c in calls.values() if c.counted and c.object_id in ids), 6)


def ledger_day_spend(calls: dict, now: float) -> float:
    since = day_start(now)
    return round(sum(c.price for c in calls.values() if c.counted and (c.reserved_ts or 0) >= since), 6)


def new_calls(plan: dict, calls: dict) -> list[dict]:
    """Planned SAM 3D calls that have no counted ledger entry yet (a counted one means: paid, or in flight)."""
    have = {c.object_id for c in calls.values() if c.counted and c.endpoint == SAM3 and c.variant == "v2"}
    return [c for c in plan["calls"] if c["object_id"] not in have]


def check_caps(plan: dict, calls: dict, now: float) -> tuple[str | None, str | None, float]:
    """(permanent refusal, temporary refusal, estimated new spend)."""
    est = round(len(new_calls(plan, calls)) * SAM3_PRICE, 6)
    spent_room = ledger_room_spend(calls, [o["object_id"] for o in plan["objects"]])
    if spent_room + est > ROOM_CAP_USD + 1e-9:
        return f"room cap: ${spent_room:.2f} already committed + ${est:.2f} new would exceed ${ROOM_CAP_USD:.2f}", None, est
    day = ledger_day_spend(calls, now)
    if day + est > DAILY_CAP_USD + 1e-9:
        return None, f"daily cap: ${day:.2f} committed today + ${est:.2f} would exceed ${DAILY_CAP_USD:.2f}; retried after midnight", est
    return None, None, est


class Stages:
    def __init__(self, clock):
        self.clock, self.t, self.rec = clock, clock(), {}

    def mark(self, name: str) -> None:
        now = self.clock()
        self.rec[name] = round(now - self.t, 3)
        self.t = now


def process_room(cand: Candidate, a, *, conn, ledger, dry_run: bool, gen_consent=None, client=None, client_factory=None, crops=None, crops_factory=None, write_conn=None, s3=None,
                 mask_fn=None, ctx="auto", out=print, sleep=time.sleep, clock=time.time, state: dict | None = None) -> dict:
    """One room, start to finish. Returns the room report (also written to <room>/watch-report.json unless dry-run)."""
    from .mvrun import fetch_views, flat_object, load_views, texture_sam_object
    from .fit import fit_dir
    from .place import place
    from .runner import Runner, run_plan

    st = Stages(clock)
    room = roomdata.load_room(conn, cand.room_id)
    plan = build_full_plan(room, gen_times(conn, cand.room_id))
    st.mark("plan")
    calls = ledger.peek() if dry_run else ledger.calls()
    why = kill_switch_reason(ledger.path)
    if why and not dry_run:
        raise Stopped(why)
    permanent, temporary, est = check_caps(plan, calls, clock())
    rep: dict = {"room_id": cand.room_id, "dry_run": dry_run, "objects_planned": len(plan["objects"]), "sam3d": plan["n_sam3d"], "flat_proxy": plan["n_flat"],
                 "skipped": plan["skipped"], "estimated_new_usd": est, "last_upload_at": cand.last_upload, "stages_s": st.rec}
    out(render_full_plan(plan))
    if permanent or temporary:
        rep["status"] = "refused" if permanent else "deferred"
        rep["reason"] = permanent or temporary
        out(f"REFUSED room {cand.room_id[:8]}: {rep['reason']}" if permanent else f"DEFERRED room {cand.room_id[:8]}: {rep['reason']}")
        return rep
    if not plan["objects"]:
        rep.update({"status": "empty", "reason": "no object has usable GEN photos"})
        out(f"room {cand.room_id[:8]}: nothing to generate")
        return rep
    if dry_run:
        rep["status"] = "dry-run"
        out(f"dry run: would spend up to ${est:.2f} (room cap ${ROOM_CAP_USD:.2f}, day so far ${ledger_day_spend(calls, clock()):.2f} of ${DAILY_CAP_USD:.2f}); nothing was written or submitted")
        return rep

    write_json(room_dir(cand.room_id) / "plan.json", plan)
    crops = crops or (crops_factory() if crops_factory else roomdata.S3Reader.from_env_file())
    ids = [o["object_id"] for o in plan["objects"]]
    ledger.guards = [room_cap_guard(ids, ROOM_CAP_USD), daily_cap_guard(DAILY_CAP_USD)]

    for o in plan["objects"]:
        fetch_views(cand.room_id, o, crops)
    st.mark("download")

    sam = [o for o in plan["objects"] if o["strategy"] == "SAM3D"]
    results: dict[str, dict] = {}
    if sam:
        if client is None:
            client = client_factory() if client_factory else _default_client()
        runner = Runner(cand.room_id, plan, client=client, ledger=ledger, crop_source=crops, gen_consent=gen_consent or roomdata.gen_consent_checker(a.room_dsn), variant="v2", workers=4, out=out, sleep=sleep, clock=clock)
        for o in sam:  # input v2 (light, upscale < 768 px, SAM 2.1 mask) one at a time: the local models are heavy
            try:
                runner.ensure_input_v2(o["object_id"])
            except Exception as ex:  # one broken crop must not stop the room
                results[o["object_id"]] = {"status": "input-error", "error": f"{type(ex).__name__}: {ex}"[:200]}
        st.mark("enhance")
        todo = [(o["object_id"], SAM3) for o in sam if o["object_id"] not in results]
        for r in run_plan(runner, todo):
            results[r["object_id"]] = r
        st.mark("sam3d")
        if any("kill switch" in str(r.get("error", "")) for r in results.values()):
            raise Stopped(kill_switch_reason(ledger.path) or "kill switch")
    else:
        st.mark("enhance")
        st.mark("sam3d")

    for o in sam:  # fit inside the proxy box (plain fit; the colour layer comes after the multi-view bake)
        r = results.get(o["object_id"], {})
        d = call_dir(cand.room_id, o["object_id"], SAM3, "v2")
        if r.get("status") not in ("ok", "already-done") or not (d / "call.json").is_file():
            continue
        try:
            fit_dir(d, category=o["category"], box=o["box"], azimuth_bin=o["azimuth_bin"], texture_v2=False, now=clock)
            r["fitted"] = True
        except (ValueError, OSError) as ex:
            r.update({"fitted": False, "fit_error": str(ex)[:200]})
    st.mark("fit")

    mv: dict[str, dict] = {}
    notes: dict[str, list] = {}
    for o in plan["objects"]:
        oid = o["object_id"]
        try:
            notes[oid] = []
            views = load_views(cand.room_id, o, mask_fn=mask_fn, notes=notes[oid])
            if o["strategy"] == "FLAT":
                mv[oid] = flat_object(cand.room_id, o, views, ctx=ctx, clock=clock, now=clock) if views else {"applied": False, "reason": "no usable GEN view loaded"}
            elif results.get(oid, {}).get("fitted"):
                mv[oid] = texture_sam_object(cand.room_id, o, call_dir(cand.room_id, oid, SAM3, "v2"), views, ctx=ctx, clock=clock)
        except Exception as ex:  # report and carry on with the other objects
            mv[oid] = {"applied": False, "reason": f"{type(ex).__name__}: {ex}"[:200]}
    st.mark("multiview")

    picks = {}
    for o in plan["objects"]:
        d = call_dir(cand.room_id, o["object_id"], SAM3, "v2")
        if (d / "fitted.glb").is_file() and (d / "fit.json").is_file() and (o["strategy"] == "FLAT" or results.get(o["object_id"], {}).get("fitted")):
            picks[o["object_id"]] = SAM3 + "@v2"
    placed = None
    if picks:
        roomdata.check_room_dsn(a.room_dsn)
        if write_conn is None:
            from .place import connect_room_write

            write_conn = connect_room_write(a.room_dsn)
        if s3 is None:
            from .place import asset_writer_from_env

            s3 = asset_writer_from_env()
        try:
            placed = place(cand.room_id, picks, plan=plan, conn=write_conn, s3=s3, out=out, now=clock)
        finally:
            try:
                write_conn.close()
            except Exception:
                pass
    st.mark("place")
    t_placed = clock()

    covs = [r["coverage"] for r in mv.values() if isinstance(r.get("coverage"), (int, float)) and r.get("applied")]
    spent = ledger_room_spend(ledger.calls(), ids)
    rep.update({
        "status": "placed" if placed else "nothing-placed", "placed_objects": len(picks), "spent_usd": spent, "stages_s": st.rec, "wall_last_upload_to_placed_s": round(t_placed - cand.last_upload, 1),
        "wall_pipeline_s": round(sum(st.rec.values()), 1), "texture_coverage_mean": round(sum(covs) / len(covs), 4) if covs else None, "texture_coverage_by_object": {k: v.get("coverage") for k, v in mv.items()},
        "multiview_rejected_views": {k: [x["name"] + ": " + x["rejected"] for x in v.get("views", []) if x.get("rejected")] for k, v in mv.items() if any(x.get("rejected") for x in v.get("views", []))},
        "calls": {k: {kk: vv for kk, vv in v.items() if kk in ("status", "error", "fitted", "fit_error")} for k, v in results.items()},
        "view_notes": {k: v for k, v in notes.items() if v}, "backup": (placed or {}).get("backup"),
    })
    write_json(room_dir(cand.room_id) / "watch-report.json", rep)
    out(render_room_report(rep))
    return rep


def _default_client():  # pragma: no cover - the real, paid client
    from .fal import FalClient, load_key

    return FalClient(load_key())


def render_room_report(rep: dict) -> str:
    L = [f"room {rep['room_id'][:8]} {rep['status'].upper()}: {rep.get('placed_objects', 0)} placed of {rep['objects_planned']} planned "
         f"({rep['sam3d']} SAM 3D, {rep['flat_proxy']} flat), {len(rep['skipped'])} skipped, ${rep.get('spent_usd', 0):.2f} spent"]
    L.append("stages (s): " + ", ".join(f"{k} {v}" for k, v in rep["stages_s"].items()))
    if "wall_last_upload_to_placed_s" in rep:
        L.append(f"wall: last GEN upload -> room placed {rep['wall_last_upload_to_placed_s']} s (pipeline {rep['wall_pipeline_s']} s); mean texture coverage {rep.get('texture_coverage_mean')}")
    for s in rep["skipped"]:
        L.append(f"  skipped {str(s['object_id'])[:8]} {s['category']}: {s['reason']}")
    for k, v in (rep.get("multiview_rejected_views") or {}).items():
        L.append(f"  rejected views {k[:8]}: {'; '.join(v)}")
    for k, v in (rep.get("calls") or {}).items():
        if v.get("status") not in ("ok", "already-done") or v.get("fitted") is False:
            L.append(f"  problem {k[:8]}: {v}")
    return "\n".join(L)


def watch_once(a, *, room_conn=None, ledger=None, out=print, clock=time.time, **deps) -> int:
    """One poll. Returns 0 (also when there is nothing to do or the kind column is missing)."""
    dry = bool(a.dry_run)
    conn = room_conn or roomdata.connect_room_readonly(a.room_dsn)
    try:
        ready, waiting, fatal = find_candidates(conn, a.owner_email, clock(), a.quiet_s)
        if fatal:
            out(fatal)
            return 0
        state = load_state() if state_path().is_file() else {"done": {}, "failed": {}, "refused": {}}
        for w in waiting:
            out("waiting: " + w)
        todo = [c for c in ready if c.room_id not in state["done"] and c.room_id not in state["refused"] and state["failed"].get(c.room_id, {}).get("attempts", 0) < MAX_ATTEMPTS]
        if not todo:
            out(f"no new room for {a.owner_email} ({len(state['done'])} done, {len(state['refused'])} refused)" if not waiting else "no room ready yet")
            return 0
        ledger = ledger or Ledger(peek_root() / "ledger.jsonl", budget=lifetime_usd(a))
        for c in todo:
            try:
                rep = process_room(c, a, conn=conn, ledger=ledger, dry_run=dry, out=out, clock=clock, state=state, **deps)
            except Stopped as ex:
                out(f"STOPPED room {c.room_id[:8]}: {ex}")
                return 0
            except Exception as ex:  # keep the watch alive; the room is retried (at most MAX_ATTEMPTS times)
                out(f"ERROR room {c.room_id[:8]}: {type(ex).__name__}: {ex}")
                if not dry:
                    f = state["failed"].setdefault(c.room_id, {"attempts": 0})
                    f.update({"attempts": f["attempts"] + 1, "error": f"{type(ex).__name__}: {ex}"[:300], "at": clock()})
                    save_state(state)
                continue
            if dry:
                continue
            if rep["status"] == "refused":
                state["refused"][c.room_id] = {"reason": rep["reason"], "at": clock()}
            elif rep["status"] in ("placed", "nothing-placed", "empty"):
                state["done"][c.room_id] = {"status": rep["status"], "at": clock(), "spent_usd": rep.get("spent_usd", 0), "wall_s": rep.get("wall_last_upload_to_placed_s")}
                state["failed"].pop(c.room_id, None)
            save_state(state)
        return 0
    finally:
        if room_conn is None:
            try:
                conn.close()
            except Exception:
                pass


def cmd_watch(a, *, sleep=time.sleep, out=print, **kw) -> int:
    if not a.dry_run:
        roomdata.check_room_dsn(a.room_dsn)
    out(f"watch: owner {a.owner_email}; caps: room ${ROOM_CAP_USD:.2f}, day ${DAILY_CAP_USD:.2f}, lifetime ${lifetime_usd(a):.2f} (ledger total); "
        f"kill switch: create {peek_root() / 'STOP'} or set M9_GEN_STOP=1" + ("; DRY RUN" if a.dry_run else ""))
    with contextlib.nullcontext() if a.dry_run else single_instance():
        while True:
            try:
                why = kill_switch_reason(peek_root() / "ledger.jsonl")
                if why and not a.dry_run:
                    out(why + "; idle")
                    rc = 0
                else:
                    rc = watch_once(a, out=out, sleep=sleep, **kw)
            except LedgerRefused as ex:
                out(f"ledger refused: {ex}")
                rc = 1
            except Exception as ex:  # unattended: a database/network hiccup must not end the watch (nothing was spent by it)
                out(f"ERROR poll: {type(ex).__name__}: {ex}"[:300])
                rc = 0
            if a.once or rc:
                return rc
            sleep(a.poll_s)
