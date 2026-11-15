"""Commons stairs holdout (eval-only): list, review root, review server and eval export.

The Commons test images are hand-labelled for the stairs group only and become `eval/<name>`. They never
become a home, never reach `exports/`, and the trainer refuses them unless it is evaluating. Console output
is counts and hashes only; exceptions carry value-free names.
"""

import hashlib
import json
import re
import shutil
from collections import Counter
from pathlib import Path

from PIL import Image, ImageOps

from . import data, export, public_meta
from .privacy import clear_review_lock, pipeline_lock
from .review_server import Store, serve

NAMES = ['stairs', 'balustrade', 'handrail']
NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}')
# Largest width x height decoded (well under PIL's own decompression-bomb limit, which would otherwise fire mid-run).
MAX_PIXELS = 60_000_000
MIN_BOX_PX = 4  # the export config default
# The Commons manifest's keys (S0, server, 2026-11-16): author, bytes, file, licence, licence_url, roots, sha256,
# source_url (the Commons File: page), split, title. One explicit mapping; the first present key wins.
MANIFEST_FIELDS = dict(file=('file',), title=('title',), author=('author',), author_url=('author_url',),
                       licence=('licence',), sha256=('sha256',), original_url=('source_url',), split=('split',))
FLICKR_SOURCES = ('source_url', 'description')
# 16 of the 155 titles end with the Flickr photo id: "Name (12345678901).jpg".
TITLE_FLICKR = re.compile(r'\((\d{6,})\)\.[A-Za-z0-9]+$')
NOTICE = ('Wikimedia Commons images, evaluation only: never used for training and never shipped.\n'
          'Each image keeps its own licence (CC BY, CC BY-SA or public domain); see ATTRIBUTION.csv.\n')


class CommonsHoldoutError(ValueError):
    """A refusal; the message is a fixed name, never an input value."""


def refuse(reason):
    raise CommonsHoldoutError(reason)


def has_pending(frame):
    """Non-empty pending boxes/classes or a started class addition. Empty lists and `false` are normal."""
    return bool(frame.get('pending_boxes')) or bool(frame.get('pending_classes')) \
        or frame.get('new_classes_started') is True


class HoldoutStore(Store):
    """Review store for the Commons holdout: a save that carries pending suggestions is refused."""

    def compute(self, labels):
        if any(has_pending(frame) for frame in labels['frames'].values()):
            refuse('PendingNotAllowed')
        return super().compute(labels)


def _name(value):
    if not isinstance(value, str) or not NAME.fullmatch(value):
        refuse('InvalidHoldoutName')
    return value


def _first(row, keys):
    return next((row[k] for k in keys if row.get(k) not in (None, '')), None)


def flickr_id(row):
    """The Flickr photo id: the explicit `flickr_id` field, else parsed from the source/description fields."""
    if row.get('flickr_id') not in (None, ''):
        return str(row['flickr_id'])
    for key in FLICKR_SOURCES:
        found = public_meta._flickr(row.get(key))
        if found:
            return found.split(':', 1)[1]
    found = TITLE_FLICKR.search(str(row.get('title') or ''))
    return found[1] if found else None


def read_rows(manifest):
    """Test rows of the Commons manifest, sorted by file name; they must match the files in `test/` exactly."""
    manifest = Path(manifest).expanduser().absolute()
    base, rows = manifest.parent, []
    test_dir = (base / 'test').resolve()
    try:
        raw = [json.loads(line) for line in manifest.read_text().splitlines() if line.strip()]
    except (OSError, ValueError):
        refuse('InvalidCommonsManifest')
    for row in raw:
        mapped = {key: _first(row, keys) for key, keys in MANIFEST_FIELDS.items()}
        if not isinstance(mapped['file'], str):
            refuse('InvalidCommonsManifest')
        if mapped['split'] not in (None, 'test', 'train'):
            refuse('InvalidCommonsManifest')
        if mapped['split'] == 'train':
            continue
        # `file` is relative to the manifest directory, or a bare name inside test/.
        relative = base / mapped['file']
        path = public_meta._safe(relative if relative.exists() else test_dir / mapped['file'], base, exists=True)
        if path.parent != test_dir:
            if mapped['split'] == 'test':
                refuse('CommonsManifestMismatch')  # a test row whose file is outside test/
            continue  # a train row without a split key
        rows.append(dict(mapped, path=path, flickr_id=flickr_id(row)))
    if not test_dir.is_dir():
        refuse('CommonsManifestMismatch')
    files = sorted(p.name for p in test_dir.iterdir() if p.is_file() and not p.name.startswith('.'))
    names = sorted(r['path'].name for r in rows)
    if not rows or names != files or len(set(names)) != len(names):
        refuse('CommonsManifestMismatch')
    return sorted(rows, key=lambda r: r['path'].name), base, data.sha256(manifest)


def holdout_list(private, manifest, out, public_root=None):
    rows, base, _ = read_rows(manifest)
    public = Path(public_root).expanduser().absolute().resolve() if public_root else base.parent.resolve()
    entries = []
    for row in rows:
        if not row['path'].is_relative_to(public):
            refuse('PublicRootMismatch')
        entry = dict(file=row['path'].relative_to(public).as_posix())
        if row['flickr_id']:
            entry['flickr_id'] = row['flickr_id']
        entries.append(entry)
    target = private.path(out)
    if target.exists():
        refuse('HoldoutListExists')
    raw = json.dumps(entries, separators=(',', ':'), allow_nan=False).encode()
    private.mkdir(target.parent)
    with pipeline_lock(private), private.create_file(target, binary=True) as file:
        file.write(raw)
    return dict(entries=len(entries), flickr_ids=sum('flickr_id' in e for e in entries),
                sha256=hashlib.sha256(raw).hexdigest())


def review_root(private, name):
    return private.path('public-review', _name(name))


def review_init(private, name, manifest):
    root = review_root(private, name)
    if root.exists():
        refuse('ReviewRootExists')
    rows, _, manifest_sha = read_rows(manifest)
    # Validate every row before writing anything.
    for row in rows:
        if data.sha256(row['path']) != row['sha256']:
            refuse('SourceShaMismatch')
        export.licence_kind(row['licence'])
        try:
            with Image.open(row['path']) as image:
                width, height = image.size
        except Image.DecompressionBombError:
            refuse('ImageTooLarge')
        if width * height > MAX_PIXELS:
            refuse('ImageTooLarge')
    stage = private.path('.tmp', 'commons-review-' + name)
    private.mkdir('.tmp')
    stage.mkdir(mode=0o700)
    try:
        private.mkdir(stage / 'frames')
        frames, sources = [], {}
        for number, row in enumerate(rows, 1):
            frame_id, file = f'c{number:04d}', f'c{number:04d}.jpg'
            # Bake the orientation: the browser shows EXIF-rotated pixels, the trainer ignores EXIF.
            with Image.open(row['path']) as image:
                baked = ImageOps.exif_transpose(image).convert('RGB')
                with private.create_file(stage / 'frames' / file, binary=True) as handle:
                    baked.save(handle, 'JPEG', quality=92)
            width, height = baked.size
            digest = data.sha256(stage / 'frames' / file)
            frames.append(dict(id=frame_id, file=file, width=width, height=height, time_s=0, video_sha256=digest))
            sources[frame_id] = dict(title=row['title'], author=row['author'], author_url=row['author_url'] or '',
                                     licence=row['licence'], original_url=row['original_url'] or '',
                                     flickr_id=row['flickr_id'], source_sha256=row['sha256'],
                                     baked_sha256=digest, width=width, height=height)
        private.write_json(stage / 'frames.json', dict(frames=frames, keyframes=[f['id'] for f in frames]))
        private.write_json(stage / 'sources.json', sources)
        private.write_json(stage / 'meta.json', dict(kind='public', source='commons', role='test',
                                                    manifest_sha256=manifest_sha, created_at=data.now()))
        private.mkdir(root.parent)
        with pipeline_lock(private):
            if root.exists():
                refuse('ReviewRootExists')
            stage.rename(root)
    finally:
        if stage.exists():
            shutil.rmtree(private.check_tree(stage))
    return dict(name=name, frames=len(frames), manifest_sha256=manifest_sha)


def _check_review(private, root):
    meta = private.read_json(root / 'meta.json')
    if not meta or (meta.get('kind'), meta.get('source'), meta.get('role')) != ('public', 'commons', 'test'):
        refuse('NotACommonsReview')
    if private.path(root / 'prelabels.json').exists() or any(root.glob('teacher-*.json')):
        refuse('PrelabelsPresent')
    return meta


def commons_review(private, name, port=8766):
    names = export.latest_classes()[0][85:88]
    if names != NAMES:
        refuse('UnexpectedClassEra')
    root = review_root(private, name)
    _check_review(private, root)
    serve(private, root, names, port, store_cls=HoldoutStore)


def _attribution(source):
    return dict(licence=source['licence'], author=source['author'], author_url=source.get('author_url') or '',
                original_url=source.get('original_url') or '', title=source['title'])


def commons_eval(private, name, review):
    _name(name)
    root = private.path('public-review', review) if NAME.fullmatch(review) else private.path(Path(review).expanduser().absolute())
    if root.parent != private.path('public-review'):
        refuse('NotACommonsReview')
    # One lock for the whole export: the labels cannot change under it, and a live review (a running PID) is refused.
    with pipeline_lock(private):
        clear_review_lock(private, root)
        return _eval(private, name, root)


def _eval(private, name, root):
    _check_review(private, root)
    manifest = private.read_json(root / 'frames.json')
    sources = private.read_json(root / 'sources.json')
    record = private.read_json(root / 'labels.json')
    if not record:
        refuse('ReviewNotFinished')
    labels = record['labels']
    if labels['finished'] is not True or labels['inventory_done'] is not True:
        refuse('ReviewNotFinished')
    # Dropped frames are gone from frames.json and labels but stay in sources.json; the three must agree.
    try:
        dropped = {row['frame_id'] for row in private.read_json(root / 'dropped.json', default=[])}
    except (KeyError, TypeError):
        refuse('ReviewSourcesMismatch')
    ids = [f['id'] for f in manifest['frames']]
    if (set(ids) != set(manifest['keyframes']) or set(ids) != set(labels['frames']) or len(set(ids)) != len(ids)
            or dropped & set(ids) or set(sources) != set(ids) | dropped):
        refuse('ReviewSourcesMismatch')
    classes, classes_sha = export.latest_classes()
    if len(classes) != 88 or classes[85:88] != NAMES:
        refuse('UnexpectedClassEra')
    category = {c: classes.index(c) + 1 for c in NAMES}
    inventory = {o['id']: o['class'] for o in labels['objects']}
    destination = private.path('eval', name)
    if destination.exists():
        refuse('EvalExists')
    images_dir = private.path('eval', name, 'images')  # the final location; file_name never points at the stage
    records, files = [], {}
    for meta in sorted(manifest['frames'], key=lambda f: f['id']):
        key, frame, source = meta['id'], labels['frames'][meta['id']], sources[meta['id']]
        if (frame['reviewed'] is not True or frame['exhaustive'] is not True
                or sorted(frame['exhaustive_classes']) != sorted(NAMES)):
            refuse('FrameNotExhaustive')
        if has_pending(frame):
            refuse('PendingNotAllowed')
        path = private.path(root / 'frames' / meta['file'])
        if (path.parent != private.path(root / 'frames') or not path.is_file()
                or not meta['video_sha256'] == source['baked_sha256'] == data.sha256(path)
                or (source['width'], source['height']) != (meta['width'], meta['height'])):
            refuse('BakedShaMismatch')
        width, height = meta['width'], meta['height']
        image = dict(file_name=str(private.path(images_dir / meta['file'])), width=width, height=height,
                     source='commons', frame_id=key, exhaustive_category_ids=sorted(category.values()),
                     ignore_regions=[])
        for region in frame['ignore_regions']:
            bounds = export.clamp(region, width, height)
            if bounds:
                image['ignore_regions'].append(dict(bbox=bounds, category_id=None))
        annotations, identities = [], set()
        for box in frame['boxes']:
            if box['origin'] != 'owner':
                refuse('NonOwnerBox')
            if box['accepted'] is not True or box['class'] not in category:
                refuse('UnacceptedBox')
            bounds = export.clamp(box['box'], width, height)
            if not bounds:
                continue
            x1, y1, x2, y2 = bounds
            if box['ignore'] or min(x2 - x1, y2 - y1) < MIN_BOX_PX:
                image['ignore_regions'].append(dict(bbox=bounds, category_id=category[box['class']]))
                continue
            instance = box.get('instance_id')
            if not instance or inventory.get(instance) != box['class']:
                refuse('ObjectIdentityRequired')
            if instance in identities:  # one box per physical object within an image (as export-test)
                refuse('PhysicalIdentityRequired')
            identities.add(instance)
            annotations.append(dict(category_id=category[box['class']], bbox=[x1, y1, x2 - x1, y2 - y1],
                                    area=(x2 - x1) * (y2 - y1), iscrowd=0, origin='owner', background=False,
                                    instance_id=instance))
        records.append(dict(key=key, split='val', image=image, annotations=annotations,
                            attribution=_attribution(source)))
        files[meta['file']] = (path, source['baked_sha256'])
    stage = private.path('.tmp', 'commons-eval-' + name)
    private.mkdir('.tmp')
    stage.mkdir(mode=0o700)  # refuse an existing/incomplete build; never overwrite
    try:
        private.mkdir(stage / 'images')
        for file, (path, _) in files.items():
            with private.create_file(stage / 'images' / file, binary=True) as handle:
                handle.write(path.read_bytes())
        counts = export.write_outputs(private, stage, records, classes, ('val',))
        private.write_text(stage / 'NOTICE.txt', NOTICE)
        with private.create_file(stage / 'sources.json', binary=True) as handle:
            handle.write(private.path(root / 'sources.json').read_bytes())
        val_sha, sources_sha = data.sha256(stage / 'val.json'), data.sha256(stage / 'sources.json')
        per_class = counts['class_box_counts']['val'].get('commons', Counter())
        ignores = Counter(next((n for n, c in category.items() if c == r['category_id']), 'frame')
                          for rec in records for r in rec['image']['ignore_regions'])
        summary = dict(name=name, images=len(records), boxes={n: per_class.get(n, 0) for n in NAMES},
                       ignore_regions={n: ignores.get(n, 0) for n in (*NAMES, 'frame')},
                       images_without_objects=sum(not rec['annotations'] for rec in records),
                       dropped=len(dropped), val_sha256=val_sha, sources_sha256=sources_sha)
        private.write_json(stage / 'holdout.json', dict(summary, created_at=data.now()))
        # data.forget walks eval/*/export.json['codes']; the holdout belongs to no home.
        private.write_json(stage / 'export.json', dict(
            codes=dict(val=[]), kind='commons-holdout', classes_sha256=classes_sha,
            class_list_sha256=hashlib.sha256(json.dumps(classes, separators=(',', ':')).encode()).hexdigest(),
            git_commit=export.git_commit(),
            source_sha256={p.name: data.sha256(p) for p in (
                Path(__file__), Path(export.__file__), Path(public_meta.__file__),
                Path(__file__).with_name('cli.py'))},
            val_sha256=val_sha, sources_sha256=sources_sha, counts=counts, created_at=data.now()))
        if destination.exists():
            refuse('EvalExists')
        private.mkdir(destination.parent)
        stage.rename(destination)
    finally:
        if stage.exists():
            shutil.rmtree(private.check_tree(stage))
    # The rename is the publication: check the images where the trainer will read them.
    for row in records:
        path = Path(row['image']['file_name'])
        if not path.is_file() or data.sha256(path) != files[path.name][1]:
            shutil.rmtree(private.check_tree(destination))
            refuse('PublishedImageMissing')
    return summary


def cli(private, args):
    command = args.public_command
    if command == 'commons-holdout-list':
        return holdout_list(private, args.manifest, args.out, args.public_root)
    if command == 'commons-review-init':
        return review_init(private, args.name, args.manifest)
    if command == 'commons-review':
        return commons_review(private, args.name, args.port)
    if command == 'commons-eval':
        return commons_eval(private, args.name, args.review)
    raise ValueError('UnknownCommand')
