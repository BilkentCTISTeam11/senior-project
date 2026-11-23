"""Offline, conservative public annotation preparation. Only fetch_meta uses the network.

The cache contains public metadata only. Nothing in this module opens a private root.
All exceptions crossing the command boundary are deliberately value-free.
"""

import csv
import hashlib
import json
import math
import os
import random
import re
import secrets
import urllib.request
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

import yaml
from PIL import Image, ImageOps

from .folds import FoldError, FoldWithValCodes, valid_spec

RELATED_FILE = Path(__file__).with_name('related-classes.json')
PUBLIC_DOWNLOADS = {
    **{f'{split}-annotations-human-imagelabels-boxable.csv':
       f'https://storage.googleapis.com/openimages/v5/{split}-annotations-human-imagelabels-boxable.csv'
       for split in ('train', 'validation', 'test')},
    'bbox_labels_600_hierarchy.json':
        'https://storage.googleapis.com/openimages/2018_04/bbox_labels_600_hierarchy.json',
}
CACHE_VERSION = 2
ERA9_KEYS = ('related', 'class_map', 'pin_selection', 'new_rows', 'train_new_cap', 'attribution_extended')


def _cache_version(config):
    """Legacy configs keep version 2 (their caches stay valid); era9 configs use 3 because `_build` changed."""
    return 3 if any(key in config['public'] for key in ERA9_KEYS) else CACHE_VERSION


class PublicMetadataError(ValueError):
    """Counts-only command error; no input values are interpolated."""


def _safe(path, root, *, exists=False):
    path, root = Path(path).absolute(), Path(root).absolute()
    if not path.is_relative_to(root):
        raise PublicMetadataError('PublicPathOutsideRoot')
    if any(p.is_symlink() for p in (path, *path.parents)):
        raise PublicMetadataError('PublicSymlinkPath')
    resolved = path.resolve(strict=exists)
    if not resolved.is_relative_to(root.resolve()):
        raise PublicMetadataError('PublicPathOutsideRoot')
    return resolved


def _json(path):
    with Path(path).open() as stream:
        return json.load(stream)


def _atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.name}-{secrets.token_hex(8)}.tmp')
    try:
        with temp.open('x') as stream:
            json.dump(value, stream, separators=(',', ':'), allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _sha(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def config_sha(path):
    return _sha(Path(path).expanduser())


def load_export_config(path):
    try:
        config = yaml.safe_load(Path(path).expanduser().read_text())
        if not isinstance(config, dict):
            raise ValueError
        if set(config) - {'classes', 'owner', 'public', 'exclude_origins', 'min_box_px', 'strict_scope',
                              'pass2_doubts', 'exclude_classes_by_home'}:
            raise ValueError
        classes = config['classes']
        known = _json(Path(__file__).with_name('classes.json'))['classes']
        if (not isinstance(classes, list) or not classes or
                any(not isinstance(c, str) or c not in known for c in classes) or
                len(classes) != len(set(classes))):
            raise ValueError
        owner = config.setdefault('owner', {})
        if not isinstance(owner, dict):
            raise ValueError
        owner.setdefault('codes', 'all-finished')
        owner.setdefault('val_codes', [])
        owner.setdefault('m01_all_frames_rechecked', False)
        for key in ('codes', 'val_codes'):
            value = owner[key]
            if key == 'codes' and (value == 'all-finished' or (value == 'fold' and 'fold' in owner)):
                continue
            if (not isinstance(value, list) or any(not isinstance(v, str) or
                    not re.fullmatch(r'[A-Z][0-9]{2,}', v) for v in value) or
                    len(value) != len(set(value))):
                raise ValueError
        if not isinstance(owner['m01_all_frames_rechecked'], bool):
            raise ValueError
        if 'fold' in owner:
            if owner['val_codes']:
                raise FoldWithValCodes
            if owner['codes'] not in ('all-finished', 'fold') or not valid_spec(owner['fold']):
                raise ValueError
            owner['codes'] = 'fold'
        elif owner['codes'] == 'fold':
            raise ValueError
        public = config.setdefault('public', {})
        if not isinstance(public, dict):
            raise ValueError
        public.setdefault('manifest', '~/renoda/data/public/manifest.jsonl')
        for key, default in (('train_total_cap', 40000), ('train_per_class_cap', 6000),
                             ('seed', 20261017)):
            public.setdefault(key, default)
            if type(public[key]) is not int or public[key] < 0:
                raise ValueError
        if not isinstance(public['manifest'], str) or not public['manifest']:
            raise ValueError
        if set(public) - {'manifest', 'train_total_cap', 'train_per_class_cap', 'seed', 'holdout_dhashes',
                              'commons_train', 'related', 'class_map', 'pin_selection', 'new_rows',
                              'train_new_cap', 'attribution_extended'}:
            raise ValueError
        # era9 keys: all optional, defaults are the legacy paths/behaviour (era7/era8/era8b stay byte-identical).
        for key in ('related', 'class_map', 'pin_selection', 'new_rows'):
            if key in public:
                _config_path(public[key])
        if 'related' in public and '/' not in public['related'] and not public['related'].endswith('.json'):
            raise ValueError
        pin = [key in public for key in ('pin_selection', 'new_rows', 'train_new_cap')]
        if any(pin) and not all(pin):
            raise ValueError  # pin mode needs all three keys together
        if 'train_new_cap' in public and (type(public['train_new_cap']) is not int or public['train_new_cap'] <= 0):
            raise ValueError
        if 'attribution_extended' in public and type(public['attribution_extended']) is not bool:
            raise ValueError
        if 'holdout_dhashes' in public and (not isinstance(public['holdout_dhashes'], str)
                                            or not public['holdout_dhashes']):
            raise ValueError
        if 'commons_train' in public:
            # private-relative `public-labelled/<name>` (never eval/ or exports/); needs the holdout filter too.
            if (not isinstance(public['commons_train'], str)
                    or not re.fullmatch(r'public-labelled/[A-Za-z0-9][A-Za-z0-9_-]{0,79}', public['commons_train'])
                    or 'holdout_dhashes' not in public):
                raise ValueError
        config.setdefault('exclude_origins', [])
        if (not isinstance(config['exclude_origins'], list) or
                any(v not in ('owner', 'teacher', 'teacher-corrected')
                    for v in config['exclude_origins'])):
            raise ValueError
        config.setdefault('strict_scope', False)
        if type(config['strict_scope']) is not bool:
            raise ValueError
        if 'pass2_doubts' in config and (not isinstance(config['pass2_doubts'], str)
                                         or not config['pass2_doubts']):
            raise ValueError
        if 'exclude_classes_by_home' in config:
            # {home code: [class names]}: those classes are neither negatives nor positives in that home.
            excluded = config['exclude_classes_by_home']
            if not isinstance(excluded, dict) or any(
                    not isinstance(code, str) or not re.fullmatch(r'[A-Z][0-9]{2,}', code)
                    or not isinstance(names, list) or not names or len(names) != len(set(names))
                    or any(not isinstance(n, str) or n not in known for n in names)
                    for code, names in excluded.items()):
                raise ValueError
        config.setdefault('min_box_px', 4)
        if (type(config['min_box_px']) not in (int, float) or
                not math.isfinite(config['min_box_px']) or config['min_box_px'] <= 0):
            raise ValueError
        return config
    except FoldError:
        raise
    except (OSError, ValueError, TypeError, KeyError, yaml.YAMLError):
        raise PublicMetadataError('InvalidExportConfig') from None


def _config_path(value):
    # A relative path inside the public root (or, for `related`, a bare package file name); never absolute, no `..`.
    if (not isinstance(value, str) or not value or value.startswith(('/', '~')) or '\\' in value
            or any(part in ('', '.', '..') for part in value.split('/'))):
        raise ValueError


def public_root(config):
    return Path(config['public']['manifest']).expanduser().absolute().parent


def public_image_path(config, path):
    path = _safe(path, public_root(config) / 'images', exists=True)
    if not path.is_file():
        raise PublicMetadataError('MissingPublicImage')
    return path


def header_info(path, formats=None):
    """Stored pixel dimensions and EXIF orientation, without decoding/rotating pixels."""
    with Image.open(path, formats=formats) as image:
        return image.width, image.height, image.getexif().get(274, 1)


def dhash(path, transpose=False, formats=None):
    """64-bit dHash of stored pixels, deliberately without EXIF transpose (only holdout checks opt in).

    `path` may be a file object; `formats` (e.g. ['JPEG']) restricts the decoders (era9 code on downloaded files)."""
    with Image.open(path, formats=formats) as image:
        if transpose:
            image = ImageOps.exif_transpose(image)
        pixels = image.convert('L').resize((9, 8), Image.Resampling.LANCZOS).tobytes()
    result = 0
    for y in range(8):
        for x in range(8):
            result = (result << 1) | (pixels[y * 9 + x] > pixels[y * 9 + x + 1])
    return result


def fetch_meta(root=None):
    """Resume public downloads, validating completed files against the public journal."""
    root = Path(root or '~/renoda/data/public').expanduser().absolute()
    downloads = _safe(root / 'meta/downloads', root)
    journal = _safe(root / 'meta/results/download-manifest.json', root)
    downloads.mkdir(parents=True, exist_ok=True)
    rows = _json(journal) if journal.exists() else []
    if not isinstance(rows, list):
        raise PublicMetadataError('InvalidDownloadManifest')
    added = skipped = 0
    for name, url in PUBLIC_DOWNLOADS.items():
        target = _safe(downloads / name, root)
        existing = next((row for row in reversed(rows)
                         if row.get('file') == name and row.get('url') == url), None)
        if (existing and target.is_file() and target.stat().st_size == existing.get('bytes') and
                _sha(target) == existing.get('sha256')):
            skipped += 1
            continue
        part = _safe(target.with_suffix(target.suffix + '.part'), root)
        offset = part.stat().st_size if part.exists() else 0
        request = urllib.request.Request(url, headers={'Range': f'bytes={offset}-'} if offset else {})
        with urllib.request.urlopen(request, timeout=90) as response:
            resumed = offset > 0 and response.status == 206
            total = None
            if response.status == 206:
                match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', response.headers.get('Content-Range', ''))
                if not match:
                    raise PublicMetadataError('InvalidDownloadRange')
                first, last, total = map(int, match.groups())
                if first != offset or last < first or last >= total:
                    raise PublicMetadataError('InvalidDownloadRange')
                resumed = offset > 0
            if offset and not resumed:
                offset = 0
            with part.open('ab' if resumed else 'wb') as stream:
                copied = 0
                while chunk := response.read(1024 * 1024):
                    stream.write(chunk)
                    copied += len(chunk)
                stream.flush()
                os.fsync(stream.fileno())
            expected = response.headers.get('Content-Length')
            if expected is not None and copied != int(expected):
                raise PublicMetadataError('IncompleteMetadataDownload')
            if total is not None and (copied != last - first + 1 or part.stat().st_size != total):
                raise PublicMetadataError('IncompleteMetadataDownload')
            mime = response.headers.get_content_type()
        # Parse before publishing; never mistake an HTML error page for metadata.
        if name.endswith('.json'):
            _json(part)
        else:
            with part.open(newline='') as stream:
                columns = next(csv.reader(stream), [])
            if not {'ImageID', 'LabelName', 'Confidence'}.issubset(columns):
                raise PublicMetadataError('InvalidMetadataDownload')
        os.replace(part, target)
        rows.append({'bytes': target.stat().st_size, 'file': name, 'mime': mime,
                     'sha256': _sha(target), 'url': url})
        _atomic_json(journal, rows)
        added += 1
    return {'downloaded': added, 'cached': skipped}


STAIRS_MID = '/m/01lynh'
OI_SPLITS = ('train', 'validation', 'test')


def build_stairs_manifest(root=None, source=None, out=None, *, rows_out=None, dry_run=False,
                          skip_missing=False, label=STAIRS_MID):
    """Write a NEW manifest = every row of `source` plus Open Images rows for images with `label` boxes.

    Reads only local metadata (oi-<split>-boxes.csv and oi-<split>-images.csv under meta/downloads); it never
    downloads, never touches the source manifest and refuses to overwrite its output. New rows use the pool's
    Open Images schema (url, licence, author, author_url, original_url from OriginalLandingURL, title, rotation,
    display-name classes). Only CC BY 2.0 images with zero rotation are kept; the rest are dropped and counted,
    as are images already in `source` (by normalized key).

    `rows_out` writes ONLY the new rows, without checking images on disk: a fetch manifest for the existing
    downloader. The full build (`out`) requires every new row's image to be on disk
    (images/<source>/<split>/<id>.jpg, <source> as in the existing Open Images rows) unless `skip_missing`
    drops those rows. A dry run writes nothing and only reports counts.
    """
    root = Path(root or '~/renoda/data/public').expanduser().absolute()
    source = _safe(Path(source) if source else root / 'manifest.jsonl', root, exists=True)
    if rows_out and out:
        raise PublicMetadataError('ConflictingOutputs')
    if rows_out:
        out = _safe(Path(rows_out), root)
    else:
        out = _safe(Path(out) if out else root / 'manifest-era8.jsonl', root)
    if out == source or out.exists():
        raise PublicMetadataError('ManifestExists')
    existing, keys, spellings, fields = [], set(), Counter(), set()
    with source.open() as stream:
        for line in stream:
            if not line.strip():
                raise PublicMetadataError('BlankManifestLine')
            row = json.loads(line)
            key = f'{_source(row["source"])}:{row["split"]}:{row["id"]}'
            if key in keys:
                raise PublicMetadataError('DuplicatePublicImage')
            keys.add(key)
            existing.append(line.rstrip('\n'))
            if _source(row['source']) == 'openimages':
                spellings[row['source']] += 1
                fields.update(row)
    if len(spellings) > 1:
        raise PublicMetadataError('MixedOISourceSpelling')
    # New rows reuse the existing Open Images spelling: it names the images/<source>/ directory.
    spelling = next(iter(spellings), 'openimages')
    counts = Counter()
    rows = []
    for split in OI_SPLITS:
        ids = {row['ImageID'] for row in _csv(_metadata_path(root, f'oi-{split}-boxes.csv'),
                                              ['ImageID', 'LabelName']) if row['LabelName'] == label}
        found = set()
        for row in _csv(_metadata_path(root, f'oi-{split}-images.csv'),
                        ['ImageID', 'OriginalLandingURL', 'License', 'Author', 'AuthorProfileURL', 'Title',
                         'Rotation']):
            image_id = row['ImageID']
            if image_id not in ids:
                continue
            found.add(image_id)
            counts[f'stairs_images_{split}'] += 1
            if f'openimages:{split}:{image_id}' in keys:
                counts['already_in_manifest'] += 1
                continue
            # Same rule as the existing pool: CC BY 2.0 only (no BY-SA, NC or ND).
            if row['License'].rstrip('/') != 'https://creativecommons.org/licenses/by/2.0':
                counts['dropped_licence'] += 1
                continue
            if row['Rotation'].strip() not in ('', '0', '0.0'):
                counts['dropped_rotation'] += 1
                continue
            if not rows_out and not (root / 'images' / spelling / split / f'{image_id}.jpg').is_file():
                counts['missing_images'] += 1
                if skip_missing:
                    continue
            rows.append({'source': spelling, 'split': split, 'id': image_id,
                         'url': f'https://open-images-dataset.s3.amazonaws.com/{split}/{image_id}.jpg',
                         'classes': ['Stairs'], 'licence': row['License'], 'author': row['Author'],
                         'author_url': row['AuthorProfileURL'], 'original_url': row['OriginalLandingURL'],
                         'title': row['Title'], 'rotation': row['Rotation']})
        if found != ids:
            raise PublicMetadataError('MissingOIImageMetadata')
    result = dict(counts, existing_rows=len(existing), added_rows=len(rows), written=False,
                  source_sha256=_sha(source), oi_source=spelling, existing_oi_fields=sorted(fields))
    if counts['missing_images'] and not skip_missing and not dry_run:
        raise PublicMetadataError('MissingPublicImage')
    if dry_run:
        return result
    lines = [json.dumps(row, separators=(',', ':'), sort_keys=True) for row in sorted(
        rows, key=lambda r: (r['split'], r['id']))]
    text = ''.join(line + '\n' for line in ([] if rows_out else existing) + lines)
    temp = out.with_name(f'.{out.name}-{secrets.token_hex(8)}.tmp')
    try:
        with temp.open('x') as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temp, out)  # Atomic and exclusive: a concurrent or earlier output is never replaced.
    except FileExistsError:
        raise PublicMetadataError('ManifestExists') from None
    finally:
        temp.unlink(missing_ok=True)
    return dict(result, written=True, **{'rows_sha256' if rows_out else 'manifest_sha256': _sha(out)})


def _source(value):
    source = str(value).lower()
    if source in ('oi', 'openimages', 'open_images'):
        return 'openimages'
    if source == 'lvis':
        return 'lvis'
    raise PublicMetadataError('UnknownPublicSource')


def _ids(values):
    if values is None:
        return []
    if not isinstance(values, list):
        raise PublicMetadataError('InvalidClassMap')
    output = []
    for value in values:
        if isinstance(value, dict):
            value = value.get('id', value.get('label_id', value.get('name')))
        if not isinstance(value, (str, int)) or isinstance(value, bool):
            raise PublicMetadataError('InvalidClassMap')
        output.append(str(value))
    return output


def _resolve_oi(mapped, proxies, lookup, fallback):
    if not isinstance(lookup, dict):
        raise PublicMetadataError('UnknownOIMapping')
    lookup = dict(lookup)

    def is_mid(value):
        return isinstance(value, str) and re.fullmatch(r'/(?:m|g)/[A-Za-z0-9_]+', value)

    names = {value for table in (mapped, proxies) for row in table.values()
             for value in row['openimages'] if not is_mid(value)}
    if names - lookup.keys() and fallback is not None:
        csv_lookup = {}
        with fallback.open(encoding='utf-8-sig', newline='') as stream:
            for index, row in enumerate(csv.reader(stream)):
                if index == 0 and row == ['LabelName', 'DisplayName']:
                    continue
                if len(row) != 2 or not is_mid(row[0]) or not row[1]:
                    raise PublicMetadataError('UnknownOIMapping')
                mid, name = row
                if name in csv_lookup and csv_lookup[name] != mid:
                    raise PublicMetadataError('UnknownOIMapping')
                csv_lookup[name] = mid
        # The class-map is authoritative; CSV fills missing names only.
        lookup = {**csv_lookup, **lookup}
    for table in (mapped, proxies):
        for row in table.values():
            names = row['openimages']
            if table is mapped:
                row['openimages_names'] = list(names)
            mids = [value if is_mid(value) else lookup.get(value) for value in names]
            if any(not is_mid(mid) for mid in mids):
                raise PublicMetadataError('UnknownOIMapping')
            row['openimages'] = mids


def _mapping(path, classes, oi_classes=None):
    raw = _json(path)
    rows = raw.get('classes', raw)
    if isinstance(rows, list):
        rows = {row.get('key', row.get('class')): row for row in rows}
    if not isinstance(rows, dict):
        raise PublicMetadataError('InvalidClassMap')
    known = _json(Path(__file__).with_name('classes.json'))['classes']
    if not set(rows) & set(known):
        raise PublicMetadataError('UnknownClassMapSchema')
    mapped, proxies = {}, {}
    for name in classes:
        row = rows.get(name, {})
        if not isinstance(row, dict):
            raise PublicMetadataError('InvalidClassMap')
        mapped[name] = {}
        proxies[name] = {}
        for source, aliases in (('openimages', ('OI', 'oi', 'openimages')),
                                ('lvis', ('LVIS', 'lvis'))):
            value = next((row[k] for k in aliases if k in row), [])
            mapped[name][source] = _ids(value)
            proxy = row.get('proxies', {})
            if isinstance(proxy, dict):
                value = next((proxy[k] for k in aliases if k in proxy), [])
            elif isinstance(proxy, list):
                value = [p for p in proxy if isinstance(p, dict) and
                         str(p.get('source', '')).lower() in [k.lower() for k in aliases]]
            else:
                raise PublicMetadataError('InvalidClassMap')
            proxies[name][source] = _ids(value)
    _resolve_oi(mapped, proxies, raw.get('OI_ids', {}), oi_classes)
    return mapped, proxies


def _metadata_path(root, *names):
    for name in names:
        path = _safe(root / 'meta/downloads' / name, root)
        if path.is_file():
            return path
    raise PublicMetadataError('MissingPublicMetadata')


def _image_path(root, row):
    images = _safe(root / 'images', root, exists=True)
    if 'file_name' in row or 'file' in row:
        value = Path(row.get('file_name', row.get('file')))
        candidate = value if value.is_absolute() else images / value
    else:
        parts = [str(row[k]) for k in ('source', 'split', 'id')]
        if any('/' in p or '\\' in p or p in ('', '.', '..') for p in parts):
            raise PublicMetadataError('InvalidPublicImageKey')
        candidate = images / parts[0] / parts[1] / (parts[2] + '.jpg')
    path = _safe(candidate, images, exists=True)
    if not path.is_file():
        raise PublicMetadataError('MissingPublicImage')
    return path


def _csv(path, required):
    with path.open(newline='') as stream:
        reader = csv.DictReader(stream)
        if not set(required).issubset(reader.fieldnames or []):
            raise PublicMetadataError('InvalidMetadataColumns')
        yield from reader


def _hierarchy(path):
    links = defaultdict(set)

    def visit(node, parents=()):
        label = node['LabelName']
        for parent in parents:
            links[label].add(parent)
            links[parent].add(label)
        for child in node.get('Subcategory', []):
            visit(child, (*parents, label))
    visit(_json(path))
    return links


def _box(record, xyxy, category, minimum, *, ignore=False):
    width, height = record['image']['width'], record['image']['height']
    if len(xyxy) != 4 or any(not math.isfinite(v) for v in xyxy):
        raise PublicMetadataError('InvalidPublicBox')
    x1, y1, x2, y2 = xyxy
    x1, y1, x2, y2 = max(0, x1), max(0, y1), min(width, x2), min(height, y2)
    if x2 <= x1 or y2 <= y1:
        return False
    if ignore or x2 - x1 < minimum or y2 - y1 < minimum:
        record['image']['ignore_regions'].append({'bbox': [x1, y1, x2, y2],
                                                  'category_id': category})
    else:
        record['annotations'].append({'category_id': category,
                                      'bbox': [x1, y1, x2 - x1, y2 - y1],
                                      'area': (x2 - x1) * (y2 - y1), 'iscrowd': 0,
                                      'origin': 'public', 'background': False})
    return True


def _flickr(value):
    match = re.search(r'(?:flickr\.com/photos/[^/]+/|staticflickr\.com/[^/]+/)([0-9]+)',
                      str(value or ''))
    return 'flickr:' + match.group(1) if match else None


def _flickr_user(value):
    """Flickr user path component from a photo (`/photos/<user>/`) or profile (`/people/<user>/`) URL."""
    match = re.search(r'flickr\.com/(?:photos|people)/([^/?#\s]+)', str(value or ''))
    return match.group(1).lower() if match else None


def _load_lvis(path):
    if path.suffix != '.zip':
        return _json(path)
    with zipfile.ZipFile(path) as archive:
        members = [name for name in archive.namelist() if name.endswith('.json')]
        if len(members) != 1:
            raise PublicMetadataError('InvalidLVISArchive')
        with archive.open(members[0]) as stream:
            return json.load(stream)


def _resolve_lvis(ids, categories):
    lookup = {}
    for row in categories:
        for value in (row['id'], row.get('name'), row.get('synset')):
            if value is not None:
                lookup[str(value)] = row['id']
    output = set()
    for value in ids:
        if value not in lookup:
            raise PublicMetadataError('UnknownLVISMapping')
        output.add(lookup[value])
    return output


def _oi(records, split, paths, mapped, proxies, classes, hierarchy, minimum):
    inverse, ignores = defaultdict(set), defaultdict(set)
    all_mapped = {label for row in mapped.values() for label in row['openimages']}
    for category, name in enumerate(classes, 1):
        for label in mapped[name]['openimages']:
            inverse[label].add(category)
            for relative in hierarchy[label] - all_mapped:
                ignores[relative].add(category)
        for label in proxies[name]['openimages']:
            ignores[label].add(category)
    box_counts, verified = Counter(), defaultdict(dict)
    for row in _csv(paths[f'oi-{split}-boxes'],
                    ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin', 'YMax',
                     'IsGroupOf', 'IsDepiction', 'IsInside']):
        record = records.get(str(row['ImageID']))
        label = row['LabelName']
        if record is None or label not in inverse and label not in ignores:
            continue
        width, height = record['image']['width'], record['image']['height']
        box = [float(row['XMin']) * width, float(row['YMin']) * height,
               float(row['XMax']) * width, float(row['YMax']) * height]
        usable = False
        for category in inverse[label]:
            usable |= _box(record, box, category, minimum,
                           ignore=any(float(row[k]) != 0 for k in
                                      ('IsGroupOf', 'IsDepiction', 'IsInside')))
        for category in ignores[label] - inverse[label]:
            usable |= _box(record, box, category, minimum, ignore=True)
        if usable:
            box_counts[(str(row['ImageID']), label)] += 1
    for row in _csv(paths[f'oi-{split}-verified'], ['ImageID', 'LabelName', 'Confidence']):
        image_id, label = str(row['ImageID']), row['LabelName']
        if image_id in records and label in inverse:
            confidence = float(row['Confidence'])
            if confidence not in (0, 1):
                raise PublicMetadataError('InvalidVerifiedConfidence')
            if label in verified[image_id] and verified[image_id][label] != confidence:
                raise PublicMetadataError('ConflictingVerifiedLabels')
            verified[image_id][label] = confidence
    seen_images = set()
    for row in _csv(paths[f'oi-{split}-images'], ['ImageID', 'OriginalMD5']):
        record = records.get(str(row['ImageID']))
        if record:
            seen_images.add(str(row['ImageID']))
            if row['OriginalMD5']:
                record['group_keys'].append('md5:' + row['OriginalMD5'])
            else:
                raise PublicMetadataError('MissingOIGroupingMetadata')
    if seen_images != set(records):
        raise PublicMetadataError('MissingOIImageMetadata')
    for image_id, record in records.items():
        for category, name in enumerate(classes, 1):
            labels = mapped[name]['openimages']
            if labels and all(label in verified[image_id] and
                              (verified[image_id][label] == 0 or box_counts[(image_id, label)] > 0)
                              for label in labels):
                record['image']['exhaustive_category_ids'].append(category)


def _lvis(records, path, mapped, proxies, classes, related, minimum):
    dataset = _load_lvis(path)
    categories = dataset['categories']
    positive, ignore = defaultdict(set), defaultdict(set)
    required, related_ids = {}, {}
    names = {str(row.get('name')): row['id'] for row in categories}
    for category, name in enumerate(classes, 1):
        required[category] = _resolve_lvis(mapped[name]['lvis'], categories)
        related_ids[category] = {names[v] for v in related['classes'].get(name, []) if v in names}
        for value in required[category]:
            positive[value].add(category)
        for value in related_ids[category] | _resolve_lvis(proxies[name]['lvis'], categories):
            ignore[value].add(category)
    annotated, related_seen = defaultdict(set), defaultdict(set)
    for annotation in dataset['annotations']:
        image_id, source_category = str(annotation['image_id']), annotation['category_id']
        record = records.get(image_id)
        if record is None:
            continue
        annotated[image_id].add(source_category)
        for category, values in related_ids.items():
            if source_category in values:
                related_seen[image_id].add(category)
        x, y, width, height = annotation['bbox']
        box = [float(x), float(y), float(x + width), float(y + height)]
        for category in positive[source_category] - ignore[source_category]:
            _box(record, box, category, minimum)
        for category in ignore[source_category]:
            _box(record, box, category, minimum, ignore=True)
    seen_images = set()
    for image in dataset['images']:
        image_id = str(image['id'])
        record = records.get(image_id)
        if record is None:
            continue
        seen_images.add(image_id)
        negative = set(image['neg_category_ids'])
        nonexhaustive = set(image['not_exhaustive_category_ids'])
        for category, labels in required.items():
            if (labels and category not in related_seen[image_id] and
                    all(label in negative or (label in annotated[image_id] and
                                             label not in nonexhaustive) for label in labels)):
                record['image']['exhaustive_category_ids'].append(category)
    if seen_images != set(records):
        raise PublicMetadataError('MissingLVISImageMetadata')


def _drop_flickr(records):
    parents = {}

    def find(value):
        parents.setdefault(value, value)
        while parents[value] != value:
            parents[value] = parents[parents[value]]
            value = parents[value]
        return value

    for record in records:
        for group in record['group_keys']:
            parents[find(group)] = find(record['key'])
    val = {find(r['key']) for r in records if r['split'] == 'val'}
    kept = [r for r in records if r['split'] == 'val' or find(r['key']) not in val]
    return kept, len(records) - len(kept)


def _select_pass(train, cap, per_class, seed):
    """The era8b rarest-first selection over `train` with its own counts; returns (selected, counts)."""
    train = sorted(train, key=lambda r: r['key'])
    random.Random(seed).shuffle(train)
    availability = Counter(a['category_id'] for r in train for a in r['annotations'])
    counts, selected = Counter(), {}
    for category in sorted(availability, key=lambda c: (availability[c], c)):
        for record in train:
            if len(selected) >= cap or counts[category] >= per_class:
                break
            if record['key'] in selected:
                continue
            boxes = Counter(a['category_id'] for a in record['annotations'])
            if not boxes[category]:
                continue
            # Enforce the cap for every class on a multi-class image; never silently truncate boxes.
            if any(counts[c] + n > per_class for c, n in boxes.items()):
                continue
            selected[record['key']] = record
            counts.update(boxes)
    return selected, counts


def _select(records, config, pin=None):
    """Train selection. `pin` (era9 pin mode) = {'keys': era8b-selected train keys, 'new': new-row keys}:
    pass 1 keeps exactly the pinned keys still present (no shuffle dependence); pass 2 runs the same algorithm
    over the NEW records only, with its own counts and `train_new_cap`. Val rows are never capped."""
    cap = config['public']['train_total_cap']
    per_class = config['public']['train_per_class_cap']
    seed = config['public']['seed']
    val = [r for r in records if r['split'] == 'val']
    train = [r for r in records if r['split'] == 'train']
    if pin is None:
        selected, _ = _select_pass(train, cap, per_class, seed)
        chosen = list(selected.values())
    else:
        kept = [r for r in train if r['key'] in pin['keys']]
        fresh = [r for r in train if r['key'] in pin['new'] and r['key'] not in pin['keys']]
        selected, _ = _select_pass(fresh, config['public']['train_new_cap'], per_class, seed)
        chosen = kept + list(selected.values())
    return sorted(val + chosen, key=lambda r: (r['split'], r['key']))


def _inputs(config):
    root = public_root(config)
    public = config['public']
    manifest = _safe(Path(public['manifest']).expanduser(), root, exists=True)
    mapping = _safe(root / public.get('class_map', 'meta/results/class-map.json'), root, exists=True)
    rows = []
    keys = set()
    with manifest.open() as stream:
        for line in stream:
            if not line.strip():
                continue
            row = json.loads(line)
            source = _source(row['source'])
            split = row['split']
            if split not in ('train', 'validation', 'val', 'test') or source == 'lvis' and split == 'test':
                raise PublicMetadataError('InvalidPublicSplit')
            key = f'{source}:{split}:{row["id"]}'
            if key in keys:
                raise PublicMetadataError('DuplicatePublicImage')
            keys.add(key)
            rows.append((key, source, row))
    related = public.get('related')
    if related and '/' not in related:
        related = Path(__file__).with_name(related)  # a bare name is a packaged file (related-classes.era9.json)
        if not related.is_file():
            raise PublicMetadataError('MissingRelatedFile')
    elif related:
        related = _safe(root / related, root, exists=True)
    paths = {'manifest': manifest, 'class-map': mapping, 'related': related or RELATED_FILE}
    if 'pin_selection' in public:  # hashed into the cache key like every other input
        paths['pin-selection'] = _safe(root / public['pin_selection'], root, exists=True)
        paths['new-rows'] = _safe(root / public['new_rows'], root, exists=True)
    oi_classes = _safe(root / 'meta/downloads/oi-classes.csv', root)
    if oi_classes.is_file():
        paths['oi-classes'] = oi_classes
    for _, source, row in rows:
        split = row['split']
        if source == 'openimages':
            for kind in ('boxes', 'images'):
                key = f'oi-{split}-{kind}'
                if key not in paths:
                    paths[key] = _metadata_path(root, f'{key}.csv')
            key = f'oi-{split}-verified'
            paths[key] = _metadata_path(root, f'{split}-annotations-human-imagelabels-boxable.csv')
            if 'hierarchy' not in paths:
                paths['hierarchy'] = _metadata_path(root, 'bbox_labels_600_hierarchy.json')
        else:
            normalized = 'val' if split in ('validation', 'val') else 'train'
            key = f'lvis-{normalized}'
            if key not in paths:
                paths[key] = _metadata_path(root, f'lvis-{normalized}.json',
                                            f'lvis_v1_{normalized}.json', f'lvis-{normalized}.json.zip')
    return root, rows, paths


def _build(config, root, rows, paths):
    classes = config['classes']
    mapped, proxies = _mapping(paths['class-map'], classes, paths.get('oi-classes'))
    related = _json(paths['related'])
    hierarchy = _hierarchy(paths['hierarchy']) if 'hierarchy' in paths else {}
    dropped = {'rotation': 0, 'exif': 0, 'flickr_groups': 0, 'selection': 0}
    oi_manifest_categories = set()
    groups = defaultdict(dict)
    for key, source, row in rows:
        # Manifest classes may be audited Renoda keys, OI display names, or MIDs.
        eligible = {v for name in classes for v in mapped[name][source]}
        if source == 'openimages':
            eligible.update(v for name in classes for v in mapped[name]['openimages_names'])
        row_classes = row.get('classes')
        if not isinstance(row_classes, list):
            raise PublicMetadataError('InvalidManifestClasses')
        if not any(str(v) in eligible or v in classes and mapped[v][source] for v in row_classes):
            continue
        if source == 'openimages':
            for category, name in enumerate(classes, 1):
                labels = mapped[name]['openimages']
                if labels and any(str(v) in labels or v in mapped[name]['openimages_names'] or v == name
                                  for v in row_classes):
                    oi_manifest_categories.add(category)
        rotation = row.get('rotation', '')
        if source == 'openimages' and str(rotation).strip() not in ('', '0', '0.0'):
            dropped['rotation'] += 1
            continue
        image_path = _image_path(root, row)
        width, height, orientation = header_info(image_path)
        if orientation != 1:
            dropped['exif'] += 1
            continue
        split = row['split']
        normalized = split if source == 'openimages' else ('val' if split != 'train' else split)
        if str(row['id']) in groups[(source, normalized)]:
            raise PublicMetadataError('DuplicatePublicImage')
        attribution = {k: row.get(k, '') for k in
                       ('licence', 'author', 'author_url', 'original_url', 'title')}
        if source == 'lvis':
            attribution = {'licence': row.get('licence') or row.get('licence_name', ''),
                           'original_url': row.get('flickr_url', ''), 'author': '',
                           'author_url': '', 'title': ''}
        flickr = _flickr(row.get('original_url') if source == 'openimages' else row.get('flickr_url'))
        if source == 'lvis' and row.get('flickr_id'):
            flickr = 'flickr:' + str(row['flickr_id'])
        groups[(source, normalized)][str(row['id'])] = {
            'key': key, 'split': 'train' if split == 'train' else 'val',
            'image': {'file_name': str(image_path), 'width': width, 'height': height,
                      'source': source, 'exhaustive_category_ids': [], 'ignore_regions': []},
            'annotations': [], 'attribution': attribution, 'group_keys': [flickr] if flickr else []}
    for (source, split), records in groups.items():
        if source == 'openimages':
            _oi(records, split, paths, mapped, proxies, classes, hierarchy, config['min_box_px'])
        else:
            _lvis(records, paths[f'lvis-{split}'], mapped, proxies, classes, related,
                  config['min_box_px'])
    records, dropped['flickr_groups'] = _drop_flickr([r for g in groups.values() for r in g.values()])
    pin = _pin(paths, classes, mapped) if 'pin-selection' in paths else None
    same_user = None
    if pin:
        before = len(records)
        records, per_class, without = _drop_same_user(records, pin, classes)
        dropped['same_user'] = before - len(records)
        same_user = {'by_fed_class': per_class, 'rows_without_user_key': without}
    selected = _select(records, config, pin)
    dropped['selection'] = len(records) - len(selected)
    for record in selected:
        record['dhash'] = dhash(record['image']['file_name'])
    return {'records': selected, 'dropped': dropped, 'related': related,
            'classes': list(classes),
            'selection_report': _selection_report(records, selected, classes, config, pin, related, same_user),
            'oi_mapping': {'mapped_categories': [i for i, name in enumerate(classes, 1)
                                               if mapped[name]['openimages']],
                           'manifest_categories': sorted(oi_manifest_categories)}}


def _row_key(row):
    split = row['split']
    return f'{_source(row["source"])}:{split}:{row["id"]}'


def _pin(paths, classes, mapped):
    """Pin mode inputs: era8b-selected train keys (its prepared.json), the era9 new-row keys, and the FED classes
    (categories the new rows were fetched for, mapped through the class map; not every box on those images)."""
    prepared = _json(paths['pin-selection'])
    if not isinstance(prepared, dict) or not isinstance(prepared.get('records'), list):
        raise PublicMetadataError('InvalidPinSelection')
    if 'classes' in prepared and prepared['classes'] != classes:
        raise PublicMetadataError('PinClassListMismatch')
    old = [r for r in prepared['records'] if r['split'] == 'train' and r['image']['source'] != 'owner']
    # Older prepared files carry no class list: at least every category id must exist in this config.
    if any(not 1 <= a['category_id'] <= len(classes) for r in old for a in r['annotations']):
        raise PublicMetadataError('PinClassListMismatch')
    new, fed = set(), set()
    with paths['new-rows'].open() as stream:
        for line in stream:
            if not line.strip():
                continue
            row = json.loads(line)
            new.add(_row_key(row))
            source = _source(row['source'])
            for category, name in enumerate(classes, 1):
                ids = {str(v) for v in mapped[name][source]} | set(mapped[name].get('openimages_names', []))
                if any(str(v) in ids or v == name for v in row.get('classes', [])):
                    fed.add(category)
    boxes = Counter(classes[a['category_id'] - 1] for r in old for a in r['annotations'])
    return {'keys': {r['key'] for r in old}, 'new': new, 'old_boxes': boxes, 'fed': fed}


def _drop_same_user(records, pin, classes):
    """Pin mode: a NEW train row of a fed class whose Flickr user also owns a val row of that same FED class is
    dropped (Flickr series by one user would otherwise make the fed-class val slice optimistic). Other classes on
    those images (a chair box) never trigger a drop. Old rows are never dropped here (pin mode keeps the era8b
    selection). The user key exists for Open Images rows only (LVIS flickr_url carries no user); new rows without
    one are counted. Returns (kept, {fed class: dropped rows}, rows without user key)."""
    fed = pin['fed']

    def user(record):
        attribution = record['attribution']
        return _flickr_user(attribution.get('author_url')) or _flickr_user(attribution.get('original_url'))

    def fed_cats(record):
        return {a['category_id'] for a in record['annotations']} & fed

    val_users = defaultdict(set)
    for record in records:
        if record['split'] == 'val' and (name := user(record)):
            val_users[name] |= fed_cats(record)
    kept, per_class, without = [], Counter(), 0
    for record in records:
        if record['split'] == 'train' and record['key'] in pin['new']:
            name = user(record)
            without += name is None
            shared = val_users[name] & fed_cats(record) if name else set()
            if shared:
                per_class.update(classes[c - 1] for c in shared)
                continue
        kept.append(record)
    return kept, dict(sorted(per_class.items())), without


def _double_labels(records, classes, related):
    """Look-alike gate counts: per related class pair, images where class A and class B both have a positive box
    with IoU > 0.7 (one physical object labelled twice). Pairs come from the related file (both names are classes)."""
    pairs = {tuple(sorted((a, b))) for a, others in ((related or {}).get('classes') or {}).items()
             for b in others if a in classes and b in classes and a != b}

    def iou(p, q):
        x1, y1 = max(p[0], q[0]), max(p[1], q[1])
        x2, y2 = min(p[0] + p[2], q[0] + q[2]), min(p[1] + p[3], q[1] + q[3])
        inter = max(0, x2 - x1) * max(0, y2 - y1)
        union = p[2] * p[3] + q[2] * q[3] - inter
        return inter / union if union else 0
    out = {}
    for a, b in sorted(pairs):
        ids = (classes.index(a) + 1, classes.index(b) + 1)
        count = 0
        for record in records:
            first = [x['bbox'] for x in record['annotations'] if x['category_id'] == ids[0]]
            second = [x['bbox'] for x in record['annotations'] if x['category_id'] == ids[1]]
            count += any(iou(p, q) > 0.7 for p in first for q in second)
        out[f'{a}|{b}'] = count
    return out


def _selection_report(records, selected, classes, config, pin, related=None, same_user=None):
    """Counts only: per class available / selected / evicted images and boxes, by source; pin-mode retention."""
    def tally(rows):
        images, boxes, by_source = Counter(), Counter(), defaultdict(Counter)
        for record in rows:
            for category, count in Counter(a['category_id'] for a in record['annotations']).items():
                name = classes[category - 1]
                images[name] += 1
                boxes[name] += count
                by_source[name][record['image']['source']] += count
        return images, boxes, by_source
    train = [r for r in records if r['split'] == 'train']
    chosen = [r for r in selected if r['split'] == 'train']
    a_images, a_boxes, _ = tally(train)
    s_images, s_boxes, s_source = tally(chosen)
    old_boxes = tally([r for r in chosen if r['key'] in pin['keys']])[1] if pin else None
    report, failures, below_cap = {}, [], []
    cap = config['public']['train_per_class_cap']
    for name in classes:
        row = {'available_images': a_images[name], 'available_boxes': a_boxes[name],
               'selected_images': s_images[name], 'selected_boxes': s_boxes[name],
               'evicted_images': a_images[name] - s_images[name],
               'by_source': dict(sorted(s_source[name].items()))}
        if pin:
            before, now = pin['old_boxes'][name], old_boxes[name]
            row.update(old_boxes_era8b=before, old_boxes_era9=now, new_boxes=s_boxes[name] - now,
                       growth=round((s_boxes[name] - before) / before, 4) if before else None)
            if before and now < 0.95 * before:
                failures.append(name)
            if before and before < cap and now < before:
                below_cap.append(name)
        report[name] = row
    result = {'classes': report, 'train_images_available': len(train), 'train_images_selected': len(chosen),
              'pin_mode': bool(pin), 'double_label_pairs': _double_labels(selected, classes, related)}
    if pin:
        kept = sum(r['key'] in pin['keys'] for r in chosen)
        result.update(same_user=same_user, old_keys_pinned=len(pin['keys']), old_keys_retained=kept, retention_failures=failures,
                      below_cap_losses=below_cap, retention_ok=not failures,
                      old_class_growth_over_25_percent=[n for n, r in report.items()
                                                        if r.get('growth') and r['growth'] > 0.25])
    return result


def assert_oi_mapping(cache, records):
    """Fail closed on aggregate zero OI positives, never masked by LVIS/owner boxes.

    Only final selected OI images trigger this guard. Entirely filtered-out OI
    pools are outside its scope; selected ignore-only/negative OI pools fail.
    """
    info = cache.get('oi_mapping', {})
    if not set(info.get('mapped_categories', [])) & set(info.get('manifest_categories', [])):
        return
    oi = [record for record in records if record['image']['source'] == 'openimages']
    if oi and not any(record['annotations'] for record in oi):
        raise PublicMetadataError('PublicMappingSuspect')


def _image_states(config, records):
    states = {}
    for record in records:
        path = public_image_path(config, record['image']['file_name'])
        stat = path.stat()
        states[record['key']] = [stat.st_size, stat.st_mtime_ns, stat.st_ino]
    return states


def cached_public(config_path, need_report=False):
    """Return a complete cache, rebuilding stale input metadata without private IO or network."""
    try:
        config = load_export_config(config_path)
        root, rows, paths = _inputs(config)
        hashes = {key: _sha(path) for key, path in paths.items()}
        digest = config_sha(config_path)
        cache = _safe(root / 'cache' / digest / 'prepared.json', root)
        if cache.exists():
            value = _json(cache)
            if (value.get('version') == _cache_version(config) and 'oi_mapping' in value and
                    (not need_report or 'selection_report' in value) and
                    value.get('provenance', {}).get('input_hashes') == hashes and
                    value['provenance'].get('config_sha256') == digest):
                # Revalidate paths and stored-pixel state before reusing dimensions and dHash.
                if value['provenance'].get('image_states') == _image_states(config, value['records']):
                    return value
        value = _build(config, root, rows, paths)
        value.update({'version': _cache_version(config),
                      'provenance': {'config_sha256': digest, 'input_hashes': hashes,
                                     'image_states': _image_states(config, value['records'])}})
        # Never rewrite a cache file that a report run merely lacked a report in, nor a file a pin points at
        # (pin_selection should be a frozen copy such as pin/era8b-prepared.json).
        pinned = {paths[k].resolve() for k in ('pin-selection', 'new-rows') if k in paths}
        if not (need_report and cache.exists()) and cache.resolve() not in pinned:
            _atomic_json(cache, value)
        return value
    except PublicMetadataError:
        raise
    except (OSError, ValueError, TypeError, KeyError, IndexError, zipfile.BadZipFile):
        raise PublicMetadataError('InvalidPublicMetadata') from None


def prepare(config_path, report=False):
    value = cached_public(config_path, need_report=report)
    result = {'images': len(value['records']),
              'annotations': sum(len(row['annotations']) for row in value['records']),
              **{f'dropped_{key}': count for key, count in value['dropped'].items()}}
    if report:
        result['report'] = value['selection_report']
    return result


def build_manifest_rows(*args, **kwargs):
    from . import era9
    return era9.build_manifest_rows(*args, **kwargs)


def verify_fetched(*args, **kwargs):
    from . import era9
    return era9.verify_fetched(*args, **kwargs)
