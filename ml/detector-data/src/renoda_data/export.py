"""Read-only owner snapshots and atomic, ignore-aware COCO dataset publication.

No review-server imports, label writes, review-lock cleanup or token access.
Only aggregate counts are returned to the CLI; artifacts stay in PrivateRoot.
"""

import csv
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import subprocess
from collections import Counter
from datetime import datetime
from pathlib import Path

from . import data, folds, public_meta
from .fuse_teachers import iou
from .privacy import offline, pipeline_lock

CLASSES_PATH = Path(__file__).with_name('classes.json')
# Prefix serialization: UTF-8 compact JSON, insertion order classes then prompts.
PREFIX_SHA256 = 'd30671a25669461a4e9fb47e04f546009e99c37a66175453175f1ce74ef79ead'
CLASS_ERAS = [
    dict(classes_sha256='e65db83c41da7cd92a8565a27aa9e9f026e3b53ffdf1681248960ac4a4dbd828',
         served_from='2026-10-14T08:14:19Z', class_count=48, prior_count=48, prefix_sha256=PREFIX_SHA256),
    dict(classes_sha256='4accc51384aaaf125be280433a2b60010ee7c3554d8ef4df1b0c108734f786f3',
         served_from='2026-10-18T16:16:13Z', class_count=58, prior_count=48, prefix_sha256=PREFIX_SHA256),
    dict(classes_sha256='15526bcf8b80e4ca6f6acc1842ad1851e226f20a0b45b52514705baa51e5802d', served_from='2026-10-20T09:17:09Z', class_count=61, prior_count=58,
         prefix_sha256='5c9fc907bcdafbaf4a872118477933229b7611fc87e7003637b58abe944676a8'),
    # era5/era6 served_from = registry snapshot_at (floored to the second) of the 2026-11-07 coordinated rollout.
    dict(classes_sha256='51a2bc5c9450b79413b65654e06d4545de5163e7e4d40761357e6f643dfde82d', served_from='2026-11-07T21:47:49Z',
         class_count=62, prior_count=61, prefix_sha256='0f537053e4394efab74bc6ff88cfbe6f0165403e51bf5bcd40ede14aa6d4c2fa'),
    dict(classes_sha256='d31849000f0faa831a968c178f6ff6ae6bfa84c2fcf024d71dc6162f3ce47930', served_from='2026-11-07T21:47:50Z',
         class_count=65, prior_count=62, prefix_sha256='cdea9a1cd33c55d5007ae5c4f34ed57308c4603048b4e619c47a6290048d739f'),
    # Era7 (Tier A, 65 -> 85) is unserved until the coordinated snapshot and serving transition.
    # Unlike earlier eras it also splits nine existing classes (SPLIT_PARENTS), so reviewed frames that
    # were not re-reviewed under all 85 classes are "stale" (see snapshot_owner).
    dict(classes_sha256='200deb9b904e38eb421ad0c0c6bdad2c3492b35e210c3df6ed24a81506217a00', served_from='2026-11-10T10:50:27Z',
         class_count=85, prior_count=65, prefix_sha256='d475c2ac14f1a4c1d6724211a148c79c98dd4741b137d5e2aeaf85846ecfe91c'),
    # Era8 (stairs group, 85 -> 88) is a pure append. served_from = era8 registry snapshot_at (floored to the
    # second) of the 2026-11-15 coordinated snapshot. SPLIT_PARENTS is unchanged: an 85-class certification stays
    # valid (era7 staleness is bounded to the era7 class list) and the three new classes are federated on such frames.
    dict(classes_sha256='e8e3932c219a853d579d78b3ff7e4fd4073220cff6382dae86d7ca1e8804c744', served_from='2026-11-15T13:58:57Z',
         class_count=88, prior_count=85, prefix_sha256='0e96cb62edd791e833b766adf4f1c7849017bd08cfabe5a2e1a7f8fd2c08fb01'),
]
# Classes whose meaning narrows in era7: a part of each moved to a new child class.
SPLIT_PARENTS = frozenset({'decoration', 'table', 'cabinet', 'chair', 'armchair', 'television',
                           'small_appliance', 'curtain', 'radiator'})
ERA7_INDEX = 5
ERA8_INDEX = 6


class StaleScopeFrames(ValueError):
    """strict_scope: a reviewed frame was not re-reviewed under all era7 classes."""


class ScopeWidensExplicit(ValueError):
    """strict_scope: the era's exhaustive scope for a frame is wider than the frame's explicit scope."""


class DisallowedLicence(ValueError):
    """A public row's licence is not CC0, public domain or CC BY / CC BY-SA (any version)."""


# Exact licence strings of the production public manifest (OI, and LVIS by COCO licence id), plus COCO id 8.
KNOWN_LICENCES = {
    'https://creativecommons.org/licenses/by/2.0/': 'cc-by',  # Open Images
    'http://creativecommons.org/licenses/by/2.0/': 'cc-by',  # COCO licence id 4
    'http://creativecommons.org/licenses/by-sa/2.0/': 'cc-by-sa',  # COCO licence id 5
    'http://flickr.com/commons/usage/': 'pd',  # COCO licence id 7: no known copyright restrictions
    # COCO licence id 8 (United States Government Work), allowed by owner policy. The URL is COCO's
    # licence list entry; it does not occur in the current manifest.
    'http://www.usa.gov/copyright.shtml': 'pd',
}
_CC_URL = re.compile(r'https?://(?:www\.)?creativecommons\.org/(?:licenses/(by|by-sa)/\d+(?:\.\d+)?|'
                     r'publicdomain/(zero|mark)/1\.0)/?')
# Commons-style names: CC0, Public domain, PD / PD-*, CC BY x.y, CC BY-SA x.y (also cc-by-sa-4.0).
# Commons names may carry a ported (jurisdiction) suffix, e.g. 'CC BY-SA 3.0 es'; nc/nd tokens are refused earlier.
_COMMONS = re.compile(r'(cc0(?: 1\.0)?|public domain|pd(?:-[a-z0-9.-]+)?|'
                      r'cc[ -]by(-sa)?(?:[ -]\d+(?:\.\d+)?(?: (?!nc|nd|sa)[a-z]{2})?)?)')


def licence_kind(value):
    """Normalise a public licence to 'cc-by', 'cc-by-sa' or 'pd'; anything else raises (value-free)."""
    if not isinstance(value, str) or not value.strip():
        raise DisallowedLicence('DisallowedLicence')
    text = ' '.join(value.strip().split())
    if text in KNOWN_LICENCES:
        return KNOWN_LICENCES[text]
    lowered = text.lower()
    if {'nc', 'nd'} & set(re.split(r'[^a-z0-9]+', lowered)):
        raise DisallowedLicence('DisallowedLicence')
    match = _CC_URL.fullmatch(lowered)
    if match:
        return 'cc-' + match.group(1) if match.group(1) else 'pd'
    match = _COMMONS.fullmatch(lowered)
    if match:
        if lowered.startswith('cc') and not lowered.startswith('cc0'):
            return 'cc-by-sa' if match.group(2) else 'cc-by'
        return 'pd'
    raise DisallowedLicence('DisallowedLicence')


def rights_basis(value):
    """Rights statement behind an accepted public licence string: cc-by, cc-by-sa, pd-declared,
    no-known-restrictions, usgov. `provenance_unverified` is set only for no-known-restrictions (the Flickr
    Commons / "no known copyright restrictions" statement); pd-declared and cc rows stay unflagged."""
    kind = licence_kind(value)
    if kind != 'pd':
        return kind
    text = ' '.join(value.strip().split())
    if text == 'http://www.usa.gov/copyright.shtml':
        return 'usgov'
    if text == 'http://flickr.com/commons/usage/' or text.lower() == 'no restrictions':
        return 'no-known-restrictions'
    return 'pd-declared'


class BackupHeader:
    """Stream one selected backup; retain headers/reviewed flags, never box arrays."""

    def __init__(self, file):
        self.file, self.buffer, self.pos = file, '', 0

    def peek(self):
        if self.pos == len(self.buffer):
            self.buffer, self.pos = self.file.read(65536), 0
        return self.buffer[self.pos:self.pos + 1]

    def take(self):
        value = self.peek()
        if not value:
            raise ValueError('TruncatedBackup')
        self.pos += 1
        return value

    def space(self):
        while self.peek() and self.peek().isspace():
            self.take()

    def string(self, keep=True):
        if self.take() != '"':
            raise ValueError('InvalidBackup')
        chars = ['"'] if keep else None
        escaped = False
        while True:
            char = self.take()
            if keep:
                chars.append(char)
            if not escaped and char == '"':
                return json.loads(''.join(chars)) if keep else None
            if not escaped and ord(char) < 32:
                raise ValueError('InvalidBackupString')
            escaped = not escaped and char == '\\'

    def skip(self):
        self.space()
        char = self.peek()
        if char == '"':
            self.string(False)
        elif char in ('{', '['):
            end = '}' if self.take() == '{' else ']'
            self.space()
            if self.peek() == end:
                self.take()
                return
            while True:
                if end == '}':
                    self.string(False)
                    self.space()
                    if self.take() != ':':
                        raise ValueError('InvalidBackup')
                self.skip()
                self.space()
                char = self.take()
                if char == end:
                    return
                if char != ',':
                    raise ValueError('InvalidBackup')
                self.space()
        else:
            chars = []
            while self.peek() and self.peek() not in ',]} \r\n\t':
                chars.append(self.take())
            json.loads(''.join(chars))

    def object(self, callback):
        self.space()
        if self.take() != '{':
            raise ValueError('InvalidBackupObject')
        self.space()
        if self.peek() == '}':
            self.take()
            return
        while True:
            key = self.string()
            self.space()
            if self.take() != ':':
                raise ValueError('InvalidBackupObject')
            self.space()
            callback(key)
            self.space()
            char = self.take()
            if char == '}':
                return
            if char != ',':
                raise ValueError('InvalidBackupObject')
            self.space()

    def read(self):
        result = {'reviewed': {}}

        def frame(frame_id):
            def field(key):
                if key == 'reviewed':
                    chars = []
                    while self.peek() and self.peek() not in ',} \r\n\t':
                        chars.append(self.take())
                    value = json.loads(''.join(chars))
                    if type(value) is not bool:
                        raise ValueError('InvalidBackupFlag')
                    result['reviewed'][frame_id] = value
                else:
                    self.skip()
            self.object(field)

        def labels(key):
            self.object(frame) if key == 'frames' else self.skip()

        def root(key):
            if key == 'saved_at':
                result[key] = self.string()
            elif key == 'labels':
                self.object(labels)
            else:
                self.skip()
        self.object(root)
        self.space()
        if self.peek():
            raise ValueError('TrailingBackupData')
        return result


def latest_classes(*, require_served=True):
    raw = CLASSES_PATH.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    era = next((entry for entry in CLASS_ERAS if entry['classes_sha256'] == digest), None)
    if era is None or (require_served and (
            era is not CLASS_ERAS[-1] or era['served_from'] is None)):
        raise ValueError('UnknownClassEra')
    value = json.loads(raw)
    if len(value['classes']) != era['class_count'] or len(value['prompts']) != era['class_count']:
        raise ValueError('UnknownClassEra')
    prefix = json.dumps(dict(classes=value['classes'][:era['prior_count']],
                             prompts=value['prompts'][:era['prior_count']]),
                        separators=(',', ':')).encode()
    if hashlib.sha256(prefix).hexdigest() != era['prefix_sha256']:
        raise ValueError('UnknownClassEra')
    return value['classes'], digest


def baseline_decision(private, root, code, config, all_classes):
    """Freeze the era-1/era-2 rule; era 3 never changes this cutoff or cap."""
    backups = private.path(root / 'backups')
    choices = []
    if backups.exists():
        for candidate in backups.iterdir():
            match = re.search(r'-r(\d+)\.json$', candidate.name)
            if match:
                choices.append((int(match[1]), candidate.name, private.path(candidate)))
    header, revision = None, None
    if choices:
        revision, _, path = min(choices)
        with path.open(encoding='utf-8') as file:
            header = BackupHeader(file).read()
    override = code == 'M01' and config.get('owner', {}).get('m01_all_frames_rechecked', False)
    modern = bool(header and revision == 0 and datetime.fromisoformat(
        header['saved_at'].replace('Z', '+00:00')) >= datetime.fromisoformat(
            CLASS_ERAS[0]['served_from'].replace('Z', '+00:00')))
    decision = dict(backup_revision=revision, backup_saved_at=header.get('saved_at') if header else None,
                    revision_zero_current_era=modern, m01_all_frames_rechecked=override,
                    rule='all_current' if modern or override else 'original_40_plus_unreviewed',
                    default_class_count=48 if modern or override else 40,
                    unreviewed_frame_ids=sorted(key for key, reviewed in (
                        header['reviewed'].items() if header else []) if reviewed is False))
    def exhaustive(frame_id):
        count = 48 if modern or override or frame_id in decision['unreviewed_frame_ids'] else 40
        return set(all_classes[:count])
    return decision, exhaustive


def snapshot_class_era(private, config, tag, codes):
    """Create an offline, complete era transition; publish the registry last.

    Files are staged at mode 600 then atomically linked into place (no replacement).
    On failure only this transaction's files are removed, so a retry is safe.
    """
    if tag not in ('era3', 'era4', 'era5', 'era6', 'era7', 'era8'):
        raise ValueError('UnknownClassEra')
    with offline(), pipeline_lock(private):
        all_classes, digest = latest_classes(require_served=False)
        era_index = {'era4': 2, 'era5': 3, 'era6': 4, 'era7': 5, 'era8': 6}.get(tag)
        if era_index is not None and (era_index >= len(CLASS_ERAS) or
                digest != CLASS_ERAS[era_index]['classes_sha256']):
            raise ValueError('UnknownClassEra')
        if tag == 'era6' and CLASS_ERAS[3]['served_from'] is None:
            # Also enforce the predecessor gate for an empty home registry.
            raise ValueError('UnknownClassEra')
        if tag == 'era7' and CLASS_ERAS[4]['served_from'] is None:
            raise ValueError('UnknownClassEra')
        if tag == 'era8' and CLASS_ERAS[5]['served_from'] is None:
            raise ValueError('UnknownClassEra')
        homes = {meta['code']: data.home(private, meta['code']) for meta in data.all_meta(private)}
        if len(codes) != len(set(codes)) or set(codes) != set(homes):
            raise ValueError('EraSnapshotCoverageRequired')
        registry_path = private.path('class-eras', tag + '-homes.json')
        if registry_path.exists():
            raise ValueError('EraSnapshotExists')
        source_tag = {'era4': 'era3', 'era5': 'era4', 'era6': 'era5', 'era7': 'era6', 'era8': 'era7'}.get(tag)
        source_hash = read_era_registry(private, source_tag)[1] if source_tag else None
        planned, reviewed_count = [], 0
        timestamp = data.now()
        for code, root in sorted(homes.items()):
            # Do not inspect a PID or clean stale locks: the owner decides.
            if private.path(root / '.review.lock').exists():
                raise ValueError('ReviewLocked')
            path = private.path(root / ('class-era-' + tag + '.json'))
            if path.exists():
                raise ValueError('EraSnapshotExists')
            record = private.read_json(root / 'labels.json')
            frames = record['labels']['frames'] if record is not None else {}
            reviewed = sorted(key for key, frame in frames.items() if frame.get('reviewed') is True)
            reviewed_count += len(reviewed)
            if tag in ('era4', 'era5', 'era6', 'era7', 'era8'):
                # Planning resolves every home, including homes without a label record.
                # The same single read supplies frame IDs and reviewed flags.
                resolver = {'era4': era3_decision, 'era5': era4_decision,
                            'era6': era5_decision, 'era7': era6_decision, 'era8': era7_decision}[tag]
                decision, prior = resolver(private, root, code, config, all_classes,
                                           label_frame_ids=frames)
                if decision['registry_sha256'] != source_hash:
                    raise ValueError('EraSnapshotHashMismatch')
                frozen = {}
                prior_sizes = {'era4': (40, 48, 58), 'era5': (40, 48, 58, 61),
                               'era6': (40, 48, 58, 61, 62), 'era7': (40, 48, 58, 61, 62, 65),
                               'era8': (40, 48, 58, 61, 62, 65, 85)}[tag]
                for frame_id, frame in frames.items():
                    size = len(prior(frame_id))
                    if size not in prior_sizes:
                        raise ValueError('InvalidEraSnapshot')
                    if frame.get('reviewed') is True or size < CLASS_ERAS[era_index - 1]['class_count']:
                        frozen[frame_id] = size
                value = dict(tag=tag, snapshot_at=timestamp, frozen=frozen,
                             source_registry_sha256=source_hash)
            else:
                if record is None:
                    baseline = dict(rule='all_current', backup_revision=None, backup_saved_at=None,
                                    revision_zero_current_era=False, m01_all_frames_rechecked=False,
                                    default_class_count=48, unreviewed_frame_ids=[])
                else:
                    baseline, _ = baseline_decision(private, root, code, config, all_classes)
                    baseline['unreviewed_frame_ids'] = sorted(
                        set(baseline['unreviewed_frame_ids']) & set(frames))
                value = dict(tag=tag, snapshot_at=timestamp, reviewed_frame_ids=reviewed,
                             baseline=baseline)
            raw = json.dumps(value, separators=(',', ':'), allow_nan=False).encode()
            planned.append((code, path, raw))
        registry = dict(tag=tag, snapshot_at=timestamp, homes={
            code: hashlib.sha256(raw).hexdigest() for code, _, raw in planned})
        if source_tag:
            registry['source_registry_sha256'] = source_hash
        private.mkdir(registry_path.parent)
        pending = [(path, raw) for _, path, raw in planned] + [(
            registry_path, json.dumps(registry, separators=(',', ':'), allow_nan=False).encode())]
        staged, published = [], []
        try:
            for path, raw in pending:
                temp = private.path(path.parent / ('.' + path.name + '-' + secrets.token_hex(12) + '.tmp'))
                staged.append(temp)
                with private.create_file(temp, binary=True) as file:
                    file.write(raw)
            for (path, _), temp in zip(pending, staged, strict=True):
                os.link(temp, private.path(path))
                published.append(path)
        except BaseException:
            for path in reversed(published):
                private.path(path).unlink()
            raise
        finally:
            for path in staged:
                private.path(path).unlink(missing_ok=True)
        return dict(homes=len(homes), snapshots=len(planned), reviewed_frames=reviewed_count)


def read_era_registry(private, tag):
    path = private.path('class-eras', tag + '-homes.json')
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        raise ValueError('EraSnapshotMissing') from None
    registry = json.loads(raw)
    if not isinstance(registry, dict) or registry.get('tag') != tag or not isinstance(
            registry.get('homes'), dict):
        raise ValueError('InvalidEraSnapshot')
    return registry, hashlib.sha256(raw).hexdigest()


def read_era_snapshot(private, root, code, tag, registry):
    try:
        raw = private.path(root / ('class-era-' + tag + '.json')).read_bytes()
    except FileNotFoundError:
        raise ValueError('EraSnapshotMissing') from None
    if hashlib.sha256(raw).hexdigest() != registry['homes'][code]:
        raise ValueError('EraSnapshotHashMismatch')
    value = json.loads(raw)
    if not isinstance(value, dict) or value.get('tag') != tag:
        raise ValueError('InvalidEraSnapshot')
    return value


def created_in_era(private, code, era):
    created = data.meta(private, code).get('created_at')
    if not created or datetime.fromisoformat(created.replace('Z', '+00:00')) < datetime.fromisoformat(
            era['served_from'].replace('Z', '+00:00')):
        raise ValueError('EraSnapshotMissing')


def allowed_snapshot_frames(private, root, label_frame_ids):
    if label_frame_ids is None:
        labels = private.read_json(root / 'labels.json', default={'labels': {'frames': {}}})
        label_frame_ids = labels['labels']['frames']
    return set(label_frame_ids) | {
        row['frame_id'] for row in private.read_json(root / 'dropped.json', default=[])}


def era3_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Pinned historical input for era 4; never depends on era-4 deployment."""
    era = CLASS_ERAS[1]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era3')
    decision = dict(era_tag='era3', registry_sha256=registry_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era3'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era3', registry)
    baseline = snapshot.get('baseline')
    reviewed = snapshot.get('reviewed_frame_ids')
    if not isinstance(baseline, dict):
        raise ValueError('InvalidEraSnapshot')
    unreviewed = baseline.get('unreviewed_frame_ids')
    if (snapshot.get('tag') != 'era3' or type(baseline.get('default_class_count')) is not int
            or baseline['default_class_count'] not in (40, 48)
            or baseline.get('rule') not in ('all_current', 'original_40_plus_unreviewed')
            or not isinstance(reviewed, list) or not isinstance(unreviewed, list)
            or any(not isinstance(key, str) for key in reviewed + unreviewed)
            or len(set(reviewed)) != len(reviewed) or len(set(unreviewed)) != len(unreviewed)):
        raise ValueError('InvalidEraSnapshot')
    allowed = allowed_snapshot_frames(private, root, label_frame_ids)
    if not (set(reviewed) | set(unreviewed)) <= allowed:
        raise ValueError('EraSnapshotFrameMismatch')
    frozen, era2 = set(reviewed), set(unreviewed)
    def exhaustive(frame_id):
        count = (48 if frame_id in era2 else baseline['default_class_count']) if frame_id in frozen else era['class_count']
        return set(all_classes[:count])
    return dict(decision, rule='frozen_baseline_plus_era3', baseline={
        key: value for key, value in baseline.items() if key != 'unreviewed_frame_ids'}), exhaustive


def era4_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Pinned historical input for era5; independent of the era5 rollout."""
    era = CLASS_ERAS[2]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era4')
    source_hash = registry.get('source_registry_sha256')
    if not isinstance(source_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', source_hash):
        raise ValueError('InvalidEraSnapshot')
    decision = dict(era_tag='era4', registry_sha256=registry_hash,
                    source_registry_sha256=source_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era4'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era4', registry)
    frozen = snapshot.get('frozen')
    if (not isinstance(frozen, dict) or any(
            not isinstance(key, str) or type(size) is not int or size not in (40, 48, 58)
            for key, size in frozen.items()) or snapshot.get('source_registry_sha256') != source_hash):
        raise ValueError('InvalidEraSnapshot')
    if not set(frozen) <= allowed_snapshot_frames(private, root, label_frame_ids):
        raise ValueError('EraSnapshotFrameMismatch')
    def exhaustive(frame_id):
        return set(all_classes[:frozen.get(frame_id, era['class_count'])])
    return dict(decision, rule='frozen_era3_sizes_plus_era4'), exhaustive


def era5_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Pinned historical input for era6; independent of the era6 rollout."""
    era = CLASS_ERAS[3]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era5')
    source_hash = registry.get('source_registry_sha256')
    if not isinstance(source_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', source_hash):
        raise ValueError('InvalidEraSnapshot')
    decision = dict(era_tag='era5', registry_sha256=registry_hash,
                    source_registry_sha256=source_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era5'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era5', registry)
    frozen = snapshot.get('frozen')
    if (not isinstance(frozen, dict) or any(
            not isinstance(key, str) or type(size) is not int or size not in (40, 48, 58, 61)
            for key, size in frozen.items()) or snapshot.get('source_registry_sha256') != source_hash):
        raise ValueError('InvalidEraSnapshot')
    if not set(frozen) <= allowed_snapshot_frames(private, root, label_frame_ids):
        raise ValueError('EraSnapshotFrameMismatch')
    def exhaustive(frame_id):
        return set(all_classes[:frozen.get(frame_id, era['class_count'])])
    return dict(decision, rule='frozen_era4_sizes_plus_era5'), exhaustive


def era6_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Latest scope; lighting additions never widen an already reviewed frame."""
    era = CLASS_ERAS[4]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era6')
    source_hash = registry.get('source_registry_sha256')
    if not isinstance(source_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', source_hash):
        raise ValueError('InvalidEraSnapshot')
    decision = dict(era_tag='era6', registry_sha256=registry_hash,
                    source_registry_sha256=source_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era6'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era6', registry)
    frozen = snapshot.get('frozen')
    if (not isinstance(frozen, dict) or any(
            not isinstance(key, str) or type(size) is not int or size not in (40, 48, 58, 61, 62)
            for key, size in frozen.items()) or snapshot.get('source_registry_sha256') != source_hash):
        raise ValueError('InvalidEraSnapshot')
    if not set(frozen) <= allowed_snapshot_frames(private, root, label_frame_ids):
        raise ValueError('EraSnapshotFrameMismatch')
    def exhaustive(frame_id):
        return set(all_classes[:frozen.get(frame_id, era['class_count'])])
    return dict(decision, rule='frozen_era5_sizes_plus_era6'), exhaustive


def era7_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Pinned historical input for era8; Tier A additions never widen an already reviewed frame.

    Split-parent staleness is applied per frame in snapshot_owner, from the explicit scope.
    """
    era = CLASS_ERAS[ERA7_INDEX]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era7')
    source_hash = registry.get('source_registry_sha256')
    if not isinstance(source_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', source_hash):
        raise ValueError('InvalidEraSnapshot')
    decision = dict(era_tag='era7', registry_sha256=registry_hash,
                    source_registry_sha256=source_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era7'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era7', registry)
    frozen = snapshot.get('frozen')
    if (not isinstance(frozen, dict) or any(
            not isinstance(key, str) or type(size) is not int or size not in (40, 48, 58, 61, 62, 65)
            for key, size in frozen.items()) or snapshot.get('source_registry_sha256') != source_hash):
        raise ValueError('InvalidEraSnapshot')
    if not set(frozen) <= allowed_snapshot_frames(private, root, label_frame_ids):
        raise ValueError('EraSnapshotFrameMismatch')
    def exhaustive(frame_id):
        return set(all_classes[:frozen.get(frame_id, era['class_count'])])
    return dict(decision, rule='frozen_era6_sizes_plus_era7'), exhaustive


def era8_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Latest scope; the stairs group never widens an already reviewed frame (frozen sizes include 85)."""
    era = CLASS_ERAS[ERA8_INDEX]
    if era['served_from'] is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = read_era_registry(private, 'era8')
    source_hash = registry.get('source_registry_sha256')
    if not isinstance(source_hash, str) or not re.fullmatch(r'[0-9a-f]{64}', source_hash):
        raise ValueError('InvalidEraSnapshot')
    decision = dict(era_tag='era8', registry_sha256=registry_hash,
                    source_registry_sha256=source_hash)
    if code not in registry['homes']:
        created_in_era(private, code, era)
        return dict(decision, rule='created_in_era8'), lambda _: set(all_classes[:era['class_count']])
    snapshot = read_era_snapshot(private, root, code, 'era8', registry)
    frozen = snapshot.get('frozen')
    if (not isinstance(frozen, dict) or any(
            not isinstance(key, str) or type(size) is not int or size not in (40, 48, 58, 61, 62, 65, 85)
            for key, size in frozen.items()) or snapshot.get('source_registry_sha256') != source_hash):
        raise ValueError('InvalidEraSnapshot')
    if not set(frozen) <= allowed_snapshot_frames(private, root, label_frame_ids):
        raise ValueError('EraSnapshotFrameMismatch')
    def exhaustive(frame_id):
        return set(all_classes[:frozen.get(frame_id, era['class_count'])])
    return dict(decision, rule='frozen_era7_sizes_plus_era8'), exhaustive


def era_decision(private, root, code, config, all_classes, *, label_frame_ids=None):
    """Resolve only the installed latest era, retaining pinned historical resolvers."""
    resolver = {3: era4_decision, 4: era5_decision, 5: era6_decision,
                6: era7_decision, 7: era8_decision}.get(len(CLASS_ERAS))
    if resolver is None:
        raise ValueError('UnknownClassEra')
    return resolver(private, root, code, config, all_classes, label_frame_ids=label_frame_ids)


def clamp(bounds, width, height):
    if len(bounds) != 4 or any(type(v) not in (int, float) or not math.isfinite(v) for v in bounds):
        raise ValueError('InvalidBounds')
    x1, y1, x2, y2 = bounds
    result = [max(0, min(width, x1)), max(0, min(height, y1)),
              max(0, min(width, x2)), max(0, min(height, y2))]
    return result if result[2] > result[0] and result[3] > result[1] else None


class InvalidPass2Doubts(ValueError):
    """The pass2_doubts sidecar is malformed or names an unknown code, frame or class."""


DOUBT_POSITIVE_IOU = 0.3


def load_pass2_doubts(private, path, classes, known_codes):
    """Strictly parse the sidecar: {code: [{frame_id, bbox, classes}]}; returns (doubts, sha256)."""
    raw = private.path(path).read_bytes()
    try:
        value = json.loads(raw)
    except ValueError:
        raise InvalidPass2Doubts('InvalidPass2Doubts') from None
    if not isinstance(value, dict):
        raise InvalidPass2Doubts('InvalidPass2Doubts')
    result = {}
    for code, entries in value.items():
        if code not in known_codes:
            raise InvalidPass2Doubts('UnknownDoubtCode')
        if not isinstance(entries, list):
            raise InvalidPass2Doubts('InvalidPass2Doubts')
        for entry in entries:
            if not isinstance(entry, dict) or set(entry) != {'frame_id', 'bbox', 'classes'}:
                raise InvalidPass2Doubts('InvalidPass2Doubts')
            bbox, names = entry['bbox'], entry['classes']
            if (not isinstance(entry['frame_id'], str) or not isinstance(bbox, list) or len(bbox) != 4
                    or any(type(v) not in (int, float) or not math.isfinite(v) for v in bbox)
                    or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]):
                raise InvalidPass2Doubts('InvalidDoubtBounds')
            if not isinstance(names, list) or not names or any(not isinstance(n, str) for n in names):
                raise InvalidPass2Doubts('InvalidDoubtClasses')
            if not set(names) <= set(classes):
                raise InvalidPass2Doubts('UnknownDoubtClass')
        # Identical (frame, bbox, class) triples collapse; classes are sorted for determinism.
        merged = {}
        for entry in entries:
            merged.setdefault((entry['frame_id'], tuple(entry['bbox'])), set()).update(entry['classes'])
        result[code] = [dict(frame_id=frame, bbox=list(bbox), classes=sorted(names))
                        for (frame, bbox), names in merged.items()]
    return result, hashlib.sha256(raw).hexdigest()


def apply_pass2_doubts(image, annotations, entries, classes):
    """Add ignore regions for doubted classes unless that class is already positive there.

    Regions are class-specific for the classification loss but, as with the existing stale-parent
    regions, objectness/background negatives are dropped for all classes inside the region
    (head.py any_ignore); foreground cells always win.
    """
    applied = skipped = outside = 0
    for entry in entries:
        bounds = clamp(entry['bbox'], image['width'], image['height'])
        if not bounds:
            outside += len(entry['classes'])
            continue
        for name in entry['classes']:
            category = classes[name]
            if any(a['category_id'] == category and iou(
                    bounds, [a['bbox'][0], a['bbox'][1], a['bbox'][0] + a['bbox'][2], a['bbox'][1] + a['bbox'][3]]
                    ) >= DOUBT_POSITIVE_IOU for a in annotations):
                skipped += 1
                continue
            image['ignore_regions'].append(dict(bbox=bounds, category_id=category))
            applied += 1
    if applied:
        image['ignore_regions'].sort(key=lambda r: (r['bbox'], r['category_id'] or 0))
    return applied, skipped, outside


def explicit_scope_enabled():
    """Frame-level certification applies once the served latest era has the 65-class set."""
    era = CLASS_ERAS[-1]
    return era['served_from'] is not None and era['class_count'] >= 65


def explicit_scope(frame, all_classes):
    """Frame-level certification (era6 only): reviewed, exhaustive, known unique class names."""
    if type(frame.get('exhaustive')) is not bool:
        raise ValueError('InvalidExhaustiveScope')
    if frame['exhaustive'] is not True:
        return None
    names = frame.get('exhaustive_classes')
    if (frame['reviewed'] is not True or not isinstance(names, list)
            or len(set(names)) != len(names) or not set(names) <= set(all_classes)):
        raise ValueError('InvalidExhaustiveScope')
    return set(names)


def snapshot_owner(private, config, test=False, fold=None):
    all_classes, _ = latest_classes()
    era6 = explicit_scope_enabled()
    # Era7 split semantics exist once era7 is installed; a frame is rescoped only when its explicit
    # scope names all era7 classes, every other reviewed frame is stale (split parents ignored).
    # The staleness test is bounded to the era7 class list, so later pure-append eras never make a
    # frame stale; a stale frame drops every class added since era7 unless explicitly certified.
    split_era = len(CLASS_ERAS) > ERA7_INDEX
    strict = config.get('strict_scope', False) is True
    era7_names = set(all_classes[:CLASS_ERAS[ERA7_INDEX]['class_count']]) if split_era else set()
    new_names = set(all_classes[CLASS_ERAS[ERA7_INDEX]['prior_count']:]) if split_era else set()
    classes = {c: i + 1 for i, c in enumerate(config['classes'])}
    if not set(classes) <= set(all_classes):
        raise ValueError('UnknownTrainingClass')
    owner = config['owner']
    requested, val_codes = owner['codes'], set(owner.get('val_codes', []))
    if fold:
        if test:
            raise folds.FoldConfigNotAllowedForTest
        if val_codes:
            raise folds.FoldWithValCodes
        requested = fold.codes
    if test and val_codes:
        raise ValueError('TestValidationCodesForbidden')
    if not all(re.fullmatch(r'M\d{2,3}', c) for c in val_codes):
        raise ValueError('StoreValidationCodesRequired')
    records, snapshots, metadata = [], {}, {}
    excluded_by_home = config.get('exclude_classes_by_home') or {}
    if excluded_by_home:
        roles = {m['code']: m['role'] for m in data.all_meta(private)}
        if not set(excluded_by_home) <= set(roles):
            raise ValueError('UnknownExclusionHome')
        if any(roles[code] == 'test' for code in excluded_by_home):
            # Test homes are never trained and are always evaluated on their full scope.
            raise ValueError('ExclusionNamesTestHome')
        if not {n for names in excluded_by_home.values() for n in names} <= set(all_classes):
            raise ValueError('UnknownExclusionClass')
    doubts = doubts_sha = None
    if config.get('pass2_doubts'):
        if test:
            raise InvalidPass2Doubts('DoubtsNotAllowedForTest')
        doubts, doubts_sha = load_pass2_doubts(
            private, config['pass2_doubts'], classes, {m['code'] for m in data.all_meta(private)})
    for meta in data.all_meta(private):
        code, role = meta['code'], meta['role']
        if requested != 'all-finished' and code not in requested:
            continue
        if (test and role != 'test') or (not test and role not in ('train', 'calibration')):
            if requested != 'all-finished':
                raise ValueError('InvalidExportRole')
            continue
        if role != 'train' and meta['kind'] != 'home':
            raise ValueError('HeldoutHomeRequired')
        root = data.home(private, code)
        path = private.path(root / 'labels.json')
        if not path.exists():
            if requested != 'all-finished':
                raise ValueError('FinishedRecordRequired')
            continue
        raw = path.read_bytes()  # Exactly one read of the live record, no Store().
        record = json.loads(raw)
        labels = record['labels']
        if labels.get('finished') is not True:
            if requested != 'all-finished':
                raise ValueError('FinishedRecordRequired')
            continue
        if any(f.get('pending_boxes') or f.get('pending_classes') for f in labels['frames'].values()):
            raise ValueError('PendingReviewRequired')
        if test:
            data.heldout_check(private, meta['site_id'], data.hashes(meta))
        manifest = private.read_json(private.path(root / 'frames.json'))
        frame_meta = {f['id']: f for f in manifest['frames']}
        if len(frame_meta) != len(manifest['frames']) or set(frame_meta) != set(manifest['keyframes']) or set(frame_meta) != set(labels['frames']):
            raise ValueError('OwnerFrameMismatch')
        if fold:
            folds.check_code(private, fold.manifest, meta, record, raw, frame_meta, all_classes)
        decision, exhaustive = era_decision(private, root, code, config, all_classes,
                                            label_frame_ids=labels['frames'])
        sizes = tuple(dict.fromkeys((40, *(era['class_count'] for era in CLASS_ERAS))))
        counts = Counter(len(exhaustive(key)) for key in labels['frames'])
        if set(counts) - set(sizes):
            raise ValueError('InvalidEraClassCount')
        decision['frame_counts_by_class_count'] = {str(size): counts[size] for size in sizes}
        if sum(decision['frame_counts_by_class_count'].values()) != len(labels['frames']):
            raise ValueError('InvalidEraClassCount')
        snapshots[code] = dict(revision=record['revision'], saved_at=record['saved_at'],
                               sha256=hashlib.sha256(raw).hexdigest(), exhaustive_decision=decision)
        metadata[code] = meta
        scope_frames = Counter()
        scope_stats = snapshots[code]['explicit_scope'] = dict(enabled=era6)
        if era6:
            scope_stats.update(frames=0, class_list_sha256=scope_frames)
        else:
            scope_stats['exhaustive_frames'] = sum(
                f.get('exhaustive') is True for f in labels['frames'].values())
        split = fold.split_of[code] if fold else (
            'val' if test or role == 'calibration' or code in val_codes else 'train')
        inventory = {o['id']: o['class'] for o in labels.get('objects', [])}
        stale_frames = rescoped_frames = 0
        excluded = set(excluded_by_home.get(code, []))
        excluded_boxes = 0
        doubt_frames = {}
        doubt_stats = dict(sha256=doubts_sha, applied=0, skipped_positive=0, skipped_outside=0,
                         skipped_unreviewed=0)
        if doubts is not None:
            if not {e['frame_id'] for e in doubts.get(code, [])} <= set(labels['frames']):
                raise InvalidPass2Doubts('UnknownDoubtFrame')
            for entry in doubts.get(code, []):
                doubt_frames.setdefault(entry['frame_id'], []).append(entry)
            decision['pass2_doubts'] = doubt_stats
        for frame_id, frame in labels['frames'].items():
            explicit = explicit_scope(frame, all_classes) if era6 else None
            if frame['reviewed'] is not True:
                doubt_stats['skipped_unreviewed'] += sum(len(e['classes']) for e in doubt_frames.get(frame_id, []))
                continue
            stale = False
            if split_era:
                stale = not (explicit is not None and era7_names <= explicit)
                if stale and strict:
                    raise StaleScopeFrames('StaleScopeFrames')
                stale_frames += stale
                rescoped_frames += not stale
            if strict and explicit is not None and (exhaustive(frame_id) - explicit) & classes.keys():
                # A frame missing from the era snapshot defaults to the full latest class list; under strict
                # scope that must not silently add negatives for trained classes nobody looked for on this frame.
                raise ScopeWidensExplicit('ScopeWidensExplicit')
            if explicit is not None:
                scope_stats['frames'] += 1
                scope_frames[hashlib.sha256(json.dumps(sorted(explicit)).encode()).hexdigest()] += 1
            fm = frame_meta[frame_id]
            width, height = fm['width'], fm['height']
            if type(width) is not int or type(height) is not int or min(width, height) <= 0:
                raise ValueError('InvalidFrameSize')
            image_path = private.path(root / 'frames' / fm['file'])
            if image_path.parent != private.path(root / 'frames') or not image_path.is_file():
                raise ValueError('InvalidOwnerImage')
            scope = exhaustive(frame_id) | (explicit or set())
            if stale:
                # New classes count only where explicitly certified; parents are never negatives here.
                scope = ((exhaustive(frame_id) - new_names) | (explicit or set())) - SPLIT_PARENTS
            # Per-home exclusion is applied last, after the explicit-scope union and stale rules.
            scope -= excluded
            image = dict(file_name=str(image_path), width=width, height=height, source='owner',
                         code=code, site_id=meta['site_id'], frame_id=frame_id,
                         exhaustive_category_ids=sorted(classes[c] for c in scope if c in classes),
                         ignore_regions=[])
            if fold and split != 'train':
                image['domain'] = 'store-fold-' + split
            for region in frame.get('ignore_regions', []):
                bounds = clamp(region, width, height)
                if bounds:
                    image['ignore_regions'].append(dict(bbox=bounds, category_id=None))
            annotations, identities = [], set()
            for box in frame['boxes']:
                bounds = clamp(box['box'], width, height)
                if not bounds:
                    continue
                category = classes.get(box['class'])
                if not box['ignore'] and not box['accepted']:
                    raise ValueError('UnacceptedReviewedBox')
                x1, y1, x2, y2 = bounds
                ignored = (box['ignore'] or category is None or box['origin'] in config['exclude_origins']
                           or min(x2 - x1, y2 - y1) < config['min_box_px']
                           or (stale and box['class'] in SPLIT_PARENTS))
                if not ignored and box['class'] in excluded:
                    # An excluded class's positive becomes a class-specific ignore region.
                    ignored = True
                    excluded_boxes += 1
                if ignored:
                    image['ignore_regions'].append(dict(bbox=bounds, category_id=category))
                    continue
                instance = box.get('instance_id')
                if not instance or inventory.get(instance) != box['class']:
                    raise ValueError('ObjectIdentityRequired')
                if test and (re.fullmatch(r'(on|arka)_' + re.escape(box['class']) + r'_\d+', instance) or instance in identities):
                    raise ValueError('PhysicalIdentityRequired')
                identities.add(instance)
                annotations.append(dict(category_id=category, bbox=[x1, y1, x2-x1, y2-y1],
                                        area=(x2-x1)*(y2-y1), iscrowd=0, origin=box['origin'],
                                        background=instance.startswith('arka_'), instance_id=instance))
            if frame_id in doubt_frames:
                applied, skipped, outside = apply_pass2_doubts(image, annotations, doubt_frames[frame_id], classes)
                doubt_stats['applied'] += applied
                doubt_stats['skipped_positive'] += skipped
                doubt_stats['skipped_outside'] += outside
            records.append(dict(key=(code, frame_id), split=split, image=image, annotations=annotations,
                                video_sha256=fm['video_sha256']))
        if split_era:
            decision.update(stale_frames=stale_frames, rescoped_frames=rescoped_frames)
        if excluded:
            decision.update(excluded_classes=sorted(excluded), excluded_boxes=excluded_boxes)
    if requested != 'all-finished' and set(requested) != set(metadata):
        raise ValueError('RequestedRecordUnavailable')
    if not test and not val_codes <= set(metadata):
        raise ValueError('ValidationRecordUnavailable')
    return records, snapshots, metadata


def assert_splits(records, metadata, config, private, test=False, fold=None):
    keys, videos, sites = {}, {}, {}
    val_codes = set(config['owner'].get('val_codes', []))
    for code, meta in metadata.items():
        split = fold.split_of[code] if fold else (
            'val' if test or meta['role'] == 'calibration' or code in val_codes else 'train')
        sites.setdefault(meta['site_id'], {}).setdefault(split, set()).add(code)
        for digest in data.hashes(meta):
            if digest in videos and videos[digest] != split:
                raise ValueError('VideoSplitLeak')
            videos[digest] = split
    for record in records:
        split, key = record['split'], record['key']
        if key in keys:
            raise ValueError('DuplicateOwnerKey')
        keys[key] = split
        digest = record['video_sha256']
        if digest not in data.hashes(metadata[record['image']['code']]):
            raise ValueError('UnregisteredFrameVideo')
        if digest in videos and videos[digest] != split:
            raise ValueError('VideoSplitLeak')
        videos[digest] = split
        site = record['image']['site_id']
        sites.setdefault(site, {}).setdefault(split, set()).add(record['image']['code'])
    tainted = False
    for splits in sites.values():
        if len(splits) > 1:
            if fold:
                if not set().union(*splits.values()) <= set(fold.codes):
                    raise ValueError('SiteSplitLeak')
            elif not splits.get('val', set()) <= val_codes:
                raise ValueError('SiteSplitLeak')
            tainted = True
    if not test:
        training_sites = {m['site_id'] for code, m in metadata.items() if code not in val_codes and m['role'] == 'train'}
        training_hashes = {h for code, m in metadata.items() if code not in val_codes and m['role'] == 'train' for h in data.hashes(m)}
        for meta in data.all_meta(private):
            if meta['role'] == 'test' and (meta['site_id'] in training_sites or set(data.hashes(meta)) & training_hashes):
                raise ValueError('TestTrainingLeak')
    if fold:
        return dict(val_same_site=True, test_same_site=True, reason='fold-cv')
    return dict(val_same_site=tainted)


def check_forgotten(private, metadata):
    codes = set(metadata)
    hashes = {h for meta in metadata.values() for h in data.hashes(meta)}
    for row in private.rows('forgotten.jsonl'):
        if row['code'] in codes or hashes & set(row.get('video_sha256', [])):
            raise ValueError('ForgottenExportInput')


def dhash_bands(value):
    # Seven disjoint bands: hashes at distance <=6 share at least one band.
    return [(i, (value >> (i * 9)) & (1023 if i == 6 else 511)) for i in range(7)]


def drop_near_duplicates(records, counters=None):
    """Drop train rows near val/test rows, and val rows near test rows; test rows are kept."""
    index = {'val': {}, 'test': {}}
    for record in records:
        if record['split'] in index:
            for band in dhash_bands(record['dhash']):
                index[record['split']].setdefault(band, set()).add(record['dhash'])

    def near(split, value):
        found = set().union(*(index[split].get(b, set()) for b in dhash_bands(value)))
        return any((value ^ other).bit_count() <= 6 for other in found)
    kept, dropped = [], Counter()
    for record in records:
        split, value = record['split'], record['dhash']
        reason = next((f'{split}_vs_{other}' for other in ('val', 'test')
                       if split != other and split != 'test' and near(other, value)), None)
        if reason:
            dropped[reason] += 1
        else:
            kept.append(record)
    if counters is not None:
        counters.update(dropped)
    return kept, sum(dropped.values())


HOLDOUT_KEYS = {'file', 'original_url', 'flickr_id', 'oi_id'}


def load_holdout(private, config):
    """Strictly parse the public.holdout_dhashes sidecar (a private-relative JSON list); None when unset.

    Each entry is {file?, original_url?, flickr_id?, oi_id?} with at least one key; `file` is a path
    relative to the public root. Every file is hashed as stored and after EXIF transpose.
    """
    name = config['public'].get('holdout_dhashes')
    if not name:
        return None
    root = public_meta.public_root(config)
    try:
        raw = private.path(name).read_bytes()
        value = json.loads(raw)
        if not isinstance(value, list) or not value:
            raise ValueError
        hashes, flickr, oi_ids = set(), set(), set()
        unmatched = 0
        for entry in value:
            if not isinstance(entry, dict) or not entry or set(entry) - HOLDOUT_KEYS:
                raise ValueError
            if any(not isinstance(v, (str, int)) or isinstance(v, bool) or v == '' for v in entry.values()):
                raise ValueError
            matchable = False
            if 'file' in entry:
                if not isinstance(entry['file'], str):
                    raise ValueError
                path = public_meta._safe(root / entry['file'], root, exists=True)
                matchable = True
                hashes.add(public_meta.dhash(path))
                hashes.add(public_meta.dhash(path, transpose=True))
            if 'flickr_id' in entry:
                matchable = True
                flickr.add('flickr:' + str(entry['flickr_id']))
            if 'original_url' in entry:
                found = public_meta._flickr(entry['original_url'])
                if found:
                    matchable = True
                    flickr.add(found)
            if 'oi_id' in entry:
                matchable = True
                oi_ids.add(str(entry['oi_id']))
            # An entry that adds no hash or id (for example a non-Flickr original_url alone) can never match.
            unmatched += not matchable
    except (OSError, ValueError, TypeError, public_meta.PublicMetadataError):
        raise public_meta.PublicMetadataError('InvalidExportConfig') from None
    return dict(hashes=hashes, flickr=flickr, oi_ids=oi_ids, entries=len(value), unmatched=unmatched,
                sha256=hashlib.sha256(raw).hexdigest())


def drop_holdout(records, holdout):
    """Drop public rows within dHash distance 6 of a holdout image, or sharing its Flickr / Open Images id."""
    index = {}
    for value in holdout['hashes']:
        for band in dhash_bands(value):
            index.setdefault(band, set()).add(value)
    dropped = dict(holdout_dhash=0, holdout_flickr=0, holdout_oi_id=0)
    kept = []
    for record in records:
        near = set().union(*(index.get(b, set()) for b in dhash_bands(record['dhash'])))
        source, key = record['image']['source'], str(record['key'])
        flickr_keys = {k for k in record.get('group_keys', []) if k.startswith('flickr:')}
        flickr_keys.add(public_meta._flickr(record.get('attribution', {}).get('original_url')))
        if any((record['dhash'] ^ other).bit_count() <= 6 for other in near):
            dropped['holdout_dhash'] += 1
        elif flickr_keys & holdout['flickr']:
            dropped['holdout_flickr'] += 1
        elif source == 'openimages' and key.count(':') >= 2 and key.split(':', 2)[2] in holdout['oi_ids']:
            dropped['holdout_oi_id'] += 1
        else:
            kept.append(record)
    return kept, dropped


class CommonsTrainError(ValueError):
    """A refusal of the frozen Commons TRAIN set; the message is a fixed name, never an input value."""


COMMONS_TRAIN_NAMES = ['stairs', 'balustrade', 'handrail']
COMMONS_TRAIN_NOTICE = ('Wikimedia Commons images (stairs, balustrade, handrail) are used for training; each keeps its own '
                        'licence (CC BY, CC BY-SA or public domain); see ATTRIBUTION.csv.\n')


def commons_train_dir(private, config):
    """`public-labelled/<name>` of the config key, or None when unset."""
    value = config['public'].get('commons_train')
    if not value:
        return None
    root = private.path(value)
    if root.parent != private.path('public-labelled') or not root.is_dir():
        raise CommonsTrainError('CommonsTrainRootInvalid')
    return root


def load_commons_train(private, config):
    """Build train records from the frozen, labelled Commons TRAIN set; None when the config key is unset.

    Verifies the labels sha against labelled.json, re-runs the licence guard and the baked-image shas, and
    sets the exhaustive scope to exactly the three stairs-group classes (the other classes stay out of scope).
    """
    root = commons_train_dir(private, config)
    if root is None:
        return None
    names = config['classes']
    if any(n not in names for n in COMMONS_TRAIN_NAMES):
        raise CommonsTrainError('CommonsTrainClassesMissing')
    ids = {n: names.index(n) + 1 for n in COMMONS_TRAIN_NAMES}
    labelled = private.read_json(root / 'labelled.json')
    sources = private.read_json(root / 'sources.json')
    if not isinstance(labelled, dict) or not isinstance(sources, dict):
        raise CommonsTrainError('CommonsTrainRootInvalid')
    labels_path = private.path(root / 'labels.json')
    if not labels_path.is_file() or data.sha256(labels_path) != labelled.get('labels_sha256'):
        raise CommonsTrainError('StaleCommonsTrainLabels')
    for file, key in (('sources.json', 'sources_sha256'), ('excluded.json', 'excluded_sha256')):
        path = private.path(root / file)
        if not path.is_file() or data.sha256(path) != labelled.get(key):
            raise CommonsTrainError('StaleCommonsTrainLabels')
    # The holdout the set was separated from must still be the frozen one, and no frozen image may equal a holdout image.
    holdout_name = labelled.get('holdout_eval')
    if not isinstance(holdout_name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', holdout_name):
        raise CommonsTrainError('CommonsTrainHoldoutMismatch')
    holdout_dir = private.path('eval', holdout_name)
    holdout_manifest = private.read_json(holdout_dir / 'export.json')
    holdout_val, holdout_sources = holdout_dir / 'val.json', holdout_dir / 'sources.json'
    if (not holdout_manifest or not holdout_val.is_file() or not holdout_sources.is_file()
            or data.sha256(holdout_val) != labelled.get('holdout_sha256')
            or data.sha256(holdout_sources) != labelled.get('holdout_sources_sha256')):
        raise CommonsTrainError('CommonsTrainHoldoutMismatch')
    holdout_shas = {h for v in private.read_json(holdout_sources).values()
                    for h in (v.get('source_sha256'), v.get('baked_sha256')) if h}
    labels = private.read_json(labels_path)
    if labels.get('classes') != COMMONS_TRAIN_NAMES or set(labels['frames']) - set(sources):
        raise CommonsTrainError('CommonsTrainRootInvalid')
    images = private.path(root / 'images')
    records = []
    for key in sorted(labels['frames']):
        frame, source = labels['frames'][key], sources[key]
        licence_kind(source.get('licence'))
        if {source.get('source_sha256'), source.get('baked_sha256')} & holdout_shas:
            raise CommonsTrainError('CommonsTrainHoldoutMismatch')
        path = private.path(images / frame['file'])
        if (path.parent != images or not path.is_file() or data.sha256(path) != source['baked_sha256']
                or (frame['width'], frame['height']) != (source['width'], source['height'])):
            raise CommonsTrainError('CommonsTrainImageMismatch')
        annotations = []
        if (any(b['class'] not in ids for b in frame['boxes'])
                or any(r['class'] is not None and r['class'] not in ids for r in frame['ignore_regions'])):
            raise CommonsTrainError('CommonsTrainUnknownClass')
        for box in frame['boxes']:
            x, y, w, h = box['bbox']
            annotations.append(dict(category_id=ids[box['class']], bbox=[x, y, w, h], area=w * h, iscrowd=0,
                                    origin='owner', background=False, instance_id=box['instance_id']))
        regions = [dict(bbox=r['bbox'], category_id=None if r['class'] is None else ids[r['class']])
                   for r in frame['ignore_regions']]
        flickr = public_meta._flickr(source.get('original_url'))
        if source.get('flickr_id'):
            flickr = 'flickr:' + str(source['flickr_id'])
        image = dict(file_name=str(path), width=frame['width'], height=frame['height'], source='commons-train',
                     frame_id=key, exhaustive_category_ids=sorted(ids.values()), ignore_regions=regions)
        records.append(dict(
            key='commons-train:' + key, split='train', image=image, annotations=annotations,
            attribution=dict(licence=source['licence'], author=source['author'], author_url=source.get('author_url') or '',
                             original_url=source.get('original_url') or '', title=source['title']),
            dhash=public_meta.dhash(path), group_keys=[flickr] if flickr else []))
    return dict(records=records, name=root.name, labels_sha256=labelled['labels_sha256'])


def drop_commons_train_val_flickr(records, public_records):
    """Drop Commons TRAIN rows whose Flickr group matches a public VAL record (the `_drop_flickr` rule)."""
    val = set()
    for record in public_records:
        if record['split'] == 'val':
            val |= {k for k in record.get('group_keys', []) if k.startswith('flickr:')}
            val.add(public_meta._flickr(record.get('attribution', {}).get('original_url')))
    val.discard(None)
    kept = [r for r in records if not ({*r['group_keys'], public_meta._flickr(r['attribution']['original_url'])} & val)]
    return kept, len(records) - len(kept)


def git_commit():
    value = os.environ.get('RENODA_DATA_GIT_COMMIT')
    if value is None:
        result = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).parent,
                                capture_output=True, text=True, timeout=5)
        value = result.stdout.strip() if result.returncode == 0 else ''
    if not re.fullmatch(r'[0-9a-f]{40}', value):
        raise ValueError('SourceRevisionRequired')
    return value


def canonical_order(record):
    """Owner rows by (split, code, frame_id), then public rows by (split, source, key)."""
    key = record['key'] if isinstance(record['key'], tuple) else (record['key'],)
    source = record['image']['source']
    return (source != 'owner', record['split'], source, *map(str, key))


def write_outputs(private, stage, records, classes, splits=('train', 'val'), extended=False):
    # Fail before any file is written: every public row needs an allowed image licence.
    for record in records:
        if record['image']['source'] != 'owner':
            licence_kind(record.get('attribution', {}).get('licence'))
    records = sorted(records, key=canonical_order)
    categories = [dict(id=i+1, name=name) for i, name in enumerate(classes)]
    coco = {split: dict(images=[], annotations=[], categories=categories) for split in splits}
    attribution, box_counts = [], {split: {} for split in coco}
    basis_counts = {}
    image_id, annotation_id = 0, 0
    for record in records:
        split = record['split']
        image_id += 1
        image = dict(record['image'], id=image_id)
        coco[split]['images'].append(image)
        for box in record['annotations']:
            annotation_id += 1
            coco[split]['annotations'].append(dict(box, id=annotation_id, image_id=image_id))
            source = image['source']
            counts = box_counts[split].setdefault(source, Counter())
            counts[classes[box['category_id'] - 1]] += 1
        if image['source'] != 'owner':
            row = dict(image_id=image_id, source=image['source'], split=split, **record['attribution'])
            if extended:
                # era9 configs only (public.attribution_extended): counsel sees one shape per config.
                row['rights_basis'] = rights_basis(row['licence'])
                row['provenance_unverified'] = 'true' if row['rights_basis'] == 'no-known-restrictions' else ''
                basis = basis_counts.setdefault(image['source'], Counter())
                basis[row['rights_basis']] += 1
            attribution.append(row)
    for split in coco:
        private.write_json(stage / f'{split}.json', coco[split])
    with private.atomic_file(stage / 'ATTRIBUTION.csv') as file:
        writer = csv.DictWriter(file, fieldnames=['image_id', 'source', 'split', 'licence', 'author', 'author_url', 'original_url', 'title']
                                + (['rights_basis', 'provenance_unverified'] if extended else []))
        writer.writeheader()
        writer.writerows(attribution)
    notice = 'Open Images and LVIS annotations are CC BY 4.0.\nImages retain their own licences; see ATTRIBUTION.csv.\n'
    if any(r['image']['source'] == 'commons-train' for r in records):
        notice += COMMONS_TRAIN_NOTICE
    private.write_text(stage / 'NOTICE.txt', notice)
    result = dict(images={s: len(coco[s]['images']) for s in coco},
                  boxes={s: len(coco[s]['annotations']) for s in coco},
                  class_box_counts=box_counts)
    if extended:
        result['rights_basis_counts'] = {s: dict(sorted(c.items())) for s, c in sorted(basis_counts.items())}
        result['provenance_unverified'] = sum(per.get('no-known-restrictions', 0) for per in basis_counts.values())
    return result


def new_class_positives(counts, classes, all_classes, extra_sources=()):
    """Positive boxes per class added in era7 or later, per source (zeros included), so a typo cannot pass silently."""
    added = all_classes[CLASS_ERAS[ERA7_INDEX]['prior_count']:CLASS_ERAS[-1]['class_count']]
    names = [c for c in classes if c in added]
    sources = sorted({s for per in counts['class_box_counts'].values() for s in per} | {
        'owner', 'openimages', 'lvis', *extra_sources})
    return {c: {s: sum(per.get(s, {}).get(c, 0) for per in counts['class_box_counts'].values())
                for s in sources} for c in names}


def check_image_paths(private, config, records):
    for record in records:
        value = Path(record['image']['file_name'])
        if not value.is_absolute():
            raise ValueError('AbsoluteImagePathRequired')
        if record['image']['source'] == 'owner':
            path = private.path(value)
            root = data.home(private, record['image']['code']) / 'frames'
            if path.parent != private.path(root):
                raise ValueError('OwnerImageOutsideFrames')
        elif record['image']['source'] == 'commons-train':
            configured = config['public'].get('commons_train')
            path = private.path(value)
            if not configured or path.parent != private.path(configured, 'images'):
                raise ValueError('CommonsTrainImageOutsideLabelled')
        else:
            path = public_meta.public_image_path(config, value)
        if not path.is_file():
            raise ValueError('MissingExportImage')


def export_dataset(private, name, config_path, test=False):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', name):
        raise ValueError('InvalidExportName')
    with offline():
        config = public_meta.load_export_config(config_path)
        config_hash = public_meta.config_sha(config_path)
        fold = folds.load_plan(config['owner']['fold']) if config['owner'].get('fold') else None
        if fold and test:
            raise folds.FoldConfigNotAllowedForTest
        all_names, class_hash = latest_classes()
        cache = dict(records=[], dropped={}, related={}) if test else public_meta.cached_public(config_path)
        holdout = None if test else load_holdout(private, config)
        holdout_dropped = {}
        commons_train = None
        if config['public'].get('commons_train'):
            # Order: cached public rows, holdout list, frozen Commons TRAIN rows appended, then ONE drop_holdout
            # over the combined list (a holdout-close commons-train row is dropped and counted).
            if test:
                raise ValueError('CommonsTrainNotAllowedForTest')
            if fold:
                raise ValueError('CommonsTrainFoldUnsupported')
            if not holdout:
                raise ValueError('CommonsTrainRequiresHoldout')
            commons_train = load_commons_train(private, config)
            loaded, flickr_dropped = drop_commons_train_val_flickr(commons_train['records'], cache['records'])
            commons_train.update(loaded_images=len(commons_train['records']), flickr_val_dropped=flickr_dropped)
            commons_train['records'] = loaded
            cache['records'] = cache['records'] + loaded
        if holdout:
            before = {r['key'] for r in cache['records']}
            cache['records'], holdout_dropped = drop_holdout(cache['records'], holdout)
            if commons_train:
                kept_keys = {r['key'] for r in cache['records']}
                commons_train['holdout_dropped'] = sum(
                    r['key'] in before and r['key'] not in kept_keys for r in commons_train['records'])
                if commons_train['holdout_dropped']:
                    # init already separated the set from the holdout; a non-zero count means the filters disagree.
                    raise CommonsTrainError('CommonsTrainHoldoutDropped')
        destination = private.path('eval' if test else 'exports', name)
        if destination.exists():
            raise ValueError('ExportExists')
        stage = private.path('.tmp', 'export-' + name)
        private.mkdir('.tmp')
        stage.mkdir(mode=0o700)  # Refuse an existing/incomplete build; never overwrite.
        try:
            with pipeline_lock(private):
                records, snapshots, metadata = snapshot_owner(private, config, test, fold)
                check_forgotten(private, metadata)
                tainted = assert_splits(records, metadata, config, private, test, fold)
            for record in records:
                record['dhash'] = public_meta.dhash(Path(record['image']['file_name']))
            records.extend(cache['records'])
            check_image_paths(private, config, records)
            if fold:
                folds.audit_gate(fold.fold, fold.group_of, records, fold.audit_max_pairs)
            near_counts = Counter()
            records, near = drop_near_duplicates(records, near_counts)
            if not test:
                public_meta.assert_oi_mapping(cache, records)
            counts = write_outputs(private, stage, records, config['classes'],
                                   ('train', 'val', 'test') if fold else ('train', 'val'),
                                   extended=config['public'].get('attribution_extended', False))
            dropped = dict(cache.get('dropped', {}))
            dropped.update(holdout_dropped)
            dropped['near_duplicates'] = dropped.get('near_duplicates', 0) + near
            if fold:
                dropped.update({'near_duplicates_' + key: near_counts[key]
                                for key in ('train_vs_val', 'train_vs_test', 'val_vs_test')})
            stats = dict(counts, dropped=dropped, owner_codes=len(metadata))
            if config.get('exclude_classes_by_home'):
                stats['excluded_class_boxes'] = {
                    code: snapshot['exhaustive_decision'].get('excluded_boxes', 0)
                    for code, snapshot in sorted(snapshots.items())
                    if code in config['exclude_classes_by_home']}
            if commons_train:
                dropped['commons_train_flickr_val'] = commons_train['flickr_val_dropped']
            if len(CLASS_ERAS) > ERA7_INDEX:
                stats['new_class_positives'] = new_class_positives(
                    counts, config['classes'], all_names, ('commons-train',) if commons_train else ())
            private.write_json(stage / 'stats.json', stats)
            codes = fold.fold['split'] if fold else {split: sorted(code for code, meta in metadata.items() if ('val' if test or meta['role'] == 'calibration' or code in config['owner'].get('val_codes', []) else 'train') == split) for split in ('train', 'val')}
            manifest = dict(codes=codes, config_sha256=config_hash, classes_sha256=class_hash,
                            class_list_sha256=hashlib.sha256(json.dumps(config['classes'], separators=(',', ':')).encode()).hexdigest(),
                            classes=config['classes'], class_era=CLASS_ERAS[-1], git_commit=git_commit(),
                            source_sha256={p.name: data.sha256(p) for p in (
                                Path(__file__), Path(public_meta.__file__), Path(__file__).with_name('cli.py'))},
                            seed=config['public']['seed'], owner_snapshots=snapshots,
                            counts=counts, dropped=dropped, related=cache.get('related', {}),
                            public_provenance=cache.get('provenance', {}), tainted=tainted)
            if holdout:
                manifest['public_holdout'] = dict(sha256=holdout['sha256'], entries=holdout['entries'],
                                                  unmatched_entries=holdout['unmatched'])
            if commons_train:
                final = [r for r in records if r['image']['source'] == 'commons-train']
                per_class = counts['class_box_counts']['train'].get('commons-train', Counter())
                manifest['commons_train'] = dict(
                    name=commons_train['name'], labels_sha256=commons_train['labels_sha256'],
                    loaded_images=commons_train['loaded_images'], images=len(final),
                    boxes={n: per_class.get(n, 0) for n in COMMONS_TRAIN_NAMES},
                    licence_counts=dict(sorted(Counter(
                        licence_kind(r['attribution']['licence']) for r in final).items())),
                    holdout_dropped=commons_train['holdout_dropped'],
                    flickr_val_dropped=commons_train['flickr_val_dropped'],
                    near_duplicate_dropped=commons_train['loaded_images'] - commons_train['flickr_val_dropped']
                    - commons_train['holdout_dropped'] - len(final))
            if fold:
                manifest['source_sha256']['folds.py'] = data.sha256(Path(folds.__file__))
                manifest['fold'] = dict(
                    manifest_id=fold.manifest['id'], manifest_sha256=fold.sha256, fold_id=fold.fold['id'],
                    seed=fold.fold['seed'], algorithm=fold.manifest['algorithm'],
                    group_split=fold.fold['group_split'])
            with pipeline_lock(private):
                check_forgotten(private, metadata)
                check_image_paths(private, config, records)
                assert_splits([r for r in records if r['image']['source'] == 'owner'], metadata, config, private, test, fold)
                if test:
                    for meta in metadata.values():
                        data.heldout_check(private, meta['site_id'], data.hashes(meta))
                if destination.exists() or public_meta.config_sha(config_path) != config_hash:
                    raise ValueError('ExportPublicationConflict')
                latest_classes()
                private.write_json(stage / 'export.json', manifest)
                private.mkdir(destination.parent)
                if not test:
                    data_row = dict(run_id='export:' + name, codes=codes,
                                    site_ids=sorted({m['site_id'] for m in metadata.values()}),
                                    video_sha256=sorted({h for m in metadata.values() for h in data.hashes(m)}), created_at=data.now(),
                                    **(dict(fold_id=fold.fold['id'], fold_manifest_sha256=fold.sha256) if fold else {}),
                                    class_era_decisions={code: snapshot['exhaustive_decision'] for code, snapshot in snapshots.items()})
                    private.append_row('runs.jsonl', data_row)
                check_forgotten(private, metadata)
                os.rename(stage, destination)
            return stats
        finally:
            if stage.exists():
                shutil.rmtree(private.check_tree(stage))
