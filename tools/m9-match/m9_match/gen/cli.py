"""`python -m m9_match gen plan|run|fit|place|report|purge` (M9-1c)."""
from __future__ import annotations

import json
import time
from pathlib import Path

from .. import roomdata
from .common import V2_ENDPOINT, ENDPOINT_ALIASES, ENDPOINT_SOURCE, call_dir, endpoint_slug, gen_root, read_json, resolve_endpoint, room_dir, write_json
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


def model_slots() -> list[tuple[str, str]]:
    """(endpoint, variant) pairs that can hold an output: every endpoint v1, plus SAM 3D v2."""
    return [(ep, "") for ep in ENDPOINT_SOURCE] + [(V2_ENDPOINT, "v2")]


def v2_calls(plan: dict) -> list[dict]:
    from .ledger import ENDPOINTS

    return [{"object_id": o["object_id"], "endpoint": V2_ENDPOINT, "variant": "v2", "price": ENDPOINTS[V2_ENDPOINT]["price"]} for o in plan["objects"]]


def cmd_enhance(a, plan: dict, *, out=print) -> int:
    """Offline: input v2 (enhanced crop + SAM 2.1 mask) for every planned object, from the saved input.jpg. No network to fal."""
    from .enhance import write_v2_files

    for o in plan["objects"]:
        d = room_dir(a.room) / o["object_id"]
        if not (d / "input.jpg").is_file():
            out(f"{o['object_id'][:8]}: no input.jpg (run `gen run` once or fetch the crop); skipped")
            continue
        r = write_v2_files(d, (d / "input.jpg").read_bytes())
        out(f"{o['object_id'][:8]} {o['category']:<22} px {r['size_original']}->{r['size_enhanced']} luma {r['luma_before']}->{r['luma_after']}->{r['luma_enhanced_final']} "
            f"gain {r['exposure_gain']} up {r.get('upscale')} mask {r.get('mask_coverage')} {'used' if r.get('mask_used') else 'FALLBACK box: ' + str(r.get('mask_fallback_reason'))}")
    return 0


def cmd_gen(a, *, room_conn=None, client=None, crop_source=None, gen_consent=None, s3=None, write_conn=None, ledger=None, out=print, sleep=time.sleep, clock=time.time) -> int:
    sub = a.gen_cmd
    variant = getattr(a, "variant", "") or ""
    if sub == "watch":
        from .watch import cmd_watch

        return cmd_watch(a, room_conn=room_conn, client=client, crops=crop_source, write_conn=write_conn, s3=s3, ledger=ledger, out=out, sleep=sleep, clock=clock)

    if sub == "plan" and variant:
        plan = load_plan_file(a.room, None)
        calls = v2_calls(plan)
        total = sum(c["price"] for c in calls)
        led = ledger or ledger_for()
        out(f"variant {variant}: SAM 3D only (fal-ai/sam-3/3d-objects, enhanced crop + SAM 2.1 mask), {len(calls)} call(s) x ${calls[0]['price']:.3f} = ${total:.3f}" if calls else "no objects")
        out(f"ledger committed ${led.committed():.3f}; after this ${led.committed() + total:.3f} of ${led.budget:.2f} budget")
        out("nothing was submitted (the plan is unchanged; `gen enhance` builds the inputs offline)")
        return 0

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
        plan_calls = v2_calls(plan) if variant else plan["calls"]
        calls = [(c["object_id"], c["endpoint"]) for c in plan_calls]
        if a.only:
            ep = resolve_endpoint(a.only)
            calls = [c for c in calls if c[1] == ep]
        retry = set()
        for k, v in parse_pairs(a.retry, "--retry").items():
            ep_name, _, var = v.partition("@")
            retry.add(f"{resolve_object(plan, k)}={resolve_endpoint(ep_name)}" + (f"@{var}" if var else ""))
        cost = sum(c["price"] for c in plan_calls if (c["object_id"], c["endpoint"]) in set(calls))
        out(f"{'variant ' + variant + ': ' if variant else ''}{len(calls)} call(s), up to ${cost:.3f} of ${ledger.budget:.2f} budget; ledger already committed ${ledger.committed():.3f}")
        if not a.yes:
            out("dry run: add --yes to submit (this spends money)")
            return 0
        client = client or FalClient(load_key())
        crop_source = crop_source or roomdata.S3Reader.from_env_file()
        runner = Runner(a.room, plan, client=client, ledger=ledger, crop_source=crop_source, gen_consent=gen_consent or roomdata.gen_consent_checker(a.room_dsn), retry=retry, variant=variant, workers=a.workers, out=out, sleep=sleep, clock=clock)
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
            for ep, var in model_slots():
                d = room_dir(a.room) / o["object_id"] / endpoint_slug(ep, var)
                if not (d / "call.json").is_file() or (not a.force and (d / "fit.json").is_file()):
                    continue
                try:
                    r = fit_dir(d, category=o["category"], box=o["box"], azimuth_bin=o["azimuth_bin"], up=ups.get(o["object_id"], "gltf"), now=clock, texture_v2=(ep == V2_ENDPOINT))
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}{'@' + var if var else ''}: {r['raw_tris']}>{r['fitted_tris']} tris, {r['fit']}, aspect {r['aspect_error']}, up {r['up_axis']}, snap {r['snap_deg']}, {r['texture_kind']}")
                except (ValueError, OSError) as ex:
                    failed += 1
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}{'@' + var if var else ''}: FIT FAILED {ex}")
        return 1 if failed else 0

    if sub == "enhance":
        plan = load_plan_file(a.room, a.plan)
        return cmd_enhance(a, plan, out=out)

    if sub == "texture":
        from .texture import apply_dir

        plan = load_plan_file(a.room, a.plan)
        n = 0
        for o in plan["objects"]:
            for ep, var in [(V2_ENDPOINT, ""), (V2_ENDPOINT, "v2")]:  # SAM 3D only (the other endpoints are dropped)
                d = room_dir(a.room) / o["object_id"] / endpoint_slug(ep, var)
                if not (d / "fitted.glb").is_file() or not (d / "fit.json").is_file():
                    continue
                try:
                    r = apply_dir(d)
                    n += 1
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}{'@' + var if var else ''}: texture luma {r.get('luma_median_before')} -> {r.get('luma_median_after')}, seen {r.get('seen_fraction')} unseen {r.get('unseen_fraction')} filled {r.get('unseen_filled_fraction')} ({r.get('crop_source')})" if r.get("applied") else f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}: not applied ({r.get('reason')})")
                except (ValueError, OSError) as ex:
                    out(f"{o['object_id'][:8]} {ENDPOINT_SOURCE[ep]}: TEXTURE FAILED {ex}")
        out(f"{n} model(s) processed")
        return 0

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
    p.add_argument("--variant", choices=["v2"], help="v2: SAM 3D only with the enhanced crop + SAM 2.1 mask (from the existing plan.json; prints the cost)")
    p.add_argument("--subset", help="comma-separated object ids for the 3-model subset (overrides the automatic choice)")
    p = gs.add_parser("run", help="PAID: upload crops, submit through the ledger, poll, download (needs --yes)")
    common(p)
    p.add_argument("--variant", choices=["v2"], help="v2: SAM 3D only, enhanced crop + SAM 2.1 mask (a new paid call per object; no --retry needed)")
    p.add_argument("--only", help="sam3d|trellis2|hunyuan or a full endpoint id")
    p.add_argument("--retry", action="append", default=[], help="OBJECT=ENDPOINT: allow a second paid call for that pair")
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--yes", action="store_true")
    p = gs.add_parser("enhance", help="offline: build input v2 (light correction, upscale, SAM 2.1 mask) for every planned object")
    common(p)
    p = gs.add_parser("texture", help="offline: texture v2 colour layer on every fitted model (keeps fitted_v1.glb)")
    common(p)
    p = gs.add_parser("fit", help="fit raw outputs to the captured boxes (trimesh)")
    common(p)
    p.add_argument("--up", action="append", default=[], help="OBJECT=+Y|-Y|+Z|-Z|+X|-X: force the model's up axis, or auto = proportion guess (default +Y, glTF)")
    p.add_argument("--force", action="store_true", help="refit outputs that already have fit.json")
    p = gs.add_parser("place", help="upload chosen fitted.glb to the local asset bucket and set generatedModel in the keyif_m9 room row")
    common(p)
    p.add_argument("--pick", action="append", default=[], help="OBJECT=sam3d|trellis2|hunyuan (default: SAM 3D for all)")
    p.add_argument("--yaw", action="append", default=[], help="OBJECT=90: extra yaw in 90 degree steps (refits that object)")
    p.add_argument("--room-dsn", default=DEFAULT_ROOM_DSN)
    p = gs.add_parser("watch", help="unattended full-room pipeline for one account (PAID unless --dry-run): GEN photos -> SAM 3D -> fit -> multi-view texture -> place")
    p.add_argument("--owner-email", required=True, help="the account whose rooms are watched, e.g. m9-detector@keyif.local")
    p.add_argument("--once", action="store_true", help="one poll, then exit")
    p.add_argument("--dry-run", action="store_true", help="read the database and print plan + caps; never spends, writes the database, the bucket or any file")
    p.add_argument("--lifetime-usd", type=float, default=None, help="backstop on the TOTAL in the ledger (default $10, or env M9_GEN_LIFETIME_USD)")
    p.add_argument("--poll-s", type=float, default=15.0)
    p.add_argument("--quiet-s", type=float, default=20.0, help="seconds without a new GEN crop before a room counts as finished")
    p.add_argument("--room-dsn", default=DEFAULT_ROOM_DSN)
    p = gs.add_parser("report", help="cost/time/quality table and room totals")
    common(p)
    p = gs.add_parser("purge", help="delete fal-side payloads and outputs where the API allows")
    common(p)
    p.add_argument("--yes", action="store_true")
