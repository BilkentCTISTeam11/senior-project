#!/usr/bin/env python3
"""Counts-only audit of one era7-reviewed home against its pre-add-pending backup. Usage: era7_audit.py M02 [--classes PATH]"""
import json, sys, collections, os
def era7_names():
    """The 85 era7 names (first 85 of classes.json): --classes PATH, else RENODA_CLASSES, else next to this script or the repo copy."""
    args = sys.argv[2:]
    if args[:1] == ['--classes'] and len(args) == 2:
        candidates = [args[1]]
    elif args:
        sys.exit('usage: %s CODE [--classes PATH]' % os.path.basename(sys.argv[0]))
    elif os.environ.get('RENODA_CLASSES'):
        candidates = [os.environ['RENODA_CLASSES']]
    else:
        here = os.path.dirname(os.path.abspath(__file__))
        candidates = [os.path.join(here, 'classes.json'),
                      os.path.join(here, '..', 'detector-data', 'src', 'renoda_data', 'classes.json')]
    for path in candidates:
        if os.path.isfile(path):
            names = json.load(open(path))['classes']
            if len(names) < 85:
                sys.exit('classes.json has fewer than 85 classes')
            return set(names[:85])
    sys.exit('classes.json not found; pass --classes PATH')
code = sys.argv[1]
ERA7_NAMES = era7_names()
B = '/home/ulas/renoda-veri/.tmp/era7-20261110T105001Z/homes/%s/labels.pre-add-pending.json' % code
N = '/home/ulas/renoda-veri/homes/%s/labels.json' % code
ALLOWED = {'decoration': {'vase'}, 'table': {'side_table', 'desk', 'nightstand'}, 'cabinet': {'nightstand', 'sideboard', 'filing_cabinet'},
           'chair': {'office_chair'}, 'armchair': {'office_chair'}, 'television': {'monitor'}, 'small_appliance': {'printer', 'speaker'},
           'curtain': {'roller_blind'}, 'radiator': {'towel_radiator'}}
NEW = {'window', 'roller_blind', 'desk', 'office_chair', 'monitor', 'computer_case', 'printer', 'whiteboard', 'filing_cabinet', 'nightstand', 'side_table', 'sideboard', 'worktop', 'faucet', 'towel_radiator', 'socket_switch', 'vase', 'piano', 'musical_instrument', 'speaker'}
def load(p):
    d = json.load(open(p)); return d.get('labels', d)
a, b = load(B), load(N)
old = {}; new = {}
for k, f in a['frames'].items():
    for x in f['boxes']: old[x['id']] = (k, x)
for k, f in b['frames'].items():
    for x in f['boxes']: new[x['id']] = (k, x)
deleted = [i for i in old if i not in new]
changed = collections.Counter(); bad = []
for i, (k, x) in old.items():
    if i in new:
        y = new[i][1]
        if y['class'] != x['class']:
            changed[x['class'] + '->' + y['class']] += 1
            if y['class'] not in ALLOWED.get(x['class'], set()): bad.append((x['class'], y['class']))
        if (y['box'] != x['box']) or (y['accepted'] != x['accepted']) or (y.get('ignore') != x.get('ignore')) or (y.get('instance_id') != x.get('instance_id')):
            bad.append(('geometry/state changed', i))
added = collections.Counter(); badadd = 0
for i, (k, y) in new.items():
    if i not in old:
        added[y['class']] += 1
        if y['class'] not in NEW or not y.get('accepted') or not y.get('instance_id'): badadd += 1
objs_a = {o['id']: o['class'] for o in a.get('objects', [])}; objs_b = {o['id']: o['class'] for o in b.get('objects', [])}
objdiff = collections.Counter(objs_a[i] + '->' + objs_b[i] for i in objs_a if i in objs_b and objs_a[i] != objs_b[i])
mismatch = sum(1 for i, (k, y) in new.items() if y.get('instance_id') and not y.get('ignore') and objs_b.get(y['instance_id']) != y['class'])
print(json.dumps({'code': code, 'revision': json.load(open(N)).get('revision'), 'boxes_before': len(old), 'boxes_after': len(new),
    'deleted_boxes': len(deleted), 'class_changes': dict(changed), 'bad_changes': len(bad), 'added_by_class': dict(added), 'bad_added': badadd,
    'object_class_changes': dict(objdiff), 'box_vs_object_class_mismatch': mismatch,
    'pending_left': sum(len(f.get('pending_boxes', [])) for f in b['frames'].values()),
    'frames': len(b['frames']), 'exhaustive85': sum(1 for f in b['frames'].values() if f.get('exhaustive') and ERA7_NAMES <= set(f.get('exhaustive_classes', []))),
    'finished': b.get('finished')}))
