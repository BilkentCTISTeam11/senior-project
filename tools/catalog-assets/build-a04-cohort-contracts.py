"""Root-authored A-04 cohort contract builder. Read-only over public catalogue trees; writes one new JSONL."""
import hashlib, json, os, struct, sys
from pathlib import Path
R = Path.home() / 'catalog-assets'
A03 = R / 'a03-20261023'
out = Path(sys.argv[1])
def sha(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def gen(p):
    b = Path(p).read_bytes(); n = struct.unpack_from('<I', b, 12)[0]; return json.loads(b[20:20 + n])['asset'].get('generator')
rows = [json.loads(l) for l in open(A03 / 'cohort-inputs-v1/cohort.jsonl') if l.strip()]
override = {}
for f in [R / 'a01-20261023/fix3-results-v1/run-01/results.jsonl', R / 'a05-20261024/inspection-v1/run-01/results.jsonl', R / 'a05b-20261024/inspection-v1/run-01/results.jsonl']:
    for l in open(f):
        r = json.loads(l)
        if r.get('status') == 'numeric_pass': override[r['source_id']] = r
RENDER = [R / 'a05-20261024/render-v1', R / 'a05b-20261024/render-v1'] + [A03 / d for d in ('render-e3-v1', 'render-fix3b-v1', 'render-fix3-v1', 'render-e2-cohort-v1', 'render-e2-pilot-v1', 'render-cohort-v1', 'render-pilot-v1')]
CEILING = {'avize-sarkit', 'plafonyer', 'tavan-vantilatoru'}
WALL = {'ayna', 'duvar-aplik', 'duvar-rafi', 'duvar-saati', 'tablo', 'yazi-tahtasi', 'klima'}
# Root per-item overrides after visual check 2026-10-25 (wall-hung coat panel).
WALL_IDS = {'abo-B07K7NYB8K'}
SURFACE_HINT = {'masa-lambasi', 'vazo-obje', 'kutu-sepet', 'kirlent'}
FIX = {'door': ('opening', None), 'window': ('opening', None), 'oven': ('builtin_unresolved', None), 'hob': ('builtin_unresolved', None),
       'kitchen_unit': None, 'panel_radiator': ('ordinary_product', 'WALL'), 'towel_radiator': ('ordinary_product', 'WALL'),
       'combi_boiler': ('ordinary_product', 'WALL'), 'water_heater': ('ordinary_product', 'WALL'), 'range_hood': None,
       'shower': ('ordinary_product', 'FLOOR')}
contracts, stats = [], {}
for base in rows:
    sid = base['source_id']; r = override.get(sid, base); prim = r['primary']; meta = base['metadata']; lm = meta.get('legacy_metadata') or {}
    cat = meta.get('category_slug'); kind = lm.get('kind'); hint = None
    if meta['source_kind'] == 'fixture':
        rule = FIX[kind]
        if kind == 'kitchen_unit': binding, anchor = 'ordinary_product', ('WALL' if lm.get('mount') == 'wall' else 'FLOOR')
        elif kind == 'range_hood': binding, anchor = 'ordinary_product', ('CEILING' if 'island' in sid else 'WALL')
        else: binding, anchor = rule[0], rule[1] or 'FLOOR'
        label = kind
    elif meta['source_kind'] == 'sam':
        binding, anchor, label = 'ordinary_product', 'FLOOR', sid
        if sid.startswith('microwave'): hint = 'SURFACE'
    else:
        binding = 'ordinary_product'; label = cat
        anchor = 'CEILING' if cat in CEILING else 'WALL' if (cat in WALL or sid in WALL_IDS) else 'FLOOR'
        if cat in SURFACE_HINT: hint = 'SURFACE'
    a01_receipt = Path(prim['path']).parent / 'receipt.json'
    a01 = json.loads(a01_receipt.read_text())
    assert a01.get('status') == 'numeric_pass' and a01['primary']['sha256'] == prim['sha256'], sid
    view = None
    for d in RENDER:
        p = d / sid / 'receipt.json'
        if not p.is_file(): continue
        q = json.loads(p.read_text())
        if (q.get('kind') == 'final_glb_visual_evidence' and q.get('status') == 'evidence_only' and q.get('terminal') is True
                and q.get('source', {}).get('sha256') == prim['sha256'] and len(q.get('views', [])) == 3
                and all(v.get('width', 0) >= 1000 and v.get('height', 0) >= 1000 for v in q['views'])):
            view = p; break
    assert view, ('no evidence', sid)
    b = prim['stats']['bounds']; res = [(b['min'][0] + b['max'][0]) / 2, b['min'][1], (b['min'][2] + b['max'][2]) / 2]
    status = 'staged' if binding == 'ordinary_product' else 'quarantined'
    action = None if status == 'quarantined' else ('translate_parent' if any(abs(v) > 1e-4 for v in res) else 'preserve_bytes')
    why = {'opening': 'Opening (door/window) uses a separate procedural frame in the editor; binding unresolved, excluded.',
           'builtin_unresolved': 'Built-in appliance bound to a host cabinet/worktop; binding unresolved, excluded.'}.get(binding)
    rationale = why or (f'{label}: {anchor} anchor; front faces +Z in the cited three views (root A-03 visual review 2026-10-24).'
                        + (f' Catalogue anchor hint {hint}: rests on a horizontal host; bottom-centre origin is identical.' if hint else ''))
    vs = sha(view)
    ev = dict(approved=False, source_sha256=prim['sha256'], reviewer='root', view_receipt_path=str(view), view_receipt_sha256=vs, rationale=rationale)
    contracts.append(dict(schema_version=1, source_id=sid, source_path=prim['path'], input_sha256=prim['sha256'],
        expected_bounds=b, expected_dimensions=prim['stats']['size'], source_asset_generator=gen(prim['path']),
        a01_receipt=dict(path=str(a01_receipt), sha256=sha(a01_receipt)), anchor=anchor, binding_class=binding,
        origin_policy='editor_bbox_bottom_center', root_approval='pending', pilot_expected_status=status, pilot_expected_action=action,
        placement_evidence=dict(ev, anchor=anchor), front_evidence=dict(ev, front_basis='+Z')))
    k = (status, action, anchor); stats[k] = stats.get(k, 0) + 1
with out.open('x') as f:
    for c in contracts: f.write(json.dumps(c, separators=(',', ':'), allow_nan=False) + '\n')
print(json.dumps({str(k): v for k, v in sorted(stats.items(), key=str)}), len(contracts), sha(out))
