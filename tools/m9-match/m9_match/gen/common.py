"""Shared locations and small helpers for the generation trial."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from ..paths import data_root, ensure_private_dir

SAFE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$")  # no leading dot: never "." or ".."

# short names used on the command line
ENDPOINT_ALIASES = {"sam3d": "fal-ai/sam-3/3d-objects", "trellis2": "fal-ai/trellis-2", "hunyuan": "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d"}
ENDPOINT_SOURCE = {"fal-ai/sam-3/3d-objects": "SAM3D", "fal-ai/trellis-2": "TRELLIS2", "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d": "HUNYUAN3D"}


def gen_root() -> Path:
    return ensure_private_dir(data_root() / "gen")


def safe(name: str) -> str:
    if not SAFE.match(name or ""):
        raise ValueError(f"unsafe name {name!r}")
    return name


def room_dir(room_id: str) -> Path:
    return ensure_private_dir(gen_root() / safe(room_id))


def call_dir(room_id: str, object_id: str, endpoint: str, variant: str = "") -> Path:
    return ensure_private_dir(room_dir(room_id) / safe(object_id) / endpoint_slug(endpoint, variant))


VARIANTS = ("", "v2")  # "" = v1 (original crop + box prompt); "v2" = enhanced crop + SAM 2.1 mask, SAM 3D only
V2_ENDPOINT = "fal-ai/sam-3/3d-objects"


def endpoint_slug(endpoint: str, variant: str = "") -> str:
    """Call directory name; a variant adds a suffix (fal-ai__sam-3__3d-objects@v2) so v1 outputs stay for comparison."""
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant {variant!r}")
    return endpoint.replace("/", "__") + (f"@{variant}" if variant else "")


def split_pick(key: str) -> tuple[str, str]:
    """"fal-ai/sam-3/3d-objects@v2" -> (endpoint, "v2"); a plain endpoint -> (endpoint, "")."""
    ep, _, var = key.partition("@")
    if var not in VARIANTS:
        raise ValueError(f"unknown variant in {key!r}")
    return ep, var


def pick_key(endpoint: str, variant: str = "") -> str:
    return endpoint + (f"@{variant}" if variant else "")


def resolve_endpoint(name: str) -> str:
    return ENDPOINT_ALIASES.get(name, name)


def write_private(path: Path, data: bytes | str) -> None:
    """Write atomically with mode 0600."""
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data.encode("utf-8") if isinstance(data, str) else data)
    os.replace(tmp, path)


def write_json(path: Path, obj) -> None:
    write_private(path, json.dumps(obj, indent=2, ensure_ascii=False, default=float))


def read_json(path: Path, default=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else default
