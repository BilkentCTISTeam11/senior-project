#!/usr/bin/env node
/**
 * Generates an ISO/IEC/IEEE 29148-style SRS draft for this repo with the Claude API.
 * Zero dependencies (Node 22 fetch). Evidence = repo files only; the model must mark inferences.
 *
 *   export ANTHROPIC_API_KEY=sk-ant-...        # key of the Console org that holds the credits
 *   node tools/srs-gen/generate-srs.mjs --dry-run          # builds context, prints size, calls nothing
 *   node tools/srs-gen/generate-srs.mjs                    # real run, sections saved as they finish
 *   node tools/srs-gen/generate-srs.mjs --lang tr --draft path/to/old-SRS.md
 *
 * Flags: --model <id> (default claude-opus-5-5)  --lang en|tr  --out <dir>  --draft <file>
 *        --only <section-key>  --force (redo existing)  --dry-run  --max-tokens <n>
 * Never prints or stores the API key. Output dir defaults to docs/srs/ (review before committing).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };

const MODEL = opt('model', 'claude-opus-5-5');
const LANG = opt('lang', 'en') === 'tr' ? 'Turkish' : 'English';
const OUT = resolve(ROOT, opt('out', 'docs/srs'));
const MAX_TOKENS = Number(opt('max-tokens', '12000'));
const DRY = flag('dry-run');

// ---------- evidence gathering (read-only, whitelisted paths, no env/secret files) ----------
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.expo', 'coverage', '__fixtures__', 'screenshots']);
const SRC_EXT = /\.(ts|tsx|md|prisma)$/;
const read = (p, max = Infinity) => { try { return readFileSync(join(ROOT, p), 'utf8').slice(0, max); } catch { return ''; } };
function walk(dir, out = []) {
  let entries; try { entries = readdirSync(join(ROOT, dir)); } catch { return out; }
  for (const e of entries) {
    if (SKIP_DIRS.has(e) || e.startsWith('.env')) continue;
    const rel = join(dir, e), st = statSync(join(ROOT, rel));
    if (st.isDirectory()) walk(rel, out); else if (SRC_EXT.test(e)) out.push(rel);
  }
  return out;
}

function requirementIndex() {
  const idRe = /\b((?:FR|NFR|CON|OI|UC)-(?:[A-Z]+-)?\d+)\b/g;
  const idx = new Map();
  for (const f of [...walk('apps'), ...walk('packages'), ...walk('docs'), 'README.md']) {
    if (/\.(test|spec)\./.test(f)) continue;
    const lines = read(f).split('\n');
    lines.forEach((line, i) => {
      for (const m of line.matchAll(idRe)) {
        const e = idx.get(m[1]) ?? { files: new Set(), notes: [] };
        e.files.add(f);
        if (e.notes.length < 2 && line.trim().length > 12) e.notes.push(`${f}:${i + 1}: ${line.trim().slice(0, 170)}`);
        idx.set(m[1], e);
      }
    });
  }
  return idx;
}

function apiRoutes() {
  const rows = [];
  for (const f of walk('apps/api/src').filter((x) => x.endsWith('.controller.ts'))) {
    const src = read(f);
    const base = /@Controller\(\s*['"`]([^'"`]*)['"`]/.exec(src)?.[1] ?? '';
    for (const m of src.matchAll(/@(Get|Post|Put|Patch|Delete)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g)) {
      rows.push(`${m[1].toUpperCase()} /${[base, m[2]].filter(Boolean).join('/')}   (${f})`);
    }
  }
  return rows.join('\n');
}

function listing(dir, depth = 3) {
  return walk(dir).filter((f) => relative(dir, f).split('/').length <= depth && !/\.(test|spec)\./.test(f)).join('\n');
}

function buildEvidence() {
  const idx = requirementIndex();
  const idLines = [...idx.entries()].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([id, e]) => `${id} | files: ${[...e.files].slice(0, 3).join(', ')}\n    ${e.notes.join('\n    ')}`).join('\n');
  const parts = [
    ['README.md', read('README.md')],
    ['Prisma schema (data model)', read('apps/api/prisma/schema.prisma', 90000)],
    ['REST API routes (derived from controllers)', apiRoutes()],
    ['Web routes (apps/web/src/router.tsx)', read('apps/web/src/router.tsx', 14000)],
    ['Mobile app screens (apps/mobile/src/app)', listing('apps/mobile/src/app', 4)],
    ['Scene schema package listing', listing('packages/scene-schema/src', 2)],
    ['Vendor portal doc', read('docs/vendor-portal/README.md', 24000)],
    ['Admin panel doc', read('docs/admin-panel/README.md', 27000)],
    ['Deployment (ai-server demo)', read('docs/ops/deploy-ai-server.md', 12000)],
    ['ADR 0001 mobile editor', read('docs/adr/0001-mobile-editor.md')],
    ['Market and revenue strategy', read('docs/strategy/01-market-and-revenue-strategy.md', 17000)],
    ['Requirement IDs found in code/docs (ID | files | first mentions) — THESE ARE THE ORIGINAL SRS IDs', idLines],
  ];
  const draft = opt('draft');
  if (draft) parts.unshift(['EXISTING SRS DRAFT (authoritative: keep its IDs/wording, update only what evidence contradicts)', readFileSync(resolve(draft), 'utf8')]);
  const text = parts.map(([t, b]) => `\n\n===== ${t} =====\n${b}`).join('');
  return { text, idx };
}

// ---------- sections ----------
const GROUPS = [
  ['3-2-1-accounts', 'ACC', 'FR-ACC (accounts, auth, roles, tenancy)'],
  ['3-2-2-vendor', 'VND|SUB', 'FR-VND, FR-SUB (vendor portal, plans, quotas)'],
  ['3-2-3-catalog', 'CAT|MAP|FAV|REV|REC', 'FR-CAT, FR-MAP, FR-FAV, FR-REV, FR-REC (catalog, search, map, favourites, reviews)'],
  ['3-2-4-assets', 'AST|SCAN|CAP', 'FR-AST, FR-SCAN, FR-CAP (3D asset pipeline, capture)'],
  ['3-2-5-design', 'ROOM|DSN', 'FR-ROOM, FR-DSN (rooms, 3D editor, placement)'],
  ['3-2-6-other', 'MSG|ADM|AIX|MOB', 'FR-MSG, FR-ADM, FR-AIX, FR-MOB (messaging, admin, AI, mobile)'],
];
const idsFor = (idx, re, kind) => [...idx.keys()].filter((k) => new RegExp(`^${kind}-(${re})-`).test(k)).sort();

function sections(idx) {
  const nfr = [...idx.keys()].filter((k) => k.startsWith('NFR-')).sort();
  const con = [...idx.keys()].filter((k) => k.startsWith('CON-') || k.startsWith('OI-')).sort();
  const s = [
    ['1-introduction', 'Section 1 Introduction: 1.1 Purpose, 1.2 Scope (incl. 1.2.3 what the product is NOT: no cart/checkout), 1.3 Definitions/acronyms, 1.4 References, 1.5 Overview. Keep subsection 1.2.3 numbering because other docs cite it.'],
    ['2-overall', 'Section 2 Overall Description: product perspective (system context + component overview), product functions summary, user classes (guest, customer, vendor, admin) and characteristics, operating environment, design/implementation constraints, assumptions and dependencies, and the increment plan (First vs Second Increment, SRS §10.1 style).'],
    ['3-1-interfaces', 'Section 3.1 External interface requirements: user interfaces (web, mobile, vendor portal, admin), hardware interfaces (LiDAR/camera), software interfaces (REST/OpenAPI, Postgres/PostGIS, Redis/Valkey, S3 storage, mail, Blender), communications interfaces.'],
    ...GROUPS.map(([k, re, label]) => [k, `Section 3.2.x Functional requirements for: ${label}. Cover EVERY one of these original IDs (do not drop any): ${idsFor(idx, re, 'FR').join(', ') || '(none found; derive from evidence and use new IDs)'}.`]),
    ['3-3-nfr', `Section 3.3 Non-functional requirements (performance, security, usability, localisation, legal, reliability, maintainability). Cover EVERY one of these original IDs: ${nfr.join(', ')}. Give measurable thresholds only if the evidence states them; otherwise mark [TBD – confirm].`],
    ['3-4-constraints', `Section 3.4 Constraints and open items. Cover EVERY one of: ${con.join(', ')}.`],
    ['4-traceability', 'Section 4 Verification and traceability: a table mapping each requirement ID to (a) implementing module/path, (b) verification method (test/inspection/demo), (c) status: Implemented / Partial / Planned. Base status on README increment table and the evidence; mark unknowns [TBD – confirm]. Group by prefix to keep it readable.'],
  ];
  const only = opt('only');
  return only ? s.filter(([k]) => k === only) : s;
}

const SYSTEM = `You are a senior requirements engineer writing a Software Requirements Specification (SRS) for the "Keyif" project (CTIS 411/456, Team 11) following ISO/IEC/IEEE 29148.
Rules:
- Write in ${LANG}. Requirement statements use "shall" and are atomic, testable and uniquely identified.
- Evidence is the repository material provided. Do not invent features, numbers, vendors, or legal claims that the evidence does not support.
- Preserve every original requirement ID exactly (FR-xxx-nn, NFR-xxx-nn, CON-nn, OI-nn). New requirements you must add get IDs prefixed "NEW-" so the team can review them.
- Tag uncertain content inline: [Inferred] = derived from code, [Planned] = described but not implemented, [TBD – confirm] = needs a human decision.
- Original requirement wording is NOT available; you only see where IDs are mentioned. Reconstruct each requirement from those mentions and the surrounding code, and tag it [Inferred] unless a draft SRS was supplied.
- Output only Markdown for the requested section: no preamble, no closing remarks.`;

// ---------- API ----------
const API_KEY = process.env.ANTHROPIC_API_KEY;
async function callClaude(evidence, task, prior) {
  const body = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    system: [{ type: 'text', text: SYSTEM }],
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `REPOSITORY EVIDENCE:\n${evidence}`, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `Sections already written (headings only, avoid duplicating them):\n${prior || '(none)'}\n\nWrite now: ${task}` },
      ],
    }],
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const txt = await res.text();
    if ([429, 500, 502, 503, 529].includes(res.status)) { await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt)); continue; }
    throw new Error(`API ${res.status}: ${txt.slice(0, 500)}`); // body never contains the key
  }
  throw new Error('API retries exhausted');
}

// ---------- main ----------
const { text: evidence, idx } = buildEvidence();
const plan = sections(idx);
console.log(`Evidence: ${(evidence.length / 1024).toFixed(0)} KB (~${Math.round(evidence.length / 3.5 / 1000)}k tokens), ${idx.size} requirement IDs, ${plan.length} sections, model ${MODEL}`);
if (DRY) {
  console.log(plan.map(([k, t]) => `- ${k}: ${t.slice(0, 110)}…`).join('\n'));
  console.log('\nDry run: no API call made. Evidence is cached after call 1, so the input is billed in full once and cheaply after.');
  process.exit(0);
}
if (!API_KEY) { console.error('Set ANTHROPIC_API_KEY (key from the Console org that holds the credits).'); process.exit(1); }

mkdirSync(OUT, { recursive: true });
const tot = { in: 0, out: 0, cacheW: 0, cacheR: 0 };
let prior = '';
for (const [key, task] of plan) {
  const file = join(OUT, `${key}.md`);
  if (existsSync(file) && !flag('force')) { console.log(`skip ${key} (exists)`); prior += `\n${key}: done`; continue; }
  process.stdout.write(`writing ${key} … `);
  const r = await callClaude(evidence, task, prior);
  const md = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  writeFileSync(file, md + '\n');
  const u = r.usage ?? {};
  tot.in += u.input_tokens ?? 0; tot.out += u.output_tokens ?? 0;
  tot.cacheW += u.cache_creation_input_tokens ?? 0; tot.cacheR += u.cache_read_input_tokens ?? 0;
  console.log(`ok (stop=${r.stop_reason}, out=${u.output_tokens})`);
  prior += `\n${key}: ${[...md.matchAll(/^#{1,4} .+$/gm)].map((m) => m[0]).slice(0, 12).join(' | ')}`;
}
const all = plan.map(([k]) => join(OUT, `${k}.md`)).filter(existsSync).map((f) => readFileSync(f, 'utf8')).join('\n\n');
writeFileSync(join(OUT, 'SRS.generated.md'), `# Software Requirements Specification — Keyif\n\n> Machine-drafted from repository evidence. Review every [Inferred], [Planned], [TBD – confirm] and NEW- item before submitting.\n\n${all}`);
console.log(`\nDone → ${relative(ROOT, join(OUT, 'SRS.generated.md'))}\nTokens: input ${tot.in}, cache-write ${tot.cacheW}, cache-read ${tot.cacheR}, output ${tot.out}`);
