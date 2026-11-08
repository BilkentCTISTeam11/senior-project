"""`python -m m9_match gen plan|run|fit|place|report|purge` (M9-1c)."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .. import roomdata
from .common import ENDPOINT_ALIASES, ENDPOINT_SOURCE, call_dir, endpoint_slug, gen_root, read_json, resolve_endpoint, room_dir, write_json
from .ledger import Ledger
from .place import parse_pairs, resolve_object

DEFAULT_ROOM_DSN = roomdata.DEFAULT_ROOM_DSN


def plan_path(room: str) -> Path:
    return room_dir(room) / "plan.json"


def load_plan_file(room: str, path: str | None) -> dict:
    p = Path(path).expanduser() if path else plan_path(room)
    plan = read_json(p)
    if not plan:
        raise ValueError(f"no plan at {p}; run `gen plan --room {room}` first")
    if plan.get("room_id") != room:
        raise ValueError("plan belongs to another room")
    return plan


def ledger_for() -> Ledger:
    return Ledger(gen_root() / "ledger.jsonl")


def cmd_gen(a, *, room_conn=None, client=None, crop_source=None, s3=None, write_conn=None, ledger=None, out=print, sleep=time.sleep, clock=time.time) -> int:
    sub = a.gen_cmd
    if sub == "plan":
        from .select import build_plan, crop_times, render_plan

        conn = room_conn or roomdata.connect_room_readonly(a.room_dsn)
        try:
            room = roomdata.load_room(conn, a.room)
            times = crop_times(conn, a.room)
        finally:
            try:
                conn.close()
            except Exception:
                pass
        override = [x for x in (a.subset or "").split(",") if x] or None
        plan = build_plan(room, times, override)
        write_json(plan_path(a.room), plan)
        out(render_plan(plan))
        out(f"plan -> {plan_path(a.room)} (nothing was submitted)")
        return 0

    if sub == "run":
        from .fal import FalClient, load_key
        from .runner import Runner, run_plan

        plan = load_plan_file(a.room, a.plan)
        ledger = ledger or ledger_for()
        calls = [(c["object_id"], c["endpoint"]) for c in plan["calls"]]
        if a.only:
            ep = resolve_endpoint(a.only)
            calls = [c for c in calls if c[1] == ep]
        retry = set()
        for k, v in parse_pairs(a.retry, "--retry").items():
            retry.add(f"{resolve_object(plan, k)}={resolve_endpoint(v)}")
        cost = sum(c["price"] for c in plan["calls"] if (c["object_id"], c["endpoint"]) in set(calls))
        out(f"{len(calls)} call(s), up to ${cost:.3f} of ${ledger.budget:.2f} budget; ledger already committed ${ledger.committed():.3f}")
        if not a.yes:
            out("dry run: add --yes to submit (this spends money)")
            return 0
        client = client or FalClient(load_key())
        crop_source = crop_source or roomdata.S3Reader.from_env_file()
        runner = Runner(a.room, plan, client=client, ledger=ledger, crop_source=crop_source, retry=retry, workers=a.workers, out=out, sleep=sleep, clock=clock)
        res = run_plan(runner, calls)
        for r in res:
            out(f"  {r['object_id'][:8]} {r['endpoint']}: {r['status']}" + (f" ({r['error']})" if r.get("error") else ""))
        out(f"ledger committed ${ledger.committed():.3f}")
        return 0 if all(r["status"] in ("ok", "already-done") for r in res) else 1

    if sub == "fit":
        from .fit import fit_dir

        plan = load_plan_file(a.room, a.plan)
        ups = {resolve_object(plan, k): v for k, v in parse_pairs(a.up, "--up").items()}
        failed = 0
        for o in plan["objects"]:
            for ep in ENDPOINT_SOURCE:
                d = room_dir(a.room) / o["object_id"] / endpoint_slug(ep)
                if not (d / "call.json").is_file() or (not a.force and (d / "fit.json").is_file()):
                    continue
                try:
                    r = fit_dir(d, category=o["category"], box=o["box"], azimuth_bin=o["azimuth_bin"], up=ups.get(o["object_id"], "gltf"), now=clock)
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}: {r['raw_tris']}>{r['fitted_tris']} tris, {r['fit']}, aspect {r['aspect_error']}, up {r['up_axis']}, snap {r['snap_deg']}, {r['texture_kind']}")
                except (ValueError, OSError) as ex:
                    failed += 1
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}: FIT FAILED {ex}")
        return 1 if failed else 0

    if sub == "place":
        from .place import asset_writer_from_env, connect_room_write, place

        plan = load_plan_file(a.room, a.plan)
        picks = {resolve_object(plan, k): resolve_endpoint(v) for k, v in parse_pairs(a.pick, "--pick").items()}
        if not picks:  # default: SAM 3D for every planned object that has a fitted model
            picks = {o["object_id"]: "fal-ai/sam-3/3d-objects" for o in plan["objects"] if (room_dir(a.room) / o["object_id"] / endpoint_slug("fal-ai/sam-3/3d-objects") / "fitted.glb").is_file()}
        from .web import read_yaws

        # Owner's yaw from the comparison page, overridden by --yaw; 0 means no override.
        yaw = {o: float(d) for o, d in read_yaws(a.room).items() if d and o in picks}
        yaw.update({resolve_object(plan, k): float(v) for k, v in parse_pairs(a.yaw, "--yaw").items()})
        roomdata.check_room_dsn(a.room_dsn)  # loopback keyif_m9 only, before anything else
        conn = write_conn or connect_room_write(a.room_dsn)
        s3 = s3 or asset_writer_from_env()
        try:
            place(a.room, picks, plan=plan, conn=conn, s3=s3, yaw=yaw, out=out, now=clock)
        finally:
            try:
                conn.close()
            except Exception:
                pass
        return 0

    if sub == "report":
        from .report import build_report, render_summary

        plan = load_plan_file(a.room, a.plan)
        rep = build_report(a.room, plan, ledger or ledger_for(), now=clock)
        write_json(room_dir(a.room) / "report.json", rep)
        out(render_summary(rep))
        out(f"report -> {room_dir(a.room) / 'report.json'}; comparison page: python -m m9_match review, then http://127.0.0.1:3520/gen/{a.room}")
        return 0

    if sub == "purge":
        from .fal import FalClient, load_key

        plan = load_plan_file(a.room, a.plan)
        reqs = []
        for o in plan["objects"]:
            for ep in ENDPOINT_SOURCE:
                c = read_json(room_dir(a.room) / o["object_id"] / endpoint_slug(ep) / "call.json")
                if c and c.get("request_id"):
                    reqs.append((o["object_id"], ep, c["request_id"]))
        out(f"{len(reqs)} request(s) to purge on fal (payloads and output files); inputs expire by their upload lifetime, fal has no delete API for them")
        if not a.yes:
            out("dry run: add --yes")
            return 0
        client = client or FalClient(load_key())
        rec = []
        for oid, ep, rid in reqs:
            code, msg = client.delete_payloads(rid)
            rec.append({"object_id": oid, "endpoint": ep, "request_id": rid, "http": code, "result": client.redact(msg)[:200]})
            out(f"  {oid[:8]} {ep}: HTTP {code}")
        write_json(room_dir(a.room) / "purge.json", {"at": clock(), "results": rec, "inputs": "uploaded with X-Fal-Object-Lifecycle expiry; not deletable through the API"})
        return 0
    raise ValueError(f"unknown gen command {sub}")


def add_parser(sub) -> None:
    g = sub.add_parser("gen", help="M9-1c generation trial (fal image-to-3D) - plan|run|fit|place|report|purge")
    gs = g.add_subparsers(dest="gen_cmd", required=True)

    def common(p, plan=True):
        p.add_argument("--room", required=True)
        if plan:
            p.add_argument("--plan", help="default: <data>/gen/<room>/plan.json")

    p = gs.add_parser("plan", help="select objects and print the cost; read-only, submits nothing")
    common(p, False)
    p.add_argument("--room-dsn", default=DEFAULT_ROOM_DSN)
    p.add_argument("--subset", help="comma-separated object ids for the 3-model subset (overrides the automatic choice)")
    p = gs.add_parser("run", help="PAID: upload crops, submit through the ledger, poll, download (needs --yes)")
    common(p)
    p.add_argument("--only", help="sam3d|trellis2|hunyuan or a full endpoint id")
    p.add_argument("--retry", action="append", default=[], help="OBJECT=ENDPOINT: allow a second paid call for that pair")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--yes", action="store_true")
    p = gs.add_parser("fit", help="fit raw outputs to the captured boxes (trimesh)")
    common(p)
    p.add_argument("--up", action="append", default=[], help="OBJECT=+Y|-Y|+Z|-Z|+X|-X: force the model's up axis, or auto = proportion guess (default +Y, glTF)")
    p.add_argument("--force", action="store_true", help="refit outputs that already have fit.json")
    p = gs.add_parser("place", help="upload chosen fitted.glb to the local asset bucket and set generatedModel in the keyif_m9 room row")
    common(p)
    p.add_argument("--pick", action="append", default=[], help="OBJECT=sam3d|trellis2|hunyuan (default: SAM 3D for all)")
    p.add_argument("--yaw", action="append", default=[], help="OBJECT=90: extra yaw in 90 degree steps (refits that object)")
    p.add_argument("--room-dsn", default=DEFAULT_ROOM_DSN)
    p = gs.add_parser("report", help="cost/time/quality table and room totals")
    common(p)
    p = gs.add_parser("purge", help="delete fal-side payloads and outputs where the API allows")
    common(p)
    p.add_argument("--yes", action="store_true")
