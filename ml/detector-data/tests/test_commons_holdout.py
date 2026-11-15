"""Commons holdout: list, review root, review store guard and eval export. Synthetic images and labels only."""

import csv
import itertools
import json
from pathlib import Path

import pytest
from PIL import Image
from support import init, synthetic_root

from renoda_data import cli, commons_holdout as ch
from renoda_data import data, export
from renoda_data.review_server import Store

BY_SA = 'CC BY-SA 4.0'
HASH = 'a' * 40


@pytest.fixture(autouse=True)
def revision(monkeypatch):
    monkeypatch.setenv('RENODA_DATA_GIT_COMMIT', HASH)


@pytest.fixture
def private():
    with synthetic_root() as root:
        yield root


def jpeg(path, size, colour, orientation=None):
    image = Image.new('RGB', size, colour)
    if orientation:
        tags = image.getexif()
        tags[274] = orientation
        image.save(path, exif=tags)
    else:
        image.save(path)


@pytest.fixture
def pool(tmp_path):
    base = tmp_path.resolve() / 'public' / 'commons-stairs'
    (base / 'test').mkdir(parents=True)
    (base / 'train').mkdir()
    rows = []
    # a is stored 30 x 40 with EXIF orientation 6: baked it is 40 x 30.
    for split, name, size, orientation, extra in (
            ('test', 'a.jpg', (30, 40), 6, dict(title='Title a (12345678901).jpg')),
            ('test', 'b.jpg', (40, 30), None, dict(source_url='https://www.flickr.com/photos/someone/777/')),
            ('test', 'c.jpg', (40, 30), None, {}),
            ('train', 't.jpg', (40, 30), None, {})):
        path = base / split / name
        jpeg(path, size, (10, 60, 90), orientation)
        # The real manifest's keys (S0): author, bytes, file, licence, licence_url, roots, sha256, source_url, split, title.
        row = dict(file=f'{split}/{name}', title=f'Title {name}', author=f'Author {name}', licence=BY_SA,
                   licence_url='https://creativecommons.org/licenses/by-sa/4.0/', bytes=path.stat().st_size,
                   roots=['Staircases'], sha256=data.sha256(path), split=split,
                   source_url=f'https://commons.wikimedia.org/wiki/File:{name}')
        rows.append(dict(row, **extra))
    write_manifest(base, rows)
    return base


def write_manifest(base, rows):
    (base / 'manifest.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in rows))


def rewrite_rows(base, change):
    rows = [json.loads(line) for line in (base / 'manifest.jsonl').read_text().splitlines()]
    write_manifest(base, [change(r) or r for r in rows])


def manifest(base):
    return base / 'manifest.jsonl'


# ---- 2a

def test_holdout_list_round_trips_through_load_holdout(private, pool):
    result = ch.holdout_list(private, manifest(pool), 'doubts/commons-holdout.json')
    assert result['entries'] == 3 and result['flickr_ids'] == 2
    target = private.path('doubts', 'commons-holdout.json')
    assert target.stat().st_mode & 0o777 == 0o600
    value = json.loads(target.read_text())
    assert value[0] == {'file': 'commons-stairs/test/a.jpg', 'flickr_id': '12345678901'}
    assert value[1]['flickr_id'] == '777' and value[2] == {'file': 'commons-stairs/test/c.jpg'}
    config = {'public': {'manifest': str(pool.parent / 'manifest.jsonl'), 'holdout_dhashes': 'doubts/commons-holdout.json'}}
    loaded = export.load_holdout(private, config)
    assert loaded['entries'] == 3 and loaded['unmatched'] == 0 and loaded['sha256'] == result['sha256']
    assert loaded['flickr'] == {'flickr:12345678901', 'flickr:777'}
    with pytest.raises(ch.CommonsHoldoutError, match='HoldoutListExists'):
        ch.holdout_list(private, manifest(pool), 'doubts/commons-holdout.json')


def test_explicit_flickr_id_wins_and_files_must_match_rows(private, pool):
    rewrite_rows(pool, lambda r: r.update(flickr_id=99) if r['file'] == 'test/c.jpg' else None)
    ch.holdout_list(private, manifest(pool), 'doubts/list.json')
    assert json.loads(private.path('doubts', 'list.json').read_text())[2]['flickr_id'] == '99'
    jpeg(pool / 'test' / 'extra.jpg', (40, 30), (1, 2, 3))
    with pytest.raises(ch.CommonsHoldoutError, match='CommonsManifestMismatch'):
        ch.holdout_list(private, manifest(pool), 'doubts/other.json')


def test_bare_file_names_and_split_key_are_read(private, pool):
    rewrite_rows(pool, lambda r: r.update(file=r['file'].split('/')[1]) if r['split'] == 'test' else None)
    result = ch.holdout_list(private, manifest(pool), 'doubts/list.json')
    assert result['entries'] == 3
    assert json.loads(private.path('doubts', 'list.json').read_text())[2] == {'file': 'commons-stairs/test/c.jpg'}


# ---- 2b

def test_init_bakes_exif_and_writes_frames_meta_sources(private, pool):
    result = ch.review_init(private, 'commons-test', manifest(pool))
    assert result['frames'] == 3
    root = private.path('public-review', 'commons-test')
    frames = json.loads((root / 'frames.json').read_text())
    assert frames['keyframes'] == ['c0001', 'c0002', 'c0003']
    first = frames['frames'][0]
    assert (first['width'], first['height'], first['time_s']) == (40, 30, 0)
    with Image.open(root / 'frames' / 'c0001.jpg') as image:
        assert image.size == (40, 30) and not image.getexif().get(274)
    assert first['video_sha256'] == data.sha256(root / 'frames' / 'c0001.jpg')
    meta = json.loads((root / 'meta.json').read_text())
    assert (meta['kind'], meta['source'], meta['role']) == ('public', 'commons', 'test')
    sources = json.loads((root / 'sources.json').read_text())
    assert sources['c0001']['title'] == 'Title a (12345678901).jpg' and sources['c0001']['flickr_id'] == '12345678901'
    assert sources['c0001']['baked_sha256'] == first['video_sha256']
    assert not (root / 'prelabels.json').exists()
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewRootExists'):
        ch.review_init(private, 'commons-test', manifest(pool))


def test_png_source_is_baked_to_an_rgb_jpeg(private, pool):
    path = pool / 'test' / 'd.png'
    Image.new('RGBA', (50, 20), (10, 20, 30, 128)).save(path)
    rewrite_rows(pool, lambda r: r)
    with (pool / 'manifest.jsonl').open('a') as stream:
        stream.write(json.dumps(dict(file='test/d.png', title='Title d', author='Author d', licence='CC0',
                                     sha256=data.sha256(path), split='test')) + '\n')
    ch.review_init(private, 'png', manifest(pool))
    root = private.path('public-review', 'png')
    frames = json.loads((root / 'frames.json').read_text())['frames']
    assert [f['id'] for f in frames] == ['c0001', 'c0002', 'c0003', 'c0004']
    with Image.open(root / 'frames' / 'c0004.jpg') as image:
        assert (image.format, image.mode, image.size) == ('JPEG', 'RGB', (50, 20))
    assert frames[3]['video_sha256'] == json.loads((root / 'sources.json').read_text())['c0004']['baked_sha256']


def test_init_refusals_write_nothing(private, pool, monkeypatch):
    rewrite_rows(pool, lambda r: r.update(sha256='0' * 64) if r['file'] == 'test/b.jpg' else None)
    with pytest.raises(ch.CommonsHoldoutError, match='SourceShaMismatch'):
        ch.review_init(private, 'x', manifest(pool))
    rewrite_rows(pool, lambda r: r.update(sha256=data.sha256(pool / r['file'])))
    rewrite_rows(pool, lambda r: r.update(licence='CC BY-NC 4.0') if r['file'] == 'test/c.jpg' else None)
    with pytest.raises(export.DisallowedLicence):
        ch.review_init(private, 'x', manifest(pool))
    rewrite_rows(pool, lambda r: r.update(licence=BY_SA))
    monkeypatch.setattr(ch, 'MAX_PIXELS', 10)
    with pytest.raises(ch.CommonsHoldoutError, match='ImageTooLarge'):
        ch.review_init(private, 'x', manifest(pool))
    assert not private.path('public-review', 'x').exists() and not private.path('.tmp', 'commons-review-x').exists()


def test_planted_prelabels_refuse_review_and_eval(private, pool):
    ch.review_init(private, 'commons-test', manifest(pool))
    root = private.path('public-review', 'commons-test')
    private.write_json(root / 'prelabels.json', {'frames': {}})
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.commons_review(private, 'commons-test', 0)
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.commons_eval(private, 'out', 'commons-test')


# ---- 2c: the store

counter = itertools.count(1)


def box(cls, xyxy, instance=None, ignore=False):
    return dict(id=f'b{next(counter)}', **{'class': cls}, box=xyxy, instance_id=instance, ignore=ignore,
                accepted=True, origin='owner', provenance=[])


def certify(store, spec, regions=None):
    """What era8_inject.js does: boxes, then certifyAndFinish with its real (empty pending) payload."""
    labels = json.loads(json.dumps(store.labels))
    labels['inventory_done'] = True
    labels['objects'] = [dict(id=o, **{'class': c}) for o, c in spec.get('objects', [])]
    for key, boxes in spec['boxes'].items():
        labels['frames'][key]['boxes'] = boxes
        labels['frames'][key]['ignore_regions'] = (regions or {}).get(key, [])
    for frame in labels['frames'].values():
        frame.update(pending_classes=[], new_classes_started=False, pending_boxes=[], reviewed=True,
                     exhaustive=False, exhaustive_classes=[])
    labels['finished'] = False
    store.write(store.compute(labels), store.revision + 1)
    labels = json.loads(json.dumps(store.labels))
    for frame in labels['frames'].values():
        frame.update(exhaustive=True, exhaustive_classes=list(ch.NAMES))
    store.write(store.compute(labels), store.revision + 1)
    labels = json.loads(json.dumps(store.labels))
    labels['finished'] = True
    store.write(store.compute(labels), store.revision + 1)


SPEC = dict(objects=[('stairs_1', 'stairs'), ('rail_1', 'handrail'), ('bal_1', 'balustrade')], boxes={
    'c0001': [box('stairs', [2, 2, 30, 25], 'stairs_1'), box('handrail', [5, 5, 15, 15], ignore=True)],
    'c0002': [box('balustrade', [1, 1, 20, 20], 'bal_1'), box('stairs', [3, 3, 6, 6], 'stairs_1'),
              box('handrail', [20, 3, 24, 7], 'rail_1')],
    'c0003': []})


def make_review(private, pool, name='commons-test', spec=SPEC):
    ch.review_init(private, name, manifest(pool))
    root = private.path('public-review', name)
    store = ch.HoldoutStore(root, private, ch.NAMES)
    certify(store, spec, {'c0001': [[0, 0, 4, 4]]})
    return root, store


def test_store_starts_empty_certifies_three_classes_and_takes_the_real_payload(private, pool):
    ch.review_init(private, 'commons-test', manifest(pool))
    store = ch.HoldoutStore(private.path('public-review', 'commons-test'), private, ch.NAMES)
    assert store.classes == ch.NAMES
    assert all(f['boxes'] == [] for f in store.labels['frames'].values())
    certify(store, SPEC)  # empty pending lists and new_classes_started false on every frame: accepted
    assert store.labels['finished'] is True
    assert all(f['exhaustive_classes'] == ch.NAMES for f in store.labels['frames'].values())
    assert all(b['origin'] == 'owner' for f in store.labels['frames'].values() for b in f['boxes'])


@pytest.mark.parametrize('change', [dict(pending_boxes=[box('stairs', [1, 1, 9, 9])]),
                                    dict(pending_classes=['stairs']), dict(new_classes_started=True)])
def test_store_refuses_only_non_empty_pending(private, pool, change):
    ch.review_init(private, 'commons-test', manifest(pool))
    store = ch.HoldoutStore(private.path('public-review', 'commons-test'), private, ch.NAMES)
    labels = json.loads(json.dumps(store.labels))
    labels['frames']['c0001'].update(change)
    with pytest.raises(ch.CommonsHoldoutError, match='PendingNotAllowed'):
        store.compute(labels)
    labels['frames']['c0001'].update(pending_boxes=[], pending_classes=[], new_classes_started=False)
    assert store.compute(labels)['frames']['c0001']['boxes'] == []
    assert Store.compute is not ch.HoldoutStore.compute


# ---- 2d

def test_eval_writes_the_frozen_set(private, pool):
    make_review(private, pool)
    summary = ch.commons_eval(private, 'commons-holdout-2026-11', 'commons-test')
    destination = private.path('eval', 'commons-holdout-2026-11')
    coco = json.loads((destination / 'val.json').read_text())
    classes = export.latest_classes()[0]
    assert len(coco['categories']) == 88 and [c['name'] for c in coco['categories']] == classes
    assert [classes[i - 1] for i in (86, 87, 88)] == ch.NAMES
    assert [im['file_name'] for im in coco['images']] == [
        str(destination / 'images' / f'c000{n}.jpg') for n in (1, 2, 3)]
    assert all(im['source'] == 'commons' and im['exhaustive_category_ids'] == [86, 87, 88] for im in coco['images'])
    assert all(Path(im['file_name']).is_file() for im in coco['images'])
    first, second, third = coco['images']
    assert (first['width'], first['height']) == (40, 30)
    # positive stairs; the handrail ignore box and the frame region
    assert [(a['category_id'], a['bbox'], a['iscrowd']) for a in coco['annotations'] if a['image_id'] == first['id']] == [
        (86, [2, 2, 28, 23], 0)]
    assert first['ignore_regions'] == [dict(bbox=[0, 0, 4, 4], category_id=None),
                                       dict(bbox=[5, 5, 15, 15], category_id=88)]
    # 3 px stairs box -> class ignore; positives elsewhere
    assert {(a['category_id']) for a in coco['annotations'] if a['image_id'] == second['id']} == {87, 88}
    assert second['ignore_regions'] == [dict(bbox=[3, 3, 6, 6], category_id=86)]
    assert third['ignore_regions'] == [] and not [a for a in coco['annotations'] if a['image_id'] == third['id']]
    assert summary['images'] == 3 and summary['boxes'] == dict(stairs=1, balustrade=1, handrail=1)
    assert summary['images_without_objects'] == 1 and summary['dropped'] == 0
    assert summary['ignore_regions'] == dict(stairs=1, balustrade=0, handrail=1, frame=1)
    # attribution: the fixed 5 fields, title included, no titles elsewhere
    rows = list(csv.DictReader((destination / 'ATTRIBUTION.csv').open()))
    assert [r['title'] for r in rows] == ['Title a (12345678901).jpg', 'Title b.jpg', 'Title c.jpg']
    assert rows[0]['licence'] == BY_SA and rows[0]['author'] == 'Author a.jpg' and rows[0]['source'] == 'commons'
    assert rows[1]['original_url'] == 'https://www.flickr.com/photos/someone/777/' and rows[2]['author_url'] == ''
    assert 'Title' not in json.dumps(coco)
    assert 'evaluation only' in (destination / 'NOTICE.txt').read_text()
    holdout = json.loads((destination / 'holdout.json').read_text())
    assert holdout['val_sha256'] == data.sha256(destination / 'val.json') == summary['val_sha256']
    assert holdout['sources_sha256'] == data.sha256(destination / 'sources.json')
    manifest_json = json.loads((destination / 'export.json').read_text())
    assert manifest_json['codes'] == {'val': []} and manifest_json['kind'] == 'commons-holdout'
    assert manifest_json['git_commit'] == HASH and manifest_json['val_sha256'] == summary['val_sha256']
    with pytest.raises(ch.CommonsHoldoutError, match='EvalExists'):
        ch.commons_eval(private, 'commons-holdout-2026-11', 'commons-test')


def mutate(private, root, change):
    record = private.read_json(root / 'labels.json')
    change(record['labels'])
    private.write_json(root / 'labels.json', record)


def first_frame(labels):
    return labels['frames']['c0001']


@pytest.mark.parametrize('reason, change', [
    ('ReviewNotFinished', lambda L: L.update(finished=False)),
    ('ReviewNotFinished', lambda L: L.update(inventory_done=False)),
    ('FrameNotExhaustive', lambda L: first_frame(L).update(reviewed=False)),
    ('FrameNotExhaustive', lambda L: first_frame(L).update(exhaustive=False)),
    ('FrameNotExhaustive', lambda L: first_frame(L).update(exhaustive_classes=['stairs'])),
    ('FrameNotExhaustive', lambda L: first_frame(L).update(exhaustive_classes=ch.NAMES + ['mirror'])),
    ('NonOwnerBox', lambda L: first_frame(L)['boxes'][0].update(origin='teacher')),
    ('PendingNotAllowed', lambda L: first_frame(L).update(pending_boxes=[box('stairs', [1, 1, 9, 9])])),
    ('PendingNotAllowed', lambda L: first_frame(L).update(pending_classes=['stairs'])),
    ('PendingNotAllowed', lambda L: first_frame(L).update(new_classes_started=True)),
    ('ObjectIdentityRequired', lambda L: first_frame(L)['boxes'][0].update(instance_id=None)),
    ('UnacceptedBox', lambda L: first_frame(L)['boxes'][0].update(accepted=False)),
])
def test_eval_refusals(private, pool, reason, change):
    root, _ = make_review(private, pool)
    mutate(private, root, change)
    with pytest.raises(ch.CommonsHoldoutError, match=reason):
        ch.commons_eval(private, 'holdout', 'commons-test')
    assert not private.path('eval', 'holdout').exists() and not private.path('.tmp', 'commons-eval-holdout').exists()


def test_eval_refuses_duplicate_instance_in_one_image_but_allows_across_images(private, pool):
    spec = dict(SPEC, boxes=dict(SPEC['boxes'], c0001=[box('stairs', [2, 2, 30, 25], 'stairs_1'),
                                                       box('stairs', [3, 3, 12, 12], 'stairs_1')]))
    make_review(private, pool, spec=spec)
    with pytest.raises(ch.CommonsHoldoutError, match='PhysicalIdentityRequired'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    # SPEC itself reuses stairs_1 in two different images and passes (test_eval_writes_the_frozen_set).


def test_eval_refuses_a_live_review_and_unexpected_class_era(private, pool, monkeypatch):
    import os
    root, _ = make_review(private, pool)
    (root / '.review.lock').write_text(str(os.getpid()))
    with pytest.raises(ValueError, match='ReviewLocked'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    (root / '.review.lock').write_text('999999999')  # a dead PID is cleared
    monkeypatch.setattr(export, 'latest_classes', lambda **k: (['x'] * 85, 'h'))
    with pytest.raises(ch.CommonsHoldoutError, match='UnexpectedClassEra'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    assert not (root / '.review.lock').exists()


def test_malformed_dropped_json_and_test_row_outside_test_dir_are_refusals(private, pool):
    root, _ = make_review(private, pool)
    private.write_json(root / 'dropped.json', [{'reason': 'person'}])
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewSourcesMismatch'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    rewrite_rows(pool, lambda r: r.update(split='test') if r['file'] == 'train/t.jpg' else None)
    with pytest.raises(ch.CommonsHoldoutError, match='CommonsManifestMismatch'):
        ch.holdout_list(private, manifest(pool), 'doubts/x.json')
    rewrite_rows(pool, lambda r: r.update(split='train') if r['file'] == 'train/t.jpg' else None)
    with pytest.raises(ch.CommonsHoldoutError, match='PublicRootMismatch'):
        ch.holdout_list(private, manifest(pool), 'doubts/x.json', public_root=pool / 'train')


def test_eval_refuses_changed_pixels_and_inconsistent_sources(private, pool):
    root, _ = make_review(private, pool)
    sources = private.read_json(root / 'sources.json')
    sources.pop('c0003')
    private.write_json(root / 'sources.json', sources)
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewSourcesMismatch'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    sources['c0003'] = dict(sources['c0002'], baked_sha256='0' * 64)
    private.write_json(root / 'sources.json', sources)
    with pytest.raises(ch.CommonsHoldoutError, match='BakedShaMismatch'):
        ch.commons_eval(private, 'holdout', 'commons-test')
    sources['c0003'] = dict(sources['c0002'], baked_sha256=data.sha256(root / 'frames' / 'c0003.jpg'))
    private.write_json(root / 'sources.json', sources)
    jpeg(root / 'frames' / 'c0001.jpg', (40, 30), (200, 0, 0))
    with pytest.raises(ch.CommonsHoldoutError, match='BakedShaMismatch'):
        ch.commons_eval(private, 'holdout', 'commons-test')


def test_drop_is_reconciled_with_sources(private, pool):
    ch.review_init(private, 'commons-test', manifest(pool))
    root = private.path('public-review', 'commons-test')
    store = ch.HoldoutStore(root, private, ch.NAMES)
    store.drop('c0003', 'person')
    certify(store, dict(SPEC, boxes={k: v for k, v in SPEC['boxes'].items() if k != 'c0003'}))
    summary = ch.commons_eval(private, 'holdout', 'commons-test')
    assert summary['images'] == 2 and summary['dropped'] == 1
    coco = json.loads((private.path('eval', 'holdout') / 'val.json').read_text())
    assert [im['frame_id'] for im in coco['images']] == ['c0001', 'c0002']
    assert 'c0003' in json.loads((private.path('eval', 'holdout') / 'sources.json').read_text())
    # a tombstone that disagrees with sources/frames is refused
    private.write_json(root / 'dropped.json', [])
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewSourcesMismatch'):
        ch.commons_eval(private, 'again', 'commons-test')


def test_forget_runs_with_the_holdout_present(private, pool):
    make_review(private, pool)
    ch.commons_eval(private, 'commons-holdout-2026-11', 'commons-test')
    init(private, 'E01')
    result = data.forget(private, 'E01', 'E01')
    assert result['code'] == 'E01'
    assert private.path('eval', 'commons-holdout-2026-11', 'val.json').is_file()
    assert private.path('eval', 'commons-holdout-2026-11', 'images', 'c0001.jpg').is_file()


# ---- CLI

def test_cli_public_commands_do_not_fall_into_prepare(private, pool, capsys):
    parsed = cli.parser().parse_args(['public', 'commons-holdout-list', '--manifest', 'm', '--out', 'o'])
    assert (parsed.command, parsed.public_command, parsed.public_root) == ('public', 'commons-holdout-list', None)
    assert cli.parser().parse_args(['public', 'commons-review', 'n']).port == 8766
    assert cli.main(['public', 'commons-holdout-list', '--manifest', str(manifest(pool)),
                     '--out', 'doubts/h.json']) == 0
    assert json.loads(capsys.readouterr().out)['entries'] == 3
    assert cli.main(['public', 'commons-holdout-list', '--manifest', str(manifest(pool)),
                     '--out', 'doubts/h.json']) == 1
    assert json.loads(capsys.readouterr().err)['error'] == 'HoldoutListExists'
    assert cli.main(['public', 'commons-review-init', 'commons-test', '--manifest', str(manifest(pool))]) == 0
    assert json.loads(capsys.readouterr().out)['frames'] == 3
