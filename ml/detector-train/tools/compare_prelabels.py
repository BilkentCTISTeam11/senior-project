"""Compare our model's predictions with the teacher prelabels against human labels (numbers only).

  python3 compare_prelabels.py CODE --run RUN_ID [--threshold 0.3]

Reads (never writes) a store's labels.json, prelabels.json, class-era-era4.json and
~/renoda-veri/predictions/<RUN_ID>/<CODE>.json. Only reviewed frames count. A frame's
exhaustive classes are the first N of the 61-class list, N = its frozen era size or 61.
The store must not have been in the run's training export (predict_stores.py enforces it).

Prints per-class AP50, recall/precision at the operating threshold, and how many human-drawn
boxes (ones the teachers missed) the model would have proposed. No label contents are printed.
"""

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

PRIVATE = Path('~/renoda-veri').expanduser()


def iou(a, b):
    w = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = w * h
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def ioa(det, region):
    w = max(0.0, min(det[2], region[2]) - max(det[0], region[0]))
    h = max(0.0, min(det[3], region[3]) - max(det[1], region[1]))
    area = (det[2] - det[0]) * (det[3] - det[1])
    return w * h / area if area > 0 else 0.0


def average_precision(rows, positives):
    """All-point interpolated AP from (score, is_tp) rows."""
    if not positives:
        return None
    rows = sorted(rows, key=lambda r: -r[0])
    tp = fp = 0
    points = []
    for _, hit in rows:
        tp += hit
        fp += 1 - hit
        points.append((tp / positives, tp / (tp + fp)))
    ap, best = 0.0, 0.0
    previous_recall = 0.0
    for index in range(len(points) - 1, -1, -1):
        best = max(best, points[index][1])
        points[index] = (points[index][0], best)
    for recall, precision in points:
        ap += (recall - previous_recall) * precision
        previous_recall = recall
    return ap


def match(dets, gts, regions):
    """Greedy by score. dets: [(score, box)], gts: [box]. Returns rows and matched gt indices."""
    rows, used = [], set()
    for score, box in sorted(dets, key=lambda d: -d[0]):
        best, best_iou = None, 0.5
        for index, gt in enumerate(gts):
            if index not in used:
                value = iou(box, gt)
                if value >= best_iou:
                    best, best_iou = index, value
        if best is not None:
            used.add(best)
            rows.append((score, 1, best))
        elif any(ioa(box, region) >= 0.5 for region in regions):
            continue
        else:
            rows.append((score, 0, None))
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('code')
    parser.add_argument('--run', required=True)
    parser.add_argument('--threshold', type=float, default=0.3)
    parser.add_argument('--min-gt', type=int, default=3, help='per-class table only for classes with this many boxes')
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()

    home = PRIVATE / 'homes' / args.code
    predictions = json.loads((PRIVATE / 'predictions' / args.run / f'{args.code}.json').read_text())
    classes = predictions['classes']
    labels = json.loads((home / 'labels.json').read_text())['labels']
    prelabels = json.loads((home / 'prelabels.json').read_text())['frames']
    era_path = home / 'class-era-era4.json'
    frozen = json.loads(era_path.read_text())['frozen'] if era_path.exists() else {}

    per_class = defaultdict(lambda: dict(gt=0, owner_gt=0, model=[], teacher=[], model_owner_hits=0,
                                         model_fp_at_t=0, teacher_fp=0, model_tp_at_t=0, teacher_tp=0,
                                         union_hits=0, teacher_hits=0))
    frames = 0
    for frame_id, frame in labels['frames'].items():
        if not frame.get('reviewed'):
            continue
        frames += 1
        exhaustive = set(classes[:frozen.get(frame_id, len(classes))])
        gts, regions = defaultdict(list), defaultdict(list)
        any_regions = [r for r in frame.get('ignore_regions', [])]
        for box in frame['boxes']:
            if box['class'] not in exhaustive:
                continue
            if box['ignore'] or not box['accepted']:
                regions[box['class']].append(box['box'])
            else:
                gts[box['class']].append((box['box'], box['origin'] == 'owner'))
        model = defaultdict(list)
        for cls, score, *box in predictions['frames'].get(frame_id, []):
            name = classes[cls]
            if name in exhaustive:
                model[name].append((score, box))
        teacher = defaultdict(list)
        for row in prelabels.get(frame_id, []):
            if row['class'] in exhaustive:
                teacher[row['class']].append((float(row.get('mean_scored_confidence') or 0.0), row['box']))
        for name in set(gts) | set(model) | set(teacher):
            stats = per_class[name]
            boxes = [b for b, _ in gts[name]]
            owners = [o for _, o in gts[name]]
            stats['gt'] += len(boxes)
            stats['owner_gt'] += sum(owners)
            reg = regions[name] + any_regions
            model_rows = match(model[name], boxes, reg)
            teacher_rows = match(teacher[name], boxes, reg)
            stats['model'] += [(s, h) for s, h, _ in model_rows]
            stats['teacher'] += [(s, h) for s, h, _ in teacher_rows]
            model_hit = {g for s, h, g in model_rows if h and s >= args.threshold}
            teacher_hit = {g for _, h, g in teacher_rows if h}
            stats['model_tp_at_t'] += len(model_hit)
            stats['model_fp_at_t'] += sum(1 for s, h, _ in model_rows if not h and s >= args.threshold)
            stats['teacher_tp'] += len(teacher_hit)
            stats['teacher_fp'] += sum(1 for _, h, _ in teacher_rows if not h)
            stats['model_owner_hits'] += sum(1 for g in model_hit if owners[g])
            stats['teacher_hits'] += len(teacher_hit)
            stats['union_hits'] += len(model_hit | teacher_hit)

    if not frames:
        sys.exit('no reviewed frames')
    table = []
    totals = defaultdict(int)
    for name, s in per_class.items():
        for key in ('gt', 'owner_gt', 'model_tp_at_t', 'model_fp_at_t', 'teacher_tp', 'teacher_fp',
                    'model_owner_hits', 'union_hits', 'teacher_hits'):
            totals[key] += s[key]
        if s['gt'] < args.min_gt:
            continue
        table.append(dict(
            cls=name, gt=s['gt'], human_drawn=s['owner_gt'],
            model_ap50=average_precision(s['model'], s['gt']),
            teacher_ap50=average_precision(s['teacher'], s['gt']),
            model_recall=s['model_tp_at_t'] / s['gt'],
            model_precision=s['model_tp_at_t'] / max(1, s['model_tp_at_t'] + s['model_fp_at_t']),
            teacher_recall=s['teacher_tp'] / s['gt'],
            teacher_precision=s['teacher_tp'] / max(1, s['teacher_tp'] + s['teacher_fp']),
            human_drawn_found_by_model=s['model_owner_hits'],
        ))
    table.sort(key=lambda r: -r['gt'])
    summary = dict(
        code=args.code, run=args.run, reviewed_frames=frames, threshold=args.threshold,
        gt_boxes=totals['gt'], human_drawn=totals['owner_gt'],
        teacher_recall=totals['teacher_tp'] / max(1, totals['gt']),
        model_recall=totals['model_tp_at_t'] / max(1, totals['gt']),
        teacher_or_model_recall=totals['union_hits'] / max(1, totals['gt']),
        human_drawn_found_by_model=totals['model_owner_hits'],
        model_false_boxes_per_frame=totals['model_fp_at_t'] / frames,
        teacher_false_boxes_per_frame=totals['teacher_fp'] / frames,
    )
    if args.json:
        print(json.dumps(dict(summary=summary, classes=table), indent=1))
        return
    print(json.dumps(summary))
    fmt = '{:<20} {:>4} {:>5} {:>7} {:>7} {:>6} {:>6} {:>6} {:>6} {:>6}'
    print(fmt.format('class', 'gt', 'drawn', 'mAP50', 'tAP50', 'mRec', 'mPrec', 'tRec', 'tPrec', 'm+drawn'))
    for r in table:
        f = lambda v: '-' if v is None else f'{v:.2f}'
        print(fmt.format(r['cls'][:20], r['gt'], r['human_drawn'], f(r['model_ap50']), f(r['teacher_ap50']),
                         f(r['model_recall']), f(r['model_precision']), f(r['teacher_recall']),
                         f(r['teacher_precision']), r['human_drawn_found_by_model']))


if __name__ == '__main__':
    main()
