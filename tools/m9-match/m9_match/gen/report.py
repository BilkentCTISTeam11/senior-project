"""`gen report`: per object x endpoint table, room totals, timing split. Writes gen/<room>/report.json and prints a summary."""
from __future__ import annotations

import datetime as dt
import json
import time
from pathlib import Path

from .common import ENDPOINT_SOURCE, V2_ENDPOINT, call_dir, endpoint_slug, pick_key, read_json, room_dir
from .ledger import Ledger


def _epoch(iso: str | None) -> float | None:
    if not iso:
        return None
    d = dt.datetime.fromisoformat(iso)
    return (d.replace(tzinfo=dt.timezone.utc) if d.tzinfo is None else d).timestamp()


def read_picks(room_id: str) -> list[dict]:
    p = room_dir(room_id) / "picks.jsonl"
    return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()] if p.is_file() else []


def build_report(room_id: str, plan: dict, ledger: Ledger, now=time.time) -> dict:
    placed = read_json(room_dir(room_id) / "placed.json", {})
    rows = []
    for o in plan["objects"]:
        oid = o["object_id"]
        for ep, var in [(e, "") for e in ENDPOINT_SOURCE] + [(V2_ENDPOINT, "v2")]:
            d = call_dir(room_id, oid, ep, var) if (room_dir(room_id) / oid / endpoint_slug(ep, var)).exists() else None
            if d is None:
                continue
            call, fit = read_json(d / "call.json"), read_json(d / "fit.json")
            if not call:
                continue
            ts_ready = (fit or {}).get("fitted_at")
            pl = placed.get(oid) if placed.get(oid, {}).get("endpoint") == pick_key(ep, var) else None
            ts_end = (pl or {}).get("placed_at") or ts_ready
            t0 = _epoch(o.get("crop_created_at"))
            rows.append({
                "object_id": oid, "category": o["category"], "endpoint": pick_key(ep, var), "usd": call.get("price"), "queue_wait_s": call.get("queue_wait_s"), "run_s": call.get("run_s"),
                "download_s": call.get("download_s"), "fit_s": (fit or {}).get("fit_s"), "upload_s": (pl or {}).get("upload_s"), "raw_tris": (fit or {}).get("raw_tris"),
                "fitted_tris": (fit or {}).get("fitted_tris"), "raw_bytes": (fit or {}).get("raw_bytes", call.get("bytes")), "fitted_bytes": (fit or {}).get("fitted_bytes"),
                "aspect_error": (fit or {}).get("aspect_error"), "max_aspect_error": None if not fit else max(abs(v) for v in fit["aspect_error"].values()),
                "fit": (fit or {}).get("fit"), "texture_kind": (fit or {}).get("texture_kind"), "phi_deg": (fit or {}).get("phi_deg"), "snap_deg": (fit or {}).get("snap_deg"),
                "yaw_override_deg": (fit or {}).get("yaw_override_deg"), "up_axis": (fit or {}).get("up_axis"), "placed": bool(pl),
                "machine_s": None if (t0 is None or ts_end is None) else round(ts_end - t0, 1),
                "t_submit": call.get("t_submit"), "t_end": ts_end,
            })
    committed = ledger.calls()
    spent: dict[str, float] = {}
    n_calls: dict[str, int] = {}
    for c in committed.values():
        if c.counted:
            k = pick_key(c.endpoint, c.variant)
            spent[k] = round(spent.get(k, 0) + c.price, 6)
            n_calls[k] = n_calls.get(k, 0) + 1
    n_room = len(plan["objects"])
    proj = {}
    for ep, tot in spent.items():
        per = tot / n_calls[ep]
        proj[ep] = {"per_item_usd": round(per, 4), "calls": n_calls[ep], "projected_room_usd": round(per * n_room, 3), "extrapolated": n_calls[ep] < n_room}
    submits = [r["t_submit"] for r in rows if r["t_submit"]]
    ends = [r["t_end"] for r in rows if r["t_end"]]
    crop_t0 = [t for t in (_epoch(o.get("crop_created_at")) for o in plan["objects"]) if t]
    picks = read_picks(room_id)
    ready = max(ends) if ends else None
    human = None
    if picks and ready:
        human = {"first_pick_after_ready_s": round(min(p["ts"] for p in picks) - ready, 1), "last_pick_after_ready_s": round(max(p["ts"] for p in picks) - ready, 1), "n_picks": len(picks)}
    return {
        "room_id": room_id, "generated_at": now(), "rows": rows, "spent_usd": round(sum(spent.values()), 6), "spent_by_endpoint": spent, "projection": proj,
        "n_objects_in_room_plan": n_room,
        "timing": {
            "room_wall_s_first_submit_to_last_ready": None if not (submits and ends) else round(max(ends) - min(submits), 1),
            "room_wall_s_scan_end_to_last_ready": None if not (crop_t0 and ends) else round(max(ends) - min(crop_t0), 1),
            "clock_origin": "crop created_at (scan end)", "human": human, "note": "human time (viewing and picking) is separate; picks are timed after the last item was ready",
        },
        "picks": picks,
    }


def render_summary(rep: dict) -> str:
    L = [f"room {rep['room_id']}: spent ${rep['spent_usd']:.3f}"]
    for ep, v in rep["projection"].items():
        L.append(f"  {ep}: {v['calls']} call(s), ${v['per_item_usd']:.3f}/item, ~${v['projected_room_usd']:.2f}/room" + (" (extrapolated)" if v["extrapolated"] else ""))
    L.append(f"{'object':9}{'endpoint':12}{'usd':>6}{'queue':>7}{'run':>7}{'dl':>6}{'tris':>14}{'MB':>6}{'asp%':>6} fit     texture")
    for r in rep["rows"]:
        short = ENDPOINT_SOURCE.get(r["endpoint"].partition("@")[0], r["endpoint"]) + ("@v2" if r["endpoint"].endswith("@v2") else "")
        mb = (r["fitted_bytes"] or 0) / 1e6
        asp = "-" if r["max_aspect_error"] is None else f"{100 * r['max_aspect_error']:.0f}"
        L.append(f"{r['object_id'][:8]:9}{short:12}{r['usd'] or 0:6.3f}{_f(r['queue_wait_s']):>7}{_f(r['run_s']):>7}{_f(r['download_s']):>6}{str(r['raw_tris']) + '>' + str(r['fitted_tris']):>14}{mb:6.1f}{asp:>6} {r['fit'] or '-':7} {r['texture_kind'] or '-'}")
    t = rep["timing"]
    L.append(f"wall: first submit -> last ready {t['room_wall_s_first_submit_to_last_ready']} s; scan end -> last ready {t['room_wall_s_scan_end_to_last_ready']} s; human {t['human']}")
    return "\n".join(L)


def _f(x) -> str:
    return "-" if x is None else f"{x:.1f}"
