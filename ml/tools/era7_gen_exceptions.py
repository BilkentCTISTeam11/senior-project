#!/usr/bin/env python3
"""Write exceptions/<CODE>.json from the diff against the pass-1 snapshot: every box whose class or instance id changed while its
geometry/accepted/ignore stayed identical, and whose class move stays inside a split family. Prints counts per transition so the
orchestrator can compare them with the agent's report. Boxes outside the families are NOT written (the audit then rejects them).
Usage: era7_gen_exceptions.py M02"""
import json, sys, collections
code = sys.argv[1]
D = '/home/ulas/renoda-veri/.tmp/era7-20261110T105001Z'
FAM = [{'table', 'side_table', 'desk', 'nightstand'}, {'cabinet', 'nightstand', 'sideboard', 'filing_cabinet'}, {'decoration', 'vase'}, {'chair', 'armchair', 'office_chair'},
       {'television', 'monitor'}, {'small_appliance', 'printer', 'speaker'}, {'curtain', 'roller_blind'}, {'radiator', 'towel_radiator'}]
def load(p):
    d = json.load(open(p)); return d.get('labels', d)
a = load('%s/homes/%s/labels.pass1.json' % (D, code)); b = load('/home/ulas/renoda-veri/homes/%s/labels.json' % code)
old = {x['id']: x for f in a['frames'].values() for x in f['boxes']}
out = []; trans = collections.Counter(); skipped = collections.Counter()
for f in b['frames'].values():
    for y in f['boxes']:
        x = old.get(y['id'])
        if not x: continue
        if (x['class'], x.get('instance_id')) == (y['class'], y.get('instance_id')): continue
        same_state = y['box'] == x['box'] and y['accepted'] == x['accepted'] and y.get('ignore') == x.get('ignore')
        in_fam = x['class'] == y['class'] or any(x['class'] in s and y['class'] in s for s in FAM)
        if same_state and in_fam:
            out.append({'code': code, 'box_id': y['id'], 'to_class': y['class'], 'to_instance_id': y.get('instance_id')}); trans[x['class'] + '->' + y['class']] += 1
        else:
            skipped[x['class'] + '->' + y['class']] += 1
json.dump(out, open('%s/exceptions/%s.json' % (D, code), 'w'))
print(json.dumps({'code': code, 'exceptions': len(out), 'by_transition': dict(trans), 'not_written': dict(skipped)}))
