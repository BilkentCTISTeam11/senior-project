// The match uses only category and fixture dimensions. It never reads pair roles, ratings, or the answer key.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error('Usage: catalogue-proxies.mjs <frozen scene-data.json> <new output dir>');
const db = new URL(process.env.DATABASE_URL ?? '');
if (!['localhost', '127.0.0.1'].includes(db.hostname) || db.pathname !== '/keyif_ai_rules') throw new Error('Expected local keyif_ai_rules');
db.search = '';
const origin = new URL(process.env.ASSET_PUBLIC_URL ?? '').origin;
mkdirSync(output, { recursive: true });
if (realpathSync(output) === dirname(realpathSync(source)) || resolve(output) === '/tmp/renoda-s4-5/visual-eval') {
  throw new Error('Refusing to replace the original study data');
}
const sql = `select coalesce(json_agg(row_to_json(matches)), '[]') from (
  select p.id, c.slug, p.width, p.height, p.depth, coalesce(a.mobile_glb_url, a.glb_url) as url
  from products p join categories c on p.category_id=c.id
  join lateral (select mobile_glb_url, glb_url from assets_3d where product_id=p.id and status='VALIDATED'
    and glb_url is not null order by version desc, id limit 1) a on true
  where p.status='ACTIVE' and p.anchor_type='FLOOR' and p.deleted_at is null
) matches;`;
const result = spawnSync('psql', [db.toString(), '-X', '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', maxBuffer: 24_000_000 });
if (result.status !== 0) throw new Error(`Catalogue lookup failed: ${result.stderr.trim().split('\n')[0]}`);
const catalogue = JSON.parse(result.stdout).filter(({ url }) => {
  try {
    const value = new URL(url);
    return value.origin === origin && !value.username && !value.password && !value.search && !value.hash
      && /^\/products\/[\w-]+\/assets\/[\w.-]+\.glb$/i.test(value.pathname);
  } catch { return false; }
});
const data = readFileSync(source);
const scenes = JSON.parse(data);
const mapping = new Map();
for (const { products } of Object.values(scenes)) {
  for (const item of products) {
    if (!mapping.has(item.productId)) {
      const distance = (a) => Math.abs(a.width - item.width) + Math.abs(a.depth - item.depth) + Math.abs(a.height - item.height);
      const match = catalogue.filter((a) => a.slug === item.category).sort((a, b) => distance(a) - distance(b) || a.id.localeCompare(b.id))[0];
      mapping.set(item.productId, { fixture: { ...item }, catalogue: match ?? null });
    }
    const match = mapping.get(item.productId).catalogue;
    if (match) item.modelUrl = match.url;
  }
}
writeFileSync(join(output, 'scene-data.json'), JSON.stringify(scenes));
writeFileSync(join(output, 'catalogue-mapping.json'), JSON.stringify({
  rendering: 'S5.1 catalogue proxies v2', frozenSceneDataSha256: createHash('sha256').update(data).digest('hex'),
  selection: 'exact category, nearest catalogue dimensions by L1 distance, ID tie-break. Fixture dimensions determine rendered bounds.',
  items: [...mapping.values()],
}, null, 2));
