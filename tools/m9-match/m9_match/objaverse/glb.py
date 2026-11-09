"""GLB step: download one GLB, inspect it in a separate isolated interpreter (`python -I glbinfo.py`), apply the quality filters."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from . import fetch

GLB_MAX_BYTES = 80 * 10**6
TRIS_MIN, TRIS_MAX = 300, 300_000
INSPECT_TIMEOUT_S = 180
GLBINFO = Path(__file__).with_name("glbinfo.py")


def glb_url(glb_path: str) -> str:
    """glb_path from object-paths.json ('glbs/000-023/<uid>.glb'); anything else is refused."""
    parts = glb_path.split("/")
    if len(parts) != 3 or parts[0] != "glbs" or not fetch.SHARD_RE.match(parts[1]) or not parts[2].endswith(".glb") or not fetch.UID_RE.match(parts[2][:-4]):
        raise ValueError(f"unexpected glb path {glb_path!r}")
    return f"{fetch.HF_BASE}/{glb_path}"


def inspect_file(path: Path, *, python: str | None = None, timeout: int = INSPECT_TIMEOUT_S) -> dict:
    """Runs glbinfo.py with `-I` (no cwd, no PYTHONPATH, no user site) so nothing next to the data can be imported. The venv's own
    site-packages (numpy, trimesh) are still found because the interpreter is the venv's."""
    cmd = [python or sys.executable, "-I", str(GLBINFO), str(path)]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, cwd="/", check=False)
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "inspect timeout"}
    try:
        return json.loads(p.stdout.strip().splitlines()[-1])
    except Exception:
        return {"ok": False, "error": f"inspector failed: {p.stderr.strip()[-200:]}"}


def quality(info: dict) -> list[str]:
    """Reasons a GLB fails the basic filters (empty list = passes): single object, textured, triangle range, sane bounds."""
    if not info.get("ok"):
        return [f"unreadable: {info.get('error', '')[:80]}"]
    why = []
    if not (TRIS_MIN <= info["tris"] <= TRIS_MAX):
        why.append(f"triangles {info['tris']} outside {TRIS_MIN}-{TRIS_MAX}")
    if not info.get("has_texture"):
        why.append("no texture" + (" (vertex colours only)" if info.get("vertex_colour_face_share", 0) > 0.5 else ""))
    if info.get("clusters", 1) > 1 and info.get("largest_cluster_face_share", 1.0) < 0.85:
        why.append(f"not a single object ({info['clusters']} separate bodies)")
    if info.get("ground_plane"):
        why.append("ground plane / backdrop in the model")
    ext = info.get("extents") or [0, 0, 0]
    if min(ext) <= 0 and max(ext) <= 0:
        why.append("degenerate bounds")
    return why


def fetch_and_inspect(root: Path, uid: str, glb_path: str, guard: fetch.DiskGuard) -> dict:
    """-> {"uid", "status": ok|missing|too_large|error, "bytes", "info": glbinfo dict or None}. Cached in glb-info/<uid>.json."""
    cache = fetch.ensure_private_dir(root / "glb-info") / f"{uid}.json"
    if cache.is_file():
        return json.loads(cache.read_text())
    dest = fetch.ensure_private_dir(root / "glbs") / f"{uid}.glb"
    rec = {"uid": uid, "status": "ok", "bytes": 0, "info": None}
    try:
        if not dest.is_file():
            rec["bytes"] = fetch.download(glb_url(glb_path), dest, guard=guard, max_bytes=GLB_MAX_BYTES)
        else:
            rec["bytes"] = dest.stat().st_size
        rec["info"] = inspect_file(dest)
    except fetch.Missing as ex:
        rec["status"] = f"missing_{ex}"
    except RuntimeError as ex:
        rec["status"] = "too_large" if "too large" in str(ex) else f"error: {str(ex)[:100]}"
        if "disk cap" in str(ex):
            raise
    if not rec["status"].startswith("error"):
        from ..gen.common import write_json

        write_json(cache, rec)
    return rec
