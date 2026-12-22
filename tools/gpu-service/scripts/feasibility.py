"""Feasibility run against the local GPU service, through the same queue flow as m9_match/gen/fal.py (submit -> poll status
-> result -> download). Run on renoda-staging-net:  python feasibility.py <key-file> <out-dir> <image-url>...
"""
import json, sys, time, urllib.request
from pathlib import Path

BASE = 'http://gpu3d:8000'
key = Path(sys.argv[1]).read_text().strip()
out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
H = {'Authorization': f'Key {key}', 'Content-Type': 'application/json'}


def call(method, url, body=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers=H, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')


def run(endpoint, payload):
    t0 = time.time()
    code, sub = call('POST', f'{BASE}/{endpoint}', payload)
    if code != 200:
        return {'submit_http': code, 'detail': sub}
    while True:
        _, st = call('GET', sub['status_url'])
        if st.get('status') == 'COMPLETED':
            break
        time.sleep(0.25)
    code, res = call('GET', sub['response_url'])
    return {'http': code, 'status': st, 'result': res, 'wall_s': round(time.time() - t0, 3)}


rows = []
# 1. The fal endpoint itself: must answer with the fal error shape, not hang.
r = run('fal-ai/sam-3/3d-objects', {'image_url': sys.argv[3], 'box_prompts': [{'x_min': 0, 'y_min': 0, 'x_max': 10, 'y_max': 10, 'object_id': 1}], 'export_textured_glb': True, 'seed': 1234})
print('sam3d', json.dumps({k: r.get(k) for k in ('http', 'status', 'result')})[:600])
# 2. SAM 2.1 box -> mask on catalogue photos (whole-image box minus 2 %).
for i, url in enumerate(sys.argv[3:]):
    from PIL import Image
    import io
    img = Image.open(io.BytesIO(urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'renoda-gpu-service'}), timeout=60).read()))
    W, Hh = img.size
    box = {'x_min': int(W * .02), 'y_min': int(Hh * .02), 'x_max': int(W * .98), 'y_max': int(Hh * .98)}
    r = run('local/sam2.1/box-mask', {'image_url': url, 'box_prompts': [box]})
    res = r.get('result', {})
    if r.get('http') == 200:
        mask = urllib.request.urlopen(urllib.request.Request(res['mask']['url'], headers=H), timeout=60).read()
        (out / f'mask-{i:02d}.png').write_bytes(mask)
        img.convert('RGB').save(out / f'photo-{i:02d}.jpg')
    row = {'i': i, 'size': [W, Hh], 'http': r.get('http'), 'wall_s': r.get('wall_s'), 'score': res.get('score'),
           'timings': res.get('timings'), 'local': res.get('_local'), 'error': res.get('detail')}
    rows.append(row)
    print(json.dumps(row))
(out / 'feasibility.json').write_text(json.dumps(rows, indent=1))
