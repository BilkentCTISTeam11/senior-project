"""Fuse derived box numbers only; this script never reads images."""


def iou(a, b):
    overlap = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - overlap
    return overlap / union if union > 0 else 0


def fuse(detections, threshold, teachers):
    clusters = []
    for detection in sorted(detections, key=lambda d: d['score'] if d['score'] is not None else 0.5, reverse=True):
        matches = [c for c in clusters if c['class'] == detection['class'] and iou(c['box'], detection['box']) >= threshold]
        if matches:
            cluster = max(matches, key=lambda c: iou(c['box'], detection['box']))
            # Same-teacher duplicates do not inflate votes or affect fused coordinates.
            if detection['teacher'] in cluster['teachers']:
                continue
            cluster['teachers'].append(detection['teacher'])
            cluster['members'].append(detection)
            # Equal teacher weights: Florence has no confidence score to calibrate.
            cluster['box'] = [sum(m['box'][i] for m in cluster['members']) / len(cluster['members']) for i in range(4)]
        else:
            clusters.append({'class': detection['class'], 'box': detection['box'],
                             'teachers': [detection['teacher']], 'members': [detection]})
    output = []
    for cluster in clusters:
        scores = [m['score'] for m in cluster['members'] if m['score'] is not None]
        mean_score = sum(scores) / len(scores) if scores else None
        votes = len(cluster['teachers'])
        output.append({'class': cluster['class'], 'box': [round(v, 2) for v in cluster['box']],
                       'votes': votes, 'teachers': cluster['teachers'], 'mean_scored_confidence': mean_score,
                       'needs_review': votes < len(teachers) or (mean_score is not None and mean_score < 0.5)})
    return sorted(output, key=lambda b: (b['votes'], b['mean_scored_confidence'] or 0), reverse=True)



def fuse_frame(detections, config, names, revisions):
    fused = fuse(detections, config['fusion_iou'], names)
    floor = config.get('singleton_min_score', 0)
    if floor:
        # A box only one teacher proposed must have a confidence score of at least `floor`.
        fused = [b for b in fused if b['votes'] > 1 or (b['mean_scored_confidence'] or 0) >= floor]
    for box in fused:
        box['teacher_revisions'] = {name: revisions[name]['revision'] for name in box['teachers']}
    return fused


def fuse_home(private, root, config, names, revisions):
    manifest = private.read_json(root / 'frames.json')
    teachers = [private.read_json(root / f'teacher-{name}.json') for name in names]
    fused = {}
    for key in manifest['keyframes']:
        detections = [d for teacher in teachers for d in teacher['frames'][key]]
        fused[key] = fuse_frame(detections, config, names, revisions)
    counts = {'keyframes': len(fused), 'candidate_boxes': sum(map(len, fused.values()))}
    private.write_json(root / 'prelabels.json', {'frames': fused, 'counts': counts})
    return counts
