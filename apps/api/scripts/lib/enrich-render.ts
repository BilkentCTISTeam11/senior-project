import { aiCostMicroUsd } from '../../src/ai/ai-pricing';
import type { AiOperationUsage } from '../../src/ai/ai.types';
import type { EnrichService, EnrichProduct } from '../../src/ai/enrich/enrich.service';
export interface DryRunRecord {
  input: EnrichProduct; inputHash: string; operationId: string;
  skipped?: boolean; skipReason?: string; pending?: boolean;
  result?: Awaited<ReturnType<EnrichService['enrichOne']>>; ledger: AiOperationUsage; latencyMs: number; error?: string;
}
export interface DryRunMetadata { runId: string; seed: string; withImage: boolean; model: string; capMicroUsd: bigint; stopped?: string; promptVersion?: string }
export const json = (value: unknown) => JSON.stringify(value, (_key, v) => typeof v === 'bigint' ? v.toString() : v, 2);
const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? 0;
export function renderEnrichSummary(meta: DryRunMetadata, records: DryRunRecord[]): string {
  const attempted = records.filter((r) => !r.skipped);
  const ledgers = attempted.map((r) => r.ledger);
  const usd = ledgers.map((l) => Number(l.costMicroUsd) / 1_000_000);
  const tokens = ledgers.map((l) => l.inputTokens + l.outputTokens + l.cacheReadTokens + l.cacheWriteTokens);
  const cold = ledgers.map((l) => Number(aiCostMicroUsd(meta.model, { inputTokens: l.inputTokens, outputTokens: l.outputTokens, cacheReadTokens: 0, cacheWriteTokens: l.cacheWriteTokens + l.cacheReadTokens })) / 1_000_000);
  const promptTokens = ledgers.reduce((s, l) => s + l.inputTokens + l.cacheReadTokens + l.cacheWriteTokens, 0);
  const cacheRead = ledgers.reduce((s, l) => s + l.cacheReadTokens, 0);
  const offered = records.reduce((s, r) => s + (r.result?.data.offeredValues ?? 0), 0);
  const dropped = records.reduce((s, r) => s + (r.result?.data.dropped.total ?? 0), 0);
  const truncations = ledgers.flatMap((l) => l.rows).filter((r) => r.outcome === 'truncated').length;
  const accountingComplete = ledgers.every((l) => l.calls > 0 && l.rows.every((r) => r.costMicroUsd !== null && r.inputTokens !== null && r.outputTokens !== null && r.cacheReadTokens !== null && r.cacheWriteTokens !== null));
  const projection = attempted.length && accountingComplete ? `${(average(cold) * 4518).toFixed(4)} USD normal; ${(average(cold) * 4518 * 0.5).toFixed(4)} USD Batch API (assumes 50% discount; no Batch API calls made)` : 'unavailable (no attempted products or incomplete accounting)';
  return [`# Enrichment dry run: ${meta.runId}`, '```json', json(meta), '```',
    'Cost and format check only. This sample gives a rough quality read, not a verdict. Failed and truncated billed calls are included.',
    `Products attempted: ${attempted.length}; skipped: ${records.length - attempted.length}; calls: ${ledgers.reduce((s, l) => s + l.calls, 0)}.`,
    `Tokens per product: mean ${average(tokens).toFixed(1)}, p95 ${p95(tokens)}. USD per product: mean ${average(usd).toFixed(6)}, p95 ${p95(usd).toFixed(6)}.`,
    `Total USD: ${usd.reduce((a, b) => a + b, 0).toFixed(6)}. Cache-hit share (read tokens / all prompt tokens): ${promptTokens ? (cacheRead / promptTokens).toFixed(4) : 'unavailable'}.`,
    `Cold cost projection for 4,518 rows: ${projection}. All observed cache-read tokens are repriced as cold cache writes. Estimates retain measured output tokens, including truncations; invalid/unknown usage makes this projection incomplete.`,
    `Dropped vocabulary values: ${dropped}/${offered}; drop rate ${offered ? (dropped / offered).toFixed(4) : 'unavailable'}. Truncation count: ${truncations}.`,
    '## Per product', '| Product ID | Input tokens | Output tokens | Cache read | Cache write | USD | Latency ms | Outcome |', '|---|---:|---:|---:|---:|---:|---:|---|',
    records.map((r) => `| ${r.input.id.replace(/[|\r\n]/g, ' ')} | ${r.ledger.inputTokens} | ${r.ledger.outputTokens} | ${r.ledger.cacheReadTokens} | ${r.ledger.cacheWriteTokens} | ${(Number(r.ledger.costMicroUsd) / 1_000_000).toFixed(6)} | ${r.latencyMs.toFixed(0)} | ${r.skipped ? r.skipReason : r.error ?? 'success'} |`).join('\n'),
    '## Category suspects', ...records.filter((r) => r.result?.data.output.categorySuspect).map((r) => `- ${r.input.id}: ${escape(json(r.result!.data.output.categorySuspect)).replace(/[\r\n]/g, ' ')}`),
  ].join('\n\n').replace('|---|---:|---:|---:|---:|---:|---:|---|\n\n', '|---|---:|---:|---:|---:|---:|---:|---|\n').replace('| Outcome |\n\n', '| Outcome |\n') + '\n';
}
export function renderEnrichReview(meta: DryRunMetadata, records: DryRunRecord[]): string {
  const cards = records.map((r) => `<article data-product="${escape(r.input.id)}"><h2>${escape(r.input.name)}</h2>${r.input.mainImage && /^https?:\/\//i.test(r.input.mainImage.url) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${escape(r.input.mainImage.url)}" alt="">` : ''}<h3>Original data</h3><pre>${escape(json(r.input))}</pre>${r.skipped ? `<p>Skipped: ${escape(r.skipReason)}</p>` : r.error ? `<p>${escape(r.error)}</p>` : ''}${r.result ? Object.entries(r.result.data.output).map(([field, value]) => `<fieldset data-field="${escape(field)}"><legend>${escape(field)}</legend><pre>${escape(json(value))}</pre>${['wrong', 'partly correct', 'correct'].map((label, grade) => `<button type="button" data-grade="${grade}" aria-pressed="false">${escape(label)}</button>`).join(' ')}</fieldset>`).join('') : ''}</article>`).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http: https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'"><title>Enrichment review ${escape(meta.runId)}</title><style>body{font:16px system-ui;max-width:960px;margin:auto;padding:24px;background:#f6f4ef}article{background:white;padding:24px;margin:24px 0}img{max-width:100%;height:200px;object-fit:contain}pre{white-space:pre-wrap;overflow-wrap:anywhere}button{padding:10px}button[aria-pressed=true]{background:#164e39;color:white}</style><h1>Enrichment review: ${escape(meta.runId)}</h1><p>Cost and format check; rough quality read only. Rate each proposed field.</p><button id="export">Export ratings</button><p id="status" role="status"></p>${cards}<script>
const runId=${JSON.stringify(meta.runId).replace(/</g, '\\u003c')};const key='enrich-review:'+runId;let state={};
try{const saved=JSON.parse(localStorage.getItem(key)||'{}');if(saved&&typeof saved==='object'&&!Array.isArray(saved))state=saved}catch{document.getElementById('status').textContent='Local storage unavailable; export before closing.'}
function refresh(){document.querySelectorAll('article').forEach(card=>card.querySelectorAll('fieldset').forEach(field=>field.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(state[card.dataset.product]?.[field.dataset.field]===Number(button.dataset.grade))))))}
document.querySelectorAll('fieldset button').forEach(button=>button.addEventListener('click',()=>{const product=button.closest('article').dataset.product;const field=button.closest('fieldset').dataset.field;state[product]??={};state[product][field]=Number(button.dataset.grade);try{localStorage.setItem(key,JSON.stringify(state))}catch{document.getElementById('status').textContent='Local storage unavailable; export before closing.'}refresh()}));refresh();
document.getElementById('export').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({runId,ratings:state},null,2)],{type:'application/json'}));const link=document.createElement('a');link.href=url;link.download='enrich-ratings.'+runId+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)});
</script></html>`;
}
