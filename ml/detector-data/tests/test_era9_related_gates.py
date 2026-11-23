"""T10 related-classes.era9.json schema and symmetry; T11 retention gate; T12 look-alike counts. Synthetic only."""

import json
from pathlib import Path

import pytest

from renoda_data import era9_gates as gates
from renoda_data import public_meta as pm

ERA9 = Path(pm.RELATED_FILE).with_name('related-classes.era9.json')


def load():
    return json.loads(ERA9.read_text())


def test_era9_file_schema():
    data = load()
    assert set(data) == {'status', 'classes'} and isinstance(data['status'], str)
    for name, values in data['classes'].items():
        assert isinstance(name, str) and name and isinstance(values, list) and values
        assert all(isinstance(v, str) and v for v in values)
        assert len(set(values)) == len(values) and name not in values


def test_era9_keeps_every_packaged_relation_and_leaves_the_packaged_file_alone():
    packaged = pm._json(pm.RELATED_FILE)['classes']
    era9 = load()['classes']
    assert 'heater' not in packaged and 'fan' not in packaged  # packaged file untouched by era9 edits
    for name, values in packaged.items():
        assert set(values) <= set(era9[name])


# One-way relations that are deliberate: the packaged era7 specific -> general ignores (a nightstand box is
# ignored for `table`, not the reverse).
ONE_WAY = {('decoration', 'vase'), ('small_appliance', 'printer'), ('side_table', 'table'),
           ('nightstand', 'table'), ('nightstand', 'cabinet'), ('filing_cabinet', 'cabinet'),
           ('sideboard', 'cabinet'), ('office_chair', 'chair'), ('office_chair', 'armchair')}


def test_era9_relations_are_reciprocal_except_documented_one_way():
    related = load()['classes']
    one_way = {(a, b) for a, values in related.items() for b in values if b in related and a not in related[b]}
    assert one_way == ONE_WAY
    for a, b in [('heater', 'radiator'), ('fan', 'ceiling_fan'), ('stool', 'chair'), ('stool', 'bench'),
                 ('trash_can', 'bucket'), ('trash_can', 'basket'), ('heater', 'towel_radiator')]:
        assert b in related[a] and a in related[b], (a, b)


def test_retention_gate_stops_on_a_six_percent_loss_and_passes_at_five():
    old = {'a': 100, 'b': 1000, 'c': 40}
    stop = gates.retention_gate(old, {'a': 100, 'b': 940, 'c': 40})
    assert stop['stop'] and [r['class'] for r in stop['classes'] if r['failed']] == ['b']
    caps = {'a': 100, 'b': 1000, 'c': 40}  # at their caps: 5 % loss allowed
    assert not gates.retention_gate(old, {'a': 100, 'b': 950, 'c': 40}, caps=caps)['stop']
    assert not gates.retention_gate(old, {'a': 150, 'b': 1000, 'c': 40})['stop']  # growth is reported elsewhere


def test_retention_gate_below_cap_class_must_lose_none_except_converted_boxes():
    old, caps = {'a': 100, 'b': 6000}, {'a': 6000, 'b': 6000}
    assert gates.retention_gate(old, {'a': 99, 'b': 6000}, caps=caps)['stop']  # 99 >= 95 % but a is under its cap
    assert not gates.retention_gate(old, {'a': 99, 'b': 6000}, caps=caps, converted={'a': 1})['stop']
    # no caps given: uncapped means infinite, so the lose-none rule applies (96 >= 95 % still fails)
    default = gates.retention_gate({'a': 100}, {'a': 96})
    assert default['stop'] and default['classes'][0]['failed']
    assert not gates.retention_gate({'a': 100}, {'a': 100})['stop']
    # at the cap a class may lose up to 5 %
    assert not gates.retention_gate({'a': 100}, {'a': 96}, caps={'a': 100})['stop']
    # converted boxes also relax the 95 % rule and are listed per class
    result = gates.retention_gate({'a': 6000}, {'a': 5600}, caps={'a': 6000}, converted={'a': 700})
    assert not result['stop'] and result['classes'][0]['converted'] == 700
    assert gates.retention_gate({'a': 6000}, {'a': 5600}, caps={'a': 6000})['stop']


def test_gate_inputs_are_validated():
    for old, new in [({'a': -1}, {}), ({'a': 1.5}, {}), ({'a': True}, {}), ({'a': 1}, {'a': -1})]:
        with pytest.raises(ValueError, match='^InvalidCount$'):
            gates.retention_gate(old, new)
    with pytest.raises(ValueError, match='^InvalidCount$'):
        gates.retention_gate({'a': 1}, {'a': 1}, converted={'a': -1})
    with pytest.raises(ValueError, match='^InvalidCount$'):
        gates.retention_gate({'a': 1}, {'a': 1}, caps={'a': 0})
    for box in [(0, 0, 10), (5, 5, 1, 9), (0, 0, float('nan'), 1), (0, 0, 1, 'x')]:
        with pytest.raises(ValueError, match='^InvalidBox$'):
            gates.look_alike_counts([{'a': [box]}], [('a', 'b')])
    assert gates.retention_gate({'a': 100}, {})['classes'][0]['new'] == 0


def test_look_alike_counts_use_iou_above_point_seven():
    images = [{'fan': [(0, 0, 10, 10)], 'ceiling_fan': [(0, 0, 10, 10)]},          # IoU 1
              {'fan': [(0, 0, 10, 10)], 'ceiling_fan': [(0, 0, 10, 8)]},            # IoU .8
              {'fan': [(0, 0, 10, 10)], 'ceiling_fan': [(0, 0, 10, 7)]},            # IoU .7, not above
              {'fan': [(0, 0, 10, 10)], 'ceiling_fan': [(20, 20, 30, 30)]},
              {'fan': [(0, 0, 10, 10)]}, {'heater': [(0, 0, 5, 5)], 'radiator': [(0, 0, 5, 5)]}]
    result = gates.look_alike_counts(images, [('fan', 'ceiling_fan'), ('heater', 'radiator'), ('stool', 'chair')])
    assert [r['images'] for r in result] == [2, 1, 0] and result[0]['pair'] == ['fan', 'ceiling_fan']
