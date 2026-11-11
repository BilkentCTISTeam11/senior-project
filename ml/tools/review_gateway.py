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
"""

import argparse
import http.client
import json
import os
import re
import secrets
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

PRIVATE = Path('~/renoda-veri').expanduser()
STATE_DIR = PRIVATE / '.tmp' / 'review-gateway'
CODE_RE = re.compile(r'^[A-Z][0-9]{2,3}$')
MAX_BODY = 8_000_000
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


def make_handler(gw_token, ports, port, fixed_home=None):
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
                    and (path in ('/', '/gw/whoami') or path.startswith('/use/')))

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
    import threading
    servers = [ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(gw_token, ports, args.port))]
    if args.per_home_base:
        for code in sorted(ports):
            if code.startswith('M'):
                p = args.per_home_base + int(code[1:])
                servers.append(ThreadingHTTPServer(('127.0.0.1', p), make_handler(gw_token, ports, p, fixed_home=code)))
    for extra in servers[1:]:
        threading.Thread(target=extra.serve_forever, daemon=True).start()
    print(json.dumps({'gateway': 'listening', 'port': args.port, 'per_home_ports': len(servers) - 1,
                      'homes': len(ports)}), flush=True)
    servers[0].serve_forever()


if __name__ == '__main__':
    main()
