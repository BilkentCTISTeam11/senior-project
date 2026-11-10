"""LVIS related-class suppression for era7 split pairs, through the real `_lvis` path."""

import json

import pytest

from renoda_data import public_meta as pm

CATEGORIES = [{'id': 1, 'name': 'table'}, {'id': 2, 'name': 'desk'}, {'id': 3, 'name': 'monitor_(computer_equipment)'},
              {'id': 4, 'name': 'television_set'}]


def run(tmp_path, classes, lvis_map, annotations, negatives):
    path = tmp_path / 'lvis.json'
    path.write_text(json.dumps({
        'categories': CATEGORIES,
        'images': [{'id': 'img', 'neg_category_ids': negatives, 'not_exhaustive_category_ids': []}],
        'annotations': [dict(image_id='img', category_id=c, bbox=[5, 5, 30, 30]) for c in annotations]}))
    record = {'image': {'width': 100, 'height': 80, 'exhaustive_category_ids': [], 'ignore_regions': []},
              'annotations': [], 'group_keys': []}
    mapped = {c: {'lvis': [lvis_map[c]]} for c in classes}
    proxies = {c: {'lvis': []} for c in classes}
    pm._lvis({'img': record}, path, mapped, proxies, classes, pm._json(pm.RELATED_FILE), 4)
    return record


def test_packaged_related_file_has_era7_reverse_relations():
    related = pm._json(pm.RELATED_FILE)['classes']
    for key, other in [('desk', 'table'), ('side_table', 'table'), ('nightstand', 'table'),
                       ('filing_cabinet', 'cabinet'), ('sideboard', 'cabinet'), ('nightstand', 'cabinet'),
                       ('office_chair', 'chair'), ('office_chair', 'armchair'), ('towel_radiator', 'radiator'),
                       ('roller_blind', 'curtain')]:
        assert other in related[key], (key, other)
    assert {'desk', 'table'} <= set(related['table'] + related['desk'])


def test_table_annotation_with_desk_negative_is_not_desk_exhaustive(tmp_path):
    classes = ['table', 'desk']
    record = run(tmp_path, classes, {'table': 'table', 'desk': 'desk'}, annotations=[1], negatives=[2])
    # The table box is positive for table, an ignore region for desk, and desk is not a negative here.
    assert [a['category_id'] for a in record['annotations']] == [1]
    assert [r['category_id'] for r in record['image']['ignore_regions']] == [2]
    assert 2 not in record['image']['exhaustive_category_ids']


def test_desk_annotation_with_table_negative_is_not_table_exhaustive(tmp_path):
    classes = ['table', 'desk']
    record = run(tmp_path, classes, {'table': 'table', 'desk': 'desk'}, annotations=[2], negatives=[1])
    assert [a['category_id'] for a in record['annotations']] == [2]
    assert 1 not in record['image']['exhaustive_category_ids']


def test_related_suppresses_only_the_related_class(tmp_path):
    classes = ['monitor', 'desk']
    record = run(tmp_path, classes, {'monitor': 'monitor_(computer_equipment)', 'desk': 'desk'},
                 annotations=[4], negatives=[2, 3])
    # television_set suppresses monitor (related) but not the unrelated desk negative.
    assert sorted(record['image']['exhaustive_category_ids']) == [2]
