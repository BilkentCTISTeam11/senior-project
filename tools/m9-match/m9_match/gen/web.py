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
from .common import ENDPOINT_SOURCE, V2_ENDPOINT, endpoint_slug, gen_root, pick_key, read_json, room_dir, split_pick, SAFE
from .report import read_picks

THREE = "https://cdn.jsdelivr.net/npm/three@0.170.0"
IMPORT_MAP = json.dumps({"imports": {"three": f"{THREE}/build/three.module.js", "three/addons/": f"{THREE}/examples/jsm/"}})
SLOTS = [(V2_ENDPOINT, ""), (V2_ENDPOINT, "v2")]  # SAM 3D v1 and v2 side by side (owner 2026-11-08: TRELLIS/Hunyuan dropped)
SLUGS = {endpoint_slug(e, v): pick_key(e, v) for e, v in SLOTS}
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
    g.scene.rotation.y = (Number(el.dataset.yaw) || 0) * Math.PI / 180;
    s.add(g.scene);
    const b = new THREE.Box3().setFromObject(g.scene), c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3()), m = Math.max(sz.x, sz.y, sz.z);
    // Camera from the photo's azimuth in the object frame (angle from +Z toward +X), slightly above.
    const phi = (Number(el.dataset.phi) || 0) * Math.PI / 180, dist = m * 2.0;
    cam.position.set(c.x + Math.sin(phi) * dist, c.y + m * 0.6, c.z + Math.cos(phi) * dist); ctl.target.copy(c); ctl.update();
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
    if endpoint is not None and split_pick(endpoint)[0] not in ENDPOINT_SOURCE:
        raise ValueError("bad endpoint")
    rec = {"ts": now(), "iso": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now())), "room_id": room_id, "object_id": object_id, "endpoint": endpoint}
    with open(room_dir(room_id) / "picks.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        f.flush()
    return rec


YAWS = (0, 90, 180, 270)


def read_yaws(room_id: str) -> dict:
    """Latest owner yaw (degrees, 90 steps) per object from gen/<room>/yaws.jsonl (append-only)."""
    p = room_dir(room_id) / "yaws.jsonl"
    out: dict = {}
    if p.is_file():
        for line in p.read_text(encoding="utf-8").splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if r.get("deg") in YAWS:
                out[r["object_id"]] = r["deg"]
    return out


def append_yaw(room_id: str, object_id: str, deg: int, now=time.time) -> dict:
    if deg not in YAWS:
        raise ValueError("bad yaw")
    rec = {"ts": now(), "room_id": room_id, "object_id": object_id, "deg": deg}
    with open(room_dir(room_id) / "yaws.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")
        f.flush()
    return rec


VIEW_FILE = re.compile(r"gen-[0-3]\.jpg|overlay\.jpg")


def _gen_views_html(room_id: str, oid: str, root) -> str:
    """M9-1c2: every GEN photo of the object, then the model rendered from the best view's camera over that photo, and the
    multi-view coverage. SAM 3D only (no other endpoint is shown)."""
    vd = root / oid / "views"
    if not vd.is_dir():
        return ""
    mv = read_json(root / oid / "multiview.json", {})
    out = []
    for i in range(4):
        if (vd / f"gen-{i}.jpg").is_file():
            meta = read_json(vd / f"gen-{i}.json", {})
            rej = next((v.get("rejected") for v in mv.get("views", []) if v.get("name") == f"gen-{i}"), None)
            out.append(f'<div class="crop"><img src="/gen/{_e(room_id)}/view/{_e(oid)}/gen-{i}.jpg" alt="foto {i}"><div class="muted">GEN {i} · çeyrek {_e(meta.get("quadrant"))} · {_e(meta.get("azimuthDeg"))}°'
                       f'{(" · REDDEDİLDİ: " + _e(rej)) if rej else ""}</div></div>')
    if (vd / "overlay.jpg").is_file():
        out.append(f'<div class="crop"><img src="/gen/{_e(room_id)}/view/{_e(oid)}/overlay.jpg" alt="bindirme"><div class="muted">model, {_e(mv.get("overlay_view"))} kamerasından fotoğrafın üstünde</div></div>')
    if mv:
        cov = mv.get("coverage")
        out.append(f'<div class="card"><b>Çok açılı doku</b><div class="muted">kapsama {"-" if cov is None else f"{100 * cov:.0f}%"} · {_e(mv.get("views_used"))}/{_e(mv.get("views_total"))} görüntü kullanıldı · '
                   f'{_e(mv.get("source"))} · pozlama: {_e(mv.get("exposure_method"))}{" · uygulanmadı: " + _e(mv.get("reason")) if mv.get("applied") is False else ""}</div></div>')
    return "".join(out)


def render_page(room_id: str, plan: dict) -> str:
    cur = latest_pick(read_picks(room_id))
    yaws = read_yaws(room_id)
    root = room_dir(room_id)
    parts = [f"<h1>Üretilen modeller · oda {_e(room_id)}</h1><p class='muted'>Kırpma solda. Model, fotoğrafın çekildiği açıdan gösterilir: yönü doğruysa fotoğraftakiyle aynı tarafı görürsün. "
             "Değilse “Yön” düğmeleriyle 90°'lik adımlarla çevir (modelin bu nesne için tüm çıktılarına, v1 ve v2 dahil, uygulanır). Sonra en iyi çıktıyı seç ya da “Hiçbiri”.</p>"]
    for o in plan["objects"]:
        oid = o["object_id"]
        parts.append(f'<div class="obj" id="o-{_e(oid)}"><h3>{_e(o["category"])} <span class="muted">{_e(oid[:8])} · {o["box"]["w"]:.2f}×{o["box"]["h"]:.2f}×{o["box"]["d"]:.2f} m</span></h3><div class="row">')
        if (root / oid / "input.jpg").is_file():
            parts.append(f'<div class="crop"><img src="/gen/{_e(room_id)}/crop/{_e(oid)}" alt="kırpma"><div class="muted">özgün kırpma</div></div>')
        if (root / oid / "input_v2.jpg").is_file():
            iv = read_json(root / oid / "input_v2.json", {})
            parts.append(f'<div class="crop"><img src="/gen/{_e(room_id)}/crop2/{_e(oid)}" alt="iyileştirilmiş"><div class="muted">iyileştirilmiş (v2): {_e(iv.get("size_original"))}→{_e(iv.get("size_enhanced"))} px · parlaklık {_e(iv.get("luma_before"))}→{_e(iv.get("luma_enhanced_final"))} · maske {_e(iv.get("mask_coverage"))}{"" if iv.get("mask_used") else " (kutu)"}</div></div>')
        parts.append(_gen_views_html(room_id, oid, root))
        for slug, key in SLUGS.items():
            ep, var = split_pick(key)
            d = root / oid / slug
            if not (d / "fitted.glb").is_file():
                continue
            fit = read_json(d / "fit.json", {})
            call = read_json(d / "call.json", {})
            mark = ' class="mark"' if cur.get(oid) == key else ""
            tv = fit.get("texture_v2") or {}
            tex = f' · doku parlaklık {tv.get("luma_median_before")}→{tv.get("luma_median_after")}' if tv.get("applied") else ""
            label = ENDPOINT_SOURCE[ep] + (" v2" if var else (" v1" if ep == V2_ENDPOINT else ""))
            parts.append(
                f'<div class="card"><div data-glb="/gen/{_e(room_id)}/model/{_e(oid)}/{_e(slug)}" data-phi="{float(fit.get("phi_deg") or 0):.1f}" data-yaw="{(int(yaws.get(oid, 0)) - int(fit.get("yaw_override_deg") or 0)) % 360}"></div><b>{_e(label)}</b> · ${call.get("price", 0):.3f}'
                f'<div class="muted">{fit.get("fitted_tris")} üçgen · {(fit.get("fitted_bytes") or 0) / 1e6:.1f} MB · {_e(fit.get("texture_kind"))}{_e(tex)}<br>'
                f'oran hatası w {100 * fit["aspect_error"]["w"]:+.0f}% h {100 * fit["aspect_error"]["h"]:+.0f}% d {100 * fit["aspect_error"]["d"]:+.0f}% · {_e(fit.get("fit"))}</div>'
                f'<form method="post" action="/gen/pick"><input type="hidden" name="room" value="{_e(room_id)}"><input type="hidden" name="object" value="{_e(oid)}">'
                f'<input type="hidden" name="endpoint" value="{_e(key)}"><button{mark}>Bunu seç</button></form></div>' if fit.get("aspect_error") else
                f'<div class="card"><b>{_e(label)}</b><div class="muted">henüz fit edilmedi</div></div>')
        yaw_buttons = "".join(
            f'<form method="post" action="/gen/yaw"><input type="hidden" name="room" value="{_e(room_id)}"><input type="hidden" name="object" value="{_e(oid)}">'
            f'<input type="hidden" name="deg" value="{d}"><button{" class=mark" if yaws.get(oid, 0) == d else ""}>{d}°</button></form>' for d in YAWS)
        parts.append(f'</div><div>Yön: {yaw_buttons}</div><div class="row">')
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
    m = re.fullmatch(r"/gen/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/(crop2?)/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})", path)
    if m and load_plan(m.group(1)):
        p = gen_root() / m.group(1) / m.group(3) / ("input_v2.jpg" if m.group(2) == "crop2" else "input.jpg")
        if p.is_file() and is_inside(p, gen_root()):
            return send(200, p.read_bytes(), "image/jpeg")
        return send(404, b"yok", "text/plain")
    m = re.fullmatch(r"/gen/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/view/([A-Za-z0-9_][A-Za-z0-9._-]{0,79})/([a-z0-9.-]{1,16})", path)
    if m and load_plan(m.group(1)) and VIEW_FILE.fullmatch(m.group(3)):
        p = gen_root() / m.group(1) / m.group(2) / "views" / m.group(3)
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
    if path not in ("/gen/pick", "/gen/yaw"):
        return send(404, b"yok", "text/plain")
    n = int(h.headers.get("Content-Length") or 0)
    if n <= 0 or n > 4096:
        return send(400, b"bad", "text/plain")
    q = {k: v[0] for k, v in parse_qs(h.rfile.read(n).decode("utf-8", "replace"), keep_blank_values=True).items()}
    room, oid, ep = q.get("room", ""), q.get("object", ""), q.get("endpoint") or None
    plan = load_plan(room)
    if not plan or oid not in {o["object_id"] for o in plan["objects"]}:
        return send(400, b"bad", "text/plain")
    if path == "/gen/yaw":
        try:
            append_yaw(room, oid, int(q.get("deg", "")))
        except ValueError:
            return send(400, b"bad", "text/plain")
        return send(303, b"", "text/plain", {"Location": f"/gen/{room}#o-{oid}"})
    try:
        pe = split_pick(ep) if ep is not None else None
    except ValueError:
        return send(400, b"bad", "text/plain")
    if pe is not None and pe[0] not in ENDPOINT_SOURCE:
        return send(400, b"bad", "text/plain")
    if pe is not None and not (gen_root() / room / oid / endpoint_slug(*pe) / "fitted.glb").is_file():
        return send(400, b"bad", "text/plain")
    try:
        append_pick(room, oid, ep)
    except ValueError:
        return send(400, b"bad", "text/plain")
    return send(303, b"", "text/plain", {"Location": f"/gen/{room}#o-{oid}"})
