#!/usr/bin/env python3
"""Serial M21–M60 preparation; run in the detector-data venv inside dedicated tmux.

Only aggregate progress/stage/type leaves this process. Private mapping, progress
and review logs remain under encrypted .tmp/batch-20261016. No model training.
"""

import argparse
import contextlib
import fcntl
import json
import math
import os
from pathlib import Path
import re
import secrets
import shlex
import socket
import stat
import subprocess
import sys
import time
import urllib.request


CODES = [f'M{i}' for i in range(21, 61)]
BATCH = 'batch-20261016'
LAUNCHER = Path('/home/ulas/renoda/tools/review-preserve-backups.py')
CWD = Path('/home/ulas/renoda/detector-data')


@contextlib.contextmanager
def quiet():
    """Suppress Python and native-library output, including probe error paths."""
    with open(os.devnull, 'w') as sink:
        copies = [os.dup(fd) for fd in (1, 2)]
        try:
            for fd in (1, 2):
                os.dup2(sink.fileno(), fd)
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                yield
        finally:
            for fd, copy in zip((1, 2), copies):
                os.dup2(copy, fd)
                os.close(copy)


def budget(duration, fps):
    if not all(math.isfinite(v) and v > 0 for v in (duration, fps)):
        raise ValueError('InvalidVideoMetadata')
    if duration <= 90:
        return 60
    if duration <= 180:
        return 90
    if duration <= 240:
        return 120
    return min(360, math.ceil(duration / 60) * 30)


def probe(path):
    with quiet():
        import av
        av.logging.set_level(av.logging.PANIC)
        with av.open(str(path), format='mov', options={'protocol_whitelist': 'file'}) as container:
            stream = container.streams.video[0]
            duration = float(stream.duration * stream.time_base) if stream.duration is not None else float(container.duration / av.time_base)
            fps = float(stream.average_rate)
            return duration, fps, budget(duration, fps)


def manifest_rows(value):
    rows = value if isinstance(value, list) else value['files']
    if not isinstance(rows, list) or [r['code'] for r in rows] != CODES:
        raise ValueError('ExactOrderedBatchRequired')
    clean = []
    for row in rows:
        name, size, digest = row['name'], row['size'], row['sha256']
        if not isinstance(name, str) or not name or name in ('.', '..') or any(c in name for c in ('/', '\\', '\0')) or Path(name).suffix.lower() != '.mov':
            raise ValueError('InvalidSourceName')
        if type(size) is not int or size <= 0 or not isinstance(digest, str) or not re.fullmatch('[0-9a-f]{64}', digest):
            raise ValueError('InvalidSourceMetadata')
        clean.append(dict(code=row['code'], name=name, size=size, sha256=digest))
    if len({r['name'] for r in clean}) != 40 or len({r['sha256'] for r in clean}) != 40:
        raise ValueError('DuplicateIncomingSource')
    return clean


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Reviews:
    def __init__(self, private, folder, launcher=LAUNCHER):
        self.private, self.folder, self.launcher = private, folder, launcher

    @staticmethod
    def session(code):
        return f'{BATCH}-{code}'

    @staticmethod
    def port(code):
        return 8780 + int(code[1:]) - 21

    def exists(self, code):
        result = subprocess.run(['tmux', 'has-session', '-t', '='+self.session(code)],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode not in (0, 1):
            raise RuntimeError('TmuxUnavailable')
        return result.returncode == 0

    def ready(self, code, ids):
        root = self.private.path('homes', code)
        token = self.private.path(root / '.review-token').read_text().strip()
        if not token or not re.fullmatch('[A-Za-z0-9_-]+', token):
            raise ValueError('InvalidReviewToken')
        request = urllib.request.Request(f'http://127.0.0.1:{self.port(code)}/api/state',
                                         headers={'Cookie': 'renoda_review='+token})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        with opener.open(request, timeout=2) as response:
            if response.status != 200:
                raise ValueError('ReviewUnavailable')
            body = json.load(response)
        if not secrets.compare_digest(body['token'], token) or type(body['revision']) is not int or body['revision'] < 0:
            raise ValueError('ReviewIdentityMismatch')
        if set(body['manifest']['keyframes']) != ids or set(body['labels']['frames']) != ids or {f['id'] for f in body['manifest']['frames']} != ids:
            raise ValueError('ReviewFramesMismatch')

    def preflight(self, code, claimed, ids):
        if self.exists(code):
            if not claimed or not ids:
                raise ValueError('UnownedSession')
            self.ready(code, ids)
            return
        with socket.socket() as check:
            check.bind(('127.0.0.1', self.port(code)))

    def start(self, code, ids):
        if not self.exists(code):
            self.preflight(code, False, ids)
            command = shlex.join([sys.executable, str(self.launcher), code, str(self.port(code))])
            log = self.private.path(self.folder / f'review-{code}.log')
            command = f'exec {command} >{shlex.quote(str(log))} 2>&1'
            subprocess.run(['tmux', 'new-session', '-d', '-s', self.session(code), '-c', str(CWD), command],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 45
        while True:
            try:
                self.ready(code, ids)
                return
            except Exception:
                if time.monotonic() >= deadline or not self.exists(code):
                    raise RuntimeError('ReviewNotReady') from None
                time.sleep(1)


class Batch:
    def __init__(self, private, api, config, launcher=LAUNCHER):
        self.p, self.api, self.config = private, api, config
        self.folder = private.mkdir('.tmp', BATCH)
        self.path = private.path(self.folder / 'progress.json')
        self.reviews = Reviews(private, self.folder, launcher)
        self.state = None

    def save(self):
        self.p.write_json(self.path, self.state)
        fd = os.open(self.folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def event(self, number, stage, error=None):
        value = dict(code=number, stage=stage, ready=sum(bool(r.get('ready')) for r in self.state['progress'].values()))
        if error is not None:
            value['error_type'] = type(error).__name__
        text = json.dumps(value, separators=(',', ':'))
        log = self.p.path(self.folder / 'events.jsonl')
        fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'a') as file:
            file.write(text+'\n')
            file.flush()
        print(text, flush=True)

    def stage(self, row, name):
        item = self.state['progress'][row['code']]
        item.update(stage=name, ready=False)
        item.pop('error_type', None)
        self.save()
        self.event(int(row['code'][1:]), name)

    def checked_file(self, path, row):
        path = self.p.path(path)
        s = path.stat()
        if not stat.S_ISREG(s.st_mode) or s.st_size != row['size'] or self.api.data.sha256(path) != row['sha256']:
            raise ValueError('SourceMismatch')
        return path

    def metadata(self, row, template):
        meta = self.p.read_json(self.p.path('homes', row['code'], 'meta.json'))
        if meta is None:
            return None
        if any(meta[k] != template[k] for k in ('site_id', 'kind', 'role', 'consent')) or meta['code'] != row['code']:
            raise ValueError('OwnedMetadataMismatch')
        expected = [{'file': row['name'], 'sha256': row['sha256']}]
        if meta['videos'] not in ([], expected):
            raise ValueError('OwnedVideoMismatch')
        return meta

    def preflight(self, rows):
        template = self.api.data.meta(self.p, 'M01')
        if template['code'] != 'M01' or template['kind'] != 'store' or template['role'] != 'train' or 'train' not in template['consent']['uses'] or not template['consent']['consent_ref'].strip():
            raise ValueError('StoreConsentRequired')
        prior = self.p.read_json(self.path)
        if prior is not None and (prior['version'] != 1 or prior['rows'] != rows or prior['template'] != {k: template[k] for k in ('site_id', 'kind', 'role', 'consent')} or set(prior['progress']) != set(CODES)):
            raise ValueError('BatchOwnershipMismatch')
        incoming = {r['sha256']: r['code'] for r in rows}
        for item in self.api.data.all_meta(self.p):
            for digest in self.api.data.hashes(item):
                if digest in incoming and (prior is None or incoming[digest] != item['code']):
                    raise ValueError('ExistingDuplicateHash')
        for item in self.p.rows('forgotten.jsonl'):
            if set(item.get('video_sha256', [])) & incoming.keys() or item['code'] in CODES:
                raise ValueError('ForgottenSource')
        for row in rows:
            root = self.p.path('homes', row['code'])
            if prior is None and root.exists():
                raise ValueError('UnownedCode')
            meta = self.metadata(row, template) if prior else None
            source = self.p.path('inbox', BATCH, row['name'])
            if meta and meta['videos']:
                self.checked_file(root / 'videos' / row['name'], row)
                if source.exists():
                    self.checked_file(source, row)
            else:
                self.checked_file(source, row)
                if (root / 'videos' / row['name']).exists():
                    raise ValueError('IncompleteIngestNeedsRecovery')
        self.state = prior or dict(version=1, rows=rows,
                                  template={k: template[k] for k in ('site_id', 'kind', 'role', 'consent')},
                                  progress={code: {'stage': 'owned', 'ready': False} for code in CODES})
        self.save()  # Durable source ownership before the first init.
        return template

    def frame_ids(self, code, requested):
        root = self.p.path('homes', code)
        manifest = self.p.read_json(root / 'frames.json')
        ids = manifest['keyframes']
        if len(ids) != requested or len(set(ids)) != requested or {f['id'] for f in manifest['frames']} != set(ids) or len(manifest['frames']) != requested:
            raise ValueError('FrameCountMismatch')
        for frame in manifest['frames']:
            path = self.p.path(root / 'frames' / frame['file'])
            if path.parent != self.p.path(root / 'frames') or not path.is_file():
                raise ValueError('MissingFrame')
        return set(ids)

    def outputs(self, code, requested):
        ids = self.frame_ids(code, requested)
        for file in ('teacher-dino.json', 'teacher-owl.json', 'prelabels.json'):
            value = self.p.read_json(self.p.path('homes', code, file))
            if not value or set(value['frames']) != ids or not all(isinstance(v, list) for v in value['frames'].values()):
                raise ValueError('PredictionFrameMismatch')
        return ids

    def prepare(self, row, template):
        code = row['code']
        item = self.state['progress'][code]
        with self.api.offline(), self.api.pipeline_lock(self.p):
            self.stage(row, 'init')
            meta = self.metadata(row, template)
            root = self.p.path('homes', code)
            if meta is None:
                if root.exists() and any(p.is_file() for p in root.rglob('*')):
                    raise ValueError('UnfinishedInitConflict')
                consent = template['consent']
                self.api.data.init(self.p, code, template['site_id'], 'store', 'train',
                                   ','.join(consent['uses']), consent['date'], consent['consent_ref'])
                meta = self.metadata(row, template)
            self.stage(row, 'ingest')
            if not meta['videos']:
                self.api.data.ingest(self.p, code, [self.checked_file(self.p.path('inbox', BATCH, row['name']), row)])
            video = self.checked_file(root / 'videos' / row['name'], row)
            self.stage(row, 'probe')
            duration, fps, requested = probe(video)
            if 'requested' in item and item['requested'] != requested:
                raise ValueError('ChangedSamplingBudget')
            item.update(duration_s=duration, fps=fps, requested=requested)
            self.save()
        with self.api.offline(), self.api.pipeline_lock(self.p):
            self.stage(row, 'extract')
            if not self.p.path(root / 'frames.json').exists():
                if self.p.path(root / 'labels.json').exists():
                    raise ValueError('LabelsExist')
                self.api.extract(self.p, code, self.config, requested)
            self.frame_ids(code, requested)
        with self.api.offline(), self.api.pipeline_lock(self.p):
            self.stage(row, 'prelabel')
            try:
                self.outputs(code, requested)
            except (ValueError, TypeError, KeyError):
                if self.p.path(root / 'labels.json').exists():
                    raise ValueError('LabelsExist') from None
                self.api.prelabel(self.p, code, self.config, ['dino', 'owl'])
            ids = self.outputs(code, requested)
        self.stage(row, 'launch')
        # Check again, then durably claim startup before spawning our new session.
        self.reviews.preflight(code, item.get('launch_claimed', False), ids)
        item['launch_claimed'] = True
        self.save()
        self.reviews.start(code, ids)  # Outside offline and pipeline lock: local HTTP.
        item.update(stage='ready', ready=True, frames=len(ids))
        self.save()
        self.event(int(code[1:]), 'ready')

    def run(self, manifest):
        rows = manifest_rows(self.p.read_json(self.p.path(manifest)))
        with self.api.pipeline_lock(self.p):
            with self.api.offline():
                template = self.preflight(rows)
            # Existing-session readiness needs loopback HTTP, outside offline().
            for row in rows:
                progress = self.state['progress'][row['code']]
                ids = self.frame_ids(row['code'], progress['requested']) if progress.get('launch_claimed') else set()
                self.reviews.preflight(row['code'], progress.get('launch_claimed', False), ids)
        failures = 0
        for row in rows:
            try:
                with quiet():
                    self.prepare(row, template)
            except Exception as error:
                item = self.state['progress'][row['code']]
                item.update(ready=False, error_type=type(error).__name__)
                self.save()
                self.event(int(row['code'][1:]), item['stage'], error)
                failures += 1
        print(json.dumps(dict(total=40, ready=40-failures, failed=failures)), flush=True)
        return 1 if failures else 0


class Parser(argparse.ArgumentParser):
    def error(self, message):
        print('{"stage":"arguments","error_type":"ValueError"}', file=sys.stderr)
        raise SystemExit(2)


def main(argv=None):
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--manifest', required=True, type=Path, help='Absolute manifest path under encrypted root; list or {files: [...]}')
    parser.add_argument('--launcher', type=Path, default=LAUNCHER)
    args = parser.parse_args(argv)
    try:
        with quiet():
            from renoda_data import data, pipeline
            from renoda_data.config import load_config
            from renoda_data.privacy import PrivateRoot, offline, pipeline_lock
            from types import SimpleNamespace
            private = PrivateRoot()
            private.startup()
            if not args.manifest.is_absolute() or not args.launcher.is_absolute() or not args.launcher.is_file():
                raise ValueError('ExplicitPathsRequired')
            api = SimpleNamespace(data=data, extract=pipeline.extract, prelabel=pipeline.prelabel,
                                  offline=offline, pipeline_lock=pipeline_lock)
            batch = Batch(private, api, load_config(private), args.launcher)
            fd = os.open(private.path(batch.folder / 'runner.lock'), os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return batch.run(args.manifest)
        finally:
            os.close(fd)
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        print(json.dumps(dict(stage='preflight', error_type=type(error).__name__)), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
