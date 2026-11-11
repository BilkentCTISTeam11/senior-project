"""Loopback single-login gateway in front of the per-home review services (era7 reinspection).

Runs on ai-server as the owner's user, bound to 127.0.0.1 only, reached through one SSH tunnel:

    ~/renoda/detector-data/.venv/bin/python review_gateway.py --inventory INV [--port 8900]

- The gateway has its own random token, written to ~/renoda-veri/.tmp/review-gateway/.token (mode 600).
  The owner opens http://localhost:8900/?t=<token> once; the browser keeps an HttpOnly cookie.
- GET /use/<CODE> selects the home (cookie gw_home); every other request is forwarded to that home's
  review service on 127.0.0.1:<port>. The home's own review token is read server-side from
  ~/renoda-veri/homes/<CODE>/.review-token on every request and never reaches the browser:
  it is injected as the upstream cookie and X-Review-Token header, and replaced in /api/state.
- Same checks as the review service: loopback client, exact Host, Sec-Fetch-Site, POST Origin.
- No request paths, label content, tokens or pixels are logged.

Questionnaire (owner answers targeted era7 questions, one home per per-home port):
- Data lives next to the era7 working dir (--era7-dir, default ~/renoda-veri/.tmp/era7-20261110T105001Z), read on
  every request: questions/<CODE>.json (list of {id, frame, box, text, context?, options[{key,label}]}) and
  answers/<CODE>.json (list of {id, choice, note, answered_at}; atomic write, file 600, dir 700, last answer wins).
- Per-home ports only (same origin as /frames/<file>): GET /gw/q (self-contained HTML page), GET /gw/qdata
  ({code, questions, answers}), POST /gw/answer ({id, choice, note}; id must exist, choice must be one of its option
  keys, note <= 1000 chars, body <= 20 KB). POST /gw/answer is handled here and never forwarded upstream.
  The page draws its crops client-side from the same-origin /frames/<file>; no pixels leave the browser.
- Main port only: GET /gw/qindex lists homes that have a questions file (code, total, answered, link to the
  per-home port base+N /gw/q). All of these need the cookie login and pass the same Host / Sec-Fetch-Site / Origin
  checks. Responses are no-store, nosniff, with a CSP allowing only inline script/style and same-origin/blob/data
  images. Paths, ids and notes are never logged; no token is ever put into a page or response.
"""

import argparse
import http.client
import json
import os
import re
import secrets
import tempfile
import threading
import time
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

PRIVATE = Path('~/renoda-veri').expanduser()
STATE_DIR = PRIVATE / '.tmp' / 'review-gateway'
CODE_RE = re.compile(r'^[A-Z][0-9]{2,3}$')
MAX_BODY = 8_000_000
MAX_ANSWER_BODY = 20_000
MAX_NOTE = 1000
DEFAULT_ERA7_DIR = '~/renoda-veri/.tmp/era7-20261110T105001Z'
ANSWER_LOCK = threading.Lock()
Q_CSP = ("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
         "img-src 'self' blob: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
HOP = {'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization',
       'proxy-authenticate', 'host', 'cookie', 'origin', 'referer', 'x-review-token', 'content-length'}


def load_ports(inventory):
    ports = {}
    for line in Path(inventory).read_text().splitlines():
        parts = line.split()
        if len(parts) >= 2 and CODE_RE.match(parts[0]) and parts[1].isdigit():
            ports.setdefault(parts[0], int(parts[1]))
    return ports


def home_token(code):
    path = PRIVATE / 'homes' / code / '.review-token'
    return path.read_text().strip()


def read_json_list(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, list) else None


def valid_question(q):
    return (isinstance(q, dict) and isinstance(q.get('id'), str) and isinstance(q.get('options'), list)
            and all(isinstance(o, dict) and isinstance(o.get('key'), str) for o in q['options']))


def load_questions(era7_dir, code):
    if not CODE_RE.match(code):
        return None
    rows = read_json_list(Path(era7_dir) / 'questions' / f'{code}.json')
    return None if rows is None else [q for q in rows if valid_question(q)]


def load_answers(era7_dir, code):
    """Latest answer per question id."""
    out = {}
    if not CODE_RE.match(code):
        return out
    for row in read_json_list(Path(era7_dir) / 'answers' / f'{code}.json') or []:
        if isinstance(row, dict) and isinstance(row.get('id'), str):
            out[row['id']] = {'choice': row.get('choice'), 'note': row.get('note') or ''}
    return out


def store_answer(era7_dir, code, qid, choice, note):
    folder = Path(era7_dir) / 'answers'
    with ANSWER_LOCK:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(folder, 0o700)
        path = folder / f'{code}.json'
        rows = read_json_list(path) or []
        rows.append({'id': qid, 'choice': choice, 'note': note,
                     'answered_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())})
        fd, tmp = tempfile.mkstemp(dir=folder, prefix='.tmp-', suffix='.json')
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, 'w') as f:
                json.dump(rows, f, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


def esc(text):
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')


def index_page(rows):
    body = ''.join(
        f'<tr><td>{esc(code)}</td><td>{total}</td><td>{answered}</td>'
        + (f'<td><a href="{esc(link)}">Aç</a></td>' if link else '<td></td>') + '</tr>'
        for code, total, answered, link in rows) or '<tr><td colspan="4">Soru dosyası olan ev yok.</td></tr>'
    return INDEX_HTML.replace('@@ROWS@@', body)


INDEX_HTML = """<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sorular</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--line:#ccc;--ac:#0b5bd3}
@media(prefers-color-scheme:dark){:root{--bg:#161618;--fg:#e8e8ea;--line:#444;--ac:#6ea8ff}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:16px system-ui,sans-serif}
table{border-collapse:collapse;width:100%;max-width:640px}th,td{border-bottom:1px solid var(--line);padding:8px;text-align:left}
a{color:var(--ac)}</style></head><body><h1>Sorular</h1><table><tr><th>Ev</th><th>Toplam</th><th>Cevaplanan</th><th></th></tr>
@@ROWS@@</table></body></html>"""

Q_HTML = r"""<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sorular</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--card:#f4f4f6;--line:#c8c8cc;--ac:#0b5bd3;--acfg:#fff;--ok:#1b7a3a}
@media(prefers-color-scheme:dark){:root{--bg:#161618;--fg:#e8e8ea;--card:#232326;--line:#47474c;--ac:#6ea8ff;--acfg:#0a0a0a;--ok:#5fd18a}}
*{box-sizing:border-box}body{margin:0;padding:12px;background:var(--bg);color:var(--fg);font:16px/1.4 system-ui,sans-serif}
header{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px}
#views{display:flex;flex-wrap:wrap;gap:8px}#views>div{flex:1 1 320px;min-width:0;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:4px}
canvas{width:100%;height:auto;display:block;border-radius:4px}
h2{font-size:1.15rem;margin:12px 0 4px}#ctx{opacity:.8;margin:0 0 8px;white-space:pre-wrap}
#opts{display:flex;flex-direction:column;gap:8px;margin:8px 0}
#opts button{font:inherit;font-size:1.1rem;padding:14px;border-radius:8px;border:2px solid var(--line);background:var(--card);color:var(--fg);text-align:left;cursor:pointer}
#opts button.sel{border-color:var(--ac);background:var(--ac);color:var(--acfg)}
textarea{width:100%;min-height:64px;font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
nav{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}nav button{font:inherit;padding:12px 16px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer}
#save{background:var(--ac);color:var(--acfg);border-color:var(--ac);flex:1 1 auto}#st{min-height:1.4em}.done{color:var(--ok)}
</style></head><body>
<header><strong id="cnt">...</strong><a id="idxlink" href="#" style="display:none">&larr; Ev listesi</a><select id="homes" aria-label="Ev seç"></select><span id="state"></span></header>
<div id="views"><div><canvas id="crop"></canvas></div><div><canvas id="wide"></canvas></div></div>
<h2 id="q"></h2><p id="ctx"></p><div id="opts"></div>
<textarea id="note" maxlength="1000" placeholder="Not (isteğe bağlı)"></textarea>
<nav><button id="back">Geri</button><button id="skip">Atla</button><button id="save">Kaydet ve sonraki</button></nav>
<p id="st" role="status"></p>
<script>
(function(){
var $=function(i){return document.getElementById(i)};
var qs=[],ans={},files={},idx=0,choice=null,imgs={};
function status(t,bad){$('st').textContent=t;$('st').style.color=bad?'#d33':''}
function loadImg(file){
  if(imgs[file])return imgs[file];
  imgs[file]=new Promise(function(res,rej){var im=new Image();im.onload=function(){res(im)};im.onerror=rej;
    im.src='/frames/'+encodeURIComponent(file)});
  return imgs[file];
}
function draw(cv,im,sx,sy,sw,sh,box,maxw){
  var sc=Math.min(1,maxw/sw);cv.width=Math.max(1,Math.round(sw*sc));cv.height=Math.max(1,Math.round(sh*sc));
  var c=cv.getContext('2d');c.drawImage(im,sx,sy,sw,sh,0,0,cv.width,cv.height);
  c.setLineDash([8,5]);c.lineWidth=3;c.strokeStyle='#ffe000';
  var x=(box[0]-sx)*sc,y=(box[1]-sy)*sc,w=(box[2]-box[0])*sc,h=(box[3]-box[1])*sc;
  c.strokeRect(x,y,w,h);c.strokeStyle='#000';c.lineDashOffset=6;c.lineWidth=1.5;c.strokeRect(x,y,w,h);c.lineDashOffset=0;
}
async function paint(){
  var q=qs[idx],f=files[q.frame];
  if(!f){status('Kare bulunamadı.',true);return}
  try{var im=await loadImg(f);}catch(e){status('Kare yüklenemedi.',true);return}
  if(qs[idx]!==q)return;
  var W=im.naturalWidth,H=im.naturalHeight,b=q.box,bw=b[2]-b[0],bh=b[3]-b[1];
  var mx=Math.max(bw*0.4,20),my=Math.max(bh*0.4,20);
  var x1=Math.max(0,b[0]-mx),y1=Math.max(0,b[1]-my),x2=Math.min(W,b[2]+mx),y2=Math.min(H,b[3]+my);
  draw($('crop'),im,x1,y1,x2-x1,y2-y1,b,900);
  draw($('wide'),im,0,0,W,H,b,900);
  status('');
}
function show(){
  var q=qs[idx],a=ans[q.id];
  var done=qs.filter(function(x){return ans[x.id]}).length;
  $('cnt').textContent=(idx+1)+' / '+qs.length;
  $('state').textContent=a?'Cevaplandı ('+done+'/'+qs.length+')':'Cevap bekliyor ('+done+'/'+qs.length+')';
  $('state').className=a?'done':'';
  $('q').textContent=q.text||'';$('ctx').textContent=q.context||'';
  choice=a?a.choice:null;$('note').value=a?a.note||'':'';
  var o=$('opts');o.textContent='';
  (q.options||[]).forEach(function(op){
    var bt=document.createElement('button');bt.type='button';bt.textContent=op.label||op.key;
    if(op.key===choice)bt.className='sel';
    bt.onclick=function(){choice=op.key;Array.prototype.forEach.call(o.children,function(c){c.className=''});bt.className='sel'};
    o.appendChild(bt);
  });
  $('back').disabled=idx===0;
  paint();
}
function finishNav(){
  var n=window.__nav||{},st=$('st');if(!st)return;
  var box=document.createElement('div');box.style.marginTop='10px';box.style.display='flex';box.style.gap='8px';box.style.flexWrap='wrap';
  function link(href,text){var a=document.createElement('a');a.href=href;a.textContent=text;a.style.cssText='padding:12px 16px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);text-decoration:none';box.appendChild(a)}
  if(n.index)link(n.index,'Ev listesine dön');
  var hs=n.homes||[],i=hs.findIndex(function(h){return h.code===n.code});
  for(var k=1;k<=hs.length;k++){var h=hs[(i+k)%hs.length];if(h.code!==n.code&&h.answered<h.total){link(h.link,'Sonraki ev: '+h.code);break}}
  st.appendChild(box);
}
function go(d){var n=idx+d;if(n<0||n>=qs.length)return;idx=n;show()}
$('back').onclick=function(){go(-1)};
$('skip').onclick=function(){if(idx===qs.length-1)status('Son soru.');else go(1)};
$('save').onclick=async function(){
  if(choice===null){status('Bir seçenek seç.',true);return}
  var q=qs[idx];
  try{
    var r=await fetch('/gw/answer',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:q.id,choice:choice,note:$('note').value.slice(0,1000)})});
    if(!r.ok){status('Kaydedilemedi ('+r.status+').',true);return}
  }catch(e){status('Kaydedilemedi.',true);return}
  ans[q.id]={choice:choice,note:$('note').value};
  if(idx<qs.length-1)go(1);else{show();status('Hepsi bitti, kaydedildi.');finishNav()}
};
(async function(){
  try{
    var st=await (await fetch('/api/state')).json();
    var m=st.manifest||{},byId={};
    (m.frames||[]).forEach(function(f){byId[f.id]=f.file});
    (m.keyframes||[]).forEach(function(k,i){files[i]=byId[k]});
    var d=await (await fetch('/gw/qdata')).json();
    qs=d.questions||[];ans=d.answers||{};
    var sel=document.getElementById('homes');(d.homes||[]).forEach(function(h){
      if(!/^http:\/\/localhost:\d+\/gw\/q$/.test(h.link||''))return;
      var o=document.createElement('option');o.value=h.link;o.textContent=h.code+' ('+h.answered+'/'+h.total+')';if(h.code===d.code)o.selected=true;sel.appendChild(o)});
    sel.onchange=function(){if(sel.value)location.href=sel.value};
    var il=document.getElementById('idxlink');if(/^http:\/\/localhost:\d+\/gw\/qindex$/.test(d.index||'')){il.href=d.index;il.style.display='inline'}
    window.__nav={index:/^http:\/\/localhost:\d+\/gw\/qindex$/.test(d.index||'')?d.index:'',homes:(d.homes||[]).filter(function(h){return /^http:\/\/localhost:\d+\/gw\/q$/.test(h.link||'')}),code:d.code};
  }catch(e){status('Veri yüklenemedi.',true);return}
  if(!qs.length){status('Soru yok.');return}
  var first=qs.findIndex(function(x){return !ans[x.id]});idx=first<0?0:first;show();
})();
})();
</script></body></html>"""


def make_handler(gw_token, ports, port, fixed_home=None, era7_dir=DEFAULT_ERA7_DIR, per_home_base=0, index_port=0):
    hosts = {f'127.0.0.1:{port}', f'localhost:{port}'}

    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, format, *args):
            pass

        def plain(self, status, headers=None):
            body = f'gateway {status}'.encode()
            self.send_response(status)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def page(self, status, body, ctype):
            data = body if isinstance(body, bytes) else body.encode()
            self.send_response(status)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Security-Policy', Q_CSP)
            self.end_headers()
            self.wfile.write(data)

        def gw_get(self, path):
            """Questionnaire GET routes; caller has verified the login."""
            def home_rows():
                rows = []
                for code in sorted(ports):
                    questions = load_questions(era7_dir, code)
                    if questions is None:
                        continue
                    ids = {q['id'] for q in questions}
                    answered = sum(1 for k, v in load_answers(era7_dir, code).items() if k in ids and v['choice'] is not None)
                    link = (f'http://localhost:{per_home_base + int(code[1:])}/gw/q'
                            if per_home_base and code.startswith('M') else '')
                    rows.append((code, len(questions), answered, link))
                return rows
            if path == '/gw/qindex':
                if fixed_home is not None:
                    return self.plain(404)
                return self.page(200, index_page(home_rows()), 'text/html; charset=utf-8')
            if fixed_home is None:
                return self.plain(404)
            if path == '/gw/q':
                return self.page(200, Q_HTML, 'text/html; charset=utf-8')
            questions = load_questions(era7_dir, fixed_home)
            if questions is None:
                return self.plain(404)
            homes = [{'code': c, 'total': t, 'answered': a, 'link': l} for c, t, a, l in home_rows()]
            return self.page(200, json.dumps({'code': fixed_home, 'questions': questions, 'homes': homes,
                                              'index': f'http://localhost:{index_port}/gw/qindex' if index_port else '',
                                              'answers': load_answers(era7_dir, fixed_home)}), 'application/json')

        def gw_answer(self):
            if fixed_home is None:
                return self.plain(404)
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                return self.plain(400)
            if not 0 < length <= MAX_ANSWER_BODY:
                return self.plain(400)
            try:
                req = json.loads(self.rfile.read(length))
            except ValueError:
                return self.plain(400)
            if not isinstance(req, dict):
                return self.plain(400)
            qid, choice, note = req.get('id'), req.get('choice'), req.get('note', '')
            if not (isinstance(qid, str) and isinstance(choice, str) and isinstance(note, str)) or len(note) > MAX_NOTE:
                return self.plain(400)
            questions = load_questions(era7_dir, fixed_home)
            question = next((q for q in questions or [] if q['id'] == qid), None)
            if question is None or choice not in {o['key'] for o in question['options']}:
                return self.plain(400)
            try:
                store_answer(era7_dir, fixed_home, qid, choice, note)
            except OSError:
                return self.plain(500)
            return self.page(200, '{"ok":true}', 'application/json')

        def cookies(self):
            try:
                return SimpleCookie(self.headers.get('Cookie', ''))
            except (CookieError, ValueError, TypeError):
                return SimpleCookie()

        def checked(self):
            if self.client_address[0] != '127.0.0.1' or self.headers.get('Host') not in hosts:
                return False
            site = self.headers.get('Sec-Fetch-Site')
            if site in (None, 'same-origin', 'none'):
                return True
            # Top-level GET navigations from the browser extension arrive cross-site; allow them only
            # for the entry pages, which change nothing but the selected home.
            path = urlsplit(self.path).path
            return (self.command == 'GET' and self.headers.get('Sec-Fetch-Mode') == 'navigate'
                    and (path in ('/', '/gw/whoami', '/gw/qindex', '/gw/q') or path.startswith('/use/')))

        def logged_in(self):
            c = self.cookies().get('renoda_gw')
            return c is not None and secrets.compare_digest(c.value, gw_token)

        def current_home(self):
            if fixed_home is not None:
                return fixed_home
            c = self.cookies().get('gw_home')
            return c.value if c is not None and c.value in ports else None

        def do_GET(self):
            if not self.checked():
                return self.plain(403)
            url = urlsplit(self.path)
            tokens = parse_qs(url.query).get('t')
            if url.path == '/' and tokens is not None:
                if len(tokens) != 1 or not tokens[0].isascii() or not secrets.compare_digest(tokens[0], gw_token):
                    return self.plain(403)
                return self.plain(303, {'Location': '/', 'Set-Cookie':
                                        f'renoda_gw={gw_token}; HttpOnly; SameSite=Lax; Path=/'})
            if url.path == '/gw/whoami':
                body = json.dumps({'logged_in': self.logged_in(), 'home': self.current_home(),
                                   'sec_fetch_site': self.headers.get('Sec-Fetch-Site'),
                                   'cookie_names': sorted(self.cookies().keys())}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(body)
                return
            if not self.logged_in():
                return self.plain(403)
            if url.path in ('/gw/q', '/gw/qdata', '/gw/qindex'):
                return self.gw_get(url.path)
            if url.path == '/gw/upgrade':  # re-issue an older Strict login cookie as Lax
                return self.plain(200, {'Set-Cookie': f'renoda_gw={gw_token}; HttpOnly; SameSite=Lax; Path=/'})
            if url.path.startswith('/use/'):
                code = url.path[5:]
                if code not in ports:
                    return self.plain(404)
                return self.plain(303, {'Location': '/', 'Set-Cookie':
                                        f'gw_home={code}; HttpOnly; SameSite=Lax; Path=/'})
            return self.forward('GET', None)

        def do_POST(self):
            if not self.checked() or not self.logged_in():
                return self.plain(403)
            if self.headers.get('Origin') != 'http://' + self.headers.get('Host', ''):
                return self.plain(403)
            if urlsplit(self.path).path == '/gw/answer':
                return self.gw_answer()
            try:
                length = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                return self.plain(400)
            if not 0 < length <= MAX_BODY:
                return self.plain(400)
            return self.forward('POST', self.rfile.read(length))

        def forward(self, method, body):
            code = self.current_home()
            if code is None:
                return self.plain(409)
            try:
                token = home_token(code)
            except OSError:
                return self.plain(503)
            up = ports[code]
            headers = {k: v for k, v in self.headers.items()
                       if k.lower() not in HOP and not k.lower().startswith('sec-fetch-')}
            headers['Host'] = f'127.0.0.1:{up}'
            headers['Cookie'] = f'renoda_review={token}'
            if method == 'POST':
                headers['Origin'] = f'http://127.0.0.1:{up}'
                headers['X-Review-Token'] = token
                headers['Content-Length'] = str(len(body))
            conn = http.client.HTTPConnection('127.0.0.1', up, timeout=60)
            try:
                conn.request(method, self.path, body=body, headers=headers)
                resp = conn.getresponse()
                data = resp.read()
            except OSError:
                return self.plain(502)
            finally:
                conn.close()
            path = urlsplit(self.path).path
            if method == 'GET' and path == '/api/state' and resp.status == 200:
                state = json.loads(data)
                state['token'] = 'gateway'
                data = json.dumps(state).encode()
            if token.encode() in data:
                return self.plain(502)  # never let a home token reach the browser
            self.send_response(resp.status)
            for name, value in resp.getheaders():
                if name.lower() in ('set-cookie', 'content-length', 'connection', 'transfer-encoding'):
                    continue
                self.send_header(name, value)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inventory', required=True)
    parser.add_argument('--port', type=int, default=8900)
    parser.add_argument('--per-home-base', type=int, default=0,
                        help='also listen on BASE+N for every M<N> home; each port is tied to one home')
    parser.add_argument('--era7-dir', default=DEFAULT_ERA7_DIR,
                        help='era7 working dir holding questions/<CODE>.json and answers/<CODE>.json')
    args = parser.parse_args()
    ports = load_ports(args.inventory)
    if not ports:
        raise SystemExit('EmptyInventory')
    STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(STATE_DIR, 0o700)
    token_path = STATE_DIR / '.token'
    try:
        gw_token = token_path.read_text().strip()  # keep the owner's login across gateway restarts
    except OSError:
        gw_token = ''
    if len(gw_token) < 40:
        gw_token = secrets.token_urlsafe(32)
        fd = os.open(token_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(gw_token)
    era7_dir = str(Path(args.era7_dir).expanduser())
    servers = [ThreadingHTTPServer(('127.0.0.1', args.port),
                                   make_handler(gw_token, ports, args.port, era7_dir=era7_dir,
                                                per_home_base=args.per_home_base, index_port=args.port))]
    if args.per_home_base:
        for code in sorted(ports):
            if code.startswith('M'):
                p = args.per_home_base + int(code[1:])
                servers.append(ThreadingHTTPServer(('127.0.0.1', p), make_handler(gw_token, ports, p, fixed_home=code,
                                                                       era7_dir=era7_dir,
                                                                       per_home_base=args.per_home_base,
                                                                       index_port=args.port)))
    for extra in servers[1:]:
        threading.Thread(target=extra.serve_forever, daemon=True).start()
    print(json.dumps({'gateway': 'listening', 'port': args.port, 'per_home_ports': len(servers) - 1,
                      'homes': len(ports)}), flush=True)
    servers[0].serve_forever()


if __name__ == '__main__':
    main()
