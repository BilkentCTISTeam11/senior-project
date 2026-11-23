"""Read-only helpers for `shared-compare`: shared-image selection, ground-truth projection, near duplicates.

Everything here works on in-memory COCO dicts. Nothing is written to `exports/` or `eval/`.
"""

import math
from collections import defaultdict

import numpy as np

MIN_SHARED_FRACTION = .8      # of the smaller val
MIN_SHARED_IMAGES = 1000
MAX_MISMATCH_FRACTION = .02   # GT mismatches over the shared set
MAX_NEAR_DUP_FRACTION = .05   # cross-export near duplicates over the shared set
NEAR_DUP_DISTANCE = 10
CLASS_FLOOR_MIN_BOXES = 50    # era9 C3: per-class collapse floor (shared val boxes)
CLASS_FLOOR_MAX_DROP = .10    # AP50 drop vs the baseline that stops and needs an explanation


def image_key(image):
    return image['source'], image['file_name']


def check_class_prefix(categories_a, categories_b, exports_a, exports_b, classes):
    """The only relaxation of the class contract: the first N {id, name} entries agree everywhere."""
    if (type(classes) is not int or classes < 1
            or any(classes > len(c) for c in (categories_a, categories_b, exports_a, exports_b))):
        raise ValueError('SharedClassPrefixMismatch')
    first = categories_a[:classes]
    if any(c[:classes] != first for c in (categories_b, exports_a, exports_b)):
        raise ValueError('SharedClassPrefixMismatch')
    return first


def _index(coco):
    images = {}
    for image in coco['images']:
        key = image_key(image)
        if key in images:
            raise ValueError('DuplicateSharedImage')
        images[key] = image
    return images


def project_image(coco_by_image, image, ids):
    """Hashable projection of one image's ground truth onto the category ids `ids` (the first N).

    Null ignore regions are all-class and are kept explicitly (None sorts before every class id).
    """
    annotations = sorted((a['category_id'], tuple(float(v) for v in a['bbox']), int(a.get('iscrowd', 0)))
                         for a in coco_by_image.get(image['id'], []) if a['category_id'] in ids)
    exhaustive = tuple(sorted(c for c in image.get('exhaustive_category_ids', []) if c in ids))
    ignores = sorted(((-1 if r.get('category_id') is None else r['category_id']),
                      tuple(float(v) for v in r['bbox']))
                     for r in image.get('ignore_regions', [])
                     if r.get('category_id') is None or r['category_id'] in ids)
    return (image['width'], image['height']), tuple(annotations), exhaustive, tuple(ignores)


def group_annotations(coco):
    grouped = defaultdict(list)
    for annotation in coco['annotations']:
        grouped[annotation['image_id']].append(annotation)
    return grouped


def select_shared(coco_a, coco_b, ids):
    """Shared images (key order of A), the mismatching keys among them, and the shared total.

    The projected GT (annotations, exhaustive ids, ignore regions) and the stored size are compared
    between the two vals; any difference marks the image as a mismatch.
    """
    a, b = _index(coco_a), _index(coco_b)
    grouped_a, grouped_b = group_annotations(coco_a), group_annotations(coco_b)
    shared = [key for key in a if key in b]
    matching, mismatching = [], []
    for key in shared:
        same = (project_image(grouped_a, a[key], ids) == project_image(grouped_b, b[key], ids))
        (matching if same else mismatching).append(key)
    return a, b, shared, matching, mismatching


def too_small(count, smaller_val, *, min_images=MIN_SHARED_IMAGES, min_fraction=MIN_SHARED_FRACTION):
    return count < min_images or count < min_fraction * smaller_val


def near_duplicate_mask(values, train_values, distance=NEAR_DUP_DISTANCE, chunk=256):
    """For each 64-bit hash in `values`: is any hash in `train_values` within `distance` bits?"""
    values = np.asarray(values, dtype=np.uint64)
    train = np.unique(np.asarray(train_values, dtype=np.uint64))
    mask = np.zeros(len(values), dtype=bool)
    if not len(train):
        return mask
    for start in range(0, len(values), chunk):
        block = values[start:start + chunk]
        bits = np.bitwise_count(block[:, None] ^ train[None, :])
        mask[start:start + chunk] = (bits <= distance).any(axis=1)
    return mask


def build_payload(images, grouped, categories):
    """Renumbered shared-image, N-category COCO payload (image ids 1..M, annotation ids from 1)."""
    ids = {c['id'] for c in categories}
    payload_images, annotations = [], []
    for index, image in enumerate(images, 1):
        entry = dict(image)
        entry['id'] = index
        entry['exhaustive_category_ids'] = sorted(c for c in image.get('exhaustive_category_ids', [])
                                                  if c in ids)
        entry['ignore_regions'] = [dict(r) for r in image.get('ignore_regions', [])
                                   if r.get('category_id') is None or r['category_id'] in ids]
        payload_images.append(entry)
        for annotation in grouped.get(image['id'], []):
            if annotation['category_id'] in ids:
                annotations.append(dict(annotation, id=len(annotations) + 1, image_id=index))
    return dict(categories=[dict(c) for c in categories], images=payload_images, annotations=annotations)


def check_near_dup_limit(value):
    """A fraction in (0, 1]; bool, NaN and out-of-range values are refused."""
    if (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
            or not 0 < value <= 1):
        raise ValueError('InvalidEvaluationConfig')
    return float(value)


def select_val_from(coco, ids):
    """Images of a val.json for `--val-from`: every owner frame, and each other image carrying a box or an
    exhaustive id of one of the target classes (`ids`, category ids). Key order is the file's; duplicate keys are refused."""
    grouped = group_annotations(coco)
    chosen, seen = [], set()
    for image in coco['images']:
        key = image_key(image)
        if key in seen:
            raise ValueError('DuplicateSharedImage')
        seen.add(key)
        if (image['source'] == 'owner' or any(a['category_id'] in ids for a in grouped.get(image['id'], []))
                or any(c in ids for c in image.get('exhaustive_category_ids', []))):
            chosen.append(image)
    return chosen


def add_deltas(per_class):
    """Adds `delta` (run minus baseline AP50) to each per-class row in place; None when either side is undefined."""
    for row in per_class:
        a, b = row['ap50_run'], row['ap50_baseline']
        row['delta'] = None if a is None or b is None else a - b
    return per_class


def class_floor(per_class, *, min_boxes=CLASS_FLOOR_MIN_BOXES, max_drop=CLASS_FLOOR_MAX_DROP):
    """Per-class collapse check: classes with >= `min_boxes` boxes whose AP50 fell by more than `max_drop`
    against the baseline. Ids and numbers only; a breach is stop-and-explain, not an automatic verdict."""
    breaches = []
    for row in per_class:
        a, b = row['ap50_run'], row['ap50_baseline']
        if row['boxes'] >= min_boxes and a is not None and b is not None and round(b - a, 9) > max_drop:
            breaches.append(dict(category_id=row['category_id'], boxes=row['boxes'], ap50_run=a,
                                 ap50_baseline=b, drop=b - a))
    return dict(min_boxes=min_boxes, max_drop=max_drop, breaches=breaches)
