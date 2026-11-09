"""compare.html for the Objaverse trial: one local file, no JavaScript, nothing uploaded. Per object: the crop photo(s), the best catalogue
candidate from plan.json, and the top-3 Objaverse candidates (thumbnail, licence, score, size). Crops and thumbnails are file:// links."""
from __future__ import annotations

import html
from pathlib import Path

from ..trial import html as trial_html

CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src file:; script-src 'none'"
CSS = trial_html.CSS + """
.ov{border-color:#9bb7e0}.lic{display:inline-block;padding:0 6px;border-radius:8px;background:#e8f0fe;font-size:11px}.same{color:#666;font-size:12px}
.pass{color:#1b6e3c;font-weight:600}.crop img{height:140px;margin:2px;border-radius:4px}h2 small{font-weight:normal;color:#666}"""


def _e(x) -> str:
    return html.escape("" if x is None else str(x), quote=True)


def _f(x, n=2) -> str:
    return "-" if x is None else f"{x:.{n}f}"


def _uri(p) -> str:
    return Path(p).resolve().as_uri()


def cand_card(c: dict, rank: int, thumb_dir: Path) -> str:
    k, fit, g = c["components"], c["fit"], c["glb"]
    t = thumb_dir / f"{c['uid']}.jpg"
    img = f'<img src="{_e(_uri(t))}" alt="{_e(c["name"])}" loading="lazy">' if t.is_file() else '<div class="muted">no thumbnail</div>'
    warn = "" if fit["native_scale_plausible"] else f' <span class="bad">needs x{fit["native_ratio"]:.3g} rescale</span>'
    return (f'<div class="cand">{img}<div><b>{rank}. {_e(c["name"])}</b> <span class="lic">{_e(c["spdx"])}</span></div>'
            f'<div class="muted">{_e(c["author"])} &middot; <a href="{_e(c["source_url"])}">source</a> &middot; LVIS {_e(", ".join(c["lvis"]))}</div>'
            f'<table class="c"><tr><td>score (scaled)</td><td><b>{_f(c["score"])}</b></td></tr><tr><td>raw / tinted</td><td>{_f(c["score_raw"])} / {_f(c["score_tinted"])}</td></tr>'
            f'<tr><td>category</td><td>{_f(k["category"])}</td></tr><tr><td>appearance</td><td>{_f(k["appearance"])} {_e(k["appearance_cos"])}</td></tr>'
            f'<tr><td>colour</td><td>{_f(k["colour"])} (dE {_f(k["colour_dE2000"], 1)})</td></tr><tr><td>size (scaled)</td><td>{_f(k["size_scaled"])}</td></tr>'
            f'<tr><td>size after fit</td><td>{" x ".join(_f(x) for x in fit["size_m_after_fit"])} m ({_e(fit["upright"])}){warn}</td></tr>'
            f'<tr><td>GLB</td><td>{g["tris"]:,} tris &middot; {g["bytes"] / 1e6:.1f} MB &middot; native {" x ".join(_f(x, 3) for x in g["extents_native"])}</td></tr></table></div>')


def render(scores: dict, plan: dict, crops_dir: Path, thumb_dir: Path, image_idx: dict) -> str:
    rows = {r["object_id"]: r for r in plan["objects"]}
    groups = {g["group"]: g for g in scores["groups"]}
    th = scores["params"]["thresholds"]
    out = [f'<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{_e(CSP)}"><title>Objaverse trial: {_e(scores["room_id"][:8])}</title><style>{CSS}</style>']
    c = scores["counts"]
    out.append(f'<h1>Objaverse 1.0 vs catalogue &middot; room {_e(scores["room_id"][:8])}</h1><p class="muted">{_e(scores["created_at"])} &middot; {c["objects"]} objects (keep-box and B), {c["groups"]} groups &middot; '
               f'{c["glb_tried"]} GLBs fetched &middot; only CC0 / CC-BY models. Score = category + appearance + colour + size as in trial/score.py (material not scored; Objaverse size = box shape '
               f'after a uniform rescale). Thresholds under test: {th[0]} / {th[1]}. Photos and thumbnails are local file links; nothing is uploaded.</p>')
    seen_group: dict[str, str] = {}
    order = sorted(scores["objects"], key=lambda o: (o["path"] != "keep-box", o["category"], o["group"], o["object_id"]))
    for o in order:
        g = groups[o["group"]]
        r = rows[o["object_id"]]
        crop_files = sorted((crops_dir / o["object_id"]).glob("*.jpg")) if (crops_dir / o["object_id"]).is_dir() else []
        crop_html = "".join(f'<a href="{_e(_uri(p))}"><img src="{_e(_uri(p))}" alt="{_e(p.name)}" loading="lazy"></a>' for p in crop_files) or '<span class="muted">no crop photo</span>'
        best = g["top"][0]["score"] if g["top"] else None
        verdict = ""
        if best is not None:
            verdict = " ".join(f'<span class="{"pass" if best >= t else "muted"}">{"&ge;" if best >= t else "&lt;"}{t}</span>' for t in th)
        out.append(f'<div class="card ov"><h2>{_e(o["object"])} &middot; {_e(o["category"])} <small>{" x ".join(_f(x) for x in r["size_m"])} m &middot; plan path <b>{_e(o["path"])}</b> &middot; group {_e(o["group"])} '
                   f'&middot; {_e(o["basis"])}</small></h2>')
        out.append(f'<div class="crop">{crop_html}</div>')
        out.append(f'<div class="muted">best Objaverse {_f(best)} vs best catalogue {_f(o["catalogue_best"])} &middot; {verdict}'
                   f'{" &middot; colour from " + _e(g["colour_source"]) if g["colour_source"] else ""}{"" if g["has_photo_vectors"] else " &middot; <b>no photo vectors: size/colour only, not comparable</b>"}</div>')
        if o["group"] in seen_group:
            out.append(f'<p class="same">Same candidates as {_e(seen_group[o["group"]])} (same group).</p></div>')
            continue
        seen_group[o["group"]] = o["object"]
        out.append('<div class="cands">')
        cb = g["catalogue_best"]
        if cb:
            k = cb["components"]
            out.append(f'<div class="cand">{trial_html.product_img(cb, image_idx)}<div><b>Catalogue best: {_e(cb["name"])}</b></div><div class="muted">{" x ".join(_f(x) for x in cb["size_m"])} m</div>'
                       f'<table class="c"><tr><td>score (scaled)</td><td><b>{_f(cb["score"])}</b></td></tr><tr><td>appearance</td><td>{_f(k["appearance"])}</td></tr><tr><td>colour</td><td>{_f(k["colour"])}</td></tr>'
                       f'<tr><td>size (scaled)</td><td>{_f(k["size_scaled"])}</td></tr></table></div>')
        else:
            out.append('<div class="cand"><span class="muted">no catalogue candidate</span></div>')
        if not g["top"]:
            why = "; ".join(f'{t["name"][:30]}: {", ".join(t["failed"])}' for t in g["tried"][:4])
            out.append(f'<div class="cand"><span class="muted">no Objaverse candidate passed ({len(g["tried"])} GLBs tried). {_e(why)}</span></div>')
        for i, cand in enumerate(g["top"], 1):
            out.append(cand_card(cand, i, thumb_dir))
        out.append('</div></div>')
    return "".join(out) + "</html>"
