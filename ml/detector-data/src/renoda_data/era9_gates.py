"""Era9a gate arithmetic (spec A4.3 retention, A5/GA.3 look-alike counts). Pure functions, counts only."""

import math

RETENTION_MINIMUM = .95
LOOK_ALIKE_IOU = .7


def _count(value):
    if type(value) is not int or value < 0:
        raise ValueError('InvalidCount')
    return value


def retention_gate(old_boxes, new_boxes, *, caps=None, converted=None, minimum=RETENTION_MINIMUM):
    """Per-class retention of the selected train boxes of the old classes (A4.3).

    `old_boxes` / `new_boxes`: {class name: selected boxes} for the era8b and the era9 prepare (non-negative
    ints); the gate is computed over the old classes only. `converted` = {class: boxes} turned into ignore
    regions by the era9 related edits; they count as retained: a class passes the 95 % rule when
    `new + converted >= minimum * old`. A class whose era8b boxes were below its per-class cap must lose none
    (`new + converted >= old`); a class without an entry in `caps` is uncapped (infinite cap), so the
    lose-none rule applies to it. Returns {'stop': bool, 'classes': [{'class', 'old', 'new', 'converted',
    'retention', 'failed'}]} in `old_boxes` order.
    GA.3 "exhaustive-negative images carrying a related-class annotation = 0" is NOT computed here (S1/S3).
    """
    caps, converted = caps or {}, converted or {}
    rows = []
    for name, old in old_boxes.items():
        old, new, moved = _count(old), _count(new_boxes.get(name, 0)), _count(converted.get(name, 0))
        cap = caps.get(name)
        if cap is not None and (type(cap) is not int or cap < 1):
            raise ValueError('InvalidCount')
        under_cap = cap is None or old < cap
        failed = new + moved < minimum * old or (under_cap and new + moved < old)
        rows.append(dict(**{'class': name}, old=old, new=new, converted=moved,
                         retention=None if not old else new / old, failed=failed))
    return dict(stop=any(row['failed'] for row in rows), classes=rows)


def _iou(a, b):
    ix = max(0., min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0., min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.


def look_alike_counts(images, pairs, *, threshold=LOOK_ALIKE_IOU):
    """GA.3: per class pair, images where class A has a box and class B a box with IoU > `threshold`.

    `images`: iterable of {class name: [boxes]}, each box `(x1, y1, x2, y2)` (corner form, NOT x, y, w, h; a box
    that is not four finite numbers with x2 >= x1 and y2 >= y1 raises ValueError('InvalidBox')); `pairs`: [(a, b)]. Returns [{'pair', 'images'}] (> 0 needs a
    proxy/related fix or dropping those images before export)."""
    images = list(images)
    for image in images:
        for boxes in image.values():
            for box in boxes:
                if (len(box) != 4 or not all(type(v) in (int, float) and math.isfinite(v) for v in box)
                        or box[2] < box[0] or box[3] < box[1]):
                    raise ValueError('InvalidBox')
    result = []
    for a, b in pairs:
        count = sum(any(_iou(x, y) > threshold for x in image.get(a, []) for y in image.get(b, []))
                    for image in images)
        result.append(dict(pair=[a, b], images=count))
    return result
