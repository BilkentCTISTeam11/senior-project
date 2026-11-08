"""Fold manifest builder on synthetic counts only (no private root, no pixels)."""

import copy
import json
import random
from collections import Counter
from unittest.mock import patch

import pytest

from renoda_data import folds

SEEDS = [20261107, 20261108, 20261109, 20261110, 20261111]
EXPECTED = {
    'B01': ['M01', 'M02', 'M03'], 'B02': ['M04', 'M05', 'M06'], 'B03': ['M07', 'M08', 'M09'],
    'B04': ['M10', 'M11', 'M12'], 'B05': ['M13', 'M14', 'M15'], 'B06': ['M16', 'M17', 'M18'],
    'B07': ['M19', 'M20'], 'B08': ['M21', 'M22', 'M23'], 'B09': ['M24', 'M25', 'M26'],
    'GA': ['M27', 'M28', 'M29', 'M30'], 'B10': ['M31', 'M32', 'M33'], 'B11': ['M34', 'M35', 'M36'],
    'B12': ['M37'], 'GB': ['M38', 'M39', 'M40'], 'B13': ['M41', 'M42', 'M43'],
    'B14': ['M44', 'M45', 'M46'], 'B15': ['M47', 'M48', 'M49'],
    'GC': [f'M{n}' for n in range(50, 61)],
}


def counts(codes=None, classes=20, seed=1):
    rng = random.Random(seed)
    names = [f'c{i}' for i in range(classes)]
    out = {}
    for n in range(1, 61):
        boxes = {c: rng.randrange(1, 12) for c in names if rng.random() < .6}
        out[f'M{n:02d}'] = dict(frames=60, boxes=sum(boxes.values()), class_boxes=boxes,
                                labels_sha256='a' * 64, era_tag='era4', era_registry_sha256='b' * 64)
    return {c: out[c] for c in (codes or out)}


def build(code_counts=None, seeds=SEEDS, known=None, **extra):
    return folds.build_manifest(
        code_counts or counts(), manifest_id='folds-test', seeds=seeds, site_id='s',
        known_groups=known or folds.DEFAULT_KNOWN_GROUPS, batch_boundaries=['M21'], block_size=3,
        created_at='2026-11-07T00:00:00Z', **extra)


@pytest.fixture(scope='module')
def manifest():
    return build()


def test_groups_reproduce_the_eighteen_owner_approved_groups(manifest):
    assert manifest['groups'] == EXPECTED
    assert sum(map(len, manifest['groups'].values())) == 60
    # M50 sits with the M51 scene; leftovers stay separate; no block crosses M20|M21.
    assert 'M50' in manifest['groups']['GC'] and manifest['groups']['B07'] == ['M19', 'M20']


def test_exact_fill_and_group_integrity_for_five_distinct_seeds(manifest):
    folds.check_manifest(manifest)
    tests = set()
    for fold in manifest['folds']:
        assert {k: len(v) for k, v in fold['split'].items()} == dict(train=36, val=12, test=12)
        assert fold['counts']['videos'] == dict(train=36, val=12, test=12)
        for role, members in fold['split'].items():
            for group in fold['group_split'][role]:
                assert set(manifest['groups'][group]) <= set(members)
        tests.add(tuple(fold['split']['test']))
    assert len(tests) == 5


def test_build_is_deterministic_and_counts_only(manifest):
    assert folds.dump(build()) == folds.dump(manifest)
    text = folds.dump(manifest)
    for forbidden in ('file_name', 'path', 'pixel', 'dhash'):
        assert forbidden not in text
    assert set(manifest['rng']['selfcheck']) == {str(s) for s in SEEDS}


def test_coverage_term_rotates_videos_and_gc_reaches_test(manifest):
    tested = Counter(c for f in manifest['folds'] for c in f['split']['test'])
    assert len(tested) >= 40
    assert any('GC' in f['group_split']['test'] for f in manifest['folds'])
    # GC (11) can only share a split with the singleton M37 (rule R2).
    gc_fold = next(f for f in manifest['folds'] if 'GC' in f['group_split']['test'])
    assert gc_fold['group_split']['test'] == ['B12', 'GC']
    table = folds.rotation(manifest)
    assert all(sum(row.values()) == 5 for row in table.values())


def test_gc_that_cannot_reach_test_is_recorded_as_warning():
    known = copy.deepcopy(folds.DEFAULT_KNOWN_GROUPS)
    known['GC'] = [f'M{n}' for n in range(48, 61)]  # 13 videos never fit a 12-video split
    result = build(known=known, seeds=SEEDS[:2])
    assert 'gc_not_in_test' in result['folds'][-1]['coverage_warnings']


def test_exact_enumeration_and_no_feasible_split():
    assert len(folds.all_pairs([2, 2, 2], 2, 2)) == 6
    assert folds.all_pairs([3, 3, 3], 2, 2) == []
    with patch.object(folds, 'VAL_SIZE', 59), pytest.raises(folds.NoFeasibleSplit):
        build()
    # Five folds from three groups run out of distinct test sets.
    tiny = counts([f'M0{n}' for n in range(1, 7)])
    with patch.object(folds, 'VAL_SIZE', 2), patch.object(folds, 'TEST_SIZE', 2):
        folds.build_manifest(tiny, manifest_id='x', seeds=[1, 2, 3], site_id='s',
                             known_groups={'GA': ['M03', 'M04']}, batch_boundaries=[],
                             block_size=3, created_at='t')
        with pytest.raises(folds.NoFeasibleSplit):
            folds.build_manifest(tiny, manifest_id='x', seeds=[1, 2, 3, 4], site_id='s',
                                 known_groups={'GA': ['M03', 'M04']}, batch_boundaries=[],
                                 block_size=3, created_at='t')


def test_low_box_classes_are_warned_not_fatal():
    sparse = counts(classes=5)
    sparse['M01']['class_boxes']['rare'] = 1
    result = build(sparse, seeds=SEEDS[:1])
    assert any('class_lt5:rare' in w for w in result['folds'][0]['coverage_warnings'])


def mutated(manifest, change):
    value = copy.deepcopy(manifest)
    change(value)
    with pytest.raises(folds.FoldManifestInvalid):
        folds.check_manifest(json.loads(json.dumps(value)))


def test_tampered_manifests_fail_static_invariants(manifest):
    def swap(m):
        s = m['folds'][0]['split']
        s['train'][0], s['val'][0] = s['val'][0], s['train'][0]

    def missing(m):
        m['folds'][0]['split']['train'].pop()

    def duplicate(m):
        m['folds'][1]['split']['test'] = list(m['folds'][0]['split']['test'])

    mutated(manifest, swap)
    mutated(manifest, missing)
    mutated(manifest, duplicate)
    mutated(manifest, lambda m: m['code_counts']['M01'].update(frames=1))
    mutated(manifest, lambda m: m['groups'].update(B01=['M01', 'M02']))
    mutated(manifest, lambda m: m['rng']['selfcheck'].update({str(SEEDS[0]): '0' * 64}))
    mutated(manifest, lambda m: m['rng'].update(python=[3, 11]))
    mutated(manifest, lambda m: m['folds'][0]['counts']['frames'].update(train=1))
    mutated(manifest, lambda m: m.update(algorithm='folds-algo-v0'))


def test_labels_digest_ignores_revision_and_saved_at_but_not_labels():
    from renoda_data.folds import labels_digest
    base = {'revision': 3, 'saved_at': 'x', 'labels': {'frames': {'f': {'boxes': [1]}}, 'finished': True}}
    bumped = dict(base, revision=4, saved_at='y')
    edited = dict(base, labels={'frames': {'f': {'boxes': [2]}}, 'finished': True})
    assert labels_digest(base) == labels_digest(bumped)
    assert labels_digest(base) != labels_digest(edited)
