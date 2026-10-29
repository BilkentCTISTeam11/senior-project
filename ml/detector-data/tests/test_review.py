"""HTTP/schema/backup tests with synthetic metadata and a generated placeholder only.

Adapted from the spike HTTP test; no spike data paths or real images.
"""

import copy
import json
import threading
import unittest
import urllib.error
import urllib.request

from support import CLASSES, queue, synthetic_root

from renoda_data.review_server import LoopbackServer, Store, make_handler


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.context = synthetic_root()
        self.private = self.context.__enter__()
        self.store = queue(self.private, frames=2)
        self.server = LoopbackServer(('127.0.0.1', 0), make_handler(self.store, b'<html>synthetic</html>', 0))
        self.port = self.server.server_port
        self.server.RequestHandlerClass = make_handler(self.store, b'<html>synthetic</html>', self.port)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f'http://127.0.0.1:{self.port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.context.__exit__(None, None, None)

    def request(self, path, expected=200, data=None, headers=None):
        values = {'Cookie': f'renoda_review={self.store.token}'}
        if data is not None:
            values.update({'Content-Type': 'application/json', 'X-Review-Token': self.store.token,
                      'Origin': self.base})
        values.update(headers or {})
        req = urllib.request.Request(self.base + path,
            data=json.dumps(data).encode() if data is not None else None, headers=values)
        try:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            response = urllib.request.build_opener(NoRedirect()).open(req)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            self.assertEqual(response.status, expected)
            return response.read(), response.headers

    def save(self, labels, expected=200, revision=None):
        body, _ = self.request('/api/labels', expected,
            {'revision': self.store.revision if revision is None else revision, 'labels': labels})
        return json.loads(body) if body else None

    def test_host_origin_token_allowlist_headers_and_backups(self):
        _, headers = self.request('/')
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertIn("default-src 'none'", headers['Content-Security-Policy'])
        self.assertIn("frame-ancestors 'none'", headers['Content-Security-Policy'])
        self.request('/frames/synthetic-0.jpg')
        for path in ('/frames/../meta.json', '/meta.json', '/frames/', '/.review-token'):
            self.request(path, 404)
        self.request('/api/state', 403, headers={'Host': 'example.test'})
        labels = copy.deepcopy(self.store.labels)
        payload = {'revision': 0, 'labels': labels}
        self.request('/api/labels', 403, payload, {'X-Review-Token': 'wrong'})
        self.request('/api/labels', 403, payload, {'Origin': 'http://example.test'})
        self.save(labels)
        self.assertEqual(len(list(self.store.backups.glob('*.json'))), 2)
        self.save(labels, 409, revision=0)
        link = self.private.path(self.store.root / 'frames' / 'synthetic-0.jpg')
        link.unlink()
        link.symlink_to(self.store.root / 'meta.json')
        self.request('/frames/synthetic-0.jpg', 404)

    def test_server_provenance_edit_class_new_box_and_spoof(self):
        labels = copy.deepcopy(self.store.labels)
        box = labels['frames']['f0']['boxes'][0]
        box['box'][0] = 3
        self.save(labels)
        saved = self.store.labels['frames']['f0']['boxes'][0]
        self.assertEqual(saved['origin'], 'teacher-corrected')
        self.assertEqual(saved['provenance'][0]['prev_box'], [1, 2, 50, 60])
        self.assertEqual(saved['provenance'][0]['from_origin'], 'teacher')
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['boxes'][0]['class'] = 'refrigerator'
        self.save(labels)
        self.assertEqual(len(self.store.labels['frames']['f0']['boxes'][0]['provenance']), 2)
        for field, forged in (('origin', 'owner'), ('provenance', [])):
            labels = copy.deepcopy(self.store.labels)
            labels['frames']['f0']['boxes'][0][field] = forged
            self.save(labels, 400)
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['boxes'].append({'id': 'new-owner', 'class': 'mirror',
            'box': [2, 3, 30, 40], 'instance_id': None, 'ignore': False, 'accepted': False})
        self.save(labels)
        saved = self.store.labels['frames']['f0']['boxes'][1]
        self.assertEqual(saved['origin'], 'owner')
        self.assertEqual(saved['provenance'], [])
        # Deleted ids cannot be recreated as owner boxes to discard teacher provenance.
        historical = copy.deepcopy(self.store.labels['frames']['f0']['boxes'][0])
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['boxes'].pop(0)
        self.save(labels)
        labels = copy.deepcopy(self.store.labels)
        historical['origin'] = 'owner'
        historical['provenance'] = []
        labels['frames']['f0']['boxes'].append(historical)
        self.save(labels, 400)

    def test_exhaustive_reset_frozen_classes_and_ignore_regions(self):
        labels = copy.deepcopy(self.store.labels)
        labels['objects'] = [{'id': 'mirror_1', 'class': 'mirror'}]
        for frame in labels['frames'].values():
            frame['boxes'][0]['accepted'] = True
            frame['boxes'][0]['instance_id'] = 'mirror_1'
            frame['reviewed'] = True
        self.save(labels)
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['exhaustive'] = True
        self.save(labels)
        self.assertEqual(self.store.labels['frames']['f0']['exhaustive_classes'], CLASSES)
        self.store.classes = CLASSES + ['radiator']
        self.save(copy.deepcopy(self.store.labels))
        self.assertEqual(self.store.labels['frames']['f0']['exhaustive_classes'], CLASSES)
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['ignore_regions'] = [[1, 1, 20, 20]]
        self.save(labels)
        self.assertFalse(self.store.labels['frames']['f0']['exhaustive'])
        self.assertEqual(self.store.labels['frames']['f0']['exhaustive_classes'], [])
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['exhaustive'] = True
        labels['frames']['f0']['reviewed'] = False
        self.save(labels, 400)
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['ignore_regions'] = [[-1, 1, 20, 20]]
        self.save(labels, 400)

    def test_renaming_an_object_id_keeps_frames_fully_labelled(self):
        labels = copy.deepcopy(self.store.labels)
        labels['objects'] = [{'id': 'mirror_1', 'class': 'mirror'}]
        for frame in labels['frames'].values():
            frame['boxes'][0]['accepted'] = True
            frame['boxes'][0]['instance_id'] = 'mirror_1'
            frame['reviewed'] = True
        self.save(labels)
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['exhaustive'] = True
        self.save(labels)
        labels = copy.deepcopy(self.store.labels)
        labels['objects'][0]['id'] = 'hall_mirror'
        for frame in labels['frames'].values():
            frame['boxes'][0]['instance_id'] = 'hall_mirror'
        self.save(labels)
        saved = self.store.labels['frames']['f0']
        self.assertEqual(saved['boxes'][0]['instance_id'], 'hall_mirror')
        self.assertTrue(saved['exhaustive'])
        self.assertTrue(saved['reviewed'])
        # A real box edit still clears it.
        labels = copy.deepcopy(self.store.labels)
        labels['frames']['f0']['boxes'][0]['box'] = [3, 3, 31, 41]
        self.save(labels)
        self.assertFalse(self.store.labels['frames']['f0']['exhaustive'])

    def test_label_backups_are_capped_and_keep_the_newest(self):
        for _ in range(75):
            self.store.write(copy.deepcopy(self.store.labels), self.store.revision + 1)
        names = sorted(p.name for p in self.store.backups.glob('labels-*.json'))
        self.assertEqual(len(names), 60)
        self.assertTrue(names[-1].endswith(f'-r{self.store.revision}.json'))

    def test_drop_updates_live_allowlist_labels_manifest_and_tombstone(self):
        self.request('/api/drop', data={'revision': 0, 'frame_id': 'f0', 'reason': 'person'})
        self.assertFalse(self.private.path(self.store.root / 'frames' / 'synthetic-0.jpg').exists())
        self.assertNotIn('f0', self.store.labels['frames'])
        self.assertNotIn('f0', self.store.manifest['keyframes'])
        disk = self.private.read_json(self.store.root / 'frames.json')
        self.assertNotIn('f0', disk['keyframes'])
        self.assertNotIn('f0', {f['id'] for f in disk['frames']})
        for backup in self.store.backups.glob('labels-*.json'):
            record = self.private.read_json(backup)
            self.assertNotIn('f0', record['labels']['frames'])
            self.assertFalse(any(entry['frame'] == 'f0' for entry in record.get('box_history', {}).values()))
        self.assertFalse(any(entry['frame'] == 'f0' for entry in self.private.read_json(self.store.path)['box_history'].values()))
        self.assertNotIn('synthetic-0.jpg', self.store.allowlist)
        self.assertNotIn('f0', self.private.read_json(self.store.root / 'prelabels.json')['frames'])
        self.assertEqual(self.private.read_json(self.store.root / 'dropped.json'),
                         [{'frame_id': 'f0', 'reason': 'person', 'video_sha256': 'synthetic-sha', 'time_s': 0.0}])
        self.request('/frames/synthetic-0.jpg', 404)
        self.request('/api/drop', 400, {'revision': 1, 'frame_id': 'f0', 'reason': 'person'})
        invalid = copy.deepcopy(self.store.labels)
        invalid['frames']['f0'] = {'reviewed': False, 'boxes': []}
        self.save(invalid, 400)
        restarted = Store(self.store.root, self.private, CLASSES)
        self.assertNotIn('f0', restarted.labels['frames'])
        self.assertNotEqual(restarted.token, self.store.token)
        self.request('/api/drop', data={'revision': 1, 'frame_id': 'f1', 'reason': 'private-item'})
        self.assertEqual(self.store.labels['frames'], {})

    def test_drop_interruption_recovery(self):
        self.private.write_json(self.store.root / 'dropped.json',
                                [{'frame_id': 'f0', 'reason': 'private-item'}])
        restarted = Store(self.store.root, self.private, CLASSES)
        self.assertNotIn('f0', restarted.labels['frames'])
        self.assertNotIn('f0', restarted.manifest['keyframes'])
        self.assertFalse(self.private.path(self.store.root / 'frames' / 'synthetic-0.jpg').exists())

    def test_authenticated_bootstrap_cookie_and_fetch_site(self):
        for path in ('/', '/api/state', '/frames/synthetic-0.jpg'):
            self.request(path, 403, headers={'Cookie': ''})
            self.request(path, 403, headers={'Sec-Fetch-Site': 'cross-site'})
            self.request(path, 403, headers={'Sec-Fetch-Site': 'same-site'})
        self.request('/?t=wrong', 403, headers={'Cookie': ''})
        self.request('/?t=%C3%A9', 403, headers={'Cookie': ''})
        _, headers = self.request('/?t=' + self.store.token, 303, headers={'Cookie': '', 'Sec-Fetch-Site': 'none'})
        self.assertEqual(headers['Location'], '/')
        self.assertIn('HttpOnly', headers['Set-Cookie'])
        self.assertIn('SameSite=Strict', headers['Set-Cookie'])
        self.assertIn('Path=/', headers['Set-Cookie'])
        self.assertEqual(headers['Cross-Origin-Resource-Policy'], 'same-origin')
        cookie = headers['Set-Cookie'].split(';')[0]
        self.request('/', headers={'Cookie': cookie, 'Sec-Fetch-Site': 'same-origin'})
        self.request('/api/state', headers={'Cookie': cookie, 'Host': f'localhost:{self.port}'})
        self.request('/api/labels', 403, {'revision': 0, 'labels': self.store.labels}, {'Cookie': ''})
        self.request('/api/labels', data={'revision': 0, 'labels': self.store.labels},
                     headers={'Cookie': cookie, 'Host': f'localhost:{self.port}', 'Origin': f'http://localhost:{self.port}'})
