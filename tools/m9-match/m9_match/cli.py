"""python -m m9_match <images|embed|features|search|bakeoff|run|families|merge|review|calibrate> ..."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

from . import catalog, imagejob
from .embed import BACKENDS, EmbeddingStore, cosine_top_k, embed_cache, make_backend
from .paths import default_image_cache


def _open_image_factory(cache: imagejob.ImageCache):
    from PIL import Image

    def open_image(entry):
        im = Image.open(cache.path_of(entry))
        im.load()
        return im

    return open_image


def _models(arg: str) -> list[str]:
    return sorted(BACKENDS) if arg == "all" else [arg]


def cmd_images(a, *, fetcher=None, out=print) -> int:
    cache_dir = Path(a.cache_dir).expanduser() if a.cache_dir else default_image_cache()
    if a.purge_cache:
        cache = imagejob.ImageCache(cache_dir, create=False)
        if not (cache.root / imagejob.CACHE_MARKER).is_file():
            out(f"nothing to purge at {cache.root}")
            return 0
        if not a.yes and input(f"delete all cached images in {cache.root}? embeddings are kept [y/N] ").strip().lower() != "y":
            out("aborted")
            return 1
        out(f"purged {cache.purge()}")
        return 0
    if a.source == "manifest":
        if not a.manifest:
            out("--manifest is required with --source manifest")
            return 2
        refs = catalog.read_manifest(Path(a.manifest))
    else:
        conn = catalog.connect_readonly(a.dsn)
        try:
            priority = catalog.mapped_slugs(Path(a.priority_ts)) if a.priority_ts else catalog.mapped_slugs()
            refs = catalog.fetch_image_refs(conn, priority)
        finally:
            conn.close()
    cache = imagejob.ImageCache(cache_dir, create=not a.dry_run)
    plan, todo = imagejob.make_plan(refs, cache, a.limit, a.interval)
    out(plan.render())
    if plan.rejected_examples:
        out(f"  skipped examples: {plan.rejected_examples}")
    if a.dry_run:
        out("dry run: nothing fetched")
        return 0
    if not todo:
        return 0
    fetcher = fetcher or imagejob.HttpFetcher()
    throttle = imagejob.Throttle(a.interval)
    try:
        stats = imagejob.run_fetch(
            todo, cache, fetcher, throttle=throttle, progress=lambda n, t: out(f"  {n}/{t}") if n % 50 == 0 or n == t else None
        )
    finally:
        fetcher.close()
    out(f"fetched {stats.fetched}, missing {stats.missing}, corrupt {stats.corrupt}, unsupported {stats.unsupported}, failed {stats.failed}, retries {stats.retries}")
    if stats.aborted:
        out(stats.aborted)
        return 3
    return 0


def cmd_embed(a, *, backend_factory=make_backend, out=print) -> int:
    if a.revision and a.model == "all":
        out("--revision pins one model; use it with --model siglip2 or --model dinov2")
        return 2
    cache = imagejob.ImageCache(Path(a.cache_dir).expanduser() if a.cache_dir else default_image_cache(), create=False)
    entries = sorted(cache.ok_entries(), key=lambda e: (e.category_slug, e.product_id, e.sort_order))
    if not entries:
        out("no cached images; run `images` first")
        return 1
    open_image = _open_image_factory(cache)
    for key in _models(a.model):
        backend = backend_factory(key, revision=a.revision if a.model != "all" else None, device=a.device)
        store = EmbeddingStore(key)
        rec = embed_cache(entries, backend, store, open_image, batch_size=a.batch_size, limit=a.limit)
        out(f"{key}: {json.dumps(rec)}")
    return 0


def cmd_features(a, *, backend_factory=make_backend, out=print) -> int:
    from .features import compute_features
    from .material import MaterialClassifier

    cache = imagejob.ImageCache(Path(a.cache_dir).expanduser() if a.cache_dir else default_image_cache(), create=False)
    entries = sorted(cache.ok_entries(), key=lambda e: (e.category_slug, e.product_id, e.sort_order))
    material_for = None
    if a.material:
        store = EmbeddingStore("siglip2")
        rows, matrix = store.load()
        if not len(rows):
            out("no siglip2 embeddings; run `embed --model siglip2` first")
            return 1
        clf = MaterialClassifier(backend_factory("siglip2", device=a.device))
        probs = {r.image_id: p for r, p in zip(rows, clf.probabilities(matrix))}
        material_for = lambda image_id: ({m: round(float(x), 4) for m, x in zip(clf.materials, probs[image_id])} if image_id in probs else None)
    res = compute_features(entries, _open_image_factory(cache), material_for=material_for, limit=a.limit)
    out(json.dumps(res))
    return 0


def cmd_search(a, *, backend_factory=make_backend, out=print) -> int:
    store = EmbeddingStore(a.model)
    rows, matrix = store.load(a.category or None)
    if not len(rows):
        out("no embeddings for that model/category")
        return 1
    if a.image_id:
        full_rows, full_matrix = store.load()
        pos = {r.image_id: i for i, r in enumerate(full_rows)}
        if a.image_id not in pos:
            out(f"image id {a.image_id} not in the store")
            return 1
        query = full_matrix[pos[a.image_id]]
    else:
        from PIL import Image

        backend = backend_factory(a.model, device=a.device)
        backend.load()
        query = backend.embed_images([Image.open(a.image)])[0]
    for rank, (i, score) in enumerate(cosine_top_k(query, matrix, a.k), 1):
        r = rows[i]
        out(f"{rank:2d}  {score:.4f}  product {r.product_id}  image {r.image_id}  [{r.category_slug}]")
    return 0


def cmd_bakeoff(a, *, backend_factory=make_backend, out=print) -> int:
    from .bakeoff import read_pairs, run_bakeoff

    pairs = read_pairs(Path(a.pairs)) if a.pairs else None
    embed_crops = None
    if pairs:
        from PIL import Image

        def embed_crops(key, crops):
            backend = backend_factory(key, device=a.device)
            res = {}
            for c in crops:
                path = Path(a.crops_dir) / c if a.crops_dir else Path(c)
                res[c] = backend.embed_images([Image.open(path)])[0]
            return res

    report = run_bakeoff(_models(a.models), n_products=a.n_products, seed=a.seed, pairs=pairs, embed_crops=embed_crops)
    out(json.dumps(report, indent=2))
    return 0


def cmd_run(a, *, backend_factory=make_backend, catalog_conn=None, room_conn=None, crop_source=None, out=print) -> int:
    from . import engine, roomdata
    from .families import load_families
    from .run import run_room, thresholds_path

    room_conn = room_conn or roomdata.connect_room_readonly(a.room_dsn)
    catalog_conn = catalog_conn or catalog.connect_readonly(a.dsn)
    try:
        room = roomdata.load_room(room_conn, a.room)
        crop_source = crop_source or roomdata.S3Reader.from_env_file()
        backend = backend_factory(a.model, device=a.device)
        fams = load_families()
        if fams is None:
            out("families: null (no features/families.json; run `families`); candidates are not deduplicated")
        rep = run_room(room, catalog_conn=catalog_conn, crop_source=crop_source, backend=backend, store=EmbeddingStore(a.model),
                       thresholds=engine.load_thresholds(thresholds_path()), k=a.k, families=fams, model_key=a.model)
    finally:
        for c in (room_conn, catalog_conn):
            try:
                c.close()
            except Exception:
                pass
    from .run import runs_dir

    out(f"{rep['n_matched_objects']}/{rep['n_objects']} objects with crops -> {runs_dir(a.room) / 'report.json'}")
    return 0


def cmd_families(a, *, out=print) -> int:
    from . import families

    fams = families.build_families(families.read_pairs())
    path = families.write_families(fams)
    out(f"{len(fams)} families, {sum(len(f['members']) for f in fams)} products in multi-member families -> {path}")
    return 0


def cmd_merge(a, *, out=print) -> int:
    from .run import MERGE_ORDER, merge_reports, runs_dir, write_report

    d = runs_dir(a.room)
    reps = {}
    for key in a.models or [m for m in MERGE_ORDER if (d / f"report-{m}.json").is_file()]:
        p = d / f"report-{key}.json"
        if not p.is_file():
            out(f"missing {p}; run `run --room {a.room} --model {key}` first")
            return 1
        reps[key] = json.loads(p.read_text(encoding="utf-8"))
    merged = merge_reports(reps)
    write_report(d / "report.json", merged)
    before = sum(o.get("n_candidates_before_dedupe", 0) for o in merged["objects"])
    after = sum(o.get("n_candidates_after_dedupe", 0) for o in merged["objects"])
    out(f"merged {sorted(reps)} -> {d / 'report.json'}; candidates {before} -> {after}")
    return 0


def cmd_review(a, *, out=print, serve=True) -> int:
    from .review import make_server

    srv = make_server(a.host, a.port, Path(a.cache_dir).expanduser() if a.cache_dir else None)
    out(f"label page on http://{a.host}:{a.port}/ (Ctrl-C to stop)")
    if not serve:
        srv.server_close()
        return 0
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    return 0


def cmd_calibrate(a, *, out=print) -> int:
    from .calibrate import calibrate
    from .paths import reports_root, ensure_private_dir
    from .review import load_report, read_labels

    rep = load_report(a.room)
    if rep is None:
        out(f"no report for {a.room}; run `run --room` first")
        return 1
    from .families import load_families

    fams = load_families()
    res = calibrate(rep, read_labels(a.room), a.target, families=None if fams is None else fams["map"])
    d = ensure_private_dir(reports_root())
    path = d / f"calibration-{a.room}.json"
    path.write_text(json.dumps(res, indent=2, ensure_ascii=False), encoding="utf-8")
    sel, lo = res["selection_on_all_labels"], res["leave_one_object_out"]
    out(f"labelled objects {res['labelled_objects']}; selection {sel}; LOOO accepted {lo['accepted']}, precision {lo['precision']}, interval {lo['interval']}; report {path}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="m9_match")
    sub = p.add_subparsers(dest="cmd", required=True)

    i = sub.add_parser("images", help="polite download of the catalogue images (assets.renoda.app only)")
    i.add_argument("--source", choices=["db", "manifest"], default="db")
    i.add_argument("--manifest", help="JSONL of image_id, product_id, url, sort_order, category_slug")
    i.add_argument("--dsn", default=catalog.DEFAULT_DSN)
    i.add_argument("--priority-ts", help="catalog.ts to read mapped slugs from (default: repo copy)")
    i.add_argument("--cache-dir", help=f"default {default_image_cache()}")
    i.add_argument("--limit", type=int, help="fetch at most N new images")
    i.add_argument("--interval", type=float, default=imagejob.MIN_INTERVAL, help="seconds between requests (>= 0.35)")
    i.add_argument("--dry-run", action="store_true", help="print counts, fetch nothing")
    i.add_argument("--purge-cache", action="store_true", help="delete cached images and index (embeddings stay)")
    i.add_argument("--yes", action="store_true")

    e = sub.add_parser("embed", help="embed cached images with SigLIP 2 / DINOv2")
    e.add_argument("--model", choices=sorted(BACKENDS) + ["all"], default="all")
    e.add_argument("--cache-dir")
    e.add_argument("--limit", type=int)
    e.add_argument("--batch-size", type=int, default=16)
    e.add_argument("--revision", help="pin a model revision (single model only)")
    e.add_argument("--device", help="default: mps if available, else cpu")

    f = sub.add_parser("features", help="dominant colour, quality flags, optional material probabilities")
    f.add_argument("--cache-dir")
    f.add_argument("--limit", type=int)
    f.add_argument("--material", action="store_true", help="needs siglip2 embeddings and loads the SigLIP 2 text tower")
    f.add_argument("--device")

    s = sub.add_parser("search", help="brute-force cosine search")
    s.add_argument("--model", choices=sorted(BACKENDS), required=True)
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--image", help="query image file (loads the model)")
    g.add_argument("--image-id", help="catalogue image id (uses the stored vector)")
    s.add_argument("--category", action="append", help="restrict to a category slug (repeatable)")
    s.add_argument("-k", type=int, default=5)
    s.add_argument("--device")

    b = sub.add_parser("bakeoff", help="same-product top-1 per model (report only)")
    b.add_argument("--models", choices=sorted(BACKENDS) + ["all"], default="all")
    b.add_argument("--n-products", type=int, default=200)
    b.add_argument("--seed", type=int, default=0)
    b.add_argument("--pairs", help="labelled pairs JSONL: crop, product_id, verdict[, category_slug]")
    b.add_argument("--crops-dir")
    b.add_argument("--device")
    r = sub.add_parser("run", help="match one saved room (read-only DB + bucket) and write runs/<room>/report.json")
    r.add_argument("--room", required=True)
    r.add_argument("--model", choices=sorted(BACKENDS), default="siglip2")
    r.add_argument("--dsn", default=catalog.DEFAULT_DSN)
    r.add_argument("--room-dsn", default="postgresql://keyif:keyif@localhost:5432/keyif_m9")
    r.add_argument("-k", type=int, default=5)
    r.add_argument("--device")

    sub.add_parser("families", help="derive product families from shared catalogue images -> features/families.json")
    mg = sub.add_parser("merge", help="merge runs/<room>/report-<model>.json into report.json for labelling")
    mg.add_argument("--room", required=True)
    mg.add_argument("--models", nargs="+", choices=sorted(BACKENDS), help="default: every report-<model>.json present")

    v = sub.add_parser("review", help="local label page, loopback only")
    v.add_argument("--host", default="127.0.0.1")
    v.add_argument("--port", type=int, default=3520)
    v.add_argument("--cache-dir")

    c = sub.add_parser("calibrate", help="leave-one-object-out t1/m selection from labels (report only)")
    c.add_argument("--room", required=True)
    c.add_argument("--target", type=float, default=0.95)
    return p


def main(argv=None, **kw) -> int:
    a = build_parser().parse_args(argv)
    try:
        return {"images": cmd_images, "embed": cmd_embed, "features": cmd_features, "search": cmd_search, "bakeoff": cmd_bakeoff, "run": cmd_run, "families": cmd_families, "merge": cmd_merge, "review": cmd_review, "calibrate": cmd_calibrate}[a.cmd](a, **kw)
    except (ValueError, imagejob.UrlRejected) as ex:
        print(f"error: {ex}", file=sys.stderr)
        return 2
