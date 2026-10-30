#!/usr/bin/env node
/* global process, console, fetch */
/**
 * CV2-05v-2 before/after snapshot of the public catalogue endpoints against a RUNNING api on a scratch database.
 *   node public-snapshot.mjs <base-url> <out.json> [--strip-family] [--drop-others]
 * It requests a fixed list of URLs (list pages, sorts, filters, search, categories, home, vendor page, map, batch, details),
 * stores the response bodies, and with `--strip-family` removes the additive family keys (`family`, `familyId`, `familyAxis`,
 * `familyMemberCount`) after checking they are null/0, so the "before" file (old code) and the "after" file (new code, zero
 * memberships) can be compared byte for byte. Run against a database with no `product_families` rows only.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const [base, out, ...flags] = process.argv.slice(2);
const strip = flags.includes('--strip-family');
// The old `otherFromVendor` orders by place_count alone, so equal counts come back in an unspecified order (the new code adds `id` as the
// tie-break). `--drop-others` leaves that one list out of the comparison; everything else must be identical.
const dropOthers = flags.includes('--drop-others');
const api = (path) => `${base}/api/v1${path}`;
const get = async (path) => {
  const res = await fetch(api(path));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const FAMILY_KEYS = new Set(['family', 'familyId', 'familyAxis', 'familyMemberCount']);
const problems = [];
const clean = (node, path = '$') => {
  if (Array.isArray(node)) return node.map((x, i) => clean(x, `${path}[${i}]`));
  if (node && typeof node === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(node)) {
      if (dropOthers && k === 'otherFromVendor') continue;
      if (strip && FAMILY_KEYS.has(k)) {
        if (!(v === null || v === 0)) problems.push(`${path}.${k} = ${JSON.stringify(v)} (expected null/0)`);
        continue;
      }
      o[k] = clean(v, `${path}.${k}`);
    }
    return o;
  }
  return node;
};

const lists = [
  '/products', '/products?page=2', '/products?page=3', '/products?page=40', '/products?pageSize=60&page=2',
  '/products?sort=newest', '/products?sort=newest&page=2', '/products?sort=price_asc', '/products?sort=price_asc&page=3',
  '/products?sort=price_desc', '/products?sort=price_desc&page=2',
  '/products?q=koltuk', '/products?q=koltuk&page=2', '/products?q=koltuk&sort=newest', '/products?q=gri%20sehpa', '/products?q=ahsap&sort=price_asc',
  '/products?category=koltuk', '/products?category=oturma-grubu', '/products?category=oturma-grubu&sort=newest&page=2', '/products?category=sandalye,sehpa',
  '/products?colour=gri', '/products?colour=gri,mavi&material=ahsap', '/products?style=modern&sort=newest', '/products?priceMin=1000&priceMax=5000',
  '/products?priceMin=1000&priceMax=5000&sort=price_desc', '/products?has3d=true', '/products?has3d=true&page=2', '/products?vendor=lal-ev', '/products?vendor=mera-form&page=2',
  '/products?city=%C4%B0stanbul', '/products?kind=OBJECT', '/products?mountable=true', '/products?anchorType=WALL', '/products?roomType=LIVING', '/products?roomType=BEDROOM&sort=newest',
  '/products?allowsAnchor=WALL',
];
const results = {};
for (const path of lists) results[path] = await get(path);
results['/categories'] = await get('/categories');
results['/home'] = await get('/home');
results['/vendors/lal-ev'] = await get('/vendors/lal-ev');
results['/vendors/mera-form'] = await get('/vendors/mera-form');
results['/map/locations'] = await get('/map/locations');
results['/map/locations?category=koltuk'] = await get('/map/locations?category=koltuk');
const first = results['/products'].body.items;
const ids = first.slice(0, 20).map((c) => c.id).join(',');
// `GET /products/batch` has no ORDER BY (heap order), so the comparison sorts it by id.
results['/products/batch'] = await get(`/products/batch?ids=${ids}`);
results['/products/batch'].body.sort((a, b) => (a.id < b.id ? -1 : 1));
for (const card of first.slice(0, 12)) results[`/products/${card.slug}`] = await get(`/products/${card.slug}`);

const body = JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, r]) => [k, { status: r.status, body: clean(r.body) }])), null, 1);
writeFileSync(out, body + '\n');
const bad = Object.entries(results).filter(([, r]) => r.status !== 200).map(([k, r]) => `${k} -> ${r.status}`);
console.log(JSON.stringify({ out, requests: Object.keys(results).length, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), nonOk: bad, familyKeyProblems: problems.slice(0, 10) }, null, 1));
