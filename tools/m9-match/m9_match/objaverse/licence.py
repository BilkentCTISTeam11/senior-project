"""Licence gate. Only CC0 and CC-BY (any CC-BY version) pass; NC, SA, ND, 'standard', editorial and unknown values are excluded.

Sketchfab metadata `license` is a slug: cc0, by, by-sa, by-nd, by-nc, by-nc-sa, by-nc-nd, st (standard), ed (editorial). Objaverse
stores that slug as a plain string; some Sketchfab API responses use an object {"slug", "label"}, so both are accepted."""
from __future__ import annotations

ALLOWED = {"cc0": "CC0-1.0", "by": "CC-BY-4.0"}
# human label -> slug, for the rare record that carries the label instead of the slug
LABELS = {
    "cc0 public domain": "cc0", "public domain dedication": "cc0", "cc0": "cc0",
    "cc attribution": "by", "attribution": "by", "cc by": "by", "cc-by": "by", "cc by 4.0": "by", "cc-by-4.0": "by",
}


def slug_of(value) -> str:
    """Normalised licence slug ('' when unknown). Anything that is not exactly a recognised slug/label stays unknown."""
    if isinstance(value, dict):
        value = value.get("slug") or value.get("label") or value.get("name")
    if not isinstance(value, str):
        return ""
    v = value.strip().lower()
    if not v:
        return ""
    return LABELS.get(v, v)


def is_allowed(value) -> bool:
    return slug_of(value) in ALLOWED


def spdx(value) -> str | None:
    """SPDX-style id for an allowed licence, else None."""
    return ALLOWED.get(slug_of(value))
