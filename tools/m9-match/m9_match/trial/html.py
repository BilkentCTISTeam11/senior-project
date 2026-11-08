"""compare.html: one local file, no JavaScript, nothing uploaded. Crops and catalogue photos are file:// links into ~/m9-match-data
(catalogue photos fall back to their public https URL when not cached). Open it from disk."""
from __future__ import annotations

import html
from pathlib import Path
from urllib.parse import urlsplit

PATH_TR = {"A-candidate": "A adayı (mutfak/modül)", "B": "B benzer ürün", "keep-box": "kutu kalsın"}
CSS = """body{font:14px/1.45 system-ui,sans-serif;margin:1.2rem;color:#1d1d1f;background:#fafafa}h1{font-size:1.3rem}h2{font-size:1.05rem;margin:0 0 .4rem}
.card{background:#fff;border:1px solid #ddd;border-radius:8px;padding:.8rem;margin:.8rem 0}.muted{color:#666;font-size:12px}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;color:#fff}.A{background:#8a5a00}.B{background:#1b6e3c}.K{background:#777}
.members{display:flex;flex-wrap:wrap;gap:.6rem;margin:.5rem 0}.mem{border:1px solid #eee;border-radius:6px;padding:.3rem;font-size:12px;max-width:230px}
.mem img{height:110px;margin:1px;border-radius:4px;vertical-align:top}.cands{display:flex;gap:.8rem;flex-wrap:wrap;margin-top:.5rem}
.cand{border:1px solid #e0e0e0;border-radius:6px;padding:.4rem;width:250px;font-size:12px}.cand img{width:100%;height:150px;object-fit:contain;background:#f1f1f1;border-radius:4px}
table.c{border-collapse:collapse;margin-top:.3rem}table.c td{padding:0 6px 0 0}.bad{color:#b00020}"""


def _e(x) -> str:
    return html.escape("" if x is None else str(x), quote=True)


def _f(x, n=2) -> str:
    return "-" if x is None else f"{x:.{n}f}"


def _uri(p: str | Path) -> str:
    return Path(p).resolve().as_uri()


CSP = "default-src 'self' file: https://assets.renoda.app; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' file: https://assets.renoda.app"


def safe_remote(url) -> str | None:
    """Only https://assets.renoda.app/... (no userinfo, no other port) may be used as an image source."""
    try:
        p = urlsplit(str(url or ""))
        ok = p.scheme == "https" and p.hostname == "assets.renoda.app" and p.username is None and p.password is None and p.port in (None, 443)
    except ValueError:
        return None
    return str(url) if ok else None


def product_img(c: dict, image_idx: dict) -> str:
    e = image_idx.get(c.get("image_id") or "")
    src = _uri(e["file"]) if e and e.get("file") else safe_remote((e or {}).get("url"))
    return f'<img src="{_e(src)}" alt="{_e(c["name"])}" loading="lazy">' if src else f'<div class="muted">foto yok &middot; GLB {_e(c["glb"])}</div>'


def render(plan: dict, crops: dict, image_idx: dict) -> str:
    s = plan["summary"]
    rows_by_group: dict[str, list[dict]] = {}
    for r in plan["objects"]:
        rows_by_group.setdefault(r["group"], []).append(r)
    out = [f'<!doctype html><html lang="tr"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{_e(CSP)}"><title>A-B-C deneme: {_e(plan["room_id"][:8])}</title><style>{CSS}</style>']
    out.append(f'<h1>A-B-C deneme planı &middot; oda {_e(plan["room_id"][:8])}</h1>')
    out.append(f'<p class="muted">{_e(plan["created_at"])} &middot; {s["objects"]} nesne, {s["groups"]} grup &middot; B (eşik {s["threshold"]}, fotoğrafsız {s["threshold_size_only"]}): {s["objects_b_at_or_above_threshold"]} nesne '
               f'&middot; A adayı: {s["by_path"]["A-candidate"]} &middot; kutu kalsın: {s["by_path"]["keep-box"]}. Fotoğraflar yerel dosya bağlantısıdır, hiçbir şey yüklenmez. '
               f'Ölçek (±%15) ve renk tonu editörde henüz yok: <b>ham</b> puan bugünkü yerleştirmeyi, <b>ölçekli</b> puan sıralamayı, <b>tonlu</b> puan renk tonu gelirse durumu gösterir.</p>')
    order = sorted((g for g in plan["groups"]), key=lambda g: (g["b_decision"] != "benzer", g["category"], g["id"]))
    for g in order:
        rows = rows_by_group.get(g["id"], [])
        paths = sorted({r["path"] for r in rows})
        badges = " ".join(f'<span class="badge {"A" if p == "A-candidate" else ("B" if p == "B" else "K")}">{_e(PATH_TR[p])}</span>' for p in paths)
        out.append(f'<div class="card"><h2>{_e(g["id"])} &middot; {_e(g["category"])} &middot; {len(rows)} nesne &middot; {" × ".join(_f(x) for x in g["size_m"])} m {badges}</h2>')
        out.append(f'<div class="muted">grup: {_e(g["basis"])}{" (min benzerlik " + _f(g["min_sim"]) + ")" if g["min_sim"] is not None else ""}'
                   f'{"; fotoğrafsız üyeler: " + _e(", ".join(g["inherited"])) if g["inherited"] else ""} &middot; renk kaynağı: {_e(g["colour_source"] or "yok")} &middot; '
                   f'{_e(g["b_reason"]) if g["b_reason"] else "B kararı: benzer"}</div><div class="members">')
        for r in rows:
            items = crops.get(r["object_id"], [])
            thumbs = "".join(f'<a href="{_e(_uri(c.path))}" target="_blank"><img src="{_e(_uri(c.path))}" alt="{_e(c.kind)} {c.index}" loading="lazy"></a>' for c in items) or '<span class="muted">foto yok</span>'
            extra = f' &middot; <b>{_e(r["owner_label"])}</b>' if r["owner_label"] else ""
            flag = f'<br><span class="muted">{_e(r["path_reason"])}</span>' if r["path"] != "B" and r["path_reason"] else ""
            out.append(f'<div class="mem"><b>{_e(r["object"])}</b> {" × ".join(_f(x) for x in r["size_m"])} m{extra}<br>{thumbs}<br>'
                       f'<span class="muted">{_e(PATH_TR[r["path"]])}; MATCH {r["crops"]["MATCH"]} / GEN {r["crops"]["GEN"]}</span>{flag}</div>')
        out.append('</div><div class="cands">')
        if not g["candidates"]:
            out.append('<span class="muted">uygun katalog ürünü yok</span>')
        for i, c in enumerate(g["candidates"], 1):
            k = c["components"]
            fit = ('' if k["fits_scaled"] else ' <span class="bad">sığmıyor</span>') + (' <span class="muted">yükseklik farkı</span>' if k.get("height_off") else '')
            out.append(f'<div class="cand">{product_img(c, image_idx)}<div><b>{i}. {_e(c["name"])}</b>{fit}</div><div class="muted">{_e(c["product_id"][:8])} &middot; {_e(c["glb"])}<br>'
                       f'{" × ".join(_f(x) for x in c["size_m"])} m (g × y × d)</div>'
                       f'<table class="c"><tr><td>puan (ölçekli)</td><td><b>{_f(c["score_scaled"])}</b></td></tr><tr><td>ham / tonlu</td><td>{_f(c["score_raw"])} / {_f(c["score_tinted"])}</td></tr>'
                       f'<tr><td>kategori</td><td>{_f(k["category"])}</td></tr><tr><td>görünüm</td><td>{_f(k["appearance"])} {_e(k["appearance_cos"]) if k["appearance_cos"] else ""}</td></tr>'
                       f'<tr><td>malzeme</td><td>{_f(k["material"])}</td></tr><tr><td>renk</td><td>{_f(k["colour"])} (dE {_f(k["colour_dE2000"], 1)})</td></tr>'
                       f'<tr><td>boyut ham / ölçekli</td><td>{_f(k["size_raw"])} / {_f(k["size_scaled"])} (×{_f(k["scale"], 2)})</td></tr></table></div>')
        out.append('</div></div>')
    keep = [r for r in plan["objects"] if r["group"] == "-"]
    if keep:
        out.append('<div class="card"><h2>Yapı elemanları (değiştirilmez)</h2><p class="muted">' + _e(", ".join(f'{r["object"]} {r["category"]}' for r in keep)) + '</p></div>')
    if plan.get("warnings"):
        out.append('<div class="card"><h2>Uyarılar</h2><ul>' + "".join(f"<li>{_e(w)}</li>" for w in plan["warnings"]) + "</ul></div>")
    return "".join(out) + "</html>"
