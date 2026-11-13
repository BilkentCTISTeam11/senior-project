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
ERA4_CLASSES = ['freezer', 'heater', 'coat_rack']
PREFIX58_SHA256 = '5c9fc907bcdafbaf4a872118477933229b7611fc87e7003637b58abe944676a8'


def test_original_48_names_and_prompts_are_exact_prefix():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:48] for key in ('classes', 'prompts')}
    encoded = json.dumps(prefix, separators=(',', ':')).encode()
    assert hashlib.sha256(encoded).hexdigest() == PREFIX_SHA256
    assert len(config['classes']) == len(config['prompts']) == 88
    assert config['classes'][48:58] == NEW_CLASSES
    assert len(set(config['classes'])) == 88


def test_original_58_names_and_prompts_are_exact_prefix():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:58] for key in ('classes', 'prompts')}
    encoded = json.dumps(prefix, separators=(',', ':')).encode()
    assert hashlib.sha256(encoded).hexdigest() == PREFIX58_SHA256
    assert config['classes'][58:61] == ERA4_CLASSES
    assert config['prompts'][58:61] == ['chest freezer or upright freezer',
                                     'portable electric space heater',
                                     'standing coat rack or clothes rack']


def test_all_new_classes_have_requested_turkish_names():
    source = (SOURCE / 'review.html').read_text()
    names = ['çöp kovası', 'kutu', 'elektrikli süpürge', 'vantilatör', 'hava soğutucusu',
             'tabure', 'led panel', 'robot süpürge', 'küçük ev aleti', 'yangın alarmı']
    for key, name in zip(NEW_CLASSES, names):
        assert f"{key}:'{name}'" in source
    for key, name in zip(ERA4_CLASSES, ['dondurucu', 'ısıtıcı', 'askılık']):
        assert f"{key}:'{name}'" in source


def test_dino_groups_fit_token_budget_and_prompts_match_canonical():
    config = load_config(None)
    # DINO uses BERT WordPiece with two special tokens and a 256-token text limit.
    # Each ASCII character bounds one WordPiece token, including punctuation.
    # This deliberately conservative bound needs neither downloads nor model weights.
    bounds = [len(('. '.join(config['prompts'][i] for i in group) + '.').encode('ascii')) + 2
              for group in config['groups']]
    assert max(bounds) == 206
    assert max(bounds) < 256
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
    # Catch collisions across groups too, including class-name aliases. A class may
    # share its own normalized prompt, but no alias may identify another category.
    aliases = {}
    for prompt, category in zip(config['prompts'], config['classes']):
        assert canonical(prompt, config['prompts'], config['classes']) == category
        assert canonical(category, config['classes'], config['classes']) == category
        for value in (prompt, category):
            normalized = re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9 ]', ' ', value.lower())).strip()
            assert aliases.setdefault(normalized, category) == category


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


def test_wall_sconce_appended_without_changing_61_class_ids_or_prompts():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:61] for key in ('classes', 'prompts')}
    assert hashlib.sha256(json.dumps(prefix, separators=(',', ':')).encode()).hexdigest() == (
        '0f537053e4394efab74bc6ff88cfbe6f0165403e51bf5bcd40ede14aa6d4c2fa')
    assert config['classes'][61:62] == ['wall_sconce']
    assert config['prompts'][61:62] == ['wall sconce wall mounted light']
    assert "wall_sconce:'aplik duvar lambası'" in (SOURCE / 'review.html').read_text()


def test_lighting_appended_without_changing_62_class_ids_or_prompts():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:62] for key in ('classes', 'prompts')}
    assert hashlib.sha256(json.dumps(prefix, separators=(',', ':')).encode()).hexdigest() == (
        'cdea9a1cd33c55d5007ae5c4f34ed57308c4603048b4e619c47a6290048d739f')
    assert config['classes'][62:65] == ['linear_light', 'troffer_light', 'ceiling_light']
    assert config['prompts'][62:65] == ['linear batten light fixture',
                                    'louvred troffer light fixture', 'flush mount ceiling light']
    source = (SOURCE / 'review.html').read_text()
    for key, alias in [('linear_light', 'lineer armatür floresan çubuk etanj'),
                       ('troffer_light', 'petekli armatür floresan armatür troffer'),
                       ('ceiling_light', 'plafonyer tavan lambası')]:
        assert f"{key}:'{alias}'" in source


def test_era7_appended_without_changing_65_class_ids_or_prompts_and_aliases_exist():
    config = json.loads((SOURCE / 'classes.json').read_text())
    prefix = {key: config[key][:65] for key in ('classes', 'prompts')}
    assert hashlib.sha256((json.dumps(dict(config, **prefix), indent=2, ensure_ascii=False) + '\n').encode()
                          ).hexdigest() == 'd31849000f0faa831a968c178f6ff6ae6bfa84c2fcf024d71dc6162f3ce47930'
    assert config['prompts'][65:85] == [
        'window', 'roller blind window shade', 'desk', 'office swivel chair', 'computer monitor',
        'desktop computer tower', 'printer', 'whiteboard', 'filing cabinet', 'nightstand', 'side table',
        'sideboard', 'kitchen countertop', 'faucet', 'towel radiator', 'wall socket or light switch',
        'vase', 'piano', 'musical instrument', 'loudspeaker']
    source = (SOURCE / 'review.html').read_text()
    for key in config['classes'][65:]:
        assert re.search(r"[,{]" + key + r":'[^']+'", source), key
    for key, word in [('window', 'pencere'), ('roller_blind', 'stor'), ('roller_blind', 'jaluzi'),
                      ('desk', 'çalışma masası'), ('office_chair', 'ofis koltuğu'), ('monitor', 'monitör'),
                      ('computer_case', 'bilgisayar kasası'), ('printer', 'yazıcı'),
                      ('whiteboard', 'yazı tahtası'), ('filing_cabinet', 'dosya dolabı'),
                      ('nightstand', 'komodin'), ('side_table', 'yan sehpa'), ('sideboard', 'konsol'),
                      ('sideboard', 'şifonyer'), ('worktop', 'tezgah'), ('faucet', 'batarya'),
                      ('faucet', 'musluk'), ('towel_radiator', 'havlupan'), ('socket_switch', 'priz'),
                      ('socket_switch', 'anahtar'), ('vase', 'vazo'), ('piano', 'piyano'),
                      ('musical_instrument', 'müzik aleti'), ('speaker', 'hoparlör'),
                      ('stairs', 'merdiven'), ('balustrade', 'korkuluk'), ('handrail', 'küpeşte'),
                      ('handrail', 'tırabzan')]:
        assert word in re.search(r"[,{]" + key + r":'([^']+)'", source)[1], (key, word)
