"""`renoda-data add-pending`: class-restricted teacher suggestions on already reviewed homes.

Only the new era classes are proposed, only as pending boxes. Existing boxes, reviewed flags and
exhaustive scopes are never touched; the home becomes unfinished so the owner reviews the proposals.
Output is counts only: no frame ids, paths, pixels or teacher text.
"""

import contextlib
import copy
import io
import json
import os
import shutil
from collections import Counter
from datetime import datetime, timezone

from . import data, export
from .add_new_classes import add_pending
from .models import model_root

TAGS = {'era7': export.ERA7_INDEX, 'era8': export.ERA8_INDEX}
TEACHERS = {'dino', 'owl', 'florence'}


def new_class_range(tag):
    era = export.CLASS_ERAS[TAGS[tag]]
    return range(era['prior_count'], era['class_count'])


def teacher_config(config, tag):
    """Prompt groups that contain only the new classes (indices 65-84 for era7, 85-87 for era8)."""
    indices = list(new_class_range(tag))
    return dict(config, groups=[indices[i:i + 6] for i in range(0, len(indices), 6)])


def detect_new_class_boxes(private, root, code, run_config, names, frame_ids, revisions):
    """Run the teachers on the given frames and return fused boxes per frame (new classes only).

    Teacher output lives in a scratch file that is removed afterwards; the home's own
    teacher-*.json and prelabels.json are never read or written.
    """
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from .fuse_teachers import fuse_frame
        from .teachers import run_teacher
    scratch = private.path('.tmp', f'add-pending-{code}')
    if scratch.exists():
        shutil.rmtree(private.check_tree(scratch))
    private.mkdir(scratch)
    try:
        for name in names:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                run_teacher(private, root, name, run_config, model_root(),
                            output=scratch / f'teacher-{name}.json', frame_ids=set(frame_ids))
        teachers = [private.read_json(scratch / f'teacher-{name}.json')['frames'] for name in names]
        return {key: fuse_frame([d for frames in teachers for d in frames.get(key, [])],
                                run_config, names, revisions) for key in frame_ids}
    finally:
        if scratch.exists():
            shutil.rmtree(private.check_tree(scratch))


def fsync_directory(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read_record(private, root):
    raw = private.path(root / 'labels.json').read_bytes()
    return raw, json.loads(raw)


def add_pending_command(private, code, config, tag, names, dry_run=False):
    if tag not in TAGS or len(export.CLASS_ERAS) <= TAGS[tag]:
        raise ValueError('UnknownClassEra')
    all_classes, digest = export.latest_classes(require_served=False)
    era = export.CLASS_ERAS[TAGS[tag]]
    if digest != era['classes_sha256'] or config['classes'] != all_classes:
        raise ValueError('UnknownClassEra')
    if data.meta(private, code)['role'] != 'train':
        raise ValueError('TeachersRequireTrainingRole')
    if not names or len(names) != len(set(names)) or not set(names) <= TEACHERS:
        raise ValueError('InvalidTeachers')
    root = data.home(private, code)
    # A lock means a review process may be writing: refuse, never clean it up.
    if private.path(root / '.review.lock').exists():
        raise ValueError('ReviewLocked')
    if not private.path(root / 'labels.json').exists():
        raise ValueError('LabelsRequired')
    raw, record = read_record(private, root)
    labels = record['labels']
    manifest = private.read_json(root / 'frames.json')
    frame_meta = {f['id']: f for f in manifest['frames']}
    if set(frame_meta) != set(labels['frames']):
        raise ValueError('OwnerFrameMismatch')
    new_names = [all_classes[i] for i in new_class_range(tag)]
    todo = [key for key, frame in labels['frames'].items()
            if tag not in frame.get('applied_class_additions', [])]
    result = dict(code=code, tag=tag, dry_run=dry_run, teachers=list(names), frames=len(labels['frames']),
                  frames_to_process=len(todo), frames_already_applied=len(labels['frames']) - len(todo),
                  new_classes=len(new_names))
    if dry_run or not todo:
        return dict(result, applied=False)
    models = model_root()
    if models.is_symlink():
        raise ValueError('SymlinkModels')
    revisions = json.loads((models / 'model-revisions.json').read_text())
    if any(name not in revisions for name in names):
        raise ValueError('ModelsFetchRequired')
    fused = detect_new_class_boxes(private, root, code, teacher_config(config, tag), names, todo, revisions)
    fused = {key: sanitize(boxes, frame_meta[key], set(new_names)) for key, boxes in fused.items()}
    # Re-check under the held pipeline lock: no reviewer, no concurrent revision.
    if private.path(root / '.review.lock').exists():
        raise ValueError('ReviewLocked')
    current_raw, current = read_record(private, root)
    if current['revision'] != record['revision'] or current_raw != raw:
        raise ValueError('RevisionConflict')
    updated = add_pending(labels, fused, new_names, tag)
    updated['finished'] = False
    history = dict(record.get('box_history', {}))
    for key in todo:
        for box in updated['frames'][key].get('pending_boxes', []):
            if box.get('addition') == tag:
                history[box['id']] = {'frame': key, 'box': copy.deepcopy(box)}
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    # Name avoids the review server's labels-*.json pruning and the baseline `-r<N>.json` rule.
    backup = private.path(private.mkdir(root / 'backups') / f'pre-{tag}-add-pending-{stamp}-rev{record["revision"]}.json')
    with private.create_file(backup, binary=True) as file:
        file.write(raw)
    fsync_directory(backup.parent)
    new_record = dict(record, revision=record['revision'] + 1,
                      saved_at=datetime.now(timezone.utc).isoformat(), labels=updated, box_history=history)
    private.write_json(root / 'labels.json', new_record)
    fsync_directory(backup.parent.parent)
    added = Counter(box['class'] for key in todo for box in updated['frames'][key].get('pending_boxes', [])
                    if box.get('addition') == tag)
    return dict(result, applied=True, pending_boxes_added=sum(added.values()),
                pending_boxes_by_class=dict(sorted(added.items())), backup_written=True,
                revision_before=record['revision'], revision_after=new_record['revision'], finished=False)


def sanitize(boxes, meta, allowed):
    """Keep only new-class boxes that fit the frame; the review server rejects out-of-frame boxes."""
    kept = []
    for box in boxes:
        if box['class'] not in allowed:
            continue
        bounds = export.clamp(box['box'], meta['width'], meta['height'])
        if bounds:
            kept.append(dict(box, box=bounds))
    return kept
