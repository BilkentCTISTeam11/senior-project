"""Commons TRAIN path (DETECTOR-ERA8B-SPEC Part B): init, store, freeze, export loader. Synthetic images only."""

import json
import random
import shutil

import pytest
import test_commons_holdout as base
from PIL import Image
from support import init, synthetic_root

from renoda_data import commons_holdout as ch
from renoda_data import data, export
from renoda_data.review_server import Store

BY_SA, BY, PD = 'CC BY-SA 4.0', 'CC BY 4.0', 'CC0'
HOLDOUT = 'commons-holdout-2026-11'


@pytest.fixture(autouse=True)
def revision(monkeypatch):
    monkeypatch.setenv('RENODA_DATA_GIT_COMMIT', base.HASH)


@pytest.fixture
def private():
    with synthetic_root() as root:
        yield root


def noise(path, seed, size=(60, 40), exif=None):
    rng = random.Random(seed)
    image = Image.new('RGB', size)
    image.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(size[0] * size[1])])
    if exif:
        tags = image.getexif()
        tags[274] = exif
        image.save(path, quality=95, exif=tags)
    else:
        image.save(path, quality=95)


def add_row(pool, split, name, seed, *, size=(60, 40), exif=None, licence=BY_SA, copy_of=None, **extra):
    """Append one manifest row; `copy_of` writes the same bytes as another file (same sha)."""
    path = pool / split / name
    if copy_of:
        shutil.copyfile(copy_of, path)
    else:
        noise(path, seed, size, exif)
    row = dict(file=f'{split}/{name}', title=f'Title {name}', author=f'Author {name}', licence=licence,
               roots=['Staircases'], sha256=data.sha256(path), split=split,
               source_url=f'https://commons.wikimedia.org/wiki/File:{name}')
    with (pool / 'manifest.jsonl').open('a') as stream:
        stream.write(json.dumps(dict(row, **extra)) + '\n')
    return path


@pytest.fixture
def pool(tmp_path):
    """Three test rows (the holdout) and no train rows yet; the manifest is appended to by add_row."""
    root = tmp_path.resolve() / 'public' / 'commons-stairs'
    (root / 'test').mkdir(parents=True)
    (root / 'train').mkdir()
    (root / 'manifest.jsonl').write_text('')
    add_row(root, 'test', 'a.jpg', 1, size=(30, 40), exif=6, title='Title a (12345678901).jpg')
    add_row(root, 'test', 'b.jpg', 2, source_url='https://www.flickr.com/photos/someone/777/')
    add_row(root, 'test', 'c.jpg', 3)
    return root


@pytest.fixture
def holdout(private, pool):
    """The frozen holdout (eval/commons-holdout-2026-11) built through the real review and eval path."""
    base.make_review(private, pool)
    return ch.commons_eval(private, HOLDOUT, 'commons-test')


def manifest(pool):
    return pool / 'manifest.jsonl'


def init_train(private, pool, name='train-test', **kwargs):
    return ch.train_init(private, name, manifest(pool), f'eval/{HOLDOUT}', **kwargs)


def names(private, name='train-test'):
    root = private.path('public-review', name)
    return [f['id'] for f in json.loads((root / 'frames.json').read_text())['frames']]


# ---- init

def test_init_separates_from_the_holdout_and_reports_only_same_author(private, pool, holdout):
    b = pool / 'test' / 'b.jpg'
    add_row(pool, 'train', 'same-sha.jpg', 0, copy_of=b)
    # b re-encoded smaller with a different sha: caught by the dHash (distance <= 10), not the sha
    with Image.open(b) as image:
        image.resize((45, 30)).save(pool / 'train' / 'near.jpg', quality=70)
    row = dict(file='train/near.jpg', title='Near duplicate', author='Someone', licence=BY, roots=['Staircases'],
               sha256=data.sha256(pool / 'train' / 'near.jpg'), split='train', source_url='https://x.invalid/near')
    with manifest(pool).open('a') as stream:
        stream.write(json.dumps(row) + '\n')
    add_row(pool, 'train', 'by-flickr.jpg', 11, source_url='https://www.flickr.com/photos/other/777/')
    add_row(pool, 'train', 'series.jpg', 12, title='Title c (2).jpg')
    add_row(pool, 'train', 'rotated.jpg', 13, size=(30, 40), exif=6, title='Rotated kept', author='Nobody')
    add_row(pool, 'train', 'same-author.jpg', 14, title='Keep one', author='Author a.jpg')
    add_row(pool, 'train', 'same-author-other-category.jpg', 15, title='Keep two', author='Author b.jpg',
            roots=['Other'])
    add_row(pool, 'train', 'by-sa.jpg', 16, title='Keep three', author='Third', licence=PD)
    private.mkdir('doubts')
    private.write_json(private.path('doubts', 'sidecar.json'), [dict(flickr_id=4242)])
    add_row(pool, 'train', 'by-sidecar.jpg', 17, source_url='https://www.flickr.com/photos/other/4242/')
    result = init_train(private, pool, holdout='doubts/sidecar.json')
    assert result['rows'] == 9 and result['frames'] == 4
    assert result['excluded'] == dict(same_sha=1, dhash=1, flickr_id=2, title_series=1)
    assert result['same_author_category_report_only'] == 1
    assert result['licence_kinds'] == dict(pd=1, **{'cc-by-sa': 3})
    root = private.path('public-review', 'train-test')
    reasons = {e['id']: e['reason'] for e in json.loads((root / 'excluded.json').read_text())}
    assert reasons == {'same-sha.jpg': 'same_sha', 'near.jpg': 'dhash', 'by-flickr.jpg': 'flickr_id',
                       'by-sidecar.jpg': 'flickr_id', 'series.jpg': 'title_series'}
    frames = json.loads((root / 'frames.json').read_text())
    assert [f['id'] for f in frames['frames']] == ['t0001', 't0002', 't0003', 't0004'] == frames['keyframes']
    sources = json.loads((root / 'sources.json').read_text())
    assert sorted(sources[k]['title'] for k in frames['keyframes']) == sorted(
        ['Rotated kept', 'Keep one', 'Keep two', 'Keep three'])
    meta = json.loads((root / 'meta.json').read_text())
    assert (meta['kind'], meta['source'], meta['role']) == ('public', 'commons-train', 'train')
    assert meta['holdout_sha256'] == holdout['val_sha256'] and meta['holdout_eval'] == HOLDOUT
    assert not (root / 'prelabels.json').exists() and not list(root.glob('teacher-*.json'))
    assert all(s['licence_kind'] in ('cc-by-sa', 'pd') for s in sources.values())
    rotated = next(k for k, s in sources.items() if s['title'] == 'Rotated kept')
    with Image.open(root / 'frames' / f'{rotated}.jpg') as image:
        assert image.size == (40, 30) and not image.getexif().get(274)
    # the test rows never enter
    assert not any(s['title'].startswith('Title a') for s in sources.values())


def test_a_train_copy_close_only_after_exif_transpose_is_excluded(private, pool, holdout):
    # holdout a is stored 30x40 with EXIF 6 (baked 40x30); this copy keeps the sideways pixels and EXIF, new sha
    with Image.open(pool / 'test' / 'a.jpg') as image:
        image.save(pool / 'train' / 'rot.jpg', quality=80, exif=image.getexif())
    row = dict(file='train/rot.jpg', title='Unrelated name', author='Zed', licence=BY, roots=['Other'],
               sha256=data.sha256(pool / 'train' / 'rot.jpg'), split='train', source_url='https://x.invalid/rot')
    with manifest(pool).open('a') as stream:
        stream.write(json.dumps(row) + '\n')
    add_row(pool, 'train', 'keep.jpg', 81, title='Keep it')
    from renoda_data import public_meta
    stored = public_meta.dhash(pool / 'train' / 'rot.jpg')
    reference = [public_meta.dhash(p) for p in private.path('eval', HOLDOUT, 'images').iterdir()]
    assert all((stored ^ h).bit_count() > ch.HOLDOUT_TRAIN_DISTANCE for h in reference)  # not caught as stored
    assert init_train(private, pool)['excluded'] == dict(dhash=1)


def test_holdout_sha_pin_sources_sha_and_public_root(private, pool, holdout):
    add_row(pool, 'train', 'x.jpg', 82)
    good = holdout['val_sha256']
    with pytest.raises(ch.CommonsHoldoutError, match='HoldoutShaMismatch'):
        init_train(private, pool, holdout_sha='0' * 64)
    with pytest.raises(ch.CommonsHoldoutError, match='InvalidHoldoutSha'):
        init_train(private, pool, holdout_sha='abc')
    assert not private.path('public-review', 'train-test').exists()
    # S2: the eval sources.json is bound to its export.json
    eval_dir = private.path('eval', HOLDOUT)
    original = (eval_dir / 'sources.json').read_text()
    (eval_dir / 'sources.json').write_text(original + ' ')
    with pytest.raises(ch.CommonsHoldoutError, match='HoldoutShaMismatch'):
        init_train(private, pool, holdout_sha=good)
    (eval_dir / 'sources.json').write_text(original)
    assert init_train(private, pool, holdout_sha=good, public_root=pool.parent)['frames'] == 1


def test_freeze_records_the_bindings_and_reports_the_same_author_count(private, pool, holdout):
    make_train_review(private, pool)
    summary = ch.train_freeze(private, 'frozen', 'train-test')
    destination = private.path('public-labelled', 'frozen')
    labelled = json.loads((destination / 'labelled.json').read_text())
    for key, file in (('sources_sha256', 'sources.json'), ('excluded_sha256', 'excluded.json')):
        assert labelled[key] == data.sha256(destination / file)
    assert labelled['holdout_eval'] == HOLDOUT
    assert labelled['holdout_sources_sha256'] == data.sha256(private.path('eval', HOLDOUT, 'sources.json'))
    assert summary['same_author_category_report_only'] == 0


def test_init_refusals_write_nothing(private, pool, holdout, monkeypatch):
    add_row(pool, 'train', 'x.jpg', 21)
    add_row(pool, 'train', 'y.jpg', 22)
    rows = [json.loads(line) for line in manifest(pool).read_text().splitlines()]

    base.write_manifest(pool, [dict(r, sha256='0' * 64) if r['file'] == 'train/y.jpg' else r for r in rows])
    with pytest.raises(ch.CommonsHoldoutError, match='SourceShaMismatch'):
        init_train(private, pool)
    base.write_manifest(pool, rows)
    for licence in ('CC BY-NC 4.0', 'CC BY-ND 4.0', 'All rights reserved', ''):
        base.write_manifest(pool, [dict(r, licence=licence) if r['file'] == 'train/y.jpg' else r for r in rows])
        with pytest.raises(export.DisallowedLicence):
            init_train(private, pool)
    base.write_manifest(pool, rows)
    monkeypatch.setattr(ch, 'MAX_PIXELS', 10)
    with pytest.raises(ch.CommonsHoldoutError, match='ImageTooLarge'):
        init_train(private, pool)
    monkeypatch.undo()
    monkeypatch.setenv('RENODA_DATA_GIT_COMMIT', base.HASH)
    assert not private.path('public-review', 'train-test').exists()
    assert not private.path('.tmp', 'commons-train-review-train-test').exists()
    init_train(private, pool)
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewRootExists'):
        init_train(private, pool)


def test_init_refuses_when_every_row_is_excluded_and_a_changed_or_missing_holdout(private, pool, holdout):
    add_row(pool, 'train', 'copy.jpg', 0, copy_of=pool / 'test' / 'c.jpg')
    with pytest.raises(ch.CommonsHoldoutError, match='NoTrainRows'):
        init_train(private, pool)
    add_row(pool, 'train', 'ok.jpg', 31)
    eval_dir = private.path('eval', HOLDOUT)
    (eval_dir / 'val.json').write_text((eval_dir / 'val.json').read_text() + ' ')
    with pytest.raises(ch.CommonsHoldoutError, match='HoldoutShaMismatch'):
        init_train(private, pool)
    with pytest.raises(ch.CommonsHoldoutError, match='NotACommonsHoldout'):
        ch.train_init(private, 'other', manifest(pool), 'eval/missing')
    with pytest.raises(ch.CommonsHoldoutError, match='InvalidHoldoutName'):
        ch.train_init(private, 'other', manifest(pool), '../x')
    assert not private.path('public-review', 'train-test').exists()


def test_train_rows_must_match_the_train_folder_exactly(private, pool, holdout):
    add_row(pool, 'train', 'x.jpg', 41)
    noise(pool / 'train' / 'stray.jpg', 42)
    with pytest.raises(ch.CommonsHoldoutError, match='CommonsManifestMismatch'):
        init_train(private, pool)


def test_title_stem_rules():
    assert ch.title_stem('File:Staircase (12).jpg') == ch.title_stem('Staircase 7.JPG') == 'staircase'
    assert ch.title_stem('Staircase-3.png') == ch.title_stem('Staircase_4.jpg') == 'staircase'
    assert ch.title_stem('IMG_0001.jpg') is None and ch.title_stem('') is None and ch.title_stem(None) is None
    assert ch.title_stem('Handrail A') == 'handrail a'


# ---- store: from scratch

def test_store_refuses_planted_prelabels_and_pending(private, pool, holdout):
    add_row(pool, 'train', 'x.jpg', 51)
    init_train(private, pool)
    root = private.path('public-review', 'train-test')
    store = ch.TrainStore(root, private, ch.NAMES)
    assert store.classes == ch.NAMES and all(f['boxes'] == [] for f in store.labels['frames'].values())
    labels = json.loads(json.dumps(store.labels))
    labels['frames']['t0001'].update(pending_boxes=[base.box('stairs', [1, 1, 9, 9])])
    with pytest.raises(ch.CommonsHoldoutError, match='PendingNotAllowed'):
        store.compute(labels)
    assert issubclass(ch.TrainStore, Store)
    private.write_json(root / 'prelabels.json', {'frames': {'t0001': [dict(box=[1, 1, 5, 5], **{'class': 'stairs'})]}})
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.TrainStore(root, private, ch.NAMES)
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.commons_train_review(private, 'train-test', 0)
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.train_freeze(private, 'frozen', 'train-test')
    (root / 'prelabels.json').unlink()
    private.write_json(root / 'teacher-dino.json', {})
    with pytest.raises(ch.CommonsHoldoutError, match='PrelabelsPresent'):
        ch.commons_train_review(private, 'train-test', 0)
    assert not private.path('public-labelled', 'frozen').exists()


def test_a_holdout_or_test_review_root_is_not_a_train_review(private, pool, holdout):
    with pytest.raises(ch.CommonsHoldoutError, match='NotACommonsTrainReview'):
        ch.commons_train_review(private, 'commons-test', 0)
    with pytest.raises(ch.CommonsHoldoutError, match='NotACommonsTrainReview'):
        ch.train_freeze(private, 'frozen', 'commons-test')
    add_row(pool, 'train', 'x.jpg', 52)
    init_train(private, pool)
    with pytest.raises(ch.CommonsHoldoutError, match='NotACommonsReview'):
        ch.commons_review(private, 'train-test', 0)
    with pytest.raises(ch.CommonsHoldoutError, match='NotACommonsReview'):
        ch.commons_eval(private, 'out', 'train-test')


# ---- freeze

SPEC = dict(objects=[('stairs_1', 'stairs'), ('rail_1', 'handrail'), ('bal_1', 'balustrade')], boxes={
    't0001': [base.box('stairs', [2, 2, 30, 25], 'stairs_1'), base.box('handrail', [5, 5, 15, 15], ignore=True)],
    't0002': [base.box('balustrade', [1, 1, 20, 20], 'bal_1'), base.box('stairs', [3, 3, 6, 6], 'stairs_1'),
              base.box('handrail', [20, 3, 24, 7], 'rail_1')]})


def make_train_review(private, pool, spec=SPEC):
    add_row(pool, 'train', 'x.jpg', 61, licence=BY)
    add_row(pool, 'train', 'y.jpg', 62, source_url='https://www.flickr.com/photos/z/90210/')
    init_train(private, pool)
    root = private.path('public-review', 'train-test')
    store = ch.TrainStore(root, private, ch.NAMES)
    base.certify(store, spec, {'t0001': [[0, 0, 4, 4]]})
    return root, store


def test_freeze_writes_the_labelled_set_and_export_loads_it(private, pool, holdout):
    root, _ = make_train_review(private, pool)
    summary = ch.train_freeze(private, 'commons-train-2026-11', 'train-test')
    destination = private.path('public-labelled', 'commons-train-2026-11')
    assert sorted(p.name for p in destination.iterdir()) == [
        'excluded.json', 'images', 'labelled.json', 'labels.json', 'sources.json']
    assert not destination.parent.parent.joinpath('eval', 'commons-train-2026-11').exists()
    assert summary['images'] == 2 and summary['boxes'] == dict(stairs=1, balustrade=1, handrail=1)
    assert summary['ignore_regions'] == dict(stairs=1, balustrade=0, handrail=1, frame=1)
    assert summary['licence_counts'] == {'cc-by': 1, 'cc-by-sa': 1}
    assert summary['labels_sha256'] == data.sha256(destination / 'labels.json') == json.loads(
        (destination / 'labelled.json').read_text())['labels_sha256']
    assert summary['holdout_sha256'] == holdout['val_sha256']
    labels = json.loads((destination / 'labels.json').read_text())
    first = labels['frames']['t0001']
    assert first['boxes'] == [dict(bbox=[2, 2, 28, 23], instance_id='stairs_1', **{'class': 'stairs'})]
    assert first['ignore_regions'] == [dict(bbox=[0, 0, 4, 4], **{'class': None}),
                                       dict(bbox=[5, 5, 15, 15], **{'class': 'handrail'})]  # class-specific
    assert all((destination / 'images' / f['file']).is_file() for f in labels['frames'].values())
    with pytest.raises(ch.CommonsHoldoutError, match='LabelledExists'):
        ch.train_freeze(private, 'commons-train-2026-11', 'train-test')
    # the export loader accepts exactly this set and puts it into scope [86, 87, 88]
    config = dict(classes=export.latest_classes()[0], public=dict(commons_train='public-labelled/commons-train-2026-11'))
    loaded = export.load_commons_train(private, config)
    records = loaded['records']
    assert [r['key'] for r in records] == ['commons-train:t0001', 'commons-train:t0002']
    assert all(r['image']['exhaustive_category_ids'] == [86, 87, 88] and r['image']['source'] == 'commons-train'
               and r['split'] == 'train' for r in records)
    assert records[1]['group_keys'] == ['flickr:90210']
    assert records[0]['attribution'] == dict(licence=BY, author='Author x.jpg', author_url='',
                                             original_url='https://commons.wikimedia.org/wiki/File:x.jpg',
                                             title='Title x.jpg')
    assert records[0]['annotations'][0]['category_id'] == 86 and records[1]['annotations'][0]['category_id'] == 87


@pytest.mark.parametrize('reason, change', [
    ('ReviewNotFinished', lambda L: L.update(finished=False)),
    ('ReviewNotFinished', lambda L: L.update(inventory_done=False)),
    ('FrameNotExhaustive', lambda L: L['frames']['t0001'].update(reviewed=False)),
    ('FrameNotExhaustive', lambda L: L['frames']['t0001'].update(exhaustive_classes=['stairs'])),
    ('FrameNotExhaustive', lambda L: L['frames']['t0001'].update(exhaustive_classes=ch.NAMES + ['mirror'])),
    ('NonOwnerBox', lambda L: L['frames']['t0001']['boxes'][0].update(origin='teacher')),
    ('PendingNotAllowed', lambda L: L['frames']['t0001'].update(pending_boxes=[base.box('stairs', [1, 1, 9, 9])])),
    ('PendingNotAllowed', lambda L: L['frames']['t0001'].update(new_classes_started=True)),
    ('ObjectIdentityRequired', lambda L: L['frames']['t0001']['boxes'][0].update(instance_id=None)),
    ('PhysicalIdentityRequired', lambda L: L['frames']['t0001']['boxes'].append(
        dict(L['frames']['t0001']['boxes'][0], id='dup', box=[3, 3, 12, 12]))),
    ('UnacceptedBox', lambda L: L['frames']['t0001']['boxes'][0].update(accepted=False)),
])
def test_freeze_refusals_write_nothing(private, pool, holdout, reason, change):
    root, _ = make_train_review(private, pool)
    record = private.read_json(root / 'labels.json')
    change(record['labels'])
    private.write_json(root / 'labels.json', record)
    with pytest.raises(ch.CommonsHoldoutError, match=reason):
        ch.train_freeze(private, 'frozen', 'train-test')
    assert not private.path('public-labelled', 'frozen').exists()
    assert not private.path('.tmp', 'commons-train-frozen').exists()


def test_freeze_refuses_changed_pixels_sources_holdout_and_non_exhaustive_start(private, pool, holdout):
    root, _ = make_train_review(private, pool)
    sources = private.read_json(root / 'sources.json')
    saved = dict(sources)
    sources.pop('t0002')
    private.write_json(root / 'sources.json', sources)
    with pytest.raises(ch.CommonsHoldoutError, match='ReviewSourcesMismatch'):
        ch.train_freeze(private, 'frozen', 'train-test')
    sources['t0002'] = dict(saved['t0002'], baked_sha256='0' * 64)
    private.write_json(root / 'sources.json', sources)
    with pytest.raises(ch.CommonsHoldoutError, match='BakedShaMismatch'):
        ch.train_freeze(private, 'frozen', 'train-test')
    private.write_json(root / 'sources.json', saved)
    base.jpeg(root / 'frames' / 't0001.jpg', (60, 40), (200, 0, 0))
    with pytest.raises(ch.CommonsHoldoutError, match='BakedShaMismatch'):
        ch.train_freeze(private, 'frozen', 'train-test')
    assert not private.path('public-labelled', 'frozen').exists()


def test_freeze_refuses_a_changed_holdout_and_a_stale_review_lock_is_cleared(private, pool, holdout):
    root, _ = make_train_review(private, pool)
    eval_dir = private.path('eval', HOLDOUT)
    original = (eval_dir / 'val.json').read_text()
    (eval_dir / 'val.json').write_text(original + ' ')
    (root / '.review.lock').write_text('999999999')
    with pytest.raises(ch.CommonsHoldoutError, match='HoldoutShaMismatch'):
        ch.train_freeze(private, 'frozen', 'train-test')
    (eval_dir / 'val.json').write_text(original)
    import os
    (root / '.review.lock').write_text(str(os.getpid()))
    with pytest.raises(ValueError, match='ReviewLocked'):
        ch.train_freeze(private, 'frozen', 'train-test')


def test_cli_train_commands(private, pool, holdout, capsys):
    from renoda_data import cli
    add_row(pool, 'train', 'x.jpg', 71)
    parsed = cli.parser().parse_args(['public', 'commons-train-init', 'n', '--manifest', 'm',
                                      '--holdout-eval', 'eval/h', '--holdout', 'doubts/s.json'])
    assert (parsed.public_command, parsed.holdout_eval, parsed.holdout) == ('commons-train-init', 'eval/h', 'doubts/s.json')
    assert cli.parser().parse_args(['public', 'commons-train-review', 'n']).port == 8767
    assert cli.parser().parse_args(['public', 'commons-train-freeze', 'n', '--review', 'r']).review == 'r'
    assert cli.main(['public', 'commons-train-init', 'train-test', '--manifest', str(manifest(pool)),
                     '--holdout-eval', f'eval/{HOLDOUT}']) == 0
    assert json.loads(capsys.readouterr().out)['frames'] == 1
    assert cli.main(['public', 'commons-train-freeze', 'frozen', '--review', 'train-test']) == 1
    assert json.loads(capsys.readouterr().err)['error'] == 'ReviewNotFinished'


def test_forget_runs_with_public_labelled_present(private, pool, holdout):
    make_train_review(private, pool)
    ch.train_freeze(private, 'commons-train-2026-11', 'train-test')
    init(private, 'E01')
    assert data.forget(private, 'E01', 'E01')['code'] == 'E01'
    assert private.path('public-labelled', 'commons-train-2026-11', 'labels.json').is_file()
    assert private.path('eval', HOLDOUT, 'val.json').is_file()


def test_new_class_positives_breaks_out_the_commons_train_source():
    classes = export.latest_classes()[0]
    counts = dict(class_box_counts=dict(train={'commons-train': {'stairs': 3}}, val={}))
    result = export.new_class_positives(counts, classes, classes, ('commons-train',))
    assert result['stairs']['commons-train'] == 3 and result['handrail']['commons-train'] == 0
    # without the extra source the key appears only where boxes exist; the era7/era8 shape is unchanged
    assert 'commons-train' in export.new_class_positives(counts, classes, classes)['stairs']
    assert 'commons-train' not in export.new_class_positives(dict(class_box_counts=dict(train={}, val={})), classes, classes)['stairs']
