"""era9a S1: new-row builder, fetch verification, dedupe/leakage, pin-mode selection, config keys, rights columns.

Public synthetic fixtures only: generated pixels, tiny annotation tables; no network, no private data.
"""

import csv
import json
import random
import socket
import unittest
from collections import Counter
from unittest.mock import patch

import pytest
import test_export
import yaml
from PIL import Image

from renoda_data import cli, era9
from renoda_data import export as exporter
from renoda_data import public_meta as pm

BY = 'https://creativecommons.org/licenses/by/2.0/'
NC = 'https://creativecommons.org/licenses/by-nc/2.0/'
IMAGE_COLUMNS = ['ImageID', 'OriginalURL', 'OriginalLandingURL', 'License', 'AuthorProfileURL', 'Author', 'Title',
                 'OriginalMD5', 'Rotation']
BOX_COLUMNS = ['ImageID', 'LabelName', 'XMin', 'XMax', 'YMin', 'YMax', 'IsGroupOf', 'IsDepiction', 'IsInside']
LICENCES = [{'id': 1, 'url': 'http://creativecommons.org/licenses/by-nc-sa/2.0/'},
            {'id': 4, 'url': 'http://creativecommons.org/licenses/by/2.0/'},
            {'id': 5, 'url': 'http://creativecommons.org/licenses/by-sa/2.0/'},
            {'id': 7, 'url': 'http://flickr.com/commons/usage/'},
            {'id': 8, 'url': 'http://www.usa.gov/copyright.shtml'}]
OLD_OI = {'source': 'openimages', 'split': 'train', 'id': 'old', 'classes': ['Waste container'], 'licence': BY,
          'url': 'u', 'author': 'a', 'author_url': '', 'original_url': 'https://example.invalid/old',
          'title': 'old', 'rotation': '0.0'}


def noise(path, seed, shift=0):
    rng = random.Random(seed)
    image = Image.new('RGB', (100, 80))
    image.putdata([(rng.randrange(256),) * 3 for _ in range(8000)])
    if shift:
        image = image.point(lambda v: min(255, v + shift))
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, format='JPEG', quality=95)


def write_csv(path, columns, rows):
    with path.open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def oi_image(key, licence=BY, rotation='0.0', user=None, md5=None):
    return dict(ImageID=key, OriginalURL='x', OriginalLandingURL=f'https://example.invalid/landing/{key}',
                License=licence, AuthorProfileURL=f'https://www.flickr.com/people/{user or key}/',
                Author=f'author {key}', Title=f'title {key}', OriginalMD5=md5 or f'md5{key}', Rotation=rotation)


def oi_box(key, label='/m/bin', **flags):
    return dict(ImageID=key, LabelName=label, XMin=.1, XMax=.6, YMin=.1, YMax=.6,
                IsGroupOf=0, IsDepiction=0, IsInside=0, **flags)


class World:
    """A public pool: old era8 manifest row 'old', plus OI/LVIS metadata for new candidates."""

    def __init__(self, root):
        self.root = root.resolve()
        self.downloads = self.root / 'meta/downloads'
        self.downloads.mkdir(parents=True)
        (self.root / 'meta/results').mkdir()
        self.mapping = {'OI_ids': {'Waste container': '/m/bin', 'Shower': '/m/shower', 'Stool': '/m/stool'},
                        'classes': {'trash_can': {'OI': ['Waste container'], 'LVIS': ['trash_can']},
                                    'stool': {'OI': ['Stool']},
                                    'shower': {'proxies': {'OI': ['Shower']}}}}
        self.oi = {s: [] for s in pm.OI_SPLITS}
        self.oi_boxes = {s: [] for s in pm.OI_SPLITS}
        self.oi_verified = {s: [] for s in pm.OI_SPLITS}
        self.lvis = {s: {'categories': [{'id': 1, 'name': 'trash_can'}, {'id': 2, 'name': 'chair'}],
                         'licenses': LICENCES, 'images': [], 'annotations': []} for s in ('train', 'val')}
        self.manifest = [dict(OLD_OI)]
        self.seed = 0
        self.oi_candidate('old', split='train', verified=False, on_disk=True, write_row=False)

    def next_seed(self):
        self.seed += 1
        return self.seed

    def image_file(self, source, split, key, seed=None, shift=0):
        noise(self.root / 'images' / source / split / f'{key}.jpg', seed or self.next_seed(), shift)

    def oi_candidate(self, key, split='train', licence=BY, rotation='0.0', label='/m/bin', on_disk=False,
                     seed=None, user=None, md5=None, verified=True, write_row=True, in_manifest=False,
                     classes=('Waste container',)):
        if write_row:
            self.oi[split].append(oi_image(key, licence, rotation, user, md5))
            self.oi_boxes[split].append(oi_box(key, label))
        elif key == 'old':
            self.oi[split].append(oi_image(key))
            self.oi_boxes[split].append(oi_box(key))
        if in_manifest:
            self.manifest.append({'source': 'openimages', 'split': split, 'id': key, 'classes': list(classes),
                                  'licence': licence, 'url': 'u', 'author': '', 'rotation': rotation,
                                  'author_url': f'https://www.flickr.com/people/{user or key}/',
                                  'original_url': '', 'title': ''})
        if verified:
            self.oi_verified[split].append(dict(ImageID=key, LabelName=label, Confidence=1))
        if on_disk:
            self.image_file('openimages', split, key, seed)

    def lvis_candidate(self, key, split='train', license_id=4, on_disk=False, seed=None, user='lvuser', size=(100, 80),
                       in_manifest=False):
        self.lvis[split]['images'].append(
            {'id': key, 'license': license_id, 'coco_url': f'https://images.cocodataset.org/{key}.jpg',
             'flickr_url': f'http://farm4.staticflickr.com/3123/{key}_abcdef_z.jpg', 'width': size[0], 'height': size[1],
             'neg_category_ids': [], 'not_exhaustive_category_ids': []})
        self.lvis[split]['annotations'].append(
            {'image_id': key, 'category_id': 1, 'bbox': [5, 5, 40, 40], 'id': key})
        if in_manifest:
            self.manifest.append({'source': 'lvis', 'split': split, 'id': str(key), 'classes': ['trash_can'],
                                  'licence': 'x', 'url': 'u', 'flickr_url': '', 'flickr_id': ''})
        if on_disk:
            self.image_file('lvis', split, str(key), seed)

    def write(self):
        for split in pm.OI_SPLITS:
            write_csv(self.downloads / f'oi-{split}-images.csv', IMAGE_COLUMNS, self.oi[split])
            write_csv(self.downloads / f'oi-{split}-boxes.csv', BOX_COLUMNS, self.oi_boxes[split])
            write_csv(self.downloads / f'{split}-annotations-human-imagelabels-boxable.csv',
                      ['ImageID', 'LabelName', 'Confidence'], self.oi_verified[split])
        for split, value in self.lvis.items():
            (self.downloads / f'lvis-{split}.json').write_text(json.dumps(value))
        (self.downloads / 'bbox_labels_600_hierarchy.json').write_text(json.dumps({'LabelName': '/m/root'}))
        (self.root / 'meta/results/class-map.json').write_text(json.dumps(self.mapping))
        (self.root / 'manifest-era8.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in self.manifest))
        return self

    def labels(self, entries):
        path = self.root / 'labels.json'
        path.write_text(json.dumps(entries))
        return path


TRASH_OI = {'class': 'trash_can', 'source': 'openimages', 'label': '/m/bin', 'splits': ['train', 'validation', 'test']}
TRASH_LVIS = {'class': 'trash_can', 'source': 'lvis', 'label': 'trash_can', 'splits': ['train', 'val']}


@pytest.fixture
def world(tmp_path):
    return World(tmp_path)


def offline_build(*args, **kwargs):
    with patch.object(socket, 'socket', side_effect=AssertionError('unexpected network')):
        return era9.build_manifest_rows(*args, **kwargs)


# ---- T1 builder ---------------------------------------------------------------------------------------------

def test_t1_empty_labels_is_byte_identical_and_refuses_overwrite(world):
    world.write()
    result = offline_build(world.root, out=world.root / 'manifest-era9.jsonl')
    assert (world.root / 'manifest-era9.jsonl').read_bytes() == (world.root / 'manifest-era8.jsonl').read_bytes()
    assert result['written'] and result['added_rows'] == 0
    assert result['manifest_sha256'] == result['source_sha256']
    with pytest.raises(pm.PublicMetadataError, match='ManifestExists'):
        offline_build(world.root, out=world.root / 'manifest-era9.jsonl')
    with pytest.raises(pm.PublicMetadataError, match='ManifestExists'):
        offline_build(world.root, out=world.root / 'manifest-era8.jsonl')
    with pytest.raises(pm.PublicMetadataError, match='ConflictingOutputs'):
        offline_build(world.root, out=world.root / 'a.jsonl', rows_out=world.root / 'b.jsonl')


def test_t1_oi_and_lvis_rows_filters_and_dry_run(world):
    world.oi_candidate('good', on_disk=True)
    world.oi_candidate('nc', licence=NC)
    world.oi_candidate('rot', rotation='90.0')
    world.oi_candidate('val1', split='validation')
    world.oi_candidate('test1', split='test')
    for key, lic in ((101, 4), (102, 5), (103, 7), (104, 8), (105, 1)):
        world.lvis_candidate(key, license_id=lic)
    world.lvis_candidate(106, split='val')
    world.write()
    labels = world.labels([TRASH_OI, TRASH_LVIS])
    dry = offline_build(world.root, labels=labels, rows_out=world.root / 'new.jsonl', dry_run=True)
    assert not (world.root / 'new.jsonl').exists() and dry['written'] is False
    assert (dry['dropped_licence'], dry['dropped_rotation'], dry['already_in_manifest']) == (2, 1, 1)
    assert dry['added_rows'] == 8
    result = offline_build(world.root, labels=labels, rows_out=world.root / 'new.jsonl')
    rows = [json.loads(line) for line in (world.root / 'new.jsonl').read_text().splitlines()]
    assert result['rows_sha256'] == pm._sha(world.root / 'new.jsonl')
    by_id = {(r['source'], r['id']): r for r in rows}
    # OI: CC BY 2.0 and rotation 0 only; schema equals the existing OI rows
    assert {i for s, i in by_id if s == 'openimages'} == {'good', 'val1', 'test1'}
    assert set(by_id[('openimages', 'good')]) == set(OLD_OI)
    assert by_id[('openimages', 'good')]['classes'] == ['Waste container']
    # LVIS: ids 4/5/7/8 kept (licence = the COCO licence URL), id 1 dropped
    lvis = {i: r for (s, i), r in by_id.items() if s == 'lvis'}
    assert set(lvis) == {'101', '102', '103', '104', '106'}
    assert lvis['103']['licence'] == 'http://flickr.com/commons/usage/'
    assert lvis['101']['flickr_id'] == '101'
    assert set(lvis['101']) == {'source', 'split', 'id', 'url', 'classes', 'licence', 'flickr_url', 'flickr_id'}
    assert lvis['106']['split'] == 'val'
    # every licence kept passes the export guard
    assert all(exporter.licence_kind(r['licence']) for r in rows)


def test_t1_full_manifest_requires_images_keeps_prefix_and_counts_present_rows(world):
    world.oi_candidate('good', on_disk=True)
    world.oi_candidate('late')
    world.write()
    labels = world.labels([TRASH_OI])
    with pytest.raises(pm.PublicMetadataError, match='MissingPublicImage'):
        offline_build(world.root, labels=labels, out=world.root / 'manifest-era9.jsonl')
    assert not (world.root / 'manifest-era9.jsonl').exists()
    result = offline_build(world.root, labels=labels, out=world.root / 'manifest-era9.jsonl', skip_missing=True)
    assert (result['missing_images'], result['added_rows']) == (1, 1)
    old = (world.root / 'manifest-era8.jsonl').read_bytes()
    assert (world.root / 'manifest-era9.jsonl').read_bytes().startswith(old)
    assert (world.root / 'manifest-era8.jsonl').read_bytes() == old


def test_t1_lvis_key_set_mismatch_and_unmapped_label_fail(world):
    world.lvis_candidate(101)
    world.manifest.append({'source': 'lvis', 'split': 'val', 'id': 900, 'classes': ['chair'], 'licence': 'x',
                           'url': 'u', 'flickr_url': '', 'flickr_id': '', 'extra_field': 1})
    world.write()
    with pytest.raises(pm.PublicMetadataError, match='LvisRowFieldMismatch'):
        offline_build(world.root, labels=world.labels([TRASH_LVIS]), rows_out=world.root / 'n.jsonl')
    world.manifest.pop()
    world.manifest.append({'source': 'lvis', 'split': 'val', 'id': 900, 'classes': ['chair'], 'licence': 'x',
                           'url': 'u', 'flickr_url': '', 'flickr_id': ''})
    world.write()
    result = offline_build(world.root, labels=world.labels([TRASH_LVIS]), rows_out=world.root / 'n.jsonl')
    assert result['added_rows'] == 1
    with pytest.raises(pm.PublicMetadataError, match='LabelNotInClassMap'):  # stool maps no LVIS label
        offline_build(world.root, labels=world.labels(
            [{'class': 'stool', 'source': 'lvis', 'label': 'trash_can', 'splits': ['train']}]),
            rows_out=world.root / 'n2.jsonl')
    with pytest.raises(pm.PublicMetadataError, match='InvalidLabels'):
        offline_build(world.root, labels=world.labels([{'class': 'trash_can'}]), rows_out=world.root / 'n3.jsonl')


def test_t1_same_image_under_two_classes_is_one_row(world):
    world.oi_candidate('both', on_disk=True)
    world.oi_boxes['train'].append(oi_box('both', '/m/stool'))
    world.write()
    entries = [TRASH_OI, {'class': 'stool', 'source': 'openimages', 'label': 'Stool', 'splits': ['train']}]
    offline_build(world.root, labels=world.labels(entries), rows_out=world.root / 'n.jsonl')
    rows = [json.loads(line) for line in (world.root / 'n.jsonl').read_text().splitlines()]
    assert [r['id'] for r in rows].count('both') == 1
    assert sorted(next(r for r in rows if r['id'] == 'both')['classes']) == ['Stool', 'Waste container']


def test_t1_cli_build_and_verify_commands_print_counts_only(world, capsys):
    world.oi_candidate('good', on_disk=True)
    world.write()
    labels = world.labels([TRASH_OI])
    assert cli.main(['public', 'build-era9-manifest', '--root', str(world.root), '--labels', str(labels),
                     '--rows-out', str(world.root / 'manifest-era9-new-rows.jsonl')]) == 0
    assert cli.main(['public', 'verify-fetched', '--root', str(world.root)]) == 0
    out = capsys.readouterr().out
    assert 'good' not in out and str(world.root) not in out
    assert json.loads(out.splitlines()[-1])['verified'] == 1


# ---- T3 verify-fetched ---------------------------------------------------------------------------------------

def test_t3_verify_fetched_drops_bad_files_and_writes_sha_sidecar(world):
    world.lvis_candidate(1, on_disk=True)  # good
    world.lvis_candidate(2)  # missing
    world.lvis_candidate(3, on_disk=True)  # zero size
    world.lvis_candidate(4, on_disk=True)  # truncated
    world.lvis_candidate(5, on_disk=True)  # .part sibling
    world.lvis_candidate(6, on_disk=True, size=(50, 50))  # size differs from the annotation
    world.lvis_candidate(7, on_disk=True)  # EXIF orientation 6
    world.write()
    images = world.root / 'images/lvis/train'
    (images / '3.jpg').write_bytes(b'')
    raw = (images / '4.jpg').read_bytes()
    (images / '4.jpg').write_bytes(raw[:len(raw) // 2])
    (images / '5.jpg.part').write_bytes(b'x')
    exif = Image.Exif()
    exif[274] = 6
    Image.new('RGB', (100, 80)).save(images / '7.jpg', exif=exif)
    offline_build(world.root, labels=world.labels([TRASH_LVIS]), rows_out=world.root / 'manifest-era9-new-rows.jsonl')
    result = era9.verify_fetched(world.root)
    assert result == dict(result, rows=7, verified=1, failed_missing=1, failed_empty=1, failed_part_file=1,
                          failed_size_mismatch=1, failed_exif=1, failed_undecodable=1)
    side = [json.loads(line) for line in (world.root / 'manifest-era9-shas.jsonl').read_text().splitlines()]
    assert [(r['id'], r['sha256'] == pm._sha(images / '1.jpg')) for r in side] == [('1', True)]
    with pytest.raises(pm.PublicMetadataError, match='ManifestExists'):
        era9.verify_fetched(world.root)


def test_t3_verify_fetched_rejects_images_over_max_pixels(world):
    world.lvis_candidate(1, on_disk=True)
    world.write()
    offline_build(world.root, labels=world.labels([TRASH_LVIS]), rows_out=world.root / 'manifest-era9-new-rows.jsonl')
    with patch('renoda_data.commons_holdout.MAX_PIXELS', 7999):  # 100 x 80 = 8000 pixels
        result = era9.verify_fetched(world.root)
    assert (result['failed_too_large'], result['verified']) == (1, 0)


# ---- T4 dedupe / leakage --------------------------------------------------------------------------------------

def test_t4_near_distance_helper_is_exact():
    near = era9._Near(10)
    base = 0x0123456789ABCDEF
    near.add(base)
    assert near.has(base ^ int('1' * 10, 2)) and near.has(base ^ (1 << 63 | 1))
    assert not near.has(base ^ int('1' * 11, 2)) and not near.has(base ^ (2 ** 11 - 1) << 40)
    six = era9._Near(6)
    six.add(base)
    assert six.has(base ^ 0b111111) and not six.has(base ^ 0b1111111)


def verified_run(world, entries, **kwargs):
    world.write()
    labels = world.labels(entries)
    rows = world.root / 'manifest-era9-new-rows.jsonl'
    offline_build(world.root, labels=labels, rows_out=rows)
    era9.verify_fetched(world.root)
    return offline_build(world.root, labels=labels, out=world.root / 'manifest-era9.jsonl',
                         verified=world.root / 'manifest-era9-shas.jsonl', **kwargs)


def test_t4_dedupe_against_reference_among_new_rows_and_holdout(world):
    # reference prepared.json (era8b-selected set): one image, with its dHash and group keys
    ref_image = world.root / 'images/openimages/train/old.jpg'
    noise(ref_image, 900)
    reference = {'records': [{'key': 'openimages:train:old', 'split': 'train',
                              'image': {'file_name': str(ref_image), 'source': 'openimages'},
                              'dhash': pm.dhash(ref_image), 'group_keys': ['flickr:7777'], 'annotations': []}]}
    (world.root / 'prepared.json').write_text(json.dumps(reference))
    world.oi_candidate('keep', on_disk=True, seed=1)
    world.oi_candidate('sha_dup', on_disk=True, seed=900)  # byte-identical to the reference
    world.oi_candidate('near_dup', on_disk=True, seed=901)
    noise(world.root / 'images/openimages/train/near_dup.jpg', 900, shift=1)  # re-encoded, slightly brighter
    assert (pm.dhash(world.root / 'images/openimages/train/near_dup.jpg') ^ pm.dhash(ref_image)).bit_count() <= 6
    assert pm._sha(world.root / 'images/openimages/train/near_dup.jpg') != pm._sha(ref_image)
    world.oi_candidate('md5_dup', on_disk=True, seed=2, md5='md5keep')
    world.oi_candidate('new_a', on_disk=True, seed=3)
    world.oi_candidate('new_b', on_disk=True, seed=3, md5='md5new_b')  # exact copy of new_a
    world.oi_candidate('flickr_dup', on_disk=True, seed=4)
    world.oi['train'][-1]['OriginalLandingURL'] = 'https://www.flickr.com/photos/u/7777/'
    world.oi_candidate('hold_img', on_disk=True, seed=5)
    world.oi_candidate('hold_oi', on_disk=True, seed=6)
    world.oi_candidate('hold_title', on_disk=True, seed=7)
    world.oi['train'][-1]['Title'] = 'Kitchen bin 12'
    noise(world.root / 'images/openimages/train/holdref.jpg', 5)
    (world.root / 'holdout.json').write_text(json.dumps([
        {'file': 'images/openimages/train/holdref.jpg'}, {'oi_id': 'hold_oi'}, {'title': 'kitchen bin 3'}]))
    result = verified_run(world, [TRASH_OI], prepared=world.root / 'prepared.json',
                          holdout=world.root / 'holdout.json')
    rows = [json.loads(line) for line in (world.root / 'manifest-era9.jsonl').read_text().splitlines()]
    kept = {r['id'] for r in rows if r['id'] != 'old'}
    assert kept == {'keep', 'new_a'}
    assert (result['dropped_holdout_image'], result['dropped_holdout_id']) == (1, 2)
    assert (result['dropped_exact_sha256'], result['dropped_near_dhash'], result['dropped_group']) == (2, 1, 2)
    assert result['dropped_unverified'] == 0 and result['added_rows'] == 2


def test_t4_unverified_rows_are_dropped_from_the_final_manifest(world):
    world.oi_candidate('ok', on_disk=True, seed=11)
    world.oi_candidate('gone')
    world.write()
    labels = world.labels([TRASH_OI])
    offline_build(world.root, labels=labels, rows_out=world.root / 'manifest-era9-new-rows.jsonl')
    era9.verify_fetched(world.root)
    (world.root / 'prepared.json').write_text(json.dumps({'records': []}))
    result = offline_build(world.root, labels=labels, out=world.root / 'manifest-era9.jsonl',
                           verified=world.root / 'manifest-era9-shas.jsonl', prepared=world.root / 'prepared.json',
                           no_holdout_check=True)
    assert (result['dropped_unverified'], result['added_rows']) == (1, 1)
    assert result['leakage_filter'].startswith('OFF') and result['reference_dedupe'] == 'ON'


# ---- config keys, related/class-map selection, golden (T8, T13) -------------------------------------------------

class Pool:
    pass


def config(world, cls=('trash_can', 'stool', 'shower'), **public):
    value = {'classes': list(cls), 'owner': {}, 'min_box_px': 4,
             'public': {'manifest': str(world.root / 'manifest-era8.jsonl'), 'train_total_cap': 100,
                        'train_per_class_cap': 100, 'seed': 3, **public}}
    path = world.root / f'config-{len(list(world.root.glob("config-*")))}.yaml'
    path.write_text(yaml.safe_dump(value))
    return path


@pytest.mark.parametrize('public', [
    {'train_new_cap': 5}, {'pin_selection': 'a.json'}, {'new_rows': 'b.jsonl', 'train_new_cap': 5},
    {'pin_selection': 'a.json', 'new_rows': 'b.jsonl', 'train_new_cap': 0},
    {'pin_selection': 'a.json', 'new_rows': 'b.jsonl', 'train_new_cap': 'x'},
    {'pin_selection': '/abs/a.json', 'new_rows': 'b.jsonl', 'train_new_cap': 5},
    {'pin_selection': '../a.json', 'new_rows': 'b.jsonl', 'train_new_cap': 5},
    {'related': ''}, {'related': 'plain-name'}, {'related': '../x.json'}, {'class_map': '/etc/x'},
    {'attribution_extended': 'yes'}, {'unknown_key': 1}])
def test_t13_config_validation_refuses(world, public):
    with pytest.raises(pm.PublicMetadataError, match='InvalidExportConfig'):
        pm.load_export_config(config(world, **public))


def test_t13_config_defaults_and_valid_keys(world):
    loaded = pm.load_export_config(config(world))
    assert not {'related', 'class_map', 'pin_selection', 'new_rows', 'train_new_cap',
                'attribution_extended'} & set(loaded['public'])
    pm.load_export_config(config(world, related='related-classes.era9.json', class_map='meta/results/x.json',
                                 pin_selection='cache/p.json', new_rows='new.jsonl', train_new_cap=9,
                                 attribution_extended=True))


def test_t13_missing_era9_paths_fail_closed(world):
    world.write()
    with pytest.raises(pm.PublicMetadataError, match='MissingRelatedFile'):
        pm.cached_public(config(world, related='nope.json'))
    with pytest.raises(pm.PublicMetadataError):
        pm.cached_public(config(world, class_map='meta/results/nope.json'))
    with pytest.raises(pm.PublicMetadataError):
        pm.cached_public(config(world, pin_selection='nope.json', new_rows='nope2.jsonl', train_new_cap=3))


def test_t8_legacy_config_ignores_era9_files_and_keys_default_to_legacy_paths(world):
    world.oi_candidate('a', on_disk=True, seed=21, in_manifest=True)
    world.write()
    path = config(world)
    _, _, paths = pm._inputs(pm.load_export_config(path))
    assert paths['related'] == pm.RELATED_FILE and paths['class-map'] == world.root / 'meta/results/class-map.json'
    assert not {'pin-selection', 'new-rows'} & set(paths)
    before = pm.cached_public(path)
    (world.root / 'cache').rename(world.root / 'cache-old')
    # era9 files appear on disk; a legacy config never reads them
    (world.root / 'meta/results/class-map.era9.json').write_text(json.dumps({'classes': {'x': {}}}))
    (world.root / 'meta/results/related-classes.era9.json').write_text(json.dumps({'classes': {'trash_can': ['chair']}}))
    (world.root / 'manifest-era9-new-rows.jsonl').write_text('')
    after = pm.cached_public(path)
    assert after['records'] == before['records'] and after['provenance'] == before['provenance']
    assert after['dropped'] == before['dropped'] and 'same_user' not in after['dropped']
    assert after['related'] == before['related']


def test_t8_era9_files_change_only_era9_cache_keys(world):
    world.oi_candidate('a', on_disk=True, seed=21, in_manifest=True)
    world.lvis_candidate(1, on_disk=True, seed=22, in_manifest=True)
    world.write()
    related = world.root / 'meta/results/related-test.json'
    related.write_text(json.dumps({'classes': {}}))
    legacy, era9_path = config(world), config(world, related='meta/results/related-test.json')
    h_legacy = pm.cached_public(legacy)['provenance']['input_hashes']
    h_era9 = pm.cached_public(era9_path)['provenance']['input_hashes']
    assert h_era9['related'] == pm._sha(related) != h_legacy['related']
    related.write_text(json.dumps({'classes': {'trash_can': ['chair']}}))
    assert pm.cached_public(legacy)['provenance']['input_hashes'] == h_legacy
    assert pm.cached_public(era9_path)['provenance']['input_hashes']['related'] == pm._sha(related)


# ---- T5 exhaustiveness / negatives with era9 related + class map ----------------------------------------------

def test_t5_custom_related_blocks_exhaustive_bit_unverified_gives_none_proxy_gives_no_positive(world):
    world.manifest = [{'source': 'lvis', 'split': 'train', 'id': '1', 'classes': ['trash_can'], 'licence': 'x',
                       'url': 'u', 'flickr_url': '', 'flickr_id': ''},
                      {'source': 'lvis', 'split': 'train', 'id': '2', 'classes': ['trash_can'], 'licence': 'x',
                       'url': 'u', 'flickr_url': '', 'flickr_id': ''}]
    world.lvis_candidate(1, on_disk=True, seed=31)
    world.lvis_candidate(2, on_disk=True, seed=32)
    world.lvis['train']['annotations'].append({'image_id': 1, 'category_id': 2, 'bbox': [50, 50, 30, 20], 'id': 9})
    world.mapping['classes']['trash_can']['LVIS'] = ['trash_can']
    world.manifest.append({'source': 'openimages', 'split': 'train', 'id': 'u1', 'classes': ['Stool'],
                           'licence': BY, 'url': 'u', 'author': '', 'author_url': '', 'original_url': '',
                           'title': '', 'rotation': '0.0'})
    world.oi_candidate('u1', label='/m/stool', on_disk=True, seed=33, verified=False)
    world.oi_boxes['train'].append(oi_box('u1', '/m/shower'))
    world.write()
    related = world.root / 'meta/results/related-test.json'
    related.write_text(json.dumps({'classes': {'trash_can': ['chair']}}))
    value = pm.cached_public(config(world, related='meta/results/related-test.json'))
    records = {r['key']: r for r in value['records']}
    # image 1 shows a related object (chair): not exhaustive for trash_can; image 2 is
    assert records['lvis:train:1']['image']['exhaustive_category_ids'] == []
    assert records['lvis:train:2']['image']['exhaustive_category_ids'] == [1]
    # the related annotation is an ignore region, not a positive
    assert {a['category_id'] for a in records['lvis:train:1']['annotations']} == {1}
    assert len(records['lvis:train:1']['image']['ignore_regions']) == 1
    # OI: unverified label gives no exhaustive bit; shower is proxy-only: ignore region, never a positive
    u1 = records['openimages:train:u1']
    assert u1['image']['exhaustive_category_ids'] == []
    assert {a['category_id'] for a in u1['annotations']} == {2}
    assert [r['category_id'] for r in u1['image']['ignore_regions']] == [3]


def test_t5_double_label_pair_counts_are_reported(world):
    world.manifest = [{'source': 'lvis', 'split': 'train', 'id': '1', 'classes': ['trash_can'], 'licence': 'x',
                       'url': 'u', 'flickr_url': '', 'flickr_id': ''}]
    world.lvis_candidate(1, on_disk=True, seed=41)
    world.mapping['classes']['stool'] = {'LVIS': ['chair']}
    world.lvis['train']['annotations'].append({'image_id': 1, 'category_id': 2, 'bbox': [5, 5, 40, 40], 'id': 9})
    world.write()
    related = world.root / 'meta/results/related-test.json'
    related.write_text(json.dumps({'classes': {'trash_can': ['stool'], 'stool': ['trash_can']}}))
    value = pm.cached_public(config(world, related='meta/results/related-test.json'), need_report=True)
    assert value['selection_report']['double_label_pairs'] == {'stool|trash_can': 1}


# ---- T6 selection / pin mode --------------------------------------------------------------------------------------

def rec(key, split='train', classes=(1,), source='openimages'):
    return {'key': key, 'split': split, 'image': {'source': source},
            'annotations': [{'category_id': c} for c in classes], 'attribution': {}}


def old_select(records, config):
    """The pre-era9 algorithm, verbatim."""
    cap = config['public']['train_total_cap']
    per_class = config['public']['train_per_class_cap']
    train = sorted((r for r in records if r['split'] == 'train'), key=lambda r: r['key'])
    random.Random(config['public']['seed']).shuffle(train)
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
            if any(counts[c] + n > per_class for c, n in boxes.items()):
                continue
            selected[record['key']] = record
            counts.update(boxes)
    return sorted([r for r in records if r['split'] == 'val'] + list(selected.values()),
                  key=lambda r: (r['split'], r['key']))


def cfg(total=30, per_class=12, new_cap=8, seed=5):
    return {'public': {'train_total_cap': total, 'train_per_class_cap': per_class, 'seed': seed,
                       'train_new_cap': new_cap}}


def synthetic(n_old=60, n_new=0):
    rng = random.Random(1)
    old = [rec(f'openimages:train:o{i:03d}', classes=rng.choice([(1,), (2,), (1, 2), (3,), (2, 3)]))
           for i in range(n_old)]
    val = [rec(f'openimages:val:v{i}', 'val', (1,)) for i in range(3)]
    new = [rec(f'openimages:train:n{i:03d}', classes=rng.choice([(4,), (4, 1), (5,), (1, 1, 2)]))
           for i in range(n_new)]
    return old, val, new


def test_t6_no_new_rows_old_algorithm_and_pin_mode_select_identically():
    old, val, _ = synthetic()
    c = cfg()
    expected = old_select(old + val, c)
    assert pm._select(old + val, c) == expected
    keys = {r['key'] for r in expected if r['split'] == 'train'}
    assert pm._select(old + val, c, {'keys': keys, 'new': set()}) == expected


def test_t6_pin_mode_keeps_old_keys_exactly_and_selects_new_with_own_counts_and_cap():
    old, val, new = synthetic(60, 40)
    c = cfg()
    era8b = old_select(old + val, c)
    keys = {r['key'] for r in era8b if r['split'] == 'train'}
    pin = {'keys': keys, 'new': {r['key'] for r in new}}
    selected = pm._select(old + new + val, c, pin)
    train = [r for r in selected if r['split'] == 'train']
    assert {r['key'] for r in train if r['key'] in keys} == keys  # the old subset is identical
    fresh = [r for r in train if r['key'] not in keys]
    assert 0 < len(fresh) <= c['public']['train_new_cap']
    assert all(r['key'] in pin['new'] for r in fresh)
    assert [r for r in selected if r['split'] == 'val'] == sorted(val, key=lambda r: r['key'])
    # own counts: pass 2 ignores how full common classes already are in pass 1
    boxes = Counter(a['category_id'] for r in fresh for a in r['annotations'])
    assert all(n <= c['public']['train_per_class_cap'] for n in boxes.values())
    assert pm._select(old + new + val, c, pin) == selected  # seed reproducible
    # unpinned old rows (evicted by era8b) never come back in pin mode
    assert not {r['key'] for r in old} - keys & {r['key'] for r in train}
    # without pin mode the old subset would have changed
    assert {r['key'] for r in pm._select(old + new + val, c) if r['split'] == 'train'} != keys | {
        r['key'] for r in fresh}


def test_t6_pin_selection_report_retention_growth_and_stop():
    old, val, new = synthetic(60, 40)
    c = cfg()
    c.update(owner={}, classes=['a', 'b', 'c', 'd', 'e'])
    names = c['classes']
    era8b = old_select(old + val, c)
    keys = {r['key'] for r in era8b if r['split'] == 'train'}
    boxes_before = Counter(names[a['category_id'] - 1] for r in era8b if r['split'] == 'train'
                           for a in r['annotations'])
    pin = {'keys': keys, 'new': {r['key'] for r in new}, 'old_boxes': boxes_before}
    selected = pm._select(old + new + val, c, pin)
    report = pm._selection_report(old + new + val, selected, names, c, pin)
    assert report['retention_ok'] and report['old_keys_retained'] == report['old_keys_pinned'] == len(keys)
    assert report['classes']['d']['old_boxes_era8b'] == 0 and (
        report['classes']['d']['new_boxes'] + report['classes']['e']['new_boxes']) > 0
    assert report['classes']['d']['evicted_images'] >= 0 and report['classes']['a']['by_source']
    # a synthetic old class losing 6 percent stops (T11 retention gate)
    lost = dict(pin, old_boxes=Counter({n: int(v * 1.07) + 1 for n, v in boxes_before.items()}))
    bad = pm._selection_report(old + new + val, selected, names, c, lost)
    assert not bad['retention_ok'] and set(bad['retention_failures']) >= {'a', 'b'}


# ---- T2 splits + same-user ----------------------------------------------------------------------------------------

def test_t2_val_splits_and_same_user_train_rows_of_fed_classes_are_dropped(world):
    # old era8b-selected train row (pinned); new OI train rows; new OI validation row by one Flickr user
    world.image_file('openimages', 'train', 'old', seed=50)
    world.oi_candidate('n_same_user', on_disk=True, seed=51, user='serieslover')
    world.oi_candidate('n_other_user', on_disk=True, seed=52, user='someone')
    world.oi_candidate('v1', split='validation', on_disk=True, seed=53, user='serieslover')
    world.oi_candidate('t1', split='test', on_disk=True, seed=54, user='third')
    world.manifest += [{'source': 'openimages', 'split': s, 'id': i, 'classes': ['Waste container'], 'licence': BY,
                        'url': 'u', 'author': '', 'author_url': f'https://www.flickr.com/people/{u}/',
                        'original_url': '', 'title': '', 'rotation': '0.0'}
                       for s, i, u in (('train', 'n_same_user', 'serieslover'), ('train', 'n_other_user', 'someone'),
                                       ('validation', 'v1', 'serieslover'), ('test', 't1', 'third'))]
    world.write()
    new_rows = world.root / 'new.jsonl'
    new_rows.write_text(''.join(json.dumps(r) + '\n' for r in world.manifest[1:]))
    (world.root / 'pin.json').write_text(json.dumps({'records': [
        {'key': 'openimages:train:old', 'split': 'train', 'image': {'source': 'openimages'},
         'annotations': [{'category_id': 1}]}]}))
    path = config(world, pin_selection='pin.json', new_rows='new.jsonl', train_new_cap=10)
    value = pm.cached_public(path, need_report=True)
    keys = {r['key']: r for r in value['records']}
    assert set(keys) == {'openimages:train:old', 'openimages:train:n_other_user', 'openimages:validation:v1',
                         'openimages:test:t1'}
    assert 'openimages:train:n_same_user' not in keys and value['dropped']['same_user'] == 1
    assert {k for k, r in keys.items() if r['split'] == 'val'} == {'openimages:validation:v1', 'openimages:test:t1'}
    assert 'openimages:train:n_other_user' in keys
    assert value['selection_report']['pin_mode'] is True
    # the report goes through the CLI path with counts only
    assert 'serieslover' not in json.dumps(value['selection_report'])


def test_t2_legacy_config_has_no_same_user_pass(world):
    world.oi_candidate('a', on_disk=True, seed=61, user='u')
    world.oi_candidate('v', split='validation', on_disk=True, seed=62, user='u')
    world.manifest += [{'source': 'openimages', 'split': s, 'id': i, 'classes': ['Waste container'], 'licence': BY,
                        'url': 'u', 'author': '', 'author_url': 'https://www.flickr.com/people/u/',
                        'original_url': '', 'title': '', 'rotation': '0.0'} for s, i in (('train', 'a'),
                                                                                          ('validation', 'v'))]
    world.write()
    value = pm.cached_public(config(world))
    assert 'same_user' not in value['dropped'] and 'openimages:train:a' in {r['key'] for r in value['records']}


# ---- T9 rights columns -------------------------------------------------------------------------------------------

class RightsTests(unittest.TestCase):
    setUp = test_export.ExportTests.setUp
    write_config = test_export.ExportTests.write_config

    def record(self, i, licence, source='lvis'):
        return {'key': f'{source}:train:{i}', 'split': 'train', 'dhash': i,
                'image': {'file_name': f'/x/{i}.jpg', 'width': 10, 'height': 10, 'source': source,
                          'exhaustive_category_ids': [], 'ignore_regions': []},
                'annotations': [], 'group_keys': [],
                'attribution': {'licence': licence, 'author': '', 'author_url': '', 'original_url': 'o',
                                'title': ''}}

    def run_outputs(self, name, extended):
        stage = self.private.path('.tmp', name)
        self.private.mkdir('.tmp')
        stage.mkdir(mode=0o700)
        records = [self.record(1, BY, 'openimages'), self.record(2, 'http://creativecommons.org/licenses/by-sa/2.0/'),
                   self.record(3, 'http://flickr.com/commons/usage/'), self.record(4, 'http://www.usa.gov/copyright.shtml'),
                   self.record(5, 'CC0')]
        counts = exporter.write_outputs(self.private, stage, records, self.config['classes'], extended=extended)
        return counts, (stage / 'ATTRIBUTION.csv').read_text()

    def test_extended_columns_only_with_flag_and_rights_basis_per_raw_string(self):
        counts, legacy = self.run_outputs('legacy', False)
        self.assertEqual(legacy.splitlines()[0],
                         'image_id,source,split,licence,author,author_url,original_url,title')
        self.assertNotIn('rights_basis_counts', counts)
        counts, extended = self.run_outputs('extended', True)
        rows = list(csv.DictReader(extended.splitlines()))
        self.assertEqual([r['rights_basis'] for r in rows],
                         ['cc-by-sa', 'no-known-restrictions', 'usgov', 'pd-declared', 'cc-by'])  # lvis 2-5, then openimages 1
        self.assertEqual([r['provenance_unverified'] for r in rows], ['', 'true', '', '', ''])
        self.assertEqual(counts['provenance_unverified'], 1)
        self.assertEqual(counts['rights_basis_counts']['openimages'], {'cc-by': 1})
        self.assertEqual(counts['rights_basis_counts']['lvis'],
                         {'no-known-restrictions': 1, 'pd-declared': 1, 'usgov': 1, 'cc-by-sa': 1})
        # legacy columns and values are untouched
        self.assertEqual(extended.splitlines()[0],
                         legacy.splitlines()[0] + ',rights_basis,provenance_unverified')

    def test_rights_basis_helper_refuses_disallowed_licences(self):
        with self.assertRaises(exporter.DisallowedLicence):
            exporter.rights_basis('http://creativecommons.org/licenses/by-nc/2.0/')


def test_t9_lvis_author_url_stays_empty_staticflickr_has_no_user(world):
    world.manifest = [{'source': 'lvis', 'split': 'train', 'id': '1', 'classes': ['trash_can'], 'licence': 'x',
                       'url': 'u', 'flickr_url': 'http://farm4.staticflickr.com/3123/1_abcdef_z.jpg', 'flickr_id': ''}]
    world.lvis_candidate(1, on_disk=True, seed=71)
    world.write()
    for public in ({}, {'attribution_extended': True}):
        attribution = pm.cached_public(config(world, **public))['records'][0]['attribution']
        assert attribution['author_url'] == '' and attribution['author'] == ''


# ---- review fixes: security ---------------------------------------------------------------------------------------

def lvis_new_rows(world, **candidates):
    world.write()
    offline_build(world.root, labels=world.labels([TRASH_LVIS]), rows_out=world.root / 'manifest-era9-new-rows.jsonl')
    return world.root / 'images/lvis/train'


def test_h1_non_jpeg_payloads_named_jpg_are_dropped_and_counted(world):
    for key in (1, 2, 3):
        world.lvis_candidate(key, on_disk=True, seed=key)
    images = lvis_new_rows(world)
    Image.new('RGB', (100, 80)).save(images / '2.jpg', format='PNG')
    (images / '3.jpg').write_bytes(b'%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 80\n')
    result = era9.verify_fetched(world.root)
    assert (result['verified'], result['failed_not_jpeg']) == (1, 2)


def test_m2s_file_size_cap_bomb_and_unexpected_decoder_errors_are_counted(world):
    world.lvis_candidate(1, on_disk=True, seed=1)
    world.lvis_candidate(2, on_disk=True, seed=2)
    lvis_new_rows(world)
    with patch.object(era9, 'MAX_FILE_BYTES', 100):
        assert era9.verify_fetched(world.root, sidecar=world.root / 's1.jsonl')['failed_too_large_file'] == 2
    with patch('PIL.Image.MAX_IMAGE_PIXELS', 100):  # 8000 pixels > 2 x 100: DecompressionBombError
        assert era9.verify_fetched(world.root, sidecar=world.root / 's2.jsonl')['failed_too_large'] == 2
    with patch.object(Image, 'open', side_effect=RuntimeError('boom')):
        assert era9.verify_fetched(world.root, sidecar=world.root / 's3.jsonl')['failed_undecodable'] == 2


def test_m1s_sidecar_is_bound_to_rows_and_file_bytes(world):
    world.oi_candidate('a', on_disk=True, seed=1)
    world.oi_candidate('b', on_disk=True, seed=2)
    world.write()
    labels = world.labels([TRASH_OI])
    rows = world.root / 'manifest-era9-new-rows.jsonl'
    offline_build(world.root, labels=labels, rows_out=rows)
    era9.verify_fetched(world.root)
    (world.root / 'prepared.json').write_text(json.dumps({'records': []}))
    kwargs = dict(labels=labels, verified=world.root / 'manifest-era9-shas.jsonl',
                  prepared=world.root / 'prepared.json', no_holdout_check=True)
    sidecar = json.loads((world.root / 'manifest-era9-shas.jsonl').read_text().splitlines()[0])
    assert sidecar['rows_sha256'] == pm._sha(rows)
    noise(world.root / 'images/openimages/train/b.jpg', 99)  # bytes changed after verification
    result = offline_build(world.root, out=world.root / 'm1.jsonl', **kwargs)
    assert (result['dropped_sha_changed'], result['added_rows']) == (1, 1)
    rows.write_text(rows.read_text() + '\n')  # the rows file no longer matches the sidecar
    with pytest.raises(pm.PublicMetadataError, match='SidecarRowsMismatch'):
        offline_build(world.root, out=world.root / 'm2.jsonl', **kwargs)


def test_m1s_symlinked_image_is_refused(world):
    world.lvis_candidate(1, on_disk=True, seed=1)
    images = lvis_new_rows(world)
    real = world.root / 'real.jpg'
    (images / '1.jpg').rename(real)
    (images / '1.jpg').symlink_to(real)
    assert era9.verify_fetched(world.root)['failed_unsafe_path'] == 1


def test_l1_private_root_is_refused(world, monkeypatch):
    world.write()
    monkeypatch.setenv('RENODA_PRIVATE_ROOT', str(world.root))
    with pytest.raises(pm.PublicMetadataError, match='PrivateRootRefused'):
        offline_build(world.root, out=world.root / 'x.jsonl')
    with pytest.raises(pm.PublicMetadataError, match='PrivateRootRefused'):
        era9.verify_fetched(world.root)
    monkeypatch.setenv('RENODA_PRIVATE_ROOT', str(world.root.parent / 'elsewhere'))
    (world.root / 'homes').mkdir()  # private-root marker
    with pytest.raises(pm.PublicMetadataError, match='PrivateRootRefused'):
        offline_build(world.root, out=world.root / 'x.jsonl')


def test_l2_l3_l4_url_host_bad_ids_and_short_csv_cells(world):
    world.lvis_candidate(1)
    world.lvis_candidate(2)
    world.lvis['train']['images'][-1]['coco_url'] = 'https://evil.example/2.jpg'
    world.oi_candidate('ok')
    world.oi_candidate('bad id')
    world.oi_candidate('short')
    world.write()
    path = world.downloads / 'oi-train-images.csv'
    lines = path.read_text().splitlines()
    path.write_text('\n'.join(line if not line.startswith('short,') else 'short,only' for line in lines) + '\n')
    result = offline_build(world.root, labels=world.labels([TRASH_OI, TRASH_LVIS]), dry_run=True,
                           rows_out=world.root / 'n.jsonl')
    assert (result['dropped_url'], result['dropped_bad_id'], result['dropped_malformed']) == (1, 1, 1)
    assert result['added_rows'] == 2 and result['trash_can_images_test'] == 0  # explicit zeros


def test_minor_key_sets_per_row_lines_and_trailing_newline(world):
    world.lvis_candidate(1, on_disk=True)
    world.manifest += [
        {'source': 'lvis', 'split': 'val', 'id': 900, 'classes': ['chair'], 'licence': 'x', 'url': 'u',
         'flickr_url': '', 'flickr_id': ''},
        {'source': 'lvis', 'split': 'val', 'id': 901, 'classes': ['chair'], 'licence_name': 'x', 'url': 'u',
         'flickr_url': '', 'flickr_id': '', 'title': 'a\u2028b'}]
    world.write()
    (world.root / 'manifest-era8.jsonl').write_text(
        ''.join(json.dumps(r, ensure_ascii=False) + '\n' for r in world.manifest).rstrip('\n'))  # no final newline
    result = offline_build(world.root, labels=world.labels([TRASH_LVIS]), out=world.root / 'manifest-era9.jsonl')
    assert result['existing_lvis_field_sets'] == 2 and result['existing_rows'] == 3
    text = (world.root / 'manifest-era9.jsonl').read_text()
    assert text.startswith((world.root / 'manifest-era8.jsonl').read_text() + '\n') and text.endswith('\n')


# ---- review fixes: code ---------------------------------------------------------------------------------------------

def test_n2_verified_needs_prepared_and_holdout_and_lists_filters(world):
    world.oi_candidate('a', on_disk=True, seed=1)
    world.write()
    labels = world.labels([TRASH_OI])
    offline_build(world.root, labels=labels, rows_out=world.root / 'manifest-era9-new-rows.jsonl')
    era9.verify_fetched(world.root)
    (world.root / 'prepared.json').write_text(json.dumps({'records': []}))
    (world.root / 'holdout.json').write_text(json.dumps([{'title': 'File:Waste bin 12.jpg'}]))
    side = world.root / 'manifest-era9-shas.jsonl'
    for kwargs in ({}, {'prepared': world.root / 'prepared.json'}, {'holdout': world.root / 'holdout.json'}):
        with pytest.raises(pm.PublicMetadataError, match='VerifiedNeedsPreparedAndHoldout'):
            offline_build(world.root, labels=labels, out=world.root / 'x.jsonl', verified=side, **kwargs)
    result = offline_build(world.root, labels=labels, out=world.root / 'ok.jsonl', verified=side,
                           prepared=world.root / 'prepared.json', holdout=world.root / 'holdout.json')
    assert result['leakage_filter'] == 'ON' and result['holdout_title_check'] == '1 stems'
    no_titles = world.root / 'holdout2.json'
    no_titles.write_text(json.dumps([{'oi_id': 'zzz'}]))
    result = offline_build(world.root, labels=labels, out=world.root / 'ok2.jsonl', verified=side,
                           prepared=world.root / 'prepared.json', holdout=no_titles)
    assert result['holdout_title_check'].startswith('skipped')


def test_m3c_holdout_title_stems_use_commons_holdout_rules(world):
    world.oi_candidate('s1', on_disk=True, seed=1)
    world.oi['train'][-1]['Title'] = 'Stairs 5'
    world.oi_candidate('s2', on_disk=True, seed=2)
    world.oi['train'][-1]['Title'] = 'Kitchen stool (3)'
    world.oi_candidate('s3', on_disk=True, seed=3)
    world.oi['train'][-1]['Title'] = 'IMG 12'  # too short a stem: never a series
    world.oi_candidate('s4', on_disk=True, seed=4)
    (world.root / 'prepared.json').write_text(json.dumps({'records': []}))
    (world.root / 'holdout.json').write_text(json.dumps([
        {'title': 'File:Stairs 12.jpg'}, {'title': 'Kitchen stool (7)'}, {'title': 'IMG 99'}]))
    result = verified_run(world, [TRASH_OI], prepared=world.root / 'prepared.json', holdout=world.root / 'holdout.json')
    rows = [json.loads(line) for line in (world.root / 'manifest-era9.jsonl').read_text().splitlines()]
    assert {r['id'] for r in rows if r['id'] != 'old'} == {'s3', 's4'}
    assert result['dropped_holdout_id'] == 2


def test_m2c_same_user_gate_only_looks_at_fed_classes_and_reports_per_class(world):
    world.mapping['OI_ids']['Chair'] = '/m/chair'
    world.mapping['classes']['chair'] = {'OI': ['Chair']}
    cls = ('trash_can', 'stool', 'shower', 'chair')
    world.image_file('openimages', 'train', 'old', seed=50)
    world.oi_candidate('val_chair', split='validation', label='/m/chair', on_disk=True, seed=51, user='U',
                       in_manifest=True, classes=['Chair'])
    world.oi_candidate('n_keep', on_disk=True, seed=52, user='U', in_manifest=True)
    world.oi_boxes['train'].append(oi_box('n_keep', '/m/chair'))  # the same image also shows a chair
    world.oi_candidate('val_bin', split='validation', on_disk=True, seed=53, user='V', in_manifest=True)
    world.oi_candidate('n_drop', on_disk=True, seed=54, user='V', in_manifest=True)
    world.lvis_candidate(55, on_disk=True, seed=55, in_manifest=True)
    world.write()
    wanted = {'n_keep', 'n_drop', '55'}
    (world.root / 'new.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in world.manifest if r['id'] in wanted))
    (world.root / 'pin.json').write_text(json.dumps({'records': [
        {'key': 'openimages:train:old', 'split': 'train', 'image': {'source': 'openimages'},
         'annotations': [{'category_id': 1}]}]}))
    value = pm.cached_public(config(world, cls, pin_selection='pin.json', new_rows='new.jsonl', train_new_cap=10),
                             need_report=True)
    keys = {r['key'] for r in value['records']}
    assert 'openimages:train:n_keep' in keys and 'openimages:train:n_drop' not in keys
    keep = next(r for r in value['records'] if r['key'] == 'openimages:train:n_keep')
    assert {a['category_id'] for a in keep['annotations']} == {1, 4}
    assert value['selection_report']['same_user'] == {'by_fed_class': {'trash_can': 1}, 'rows_without_user_key': 1}


def test_user_key_is_lowercased():
    assert pm._flickr_user('https://www.flickr.com/people/SeriesLover/') == 'serieslover'
    assert pm._flickr_user('http://farm4.staticflickr.com/3123/1_abcdef_z.jpg') is None


def test_n1_report_never_rewrites_the_pinned_prepared_json_and_pin_checks_classes(world):
    world.oi_candidate('a', on_disk=True, seed=21, in_manifest=True)
    world.write()
    path = config(world)
    pm.cached_public(path)
    cache = world.root / 'cache' / pm.config_sha(path) / 'prepared.json'
    value = json.loads(cache.read_text())
    assert value['version'] == 2  # legacy config: legacy cache version
    value.pop('selection_report')
    cache.write_text(json.dumps(value))  # an old-style cache without a report
    before = cache.read_bytes()
    assert pm.prepare(path, report=True)['report']['classes']['trash_can']['available_images'] == 2
    assert cache.read_bytes() == before
    (world.root / 'new.jsonl').write_text('')
    era9_config = config(world, pin_selection=f'cache/{pm.config_sha(path)}/prepared.json', new_rows='new.jsonl',
                         train_new_cap=5)
    result = pm.prepare(era9_config, report=True)
    assert result['report']['pin_mode'] is True and cache.read_bytes() == before
    assert json.loads((world.root / 'cache' / pm.config_sha(era9_config) / 'prepared.json').read_text())['version'] == 3
    # a pinned file whose class list differs from the config, or with an unknown category id, fails closed
    for bad in ({'classes': ['x']}, {'records': [{'key': 'k', 'split': 'train', 'image': {'source': 'openimages'},
                                                  'annotations': [{'category_id': 99}]}]}):
        (world.root / 'bad.json').write_text(json.dumps({**{'records': []}, **bad}))
        with pytest.raises(pm.PublicMetadataError, match='PinClassListMismatch'):
            pm.cached_public(config(world, pin_selection='bad.json', new_rows='new.jsonl', train_new_cap=5))
