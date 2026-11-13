"""Open Images Stairs (/m/01lynh) -> `stairs`, on fixture metadata only.

The production class map lives outside the repo (public_root/meta/results/class-map.json); these fixtures
pin how a `stairs: {OI: ['/m/01lynh']}` row behaves. Group-of boxes become stairs-specific ignore regions
through the existing IsGroupOf handling. No Ladder mapping.
"""

import json
from collections import defaultdict

from renoda_data import public_meta as pm

STAIRS = '/m/01lynh'
OTHER = '/m/other'


def csv(path, header, rows):
    path.write_text(','.join(header) + '\n' + ''.join(','.join(map(str, row)) + '\n' for row in rows))
    return path


def run(tmp_path, boxes, verified, images=('img',)):
    classes = ['stairs']
    mapped, proxies = pm._mapping(tmp_path / 'class-map.json', classes)
    paths = {
        'oi-train-boxes': csv(tmp_path / 'boxes.csv', ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin',
                                                      'YMax', 'IsGroupOf', 'IsDepiction', 'IsInside'],
                              [(i, label, .1, .5, .1, .5, group, 0, 0) for i, label, group in boxes]),
        'oi-train-verified': csv(tmp_path / 'verified.csv', ['ImageID', 'LabelName', 'Confidence'], verified),
        'oi-train-images': csv(tmp_path / 'images.csv', ['ImageID', 'OriginalMD5'],
                               [(i, 'md5' + i) for i in images]),
    }
    records = {i: {'image': {'width': 100, 'height': 80, 'exhaustive_category_ids': [], 'ignore_regions': []},
                   'annotations': [], 'group_keys': []} for i in images}
    pm._oi(records, 'train', paths, mapped, proxies, classes, defaultdict(set), 4)
    return records


def write_map(tmp_path):
    (tmp_path / 'class-map.json').write_text(json.dumps({'classes': {'stairs': {'OI': [STAIRS]}}}))


def test_stairs_row_resolves_to_the_open_images_mid(tmp_path):
    write_map(tmp_path)
    mapped, proxies = pm._mapping(tmp_path / 'class-map.json', ['stairs'])
    assert mapped['stairs']['openimages'] == [STAIRS]
    assert proxies['stairs']['openimages'] == []


def test_stairs_box_is_positive_and_group_of_is_a_stairs_ignore_region(tmp_path):
    write_map(tmp_path)
    records = run(tmp_path, boxes=[('img', STAIRS, 0), ('img', STAIRS, 1), ('img', OTHER, 0)],
                  verified=[('img', STAIRS, 1)])
    image = records['img']
    assert [(a['category_id'], a['bbox']) for a in image['annotations']] == [(1, [10.0, 8.0, 40.0, 32.0])]
    assert image['image']['ignore_regions'] == [{'bbox': [10.0, 8.0, 50.0, 40.0], 'category_id': 1}]
    # A verified Stairs label with a box makes the image exhaustive for stairs.
    assert image['image']['exhaustive_category_ids'] == [1]


def test_unverified_or_negative_stairs_label_controls_exhaustiveness(tmp_path):
    write_map(tmp_path)
    records = run(tmp_path, boxes=[('img', STAIRS, 0)], verified=[])
    assert records['img']['image']['exhaustive_category_ids'] == []
    records = run(tmp_path, boxes=[], verified=[('img', STAIRS, 0)])
    assert records['img']['annotations'] == []
    assert records['img']['image']['exhaustive_category_ids'] == [1]
