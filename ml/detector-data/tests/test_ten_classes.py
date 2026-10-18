"""Class IDs, review translations and offline teacher prompt bounds."""

import ast
import hashlib
import json
import re
from pathlib import Path

from renoda_data.config import load_config

SOURCE = Path(__file__).parents[1] / 'src' / 'renoda_data'
NEW_CLASSES = ['trash_can', 'box', 'vacuum_cleaner', 'fan', 'air_cooler', 'stool',
               'led_panel', 'robot_vacuum', 'small_appliance', 'smoke_detector']
PREFIX_SHA256 = 'd30671a25669461a4e9fb47e04f546009e99c37a66175453175f1ce74ef79ead'


def test_original_48_names_and_prompts_are_exact_prefix():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:48] for key in ('classes', 'prompts')}
    encoded = json.dumps(prefix, separators=(',', ':')).encode()
    assert hashlib.sha256(encoded).hexdigest() == PREFIX_SHA256
    assert len(config['classes']) == len(config['prompts']) == 58
    assert config['classes'][48:] == NEW_CLASSES
    assert len(set(config['classes'])) == 58


def test_all_new_classes_have_requested_turkish_names():
    source = (SOURCE / 'review.html').read_text()
    names = ['çöp kovası', 'kutu', 'elektrikli süpürge', 'vantilatör', 'hava soğutucusu',
             'tabure', 'led panel', 'robot süpürge', 'küçük ev aleti', 'yangın alarmı']
    for key, name in zip(NEW_CLASSES, names):
        assert f"{key}:'{name}'" in source


def test_dino_groups_fit_token_budget_and_prompts_match_canonical():
    config = load_config(None)
    # DINO uses BERT WordPiece with two special tokens and a 256-token text limit.
    # Each ASCII character bounds one WordPiece token, including punctuation.
    # This deliberately conservative bound needs neither downloads nor model weights.
    bounds = [len(('. '.join(config['prompts'][i] for i in group) + '.').encode('ascii')) + 2
              for group in config['groups']]
    assert max(bounds) == 173
    assert max(bounds) <= 256
    # Exercise the actual pure matching function without importing vision models.
    tree = ast.parse((SOURCE / 'teachers.py').read_text())
    function = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                    and node.name == 'canonical')
    namespace = {'re': re}
    exec(compile(ast.Module(body=[function], type_ignores=[]), 'teachers.py', 'exec'), namespace)
    canonical = namespace['canonical']
    for group in config['groups']:
        prompts = [config['prompts'][i] for i in group]
        classes = [config['classes'][i] for i in group]
        for prompt, category in zip(prompts, classes):
            assert canonical(prompt, prompts, classes) == category
            assert canonical('a photo of a ' + prompt, prompts, classes) == category


def test_canonical_normalizes_prompt_case_and_commas_and_refuses_ambiguity():
    tree = ast.parse((SOURCE / 'teachers.py').read_text())
    function = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                    and node.name == 'canonical')
    namespace = {'re': re}
    exec(compile(ast.Module(body=[function], type_ignores=[]), 'teachers.py', 'exec'), namespace)
    canonical = namespace['canonical']
    prompt = 'countertop appliance such as blender, toaster, kettle, coffee machine'
    assert canonical(prompt, [prompt], ['small_appliance']) == 'small_appliance'
    assert canonical('ceiling led panel light', ['ceiling LED panel light'], ['led_panel']) == 'led_panel'
    assert canonical('fan', ['fan', 'FAN'], ['fan', 'ceiling_fan']) is None
    assert canonical('unknown', ['fan'], ['fan']) is None
