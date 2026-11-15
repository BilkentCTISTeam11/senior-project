"""build-stairs-manifest on fixture Open Images metadata only: local CSVs, never a download."""

import csv
import json
import socket
from unittest.mock import patch

import pytest
import yaml
from PIL import Image

from renoda_data import cli
from renoda_data import public_meta as pm

BY = 'https://creativecommons.org/licenses/by/2.0/'
NC = 'https://creativecommons.org/licenses/by-nc/2.0/'
SA = 'https://creativecommons.org/licenses/by-sa/2.0/'
IMAGE_COLUMNS = ['ImageID', 'OriginalURL', 'OriginalLandingURL', 'License', 'AuthorProfileURL', 'Author', 'Title',
                 'OriginalMD5', 'Rotation']
# The key set of the production pool's Open Images rows (server-only public_download.py).
SERVER_KEYS = {'source', 'split', 'id', 'url', 'licence', 'author', 'author_url', 'original_url', 'title',
               'rotation', 'classes'}
OLD_ROW = {'source': 'openimages', 'split': 'train', 'id': 'old', 'classes': ['Chair'], 'licence': BY,
           'url': 'https://open-images-dataset.s3.amazonaws.com/train/old.jpg', 'author': 'a', 'author_url': '',
           'original_url': 'https://example.invalid/old', 'title': 'old', 'rotation': '0.0'}


def write_csv(path, columns, rows):
    with path.open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def image_row(key, licence=BY, rotation='0.0'):
    return dict(ImageID=key, OriginalURL=f'https://example.invalid/{key}.jpg',
                OriginalLandingURL=f'https://example.invalid/landing/{key}', License=licence,
                AuthorProfileURL=f'https://example.invalid/u/{key}', Author=f'author {key}',
                Title=f'title {key}', OriginalMD5='md5' + key, Rotation=rotation)


def box(key, label='/m/01lynh'):
    return dict(ImageID=key, LabelName=label, XMin=.1, XMax=.6, YMin=.1, YMax=.6,
                IsGroupOf=0, IsDepiction=0, IsInside=0)


@pytest.fixture
def pool(tmp_path):
    root = tmp_path.resolve()
    downloads = root / 'meta/downloads'
    downloads.mkdir(parents=True)
    (root / 'meta/results').mkdir()
    layout = {
        'train': [('s1', BY, '0.0'), ('s2', BY, ''), ('nc', NC, '0.0'), ('sa', SA, '0.0'), ('rot', BY, '90.0'), ('old', BY, '0.0')],
        'validation': [('v1', BY, '0.0')],
        'test': [('t1', BY, '0.0')]}
    for split, items in layout.items():
        write_csv(downloads / f'oi-{split}-images.csv', IMAGE_COLUMNS,
                  [image_row(*item) for item in items] + [image_row('chaironly')])
        write_csv(downloads / f'oi-{split}-boxes.csv',
                  ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin', 'YMax', 'IsGroupOf', 'IsDepiction', 'IsInside'],
                  [box(item[0]) for item in items] + [box('chaironly', '/m/chair')])
        write_csv(downloads / f'{split}-annotations-human-imagelabels-boxable.csv',
                  ['ImageID', 'LabelName', 'Confidence'],
                  [dict(ImageID=item[0], LabelName='/m/01lynh', Confidence=1) for item in items])
        for item in items:
            path = root / 'images/openimages' / split / f'{item[0]}.jpg'
            path.parent.mkdir(parents=True, exist_ok=True)
            Image.new('RGB', (100, 80), (20, 40, 50)).save(path)
    (downloads / 'bbox_labels_600_hierarchy.json').write_text(json.dumps({'LabelName': '/m/root'}))
    (root / 'manifest.jsonl').write_text(json.dumps(OLD_ROW) + '\n')
    (root / 'meta/results/class-map.json').write_text(json.dumps(
        {'OI_ids': {'Stairs': '/m/01lynh'}, 'classes': {'stairs': {'OI': ['Stairs']}}}))
    return root


def test_dry_run_counts_and_writes_nothing(pool):
    result = pm.build_stairs_manifest(pool, dry_run=True)
    assert not (pool / 'manifest-era8.jsonl').exists()
    assert result['written'] is False
    assert (result['existing_rows'], result['added_rows']) == (1, 4)
    assert (result['stairs_images_train'], result['stairs_images_validation'], result['stairs_images_test']) == (6, 1, 1)
    assert (result['already_in_manifest'], result['dropped_licence'], result['dropped_rotation']) == (1, 2, 1)
    assert result['source_sha256'] == pm._sha(pool / 'manifest.jsonl')
    # The operator compares the schema here: new rows follow the existing spelling and field names.
    assert result['oi_source'] == 'openimages' and result['existing_oi_fields'] == sorted(OLD_ROW)


def test_new_manifest_keeps_existing_bytes_and_adds_licensed_stairs_rows(pool):
    before = (pool / 'manifest.jsonl').read_bytes()
    result = pm.build_stairs_manifest(pool)
    assert (pool / 'manifest.jsonl').read_bytes() == before
    lines = (pool / 'manifest-era8.jsonl').read_text().splitlines()
    assert lines[0] == json.dumps(OLD_ROW)
    rows = [json.loads(line) for line in lines[1:]]
    assert [(r['split'], r['id']) for r in rows] == [('test', 't1'), ('train', 's1'), ('train', 's2'),
                                                     ('validation', 'v1')]
    row = rows[1]
    assert row == {'source': 'openimages', 'split': 'train', 'id': 's1', 'classes': ['Stairs'],
                   'url': 'https://open-images-dataset.s3.amazonaws.com/train/s1.jpg',
                   'licence': BY, 'author': 'author s1', 'author_url': 'https://example.invalid/u/s1',
                   'original_url': 'https://example.invalid/landing/s1', 'title': 'title s1', 'rotation': '0.0'}
    assert all(set(r) == SERVER_KEYS == set(OLD_ROW) for r in rows)
    assert result['written'] and result['manifest_sha256'] == pm._sha(pool / 'manifest-era8.jsonl')


def test_refuses_existing_output_missing_images_and_skips_on_request(pool):
    (pool / 'images/openimages/train/s2.jpg').unlink()
    with pytest.raises(pm.PublicMetadataError, match='MissingPublicImage'):
        pm.build_stairs_manifest(pool)
    assert not (pool / 'manifest-era8.jsonl').exists()
    result = pm.build_stairs_manifest(pool, skip_missing=True)
    assert (result['missing_images'], result['added_rows']) == (1, 3)
    with pytest.raises(pm.PublicMetadataError, match='ManifestExists'):
        pm.build_stairs_manifest(pool, skip_missing=True)
    with pytest.raises(pm.PublicMetadataError, match='ManifestExists'):
        pm.build_stairs_manifest(pool, out=pool / 'manifest.jsonl')


def test_stairs_box_image_without_images_csv_row_fails_closed(pool):
    with (pool / 'meta/downloads/oi-test-boxes.csv').open('a') as stream:
        stream.write('ghost,/m/01lynh,.1,.6,.1,.6,0,0,0\n')
    with pytest.raises(pm.PublicMetadataError, match='MissingOIImageMetadata'):
        pm.build_stairs_manifest(pool, dry_run=True)


def test_missing_images_csv_column_is_refused(pool):
    write_csv(pool / 'meta/downloads/oi-test-images.csv', ['ImageID', 'License'], [])
    with pytest.raises(pm.PublicMetadataError, match='InvalidMetadataColumns'):
        pm.build_stairs_manifest(pool, dry_run=True)


def test_prepare_accepts_the_new_manifest_and_yields_stairs_positives(pool):
    pm.build_stairs_manifest(pool)
    config = {'classes': ['stairs'], 'owner': {}, 'min_box_px': 4,
              'public': {'manifest': str(pool / 'manifest-era8.jsonl'), 'train_total_cap': 100,
                         'train_per_class_cap': 100, 'seed': 19}}
    path = pool / 'config.yaml'
    path.write_text(yaml.safe_dump(config))
    with patch.object(socket, 'socket', side_effect=AssertionError('unexpected network')):
        value = pm.cached_public(path)
    keys = sorted(r['key'] for r in value['records'])
    assert keys == ['openimages:test:t1', 'openimages:train:s1', 'openimages:train:s2', 'openimages:validation:v1']
    assert all(len(r['annotations']) == 1 and r['image']['exhaustive_category_ids'] == [1]
               for r in value['records'])
    assert value['dropped']['rotation'] == 0
    assert value['oi_mapping'] == {'mapped_categories': [1], 'manifest_categories': [1]}


def test_cli_subcommand_runs_offline_without_a_private_root(pool, monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError('private root opened for public metadata')
    monkeypatch.setattr(cli, 'PrivateRoot', refuse)
    args = cli.parser().parse_args(['public', 'build-stairs-manifest', '--root', str(pool), '--dry-run'])
    with patch.object(socket, 'socket', side_effect=AssertionError('unexpected network')):
        result = cli.execute(args)
    assert (result['added_rows'], result['written']) == (4, False)
    args = cli.parser().parse_args(['public', 'build-stairs-manifest', '--root', str(pool),
                                    '--out', str(pool / 'new.jsonl')])
    assert cli.execute(args)['written'] is True and (pool / 'new.jsonl').is_file()


def test_rows_out_writes_only_new_rows_without_checking_images(pool):
    for path in (pool / 'images/openimages').rglob('*.jpg'):
        path.unlink()
    with pytest.raises(pm.PublicMetadataError, match='MissingPublicImage'):
        pm.build_stairs_manifest(pool)
    result = pm.build_stairs_manifest(pool, rows_out=pool / 'fetch.jsonl')
    assert result['written'] and result['rows_sha256'] == pm._sha(pool / 'fetch.jsonl')
    assert not (pool / 'manifest-era8.jsonl').exists()
    rows = [json.loads(line) for line in (pool / 'fetch.jsonl').read_text().splitlines()]
    assert [r['id'] for r in rows] == ['t1', 's1', 's2', 'v1'] and all(set(r) == SERVER_KEYS for r in rows)
    with pytest.raises(pm.PublicMetadataError, match='ConflictingOutputs'):
        pm.build_stairs_manifest(pool, out=pool / 'a.jsonl', rows_out=pool / 'b.jsonl')


def test_only_cc_by_2_0_is_kept_and_landing_url_column_is_required(pool):
    result = pm.build_stairs_manifest(pool, dry_run=True)
    assert result['dropped_licence'] == 2  # by-nc and by-sa
    write_csv(pool / 'meta/downloads/oi-test-images.csv', [c for c in IMAGE_COLUMNS if c != 'OriginalLandingURL'], [])
    with pytest.raises(pm.PublicMetadataError, match='InvalidMetadataColumns'):
        pm.build_stairs_manifest(pool, dry_run=True)


def test_blank_manifest_line_is_refused(pool):
    (pool / 'manifest.jsonl').write_text(json.dumps(OLD_ROW) + '\n\n')
    with pytest.raises(pm.PublicMetadataError, match='BlankManifestLine'):
        pm.build_stairs_manifest(pool, dry_run=True)


def test_source_spelling_follows_existing_rows_or_defaults_and_mixed_is_refused(pool):
    (pool / 'manifest.jsonl').write_text(json.dumps(dict(OLD_ROW, source='oi')) + '\n')
    assert pm.build_stairs_manifest(pool, dry_run=True)['oi_source'] == 'oi'
    with pytest.raises(pm.PublicMetadataError, match='MissingPublicImage'):
        pm.build_stairs_manifest(pool)  # images sit under images/openimages, not images/oi
    (pool / 'manifest.jsonl').write_text(json.dumps(dict(OLD_ROW, source='lvis', split='val')) + '\n')
    assert pm.build_stairs_manifest(pool, dry_run=True)['oi_source'] == 'openimages'
    (pool / 'manifest.jsonl').write_text(json.dumps(OLD_ROW) + '\n' + json.dumps(
        dict(OLD_ROW, source='oi', id='old2')) + '\n')
    with pytest.raises(pm.PublicMetadataError, match='MixedOISourceSpelling'):
        pm.build_stairs_manifest(pool, dry_run=True)
