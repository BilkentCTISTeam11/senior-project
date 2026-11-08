"""Local label page (spec C6): stdlib http.server on 127.0.0.1 only, Turkish UI, no JavaScript, no external requests.

Labels are appended to ~/m9-match-data/labels/<roomId>.jsonl (never rewritten).
"""
from __future__ import annotations

import html
import json
import re
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from . import engine
from .imagejob import IMAGE_ID_RE, ImageCache
from .paths import data_root, ensure_private_dir

HOST, PORT = "127.0.0.1", 3520
VERDICTS = {
    "same": "Birebir aynı",
    "near": "Çok benzer (%95'e yakın)",
    "shape": "Şekil aynı, kaplama farklı",
    "different": "Değil",
    "unsure": "Emin değilim",
}
LEGEND = (
    "<b>Birebir aynı</b>: aynı ürün. <b>Çok benzer (%95'e yakın)</b>: şekil, renk ve doku neredeyse aynı; kabul edilebilir. "
    "<b>Şekil aynı, kaplama farklı</b>: biçim tutuyor ama renk/malzeme farklı. <b>Değil</b>: başka bir ürün. "
    "<b>Emin değilim</b>: karar veremedim. <b>Hiçbiri</b> (nesne başına): listede uygun ürün yok."
)
SAFE = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
LABEL_VERSION = 2


def labels_dir() -> Path:
    return ensure_private_dir(data_root() / "labels")


def label_path(room_id: str) -> Path:
    if not SAFE.match(room_id):
        raise ValueError("unsafe room id")
    return labels_dir() / f"{room_id}.jsonl"


def append_label(room_id: str, object_id: str, product_id: str | None, verdict: str, *, engine_version: str, thresholds_version: str | None, now=time.time) -> dict:
    """verdict: same|near|shape|different|unsure for a candidate, none for 'Hiçbiri' (product_id None)."""
    if verdict not in (*VERDICTS, "none"):
        raise ValueError("bad verdict")
    if (verdict == "none") != (product_id is None):
        raise ValueError("'none' takes no product; the others need one")
    rec = {
        "ts": now(), "iso": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now())), "room_id": room_id, "object_id": object_id,
        "product_id": product_id, "verdict": verdict, "engine_version": engine_version, "thresholds_version": thresholds_version, "label_version": LABEL_VERSION,
    }
    with open(label_path(room_id), "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        f.flush()
    return rec


def normalise_label(rec: dict) -> dict:
    """Version-1 rows: `same` meant "very similar, may reach 95 %", i.e. v2 `near`. Other v1 verdicts are unchanged."""
    if int(rec.get("label_version") or 1) < 2 and rec.get("verdict") == "same":
        return {**rec, "verdict": "near", "verdict_as_written": "same"}
    return rec


def read_labels(room_id: str) -> list[dict]:
    p = label_path(room_id)
    if not p.is_file():
        return []
    return [normalise_label(json.loads(x)) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]


def latest(labels: list[dict]) -> dict:
    """{(object_id, product_id or None): verdict}, last write wins."""
    return {(l["object_id"], l["product_id"]): l["verdict"] for l in labels}


def load_report(room_id: str) -> dict | None:
    if not SAFE.match(room_id):
        return None
    p = data_root() / "runs" / room_id / "report.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


def list_rooms() -> list[str]:
    root = data_root() / "runs"
    return sorted(d.name for d in root.iterdir() if (d / "report.json").is_file()) if root.is_dir() else []


CSS = """body{font:15px system-ui,sans-serif;margin:1rem auto;max-width:1100px;padding:0 1rem;background:#fafafa;color:#222}
.obj{background:#fff;border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}
.crops img{height:220px;margin:2px;border-radius:4px}.cands{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:.6rem}
.cand{border:1px solid #ccc;border-radius:6px;padding:.5rem;width:240px;font-size:13px}.cand img{width:100%;height:160px;object-fit:contain;background:#eee}.cand .thumbs{display:flex;flex-wrap:wrap;gap:2px;margin-top:2px}.cand .thumbs img{width:54px;height:54px}
.ok{color:#0a7a2f}.bad{color:#b3261e}.muted{color:#666}button{margin:2px 2px 0 0;padding:.3rem .5rem;cursor:pointer}
.legend{background:#fff8e1;border:1px solid #e6d9a8;border-radius:6px;padding:.5rem .7rem;font-size:13px}.fam{font-size:12px;color:#555}
.done{background:#e6f4ea}.mark{font-weight:bold}form{display:inline}"""


def _e(x) -> str:
    return html.escape("" if x is None else str(x))


def _f(x, nd=3) -> str:
    return "-" if x is None else f"{x:.{nd}f}"


def _btn(room, oid, pid, verdict, label, current) -> str:
    cls = ' class="mark"' if current == verdict else ""
    return (
        f'<form method="post" action="/label"><input type="hidden" name="room" value="{_e(room)}">'
        f'<input type="hidden" name="object" value="{_e(oid)}"><input type="hidden" name="product" value="{_e(pid or "")}">'
        f'<input type="hidden" name="verdict" value="{verdict}"><button{cls}>{label}</button></form>'
    )


def _family_line(members) -> str:
    if not members:
        return ""
    names = "; ".join(_e(m.get("name") or m.get("product_id")) for m in members[:6])
    more = f" (+{len(members) - 6})" if len(members) > 6 else ""
    return f'<div class="fam" title="{names}">aynı aile: {len(members) + 1} ürün (gizlenen {len(members)}){more}</div>'


from .calibrate import _label  # noqa: E402  (same carry-over rule as calibration)


def render_room(report: dict, labels: list[dict]) -> str:
    room = report["room_id"]
    cur = latest(labels)
    parts = [f"<h1>Oda {_e(room)}</h1><p class='legend'>{LEGEND}</p><p><a href='/'>Odalar</a> · model {_e(report.get('model'))} · motor {_e(report.get('engine_version'))}"
             f" · {'eşik yok (kalibre değil)' if not report.get('thresholds') else 'eşikler: ' + _e(report['thresholds'])}</p>"]
    for o in report["objects"]:
        oid = o["object_id"]
        none_cur = cur.get((oid, None))
        decided = none_cur or any(_label(cur, oid, c) for c in o["candidates"])
        parts.append(f'<div class="obj{" done" if decided else ""}" id="o-{_e(oid)}"><h3>{_e(o["category"])} <span class="muted">({_e(o.get("rawCategory"))})</span></h3>')
        b = o["box"]
        parts.append(f'<p class="muted">{_f(b["w"],2)} × {_f(b["h"],2)} × {_f(b["d"],2)} m · renk {_e(o.get("colorHex"))} · kanıt {o["evidence"]["crops"]} kare / {o["evidence"]["bins"]} açı'
                     f' · karar {_e(o["decision"])} / {_e(o.get("abstain_code"))} · olurdu: {_e(o.get("would_be"))}</p>')
        parts.append('<div class="crops">' + "".join(f'<a href="/crop/{_e(room)}/{_e(oid)}/{_e(c.get("key", c["index"]))}" target="_blank"><img src="/crop/{_e(room)}/{_e(oid)}/{_e(c.get("key", c["index"]))}" alt="kırpma"></a>' for c in o["crops"]) + "</div>")
        parts.append('<div class="cands">')
        for c in o["candidates"]:
            pid, d = c["product_id"], c["dims"]
            ids = c.get("image_ids") or []
            img = (f'<a href="/product-image/{_e(ids[0])}" target="_blank"><img src="/product-image/{_e(ids[0])}" alt=""></a>'
                   + ('<div class="thumbs">' + "".join(f'<a href="/product-image/{_e(i)}" target="_blank"><img src="/product-image/{_e(i)}" alt=""></a>' for i in ids[1:8]) + "</div>" if len(ids) > 1 else "")
                   ) if ids else "<div class='muted'>görsel yok</div>"
            g = c["gates"]
            vet = ", ".join(c["vetoes"]) or "yok"
            parts.append(
                f'<div class="cand">{img}<div><b>#{c["rank"]}</b> {_e(c["name"])}'
                + (f' <span class="muted">[{_e(c["found_by"])}]</span>' if c.get("found_by") else "")
                + "</div>"
                + _family_line(c.get("family_members"))
                + f'<div class="muted">{_f(d["w"],2)} × {_f(d["h"],2)} × {_f(d["d"],2)} m</div>'
                f'<div>benzerlik medyan {_f(c["s_app_median"])} · en iyi 3 {_f(c["best3_mean"])}</div>'
                f'<div>boyut <span class="{"ok" if g["size"]["passed"] else "bad"}">{"geçti" if g["size"]["passed"] else _e(g["size"].get("code"))}</span>'
                f' · yüz <span class="{"ok" if g["facet"]["passed"] else "bad"}">{"geçti" if g["facet"]["passed"] else _e(",".join(g["facet"]["conflicts"]))}</span></div>'
                f'<div>renk dE {_f(c["colour"].get("dE2000"),1)} ({_e(c["colour"].get("mode"))}) · veto: {_e(vet)}</div>'
                + "".join(_btn(room, oid, pid, v, lab, _label(cur, oid, c)) for v, lab in VERDICTS.items())
                + "</div>"
            )
        parts.append("</div>" + _btn(room, oid, None, "none", "Hiçbiri", none_cur) + "</div>")
    return _page("Etiketleme", "".join(parts))


def render_index(rooms: list[str]) -> str:
    items = "".join(f'<li><a href="/room/{_e(r)}">{_e(r)}</a></li>' for r in rooms) or "<li>Henüz rapor yok (önce <code>run</code>).</li>"
    return _page("Odalar", f"<h1>Odalar</h1><ul>{items}</ul>")


def _page(title: str, body: str) -> str:
    return f'<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>{_e(title)}</title><style>{CSS}</style></head><body>{body}</body></html>'


class Handler(BaseHTTPRequestHandler):
    server_version = "m9-review"
    cache_root: Path | None = None

    def log_message(self, *a):  # quiet
        pass

    def _send(self, code, body: bytes, ctype="text/html; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if "Content-Security-Policy" not in (extra or {}):
            self.send_header("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").lower()
        port = self.server.server_address[1]
        return host in (f"127.0.0.1:{port}", f"localhost:{port}")

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        path = urlsplit(self.path).path
        if path.startswith("/gen/"):
            from .gen import web

            return web.handle_get(self, path)
        if path == "/":
            return self._send(200, render_index(list_rooms()).encode())
        m = re.fullmatch(r"/room/([A-Za-z0-9._-]{1,80})", path)
        if m:
            rep = load_report(m.group(1))
            return self._send(200, render_room(rep, read_labels(m.group(1))).encode()) if rep else self._send(404, b"yok", "text/plain")
        m = re.fullmatch(r"/crop/([A-Za-z0-9._-]{1,80})/([A-Za-z0-9._-]{1,80})/((?:gen-)?\d{1,2})", path)
        if m:
            p = data_root() / "runs" / m.group(1) / "crops" / m.group(2) / f"{m.group(3)}.jpg"
            return self._send(200, p.read_bytes(), "image/jpeg") if p.is_file() else self._send(404, b"yok", "text/plain")
        m = re.fullmatch(r"/product-image/([A-Za-z0-9_-]{1,64})", path)
        if m and IMAGE_ID_RE.match(m.group(1)):
            from .paths import default_image_cache

            cache = ImageCache(self.cache_root or default_image_cache(), create=False)
            e = cache.entries.get(m.group(1))
            if e is not None and e.status == "ok":
                p = cache.path_of(e)
                if p.is_file():
                    ext = p.suffix.lower().lstrip(".")
                    ctype = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp", "gif": "image/gif", "avif": "image/avif"}.get(ext, "application/octet-stream")
                    return self._send(200, p.read_bytes(), ctype)
            return self._send(404, b"yok", "text/plain")
        return self._send(404, b"yok", "text/plain")

    def do_POST(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        origin = self.headers.get("Origin")
        port = self.server.server_address[1]
        if origin and origin not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return self._send(403, b"forbidden", "text/plain")
        if urlsplit(self.path).path.startswith("/gen/"):
            from .gen import web

            return web.handle_post(self, urlsplit(self.path).path)
        if urlsplit(self.path).path != "/label":
            return self._send(404, b"yok", "text/plain")
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 4096:
            return self._send(400, b"bad", "text/plain")
        q = {k: v[0] for k, v in parse_qs(self.rfile.read(n).decode("utf-8", "replace")).items()}
        room, oid, pid, verdict = q.get("room", ""), q.get("object", ""), q.get("product") or None, q.get("verdict", "")
        rep = load_report(room)
        obj = next((o for o in rep["objects"] if o["object_id"] == oid), None) if rep else None
        if obj is None or (pid is not None and pid not in {c["product_id"] for c in obj["candidates"]}):
            return self._send(400, b"bad", "text/plain")
        try:
            append_label(room, oid, pid, verdict, engine_version=rep["engine_version"], thresholds_version=(rep.get("thresholds") or {}).get("version"))
        except ValueError:
            return self._send(400, b"bad", "text/plain")
        return self._send(303, b"", "text/plain", {"Location": f"/room/{room}#o-{oid}"})


def make_server(host: str = HOST, port: int = PORT, cache_root: Path | None = None) -> ThreadingHTTPServer:
    if host not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("the label page binds to loopback only")
    handler = type("BoundHandler", (Handler,), {"cache_root": cache_root})
    return ThreadingHTTPServer((host, port), handler)
