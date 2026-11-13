#!/usr/bin/env python3
"""Counts-only audit of a pass-2 edited home against the pass-1 snapshot. Usage: era7_audit2.py M02 [--classes PATH]
Base: <era7 dir>/homes/<code>/labels.pass1.json. Optional exceptions file: <era7 dir>/exceptions.json, a list of approved fixes applied by the orchestrator only:
{"code","instance_id","from","to"} (object level) or {"code","box_id","to_class","to_instance_id"} (one box)."""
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
D = '/home/ulas/renoda-veri/.tmp/era7-20261110T105001Z'
B = '%s/homes/%s/labels.pass1.json' % (D, code)
N = '/home/ulas/renoda-veri/homes/%s/labels.json' % code
NEW = {'window', 'roller_blind', 'desk', 'office_chair', 'monitor', 'computer_case', 'printer', 'whiteboard', 'filing_cabinet', 'nightstand', 'side_table', 'sideboard', 'worktop', 'faucet', 'towel_radiator', 'socket_switch', 'vase', 'piano', 'musical_instrument', 'speaker'}
PARENT = {'decoration', 'table', 'cabinet', 'chair', 'armchair', 'television', 'small_appliance', 'curtain', 'radiator'}
CHILD_OF = {'decoration': {'vase'}, 'table': {'side_table', 'desk', 'nightstand'}, 'cabinet': {'nightstand', 'sideboard', 'filing_cabinet'},
            'chair': {'office_chair'}, 'armchair': {'office_chair'}, 'television': {'monitor'}, 'small_appliance': {'printer', 'speaker'},
            'curtain': {'roller_blind'}, 'radiator': {'towel_radiator'}}
def load(p):
    d = json.load(open(p)); return d.get('labels', d)
FAM = [{'table', 'side_table', 'desk', 'nightstand'}, {'cabinet', 'nightstand', 'sideboard', 'filing_cabinet'}, {'decoration', 'vase'}, {'chair', 'armchair', 'office_chair'},
       {'television', 'monitor'}, {'small_appliance', 'printer', 'speaker'}, {'curtain', 'roller_blind'}, {'radiator', 'towel_radiator'}]
ownerbox = set(); exc = set(); excbox = {}; excdel = set(); excadd = set()
for ep in (D + '/exceptions.json', D + '/exceptions/%s.json' % code):
    if os.path.exists(ep):
        for e in json.load(open(ep)):
            if e.get('code', code) != code: continue
            if 'add_box_id' in e: excadd.add(e['add_box_id'])
            elif 'delete_box_id' in e: excdel.add(e['delete_box_id'])
            elif 'box_id' in e:
                excbox[e['box_id']] = (e['to_class'], e['to_instance_id'])
                if e.get('owner_answer'): ownerbox.add(e['box_id'])
            else: exc.add((e['instance_id'], e['from'], e['to']))
a, b = load(B), load(N)
old = {x['id']: (k, x) for k, f in a['frames'].items() for x in f['boxes']}
new = {x['id']: (k, x) for k, f in b['frames'].items() for x in f['boxes']}
deleted = [i for i in old if i not in new]
bad_deleted = sum(1 for i in deleted if old[i][1]['class'] not in NEW and i not in excdel)
changed = collections.Counter(); bad = 0
for i, (k, x) in old.items():
    if i not in new: continue
    y = new[i][1]
    if i in excbox and (y['class'], y.get('instance_id')) == excbox[i] and (i in ownerbox or y['class'] == x['class'] or any(x['class'] in f and y['class'] in f for f in FAM)) and y['box'] == x['box'] and y['accepted'] == x['accepted'] and y.get('ignore') == x.get('ignore'):
        changed['exception ' + x['class'] + '->' + y['class']] += 1
        continue
    if y['class'] != x['class']:
        changed[x['class'] + '->' + y['class']] += 1
        ok = ((x['class'] in PARENT and y['class'] in CHILD_OF.get(x['class'], set())) or (x['class'] in NEW and y['class'] in NEW)
              or (x['class'] in NEW and y['class'] in PARENT and x['class'] in set().union(*CHILD_OF.values()) and any(x['class'] in CHILD_OF[p] and p == y['class'] for p in CHILD_OF))
              or (x.get('instance_id'), x['class'], y['class']) in exc)
        if not ok: bad += 1
    if y['box'] != x['box'] or y['accepted'] != x['accepted'] or y.get('ignore') != x.get('ignore') or y.get('instance_id') != x.get('instance_id'):
        bad += 1
added = collections.Counter(); badadd = 0
for i, (k, y) in new.items():
    if i not in old:
        added[y['class']] += 1
        if i not in excadd and (y['class'] not in NEW or not y.get('accepted') or not y.get('instance_id') or y.get('origin') != 'owner'): badadd += 1
oa = {o['id']: o['class'] for o in a.get('objects', [])}; ob = {o['id']: o['class'] for o in b.get('objects', [])}
mismatch = sum(1 for i, (k, y) in new.items() if y.get('instance_id') and not y.get('ignore') and ob.get(y['instance_id']) != y['class'])
dels = collections.Counter(old[i][1]['class'] for i in deleted)
print(json.dumps({'code': code, 'revision': json.load(open(N)).get('revision'), 'boxes_before': len(old), 'boxes_after': len(new),
    'deleted_by_class': dict(dels), 'bad_deleted': bad_deleted, 'class_changes': dict(changed), 'bad_changes': bad,
    'added_by_class': dict(added), 'bad_added': badadd, 'box_vs_object_class_mismatch': mismatch,
    'pending_left': sum(len(f.get('pending_boxes', [])) for f in b['frames'].values()), 'frames': len(b['frames']),
    'exhaustive85': sum(1 for f in b['frames'].values() if f.get('exhaustive') and ERA7_NAMES <= set(f.get('exhaustive_classes', []))), 'finished': b.get('finished')}))
