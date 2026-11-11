import http.client
import http.server
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review_gateway as gw  # noqa: E402

TOKEN = 'g' * 43
QS_M01 = [{'id': 'q1', 'frame': 0, 'box': [10, 10, 50, 60], 'text': 'Bu nedir?', 'context': 'c',
           'options': [{'key': 'a', 'label': 'A'}, {'key': 'b', 'label': 'B'}]}]
QS_M02 = [{'id': 'z1', 'frame': 0, 'box': [1, 1, 2, 2], 'text': 'Gizli', 'options': [{'key': 'x', 'label': 'X'}]}]


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Upstream(http.server.BaseHTTPRequestHandler):
    hits = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        Upstream.hits.append(('GET', self.path))
        body = b'{}'
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        Upstream.hits.append(('POST', self.path))
        self.rfile.read(int(self.headers.get('Content-Length', '0')))
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'{}')


def serve(handler, port):
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class QuestionnaireTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.era7 = Path(cls.tmp.name)
        (cls.era7 / 'questions').mkdir()
        (cls.era7 / 'questions' / 'M01.json').write_text(json.dumps(QS_M01))
        (cls.era7 / 'questions' / 'M02.json').write_text(json.dumps(QS_M02))
        up = free_port()
        cls.upstream = serve(Upstream, up)
        ports = {'M01': up, 'M02': up, 'M03': up}
        cls.main_port, cls.home_port, cls.home2_port = free_port(), free_port(), free_port()
        kw = dict(era7_dir=str(cls.era7), per_home_base=9100)
        cls.servers = [
            serve(gw.make_handler(TOKEN, ports, cls.main_port, **kw), cls.main_port),
            serve(gw.make_handler(TOKEN, ports, cls.home_port, fixed_home='M01', **kw), cls.home_port),
            serve(gw.make_handler(TOKEN, ports, cls.home2_port, fixed_home='M02', **kw), cls.home2_port),
        ]

    @classmethod
    def tearDownClass(cls):
        for s in cls.servers + [cls.upstream]:
            s.shutdown()
            s.server_close()
        cls.tmp.cleanup()

    def req(self, port, method, path, body=None, host=None, cookie=True, origin='auto', site=None):
        h = {'Host': host or f'localhost:{port}'}
        if cookie:
            h['Cookie'] = f'renoda_gw={TOKEN}'
        if method == 'POST':
            h['Origin'] = f'http://localhost:{port}' if origin == 'auto' else origin
            h['Content-Type'] = 'application/json'
        if site:
            h['Sec-Fetch-Site'] = site
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        hdrs = dict(r.getheaders())
        c.close()
        return r.status, data, hdrs

    def post(self, port, obj, **kw):
        return self.req(port, 'POST', '/gw/answer', json.dumps(obj).encode(), **kw)

    def test_login_required(self):
        for path in ('/gw/q', '/gw/qdata'):
            self.assertEqual(self.req(self.home_port, 'GET', path, cookie=False)[0], 403)
        self.assertEqual(self.req(self.main_port, 'GET', '/gw/qindex', cookie=False)[0], 403)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a'}, cookie=False)[0], 403)

    def test_wrong_host_and_cross_site(self):
        self.assertEqual(self.req(self.home_port, 'GET', '/gw/qdata', host='evil.example')[0], 403)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a'}, host='evil.example:80')[0], 403)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a'}, site='cross-site')[0], 403)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a'}, origin='http://evil.example')[0], 403)

    def test_answer_roundtrip_and_headers(self):
        status, _, _ = self.post(self.home_port, {'id': 'q1', 'choice': 'a', 'note': 'ilk'}, site='same-origin')
        self.assertEqual(status, 200)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'b', 'note': 'son'})[0], 200)
        status, data, hdrs = self.req(self.home_port, 'GET', '/gw/qdata')
        self.assertEqual(status, 200)
        d = json.loads(data)
        self.assertEqual(d['code'], 'M01')
        self.assertEqual(d['answers']['q1'], {'choice': 'b', 'note': 'son'})
        self.assertEqual(hdrs['Cache-Control'], 'no-store')
        self.assertEqual(hdrs['X-Content-Type-Options'], 'nosniff')
        self.assertIn("img-src 'self' blob: data:", hdrs['Content-Security-Policy'])
        self.assertIn("connect-src 'self'", hdrs['Content-Security-Policy'])
        f = self.era7 / 'answers' / 'M01.json'
        self.assertEqual(oct(f.stat().st_mode & 0o777), '0o600')
        self.assertEqual(oct(f.parent.stat().st_mode & 0o777), '0o700')
        self.assertEqual(len(json.loads(f.read_text())), 2)
        self.assertNotIn(('POST', '/gw/answer'), Upstream.hits)
        # index counts it
        status, data, _ = self.req(self.main_port, 'GET', '/gw/qindex')
        self.assertEqual(status, 200)
        self.assertIn(b'M01', data)
        self.assertIn(b'http://localhost:9101/gw/q', data)
        self.assertIn(b'http://localhost:9102/gw/q', data)
        self.assertNotIn(b'M03', data)

    def test_rejections(self):
        self.assertEqual(self.post(self.home_port, {'id': 'nope', 'choice': 'a'})[0], 400)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'zzz'})[0], 400)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a', 'note': 'x' * 1001})[0], 400)
        self.assertEqual(self.post(self.home_port, {'id': 'q1', 'choice': 'a', 'note': 'x' * 25000})[0], 400)
        self.assertEqual(self.req(self.home_port, 'POST', '/gw/answer', b'not json')[0], 400)
        # another home's question id is unknown on this port
        self.assertEqual(self.post(self.home_port, {'id': 'z1', 'choice': 'x'})[0], 400)

    def test_other_home_unreachable(self):
        for path in ('/gw/qdata?code=M02', '/gw/qdata/../M02', '/gw/qdata?x=M02.json'):
            status, data, _ = self.req(self.home_port, 'GET', path)
            if status == 200:
                self.assertEqual(json.loads(data)['code'], 'M01')
                self.assertNotIn(b'Gizli', data)
        self.assertNotIn(b'Gizli', self.req(self.home_port, 'GET', '/gw/qdata')[1])
        self.assertEqual(self.req(self.home_port, 'GET', '/gw/qindex')[0], 404)
        self.assertEqual(self.req(self.main_port, 'GET', '/gw/qdata')[0], 404)

    def test_html_has_no_token(self):
        for port, path in ((self.home_port, '/gw/q'), (self.main_port, '/gw/qindex')):
            status, data, hdrs = self.req(port, 'GET', path)
            self.assertEqual(status, 200)
            self.assertNotIn(TOKEN.encode(), data)
            self.assertNotIn(b'token', data.lower())
            self.assertNotIn(b'http://', data.replace(b'http://localhost:', b''))
            self.assertNotIn(b'https://', data)
            self.assertIn(b'text/html', hdrs['Content-Type'].encode())


if __name__ == '__main__':
    unittest.main()
