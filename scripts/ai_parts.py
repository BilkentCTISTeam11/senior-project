"""OC-13 part-based spike, step 2: one Claude call over the owner's own stills (each cropped to its product mask box + 10 %,
upright) -> a structured part description (shape, profiles, materials). Sizes and positions come from the cloud, not from
the model. The spend is written to the OC-12 experiment ledger (experiment OC13-parts) before and after the call.
Usage: ai_parts.py <capture dir> <measure.json> <out dir> [--model claude-opus-5-5] [--dry]"""
import os, sys, json, base64, re, time, datetime
import numpy as np, cv2, requests

CAP, MEAS, OUT = (os.path.expanduser(a) for a in sys.argv[1:4])
MODEL = sys.argv[sys.argv.index('--model') + 1] if '--model' in sys.argv else 'claude-opus-5-5'
DRY = '--dry' in sys.argv
PRICE = {'claude-opus-5-5': (4.0, 20.0), 'claude-haiku-5-5': (1.0, 5.0), 'claude-sonnet-5-5': (2.0, 10.0)}  # USD / M in, out
MAX_TOKENS = 6000
LEDGER = os.path.expanduser('~/work/object-capture/oc12-experiments-out/ledger-oc13-spike.json')  # never the OC-12 capture ledger: its reader rejects other experiments and negative entries
os.makedirs(OUT, exist_ok=True)


def key():
    for line in open(os.path.expanduser('~/work/object-capture/.env')):
        if line.startswith('ANTHROPIC_API_KEY='): return line.split('=', 1)[1].strip()
    raise SystemExit('no key')


def ledger_add(usd, note):
    d = json.load(open(LEDGER))
    d['entries'].append({'experiment': 'OC13-parts', 'usd': round(usd, 6), 'at': datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z'), 'note': note})
    json.dump(d, open(LEDGER, 'w'), indent=1)


man = json.load(open(f'{CAP}/manifest.json'))
content = []
for f in man['frames']:
    img = cv2.imread(f"{CAP}/{f['image']['file']}")
    m = np.fromfile(f"{CAP}/{f['mask']['file']}", np.uint8).reshape(f['mask']['height'], f['mask']['width'])
    ys, xs = np.nonzero(m)
    if len(xs) == 0: continue  # never send an uncropped still
    sx, sy = img.shape[1] / m.shape[1], img.shape[0] / m.shape[0]
    x0, x1, y0, y1 = xs.min() * sx, (xs.max() + 1) * sx, ys.min() * sy, (ys.max() + 1) * sy
    w, h = x1 - x0, y1 - y0
    x0, x1 = int(max(0, x0 - 0.1 * w)), int(min(img.shape[1], x1 + 0.1 * w))
    y0, y1 = int(max(0, y0 - 0.1 * h)), int(min(img.shape[0], y1 + 0.1 * h))
    crop = cv2.rotate(img[y0:y1, x0:x1], cv2.ROTATE_90_CLOCKWISE)  # sensor landscape -> upright (phone held upright)
    s = 1280 / max(crop.shape[:2]); crop = cv2.resize(crop, (int(crop.shape[1] * s), int(crop.shape[0] * s)), interpolation=cv2.INTER_AREA)
    cv2.imwrite(f"{OUT}/crop_{f['index']}.jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 85])
    label = f"Photo {f['index']}: the phone's face label '{f.get('face')}'" + (', taken from above' if f.get('face') == 'top' else '')
    content += [{'type': 'text', 'text': label},
                {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/jpeg', 'data': base64.b64encode(cv2.imencode('.jpg', crop, [cv2.IMWRITE_JPEG_QUALITY, 85])[1]).decode()}}]
meas = json.load(open(MEAS))
legs_txt = '; '.join(f"{l['name']}: radius by height " + ', '.join(f"{p['y']*100:.0f}cm:{p['r']*100:.1f}" for p in l['profile'] if p['r']) for l in meas['legs'])
content.append({'type': 'text', 'text': f"""Measured from the phone's fused LiDAR depth (centimetres, coarse; noisy by about 1 cm, thin parts read too thick):
overall {meas['overall']['width']*100:.1f} W x {meas['overall']['depth']*100:.1f} D x {meas['overall']['height']*100:.1f} H; seat top {meas['seat']['top']*100:.0f}; backrest up to {meas['backrest'].get('top', 0)*100:.0f}, leaning {meas['backrest'].get('lean_deg_toward_front_positive', 0):.0f} degrees (negative = backwards), median thickness {meas['backrest'].get('thickness_median', 0)*100:.1f}.
Leg cloud profiles: {legs_txt}.
Describe this product as parts for a clean 3D rebuild with the tool. Shapes and proportions from the photos; use the measured numbers for absolute sizes. Say what you cannot see and how it should be filled (the vendor did not shoot every side)."""})
SYSTEM = """You turn photos of one furniture product into a part description for a parametric 3D rebuild in Blender.
Be faithful to what the photos show: real proportions, profiles, edge rounding, seams and materials. Do not invent ornament.
Where a part is not visible, fill it the way this product's visible parts imply (symmetry, matching legs) and mark it as filled.
Colours as sRGB hex sampled from well-lit, non-specular areas. Answer only through the tool."""
num = {'type': 'number'}
TOOL = {'name': 'describe_parts', 'description': 'A part description for a parametric rebuild.', 'input_schema': {
    'type': 'object', 'required': ['category', 'parts', 'materials'],
    'properties': {
        'category': {'type': 'string'},
        'seat': {'type': 'object', 'properties': {
            'thickness_cm': num, 'top_crown_cm': num, 'edge_radius_cm': num, 'front_width_cm': num, 'back_width_cm': num,
            'front_edge_shape': {'type': 'string'}, 'has_piping_or_seam': {'type': 'boolean'}, 'notes': {'type': 'string'}}},
        'backrest': {'type': 'object', 'properties': {
            'bottom_width_cm': num, 'top_width_cm': num, 'thickness_cm': num, 'edge_radius_cm': num,
            'horizontal_bow_cm': {'type': 'number', 'description': 'how far the middle of the back is set back from its edges, seen from above'},
            'top_edge': {'type': 'string', 'description': 'straight, curved up, rolled lip, etc.'},
            'gap_to_seat_cm': num, 'notes': {'type': 'string'}}},
        'apron': {'type': 'object', 'properties': {'present': {'type': 'boolean'}, 'height_cm': num, 'inset_cm': num, 'notes': {'type': 'string'}}},
        'legs': {'type': 'object', 'properties': {
            'count': {'type': 'integer'}, 'front_style': {'type': 'string'}, 'rear_style': {'type': 'string'},
            'front_profile': {'type': 'array', 'description': 'turned profile from the floor (t=0) to the top (t=1); r = radius as a fraction of the largest radius',
                              'items': {'type': 'object', 'properties': {'t': num, 'r': num}, 'required': ['t', 'r']}},
            'front_max_diameter_cm': num,
            'rear_profile': {'type': 'array', 'items': {'type': 'object', 'properties': {'t': num, 'r': num}, 'required': ['t', 'r']}},
            'rear_max_diameter_cm': num, 'rear_splay_back_deg': num, 'notes': {'type': 'string'}}},
        'parts': {'type': 'array', 'items': {'type': 'object', 'required': ['name', 'shape', 'material'], 'properties': {
            'name': {'type': 'string'}, 'shape': {'type': 'string'}, 'count': {'type': 'integer'}, 'material': {'type': 'string'},
            'seen': {'type': 'boolean'}, 'notes': {'type': 'string'}}}},
        'materials': {'type': 'array', 'items': {'type': 'object', 'required': ['name', 'base_color_hex', 'roughness', 'metallic'], 'properties': {
            'name': {'type': 'string'}, 'base_color_hex': {'type': 'string'}, 'roughness': num, 'metallic': num,
            'clearcoat': num, 'description': {'type': 'string'}}}},
        'unseen_and_filled': {'type': 'array', 'items': {'type': 'string'}},
        'confidence_notes': {'type': 'string'}}}}
body = {'model': MODEL, 'max_tokens': MAX_TOKENS, 'system': SYSTEM, 'tools': [TOOL], 'tool_choice': {'type': 'auto'},
        'messages': [{'role': 'user', 'content': content}]}
H = {'content-type': 'application/json', 'x-api-key': key(), 'anthropic-version': '2023-06-01'}
cnt = requests.post('https://api.anthropic.com/v1/messages/count_tokens', headers=H, json={k: body[k] for k in ('model', 'system', 'tools', 'messages', 'tool_choice')}, timeout=60)
if cnt.status_code != 200: raise SystemExit(f'count_tokens {cnt.status_code}: {cnt.text[:300]}')
n_in = cnt.json()['input_tokens']; pin, pout = PRICE[MODEL]
bound = n_in * pin / 1e6 + MAX_TOKENS * pout / 1e6
print(f'model {MODEL}, {len([c for c in content if c["type"] == "image"])} images, input tokens {n_in}, bound {bound:.4f} USD')
if DRY: sys.exit(0)
ledger_add(bound, f'reserve {MODEL} parts call (bound)')
t0 = time.time()
r = requests.post('https://api.anthropic.com/v1/messages', headers=H, json=body, timeout=300)
if r.status_code != 200: raise SystemExit(f'messages {r.status_code}: {r.text[:300]} (the bound stays in the ledger)')
j = r.json(); u = j['usage']
usd = u['input_tokens'] * pin / 1e6 + u['output_tokens'] * pout / 1e6
ledger_add(usd - bound, f'settle {MODEL} parts call: {u["input_tokens"]} in, {u["output_tokens"]} out, {time.time() - t0:.0f} s -> {usd:.4f} USD')
ans = next(c['input'] for c in j['content'] if c['type'] == 'tool_use')
json.dump({'model': MODEL, 'usage': u, 'usd': usd, 'answer': ans}, open(f'{OUT}/ai_parts.json', 'w'), indent=1, ensure_ascii=False)
print(f'spent {usd:.4f} USD; wrote {OUT}/ai_parts.json')
