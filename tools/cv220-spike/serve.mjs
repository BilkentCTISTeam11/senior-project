// Static server for the S0 spike. Usage: node serve.mjs [port]  (default 5480). THREE_DIR overrides the three package path.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { createRequire } from 'node:module';
const here = path.dirname(fileURLToPath(import.meta.url)); const port = +(process.argv[2] || 5480);
let threeDir = process.env.THREE_DIR;
if (!threeDir) { try { threeDir = path.resolve(path.dirname(createRequire(import.meta.url).resolve('three/package.json'))); } catch { threeDir = '/Users/ulasctmac/projects/keyif-catalog-v2/node_modules/.pnpm/three@0.186.0/node_modules/three'; } }
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json' };
http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname); const base = u.startsWith('/three/') ? threeDir : here; const rel = u.startsWith('/three/') ? u.slice(7) : u.slice(1) || 'index.html';
  const f = path.resolve(base, rel); if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); fs.createReadStream(f).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`cv220 spike on http://127.0.0.1:${port} (three: ${threeDir})`));
