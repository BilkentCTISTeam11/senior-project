"""Pinned pretrained-weight registry. Torch-free so the CLI can read the choices cheaply.

There is no downloader: the file is placed once by the orchestrator in the weight root
(``RENODA_WEIGHTS_ROOT``, default ``~/renoda/weights``) and verified by sha256 before any load.
"""

import os
import re
from pathlib import Path

UNPINNED = "UNPINNED"

PRETRAINED = {
    "yolox_s_coco": dict(
        file="yolox_s.pth",
        sha256="f55ded7181e1b0c13285c56e7790b8f0e8f8db590fe4edb37f0b7f345c913a30",  # Downloaded 2026-11-09 from the official 0.1.1rc0 release; 72,089,125 bytes.
        source="official YOLOX GitHub release (yolox_s.pth)",
        licence="Apache-2.0 (YOLOX); see DETECTOR-FOLDS-02 spec section 5"),
}


class PretrainedError(ValueError):
    """Base class; messages never carry paths, values or tensors."""


class UnknownPretrained(PretrainedError):
    pass


class PretrainedUnpinned(PretrainedError):
    pass


class PretrainedUnavailable(PretrainedError):
    pass


class PretrainedDigestMismatch(PretrainedError):
    pass


class PretrainedFormat(PretrainedError):
    pass


class PretrainedIncompatible(PretrainedError):
    pass


def weights_root():
    return Path(os.environ.get("RENODA_WEIGHTS_ROOT", "~/renoda/weights")).expanduser()


def pinned_sha(name):
    """The registry sha for `name`; unknown or non-64-lowercase-hex values are rejected."""
    entry = PRETRAINED.get(name) if isinstance(name, str) else None
    if entry is None:
        raise UnknownPretrained("UnknownPretrained")
    sha = entry.get("sha256")
    if not isinstance(sha, str) or not re.fullmatch("[0-9a-f]{64}", sha):
        raise PretrainedUnpinned("PretrainedUnpinned")
    return sha
