"""Keep native vision modules loaded across temporary sys.modules patches."""

import copy
import json
from importlib import import_module
from importlib.util import find_spec

import pytest

# patch.dict restores a full sys.modules snapshot. Import native extensions before
# any such snapshot so they cannot be removed and initialized a second time.
# PIL.Image also loads Pillow's native imaging extension.
for package, module in (
    ('numpy', 'numpy'),
    ('cv2', 'cv2'),
    ('av', 'av'),
    ('PIL', 'PIL.Image'),
):
    if find_spec(package) is not None:
        import_module(module)


# These modules certify the deployed era4 implementation against its historical
# 61-class bytes. Era5 tests use historical 62-class bytes and era6 uses the full chain.
@pytest.fixture(autouse=True)
def historical_era4(request, monkeypatch, tmp_path):
    if request.module.__name__ not in {
            'test_class_eras', 'test_class_era4', 'test_export', 'test_export_cli',
            'test_export_golden', 'test_export_folds'}:
        return
    from renoda_data import export
    config = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        config[key] = config[key][:61]
    path = tmp_path / 'era4-classes.json'
    path.write_text(json.dumps(config, indent=2) + '\n')
    monkeypatch.setattr(export, 'CLASSES_PATH', path)
    monkeypatch.setattr(export, 'CLASS_ERAS', copy.deepcopy(export.CLASS_ERAS[:3]))


@pytest.fixture(autouse=True)
def historical_era5(request, monkeypatch, tmp_path):
    if request.module.__name__ != 'test_class_era5':
        return
    from renoda_data import export
    config = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        config[key] = config[key][:62]
    path = tmp_path / 'era5-classes.json'
    path.write_text(json.dumps(config, indent=2) + '\n')
    monkeypatch.setattr(export, 'CLASSES_PATH', path)
    monkeypatch.setattr(export, 'CLASS_ERAS', copy.deepcopy(export.CLASS_ERAS[:4]))


@pytest.fixture(autouse=True)
def historical_era6(request, monkeypatch, tmp_path):
    """Era6 certifications run against the historical 65-class file and the first five eras."""
    if request.module.__name__ not in {'test_class_era6', 'test_exhaustive_scope'}:
        return
    from renoda_data import export
    config = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        config[key] = config[key][:65]
    path = tmp_path / 'era6-classes.json'
    path.write_text(json.dumps(config, indent=2, ensure_ascii=False) + '\n')
    monkeypatch.setattr(export, 'CLASSES_PATH', path)
    monkeypatch.setattr(export, 'CLASS_ERAS', copy.deepcopy(export.CLASS_ERAS[:5]))


@pytest.fixture(autouse=True)
def historical_era7(request, monkeypatch, tmp_path):
    """Era7 certifications (and add-pending/review on era7) run against the 85-class file and six eras."""
    if request.module.__name__ not in {
            'test_class_era7', 'test_pass2_doubts', 'test_lvis_era7_related', 'test_oi_era7_hierarchy',
            'test_add_pending', 'test_lifecycle', 'test_review_fixes'}:
        return
    from renoda_data import config as class_config
    from renoda_data import export
    config = json.loads(export.CLASSES_PATH.read_text())
    for key in ('classes', 'prompts'):
        config[key] = config[key][:85]
    path = tmp_path / 'era7' / 'classes.json'
    path.parent.mkdir()
    path.write_text(json.dumps(config, indent=2, ensure_ascii=False) + '\n')
    monkeypatch.setattr(export, 'CLASSES_PATH', path)
    monkeypatch.setattr(export, 'CLASS_ERAS', copy.deepcopy(export.CLASS_ERAS[:6]))
    # The CLI reads classes.json next to config.py; point it at the same 85-class file.
    monkeypatch.setattr(class_config, '__file__', str(path.with_name('config.py')))
