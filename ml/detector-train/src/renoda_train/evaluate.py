"""Counts-only federated detection evaluation; no COCO exhaustiveness assumptions.

COCO annotations/predictions use xywh; export ignore regions use xyxy. Score
selection is confined to public validation. Best-F1 values are descriptive, never
used as the operating threshold or as a test-set threshold selection rule.
"""

import math
from collections import defaultdict

import numpy as np

SCORE_DEFINITIONS = ('obj_cls', 'cls')
IOU_GRID = [round(.5 + .05 * step, 2) for step in range(10)]
STORE_DOMAINS = {'store-fold-val': 'store-val', 'store-fold-test': 'store-test'}
STORE_DRAWS = 1000


def _xyxy(box):
    x, y, w, h = map(float, box)
    if not all(math.isfinite(v) for v in (x, y, w, h)) or min(w, h) <= 0:
        raise ValueError('InvalidEvaluationBox')
    return (x, y, x + w, y + h)


def _intersection(a, b):
    return max(0., min(a[2], b[2]) - max(a[0], b[0])) * max(
        0., min(a[3], b[3]) - max(a[1], b[1]))


def _area(box):
    return max(0., box[2] - box[0]) * max(0., box[3] - box[1])


def _iou(a, b):
    intersection = _intersection(a, b)
    return intersection / max(_area(a) + _area(b) - intersection, 1e-12)


def wilson(successes, total):
    """Two-sided 95% Wilson interval; no denominator means no estimate."""
    if not total:
        return None
    z = 1.959963984540054
    p, z2 = successes / total, z * z
    centre = (p + z2 / (2 * total)) / (1 + z2 / total)
    radius = z * math.sqrt(p * (1 - p) / total + z2 / (4 * total * total)) / (1 + z2 / total)
    return [max(0., centre - radius), min(1., centre + radius)]


def _ranked(rows, boxes, threshold=None):
    rows = sorted((r for r in rows if threshold is None or r[0] >= threshold),
                  key=lambda r: -r[0])
    tp = np.cumsum([r[1] for r in rows], dtype=float)
    fp = np.cumsum([1 - r[1] for r in rows], dtype=float)
    precision = tp / np.maximum(tp + fp, 1)
    recall = tp / max(boxes, 1)
    return rows, tp, fp, precision, recall


def _ap_sorted(flags, boxes):
    """101-point AP from true-positive flags already ordered by descending score."""
    tp = np.cumsum(flags, dtype=float)
    fp = np.cumsum(1 - flags, dtype=float)
    precision = tp / np.maximum(tp + fp, 1)
    recall = tp / max(boxes, 1)
    if not len(precision):
        return 0.
    envelope = np.maximum.accumulate(precision[::-1])[::-1]
    indices = np.searchsorted(recall, np.linspace(0, 1, 101), side='left')
    values = np.zeros(101)
    valid = indices < len(envelope)
    values[valid] = envelope[indices[valid]]
    return float(np.mean(values))


def _ap(rows, boxes):
    if not boxes:
        return None
    rows, _, _, _, _ = _ranked(rows, boxes)
    return _ap_sorted(np.array([r[1] for r in rows], dtype=float), boxes)


def _operating(rows, boxes, threshold):
    rows, tp, fp, _, _ = _ranked(rows, boxes, threshold)
    positives = int(tp[-1]) if len(tp) else 0
    false = int(fp[-1]) if len(fp) else 0
    return dict(threshold=float(threshold), true_positives=positives, false_positives=false,
                precision=positives / len(rows) if rows else None,
                recall=positives / boxes if boxes else None,
                precision_ci95=wilson(positives, len(rows)), recall_ci95=wilson(positives, boxes))


def _best_f1(rows, boxes):
    if not rows or not boxes:
        return None
    ranked, _, _, precision, recall = _ranked(rows, boxes)
    f1 = 2 * precision * recall / np.maximum(precision + recall, 1e-12)
    # Equal-score detections must all be included at a threshold.
    ends = [i for i, row in enumerate(ranked) if i == len(ranked) - 1 or ranked[i + 1][0] != row[0]]
    index = max(ends, key=lambda i: f1[i])
    return dict(_operating(rows, boxes, ranked[index][0]), f1=float(f1[index]), diagnostic_only=True)


def _prepare_predictions(coco, predictions, score_definition, test_conf, nms_iou, max_detections):
    image_ids = {im['id'] for im in coco['images']}
    category_ids = {c['id'] for c in coco['categories']}
    grouped = defaultdict(list)
    for prediction in predictions:
        image, category = prediction['image_id'], prediction['category_id']
        if image not in image_ids or category not in category_ids:
            raise ValueError('UnknownPredictionIdentity')
        score = prediction.get('score')
        if 'class_score' in prediction:
            score = float(prediction['class_score'])
            obj = float(prediction['objectness'])
            if not all(math.isfinite(v) and 0 <= v <= 1 for v in (score, obj)):
                raise ValueError('InvalidPredictionScore')
            if score_definition == 'obj_cls':
                score *= obj
        if score is None or not math.isfinite(float(score)) or not 0 <= float(score) <= 1:
            raise ValueError('InvalidPredictionScore')
        box = _xyxy(prediction['bbox'])
        if float(score) >= test_conf:
            grouped[image].append((float(score), category, box))
    output = {}
    for image, detections in grouped.items():
        # NumPy suppression avoids Python pairwise loops over decoded YOLOX anchors.
        order = np.argsort(-np.array([d[0] for d in detections]), kind='stable')
        boxes = np.array([d[2] for d in detections])
        categories = np.array([d[1] for d in detections])
        areas = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
        keep = []
        while len(order) and len(keep) < max_detections:
            index, rest = order[0], order[1:]
            keep.append(int(index))
            a = boxes[index]
            intersection = np.maximum(0, np.minimum(a[2:], boxes[rest, 2:])
                                      - np.maximum(a[:2], boxes[rest, :2])).prod(axis=1)
            iou = intersection / np.maximum(areas[index] + areas[rest] - intersection, 1e-12)
            order = rest[(categories[rest] != categories[index]) | (iou <= nms_iou)]
        output[image] = [detections[i] for i in keep]
    return output


def _domain(image, split):
    # Fold domains win over the name-based rule below, so an export name cannot reclassify them.
    if image.get('domain') in STORE_DOMAINS:
        return STORE_DOMAINS[image['domain']]
    if image.get('source') != 'owner' and image.get('domain') != 'home':
        return 'public-val'
    role = image.get('role', image.get('split', split))
    if role and ('test' in role or str(role).startswith('eval/')):
        return 'test'
    return 'calibration'


def _match(image, category, detections, ground_truth, iou_threshold=.5):
    boxes = ground_truth.get((image['id'], category), [])
    matched, rows, ignored = set(), [], 0
    regions = [r['bbox'] for r in image.get('ignore_regions', [])
               if r.get('category_id') in (None, category)]
    for score, pred_class, box in detections:
        if pred_class != category:
            continue
        available = [i for i in range(len(boxes)) if i not in matched]
        best = max(available, key=lambda i: _iou(box, boxes[i]), default=None)
        if best is not None and _iou(box, boxes[best]) >= iou_threshold:
            matched.add(best)
            rows.append((score, 1))
        elif any(_intersection(box, region) / _area(box) >= .5 for region in regions):
            ignored += 1
        else:
            rows.append((score, 0))
    return rows, len(boxes), ignored


def _bootstrap(outcomes, images, iterations, rng, home, progress=None):
    if not iterations:
        return dict(ap50_ci95=None, bootstrap_samples=0, bootstrap_unit='site' if home else 'image')
    if home:
        groups = defaultdict(list)
        for im in images:
            groups[im.get('site_id')].append(im['id'])
        if None in groups or len(groups) < 3:
            return dict(ap50_ci95=None, bootstrap_samples=0, bootstrap_unit='site')
        units = list(groups.values())
    else:
        units = [[im['id']] for im in images]
    values = []
    for iteration in range(iterations):
        if progress is not None and iteration % 10 == 0:
            progress()
        selected = [image for index in rng.integers(0, len(units), size=len(units)) for image in units[index]]
        rows = [row for image in selected for row in outcomes[image][0]]
        boxes = sum(outcomes[image][1] for image in selected)
        ap = _ap(rows, boxes)
        if ap is not None:
            values.append(ap)
    return dict(ap50_ci95=np.percentile(values, [2.5, 97.5]).tolist() if values else None,
                bootstrap_samples=len(values), bootstrap_unit='site' if home else 'image')


def _mean(values):
    return float(np.mean(values)) if values else None


def _class_arrays(images, outcomes, unit_index):
    """Rows of one class and threshold as (true-positive flags, video index), sorted once by score."""
    rows = [(score, flag, unit_index[image.get('code')])
            for image in images for score, flag in outcomes[image['id']][0]]
    rows.sort(key=lambda row: -row[0])
    return (np.array([r[1] for r in rows], dtype=float), np.array([r[2] for r in rows], dtype=int))


def _shared_bootstrap(classes, units, draws, rng, sweep, progress=None):
    """One video-cluster resample per draw, applied to every class at once.

    `classes` holds one entry per class with GT in the point estimate: id, ok, boxes (GT count
    per video) and levels (one (flags, video) pair per IoU threshold, pre-sorted by score).
    A resample repeats a video's rows by its draw count, so nothing is re-sorted per draw.
    A class with no GT in a resample is left out of that draw's means (never counted as 0).
    """
    keys = ('ap50', 'ap50_95') if sweep else ('ap50',)
    per_class = {c['id']: {key: [] for key in keys} for c in classes}
    means = {(scope, key): [] for scope in ('all', 'ok') for key in keys}
    undefined = 0
    for draw in range(draws):
        if progress is not None and draw % 10 == 0:
            progress()
        counts = np.bincount(rng.integers(0, len(units), size=len(units)), minlength=len(units))
        values, missing = {}, False
        for c in classes:
            boxes = int(counts @ c['boxes'])
            if not boxes:
                missing = True
                continue
            aps = [_ap_sorted(np.repeat(flags, counts[video]), boxes) for flags, video in c['levels']]
            values[c['id']] = {'ap50': aps[0]}
            if sweep:
                values[c['id']]['ap50_95'] = float(np.mean(aps))
            for key in keys:
                per_class[c['id']][key].append(values[c['id']][key])
        undefined += missing
        for scope, wanted in (('all', classes), ('ok', [c for c in classes if c['ok']])):
            for key in keys:
                mean = _mean([values[c['id']][key] for c in wanted if c['id'] in values])
                if mean is not None:
                    means[scope, key].append(mean)

    def interval(values):
        return np.percentile(values, [2.5, 97.5]).tolist() if values else None
    return per_class, means, undefined, interval


def evaluate_predictions(coco, predictions, *, seed=0, bootstrap=200, score_definition='obj_cls',
                         fixed_threshold=.30, split=None, test_conf=.01, nms_iou=.65, max_detections=300,
                         _prepared=None, progress=None, iou_sweep=False, store_bootstrap=STORE_DRAWS, classes_subset=None):
    """Evaluate export-id, xywh detections without exposing paths or identities.

    A score-only detection is already scored; objectness/class_score detections
    support the two pilot score definitions. Empty-GT classes have undefined AP.
    Home confidence intervals require at least three known physical sites.
    """
    if score_definition not in SCORE_DEFINITIONS or bootstrap < 0 or max_detections < 1:
        raise ValueError('InvalidEvaluationConfig')
    if not 0 <= test_conf <= fixed_threshold <= 1 or not 0 <= nms_iou <= 1:
        raise ValueError('InvalidEvaluationConfig')
    if classes_subset is not None and (type(classes_subset) is not int
                                       or not 1 <= classes_subset <= len(coco['categories'])):
        raise ValueError('InvalidEvaluationConfig')
    image_ids = [im['id'] for im in coco['images']]
    categories = [c['id'] for c in coco['categories']]
    if len(set(image_ids)) != len(image_ids) or len(set(categories)) != len(categories):
        raise ValueError('DuplicateEvaluationIdentity')
    gt = defaultdict(list)
    known_images, known_categories = set(image_ids), set(categories)
    for annotation in coco['annotations']:
        if annotation['image_id'] not in known_images or annotation['category_id'] not in known_categories:
            raise ValueError('UnknownAnnotationIdentity')
        gt[annotation['image_id'], annotation['category_id']].append(_xyxy(annotation['bbox']))
    prepared = (_prepare_predictions(coco, predictions, score_definition, test_conf, nms_iou, max_detections)
                if _prepared is None else _prepared)
    domains = defaultdict(list)
    for image in coco['images']:
        domains[_domain(image, split)].append(image)
    result = dict(score_definition=score_definition, fixed_threshold=fixed_threshold,
                  best_f1_policy='diagnostic-only; never selects operating or test thresholds', splits={})
    rng = np.random.default_rng(seed)
    thresholds = IOU_GRID if iou_sweep else [.5]
    for domain, images in domains.items():
        home = domain != 'public-val'
        store = domain in STORE_DOMAINS.values()
        per_class, shared = [], []
        units = sorted({im.get('code') for im in images}, key=str)
        unit_index = {unit: index for index, unit in enumerate(units)}
        for category in coco['categories']:
            if progress is not None:
                progress()
            cid = category['id']
            eligible = [im for im in images if cid in im.get('exhaustive_category_ids', [])]
            if iou_sweep:
                by_t = [{im['id']: _match(im, cid, prepared.get(im['id'], []), gt, t) for im in eligible}
                        for t in thresholds]
                outcomes = by_t[0]
            else:
                outcomes = {im['id']: _match(im, cid, prepared.get(im['id'], []), gt) for im in eligible}
            rows = [r for value in outcomes.values() for r in value[0]]
            boxes = sum(v[1] for v in outcomes.values())
            sites = {im.get('site_id') for im in eligible}
            if store:  # The cluster unit is the video (code), not the site.
                sites = {im.get('code') for im in eligible if outcomes[im['id']][1]}
            site_insufficient = home and (None in sites or len(sites) < 3)
            status = 'no-eval' if not eligible else ('insufficient' if boxes < 20 or site_insufficient else 'ok')
            if store:
                interval = dict(ap50_ci95=None, bootstrap_samples=0, bootstrap_unit='video')
            elif eligible:
                interval = _bootstrap(outcomes, eligible, bootstrap, rng, home, progress)
            else:
                interval = dict(ap50_ci95=None, bootstrap_samples=0, bootstrap_unit='site' if home else 'image')
            entry = dict(category_id=cid, name=category['name'], status=status,
                         images=len(eligible), boxes=boxes, sites=len(sites - {None}) if home else None,
                         insufficient_boxes=boxes < 20, insufficient_sites=bool(site_insufficient),
                         ignored_detections=sum(v[2] for v in outcomes.values()),
                         ap50=_ap(rows, boxes), fixed=_operating(rows, boxes, fixed_threshold),
                         best_f1_diagnostic=_best_f1(rows, boxes), **interval)
            if store:
                entry['videos'] = entry.pop('sites')
            if iou_sweep:
                entry['ap_by_iou'] = [_ap([r for v in level.values() for r in v[0]], boxes) for level in by_t]
                entry['ap50_95'] = _mean(entry['ap_by_iou']) if boxes else None
            if store and boxes:
                video_boxes = np.zeros(len(units), dtype=int)
                for im in eligible:
                    video_boxes[unit_index[im.get('code')]] += outcomes[im['id']][1]
                shared.append(dict(id=cid, ok=status == 'ok', boxes=video_boxes, levels=[
                    _class_arrays(eligible, level, unit_index) for level in (by_t if iou_sweep else [outcomes])]))
            per_class.append(entry)
        aps = [c['ap50'] for c in per_class if c['ap50'] is not None]
        summary = dict(images=len(images), domain='store videos' if store else ('home' if home else 'web photos'),
                       mean_ap50=float(np.mean(aps)) if aps else None,
                       gate_judged=False, classes=per_class)
        if iou_sweep:
            ok = [c for c in per_class if c['status'] == 'ok']
            summary.update(
                mean_ap50_95=_mean([c['ap50_95'] for c in per_class if c['ap50_95'] is not None]),
                mean_ap50_ok_classes=_mean([c['ap50'] for c in ok if c['ap50'] is not None]),
                mean_ap50_95_ok_classes=_mean([c['ap50_95'] for c in ok if c['ap50_95'] is not None]),
                classes_without_gt=[c['name'] for c in per_class if c['ap50'] is None])
        if classes_subset is not None and domain == 'public-val':
            # Report-time only: the class contract is prefix-stable, so the first N classes are the shared ones.
            first = per_class[:classes_subset]
            summary['subset'] = dict(
                classes=classes_subset,
                mean_ap50=_mean([c['ap50'] for c in first if c['ap50'] is not None]),
                **(dict(mean_ap50_95=_mean([c['ap50_95'] for c in first if c.get('ap50_95') is not None]))
                   if iou_sweep else {}))
        if store:
            draws = store_bootstrap if bootstrap else 0
            summary['bootstrap'] = dict(unit='video', draws=0, videos=len(units), undefined_draws=0)
            summary['mean_ap50_ci95'] = None
            if iou_sweep:
                summary.update(mean_ap50_95_ci95=None, mean_ap50_ok_classes_ci95=None,
                               mean_ap50_95_ok_classes_ci95=None)
            if draws and shared and None not in units and len(units) >= 3:
                per_draw, means, undefined, interval = _shared_bootstrap(
                    shared, units, draws, np.random.default_rng(seed), iou_sweep, progress)
                for entry in per_class:
                    if entry['category_id'] in per_draw:
                        values = per_draw[entry['category_id']]
                        entry.update(ap50_ci95=interval(values['ap50']), bootstrap_samples=len(values['ap50']))
                        if iou_sweep:
                            entry['ap50_95_ci95'] = interval(values['ap50_95'])
                summary.update(mean_ap50_ci95=interval(means['all', 'ap50']))
                summary['bootstrap'] = dict(unit='video', draws=draws, videos=len(units), undefined_draws=undefined)
                if iou_sweep:
                    summary.update(mean_ap50_95_ci95=interval(means['all', 'ap50_95']),
                                   mean_ap50_ok_classes_ci95=interval(means['ok', 'ap50']),
                                   mean_ap50_95_ok_classes_ci95=interval(means['ok', 'ap50_95']))
        result['splits'][domain] = summary
    result['quality_gate'] = 'not judged; public validation does not establish home-domain quality'
    return result


def _store_arrays(coco, prepared):
    """Store-val classes with GT as paired-comparison inputs, in the same shape as the shared bootstrap."""
    gt = defaultdict(list)
    for annotation in coco['annotations']:
        gt[annotation['image_id'], annotation['category_id']].append(_xyxy(annotation['bbox']))
    images = [im for im in coco['images'] if _domain(im, 'val') == 'store-val']
    units = sorted({im.get('code') for im in images}, key=str)
    unit_index = {unit: index for index, unit in enumerate(units)}
    classes = {}
    for category in coco['categories']:
        eligible = [im for im in images if category['id'] in im.get('exhaustive_category_ids', [])]
        outcomes = {im['id']: _match(im, category['id'], prepared.get(im['id'], []), gt) for im in eligible}
        boxes = sum(v[1] for v in outcomes.values())
        videos = {im.get('code') for im in eligible if outcomes[im['id']][1]}
        if not boxes:
            continue
        video_boxes = np.zeros(len(units), dtype=int)
        for im in eligible:
            video_boxes[unit_index[im.get('code')]] += outcomes[im['id']][1]
        classes[category['id']] = dict(
            id=category['id'], ok=boxes >= 20 and None not in videos and len(videos) >= 3,
            boxes=video_boxes, total=boxes, flags=_class_arrays(eligible, outcomes, unit_index))
    return units, classes


def paired_store_compare(coco, prepared_a, prepared_b, *, seed=0, draws=STORE_DRAWS, progress=None):
    """Store-val ok-class mean AP50 of A minus B, with a paired video-cluster bootstrap.

    Both runs share each draw's video resample (same generator seed as the single-run bootstrap),
    so the delta interval removes the video-to-video variance common to both. Counts only.
    """
    units, a = _store_arrays(coco, prepared_a)
    _, b = _store_arrays(coco, prepared_b)
    if not units:
        raise ValueError('NoStoreValidation')
    ok = [cid for cid, c in a.items() if c['ok']]
    if [cid for cid, c in b.items() if c['ok']] != ok:  # GT-only property: both must agree.
        raise ValueError('PairedClassMismatch')
    point = {name: _mean([_ap_sorted(side[cid]['flags'][0], side[cid]['total']) for cid in ok])
             for name, side in (('a', a), ('b', b))}
    result = dict(videos=len(units), ok_classes=len(ok), draws=0, undefined_draws=0, partial_draws=0,
                  ap50_ok_run=point['a'], ap50_ok_baseline=point['b'],
                  delta=None if point['a'] is None else point['a'] - point['b'], delta_ci95=None)
    if not draws or not ok or None in units or len(units) < 3:
        result['undefined_draws'] = draws
        return result
    rng = np.random.default_rng(seed)
    deltas, undefined, partial = [], 0, 0
    for draw in range(draws):
        if progress is not None and draw % 10 == 0:
            progress()
        counts = np.bincount(rng.integers(0, len(units), size=len(units)), minlength=len(units))
        diffs = []
        for cid in ok:
            boxes = int(counts @ a[cid]['boxes'])
            if not boxes:
                continue
            values = [_ap_sorted(np.repeat(side[cid]['flags'][0], counts[side[cid]['flags'][1]]), boxes)
                      for side in (a, b)]
            diffs.append(values[0] - values[1])
        partial += 0 < len(diffs) < len(ok)
        if diffs:
            deltas.append(float(np.mean(diffs)))
        else:
            undefined += 1
    result.update(draws=draws, undefined_draws=undefined, partial_draws=partial,
                  delta_ci95=np.percentile(deltas, [2.5, 97.5]).tolist() if deltas else None)
    return result


def _image_class_arrays(coco, prepared):
    """Per class with GT: GT boxes per image and the score-sorted (true-positive flags, image position) rows."""
    gt = defaultdict(list)
    for annotation in coco['annotations']:
        gt[annotation['image_id'], annotation['category_id']].append(_xyxy(annotation['bbox']))
    position = {im['id']: index for index, im in enumerate(coco['images'])}
    classes = {}
    for category in coco['categories']:
        cid = category['id']
        eligible = [im for im in coco['images'] if cid in im.get('exhaustive_category_ids', [])]
        outcomes = {im['id']: _match(im, cid, prepared.get(im['id'], []), gt) for im in eligible}
        boxes = np.zeros(len(position), dtype=int)
        rows = []
        for im in eligible:
            rows += [(score, flag, position[im['id']]) for score, flag in outcomes[im['id']][0]]
            boxes[position[im['id']]] = outcomes[im['id']][1]
        rows.sort(key=lambda row: -row[0])
        classes[cid] = dict(images=len(eligible), total=int(boxes.sum()), boxes=boxes,
                            flags=np.array([r[1] for r in rows], dtype=float),
                            image=np.array([r[2] for r in rows], dtype=int))
    return classes


def image_class_arrays(coco, prepared):
    return _image_class_arrays(coco, prepared)


def mean_ap50_images(coco, prepared, arrays=None):
    """Mean AP50 over the classes with GT in `coco` (None when no class has GT); `arrays` reuses a prior pass."""
    arrays = arrays if arrays is not None else _image_class_arrays(coco, prepared)
    return _mean([_ap_sorted(c['flags'], c['total']) for c in arrays.values() if c['total']])


def paired_image_compare(coco, prepared_a, prepared_b, *, seed=0, draws=STORE_DRAWS, progress=None,
                         max_undefined_fraction=.05, arrays=None):
    """Mean AP50 of A minus B over the classes with GT, with a paired image-unit bootstrap.

    `coco` holds the shared images and the classes both models are scored on. Every draw resamples the
    image indices once (one generator) and recomputes each class's AP50 for BOTH models on that same
    resample; the draw's value is the mean over the classes that have GT in it. A draw where no class has
    GT is undefined; above `max_undefined_fraction` of the draws the interval is withheld (inconclusive).
    No adopt verdict. Counts only. `arrays` = precomputed (a, b) from `image_class_arrays`.
    """
    if type(draws) is not int or draws < 1:
        raise ValueError('InvalidEvaluationConfig')
    a, b = arrays or (_image_class_arrays(coco, prepared_a), _image_class_arrays(coco, prepared_b))
    scored = [cid for cid in a if a[cid]['total']]
    images = len(coco['images'])
    point = {name: _mean([_ap_sorted(side[cid]['flags'], side[cid]['total']) for cid in scored])
             for name, side in (('a', a), ('b', b))}
    per_class = [dict(category_id=cid, images=a[cid]['images'], boxes=a[cid]['total'],
                      insufficient=a[cid]['total'] < 20,
                      ap50_run=_ap_sorted(a[cid]['flags'], a[cid]['total']) if a[cid]['total'] else None,
                      ap50_baseline=_ap_sorted(b[cid]['flags'], b[cid]['total']) if a[cid]['total'] else None)
                 for cid in a]
    result = dict(images=images, classes_with_gt=len(scored), draws=draws, undefined_draws=0,
                  ap50_run=point['a'], ap50_baseline=point['b'],
                  delta=None if point['a'] is None else point['a'] - point['b'],
                  delta_ci95=None, status='inconclusive', per_class=per_class)
    if not scored or not images:
        result['undefined_draws'] = draws
        return result
    rng = np.random.default_rng(seed)
    deltas, undefined = [], 0
    for draw in range(draws):
        if progress is not None and draw % 10 == 0:
            progress()
        counts = np.bincount(rng.integers(0, images, size=images), minlength=images)
        diffs = []
        for cid in scored:
            boxes = int(counts @ a[cid]['boxes'])
            if not boxes:
                continue
            values = [_ap_sorted(np.repeat(side[cid]['flags'], counts[side[cid]['image']]), boxes)
                      for side in (a, b)]
            diffs.append(values[0] - values[1])
        if diffs:
            deltas.append(float(np.mean(diffs)))
        else:
            undefined += 1
    result['undefined_draws'] = undefined
    if deltas and undefined <= max_undefined_fraction * draws:
        result.update(delta_ci95=np.percentile(deltas, [2.5, 97.5]).tolist(), status='ok')
    return result


def _markdown(report):
    sweep = any('ap50_95' in row for scored in report['scores'].values()
                for domain in scored['splits'].values() for row in domain['classes'])
    lines = ['# Federated evaluation', '', report['quality_gate'], '',
             '| Score | Split | Class | Images | Boxes | AP50 |' + (' AP50-95 |' if sweep else '')
             + ' Precision @ .30 | Recall @ .30 | Status |',
             '|---|---|---|---:|---:|---:|' + ('---:|' if sweep else '') + '---:|---:|---|']
    def fmt(value):
        return '—' if value is None else f'{value:.4f}'
    stores = False
    for score, scored in report['scores'].items():
        for split, domain in scored['splits'].items():
            stores = stores or split.startswith('store-')
            for row in domain['classes']:
                # Category names belong to the fixed class list, never image metadata.
                name = row['name'].replace('|', ' ').replace('\n', ' ')
                lines.append(f"| {score} | {split} | {name} | {row['images']} | {row['boxes']} | "
                             f"{fmt(row['ap50'])} | " + (f"{fmt(row['ap50_95'])} | " if sweep else '')
                             + f"{fmt(row['fixed']['precision'])} | "
                             f"{fmt(row['fixed']['recall'])} | {row['status']} |")
    if stores:
        lines += ['', 'All store videos come from one store: these numbers measure unseen recordings of the '
                  'same store, not an unseen store or home. Intervals resample 12 videos and are coarse.']
    return '\n'.join(lines) + '\n'


def _decode_batch(raw, images, scales, category_ids, *, test_conf=.01, nms_iou=.65,
                  topk=1000, max_detections=300):
    """Decode on the tensor device; transfer only the retained, capped detections.

    Top-k ranks anchors by their best class, separately for each score definition.
    Every qualifying class on each selected anchor survives to class-aware NMS.
    Nonfinite raw rows are counted once and masked before either ranking path.
    """
    import torch
    from torchvision.ops import batched_nms

    classes = len(category_ids)
    if (raw.ndim != 3 or raw.shape[0] != len(images) or raw.shape[2] != 5 + classes
            or not classes or topk < 1 or max_detections < 1):
        raise ValueError('InvalidInferenceShape')
    raw = raw.detach().float()
    finite = torch.isfinite(raw).all(dim=-1)
    nonfinite_rows = int((~finite).sum().item())
    raw = torch.where(finite.unsqueeze(-1), raw, torch.zeros_like(raw))
    if bool(((raw[..., 4:] < 0) | (raw[..., 4:] > 1)).any().item()):
        raise ValueError('InvalidInferenceScores')
    scales = torch.as_tensor(scales, device=raw.device, dtype=raw.dtype)
    sizes = torch.tensor([[im['width'], im['height']] for im in images],
                         device=raw.device, dtype=raw.dtype)
    half_size = raw[..., 2:4] / 2
    lower = ((raw[..., :2] - half_size) / scales[:, None]).clamp(min=0)
    upper = torch.minimum((raw[..., :2] + half_size) / scales[:, None], sizes[:, None])
    boxes = torch.cat((lower, upper), dim=-1)
    valid = finite & (upper > lower).all(dim=-1)
    count = min(topk, raw.shape[1])
    output = {score: {im['id']: [] for im in images} for score in SCORE_DEFINITIONS}
    if not count:
        return output, nonfinite_rows
    category_tensor = torch.as_tensor(category_ids, device=raw.device)
    for definition in SCORE_DEFINITIONS:
        scores = raw[..., 5:]
        if definition == 'obj_cls':
            scores = scores * raw[..., 4:5]
        best = scores.amax(dim=-1)
        best = torch.where(valid & (best >= test_conf), best, -torch.inf)
        top_scores, anchors = best.topk(count, dim=1, sorted=True)
        selected_scores = scores.gather(1, anchors.unsqueeze(-1).expand(-1, -1, classes))
        selected_boxes = boxes.gather(1, anchors.unsqueeze(-1).expand(-1, -1, 4))
        batch, anchor, category = torch.where(
            (selected_scores >= test_conf) & torch.isfinite(top_scores).unsqueeze(-1))
        candidate_boxes = selected_boxes[batch, anchor]
        candidate_scores = selected_scores[batch, anchor, category]
        keep = batched_nms(candidate_boxes, candidate_scores, batch * classes + category, nms_iou)
        kept_images = batch[keep]
        # Only this small per-image loop reaches Python; never anchor/class pairs.
        for index, image in enumerate(images):
            chosen = keep[kept_images == index][:max_detections]
            retained = torch.cat((candidate_scores[chosen, None],
                                  category_tensor[category[chosen], None], candidate_boxes[chosen]), dim=1)
            output[definition][image['id']] = [
                (row[0], int(row[1]), tuple(row[2:])) for row in retained.cpu().tolist()]
    return output, nonfinite_rows


def predict_dataset(private, model, annotation_path, *, device='cpu', input_size=(640, 640), seed=0,
                    batch_size=8, subset_size=None, allow_eval=False, progress=None, payload=None,
                    restrict_classes=None):
    """Run the model over an annotation file; returns (coco, prepared, nonfinite_rows, indices, total).

    `prepared` maps each score definition to {image id: decoded, class-aware-NMS detections}.
    `payload` is an in-memory COCO dict used instead of re-reading the file (the path stays for the
    export/eval guard). `restrict_classes=N` slices the raw output to the objectness plus the first N class
    columns before decoding, so a wider model decodes exactly as an N-class one; the payload must then list
    exactly N categories.
    """
    from renoda_data.privacy import offline

    with offline():
        import torch

        from .data import ExportDataset, letterbox

        dataset = ExportDataset(private, annotation_path, training=False, allow_eval=allow_eval, payload=payload)
        coco = dataset.coco if payload is not None else private.read_json(annotation_path)
        if restrict_classes is not None and (type(restrict_classes) is not int or restrict_classes < 1
                                             or len(coco['categories']) != restrict_classes):
            raise ValueError('InvalidClassRestriction')
        total_images = len(dataset)
        indices = list(range(total_images))
        if subset_size is not None and subset_size < total_images:
            indices = sorted(np.random.default_rng(seed).choice(total_images, subset_size, replace=False).tolist())
        selected_images = [coco['images'][index] for index in indices]
        selected_ids = {image['id'] for image in selected_images}
        coco = dict(coco, images=selected_images,
                    annotations=[ann for ann in coco['annotations'] if ann['image_id'] in selected_ids])
        prepared = {score: {} for score in SCORE_DEFINITIONS}
        nonfinite_rows = 0
        was_training = model.training
        model.eval()
        try:
            with torch.inference_mode():
                for start in range(0, len(indices), batch_size):
                    tensors, metadata, scales = [], [], []
                    for position in range(start, min(start + batch_size, len(indices))):
                        if progress is not None:
                            progress()
                        sample = dataset[indices[position]]
                        resized = letterbox(sample, input_size)
                        h, w = sample['image'].shape[:2]
                        ratio = min(input_size[0] / h, input_size[1] / w)
                        scales.append(resized.get('scale_xy', (ratio, ratio)))
                        metadata.append(selected_images[position])
                        tensors.append(torch.as_tensor(resized['image'], dtype=torch.float32))
                    inputs = torch.stack(tensors).to(device)
                    raw = model(inputs)
                    if isinstance(raw, tuple):
                        raw = raw[0]
                    if restrict_classes is not None:
                        if raw.ndim != 3 or raw.shape[2] < 5 + restrict_classes:
                            raise ValueError('InvalidInferenceShape')
                        raw = raw[:, :, :5 + restrict_classes]
                    decoded, invalid = _decode_batch(raw, metadata, scales, [c['id'] for c in coco['categories']])
                    nonfinite_rows += invalid
                    for score in SCORE_DEFINITIONS:
                        prepared[score].update(decoded[score])
        finally:
            model.train(was_training)
        return coco, prepared, nonfinite_rows, indices, total_images


def evaluate_dataset(private, model, annotation_path, output_dir, *, device='cpu', input_size=(640, 640),
                     seed=0, bootstrap=200, allow_eval=False, chosen_score=None, progress=None,
                     batch_size=8, subset_size=None, iou_sweep=False, after_metrics=None,
                     classes_subset=None):
    """Inference/write adapter. All IO stays inside the guarded root, outputs in runs/."""
    from renoda_data.privacy import offline

    private.startup()
    with offline():
        annotation_path = private.path(annotation_path)
        output = private.path(output_dir)
        if not output.is_relative_to(private.path('runs')) or output == private.path('runs'):
            raise ValueError('EvaluationOutputOutsideRuns')
        if chosen_score is not None and chosen_score not in SCORE_DEFINITIONS:
            raise ValueError('InvalidScoreDefinition')
        if (type(batch_size) is not int or batch_size < 1
                or (subset_size is not None and (type(subset_size) is not int or subset_size < 1))):
            raise ValueError('InvalidEvaluationBatchOrSubset')
        coco, prepared, nonfinite_rows, indices, total_images = predict_dataset(
            private, model, annotation_path, device=device, input_size=input_size, seed=seed,
            batch_size=batch_size, subset_size=subset_size, allow_eval=allow_eval, progress=progress)
        split = ('eval/' if annotation_path.relative_to(private.root).parts[0] == 'eval' else '')
        split += annotation_path.parent.name
        scores = {score: evaluate_predictions(coco, [], seed=seed, bootstrap=bootstrap, _prepared=prepared[score],
                                              score_definition=score, split=split, progress=progress,
                                              iou_sweep=iou_sweep,
                                              **({'classes_subset': classes_subset}
                                                 if classes_subset is not None else {}))
                  for score in SCORE_DEFINITIONS}
        if chosen_score is None:
            available = [(score, values['splits'].get('public-val', {}).get('mean_ap50'))
                         for score, values in scores.items()]
            available = [(score, ap) for score, ap in available if ap is not None]
            chosen_score = max(available, key=lambda value: value[1])[0] if available else None
            selection = 'public-val AP50 only' if available else 'unselected; no public validation'
        else:
            selection = 'locked from prior validation; not tuned on this split'
        report = dict(scores=scores, chosen_score=chosen_score, score_selection=selection,
                      evaluation=dict(mode='subset' if len(indices) < total_images else 'full',
                                      total_images=total_images, images=len(indices), seed=seed,
                                      nonfinite_rows=nonfinite_rows, batch_size=batch_size,
                                      **(dict(iou_sweep=True) if iou_sweep else {})),
                      quality_gate='not judged; public validation does not establish home-domain quality')
        private.mkdir(output)
        private.write_json(output / 'metrics.json', report)
        if after_metrics is not None:
            after_metrics()  # e.g. the once-only test marker, as soon as metrics.json is durable
        private.write_text(output / 'metrics.md', _markdown(report))
        return report
