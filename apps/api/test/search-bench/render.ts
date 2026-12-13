import { dedupeFamilies, familyKey, summarize, type BenchProduct, type BenchQuery, type Fingerprint, type Judgments, type QueryMetrics, type RunResult } from './metrics';
export interface RunMetadata {
  runId: string; gitSha: string; gitDirty: boolean; queriesSha256: string; judgmentsSha256: string; dbName: string; catalogueFingerprint: Fingerprint;
  RECESS_ENABLED: boolean; MODULAR_ENABLED: boolean; arms: string[]; timestamp: string;
}
const html = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const md = (value: unknown) => String(value ?? '').replace(/[|\r\n]/g, ' ');
const number = (n: number | null) => n === null ? 'unjudged' : n.toFixed(3);
export function renderReport(meta: RunMetadata, rows: QueryMetrics[], results: RunResult[], queries: BenchQuery[], products: BenchProduct[]): string {
  const summary = (name: string, selected: QueryMetrics[]) => {
    const s = summarize(selected);
    return `| ${md(name)} | ${s.queries} | ${number(s.pAt5)} (n=${s.pAt5N}) | ${number(s.ndcgAt10)} (n=${s.ndcgAt10N}) | ${s.unjudgedAt5} | ${s.unjudgedAt10} | ${s.zeroResult} | ${s.zeroResultCorrect} | ${s.filterViolations} | ${number(s.categoryDrift)} (n=${s.categoryDriftN}) | ${number(s.latencyP50Ms)} / ${number(s.latencyP95Ms)} | ${s.errors} |`;
  };
  const header = '| Group | Queries | p@5 | nDCG@10 | unjudged@5 | unjudged@10 | Zero | Empty expectation matches | Violations | Drift | p50 / p95 ms | Errors |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|';
  const sharedIds = new Set(queries.filter((q) => meta.arms.every((arm) => rows.some((r) => r.queryId === q.id && r.arm === arm))).map((q) => q.id));
  const shared = rows.filter((r) => sharedIds.has(r.queryId) && meta.arms.includes(r.arm));
  const comparable = sharedIds.size > 0 && shared.every((r) => !r.error && r.unjudgedAt10 === 0);
  const lines = [`# Search bench: ${meta.runId}`, '```json', JSON.stringify(meta, null, 2), '```',
    comparable ? 'Arms may be compared over the shared subset only: unjudged@10 is 0 for every arm on that subset.' : 'Arms must NOT be compared: the shared subset is empty, has errors, or has incomplete judgments (unjudged@10 must be 0 for every compared arm).',
    'p@5 uses judged families among the first five; unjudged families are excluded from its denominator. nDCG retains rank discounts and is provisional until judged. No judged families means unjudged; nDCG is unjudged when ideal DCG is 0. expectEmpty queries are excluded from p@5/nDCG means and retained in zero-result metrics. Each mean shows its contributing query count n. Aggregates are macro averages; skipped rewrite queries are excluded. Compare only shared query subsets when rewrite coverage differs.',
    'Category-only ordering uses place_count/view_count, so reruns can drift when local browsing changes them.',
    '## Overall', [header, ...meta.arms.map((arm) => summary(arm, rows.filter((r) => r.arm === arm)))].join('\n'),
    '## Shared subset', `Queries run by every compared arm: ${sharedIds.size}. ${comparable ? 'Comparison permitted.' : 'Comparison blocked; scores below are provisional.'} Query IDs: ${[...sharedIds].map(md).join(', ') || '(none)'}.`,
    [header, ...meta.arms.map((arm) => summary(arm, shared.filter((r) => r.arm === arm)))].join('\n'),
    '## Per class', [header, ...meta.arms.flatMap((arm) => [...new Set(queries.map((q) => q.class))].map((group) => summary(`${arm} / ${group}`, rows.filter((r) => r.arm === arm && r.class === group))))].join('\n'),
    '## Errors', ...rows.filter((r) => r.error).map((r) => `- ${md(r.queryId)} / ${md(r.arm)}: ${md(r.error)}`),
    '## Filter violations', ...rows.flatMap((r) => r.filterViolations.map((v) => `- ${md(r.queryId)} / ${md(r.arm)} / ${md(v.productId)}: ${v.filter}`)),
    '## Skipped', ...results.filter((r) => r.skipped).map((r) => `- ${md(r.queryId)} / ${md(r.arm)}: no rewrite`),
    '## 10 worst queries by nDCG (provisional if unjudged)'];
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const row of [...rows].filter((r) => !r.error && r.ndcgAt10 !== null).sort((a, b) => a.ndcgAt10! - b.ndcgAt10!).slice(0, 10)) {
    const result = results.find((r) => r.queryId === row.queryId && r.arm === row.arm)!;
    lines.push(`- ${md(row.queryId)} / ${md(row.arm)}: ${number(row.ndcgAt10)} — ${result.ids.slice(0, 3).map((id) => md(byId.get(id)?.name ?? id)).join(', ')}`);
  }
  return lines.join('\n\n') + '\n';
}
export function renderRateSheet(meta: RunMetadata, queries: BenchQuery[], results: RunResult[], products: BenchProduct[], judgments: Judgments): string {
  const byId = new Map(products.map((p) => [p.id, p]));
  const sections = queries.map((q) => {
    const pooled = dedupeFamilies(results.filter((r) => r.queryId === q.id && !r.error && !r.skipped).flatMap((r) => r.ids.slice(0, 10).map((id) => byId.get(id)!))).filter((p) => judgments[q.id]?.[familyKey(p)] === undefined);
    return `<section><h2>${html(q.id)}: ${html(q.text)}</h2><p class="section-count" role="status"></p><p>${html(q.notes)}</p><pre>${html(JSON.stringify(q.input, null, 2))}</pre><div class="cards">${pooled.map((p) => `<article tabindex="0" data-query="${html(q.id)}" data-family="${html(familyKey(p))}">${p.thumbnail && /^https?:\/\//i.test(p.thumbnail) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${html(p.thumbnail)}" alt="">` : ''}<h3>${html(p.name)}</h3><p>${html(p.category.name)} (${html(p.category.slug)})</p><p>${html(p.price)} ${html(p.currency)}</p><p>${[p.width, p.depth, p.height].map((d) => (d * 100).toFixed(1)).join(' × ')} cm</p><p>${html([...p.colours, ...p.styleTags].join(', '))}</p><div>${[0, 1, 2].map((g) => `<button type="button" data-grade="${g}" aria-pressed="false">${g}: ${['wrong', 'acceptable', 'good'][g]}</button>`).join(' ')}</div></article>`).join('')}</div>${pooled.length ? '' : '<p>No unjudged families.</p>'}</section>`;
  });
  const encoded = JSON.stringify(meta).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http: https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'"><title>Search ratings ${html(meta.runId)}</title><style>body{font:16px system-ui;max-width:1200px;margin:2rem auto;padding:1rem;background:#f6f4ef;color:#252525}.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}article:focus{outline:3px solid #164e39;outline-offset:3px}article[hidden]{display:none}article{background:white;padding:16px;border:1px solid #ccc;border-radius:8px}img{width:100%;height:180px;object-fit:contain}button{padding:10px;cursor:pointer}button[aria-pressed=true]{background:#164e39;color:white}pre{white-space:pre-wrap}section{margin:3rem 0}</style><h1>Search ratings: ${html(meta.runId)}</h1><p>Rate families: 0 wrong, 1 acceptable, 2 good. Only unjudged pooled families are shown.</p><p>Focus a card and press 0, 1 or 2 to rate and advance.</p><p id="progress" role="status"></p><label><input id="hide-rated" type="checkbox"> Hide rated</label> <button id="next-unrated">Jump to next unrated</button> <button id="export">Export judgments</button><p id="status" role="status"></p>${sections.join('')}<script>
const meta=${encoded}; const key='search-bench:'+meta.runId+':'+JSON.stringify(meta.catalogueFingerprint); let state={};
try{const saved=JSON.parse(localStorage.getItem(key)||'{}');state=saved&&typeof saved==='object'&&!Array.isArray(saved)?Object.fromEntries(Object.entries(saved).filter(([,grades])=>grades&&typeof grades==='object'&&!Array.isArray(grades)).map(([q,grades])=>[q,Object.fromEntries(Object.entries(grades).filter(([,grade])=>[0,1,2].includes(grade)))])):{} }catch{document.getElementById('status').textContent='Local storage unavailable; export before closing.'}
const cards=Array.from(document.querySelectorAll('article'));
const hideRated=document.getElementById('hide-rated');
const isRated=card=>[0,1,2].includes(state[card.dataset.query]?.[card.dataset.family]);
function refresh(){
  cards.forEach(card=>{const grade=state[card.dataset.query]?.[card.dataset.family];card.hidden=hideRated.checked&&isRated(card);card.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(grade===Number(button.dataset.grade))))});
  document.getElementById('progress').textContent='rated '+cards.filter(isRated).length+'/'+cards.length;
  document.querySelectorAll('section').forEach(section=>{const local=Array.from(section.querySelectorAll('article'));section.querySelector('.section-count').textContent='rated '+local.filter(isRated).length+'/'+local.length});
}
function nextUnrated(after){
  const start=cards.indexOf(after);
  for(let offset=1;offset<=cards.length;offset++){const card=cards[(start+offset)%cards.length];if(!isRated(card)){card.focus();card.scrollIntoView({block:'center'});return}}
  document.getElementById('next-unrated').focus();
}
function rate(card,grade){
  state[card.dataset.query]??={};state[card.dataset.query][card.dataset.family]=grade;
  try{localStorage.setItem(key,JSON.stringify(state))}catch{document.getElementById('status').textContent='Local storage unavailable; export before closing.'}
  refresh();nextUnrated(card);
}
document.querySelectorAll('article button').forEach(button=>button.addEventListener('click',()=>rate(button.closest('article'),Number(button.dataset.grade))));
document.addEventListener('keydown',event=>{if(event.altKey||event.ctrlKey||event.metaKey||event.repeat||!['0','1','2'].includes(event.key))return;const card=document.activeElement?.closest('article');if(!card)return;event.preventDefault();rate(card,Number(event.key))});
hideRated.addEventListener('change',refresh);
document.getElementById('next-unrated').addEventListener('click',()=>nextUnrated(document.activeElement?.closest('article')));
refresh();
document.getElementById('export').addEventListener('click',()=>{const provenance={};for(const [q,grades] of Object.entries(state)){provenance[q]={};for(const family of Object.keys(grades))provenance[q][family]={runId:meta.runId,catalogueFingerprint:meta.catalogueFingerprint}}const data={...state,_meta:provenance};const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='judgments.'+meta.runId+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});
</script></html>`;
}
