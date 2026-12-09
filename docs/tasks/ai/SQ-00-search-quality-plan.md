# SQ-00 — Chat catalogue search quality: plan

Branch `feat/ai-search-quality` (from `feat/ai-chat` 785ed152, the 2026-11-16 main merge). Orchestrator: Claude (pane %13);
implementation: Codex (pane %16, weekly quota low: small, bounded tasks, no full test suites); reviews and research: Sonnet
sub-agents. Nothing is pushed, merged or deployed without the owner's go.

## Why

Chat `search_products` (`apps/api/src/ai/chat/tools.ts`) is Postgres FTS (`searchVector @@ keyif_search_query`) plus a hand-written
Turkish->English word list (`search-expansion.ts`). The local catalogue `keyif_ai_chat` has 4,725 products, of which only 152 carry
style tags and 153 colour tags (2026-11-16). Vague or style requests ("sıcak tonlu okuma köşesi") cannot be found by words.

Existing assets to reuse (from main, M9-4 room-match): `product_image_vectors` (pgvector 768-d, HNSW, model `siglip2-base`, source
allowlist per licence decision), worker `room-match/vectors.ts` (`ImageEmbedder`, ONNX SigLIP 2 runtime, backfill CLI). The table is
empty everywhere today.

## Order (measure first, then improve)

| ID | Work | Who | Depends on | Cost / decision |
|---|---|---|---|---|
| SQ-01 | Offline search bench: query set, runner over the real `search_products` path, owner rating sheet, P@5 / nDCG@10 / zero-result / filter-violation metrics. Baseline run `fts-baseline`. | Spec: Claude. Queries: Sonnet. Harness: Codex. Rating: Utku | — | none (no LLM calls) |
| SQ-02 | Catalogue enrichment: Haiku batch fills closed-vocabulary colours/styles/materials + Turkish short name into a separate AI column (never over vendor data). Dry run on 50 products first. | Spec: Claude. Code: Codex | SQ-01 baseline | **owner: budget** (estimate after dry run) |
| SQ-03 | Hybrid search behind `AI_SEMANTIC_SEARCH` (default off): text embeddings in pgvector + FTS fused with RRF; price/size stay hard SQL filters. | Spike: Sonnet. Code: Codex | SQ-01 (to prove gain), SQ-02 helps | **owner: embedding runtime** (local ONNX vs paid API) |
| SQ-04 | `visual_search` on SigLIP 2 image vectors (reuse room-match embedder and table) instead of photo -> words -> FTS. | Code: Codex | vectors backfilled (room-match), SQ-01 image queries | licence allowlist already decided per source |
| SQ-05 | Co-occurrence signal from saved designs as a small ranking boost in selection. | later | data volume | — |
| SQ-06 | Event log (card shown / applied / undone / product click) as aggregate metrics. | later | — | **owner: KVKK scope** |

Each step: spec -> Sonnet architect review -> Codex implementation -> Sonnet code review -> fix -> targeted checks -> local commit.
A step is "better" only if SQ-01 metrics improve on the same rated query set without new filter violations.
