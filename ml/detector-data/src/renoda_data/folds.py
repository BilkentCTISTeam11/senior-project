"""Grouped, seeded train/val/test fold manifests (DETECTOR-FOLDS-01, algorithm folds-algo-v1).

The builder and verifier read only metadata, label bytes and (for the dHash audit) stored
frame pixels; they print counts only. The pure functions at the top need no private root.
"""

import hashlib
import json
import random
import re
import sys
from collections import Counter
from pathlib import Path

from . import data

ALGORITHM = 'folds-algo-v1'
PACKAGE_ROOT = Path(__file__).resolve().parents[2]
VAL_SIZE = TEST_SIZE = 12
MAX_PAIRS = 20000
WEIGHTS = dict(frames=1, class_coverage=1, batch=0.5, class_share=0.5, rotation=1)
DEFAULT_KNOWN_GROUPS = dict(GA=['M27', 'M28', 'M29', 'M30'], GB=['M38', 'M39', 'M40'],
                            GC=[f'M{n}' for n in range(50, 61)])
COUNT_RULES = dict(min_box_px=4, exclude_origins=[])
ERA_TAGS = {3: 'era4', 4: 'era5', 5: 'era6', 6: 'era7', 7: 'era8'}


class FoldError(ValueError):
    """Counts-only failure; the message is the class name."""

    def __init__(self, *args):
        super().__init__(*(args or (type(self).__name__,)))


def _error(name):
    return type(name, (FoldError,), {})


NoFeasibleSplit = _error('NoFeasibleSplit')
FoldManifestInvalid = _error('FoldManifestInvalid')
FoldManifestShaMismatch = _error('FoldManifestShaMismatch')
FoldLabelsChanged = _error('FoldLabelsChanged')
FoldRegistryChanged = _error('FoldRegistryChanged')
FoldCountsChanged = _error('FoldCountsChanged')
FoldStoreRequired = _error('FoldStoreRequired')
FoldWithValCodes = _error('FoldWithValCodes')
FoldConfigNotAllowedForTest = _error('FoldConfigNotAllowedForTest')
GroupOverlapAudit = _error('GroupOverlapAudit')


def number(code):
    return int(code[1:])


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def dump(manifest):
    return json.dumps(manifest, sort_keys=True, indent=1, allow_nan=False) + '\n'


def selfcheck(seed):
    rng = random.Random(seed)
    draws = [repr(rng.random()) for _ in range(5)]
    draws.append(repr(rng.sample(range(10**6), 5)))
    order = list(range(10))
    rng.shuffle(order)
    draws.append(repr(order))
    return hashlib.sha256(','.join(draws).encode()).hexdigest()


# ---- groups -------------------------------------------------------------------------------

def derive_groups(codes, known_groups, batch_boundaries, block_size):
    """Known scene groups stay whole; the rest are consecutive blocks that never cross a gap,
    a known group or a batch boundary. Leftover blocks stay separate."""
    codes = sorted(codes, key=number)
    owned = {c for members in known_groups.values() for c in members}
    if len(owned) != sum(map(len, known_groups.values())) or not owned <= set(codes):
        raise FoldManifestInvalid
    blocks, segment = [], []

    def flush():
        blocks.extend(segment[i:i + block_size] for i in range(0, len(segment), block_size))
        segment.clear()
    for code in codes:
        if code in owned:
            flush()
            continue
        if segment and (number(code) != number(segment[-1]) + 1 or code in batch_boundaries):
            flush()
        segment.append(code)
    flush()
    entries = [(name, sorted(members, key=number)) for name, members in known_groups.items()]
    entries += [(None, block) for block in blocks]
    entries.sort(key=lambda entry: number(entry[1][0]))
    groups, index = {}, 0
    for name, members in entries:
        if name is None:
            index += 1
            name = f'B{index:02d}'
        groups[name] = members
    return groups


# ---- exact enumeration and scoring ----------------------------------------------------------

def subset_masks(sizes, target):
    found = []

    def walk(i, total, mask):
        if total == target:
            found.append(mask)
        elif i < len(sizes) and total < target:
            walk(i + 1, total + sizes[i], mask | 1 << i)
            walk(i + 1, total, mask)
    walk(0, 0, 0)
    return found


def all_pairs(sizes, val_size, test_size):
    """Every disjoint (val, test) pair of group masks with the exact video counts."""
    vals, tests = subset_masks(sizes, val_size), subset_masks(sizes, test_size)
    return [(v, t) for v in vals for t in tests if not v & t]


class Scorer:
    def __init__(self, groups, code_counts, boundaries, sizes):
        self.names = list(groups)
        self.groups = groups
        self.sizes = sizes
        self.n = sum(len(m) for m in groups.values())
        counts = code_counts
        totals = Counter()
        for entry in counts.values():
            totals.update(entry['class_boxes'])
        self.classes = sorted(k for k, v in totals.items() if v > 0)
        self.total = [totals[c] for c in self.classes]
        self.top = sorted(range(len(self.classes)), key=lambda i: (-self.total[i], self.classes[i]))[:10]
        self.frames = sum(e['frames'] for e in counts.values())
        early_limit = number(min(boundaries, key=number)) if boundaries else None
        self.early_target = (sum(number(c) < early_limit for m in groups.values() for c in m) / self.n
                             if boundaries else None)
        self.per_group = []
        for members in groups.values():
            boxes = [sum(counts[c]['class_boxes'].get(k, 0) for c in members) for k in self.classes]
            videos = [sum(counts[c]['class_boxes'].get(k, 0) > 0 for c in members) for k in self.classes]
            early = sum(early_limit is not None and number(c) < early_limit for c in members)
            self.per_group.append((sum(counts[c]['frames'] for c in members), early, boxes, videos))
        self.cache = {}

    def stats(self, mask):
        if mask not in self.cache:
            picked = [g for i, g in enumerate(self.per_group) if mask >> i & 1]
            self.cache[mask] = (
                sum(g[0] for g in picked), sum(g[1] for g in picked),
                [sum(g[2][i] for g in picked) for i in range(len(self.classes))],
                [sum(g[3][i] for g in picked) for i in range(len(self.classes))],
                sorted((c for i, m in enumerate(self.groups.values()) if mask >> i & 1 for c in m),
                       key=number))
        return self.cache[mask]

    def score(self, val, test, history):
        w = WEIGHTS
        total = 0.0
        for mask, size, role in ((val, self.sizes['val'], 'val'), (test, self.sizes['test'], 'test')):
            frames, early, boxes, videos, codes = self.stats(mask)
            share = size / self.n
            total += w['frames'] * abs(frames - share * self.frames) / self.frames
            total += w['class_coverage'] * sum(
                boxes[i] < 5 or videos[i] == 0 for i in range(len(self.classes)))
            if self.early_target is not None:
                total += w['batch'] * abs(early / size - self.early_target)
            total += w['class_share'] * max(
                [abs(boxes[i] / self.total[i] - share) for i in self.top] or [0])
            weight = 1.0 if role == 'test' else 0.5
            total += w['rotation'] * weight * sum(history[role][c] ** 2 for c in codes)
        return round(total, 9)


def class_warnings(counts):
    return [f'{split}_class_lt5:{name}' for split in ('val', 'test')
            for name, n in sorted(counts['class_boxes'][split].items()) if n < 5]


def split_counts(split, code_counts, classes):
    out = dict(videos={}, frames={}, boxes={}, class_boxes={})
    for name, codes in split.items():
        out['videos'][name] = len(codes)
        out['frames'][name] = sum(code_counts[c]['frames'] for c in codes)
        out['boxes'][name] = sum(code_counts[c]['boxes'] for c in codes)
        out['class_boxes'][name] = {k: sum(code_counts[c]['class_boxes'].get(k, 0) for c in codes)
                                    for k in classes}
    return out


def generate_folds(groups, code_counts, seeds, sizes, boundaries):
    names = list(groups)
    pairs = all_pairs([len(groups[g]) for g in names], sizes['val'], sizes['test'])
    scorer = Scorer(groups, code_counts, boundaries, sizes)
    gc = 1 << names.index('GC') if 'GC' in groups else 0
    history = dict(val=Counter(), test=Counter())
    folds, used_tests, used_unions, gc_tested = [], set(), set(), False
    for k, seed in enumerate(seeds):
        candidates = [p for p in pairs if p[1] not in used_tests and p[0] | p[1] not in used_unions]
        warnings = []
        if gc and k == len(seeds) - 1 and not gc_tested:
            restricted = [p for p in candidates if p[1] & gc]
            if restricted:
                candidates = restricted
        if not candidates:
            raise NoFeasibleSplit
        draws = 0
        if len(candidates) > MAX_PAIRS:
            draws = MAX_PAIRS
            picked = sorted(random.Random(seed).sample(range(len(candidates)), MAX_PAIRS))
            candidates = [candidates[i] for i in picked]
        best = min(candidates, key=lambda p: (
            scorer.score(p[0], p[1], history), scorer.stats(p[1])[4], scorer.stats(p[0])[4]))
        val, test = best
        val_codes, test_codes = scorer.stats(val)[4], scorer.stats(test)[4]
        train_mask = ((1 << len(names)) - 1) & ~(val | test)
        train_codes = sorted((c for i, g in enumerate(names) if train_mask >> i & 1 for c in groups[g]),
                             key=number)
        split = dict(train=train_codes, val=val_codes, test=test_codes)
        group_split = {role: [g for i, g in enumerate(names) if mask >> i & 1]
                       for role, mask in (('train', train_mask), ('val', val), ('test', test))}
        counts = split_counts(split, code_counts, scorer.classes)
        if gc and test & gc:
            gc_tested = True
        if gc and k == len(seeds) - 1 and not gc_tested:
            warnings.append('gc_not_in_test')
        fold = dict(id=f'f{k + 1}', seed=seed, draws=draws, candidates=len(candidates),
                    score=scorer.score(val, test, history), split=split, group_split=group_split,
                    counts=counts, coverage_warnings=warnings + class_warnings(counts))
        for c in val_codes:
            history['val'][c] += 1
        for c in test_codes:
            history['test'][c] += 1
        used_tests.add(test)
        used_unions.add(val | test)
        folds.append(fold)
    return folds


# ---- manifest ------------------------------------------------------------------------------

def build_manifest(code_counts, *, manifest_id, seeds, site_id, known_groups, batch_boundaries, block_size,
                   created_at, excluded=(), audit_group_pairs=None, count_rules=None,
                   classes_sha256=''):
    codes = sorted(code_counts, key=number)
    groups = derive_groups(codes, known_groups, batch_boundaries, block_size)
    sizes = dict(val=VAL_SIZE, test=TEST_SIZE)
    folds = generate_folds(groups, code_counts, list(seeds), sizes, list(batch_boundaries))
    return dict(
        schema=1, id=manifest_id, algorithm=ALGORITHM,
        builder_source_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        created_at=created_at,
        rng=dict(impl='python-random-mt19937', python=list(sys.version_info[:2]),
                 selfcheck={str(s): selfcheck(s) for s in seeds}),
        audit=dict(group_pairs=audit_group_pairs or {}),
        inputs=dict(site_id=site_id, codes=codes, excluded=sorted(excluded),
                    known_groups=known_groups, batch_boundaries=list(batch_boundaries),
                    block_size=block_size, weights=WEIGHTS, split_sizes=sizes,
                    count_rules=count_rules or COUNT_RULES, classes_sha256=classes_sha256,
                    input_counts_sha256=digest(code_counts)),
        groups=groups, code_counts=code_counts, folds=folds,
        statement='Single-store grouped repeated splits; tests overlap between folds; '
                  'not unseen-store.')


def check_manifest(manifest):
    """Static invariants (5.2) that need no private root."""
    try:
        inputs, codes = manifest['inputs'], manifest['inputs']['codes']
        if manifest['schema'] != 1 or manifest['algorithm'] != ALGORITHM or len(set(codes)) != len(codes):
            raise FoldManifestInvalid
        sizes = inputs['split_sizes']
        if (set(manifest['code_counts']) != set(codes)
                or digest(manifest['code_counts']) != inputs['input_counts_sha256']
                or derive_groups(codes, inputs['known_groups'], inputs['batch_boundaries'],
                                 inputs['block_size']) != manifest['groups']):
            raise FoldManifestInvalid
        group_of = {c: g for g, members in manifest['groups'].items() for c in members}
        if sorted(group_of, key=number) != sorted(codes, key=number):
            raise FoldManifestInvalid
        if manifest['rng']['python'] != list(sys.version_info[:2]) or manifest['rng']['selfcheck'] != {str(f['seed']): selfcheck(f['seed'])
                                           for f in manifest['folds']}:
            raise FoldManifestInvalid
        tests, unions = [], []
        for fold in manifest['folds']:
            split = fold['split']
            sets = {k: set(v) for k, v in split.items()}
            if (set(split) != {'train', 'val', 'test'} or any(len(sets[k]) != len(split[k]) for k in sets)
                    or sets['train'] & sets['val'] or sets['train'] & sets['test']
                    or sets['val'] & sets['test'] or set().union(*sets.values()) != set(codes)
                    or len(sets['val']) != sizes['val'] or len(sets['test']) != sizes['test']
                    or len(sets['train']) != len(codes) - sizes['val'] - sizes['test']):
                raise FoldManifestInvalid
            for role, members in sets.items():
                if {group_of[c] for c in members} != set(fold['group_split'][role]) or any(
                        set(manifest['groups'][g]) - members for g in fold['group_split'][role]):
                    raise FoldManifestInvalid
            classes = sorted(fold['counts']['class_boxes']['train'])
            if fold['counts'] != split_counts(split, manifest['code_counts'], classes):
                raise FoldManifestInvalid
            if sets['test'] in tests or sets['val'] | sets['test'] in unions:
                raise FoldManifestInvalid
            tests.append(sets['test'])
            unions.append(sets['val'] | sets['test'])
    except (KeyError, TypeError, AttributeError, IndexError, ValueError) as error:
        if isinstance(error, FoldError):
            raise
        raise FoldManifestInvalid from None
    return manifest


def rotation(manifest):
    table = {c: dict(train=0, val=0, test=0) for c in manifest['inputs']['codes']}
    for fold in manifest['folds']:
        for role, members in fold['split'].items():
            for c in members:
                table[c][role] += 1
    return table


# ---- live private root ------------------------------------------------------------------------

def era_pin(private, code):
    from . import export
    tag = ERA_TAGS.get(len(export.CLASS_ERAS))
    if tag is None:
        raise ValueError('UnknownClassEra')
    registry, registry_hash = export.read_era_registry(private, tag)
    return tag, registry['homes'].get(code, registry_hash)


def read_code(private, code):
    root = data.home(private, code)
    raw = private.path(root / 'labels.json').read_bytes()
    manifest = private.read_json(root / 'frames.json')
    return json.loads(raw), raw, {f['id']: f for f in manifest['frames']}


def labels_digest(record):
    """sha256 of the canonical label content only.

    A review service rewrites labels.json at startup (revision and saved_at bump, labels unchanged);
    such a restart must not invalidate a fold manifest, while any label edit still must.
    """
    return hashlib.sha256(json.dumps(record['labels'], sort_keys=True, separators=(',', ':'),
                                     ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def code_entry(private, code, record, raw, frame_meta, classes, rules):
    """Counts with the snapshot_owner filters: reviewed frames, accepted non-ignored boxes."""
    from . import export
    labels = record['labels']
    if labels.get('finished') is not True:
        raise ValueError('FinishedRecordRequired')
    if any(f.get('pending_boxes') or f.get('pending_classes') for f in labels['frames'].values()):
        raise ValueError('PendingReviewRequired')
    frames, boxes = 0, Counter()
    for frame_id, frame in labels['frames'].items():
        if frame['reviewed'] is not True:
            continue
        frames += 1
        meta = frame_meta[frame_id]
        for box in frame['boxes']:
            bounds = export.clamp(box['box'], meta['width'], meta['height'])
            if (not bounds or box['ignore'] or box['class'] not in classes
                    or box['origin'] in rules['exclude_origins']
                    or min(bounds[2] - bounds[0], bounds[3] - bounds[1]) < rules['min_box_px']):
                continue
            boxes[box['class']] += 1
    tag, pin = era_pin(private, code)
    return dict(frames=frames, boxes=sum(boxes.values()), class_boxes=dict(sorted(boxes.items())),
                labels_sha256=labels_digest(record), era_tag=tag, era_registry_sha256=pin)


def check_code(private, manifest, meta, record, raw, frame_meta, classes):
    """Live-vs-manifest comparison used by `folds verify` and the exporter."""
    inputs, code = manifest['inputs'], meta['code']
    if meta['kind'] != 'store':
        raise FoldStoreRequired
    if meta['site_id'] != inputs['site_id'] or meta['role'] != 'train':
        raise ValueError('InvalidExportRole')
    pinned = manifest['code_counts'][code]
    live = code_entry(private, code, record, raw, frame_meta, classes, inputs['count_rules'])
    if live['labels_sha256'] != pinned['labels_sha256']:
        raise FoldLabelsChanged
    if (live['era_tag'], live['era_registry_sha256']) != (pinned['era_tag'], pinned['era_registry_sha256']):
        raise FoldRegistryChanged
    if live != pinned:
        raise FoldCountsChanged


def video_split_check(manifest, fold, metas):
    owner = {}
    for role, members in fold['split'].items():
        for code in members:
            for digest_ in data.hashes(metas[code]):
                if owner.setdefault(digest_, role) != role:
                    raise ValueError('VideoSplitLeak')


def collect(private, site_id):
    """Counts for every finished store video of the site (builder input)."""
    from . import export
    classes, classes_sha = export.latest_classes()
    counts, excluded = {}, []
    for meta in data.all_meta(private):
        if meta['kind'] != 'store' or meta['site_id'] != site_id or meta['role'] != 'train':
            excluded.append(meta['code'])
            continue
        record, raw, frame_meta = read_code(private, meta['code'])
        counts[meta['code']] = code_entry(private, meta['code'], record, raw, frame_meta,
                                          classes, COUNT_RULES)
    return counts, excluded, classes_sha


def verify(private, path):
    from . import export
    manifest = check_manifest(json.loads(Path(path).read_bytes()))
    classes, classes_sha = export.latest_classes()
    if classes_sha != manifest['inputs']['classes_sha256']:
        raise ValueError('UnknownClassEra')
    metas = {m['code']: m for m in data.all_meta(private)}
    if not set(manifest['inputs']['codes']) <= set(metas):
        raise FoldManifestInvalid
    for code in manifest['inputs']['codes']:
        record, raw, frame_meta = read_code(private, code)
        check_code(private, manifest, metas[code], record, raw, frame_meta, classes)
        export.era_decision(private, data.home(private, code), code, {'owner': {}}, classes,
                            label_frame_ids=record['labels']['frames'])
    for fold in manifest['folds']:
        video_split_check(manifest, fold, metas)
    return dict(id=manifest['id'], folds=len(manifest['folds']), codes=len(manifest['inputs']['codes']),
                rotation=rotation(manifest),
                coverage_warnings={f['id']: f['coverage_warnings'] for f in manifest['folds']})


# ---- cross-video dHash audit -----------------------------------------------------------------

def near_pairs(items):
    """Count dHash pairs at distance <= 6 between different groups: {'A|B': n}."""
    from .export import dhash_bands
    buckets = {}
    for i, (_, value) in enumerate(items):
        for band in dhash_bands(value):
            buckets.setdefault(band, []).append(i)
    pairs = Counter()
    for i, (group, value) in enumerate(items):
        near = {j for band in dhash_bands(value) for j in buckets[band] if j > i}
        for j in sorted(near):
            other, value2 = items[j]
            if other != group and (value ^ value2).bit_count() <= 6:
                pairs['|'.join(sorted((group, other)))] += 1
    return dict(sorted(pairs.items()))


def audit_gate(fold, group_of, records, max_pairs):
    """Fail when near-duplicate pairs between groups placed in different splits exceed the cap."""
    group_split = {g: role for role, groups in fold['group_split'].items() for g in groups}
    items = [(group_of[r['image']['code']], r['dhash']) for r in records
             if r['image']['source'] == 'owner']
    for pair, n in near_pairs(items).items():
        a, b = pair.split('|')
        if group_split[a] != group_split[b] and n > max_pairs:
            raise GroupOverlapAudit


def audit(private, path):
    from . import public_meta
    manifest = check_manifest(json.loads(Path(path).read_bytes()))
    group_of = {c: g for g, members in manifest['groups'].items() for c in members}
    items = []
    for code in manifest['inputs']['codes']:
        record, _, frame_meta = read_code(private, code)
        root = data.home(private, code)
        for frame_id, frame in record['labels']['frames'].items():
            if frame['reviewed'] is True:
                image = private.path(root / 'frames' / frame_meta[frame_id]['file'])
                items.append((group_of[code], public_meta.dhash(image)))
    pairs = near_pairs(items)
    cross = {}
    for fold in manifest['folds']:
        where = {g: r for r, groups in fold['group_split'].items() for g in groups}
        cross[fold['id']] = max([n for p, n in pairs.items()
                                 if where[p.split('|')[0]] != where[p.split('|')[1]]] or [0])
    return dict(group_pairs=pairs, max_cross_split_pairs=cross)


# ---- exporter plan ---------------------------------------------------------------------------

class Plan:
    """A verified manifest, one selected fold and the config's audit threshold."""

    def __init__(self, manifest, fold, sha256, audit_max_pairs):
        self.manifest, self.fold, self.sha256, self.audit_max_pairs = manifest, fold, sha256, audit_max_pairs
        self.codes = sorted(manifest['inputs']['codes'], key=number)
        self.split_of = {c: role for role, members in fold['split'].items() for c in members}
        self.group_of = {c: g for g, members in manifest['groups'].items() for c in members}


def load_plan(spec):
    path = (PACKAGE_ROOT / spec['manifest']).resolve()
    if not path.is_relative_to(PACKAGE_ROOT) or not path.is_file():
        raise FoldManifestInvalid
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != spec['sha256']:
        raise FoldManifestShaMismatch
    manifest = check_manifest(json.loads(raw))
    from . import export
    if export.latest_classes()[1] != manifest['inputs']['classes_sha256']:
        raise ValueError('UnknownClassEra')
    fold = next((f for f in manifest['folds'] if f['id'] == spec['id']), None)
    if fold is None or manifest.get('id') != Path(spec['manifest']).stem:
        raise FoldManifestInvalid
    return Plan(manifest, fold, spec['sha256'], spec['audit_max_pairs'])


def valid_spec(spec):
    return (isinstance(spec, dict) and set(spec) == {'manifest', 'id', 'sha256', 'audit_max_pairs'}
            and all(isinstance(spec[k], str) and spec[k] for k in ('manifest', 'id'))
            and isinstance(spec['sha256'], str) and re.fullmatch(r'[0-9a-f]{64}', spec['sha256'])
            and type(spec['audit_max_pairs']) is int and spec['audit_max_pairs'] >= 0)


# ---- CLI entry points (counts-only results) ---------------------------------------------------

def cli_build(private, args):
    counts, excluded, classes_sha = collect(private, args.site)
    known = json.loads(Path(args.known_groups_file).read_text()) if args.known_groups_file \
        else DEFAULT_KNOWN_GROUPS
    out = Path(args.out)
    manifest = build_manifest(
        counts, manifest_id=args.id or out.stem, seeds=[int(x) for x in args.seeds.split(',')],
        site_id=args.site, known_groups=known, batch_boundaries=args.batch_boundaries.split(','),
        block_size=args.block_size, created_at=data.now(), excluded=excluded,
        classes_sha256=classes_sha)
    text = dump(manifest)
    with out.open('x') as file:
        file.write(text)
    return dict(id=manifest['id'], sha256=hashlib.sha256(text.encode()).hexdigest(),
                codes=len(counts), groups=len(manifest['groups']),
                folds={f['id']: f['counts']['videos'] for f in manifest['folds']},
                coverage_warnings={f['id']: f['coverage_warnings'] for f in manifest['folds']})


def cli_verify(private, args):
    return verify(private, args.manifest)


def cli_audit(private, args):
    return audit(private, args.manifest)
