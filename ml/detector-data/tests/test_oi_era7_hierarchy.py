"""Open Images hierarchy/ignore interaction for era7 split pairs, on fixture maps only.

Parent and child are both mapped once era7 ships, so the hierarchy no longer turns the child into an
ignore region for the parent. Unmapped relatives still do, and an image is exhaustive for the child only
when the child label itself is verified.
"""

from collections import defaultdict

import pytest

from renoda_data import public_meta as pm

PAIRS = [('table', 'desk', 'Coffee table'), ('curtain', 'roller_blind', 'Curtain rod'),
         ('cabinet', 'nightstand', 'Kitchen cabinet')]


def csv(path, header, rows):
    path.write_text(','.join(header) + '\n' + ''.join(','.join(map(str, row)) + '\n' for row in rows))
    return path


def mids(parent, child):
    return f'/m/{parent}', f'/m/{child}', f'/m/{parent}_sibling'


def setup(tmp_path, parent, child, *, map_child, boxes, verified, images=('img',)):
    p, c, sibling = mids(parent, child)
    classes = [parent] + ([child] if map_child else [])
    mapped = {parent: {'openimages': [p]}, child: {'openimages': [c]}}
    proxies = {name: {'openimages': []} for name in (parent, child)}
    hierarchy = defaultdict(set)
    for other in (c, sibling):
        hierarchy[p].add(other)
        hierarchy[other].add(p)
    paths = {
        'oi-train-boxes': csv(tmp_path / 'boxes.csv', ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin',
                                                      'YMax', 'IsGroupOf', 'IsDepiction', 'IsInside'],
                              [(i, label, .1, .5, .1, .5, 0, 0, 0) for i, label in boxes]),
        'oi-train-verified': csv(tmp_path / 'verified.csv', ['ImageID', 'LabelName', 'Confidence'], verified),
        'oi-train-images': csv(tmp_path / 'images.csv', ['ImageID', 'OriginalMD5'],
                               [(i, 'md5' + i) for i in images]),
    }
    records = {i: {'image': {'width': 100, 'height': 80, 'exhaustive_category_ids': [], 'ignore_regions': []},
                   'annotations': [], 'group_keys': []} for i in images}
    pm._oi(records, 'train', paths, {k: v for k, v in mapped.items() if k in classes},
           {k: v for k, v in proxies.items() if k in classes}, classes, hierarchy, 4)
    return records, classes


def summary(record, classes):
    return dict(positive=sorted(classes[a['category_id'] - 1] for a in record['annotations']),
                ignored=sorted(classes[r['category_id'] - 1] for r in record['image']['ignore_regions']),
                exhaustive=sorted(classes[i - 1] for i in record['image']['exhaustive_category_ids']))


@pytest.mark.parametrize('parent,child,sibling', PAIRS)
def test_child_box_is_positive_for_child_and_no_longer_ignore_for_parent(tmp_path, parent, child, sibling):
    p, c, s = mids(parent, child)
    boxes = [('img', c), ('img', s)]
    before, classes = setup(tmp_path, parent, child, map_child=False, boxes=boxes, verified=[])
    # Pre-era7 (child unmapped): the child's box is only an ignore region for the parent.
    assert summary(before['img'], classes) == dict(positive=[], ignored=[parent, parent], exhaustive=[])
    after, classes = setup(tmp_path, parent, child, map_child=True, boxes=boxes, verified=[])
    # Era7: child positive for the child; the child box is not an ignore for the parent any more,
    # while an unmapped relative of the parent still is.
    assert summary(after['img'], classes) == dict(positive=[child], ignored=[parent], exhaustive=[])


@pytest.mark.parametrize('parent,child,sibling', PAIRS)
def test_parent_image_with_unverified_child_is_not_exhaustive_for_child(tmp_path, parent, child, sibling):
    p, c, _ = mids(parent, child)
    # The image shows a labelled parent (e.g. a Table) and nothing is said about the child (a Desk).
    records, classes = setup(tmp_path, parent, child, map_child=True, boxes=[('img', p)],
                             verified=[('img', p, 1)])
    assert summary(records['img'], classes) == dict(positive=[parent], ignored=[], exhaustive=[parent])
    # Only an explicit negative verification of the child makes the image a child-negative.
    records, classes = setup(tmp_path, parent, child, map_child=True, boxes=[('img', p)],
                             verified=[('img', p, 1), ('img', c, 0)])
    assert summary(records['img'], classes)['exhaustive'] == sorted([parent, child])
    # A verified child without any child box is not exhaustive either (a box is required).
    records, classes = setup(tmp_path, parent, child, map_child=True, boxes=[('img', p)],
                             verified=[('img', p, 1), ('img', c, 1)])
    assert summary(records['img'], classes)['exhaustive'] == [parent]


@pytest.mark.parametrize('parent,child,sibling', PAIRS)
def test_child_exhaustive_needs_child_boxes_and_parent_stays_independent(tmp_path, parent, child, sibling):
    p, c, _ = mids(parent, child)
    records, classes = setup(tmp_path, parent, child, map_child=True, boxes=[('img', c)],
                             verified=[('img', c, 1), ('img', p, 1)])
    # Child box present and verified: exhaustive for the child. The parent has no box of its own,
    # so it is not exhaustive even though the hierarchy relates them.
    assert summary(records['img'], classes) == dict(positive=[child], ignored=[], exhaustive=[child])
