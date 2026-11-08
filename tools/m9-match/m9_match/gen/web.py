"""Comparison page for the review server: /gen/<room> (crop + three.js preview per output + pick buttons).

Outputs are served only from the gen directory after path validation; picks are appended to gen/<room>/picks.jsonl with the same
host/origin checks as labels. three.js is loaded from a pinned jsDelivr version; the page's CSP allows only that origin for scripts
(the import map is authorised by hash).
"""
from __future__ import annotations

import base64
import hashlib
import html
import json
import re
import time
from urllib.parse import parse_qs, urlsplit

from ..paths import is_inside
from .common import ENDPOINT_SOURCE, endpoint_slug, gen_root, read_json, room_dir, SAFE
from .report import read_picks

THREE = "https://cdn.jsdelivr.net/npm/three@0.170.0"
IMPORT_MAP = json.dumps({"imports": {"three": f"{THREE}/build/three.module.js", "three/addons/": f"{THREE}/examples/jsm/"}})
SLUGS = {endpoint_slug(e): e for e in ENDPOINT_SOURCE}
OBJ = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]{0,79}")

VIEWER_JS = """import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
for (const el of document.querySelectorAll('[data-glb]')) {
  const w = el.clientWidth || 260, h = 260;
  const r = new THREE.WebGLRenderer({ antialias: true }); r.setSize(w, h); el.appendChild(r.domElement);
  const s = new THREE.Scene(); s.background = new THREE.Color(0xeeeeee);
  s.add(new THREE.HemisphereLight(0xffffff, 0x888888, 1.6)); const d = new THREE.DirectionalLight(0xffffff, 1.2); d.position.set(2, 4, 3); s.add(d);
  const cam = new THREE.PerspectiveCamera(40, w / h, 0.05, 100);
  const ctl = new OrbitControls(cam, r.domElement);
  new GLTFLoader().load(el.dataset.glb, (g) => {
    s.add(g.scene);
    const b = new THREE.Box3().setFromObject(g.scene), c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3()), m = Math.max(sz.x, sz.y, sz.z);
    cam.position.set(c.x + m * 1.3, c.y + m * 0.9, c.z + m * 1.6); ctl.target.copy(c); ctl.update();
    const grid = new THREE.GridHelper(Math.max(2, m * 2), 10); s.add(grid);
    const bx = new THREE.Box3Helper(b, 0x2e7d32); s.add(bx);
  }, undefined, () => { el.textContent = 'model yüklenemedi'; });
  (function loop() { requestAnimationFrame(loop); ctl.update(); r.render(s, cam); })();
}
"""

CSS = """body{font:15px system-ui,sans-serif;margin:1rem auto;max-width:1200px;padding:0 1rem;background:#fafafa;color:#222}
.obj{background:#fff;border:1px solid #ddd;border-radius:8px;padding:1rem;margin:1rem 0}.row{display:flex;gap:.8rem;flex-wrap:wrap}
.card{border:1px solid #ccc;border-radius:6px;padding:.5rem;width:280px;font-size:13px}.card [data-glb]{width:262px;height:260px;background:#eee}
.crop img{height:260px;border-radius:4px}.muted{color:#666}button{margin:2px;padding:.3rem .5rem;cursor:pointer}.mark{font-weight:bold}form{display:inline}"""


def _e(x) -> str:
    return html.escape("" if x is None else str(x))


def csp_for_gen() -> str:
    h = base64.b64encode(hashlib.sha256(IMPORT_MAP.encode()).digest()).decode()
    return (f"default-src 'none'; script-src 'self' https://cdn.jsdelivr.net/npm/three@0.170.0/ 'sha256-{h}'; img-src 'self' data: blob:; connect-src 'self'; "
            "style-src 'unsafe-inline'; form-action 'self'")


def load_plan(room_id: str) -> dict | None:
    if not SAFE.match(room_id):
        return None
    return read_json(gen_root() / room_id / "plan.json")


def latest_pick(picks: list[dict]) -> dict:
    return {p["object_id"]: p.get("endpoint") for p in picks}


def append_pick(room_id: str, object_id: str, endpoint: str | None, now=time.time) -> dict:
    if endpoint is not None and endpoint not in ENDPOINT_SOURCE:
        raise ValueError("bad endpoint")
    rec = {"ts": now(), "iso": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now())), "room_id": room_id, "object_id": object_id, "endpoint": endpoint}
    with open(room_dir(room_id) / "picks.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        f.flush()
    return rec


def render_page(room_id: str, plan: dict) -> str:
    cur = latest_pick(read_picks(room_id))
    root = room_dir(room_id)
    parts = [f"<h1>Üretilen modeller · oda {_e(room_id)}</h1><p class='muted'>Kırpma solda; her çıktı oda kutusuna oturtulmuş (fitted.glb). Birini seçin ya da “Hiçbiri”.</p>"]
    for o in plan["objects"]:
        oid = o["object_id"]
        parts.append(f'<div class="obj" id="o-{_e(oid)}"><h3>{_e(o["category"])} <span class="muted">{_e(oid[:8])} · {o["box"]["w"]:.2f}×{o["box"]["h"]:.2f}×{o["box"]["d"]:.2f} m</span></h3><div class="row">')
        if (root / oid / "input.jpg").is_file():
            parts.append(f'<div class="crop"><img src="/gen/{_e(room_id)}/crop/{_e(oid)}" alt="kırpma"></div>')
        for slug, ep in SLUGS.items():
            d = root / oid / slug
            if not (d / "fitted.glb").is_file():
                continue
            fit = read_json(d / "fit.json", {})
            call = read_json(d / "call.json", {})
            mark = ' class="mark"' if cur.get(oid) == ep else ""
            parts.append(
                f'<div class="card"><div data-glb="/gen/{_e(room_id)}/model/{_e(oid)}/{_e(slug)}"></div><b>{_e(ENDPOINT_SOURCE[ep])}</b> · ${call.get("price", 0):.3f}'
                f'<div class="muted">{fit.get("fitted_tris")} üçgen · {(fit.get("fitted_bytes") or 0) / 1e6:.1f} MB · {_e(fit.get("texture_kind"))}<br>'
                f'oran hatası w {100 * fit["aspect_error"]["w"]:+.0f}% h {100 * fit["aspect_error"]["h"]:+.0f}% d {100 * fit["aspect_error"]["d"]:+.0f}% · {_e(fit.get("fit"))}</div>'
                f'<form method="post" action="/gen/pick"><input type="hidden" name="room" value="{_e(room_id)}"><input type="hidden" name="object" value="{_e(oid)}">'
                f'<input type="hidden" name="endpoint" value="{_e(ep)}"><button{mark}>Bunu seç</button></form></div>' if fit.get("aspect_error") else
                f'<div class="card"><b>{_e(ENDPOINT_SOURCE[ep])}</b><div class="muted">henüz fit edilmedi</div></div>')
        none_mark = ' class="mark"' if oid in cur and cur[oid] is None else ""
        parts.append(f'</div><form method="post" action="/gen/pick"><input type="hidden" name="room" value="{_e(room_id)}"><input type="hidden" name="object" value="{_e(oid)}">'
                     f'<input type="hidden" name="endpoint" value=""><button{none_mark}>Hiçbiri</button></form></div>')
    body = "".join(parts)
    return (f'<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Üretim karşılaştırma</title><style>{CSS}</style>'
            f'<script type="importmap">{IMPORT_MAP}</script></head><body>{body}<script type="module" src="/gen/static/viewer.js"></script></body></html>')


def handle_get(h, path: str) -> None:
    send = h._send
    csp = {"Content-Security-Policy": csp_for_gen()}
    if path == "/gen/static/viewer.js":
        return send(200, VIEWER_JS.encode(), "text/javascript; charset=utf-8", csp)
    m = re.fullmatch(r"/gen/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})", path)
    if m:
        plan = load_plan(m.group(1))
        return send(200, render_page(m.group(1), plan).encode(), extra=csp) if plan else send(404, b"yok", "text/plain")
    m = re.fullmatch(r"/gen/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/crop/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})", path)
    if m and load_plan(m.group(1)):
        p = gen_root() / m.group(1) / m.group(2) / "input.jpg"
        if p.is_file() and is_inside(p, gen_root()):
            return send(200, p.read_bytes(), "image/jpeg")
        return send(404, b"yok", "text/plain")
    m = re.fullmatch(r"/gen/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/model/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/([A-Za-z0-9_][A-Za-z0-9._-]{0,119})", path)
    if m and load_plan(m.group(1)) and m.group(3) in SLUGS:
        p = gen_root() / m.group(1) / m.group(2) / m.group(3) / "fitted.glb"
        if p.is_file() and is_inside(p, gen_root()):
            return send(200, p.read_bytes(), "model/gltf-binary")
    return send(404, b"yok", "text/plain")


def handle_post(h, path: str) -> None:
    send = h._send
    if path != "/gen/pick":
        return send(404, b"yok", "text/plain")
    n = int(h.headers.get("Content-Length") or 0)
    if n <= 0 or n > 4096:
        return send(400, b"bad", "text/plain")
    q = {k: v[0] for k, v in parse_qs(h.rfile.read(n).decode("utf-8", "replace"), keep_blank_values=True).items()}
    room, oid, ep = q.get("room", ""), q.get("object", ""), q.get("endpoint") or None
    plan = load_plan(room)
    if not plan or oid not in {o["object_id"] for o in plan["objects"]}:
        return send(400, b"bad", "text/plain")
    if ep is not None and ep not in ENDPOINT_SOURCE:
        return send(400, b"bad", "text/plain")
    if ep is not None and not (gen_root() / room / oid / endpoint_slug(ep) / "fitted.glb").is_file():
        return send(400, b"bad", "text/plain")
    try:
        append_pick(room, oid, ep)
    except ValueError:
        return send(400, b"bad", "text/plain")
    return send(303, b"", "text/plain", {"Location": f"/gen/{room}#o-{oid}"})
