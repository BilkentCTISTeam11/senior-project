"""Data locations. Everything the tool writes lives outside the repository."""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
CACHE_MARKER = ".m9-image-cache"


def data_root() -> Path:
    return Path(os.environ.get("M9_MATCH_DATA", "~/m9-match-data")).expanduser()


def default_image_cache() -> Path:
    return data_root() / "images"


def embeddings_root() -> Path:
    return data_root() / "embeddings"


def reports_root() -> Path:
    return data_root() / "reports"


def is_inside(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _refuse_home_or_parent(resolved: Path) -> None:
    home = Path.home().resolve()
    if resolved == home or is_inside(home, resolved):
        raise ValueError(f"{resolved} is the home directory or a parent of it; use a dedicated data directory")


def assert_outside_repo(path: Path) -> Path:
    resolved = path.expanduser().resolve()
    if is_inside(resolved, REPO_ROOT):
        raise ValueError(f"{resolved} is inside the repository; data directories must live outside it")
    _refuse_home_or_parent(resolved)
    return resolved


def ensure_private_dir(path: Path) -> Path:
    """Create the directory (mode 700) if needed. Only directories created here are chmod-ed; existing ones are left alone."""
    resolved = assert_outside_repo(path)
    missing = []
    probe = resolved
    while not probe.exists():
        missing.append(probe)
        probe = probe.parent
    for d in reversed(missing):
        d.mkdir(mode=0o700)
        os.chmod(d, 0o700)
    return resolved
