"""Load a sha256-pinned local pretrained checkpoint into a freshly built model."""

import hashlib
import io
import re

import torch

from .pretrained_registry import (
    PRETRAINED,
    PretrainedDigestMismatch,
    PretrainedFormat,
    PretrainedIncompatible,
    PretrainedUnavailable,
    UnknownPretrained,
    pinned_sha,
    weights_root,
)

# The only keys that may differ: the class-count dependent head layers (80 COCO vs ours).
_HEAD_CLASS_KEY = re.compile(r"head\.cls_preds\.[012]\.(weight|bias)")


def load_pretrained(model, name):
    """Copy matching tensors from the pinned checkpoint into `model` (in place).

    Returns counts and skipped key names only. Consumes no RNG and loads no optimizer state.
    """
    if name not in PRETRAINED:
        raise UnknownPretrained("UnknownPretrained")
    expected = pinned_sha(name)
    path = weights_root() / PRETRAINED[name]["file"]
    try:
        data = path.read_bytes()
    except OSError:
        raise PretrainedUnavailable("PretrainedUnavailable") from None
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected:  # Before any deserialisation.
        raise PretrainedDigestMismatch("PretrainedDigestMismatch")
    try:
        checkpoint = torch.load(io.BytesIO(data), map_location="cpu", weights_only=True)
    except Exception:
        raise PretrainedFormat("PretrainedFormat") from None
    state = checkpoint.get("model", checkpoint) if isinstance(checkpoint, dict) else None
    if (not isinstance(state, dict) or not state
            or not all(isinstance(k, str) and torch.is_tensor(v) for k, v in state.items())):
        raise PretrainedFormat("PretrainedFormat")
    if not all(bool(torch.isfinite(v).all()) if v.is_floating_point() or v.is_complex() else True
               for v in state.values()):
        raise PretrainedFormat("PretrainedFormat")
    target = model.state_dict()
    copy, skipped = {}, []
    for key, tensor in target.items():
        source = state.get(key)
        if source is not None and source.shape == tensor.shape:
            if _HEAD_CLASS_KEY.fullmatch(key):
                raise PretrainedIncompatible("PretrainedIncompatible")  # Shape matches: not the 80-class head.
            copy[key] = source
        elif _HEAD_CLASS_KEY.fullmatch(key) and source is not None:
            skipped.append(key)
        else:
            raise PretrainedIncompatible("PretrainedIncompatible")
    with torch.no_grad():
        for key, source in copy.items():
            target[key].copy_(source.to(target[key].dtype))
    return dict(loaded=len(copy), skipped=sorted(skipped), unused=len(set(state) - set(copy) - set(skipped)),
                sha256=actual)
