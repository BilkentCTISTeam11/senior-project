"""JSON-only helpers: no pixel readers, networking, or implicit input paths."""
import json
from pathlib import Path
_root = None

def set_root(root):
    global _root
    _root = Path(root).resolve()

def read(path):
    if _root is None:
        raise RuntimeError('Pass --root before reading inputs')
    return json.loads((_root / path).read_text())

def save(path, value):
    if _root is None:
        raise RuntimeError('Pass --root before writing outputs')
    destination = _root / path
    temporary = destination.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, sort_keys=True))
    temporary.replace(destination)

def iou(a, b):
    width = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    height = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    intersection = width * height
    area = (a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1])-intersection
    return intersection / max(1e-12, area)
