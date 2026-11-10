"""`renoda-data add-pending`: mocked teachers, generated metadata only, counts-only output."""

import json
import os
import sys
import types
from unittest.mock import patch

import pytest
from support import init, synthetic_root

from renoda_data import cli, data, export, pending
from renoda_data.privacy import pipeline_lock
from renoda_data.review_server import Store

TAG = 'era7'


def classes():
    return json.loads(export.CLASSES_PATH.read_text())['classes']


def box(identifier, name, bounds, instance):
    return {'id': identifier, 'class': name, 'box': bounds, 'accepted': True, 'ignore': False,
            'origin': 'owner', 'instance_id': instance, 'provenance': []}


@pytest.fixture
def home(tmp_path):
    with synthetic_root() as private:
        init(private)
        root = data.home(private, 'E01')
        names = classes()
        items, frames = [], {}
        for i in range(3):
            key = f'f{i}'
            private.path(root / 'frames' / f'{key}.jpg').write_bytes(b'synthetic-placeholder')
            items.append(dict(id=key, file=f'{key}.jpg', width=100, height=80, time_s=float(i),
                              video_sha256='synthetic'))
            frames[key] = dict(reviewed=True, exhaustive=True, exhaustive_classes=names[:65],
                               ignore_regions=[[1, 1, 9, 9]], boxes=[box(f'{key}-b0', 'table', [10, 10, 40, 40], 't1')])
        private.write_json(root / 'frames.json', dict(metadata={}, frames=items, keyframes=list(frames)))
        labels = dict(schema_version=1, inventory_done=True, finished=True,
                      objects=[{'id': 't1', 'class': 'table'}],
                      timing=dict(inventory_seconds=0, labelling_seconds=0), frames=frames)
        private.write_json(root / 'labels.json', dict(revision=7, saved_at='2026-11-01T00:00:00Z',
                                                      labels=labels, box_history={}))
        models = tmp_path / 'models'
        models.mkdir()
        (models / 'model-revisions.json').write_text(json.dumps(
            {'dino': {'revision': 'd1'}, 'owl': {'revision': 'o1'}}))
        with patch.object(pending, 'model_root', return_value=models):
            yield private, root


def fused_box(name, bounds=(5, 5, 30, 40), votes=2):
    return dict({'class': name, 'box': list(bounds), 'votes': votes, 'teachers': ['dino', 'owl'],
                 'mean_scored_confidence': 0.6, 'needs_review': False,
                 'teacher_revisions': {'dino': 'd1', 'owl': 'o1'}})


def fake_detect(private, root, code, run_config, names, frame_ids, revisions):
    return {key: [fused_box('window'), fused_box('vase', (1, 1, 20, 20), 1),
                  fused_box('table'), fused_box('desk', (-5, -5, 120, 90))] for key in frame_ids}


def run(private, *extra):
    config = {'classes': classes(), 'prompts': json.loads(export.CLASSES_PATH.read_text())['prompts'],
              'groups': []}
    args = ['add-pending', 'E01', '--tag', TAG, '--teachers', 'dino,owl', *extra]
    parsed = cli.parser().parse_args(args)
    with patch.object(pending, 'detect_new_class_boxes', side_effect=fake_detect) as detect:
        result = pending.add_pending_command(private, parsed.code, config, parsed.tag,
                                             parsed.teachers.split(','), parsed.dry_run)
    return result, detect


def labels_of(private, root):
    return private.read_json(root / 'labels.json')


def test_adds_pending_only_for_new_classes_and_keeps_old_labels_byte_identical(home):
    private, root = home
    before = (root / 'labels.json').read_bytes()
    old = json.loads(before)
    result, detect = run(private)
    assert result['applied'] and result['pending_boxes_added'] == 9  # window, vase, desk x 3 frames
    assert result['pending_boxes_by_class'] == dict(desk=3, vase=3, window=3)
    assert (result['revision_before'], result['revision_after'], result['finished']) == (7, 8, False)
    assert detect.call_args.args[5] == ['f0', 'f1', 'f2']
    new = labels_of(private, root)
    assert new['revision'] == 8 and new['labels']['finished'] is False
    for key, frame in new['labels']['frames'].items():
        before_frame = old['labels']['frames'][key]
        for field in ('boxes', 'reviewed', 'exhaustive', 'exhaustive_classes', 'ignore_regions'):
            assert json.dumps(frame[field], sort_keys=True) == json.dumps(before_frame[field], sort_keys=True)
        assert frame['applied_class_additions'] == [TAG]
        assert frame['pending_classes'] == classes()[65:]
        assert {b['class'] for b in frame['pending_boxes']} == {'window', 'vase', 'desk'}
        for pending_box in frame['pending_boxes']:
            assert pending_box['accepted'] is False and pending_box['origin'] == 'teacher'
            assert pending_box['addition'] == TAG
        desk = next(b for b in frame['pending_boxes'] if b['class'] == 'desk')
        assert desk['box'] == [0, 0, 100, 80]  # clamped into the frame
    # The saved record is valid for the review server and the home is no longer exportable.
    assert Store(root, private, classes()).revision == 8


def test_backup_written_with_original_bytes_before_write(home):
    private, root = home
    before = (root / 'labels.json').read_bytes()
    run(private)
    backups = [p for p in (root / 'backups').iterdir() if p.name.startswith('pre-era7-add-pending-')]
    assert len(backups) == 1 and backups[0].read_bytes() == before
    assert backups[0].name.endswith('-rev7.json') and backups[0].stat().st_mode & 0o777 == 0o600


def test_second_run_is_idempotent(home):
    private, root = home
    run(private)
    after_first = (root / 'labels.json').read_bytes()
    result, detect = run(private)
    assert result['applied'] is False and result['frames_to_process'] == 0
    assert result['frames_already_applied'] == 3
    detect.assert_not_called()
    assert (root / 'labels.json').read_bytes() == after_first
    assert len([p for p in (root / 'backups').iterdir() if p.name.startswith('pre-era7')]) == 1


def test_partially_applied_home_only_processes_missing_frames(home):
    private, root = home
    record = labels_of(private, root)
    record['labels']['frames']['f1']['applied_class_additions'] = [TAG]
    private.write_json(root / 'labels.json', record)
    result, detect = run(private)
    assert detect.call_args.args[5] == ['f0', 'f2'] and result['pending_boxes_added'] == 6


def test_dry_run_writes_nothing_and_runs_no_teacher(home):
    private, root = home
    before = (root / 'labels.json').read_bytes()
    listing = sorted(p.name for p in (root / 'backups').iterdir()) if (root / 'backups').exists() else []
    result, detect = run(private, '--dry-run')
    assert result['dry_run'] and result['applied'] is False and result['frames_to_process'] == 3
    detect.assert_not_called()
    assert (root / 'labels.json').read_bytes() == before
    assert (sorted(p.name for p in (root / 'backups').iterdir()) if (root / 'backups').exists() else []) == listing


@pytest.mark.parametrize('lock', ['invalid', '999999999', str(os.getpid())])
def test_review_lock_refused_without_cleanup(home, lock):
    private, root = home
    private.write_text(root / '.review.lock', lock)
    before = (root / 'labels.json').read_bytes()
    with patch('renoda_data.privacy.clear_review_lock', side_effect=AssertionError('cleanup')):
        with pytest.raises(ValueError, match='ReviewLocked'):
            run(private)
    assert (root / '.review.lock').read_text() == lock and (root / 'labels.json').read_bytes() == before


def test_revision_conflict_after_teachers_writes_nothing(home):
    private, root = home
    before = (root / 'labels.json').read_bytes()

    def concurrent(*args):
        record = labels_of(private, root)
        record['revision'] += 1
        private.write_json(root / 'labels.json', record)
        return fake_detect(*args)

    config = {'classes': classes()}
    with patch.object(pending, 'detect_new_class_boxes', side_effect=concurrent):
        with pytest.raises(ValueError, match='RevisionConflict'):
            pending.add_pending_command(private, 'E01', config, TAG, ['dino', 'owl'])
    assert labels_of(private, root)['revision'] == 8 and (root / 'labels.json').read_bytes() != before
    assert not list((root / 'backups').glob('pre-era7*'))


def test_lock_appearing_during_teachers_refuses(home):
    private, root = home

    def locked(*args):
        private.write_text(root / '.review.lock', str(os.getpid()))
        return fake_detect(*args)

    with patch.object(pending, 'detect_new_class_boxes', side_effect=locked):
        with pytest.raises(ValueError, match='ReviewLocked'):
            pending.add_pending_command(private, 'E01', {'classes': classes()}, TAG, ['dino', 'owl'])


def test_preconditions_role_classes_teachers_and_tag(home):
    private, root = home
    meta = data.meta(private, 'E01')
    private.write_json(root / 'meta.json', dict(meta, role='test'))
    with pytest.raises(ValueError, match='TeachersRequireTrainingRole'):
        run(private)
    private.write_json(root / 'meta.json', meta)
    with pytest.raises(ValueError, match='InvalidTeachers'):
        pending.add_pending_command(private, 'E01', {'classes': classes()}, TAG, ['dino', 'bogus'])
    with pytest.raises(ValueError, match='UnknownClassEra'):
        pending.add_pending_command(private, 'E01', {'classes': classes()[:65]}, TAG, ['dino'])
    with pytest.raises(ValueError, match='UnknownClassEra'):
        pending.add_pending_command(private, 'E01', {'classes': classes()}, 'era6', ['dino'])
    with pytest.raises(SystemExit):
        cli.parser().parse_args(['add-pending', 'E01', '--tag', 'era6'])
    private.path(root / 'labels.json').unlink()
    with pytest.raises(ValueError, match='LabelsRequired'):
        run(private)


def test_teacher_output_outside_new_classes_is_discarded(home):
    private, root = home
    run(private)
    for frame in labels_of(private, root)['labels']['frames'].values():
        assert not {'table', 'floor_lamp'} & {b['class'] for b in frame['pending_boxes']}


def test_detect_runs_only_new_class_groups_on_requested_frames_in_scratch(home):
    private, root = home
    calls = []

    def run_teacher(private_, root_, name, config, models, *, output=None, frame_ids=None):
        calls.append((name, [list(g) for g in config['groups']], sorted(frame_ids), output.name))
        private_.write_json(output, {'frames': {key: [
            {'class': 'piano', 'box': [1, 2, 30, 40], 'score': 0.9, 'teacher': name}] for key in frame_ids}})

    fake = types.ModuleType('renoda_data.teachers')
    fake.run_teacher = run_teacher
    config = pending.teacher_config(dict(classes=classes(), prompts=[], fusion_iou=0.5, singleton_min_score=0.4),
                                    TAG)
    with patch.dict(sys.modules, {'renoda_data.teachers': fake}):
        fused = pending.detect_new_class_boxes(
            private, root, 'E01', config, ['dino', 'owl'], ['f0', 'f2'],
            {'dino': {'revision': 'd'}, 'owl': {'revision': 'o'}})
    assert config['groups'] == [list(range(65, 71)), list(range(71, 77)), list(range(77, 83)), [83, 84]]
    assert [c[0] for c in calls] == ['dino', 'owl'] and all(c[2] == ['f0', 'f2'] for c in calls)
    assert all(c[1] == config['groups'] for c in calls)
    assert sorted(fused) == ['f0', 'f2'] and fused['f0'][0]['votes'] == 2
    assert not list(root.glob('teacher-*.json')) and not (root / 'prelabels.json').exists()
    assert not private.path('.tmp', 'add-pending-E01').exists()


def test_cli_output_is_counts_only_and_busy_lock_is_refused(home, capsys):
    private, root = home
    with patch.object(pending, 'detect_new_class_boxes', side_effect=fake_detect):
        with pipeline_lock(private):
            assert cli.main(['add-pending', 'E01', '--tag', TAG]) == 1
        out = capsys.readouterr()
        assert json.loads(out.err)['error'] == 'PipelineBusy' and not out.out
        assert cli.main(['add-pending', 'E01', '--tag', TAG, '--teachers', 'dino,owl']) == 0
    out = capsys.readouterr()
    printed = json.loads(out.out)
    assert not out.err and printed['pending_boxes_added'] == 9
    assert all(isinstance(v, (int, bool, str, list, dict)) for v in printed.values())
    for secret in ('f0', 'f1', '.jpg', 'synthetic', str(root), 'labels.json'):
        assert secret not in out.out


def test_failure_output_has_error_type_only(home, capsys):
    private, root = home
    with patch.object(pending, 'detect_new_class_boxes', side_effect=RuntimeError('pixels /secret/frame.jpg')):
        assert cli.main(['add-pending', 'E01', '--tag', TAG]) == 1
    err = capsys.readouterr().err
    assert json.loads(err) == {'stage': 'add-pending_failed', 'error_type': 'RuntimeError'}


def test_write_failure_midway_leaves_labels_identical_and_backup_present(home):
    private, root = home
    before = (root / 'labels.json').read_bytes()
    real_replace = os.replace

    def failing(source, destination, *args, **kwargs):
        if str(destination).endswith('labels.json'):
            raise OSError('synthetic write failure')
        return real_replace(source, destination, *args, **kwargs)

    with patch.object(pending, 'detect_new_class_boxes', side_effect=fake_detect), \
            patch('os.replace', side_effect=failing):
        with pytest.raises(OSError):
            pending.add_pending_command(private, 'E01', {'classes': classes()}, TAG, ['dino', 'owl'])
    assert (root / 'labels.json').read_bytes() == before
    backups = list((root / 'backups').glob('pre-era7-add-pending-*'))
    assert len(backups) == 1 and backups[0].read_bytes() == before
    assert not list(root.glob('.labels.json-*.tmp'))
    # A retry after the failure succeeds from the untouched state.
    result, _ = run(private)
    assert result['applied'] and result['revision_after'] == 8


def test_pipeline_lock_held_by_another_process_is_refused(home, capsys):
    import subprocess
    private, root = home
    holder = subprocess.Popen(
        [sys.executable, '-I', '-c',
         'import fcntl,sys\nf=open(sys.argv[1],"w")\nfcntl.flock(f,fcntl.LOCK_EX)\n'
         'print("held",flush=True)\nsys.stdin.read()', str(private.path('.pipeline.lock'))],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        assert holder.stdout.readline().strip() == 'held'
        before = (root / 'labels.json').read_bytes()
        with patch.object(pending, 'detect_new_class_boxes', side_effect=fake_detect) as detect:
            assert cli.main(['add-pending', 'E01', '--tag', TAG]) == 1
        assert json.loads(capsys.readouterr().err)['error'] == 'PipelineBusy'
        detect.assert_not_called()
        assert (root / 'labels.json').read_bytes() == before
    finally:
        holder.communicate(timeout=10)
