"""Loopback-only owner review. Serves allowlisted frames and label endpoints, no directory listing."""
import copy
import json
import math
import os
import re
import secrets
import signal
import threading
from datetime import datetime, timezone
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import parse_qs, unquote, urlsplit

BACKUP_KEEP = 60


class Store:
    def __init__(self, root, private, classes):
        self.guard = private
        self.root = private.path(root)
        self.backups = private.mkdir(self.root / 'backups')
        self.path = private.path(self.root / 'labels.json')
        self.manifest = private.read_json(self.root / 'frames.json')
        self.classes = classes
        self.frame_meta = {f['id']: f for f in self.manifest['frames']}
        self.allowlist = {f['file'] for f in self.manifest['frames']}
        self.token = secrets.token_urlsafe(32)
        token_path = private.path(self.root / '.review-token')
        private.write_text(token_path, self.token)
        self.migration = None
        self.history = {}
        self.lock = threading.Lock()
        # A tombstone is durable before the pixel deletion. Recover interrupted drops first.
        drops = private.read_json(self.root / 'dropped.json', default=[])
        for row in drops:
            self._remove_frame(row['frame_id'])
        if not self.path.exists():
            role = private.read_json(self.root / 'meta.json')['role']
            prelabels = (private.read_json(self.root / 'prelabels.json', default={'frames': {}})['frames']
                         if role == 'train' else {})
            initial = {'schema_version': 1, 'inventory_done': False, 'finished': False,
                       'objects': [], 'timing': {'inventory_seconds': 0, 'labelling_seconds': 0}, 'frames': {}}
            for key in self.manifest['keyframes']:
                initial['frames'][key] = {'reviewed': False, 'exhaustive': False,
                    'exhaustive_classes': [], 'ignore_regions': [], 'boxes': [
                    dict(b, id=f'{key}-b{i:04d}', instance_id=None, ignore=False,
                         accepted=False, origin='teacher', provenance=[])
                    for i, b in enumerate(prelabels.get(key, []))]}
            self.write(initial, 0)
        record = private.read_json(self.path)
        self.history = record.get('box_history', {})
        self.revision, self.labels = record['revision'], record['labels']
        for row in drops:
            self.labels['frames'].pop(row['frame_id'], None)
            self.history = {identifier: entry for identifier, entry in self.history.items()
                            if entry['frame'] != row['frame_id']}
        self.validate(self.labels)
        if drops:
            self.write(self.labels, self.revision + 1)

    def bounds(self, key, bounds):
        if len(bounds) != 4 or any(type(v) not in (int, float) or not math.isfinite(v) for v in bounds):
            raise ValueError('InvalidBounds')
        width, height = self.frame_meta[key]['width'], self.frame_meta[key]['height']
        if not (0 <= bounds[0] < bounds[2] <= width and 0 <= bounds[1] < bounds[3] <= height):
            raise ValueError('InvalidBounds')

    def compute(self, labels):
        result = self.reconcile_legacy_tab(labels)
        for key, frame in result['frames'].items():
            previous = self.labels['frames'][key]
            previous_boxes = {b['id']: b for b in previous['boxes'] + previous.get('pending_boxes', [])}
            # Renaming an object ID changes no box, class or geometry, so it keeps the frame fully labelled.
            changed = any(self._without_identity(frame.get(field, [])) != self._without_identity(previous.get(field, []))
                          for field in ('boxes', 'ignore_regions', 'pending_boxes'))
            for box in frame['boxes'] + frame.get('pending_boxes', []):
                old = previous_boxes.get(box['id'])
                historical = self.history.get(box['id'])
                if historical and historical['frame'] != key:
                    raise ValueError('MovedBoxId')
                old = old or (historical or {}).get('box')
                if old:
                    if box.get('origin') != old['origin'] or box.get('provenance') != old['provenance']:
                        raise ValueError('ClientProvenance')
                    for field in ('teachers', 'teacher_revisions'):
                        if box.get(field) != old.get(field):
                            raise ValueError('ClientTeacherMetadata')
                    edited = box['box'] != old['box'] or box['class'] != old['class']
                    if edited:
                        box['provenance'].append({'at': datetime.now(timezone.utc).isoformat(),
                            'from_origin': old['origin'], 'action': 'edit',
                            'prev_box': old['box'], 'prev_class': old['class']})
                        if old['origin'] in ('teacher', 'teacher-corrected'):
                            box['origin'] = 'teacher-corrected'
                else:
                    if box.get('origin', 'owner') != 'owner' or box.get('provenance', []):
                        raise ValueError('ClientProvenance')
                    if 'teachers' in box or 'teacher_revisions' in box:
                        raise ValueError('ClientTeacherMetadata')
                    box['origin'], box['provenance'] = 'owner', []
            if changed:
                frame['exhaustive'] = False
                frame['exhaustive_classes'] = []
                result['finished'] = False
            elif frame['exhaustive']:
                if not frame['reviewed']:
                    raise ValueError('ExhaustiveRequiresReview')
                frame['exhaustive_classes'] = (previous['exhaustive_classes']
                    if previous['exhaustive'] else self.certified_classes(previous))
            else:
                frame['exhaustive_classes'] = []
        self.validate(result)
        return result

    def certified_classes(self, previous):
        """Names a fresh certification stamps on a frame.

        Classes of a pure-append era after era7 are stamped only when the frame records that era's
        class additions (add-pending tag, e.g. 'era8'), so re-certifying an untouched frame never turns
        classes nobody looked for into negatives. Homes created in that era get the full scope from the
        export era rules instead.
        """
        from . import export
        names = list(self.classes)
        applied = previous.get('applied_class_additions', [])
        for index in range(export.ERA7_INDEX + 1, len(export.CLASS_ERAS)):
            era = export.CLASS_ERAS[index]
            if len(self.classes) >= era['class_count'] and f'era{index + 2}' not in applied:
                withheld = set(self.classes[era['prior_count']:era['class_count']])
                names = [c for c in names if c not in withheld]
        return names

    def _remove_frame(self, key):
        found = self.frame_meta.get(key)
        if found:
            self.guard.path(self.root / 'frames' / found['file']).unlink(missing_ok=True)
        self.manifest['frames'][:] = [f for f in self.manifest['frames'] if f['id'] != key]
        self.manifest['keyframes'][:] = [k for k in self.manifest['keyframes'] if k != key]
        self.frame_meta.pop(key, None)
        # Update the spike's allowlist and schema keys in place, including during this run.
        self.allowlist.clear()
        self.allowlist.update(f['file'] for f in self.manifest['frames'])
        self.guard.write_json(self.root / 'frames.json', self.manifest)
        self.history = {identifier: entry for identifier, entry in self.history.items()
                        if entry['frame'] != key}
        for backup in self.backups.glob('labels-*.json'):
            record = self.guard.read_json(backup)
            record['labels']['frames'].pop(key, None)
            record['box_history'] = {identifier: entry for identifier, entry in record.get('box_history', {}).items()
                                     if entry['frame'] != key}
            self.guard.write_json(backup, record)
        for path in [self.root / 'prelabels.json', *self.root.glob('teacher-*.json')]:
            value = self.guard.read_json(path)
            if value:
                value['frames'].pop(key, None)
                self.guard.write_json(path, value)

    def drop(self, key, reason):
        if key not in self.frame_meta or reason not in ('person', 'private-item'):
            raise ValueError('InvalidDrop')
        rows = self.guard.read_json(self.root / 'dropped.json', default=[])
        frame = self.frame_meta[key]
        video_sha256 = frame.get('video_sha256')
        if video_sha256 is None:
            match = re.match(r'v(\d+)-', key)
            videos = self.guard.read_json(self.root / 'meta.json')['videos']
            video_sha256 = videos[int(match[1])]['sha256'] if match else None
        if video_sha256 is None:
            raise ValueError('MissingFrameVideo')
        rows.append({'frame_id': key, 'reason': reason, 'video_sha256': video_sha256,
                     'time_s': frame['time_s']})
        self.guard.write_json(self.root / 'dropped.json', rows)
        self._remove_frame(key)
        labels = copy.deepcopy(self.labels)
        labels['frames'].pop(key)
        self.history = {identifier: entry for identifier, entry in self.history.items()
                        if entry['frame'] != key}
        labels['finished'] = False
        self.write(labels, self.revision + 1)

    @staticmethod
    def _without_identity(items):
        return [{k: v for k, v in item.items() if k != 'instance_id'} if isinstance(item, dict) else item
                for item in items]

    def validate(self, labels):
        if labels.get('schema_version') != 1 or set(labels['frames']) != set(self.manifest['keyframes']):
            raise ValueError('InvalidSchema')
        for field in ('inventory_done', 'finished'):
            if type(labels[field]) is not bool:
                raise ValueError('InvalidState')
        objects = {}
        for item in labels['objects']:
            if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,79}', item['id']) or item['id'] in objects or item['class'] not in self.classes:
                raise ValueError('InvalidObject')
            objects[item['id']] = item['class']
        for value in labels['timing'].values():
            if not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                raise ValueError('InvalidTiming')
        all_identifiers = set()
        for key, frame in labels['frames'].items():
            if type(frame['reviewed']) is not bool:
                raise ValueError('InvalidReviewFlag')
            if type(frame.get('exhaustive')) is not bool or (frame['exhaustive'] and not frame['reviewed']):
                raise ValueError('InvalidExhaustive')
            if not isinstance(frame['exhaustive_classes'], list) or any(not isinstance(c, str) for c in frame['exhaustive_classes']):
                raise ValueError('InvalidFrozenClasses')
            if not isinstance(frame['ignore_regions'], list):
                raise ValueError('InvalidIgnoreRegions')
            for region in frame['ignore_regions']:
                self.bounds(key, region)
            pending_ids = {b['id'] for b in frame.get('pending_boxes', [])}
            if any(c not in self.classes for c in frame.get('pending_classes', [])):
                raise ValueError('InvalidPendingClass')
            for box in frame['boxes'] + frame.get('pending_boxes', []):
                if (not isinstance(box['id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,160}', box['id'])
                        or box['id'] in all_identifiers or box['class'] not in self.classes):
                    raise ValueError('InvalidBox')
                all_identifiers.add(box['id'])
                if box['origin'] not in ('teacher', 'teacher-corrected', 'owner') or not isinstance(box['provenance'], list):
                    raise ValueError('InvalidProvenance')
                if type(box['ignore']) is not bool or type(box['accepted']) is not bool:
                    raise ValueError('InvalidBoxFlags')
                self.bounds(key, box['box'])
                identity = box['instance_id']
                if identity is not None and objects.get(identity) != box['class']:
                    raise ValueError('InvalidIdentity')
                if box['accepted'] and not box['ignore'] and identity is None:
                    raise ValueError('MissingIdentity')
                if frame['reviewed'] and box['id'] not in pending_ids and not box['accepted']:
                    raise ValueError('UnacceptedBox')
        if labels['finished'] and (not labels['inventory_done'] or not all(f['reviewed'] for f in labels['frames'].values())):
            raise ValueError('IncompleteReview')

    def write(self, labels, revision):
        # labels.json is directly usable; revision wrapper keeps saves safe across tabs.
        record = {'revision': revision, 'saved_at': datetime.now(timezone.utc).isoformat(), 'labels': labels}
        if self.migration:
            record['migration'] = self.migration
        for key, frame in labels['frames'].items():
            for box in frame['boxes'] + frame.get('pending_boxes', []):
                self.history[box['id']] = {'frame': key, 'box': copy.deepcopy(box)}
        record['box_history'] = self.history
        self.guard.write_json(self.path, record)
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        backup = self.guard.path(self.backups / f'labels-{stamp}-r{revision}.json')
        self.guard.write_json(backup, record)
        # Every save writes a full copy; without a cap, start-up and drops slow down as they pile up.
        for stale in sorted(self.backups.glob('labels-*.json'))[:-BACKUP_KEEP]:
            stale.unlink(missing_ok=True)
        self.labels, self.revision = labels, revision

    def reconcile_legacy_tab(self, labels):
        # A pre-migration tab has no new-class fields. Preserve those fields on its saves.
        result = copy.deepcopy(labels)
        if 'taxonomy_version' in self.labels:
            result.setdefault('taxonomy_version', self.labels['taxonomy_version'])
        for key, frame in result['frames'].items():
            current = self.labels['frames'][key]
            for field in ('pending_boxes', 'pending_classes', 'new_classes_started', 'applied_class_additions'):
                if field in current:
                    frame.setdefault(field, copy.deepcopy(current[field]))
        return result


def make_handler(store, page, port):
    hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            # No request paths, label content or pixels in logs.
            pass

        def respond(self, status, body=b'', content_type='application/json', headers=None):
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Referrer-Policy', 'no-referrer')
            self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
            self.end_headers()
            self.wfile.write(body)

        def authorized_host(self):
            return self.client_address[0] == '127.0.0.1' and self.headers.get('Host') in hosts

        def authorized_cookie(self):
            try:
                cookies = SimpleCookie(self.headers.get('Cookie', ''))
                cookie = cookies.get('renoda_review')
                return cookie is not None and secrets.compare_digest(cookie.value, store.token)
            except (CookieError, ValueError, TypeError):
                return False

        def do_GET(self):
            if not self.authorized_host() or self.headers.get('Sec-Fetch-Site') not in (None, 'same-origin', 'none'):
                return self.respond(403)
            url = urlsplit(self.path)
            path = unquote(url.path)
            tokens = parse_qs(url.query).get('t')
            if path == '/' and tokens is not None:
                if len(tokens) != 1 or not tokens[0].isascii() or not secrets.compare_digest(tokens[0], store.token):
                    return self.respond(403)
                return self.respond(303, headers={'Location': '/', 'Set-Cookie':
                    f'renoda_review={store.token}; HttpOnly; SameSite=Strict; Path=/'})
            if not self.authorized_cookie():
                return self.respond(403)
            if path == '/':
                return self.respond(200, page, 'text/html; charset=utf-8')
            if path == '/api/state':
                with store.lock:
                    body = json.dumps({'manifest': store.manifest, 'classes': store.classes,
                                       'labels': store.labels, 'revision': store.revision, 'token': store.token}).encode()
                return self.respond(200, body)
            if path.startswith('/frames/'):
                with store.lock:
                    if path[8:] not in store.allowlist:
                        return self.respond(404)
                    try:
                        target = store.guard.path(store.root / 'frames' / path[8:])
                        if not target.is_file() or target.parent != store.guard.path(store.root / 'frames'):
                            return self.respond(404)
                        # Bytes go only to the owner's local browser. Never log them.
                        body = target.read_bytes()
                    except (ValueError, OSError):
                        return self.respond(404)
                return self.respond(200, body, 'image/jpeg')
            return self.respond(404)

        def do_POST(self):
            endpoint = urlsplit(self.path).path
            if not self.authorized_host() or not self.authorized_cookie() or endpoint not in ('/api/labels', '/api/drop'):
                return self.respond(403)
            if self.headers.get('Origin') != 'http://' + self.headers.get('Host', '') or not secrets.compare_digest(self.headers.get('X-Review-Token', ''), store.token):
                return self.respond(403)
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 8_000_000 or self.headers.get('Content-Type') != 'application/json':
                    return self.respond(400)
                payload = json.loads(self.rfile.read(length))
                with store.lock:
                    if payload['revision'] != store.revision:
                        return self.respond(409)
                    if endpoint == '/api/drop':
                        store.drop(payload['frame_id'], payload['reason'])
                    else:
                        labels = store.compute(payload['labels'])
                        store.write(labels, store.revision + 1)
                    body = json.dumps({'saved': True, 'revision': store.revision,
                                       'labels': store.labels, 'manifest': store.manifest}).encode()
                return self.respond(200, body)
            except Exception:
                return self.respond(400, b'{"saved":false,"error":"Invalid labels or save failed"}')

    return Handler



class LoopbackServer(ThreadingHTTPServer):
    def server_bind(self):
        if self.server_address[0] != '127.0.0.1':
            raise ValueError('LoopbackRequired')
        # HTTPServer normally performs a reverse DNS lookup; private commands never do.
        TCPServer.server_bind(self)
        self.server_name = '127.0.0.1'
        self.server_port = self.socket.getsockname()[1]

    def handle_error(self, request, client_address):
        # No request data or exception values in a server traceback.
        pass


def serve(private, root, classes, port=8765, store_cls=Store):
    from .privacy import clear_review_lock, pipeline_lock

    lock_path = private.path(root / '.review.lock')
    with pipeline_lock(private):
        try:
            with private.create_file(lock_path) as file:
                file.write(str(os.getpid()))
        except FileExistsError:
            clear_review_lock(private, root)
            with private.create_file(lock_path) as file:
                file.write(str(os.getpid()))
    server = None
    previous_handlers = {}

    def stop(signum, frame):
        raise KeyboardInterrupt

    try:
        for signum in (signal.SIGHUP, signal.SIGTERM):
            previous_handlers[signum] = signal.signal(signum, stop)
        store = store_cls(root, private, classes)
        page = Path(__file__).with_name('review.html').read_bytes()
        server = LoopbackServer(('127.0.0.1', port), make_handler(store, page, port))
        server.RequestHandlerClass = make_handler(store, page, server.server_port)
        print(json.dumps({'stage': 'review_ready',
                          'url': f'http://127.0.0.1:{server.server_port}/?t={store.token}',
                          'keyframes': len(store.manifest['keyframes'])}), flush=True)
        server.serve_forever()
    finally:
        if server:
            server.server_close()
        private.path(root / '.review-token').unlink(missing_ok=True)
        lock_path.unlink(missing_ok=True)
        for signum, handler in previous_handlers.items():
            signal.signal(signum, handler)
