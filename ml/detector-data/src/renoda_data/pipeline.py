"""Private extraction/prelabelling orchestration; teacher imports are lazy."""

import contextlib
import io
import json
import math
import shutil
import time

from .data import assert_mutable, meta
from .models import model_root


def choose_device(torch):
    return 'cuda' if torch.cuda.is_available() else ('mps' if torch.backends.mps.is_available() else 'cpu')


def extract(private, code, config, keyframes=60):
    value = meta(private, code)
    target = assert_mutable(private, code)
    if keyframes < 1 or not value['videos']:
        raise ValueError('VideosAndPositiveCountRequired')
    dropped = private.read_json(target / 'dropped.json', default=[])
    scratch = private.path('.tmp', f'extract-{code}')
    if scratch.exists():
        shutil.rmtree(private.check_tree(scratch))
    private.mkdir(scratch)
    count = math.ceil(keyframes / len(value['videos']))
    settings = dict(config, target_frames=count * 4, target_keyframes=count)
    frames, ids, metadata = [], [], []
    # Clear only previous extraction outputs, after label and lock checks.
    private.check_tree(target / 'frames')
    for path in private.path(target / 'frames').iterdir():
        if path.is_file():
            path.unlink()
    try:
        from .extract_frames import extract_video

        for i, video in enumerate(value['videos']):
            prefix = f'v{i:03d}'
            result = extract_video(private, target, private.path(target / 'videos' / video['file']),
                                   settings, prefix, dropped, video['sha256'], scratch)
            frames.extend(result['frames'])
            ids.extend(f['id'] for f in result['frames'])
            metadata.append(result['metadata'])
        if len(ids) < keyframes:
            raise ValueError('TooFewUsableFrames')
        # Global time-stratified selection across ordered clips, independent of predictions.
        keep = {ids[round(i * (len(ids) - 1) / max(1, keyframes - 1))] for i in range(keyframes)}
        for frame in frames:
            if frame['id'] not in keep:
                private.path(target / 'frames' / frame['file']).unlink()
        frames = [frame for frame in frames if frame['id'] in keep]
        private.write_json(target / 'frames.json', {'metadata': {'videos': metadata},
                           'frames': frames, 'keyframes': [f['id'] for f in frames]})
        # Old predictions are invalid after extraction.
        for path in [target / 'prelabels.json', *target.glob('teacher-*.json')]:
            private.path(path).unlink(missing_ok=True)
        return {'code': code, 'keyframes': len(frames)}
    except BaseException:
        # An interrupted/failed extraction must not leave a stale manifest or candidate frames.
        for path in private.path(target / 'frames').iterdir():
            private.path(path).unlink()
        for path in [target / 'frames.json', target / 'prelabels.json', *target.glob('teacher-*.json')]:
            private.path(path).unlink(missing_ok=True)
        raise
    finally:
        if scratch.exists():
            shutil.rmtree(private.check_tree(scratch))


def prelabel(private, code, config, names):
    value = meta(private, code)
    if value['role'] != 'train':
        raise ValueError('TeachersRequireTrainingRole')
    target = assert_mutable(private, code)
    if not names or len(names) != len(set(names)) or not set(names) <= {'dino', 'owl', 'florence'}:
        raise ValueError('InvalidTeachers')
    manifest = private.read_json(target / 'frames.json')
    if not manifest:
        raise ValueError('ExtractRequired')
    models = model_root()
    if models.is_symlink():
        raise ValueError('SymlinkModels')
    revisions = json.loads((models / 'model-revisions.json').read_text())
    if any(name not in revisions for name in names):
        raise ValueError('ModelsFetchRequired')
    # Third-party loading messages can contain arbitrary values; only counts leave the command.
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        from .fuse_teachers import fuse_home
        from .teachers import run_teacher
    for name in names:
        started = time.perf_counter()
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            run_teacher(private, target, name, config, models)
        predictions = private.read_json(target / f'teacher-{name}.json')['frames']
        print(json.dumps({'teacher': name, 'frames_done': len(predictions),
                          'boxes': sum(map(len, predictions.values())),
                          'seconds': round(time.perf_counter() - started, 3)}), flush=True)
    result = fuse_home(private, target, config, names, revisions)
    return dict(result, code=code)


def refuse(private, code, config, names):
    """Rebuild prelabels from the teacher files already on disk, for example after dropping a noisy teacher."""
    value = meta(private, code)
    if value['role'] != 'train':
        raise ValueError('TeachersRequireTrainingRole')
    target = assert_mutable(private, code)
    if not names or len(names) != len(set(names)) or not set(names) <= {'dino', 'owl', 'florence'}:
        raise ValueError('InvalidTeachers')
    if any(private.read_json(target / f'teacher-{name}.json') is None for name in names):
        raise ValueError('TeacherFilesRequired')
    revisions = json.loads((model_root() / 'model-revisions.json').read_text())
    from .fuse_teachers import fuse_home
    return dict(fuse_home(private, target, config, names, revisions), code=code)
