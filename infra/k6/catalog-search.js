/* global __ENV */
// NFR-PERF-01: catalog listing and search ≤ 1 s at p95 with 20 concurrent users.
// Run against a seeded stack:  k6 run -e BASE=http://localhost:3000 infra/k6/catalog-search.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:3000';

export const options = {
  scenarios: {
    browse: { executor: 'constant-vus', vus: 20, duration: '60s' },
  },
  thresholds: {
    http_req_duration: ['p(95)<1000'],
    http_req_failed: ['rate<0.01'],
  },
};

const queries = ['koltuk', 'kirmizi', 'avize', 'masa', 'lambader', 'ceviz', 'iskandinav', 'yatak'];

export default function () {
  const q = queries[Math.floor(Math.random() * queries.length)];
  const kind = Math.random();
  let res;
  if (kind < 0.4) res = http.get(`${BASE}/api/v1/products?q=${encodeURIComponent(q)}`);
  else if (kind < 0.7) res = http.get(`${BASE}/api/v1/products?category=mobilya&sort=price_asc&page=${1 + Math.floor(Math.random() * 2)}`);
  else if (kind < 0.85) res = http.get(`${BASE}/api/v1/products?has3d=true&priceMax=20000`);
  else res = http.get(`${BASE}/api/v1/categories`);
  check(res, { 'status 200': (r) => r.status === 200 });
  sleep(0.5 + Math.random());
}
