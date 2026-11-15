"""Public-only fixtures: generated pixels, tiny annotation tables and localhost HTTP."""

import csv
import io
import json
import socket
import threading
from email.message import Message
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import pytest
import yaml
from PIL import Image

from renoda_data import public_meta as pm


class Pool:
    def __init__(self, root):
        self.root = root.resolve()
        self.downloads = self.root / 'meta/downloads'
        self.downloads.mkdir(parents=True)
        (self.root / 'meta/results').mkdir()
        self.mapping = {'OI_ids': {'Mirror': '/m/mirror', 'Mirror proxy': '/m/proxy',
                                   'Other': '/m/other', 'Chair': '/m/chair'},
                        'classes': {'mirror': {'OI': ['Mirror'], 'LVIS': [1],
                                               'proxies': {'OI': ['Mirror proxy']}}}}
        self.rows = []
        self.boxes = []
        self.labels = []
        self.images = []
        self.lvis = {'categories': [{'id': 1, 'name': 'mirror'}], 'images': [], 'annotations': []}
        self.config = {'classes': ['mirror'], 'owner': {}, 'public': {
            'manifest': str(self.root / 'manifest.jsonl'), 'train_total_cap': 100,
            'train_per_class_cap': 100, 'seed': 19}, 'min_box_px': 4}
        self.path = self.root / 'config.yaml'

    def image(self, key, source='oi', split='train', **extra):
        row = {'source': source, 'split': split, 'id': key, 'classes': ['Mirror'] if source == 'oi' else ['mirror'],
               'licence': 'synthetic BY', 'author': 'synthetic author',
               'original_url': 'https://example.invalid', 'author_url': '', 'title': 'fixture'}
        row.update(extra)
        self.rows.append(row)
        path = self.root / 'images' / source / split / f'{key}.jpg'
        path.parent.mkdir(parents=True, exist_ok=True)
        image = Image.new('RGB', (100, 80), (20, 40, 50))
        image.save(path)
        if source == 'oi':
            self.images.append({'ImageID': key, 'OriginalMD5': str(key)})
        return path

    def oi_box(self, key, label='/m/mirror', **flags):
        row = {'ImageID': key, 'LabelName': label, 'XMin': .1, 'YMin': .2,
               'XMax': .7, 'YMax': .8, 'IsGroupOf': 0, 'IsDepiction': 0, 'IsInside': 0}
        row.update(flags)
        self.boxes.append(row)

    def verified(self, key, label='/m/mirror', confidence=1):
        self.labels.append({'ImageID': key, 'LabelName': label, 'Confidence': confidence})

    def write(self):
        (self.root / 'manifest.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in self.rows))
        (self.root / 'meta/results/class-map.json').write_text(json.dumps(self.mapping))
        hierarchy = {'LabelName': '/m/root', 'Subcategory': [
            {'LabelName': '/m/parent', 'Subcategory': [
                {'LabelName': '/m/mirror', 'Subcategory': [{'LabelName': '/m/child'}]}]}]}
        (self.downloads / 'bbox_labels_600_hierarchy.json').write_text(json.dumps(hierarchy))
        for split in {r['split'] for r in self.rows if r['source'] == 'oi'}:
            for suffix, rows, columns in [
                ('boxes', self.boxes, ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin', 'YMax',
                                       'IsGroupOf', 'IsDepiction', 'IsInside']),
                ('images', self.images, ['ImageID', 'OriginalMD5']),
                ('verified', self.labels, ['ImageID', 'LabelName', 'Confidence'])]:
                name = (f'{split}-annotations-human-imagelabels-boxable.csv' if suffix == 'verified'
                        else f'oi-{split}-{suffix}.csv')
                with (self.downloads / name).open('w') as stream:
                    writer = csv.DictWriter(stream, fieldnames=columns)
                    writer.writeheader()
                    writer.writerows(rows)
        for split in ('train', 'val'):
            (self.downloads / f'lvis-{split}.json').write_text(json.dumps(self.lvis))
        self.path.write_text(yaml.safe_dump(self.config))
        return self.path


@pytest.fixture
def pool(tmp_path):
    return Pool(tmp_path)


def offline_call(path):
    with patch.object(socket, 'socket', side_effect=AssertionError('unexpected network')):
        return pm.cached_public(path)


def test_oi_coordinates_flags_hierarchy_proxy_and_exhaustiveness(pool):
    pool.image('a')
    pool.oi_box('a')
    for flag in ('IsGroupOf', 'IsDepiction', 'IsInside'):
        pool.oi_box('a', **{flag: 1})
    for label in ('/m/parent', '/m/child', '/m/proxy'):
        pool.oi_box('a', label=label)
    pool.verified('a')
    value = offline_call(pool.write())
    record, = value['records']
    assert record['annotations'][0]['bbox'] == [10.0, 16.0, 60.0, 48.0]
    assert len(record['annotations']) == 1
    assert len(record['image']['ignore_regions']) == 6
    assert record['image']['exhaustive_category_ids'] == [1]
    assert record['attribution']['author'] == 'synthetic author'
    assert Path(record['image']['file_name']).is_absolute()
    assert 0 <= record['dhash'] < 2 ** 64
    assert value['related']['status'] == 'to be reviewed'


def test_oi_only_display_name_maps_to_mid_positives_and_verified_exhaustiveness(pool):
    pool.config['classes'] = ['potted_plant']
    pool.mapping = {'OI_ids': {'Houseplant': '/m/03fp41'},
                    'classes': {'potted_plant': {'OI': ['Houseplant']}}}
    for split in ('train', 'validation'):
        pool.image(split, split=split, classes=['Houseplant'])
        pool.oi_box(split, label='/m/03fp41')
        pool.verified(split, label='/m/03fp41')
    value = offline_call(pool.write())
    assert {r['split'] for r in value['records']} == {'train', 'val'}
    assert all(len(r['annotations']) == 1 for r in value['records'])
    assert all(r['image']['exhaustive_category_ids'] == [1] for r in value['records'])
    assert value['oi_mapping'] == {'mapped_categories': [1], 'manifest_categories': [1]}
    pm.assert_oi_mapping(value, value['records'])


@pytest.mark.parametrize('header', [False, True])
def test_oi_classes_csv_fallback_with_or_without_header(pool, header):
    pool.mapping.pop('OI_ids')
    pool.image('a')
    pool.oi_box('a')
    pool.oi_box('a', label='/m/proxy')
    pool.verified('a')
    path = pool.write()
    rows = [['LabelName', 'DisplayName']] if header else []
    rows += [['/m/mirror', 'Mirror'], ['/m/proxy', 'Mirror proxy']]
    with (pool.downloads / 'oi-classes.csv').open('w', newline='') as file:
        csv.writer(file).writerows(rows)
    value = offline_call(path)
    record, = value['records']
    assert len(record['annotations']) == len(record['image']['ignore_regions']) == 1
    assert record['image']['exhaustive_category_ids'] == [1]
    assert 'oi-classes' in value['provenance']['input_hashes']


def test_oi_ids_authoritative_while_missing_proxy_name_uses_csv(pool):
    pool.mapping['OI_ids'] = {'Mirror': '/m/mirror'}
    pool.image('a')
    pool.oi_box('a')
    pool.oi_box('a', label='/m/proxy')
    path = pool.write()
    (pool.downloads / 'oi-classes.csv').write_text('/m/wrong,Mirror\n/m/proxy,Mirror proxy\n')
    record, = offline_call(path)['records']
    assert len(record['annotations']) == len(record['image']['ignore_regions']) == 1


@pytest.mark.parametrize('unknown', ['Mirror', 'Mirror proxy'])
def test_unknown_oi_display_name_or_proxy_fails_closed(pool, unknown):
    pool.mapping['OI_ids'].pop(unknown)
    pool.image('a')
    pool.oi_box('a')
    with pytest.raises(pm.PublicMetadataError, match='^UnknownOIMapping$'):
        offline_call(pool.write())


def test_fallback_csv_change_rebuilds_resolved_mapping(pool):
    pool.mapping['OI_ids'].pop('Mirror')
    pool.image('a', split='validation')
    pool.oi_box('a')
    path = pool.write()
    table = pool.downloads / 'oi-classes.csv'
    table.write_text('/m/mirror,Mirror\n')
    first = offline_call(path)
    assert len(first['records'][0]['annotations']) == 1
    table.write_text('/m/other,Mirror\n')
    second = offline_call(path)
    assert second['records'][0]['annotations'] == []
    assert first['provenance']['input_hashes'] != second['provenance']['input_hashes']


def test_old_buggy_cache_version_rebuilt_even_with_same_input_hashes(pool):
    pool.image('a', split='validation')
    pool.oi_box('a')
    path = pool.write()
    value = offline_call(path)
    value['version'] = 1
    value['records'][0]['annotations'] = []
    cached = pool.root / 'cache' / pm.config_sha(path) / 'prepared.json'
    cached.write_text(json.dumps(value))
    rebuilt = offline_call(path)
    assert rebuilt['version'] == 2
    assert len(rebuilt['records'][0]['annotations']) == 1


@pytest.mark.parametrize('sources,positive,raises', [
    (['openimages', 'lvis', 'owner'], [False, True, True], True),
    (['openimages', 'openimages'], [False, True], False),
    (['openimages'], [True], False),
    (['openimages'], [False], True),
    (['lvis'], [True], False),
    ([], [], False),
])
def test_oi_sanity_is_aggregate_and_only_checks_selected_oi(sources, positive, raises):
    cache = {'oi_mapping': {'mapped_categories': [1, 2], 'manifest_categories': [1, 2]}}
    records = [dict(image={'source': source, 'ignore_regions': [{'category_id': 1}]},
                    annotations=[{'category_id': 2}] if present else [])
               for source, present in zip(sources, positive)]
    if raises:
        with pytest.raises(pm.PublicMetadataError, match='^PublicMappingSuspect$'):
            pm.assert_oi_mapping(cache, records)
    else:
        pm.assert_oi_mapping(cache, records)


def test_oi_sanity_requires_manifest_mapping_evidence():
    records = [dict(image={'source': 'openimages'}, annotations=[])]
    pm.assert_oi_mapping({'oi_mapping': {'mapped_categories': [1], 'manifest_categories': []}}, records)


def test_every_oi_mapping_verified_and_positive_requires_box(pool):
    pool.mapping['classes']['mirror']['OI'].append('Other')
    for key in ('missing', 'empty', 'negative'):
        pool.image(key, split='test')
        pool.oi_box(key)
        pool.verified(key)
    pool.verified('empty', '/m/other', 1)
    pool.verified('negative', '/m/other', 0)
    records = offline_call(pool.write())['records']
    assert {r['key'].split(':')[-1]: r['image']['exhaustive_category_ids'] for r in records} == {
        'missing': [], 'empty': [], 'negative': [1]}
    assert all(r['split'] == 'val' for r in records)


def test_rotation_and_exif_are_dropped_before_decode(pool):
    pool.image('rotated', rotation='90.0')
    path = pool.image('exif')
    exif = Image.Exif()
    exif[274] = 6
    Image.new('RGB', (100, 80)).save(path, exif=exif)
    result = offline_call(pool.write())
    assert result['records'] == []
    assert result['dropped']['rotation'] == result['dropped']['exif'] == 1
    assert pm.header_info(path) == (100, 80, 6)


def test_lvis_negative_nonexhaustive_related_and_attribution(pool):
    pool.config['classes'] = ['sofa', 'mirror']
    pool.mapping['classes']['sofa'] = {'LVIS': [2]}
    pool.lvis['categories'] += [{'id': 2, 'name': 'sofa'}, {'id': 3, 'name': 'loveseat'}]
    for key in (1, 2, 3):
        pool.image(key, source='lvis', split='val', classes=['sofa', 'mirror'],
                   flickr_id=key, flickr_url=f'https://flickr.com/photos/synthetic/{key}/')
    pool.lvis['images'] = [
        {'id': 1, 'neg_category_ids': [1], 'not_exhaustive_category_ids': []},
        {'id': 2, 'neg_category_ids': [1], 'not_exhaustive_category_ids': [2]},
        {'id': 3, 'neg_category_ids': [1, 2], 'not_exhaustive_category_ids': []}]
    pool.lvis['annotations'] = [
        {'image_id': 1, 'category_id': 2, 'bbox': [10, 10, 40, 40]},
        {'image_id': 2, 'category_id': 2, 'bbox': [10, 10, 40, 40]},
        {'image_id': 3, 'category_id': 3, 'bbox': [10, 10, 40, 40]}]
    records = offline_call(pool.write())['records']
    assert [r['image']['exhaustive_category_ids'] for r in records] == [[1, 2], [2], [2]]
    assert records[2]['image']['ignore_regions'] == [{'bbox': [10, 10, 50, 50], 'category_id': 1}]
    assert records[0]['annotations'][0]['bbox'] == [10, 10, 40, 40]
    assert records[0]['attribution'] == {
        'licence': 'synthetic BY', 'original_url': 'https://flickr.com/photos/synthetic/1/',
        'author': '', 'author_url': '', 'title': ''}


def test_deterministic_strict_caps_train_only_and_scarce_first(pool):
    pool.config['classes'] = ['mirror', 'chair']
    pool.mapping['classes']['chair'] = {'OI': ['Chair']}
    pool.config['public'].update(train_total_cap=2, train_per_class_cap=2)
    for i in range(5):
        pool.image(str(i))
        pool.oi_box(str(i))
    pool.image('rare', classes=['chair'])
    pool.oi_box('rare', label='/m/chair')
    for i in range(3):
        pool.image(f'val-{i}', split='validation')
        pool.oi_box(f'val-{i}')
    path = pool.write()
    first = offline_call(path)
    cache = pool.root / 'cache' / pm.config_sha(path) / 'prepared.json'
    cache.unlink()
    second = offline_call(path)
    assert first == second
    assert sum(r['split'] == 'train' for r in first['records']) == 2
    assert sum(r['split'] == 'val' for r in first['records']) == 3
    assert any(r['key'].endswith(':rare') for r in first['records'])


def test_flickr_md5_transitive_groups_drop_only_train(pool):
    pool.image('a', original_url='https://www.flickr.com/photos/user/123/')
    pool.image('b', original_url='https://example.invalid')
    pool.images[0]['OriginalMD5'] = pool.images[1]['OriginalMD5'] = 'same'
    pool.image('c', source='lvis', split='val', flickr_id='123')
    pool.lvis['images'] = [{'id': 'c', 'neg_category_ids': [1],
                            'not_exhaustive_category_ids': []}]
    for key in ('a', 'b'):
        pool.oi_box(key)
    records = offline_call(pool.write())
    assert len(records['records']) == 1
    assert records['records'][0]['key'] == 'lvis:val:c'
    assert records['dropped']['flickr_groups'] == 2


def test_missing_verified_metadata_refused_no_network(pool):
    pool.image('a')
    path = pool.write()
    (pool.downloads / 'train-annotations-human-imagelabels-boxable.csv').unlink()
    with pytest.raises(pm.PublicMetadataError):
        offline_call(path)


def test_cache_rebuilds_on_metadata_change_and_counts_only_prepare(pool):
    pool.image('a')
    pool.oi_box('a')
    path = pool.write()
    first = offline_call(path)
    pool.verified('a')
    pool.write()
    second = offline_call(path)
    assert first['provenance']['input_hashes'] != second['provenance']['input_hashes']
    assert second['records'][0]['image']['exhaustive_category_ids'] == [1]
    assert all(type(v) is int for v in pm.prepare(path).values())


@pytest.mark.parametrize('missing_row', [False, True])
def test_missing_oi_md5_or_image_metadata_refused(pool, missing_row):
    pool.image('a', original_url='https://flickr.com/photos/synthetic/999/')
    pool.oi_box('a')
    if missing_row:
        pool.images.clear()
    else:
        pool.images[0]['OriginalMD5'] = ''
    with pytest.raises(pm.PublicMetadataError, match='MissingOI'):
        offline_call(pool.write())


def test_replaced_cached_image_rebuilds_header_and_dhash(pool):
    image = pool.image('a')
    pool.oi_box('a')
    path = pool.write()
    first = offline_call(path)
    assert first['records'][0]['image']['width'] == 100
    replacement = image.with_suffix('.new')
    Image.new('RGB', (200, 80)).save(replacement, format='JPEG')
    replacement.replace(image)
    second = offline_call(path)
    assert second['records'][0]['image']['width'] == 200
    assert first['provenance']['image_states'] != second['provenance']['image_states']
    assert second['records'][0]['annotations'][0]['bbox'] == [20, 16, 120, 48]


def test_symlink_image_and_cached_symlink_refused(pool, tmp_path):
    image = pool.image('a')
    pool.oi_box('a')
    path = pool.write()
    offline_call(path)
    other = tmp_path / 'outside.jpg'
    image.rename(other)
    image.symlink_to(other)
    with pytest.raises(pm.PublicMetadataError, match='PublicSymlinkPath'):
        offline_call(path)


@pytest.mark.parametrize('change', [
    {'classes': ['mirror', 'mirror']}, {'classes': ['unknown']},
    {'public': {'train_total_cap': True}}, {'min_box_px': 0},
    {'owner': {'codes': ['../../eval/leak']}}, {'owner': {'val_codes': 'M01'}},
    {'exclude_origins': ['unknown']}])
def test_invalid_config_fails_closed(pool, change):
    pool.config.update(change)
    pool.write()
    with pytest.raises(pm.PublicMetadataError, match='InvalidExportConfig'):
        pm.load_export_config(pool.path)


def test_holdout_key_is_a_known_private_relative_string_and_public_typos_fail(pool):
    pool.config['public'] = dict(pool.config.get('public', {}), holdout_dhashes='holdout.json')
    pool.write()
    assert pm.load_export_config(pool.path)['public']['holdout_dhashes'] == 'holdout.json'
    for bad in ({'holdout_dhashes': ''}, {'holdout_dhashes': 3}, {'holdout_dhash': 'x.json'}):
        pool.config['public'] = dict(pool.config['public'], **bad)
        pool.write()
        with pytest.raises(pm.PublicMetadataError, match='InvalidExportConfig'):
            pm.load_export_config(pool.path)


def test_committed_configs_class_counts_and_caps():
    directory = Path(__file__).parents[1] / 'configs'
    # The era8 cap is a placeholder (10000 + about 3000 stairs images, owner decision O4) until measured.
    for name, count, cap in [('pilot-2026-10', 48, 10000), ('full', 85, 40000), ('final-2026-11-era7-all60', 85, 10000),
                             ('final-2026-11-era8-all60', 88, 13000)]:
        config = pm.load_export_config(directory / f'{name}.yaml')
        assert len(config['classes']) == count
        assert config['public']['train_total_cap'] == cap
        assert config['owner']['val_codes'] == []
        assert config['strict_scope'] is name.startswith(('final-2026-11-era7', 'final-2026-11-era8'))


def test_era8_config_matches_the_export_spec():
    directory = Path(__file__).parents[1] / 'configs'
    era7 = pm.load_export_config(directory / 'final-2026-11-era7-all60.yaml')
    era8 = pm.load_export_config(directory / 'final-2026-11-era8-all60.yaml')
    known = json.loads((Path(pm.__file__).with_name('classes.json')).read_text())['classes']
    assert era8['classes'] == known and len(known) == 88
    assert era8['classes'][:85] == era7['classes']
    assert era8['classes'][85:] == ['stairs', 'balustrade', 'handrail']
    assert era8['exclude_classes_by_home'] == {'E01': ['stairs', 'balustrade', 'handrail']}
    assert era8['owner']['codes'] == [f'M{i:02d}' for i in range(1, 61)] == era7['owner']['codes']
    assert 'E01' not in era8['owner']['codes'] and 'E02' not in era8['owner']['codes']
    assert not era8['pass2_doubts'].startswith(('/', '~')) and '~' not in era8['pass2_doubts']
    assert era8['pass2_doubts'] == 'doubts/era7-pass2-doubts.json'
    assert era8['public']['manifest'].endswith('/manifest-era8.jsonl')
    assert era7['public']['manifest'].endswith('/manifest.jsonl')
    assert era8['public']['train_total_cap'] >= era7['public']['train_total_cap']
    assert (era8['public']['train_per_class_cap'], era8['public']['seed']) == (6000, 20261017)
    assert era8['exclude_origins'] == era7['exclude_origins'] == []


def test_unknown_class_map_schema_refused(pool):
    pool.mapping = {'unexpected_schema': {}}
    with pytest.raises(pm.PublicMetadataError, match='UnknownClassMapSchema'):
        offline_call(pool.write())


def test_partial_206_segment_is_not_published_as_complete(tmp_path):
    payload = b'ImageID,LabelName,Confidence\na,/mirror,1\n'
    name = 'train-annotations-human-imagelabels-boxable.csv'
    download = tmp_path / 'meta/downloads' / name
    download.parent.mkdir(parents=True)
    part = download.with_suffix('.csv.part')
    part.write_bytes(payload[:7])
    response = io.BytesIO(payload[7:])
    response.status = 206
    response.headers = Message()
    response.headers['Content-Range'] = f'bytes 7-{len(payload)-1}/{len(payload)+100}'
    response.headers['Content-Length'] = str(len(payload) - 7)
    response.headers['Content-Type'] = 'text/csv'
    with patch.object(pm, 'PUBLIC_DOWNLOADS', {name: 'http://synthetic.invalid/meta'}), patch.object(
        pm.urllib.request, 'urlopen', return_value=response
    ), pytest.raises(pm.PublicMetadataError, match='IncompleteMetadataDownload'):
        pm.fetch_meta(tmp_path)
    assert part.read_bytes() == payload
    assert not download.exists()
    assert not (tmp_path / 'meta/results/download-manifest.json').exists()


def test_fetch_metadata_fake_http_resume_journal_and_skip(tmp_path):
    payload = b'ImageID,LabelName,Confidence\na,/mirror,1\n'
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            value = self.headers.get('Range')
            requests.append(value)
            offset = int(value.removeprefix('bytes=').removesuffix('-')) if value else 0
            self.send_response(206 if offset else 200)
            if offset:
                self.send_header('Content-Range', f'bytes {offset}-{len(payload)-1}/{len(payload)}')
            self.send_header('Content-Length', str(len(payload) - offset))
            self.send_header('Content-Type', 'text/csv')
            self.end_headers()
            self.wfile.write(payload[offset:])

        def log_message(self, *args):
            pass

    server = HTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    name = 'train-annotations-human-imagelabels-boxable.csv'
    download = tmp_path / 'meta/downloads' / name
    download.parent.mkdir(parents=True)
    download.with_suffix('.csv.part').write_bytes(payload[:7])
    try:
        with patch.object(pm, 'PUBLIC_DOWNLOADS', {name: f'http://127.0.0.1:{server.server_port}/meta'}):
            assert pm.fetch_meta(tmp_path) == {'downloaded': 1, 'cached': 0}
            assert pm.fetch_meta(tmp_path) == {'downloaded': 0, 'cached': 1}
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    assert requests == ['bytes=7-']
    assert download.read_bytes() == payload
    journal = json.loads((tmp_path / 'meta/results/download-manifest.json').read_text())
    assert set(journal[0]) == {'bytes', 'file', 'mime', 'sha256', 'url'}
