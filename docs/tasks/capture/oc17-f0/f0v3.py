"""F0 v2: agent with tools. Zoom into the original photos with a pixel grid, compute outlines in Python, build with forma,
see its own renders, get an independent checker's difference list, then pick a wood/fabric swatch for the final render.
python3 -I f0v2.py <product_dir> <W_mm> <D_mm> <H_mm> "<hint>"   (product_dir/originals/*.jpg = full-res photos)"""
import base64, glob, json, os, re, subprocess, sys, time, urllib.request, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
FORMA = os.path.abspath(os.path.join(HERE, '..', 'sculta-dl', 'x', 'forma'))
MODEL, EFFORT = 'claude-opus-5-5', 'high'
PRICE = (4.0, 20.0, 5.0, 0.20)
CAP_USD, MAX_CALLS, CHECKS = float(os.environ.get('F0_CAP', '2.0')), 40, 2
GRID = 25  # px of the original photo between grid lines in a zoom

def key():
    for line in open('/home/ulas/work/object-capture/.env'):
        if line.startswith('ANTHROPIC_API_KEY='):
            return line.split('=', 1)[1].strip().strip('"')

def b64img(path, cache=False):
    mt = 'image/png' if path.endswith('.png') else 'image/jpeg'
    blk = {'type': 'image', 'source': {'type': 'base64', 'media_type': mt, 'data': base64.b64encode(open(path, 'rb').read()).decode()}}
    if cache: blk['cache_control'] = {'type': 'ephemeral'}
    return blk

def sh(args, timeout=120):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)

def probe(path):
    w, h = sh(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path]).stdout.strip().split(',')
    return int(w), int(h)

class Run:
    def __init__(self, pdir, W, D, H, hint):
        self.pdir, self.W, self.D, self.H, self.hint = pdir, W, D, H, hint
        self.out = os.path.join(pdir, 'run3'); os.makedirs(self.out, exist_ok=True); os.chmod(self.out, 0o777)
        self.originals = sorted(glob.glob(os.path.join(pdir, 'originals', '*.jpg')))
        self.sizes = [probe(p) for p in self.originals]
        self.n = 0; self.spent = 0.0; self.log = []; self.last_build = None; self.checks_done = 0

    # ---------- tools ----------
    def zoom(self, photo, x0, y0, x1, y1):
        src = self.originals[photo]; W, H = self.sizes[photo]
        x0, y0, x1, y1 = max(0, int(x0)), max(0, int(y0)), min(W, int(x1)), min(H, int(y1))
        if x1 - x0 < 20 or y1 - y0 < 20: return [{'type': 'text', 'text': 'Region too small.'}]
        self.n += 1; dst = os.path.join(self.out, f'zoom{self.n}.jpg')
        scale = min(1.0, 1400 / max(x1 - x0, y1 - y0)) * max(1.0, min(3.0, 700 / max(x1 - x0, y1 - y0)))
        # grid lines every GRID original px, aligned to absolute multiples of GRID; every 4th line brighter
        ox, oy = (-x0) % GRID, (-y0) % GRID
        vf = (f"crop={x1-x0}:{y1-y0}:{x0}:{y0},scale=iw*{scale:.4f}:ih*{scale:.4f}:flags=lanczos,"
              f"drawgrid=x={ox*scale:.2f}:y={oy*scale:.2f}:w={GRID*scale:.2f}:h={GRID*scale:.2f}:t=1:c=cyan@0.35,"
              f"drawgrid=x={((-x0) % (4*GRID))*scale:.2f}:y={((-y0) % (4*GRID))*scale:.2f}:w={4*GRID*scale:.2f}:h={4*GRID*scale:.2f}:t=1:c=yellow@0.7")
        sh(['ffmpeg', '-loglevel', 'error', '-y', '-i', src, '-vf', vf, '-q:v', '3', dst])
        fx = (-x0) % (4 * GRID) + x0; fy = (-y0) % (4 * GRID) + y0
        return [b64img(dst), {'type': 'text', 'text': f'Photo {photo}, original px x {x0}..{x1}, y {y0}..{y1} (photo is {W}x{H}). '
                f'Thin cyan lines every {GRID} px, yellow every {4*GRID} px; the first yellow vertical line is x={fx}, the first yellow '
                f'horizontal line is y={fy}.'}]

    def build(self, language, code):
        self.n += 1; tag = f'b{self.n}'
        if language == 'python':
            pyf = os.path.join(self.out, f'{tag}.py'); open(pyf, 'w').write(code)
            r = sh(['docker', 'run', '--rm', '--network', 'none', '--memory', '256m', '--pids-limit', '32', '--read-only',
                    '-v', f'{pyf}:/s.py:ro', '--user', '65534', 'python:3.12-slim', 'timeout', '20', 'python', '-I', '/s.py'], 60)
            if r.returncode != 0:
                return [{'type': 'text', 'text': f'python failed (exit {r.returncode}):\n{(r.stdout + r.stderr)[-3000:]}'}]
            script = r.stdout
        else:
            script = code
        if len(script) > 400_000: return [{'type': 'text', 'text': 'Script too long (>400 kB).'}]
        open(os.path.join(self.out, f'{tag}.forma'), 'w').write(script)
        def forma(args):
            return sh(['docker', 'run', '--rm', '--network', 'none', '--memory', '512m', '--pids-limit', '64', '-v', f'{FORMA}:/forma:ro',
                       '-v', f'{self.out}:/w', '--user', '10001', '-w', '/w', 'busybox:latest', 'timeout', '60', '/forma'] + args)
        ev = forma(['eval', '--scene', '--strict', '--critique', '--no-fs', '--out', f'/w/{tag}.glb', f'/w/{tag}.forma'])
        text = (ev.stdout + ev.stderr)[-5000:]
        if ev.returncode != 0:
            return [{'type': 'text', 'text': f'forma failed (exit {ev.returncode}):\n{text}'}]
        imgs = []
        for v in ('front', 'left', 'iso'):
            forma(['render', '--scene', '--no-fs', '--view', v, '--size', '768', '--out', f'/w/{tag}-{v}.png', f'/w/{tag}.forma'])
            p = os.path.join(self.out, f'{tag}-{v}.png')
            if os.path.exists(p): imgs.append(b64img(p))
        self.last_build = tag
        return imgs + [{'type': 'text', 'text': f'forma OK. Renders: front (looking at the front, -Y side), left, iso. Report:\n{text}\n'
                        f'Declared size W {self.W:g} D {self.D:g} H {self.H:g} mm. Fix any NEAR_GAP/DISJOINT contact finding: parts must touch or overlap.'}]

    def check(self):
        """An independent reviewer with its own zoom compares the photos with the last build's renders."""
        if not self.last_build: return [{'type': 'text', 'text': 'Build first.'}]
        if self.checks_done >= CHECKS: return [{'type': 'text', 'text': 'No checks left; finish.'}]
        self.checks_done += 1
        content = []
        for i, p in enumerate(self.overviews): content += [{'type': 'text', 'text': f'Photo {i}:'}, b64img(p, cache=(i == len(self.overviews) - 1))]
        for v in ('front', 'left', 'iso'): content += [{'type': 'text', 'text': f'Model render {v}:'}, b64img(os.path.join(self.out, f'{self.last_build}-{v}.png'))]
        content.append({'type': 'text', 'text': f'Photos of a real product, then flat-shaded renders of a 3D model of it (ignore lighting, gloss, '
            f'texture). The overall size W {self.W:g} x D {self.D:g} x H {self.H:g} mm is the vendor\'s measured size and is CORRECT: never '
            'question overall proportions or height. Compare everything else: part shapes and proportions relative to each other, edge '
            'profiles (exact pattern of curves and scallops), tapers and flares (top vs bottom widths of each part), part count and position, '
            'colour, and anything the model has that the photos do not show. Zoom into the original photos to verify each point before you '
            'report it; report only what you verified. Final answer JSON only: {"differences":[{"part":"","photos":"","evidence":"photo N, '
            'region","model":"","fix":""}]}; an empty list if it matches.'})
        msgs = [{'role': 'user', 'content': content}]
        zoom_tool = [t for t in TOOLS if t['name'] == 'zoom']
        txt = ''
        for _ in range(8):
            resp = self.call(msgs, system='You are a strict reviewer of 3D furniture models against product photos.', tools=zoom_tool)
            msgs.append({'role': 'assistant', 'content': resp['content']})
            uses = [b for b in resp['content'] if b['type'] == 'tool_use']
            if not uses:
                txt = ''.join(b.get('text', '') for b in resp['content'] if b['type'] == 'text'); break
            msgs.append({'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': u['id'],
                'content': self.zoom(int(u['input']['photo']), u['input']['x0'], u['input']['y0'], u['input']['x1'], u['input']['y1'])} for u in uses]})
        open(os.path.join(self.out, f'check{self.checks_done}.txt'), 'w').write(txt)
        return [{'type': 'text', 'text': f'Independent review #{self.checks_done} (verify each point yourself with zoom before acting; '
                 f'apply only what the photos confirm):\n{txt}'}]

    # ---------- API ----------
    def call(self, messages, system, tools):
        body = {'model': MODEL, 'max_tokens': 20000, 'messages': messages, 'output_config': {'effort': EFFORT},
                'system': [{'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}]}
        if tools: body['tools'] = tools
        req = urllib.request.Request('https://api.anthropic.com/v1/messages', data=json.dumps(body).encode(), method='POST',
                                     headers={'x-api-key': key(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json'})
        t0 = time.time()
        try:
            with urllib.request.urlopen(req, timeout=900) as r: resp = json.load(r)
        except urllib.error.HTTPError as e:
            raise SystemExit(f'HTTP {e.code}: {e.read()[:600]!r}')
        u = resp['usage']
        c = (u.get('input_tokens', 0) * PRICE[0] + u.get('output_tokens', 0) * PRICE[1] + u.get('cache_creation_input_tokens', 0) * PRICE[2]
             + u.get('cache_read_input_tokens', 0) * PRICE[3]) / 1e6
        self.spent += c
        self.log.append({'usd': round(c, 4), 'secs': round(time.time() - t0, 1), 'stop': resp.get('stop_reason'), 'usage': u})
        print(f'call {len(self.log)}: {c:.3f} USD, {time.time()-t0:.0f} s, stop={resp.get("stop_reason")}, total {self.spent:.3f}', flush=True)
        return resp

TOOLS = [
    {'name': 'zoom', 'description': 'See a region of one ORIGINAL full-resolution photo, enlarged, with a pixel grid, to measure '
        'positions and proportions. Coordinates are original photo pixels.',
     'input_schema': {'type': 'object', 'properties': {'photo': {'type': 'integer'}, 'x0': {'type': 'number'}, 'y0': {'type': 'number'},
                      'x1': {'type': 'number'}, 'y1': {'type': 'number'}}, 'required': ['photo', 'x0', 'y0', 'x1', 'y1']}},
    {'name': 'build', 'description': 'Build the model. language "forma": code is a Forma-Pipe script. language "python": code is a '
        'Python 3 program (stdlib only, no files, no network) that PRINTS the Forma-Pipe script to stdout; use it to compute outlines '
        'with if/min/max/loops. Returns the forma report and front/left/iso renders.',
     'input_schema': {'type': 'object', 'properties': {'language': {'type': 'string', 'enum': ['forma', 'python']}, 'code': {'type': 'string'}},
                      'required': ['language', 'code']}},
    {'name': 'check', 'description': f'Ask an independent reviewer to compare the photos with your LAST build and list differences. '
        f'At most {CHECKS} times.', 'input_schema': {'type': 'object', 'properties': {}}},
    {'name': 'finish', 'description': 'Finish with your last build. For each material with a visible pattern (wood grain, fabric), give a '
        'swatch: a flat, evenly lit, reflection-free patch of it in one ORIGINAL photo, and how wide that patch is on the real product.',
     'input_schema': {'type': 'object', 'properties': {'swatches': {'type': 'array', 'items': {'type': 'object', 'properties': {
         'material': {'type': 'string'}, 'photo': {'type': 'integer'}, 'x0': {'type': 'number'}, 'y0': {'type': 'number'},
         'x1': {'type': 'number'}, 'y1': {'type': 'number'}, 'width_mm': {'type': 'number'}},
         'required': ['material', 'photo', 'x0', 'y0', 'x1', 'y1', 'width_mm']}}, 'summary': {'type': 'string'}}, 'required': ['swatches', 'summary']}},
]

def system_prompt(spec, r):
    sizes = ', '.join(f'{i}: {w}x{h}' for i, (w, h) in enumerate(r.sizes))
    return f"""You build 3D models of furniture for an online catalogue. You get the vendor's photos of ONE product, its real overall
size and a material hint. The model must reproduce the product as it is: silhouette, every part and its proportions, and the
exact shape of edges and profiles (scallop patterns as they are, not a regular wave; tapers and flares; chamfers; steps).
A simplification of something the photos show is a failure.

Work like a careful draughtsman:
1. Study the overview photos. Then zoom into the original photos and MEASURE in pixels: use a known overall dimension in the
   same photo as the scale, prefer straight-on views, and correct for perspective by measuring in more than one photo.
   For every part measure its top width and its bottom width separately (front and side views) so tapers and flares are
   not lost, and trace each shaped edge point by point along its whole length.
   Write down the measurements (part sizes, profile points as distance-from-corner and height pairs, tapers, flares).
2. Build with the build tool. Use language "python" to compute outlines from your measured points (if/min/max, loops,
   interpolation, mirroring) and print the Forma-Pipe script.
3. Look at the renders, zoom into the photos again where they differ, fix, rebuild. Use check (an independent reviewer)
   when you think it matches. The reviewer can be wrong: zoom to verify each of its points, apply only what the photos
   confirm, and never undo a shape you measured unless a zoom shows you misread it.
4. finish, with swatches for patterned materials.

Modelling rules
- units("mm"); Z up; X = width (left-right seen from the front), Y = depth, the front faces -Y; origin = footprint centre on the
  floor. The whole product's bounding box must be exactly W x D x H: x in [-W/2, W/2], y in [-D/2, D/2], z in [0, H].
- Name every visible part; _name for helpers. Parts touch or overlap where they join; nothing floats. Pieces of one part
  that overlap (e.g. rails meeting at a corner) are joined with add() into one solid, never left as overlapping solids.
- Materials with mat("name", color=(r,g,b), metallic=, roughness=): colours read from the photos (sRGB 0..1). Gloss lacquer or
  varnish: roughness <= 0.1; satin about 0.4. Parts of one material share the material name.
- Only model what at least two photos show. Reflections, shadows and grain are not geometry: no invented grooves or lines.
- Curves: 40-200 points. Under about 40 000 triangles.
Photos (index: original size): {sizes}. Overview images are downscaled; zoom coordinates are original pixels.

Forma-Pipe reference
{spec}"""

def final_render(r, swatches):
    """Texture (photo swatch, mirrored to tile) + clearcoat for glossy materials, then 6 Blender views."""
    glb = os.path.join(r.out, f'{r.last_build}.glb'); jobs = []
    for i, s in enumerate(swatches or []):
        src = r.originals[int(s['photo'])]; W, H = r.sizes[int(s['photo'])]
        x0, y0, x1, y1 = [int(max(0, v)) for v in (s['x0'], s['y0'], s['x1'], s['y1'])]; x1, y1 = min(W, x1), min(H, y1)
        sw = os.path.join(r.out, f'swatch{i}.png')
        sh(['ffmpeg', '-loglevel', 'error', '-y', '-i', src, '-filter_complex',
            f'[0]crop={x1-x0}:{y1-y0}:{x0}:{y0},split[a][b];[b]hflip[c];[a][c]hstack[t];[t]split[d][e];[e]vflip[f];[d][f]vstack,scale=1024:1024', sw])
        jobs.append({'material': s['material'], 'png': f'/w/swatch{i}.png', 'tile_m': 2 * float(s['width_mm']) / 1000})
    json.dump(jobs, open(os.path.join(r.out, 'swatches.json'), 'w'))
    rd = os.path.join(r.out, 'final'); os.makedirs(rd, exist_ok=True); os.chmod(rd, 0o777)
    res = sh(['docker', 'run', '--rm', '--network', 'none', '-v', f'{r.out}:/w', '-v', f'{os.path.join(HERE, "final_render.py")}:/fr.py:ro',
              '--entrypoint', 'blender', 'renoda/blender:22f6b4ed1ae5', '-b', '-P', '/fr.py', '--', f'/w/{r.last_build}.glb',
              '/w/swatches.json', '/w/final'], 900)
    print('final render', 'ok' if res.returncode == 0 else res.stdout[-1500:] + res.stderr[-1500:])

def main():
    pdir, W, D, H, hint = sys.argv[1], *map(float, sys.argv[2:5]), sys.argv[5]
    r = Run(pdir, W, D, H, hint)
    ovdir = os.path.join(r.out, 'overview'); os.makedirs(ovdir, exist_ok=True); r.overviews = []
    for i, p in enumerate(r.originals):
        o = os.path.join(ovdir, f'{i:02d}.jpg'); sh(['ffmpeg', '-loglevel', 'error', '-y', '-i', p, '-vf', 'scale=-2:1024', '-q:v', '4', o]); r.overviews.append(o)
    system = system_prompt(open(os.path.join(HERE, 'forma-spec.txt')).read(), r)
    first = []
    for i, o in enumerate(r.overviews):
        first += [{'type': 'text', 'text': f'Photo {i}:'}, b64img(o, cache=(i == len(r.overviews) - 1))]
    first.append({'type': 'text', 'text': f'Real overall size: W {W:g} mm, D {D:g} mm, H {H:g} mm. Vendor material hint: "{hint}". Begin.'})
    messages = [{'role': 'user', 'content': first}]
    finished = None
    while len(r.log) < MAX_CALLS and r.spent < CAP_USD * 0.85:
        # incremental prompt caching: one moving breakpoint on the newest block (system + photos keep their own)
        for m in messages[1:]:
            if isinstance(m['content'], list):
                for b in m['content']:
                    if isinstance(b, dict): b.pop('cache_control', None)
        last = messages[-1]['content']
        if len(messages) > 1 and isinstance(last, list) and last and isinstance(last[-1], dict):
            last[-1]['cache_control'] = {'type': 'ephemeral'}
        resp = r.call(messages, system, TOOLS)
        messages.append({'role': 'assistant', 'content': resp['content']})
        uses = [b for b in resp['content'] if b['type'] == 'tool_use']
        if not uses:
            messages.append({'role': 'user', 'content': 'Continue with the tools; finish when done.'}); continue
        results = []
        for u in uses:
            name, inp = u['name'], u['input']
            try:
                if name == 'zoom': out = r.zoom(int(inp['photo']), inp['x0'], inp['y0'], inp['x1'], inp['y1'])
                elif name == 'build': out = r.build(inp['language'], inp['code'])
                elif name == 'check': out = r.check()
                elif name == 'finish':
                    if not r.last_build: out = [{'type': 'text', 'text': 'Build first.'}]
                    else: finished = inp; out = [{'type': 'text', 'text': 'Finished.'}]
                else: out = [{'type': 'text', 'text': 'Unknown tool.'}]
            except Exception as e:
                out = [{'type': 'text', 'text': f'Tool error: {e}'}]
            print(f'  tool {name}', flush=True)
            results.append({'type': 'tool_result', 'tool_use_id': u['id'], 'content': out})
        messages.append({'role': 'user', 'content': results})
        json.dump({'spent': round(r.spent, 4), 'calls': r.log, 'last_build': r.last_build, 'finished': finished},
                  open(os.path.join(r.out, 'log.json'), 'w'), indent=1)
        if finished: break
    print(f'spent {r.spent:.3f} USD, last build {r.last_build}, finished={bool(finished)}')
    if r.last_build: final_render(r, (finished or {}).get('swatches'))

main()
