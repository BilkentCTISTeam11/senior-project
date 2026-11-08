"""python -m m9_match trial plan --room <id> [--labels owner.json] [--threshold 0.6] [--tau 0.8] [--no-embed] [--device cpu]"""
from __future__ import annotations

from pathlib import Path

from . import group as group_mod
from . import plan as plan_mod


def add_parser(sub) -> None:
    t = sub.add_parser("trial", help="M9-1e A-B-C trial (part 1: plan). Read-only; writes only under ~/m9-match-data/trial/<room>/")
    ts = t.add_subparsers(dest="trial_cmd", required=True)
    p = ts.add_parser("plan", help="group duplicates (C), rank nearest-look catalogue products (B), flag A-candidates; writes plan.json, table.json/csv, compare.html")
    p.add_argument("--room", required=True)
    p.add_argument("--labels", help="JSON of owner labels: {\"<object id or 8-char prefix>\": {\"label\", \"category\", \"path\": A-candidate|B|keep-box, \"flag\"}}")
    p.add_argument("--threshold", type=float, default=plan_mod.DEFAULT_THRESHOLD, help="minimum B score (a group without photo needs +0.10)")
    p.add_argument("--tau", type=float, default=group_mod.TAU, help="minimum photo-vector cosine for two objects to share a group")
    p.add_argument("--no-embed", action="store_true", help="use only cached crop vectors; never load a model")
    p.add_argument("--device")


def cmd_trial(a, *, out=print, **kw) -> int:
    if a.trial_cmd != "plan":  # pragma: no cover - argparse enforces
        return 2
    plan = plan_mod.run_plan(a.room, labels_path=Path(a.labels).expanduser() if a.labels else None, threshold=a.threshold, tau=a.tau, no_embed=a.no_embed, device=a.device, out=out, **kw)
    s = plan["summary"]
    out(f"room {a.room}: {s['objects']} objects, {s['groups']} groups; B >= threshold {s['objects_b_at_or_above_threshold']} objects ({s['groups_b_at_or_above_threshold']} groups); "
        f"A-candidates {s['by_path']['A-candidate']}; keep-box {s['by_path']['keep-box']}")
    for k, v in plan["_paths"].items():
        out(f"  {k}: {v}")
    for w in plan.get("warnings", []):
        out(f"  warning: {w}")
    return 0
