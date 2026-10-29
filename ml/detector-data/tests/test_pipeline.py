"""Synthetic lavfi videos and mocked models; weights are never fetched by tests."""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import types
import unittest
from unittest.mock import patch

from support import init, queue, synthetic_root

from renoda_data import data
from renoda_data.cli import main
from renoda_data.config import load_config
from renoda_data.fuse_teachers import fuse, fuse_home
from renoda_data.pipeline import choose_device, extract, prelabel

VISION_AVAILABLE = all(importlib.util.find_spec(name) for name in ('av', 'cv2', 'numpy', 'PIL'))


class FusionTests(unittest.TestCase):
    def test_device_priority_cuda_mps_cpu(self):
        for cuda, mps, expected in ((True, True, 'cuda'), (False, True, 'mps'), (False, False, 'cpu')):
            torch = types.SimpleNamespace(cuda=types.SimpleNamespace(is_available=lambda: cuda),
                backends=types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: mps)))
            self.assertEqual(choose_device(torch), expected)

    def test_selected_teachers_votes_duplicates_and_revisions(self):
        detections = [
            {'class': 'mirror', 'box': [1, 2, 50, 60], 'score': 0.9, 'teacher': 'dino'},
            {'class': 'mirror', 'box': [2, 3, 51, 61], 'score': 0.8, 'teacher': 'dino'},
            {'class': 'mirror', 'box': [3, 4, 52, 62], 'score': 0.8, 'teacher': 'owl'},
        ]
        result = fuse(detections, 0.5, ['dino', 'owl'])
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]['votes'], 2)
        self.assertEqual(result[0]['box'], [2.0, 3.0, 51.0, 61.0])
        self.assertFalse(result[0]['needs_review'])
        self.assertTrue(fuse(detections, 0.5, ['dino', 'owl', 'florence'])[0]['needs_review'])
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            for name in ('dino', 'owl'):
                private.write_json(store.root / f'teacher-{name}.json',
                    {'frames': {'f0': [d for d in detections if d['teacher'] == name]}})
            fuse_home(private, store.root, {'fusion_iou': 0.5}, ['dino', 'owl'],
                      {'dino': {'revision': 'abc'}, 'owl': {'revision': 'def'}})
            box = private.read_json(store.root / 'prelabels.json')['frames']['f0'][0]
            self.assertEqual(box['teacher_revisions'], {'dino': 'abc', 'owl': 'def'})

    def test_singleton_score_floor_keeps_agreed_boxes_and_drops_weak_single_teacher_boxes(self):
        detections = {
            'dino': [
                {'class': 'mirror', 'box': [1, 2, 50, 60], 'score': 0.9, 'teacher': 'dino'},
                {'class': 'sofa', 'box': [100, 100, 200, 200], 'score': 0.35, 'teacher': 'dino'},
                {'class': 'rug', 'box': [300, 300, 400, 400], 'score': 0.6, 'teacher': 'dino'},
            ],
            'owl': [{'class': 'mirror', 'box': [2, 3, 51, 61], 'score': 0.3, 'teacher': 'owl'}],
        }
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            for name, rows in detections.items():
                private.write_json(store.root / f'teacher-{name}.json', {'frames': {'f0': rows}})
            counts = fuse_home(private, store.root, {'fusion_iou': 0.5, 'singleton_min_score': 0.4},
                               ['dino', 'owl'], {'dino': {'revision': 'a'}, 'owl': {'revision': 'b'}})
            classes = {b['class'] for b in private.read_json(store.root / 'prelabels.json')['frames']['f0']}
            self.assertEqual(classes, {'mirror', 'rug'})
            self.assertEqual(counts['candidate_boxes'], 2)
            # Without a floor every cluster stays.
            counts = fuse_home(private, store.root, {'fusion_iou': 0.5}, ['dino', 'owl'],
                               {'dino': {'revision': 'a'}, 'owl': {'revision': 'b'}})
            self.assertEqual(counts['candidate_boxes'], 3)

    def test_prelabel_training_only_offline_mock(self):
        with synthetic_root() as private:
            store = queue(private, teacher=False)
            # Remove labels created by queue so the training prelabel command is permitted.
            private.path(store.root / 'labels.json').unlink()
            models = private.mkdir('synthetic-public-models')
            (models / 'model-revisions.json').write_text(json.dumps({'dino': {'revision': 'abc'}}))

            def run(private, root, name, config, model_dir):
                private.write_json(root / f'teacher-{name}.json', {'frames': {'f0': []}})

            fake = types.ModuleType('renoda_data.teachers')
            fake.run_teacher = run
            with patch.dict(sys.modules, {'renoda_data.teachers': fake}), patch(
                'renoda_data.pipeline.model_root', return_value=models
            ):
                self.assertEqual(prelabel(private, 'E01', {'fusion_iou': 0.5}, ['dino'])['keyframes'], 1)
                with self.assertRaises(ValueError):
                    prelabel(private, 'E01', {}, ['unknown'])

    def test_extraction_orchestration_cleanup_with_synthetic_decoder(self):
        with synthetic_root() as private:
            init(private)
            for i in range(3):
                video = private.path('inbox', f'generated-{i}.mov')
                video.write_bytes(f'synthetic-video-{i}'.encode())
                data.ingest(private, 'E01', [video])
            module = types.ModuleType('renoda_data.extract_frames')
            def decode(private, root, video, config, prefix, dropped, video_sha256, scratch):
                frames = []
                for i in range(config['target_keyframes']):
                    frame = {'id': f'{prefix}-f{i}', 'file': f'{prefix}-{i}.jpg'}
                    private.path(root / 'frames' / frame['file']).write_bytes(b'synthetic-placeholder')
                    frames.append(frame)
                return {'metadata': {}, 'frames': frames, 'keyframes': [f['id'] for f in frames]}
            module.extract_video = decode
            root = data.home(private, 'E01')
            with patch.dict(sys.modules, {'renoda_data.extract_frames': module}):
                self.assertEqual(extract(private, 'E01', {}, 5)['keyframes'], 5)
                self.assertEqual(len(list((root / 'frames').iterdir())), 5)
                self.assertEqual(len(private.read_json(root / 'frames.json')['frames']), 5)
                module.extract_video = lambda *args: (_ for _ in ()).throw(ValueError('SyntheticFailure'))
                with self.assertRaises(ValueError):
                    extract(private, 'E01', {}, 5)
            self.assertFalse((root / 'frames.json').exists())
            self.assertEqual(list((root / 'frames').iterdir()), [])

    def test_models_fetch_records_revisions_without_private_root(self):
        with synthetic_root() as private:
            models = private.mkdir('mock-model-download')
            fake = types.ModuleType('huggingface_hub')
            fake.HfApi = lambda: types.SimpleNamespace(model_info=lambda repo: types.SimpleNamespace(sha='revision123'))
            calls = []
            fake.snapshot_download = lambda repo, **kwargs: calls.append((repo, kwargs))
            with patch.dict(sys.modules, {'huggingface_hub': fake}), patch(
                'renoda_data.models.model_root', return_value=models
            ), patch('renoda_data.cli.PrivateRoot', side_effect=AssertionError('PrivateRead')):
                self.assertEqual(main(['models', 'fetch']), 0)
                self.assertEqual(os.environ['HF_HUB_OFFLINE'], '0')
            records = json.loads((models / 'model-revisions.json').read_text())
            self.assertEqual(set(records), {'dino', 'owl', 'florence'})
            self.assertEqual(len(calls), 3)
            self.assertTrue(all(kwargs['revision'] == 'revision123' for _, kwargs in calls))

    def test_disguised_playlist_refused_with_no_sockets(self):
        with synthetic_root() as private:
            init(private)
            video = private.path('inbox', 'playlist.mov')
            video.write_text('#EXTM3U\n#EXTINF:2,\nhttp://127.0.0.1:9/private.ts\n')
            data.ingest(private, 'E01', [video])
            class NoSocket(__import__('socket').socket):
                def __init__(self, *args, **kwargs):
                    raise AssertionError('SocketAttempt')
            # The local demuxer/whitelist rejects the text before any FFmpeg protocol can open it.
            import av

            from renoda_data.extract_frames import extract_video
            with patch('socket.socket', NoSocket), self.assertRaises(av.error.InvalidDataError):
                extract_video(private, data.home(private, 'E01'),
                    private.path('homes', 'E01', 'videos', 'playlist.mov'), load_config(private),
                    'v000', [], data.meta(private, 'E01')['videos'][0]['sha256'],
                    private.mkdir('.tmp', 'extract-E01'))


@unittest.skipUnless(VISION_AVAILABLE and shutil.which('ffmpeg'), 'PyAV/OpenCV/Pillow/NumPy and ffmpeg required')
class ExtractionTests(unittest.TestCase):
    def test_lavfi_video_keyframes_only_and_label_refusal(self):
        with synthetic_root() as private:
            init(private)
            private.startup()
            video = private.path('inbox', 'synthetic.mov')
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                'testsrc=size=320x240:rate=12:duration=8', '-vf',
                'drawbox=x=20:y=30:w=60:h=80:color=red:t=3', '-c:v', 'mpeg4',
                '-y', str(video)], check=True, capture_output=True)
            data.ingest(private, 'E01', [video])
            config = load_config(private)
            config['near_duplicate_mae_threshold'] = 0
            self.assertEqual(extract(private, 'E01', config, 6)['keyframes'], 6)
            root = data.home(private, 'E01')
            manifest = private.read_json(root / 'frames.json')
            self.assertEqual(len(list(private.path(root / 'frames').glob('*.jpg'))), 6)
            self.assertEqual(set(manifest['keyframes']), {f['id'] for f in manifest['frames']})
            self.assertIn('HDR/HLG', manifest['metadata']['videos'][0]['hdr_note'])
            from renoda_data.review_server import Store
            store = Store(root, private, config['classes'])
            dropped = manifest['keyframes'][0]
            store.drop(dropped, 'person')
            disk = private.read_json(root / 'frames.json')
            self.assertNotIn(dropped, disk['keyframes'])
            with self.assertRaisesRegex(ValueError, '^LabelsExist$'):
                extract(private, 'E01', config, 6)
            # Even if labels are absent, the durable dropped id cannot be regenerated.
            private.path(root / 'labels.json').unlink()
            extract(private, 'E01', config, 5)
            after = private.read_json(root / 'frames.json')
            self.assertNotIn(dropped, after['keyframes'])
            tombstone = private.read_json(root / 'dropped.json')[0]
            stride = after['metadata']['videos'][0]['sample_stride_s']
            self.assertTrue(all(abs(f['time_s'] - tombstone['time_s']) > stride for f in after['frames']))
            self.assertTrue(all(f['id'] == f"v000-t{round(f['time_s'] * 1000):012d}" for f in after['frames']))

    def test_rotation_and_blur_duplicate_filters(self):
        import numpy as np

        from renoda_data.extract_frames import rotate
        sample = np.arange(18).reshape(2, 3, 3)
        self.assertTrue(np.array_equal(rotate(sample, 90), np.rot90(sample)))
        with self.assertRaises(ValueError):
            rotate(sample, 45)
        with synthetic_root() as private:
            init(private)
            private.startup()
            video = private.path('inbox', 'static.mov')
            subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                'testsrc=size=320x240:rate=1:duration=1', '-vf', 'loop=loop=30:size=1:start=0',
                '-t', '5', '-c:v', 'mpeg4', '-y', str(video)], check=True, capture_output=True)
            data.ingest(private, 'E01', [video])
            config = load_config(private)
            # A static synthetic test pattern must be deduplicated below this quota.
            with self.assertRaises(ValueError):
                extract(private, 'E01', config, 3)
            config['blur_laplacian_threshold'] = 1e12
            with self.assertRaises(ValueError):
                extract(private, 'E01', config, 1)
