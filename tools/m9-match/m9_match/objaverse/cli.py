"""python -m m9_match objaverse <meta|select|thumbs|embed|score|report|stats> ...  (offline trial; writes only under ~/m9-match-data/objaverse/)"""
from __future__ import annotations

import json
from pathlib import Path


def add_parser(sub) -> None:
    o = sub.add_parser("objaverse", help="Objaverse 1.0 licensed-library trial (M9): metadata, selection, thumbnails, embeddings, scoring, compare.html")
    os_ = o.add_subparsers(dest="ov_cmd", required=True)
    os_.add_parser("meta", help="download LVIS list, object paths and the metadata shards of the kept categories (about 0.6 GB)")
    os_.add_parser("select", help="category map + CC0/CC-BY filter + metadata prefilter -> candidates.jsonl, selection-report.json")
    t = os_.add_parser("thumbs", help="download the thumbnails of the candidates (polite, resumable)")
    t.add_argument("--limit", type=int)
    t.add_argument("--workers", type=int, default=3)
    t.add_argument("--interval", type=float, default=0.25)
    e = os_.add_parser("embed", help="SigLIP 2 / DINOv2 vectors of the thumbnails with the catalogue's pinned revisions")
    e.add_argument("--device")
    e.add_argument("--limit", type=int)
    e.add_argument("--batch-size", type=int, default=16)
    s = os_.add_parser("score", help="rank candidates for the keep-box and B groups of a trial plan; fetch GLBs of the best; write scores-<room>.json")
    s.add_argument("--room", required=True)
    s.add_argument("--max-groups", type=int)
    r = os_.add_parser("report", help="write compare.html from scores-<room>.json and the trial plan")
    r.add_argument("--room", required=True)


def cmd_objaverse(a, *, out=print, **kw) -> int:
    from . import fetch, meta, thumbs as th

    root = fetch.objaverse_root()
    if a.ov_cmd == "meta":
        out(json.dumps(meta.fetch_meta(root, out=out)))
    elif a.ov_cmd == "select":
        out(json.dumps(meta.select(root), indent=1))
    elif a.ov_cmd == "thumbs":
        out(json.dumps(th.download_thumbs(root, th.load_candidates(root), workers=a.workers, interval=a.interval, limit=a.limit, out=out)))
    elif a.ov_cmd == "embed":
        out(json.dumps(th.embed_thumbs(root, th.load_candidates(root), device=a.device, batch_size=a.batch_size, limit=a.limit, out=out, **kw)))
    elif a.ov_cmd == "score":
        from . import scoreroom

        doc = scoreroom.run_score(a.room, root=root, out=out, max_groups=a.max_groups)
        out(json.dumps(doc["counts"]))
    elif a.ov_cmd == "report":
        from ..gen.common import write_private
        from ..trial import products as products_mod
        from . import html as html_mod

        from ..paths import data_root

        tdir = data_root() / "trial" / a.room
        scores = json.loads((root / f"scores-{a.room}.json").read_text(encoding="utf-8"))
        plan = json.loads((tdir / "plan.json").read_text(encoding="utf-8"))
        page = html_mod.render(scores, plan, tdir / "crops", th.thumb_dir(root), products_mod.image_index())
        write_private(root / "compare.html", page)
        out(str(root / "compare.html"))
    return 0
