"""Fold config generator: synthetic manifest file only."""

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest
import yaml

from renoda_data import public_meta

SPEC = importlib.util.spec_from_file_location('make_fold_config', Path(__file__).parents[1] / 'tools/make_fold_config.py')
gen = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gen)


@pytest.fixture
def package(tmp_path, monkeypatch):
    (tmp_path / 'configs').mkdir()
    (tmp_path / 'folds').mkdir()
    (tmp_path / 'src/renoda_data').mkdir(parents=True)
    classes = json.loads((Path(__file__).parents[1] / 'src/renoda_data/classes.json').read_text())['classes']
    (tmp_path / 'src/renoda_data/classes.json').write_text(json.dumps(dict(classes=classes)))
    (tmp_path / 'configs/base.yaml').write_text(yaml.safe_dump(dict(
        classes=classes[:3], owner=dict(codes='all-finished'), public=dict(train_total_cap=10000, seed=1),
        exclude_origins=[], min_box_px=4)))
    (tmp_path / 'folds/folds-test-v1.json').write_text(json.dumps(dict(id='folds-test-v1', folds=[dict(id='f1')])))
    monkeypatch.setattr(gen, 'PACKAGE_ROOT', tmp_path)
    return tmp_path


ARGS = ['--base', 'configs/base.yaml', '--manifest', 'folds/folds-test-v1.json', '--fold', 'f1',
        '--audit-max-pairs', '7', '--prefix', 'folds-test']


def test_generates_valid_config_with_manifest_sha(package, capsys):
    assert gen.main(ARGS) == 0
    out = package / 'configs/folds-test-f1.yaml'
    config = yaml.safe_load(out.read_text())
    assert config['owner']['fold'] == dict(
        manifest='folds/folds-test-v1.json', id='f1', audit_max_pairs=7,
        sha256=hashlib.sha256((package / 'folds/folds-test-v1.json').read_bytes()).hexdigest())
    assert config['owner']['val_codes'] == [] and config['public']['train_total_cap'] == 10000
    assert public_meta.load_export_config(out)['owner']['codes'] == 'fold'
    assert json.loads(capsys.readouterr().out)['classes'] == 3


def test_all_classes_idempotent_and_force(package):
    gen.main(ARGS + ['--all-classes'])
    out = package / 'configs/folds-test-f1.yaml'
    assert len(yaml.safe_load(out.read_text())['classes']) == 65
    first = out.read_text()
    gen.main(ARGS + ['--all-classes'])
    assert out.read_text() == first
    with pytest.raises(SystemExit, match='ConfigExistsDifferent'):
        gen.main(ARGS)
    gen.main(ARGS + ['--force'])
    assert len(yaml.safe_load(out.read_text())['classes']) == 3


@pytest.mark.parametrize('change', [['--fold', 'f9'], ['--manifest', '../escape.json'], ['--audit-max-pairs', '-1']])
def test_rejects_bad_inputs(package, change):
    args = ARGS[:]
    index = args.index(change[0])
    args[index + 1] = change[1]
    with pytest.raises(SystemExit):
        gen.main(args)
