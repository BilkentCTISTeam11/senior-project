# SQ-03 / SQ-04 — Embedding options spike (2026-11-16, Sonnet research, not yet measured on our data)

## Existing room-match embedder (main, `apps/worker/src/room-match/`)
- `google/siglip2-base-patch16-224` rev `75de2d55…`, **vision tower only**, ONNX fp32 372 MB (int8 rejected: cosine 0.94), onnxruntime-node
  1.31.1 CPU, **worker only** (API has no onnxruntime). ~35–67 ms median per image on M4 Pro, ~600 MB peak RSS; prod CPU unmeasured.
- `product_image_vectors`: HNSW index is partial (`WHERE model='siglip2-base'`) — queries must repeat the model predicate + revision.
- Licence allowlist (owner, 2026-11-14): only `abo` (CC-BY-4.0) and `renoda-fixture/blender/sam3d` (CC0). **Vendor uploads excluded.**
  Table empty in dev; live backfill needs owner go.

## SQ-04 (photo -> similar products)
Technically reusable (embed photo, `ORDER BY vec <=> $q`). Blockers: (1) coverage — vendor products have no vectors by licence rule;
(2) live backfill not run; (3) embedder lives in the worker: call it via queue/internal HTTP rather than loading 372 MB in the API;
(4) user photos are room scenes vs plain-background product shots — expect weaker recall without a crop/detector step.
Privacy: on-box, never persist photo or vector, same raster caps, consent line.

## SQ-03 options
- A. SigLIP 2 text tower (text->image): ONNX exists (`onnx-community/siglip2-base-patch16-224-ONNX`, text 1.13 GB fp32 / 283 MB int8),
  ~10% non-English training data, no Turkish benchmark, weak on materials/colours/abstract mood queries, same vendor coverage blocker.
  **Defer.**
- B. Multilingual text embeddings over product text (all Turkish-capable; e5 needs `query:`/`passage:` prefixes):

| Model | Licence | Dims / params | ONNX | est. latency/query | memory |
|---|---|---|---|---|---|
| multilingual-e5-small | MIT | 384 / 118M | yes + int8 | ~5–15 ms | ~0.15–0.5 GB |
| multilingual-e5-base | MIT | 768 / 278M | yes + int8 | ~15–40 ms | ~0.3–1.1 GB |
| bge-m3 | MIT | 1024 / 568M | yes | ~50–150 ms | ~0.6–2.3 GB |
| gte-multilingual-base | Apache-2.0 | 768 / 305M | no (custom arch) | — | — |

  Avoid jina-v3 (CC-BY-NC). Latencies are estimates. Backfill 7.5k products ≈ minutes.
- C. Paid APIs (OpenAI 3-small $0.02/1M, 3-large $0.13/1M; Voyage/Cohere ~$0.12): cost negligible, but queries and vendor text leave
  the box (DPA, privacy policy). Anthropic has no embedding API.

## Recommendation
1. Cheapest first: an extra SQ-01 arm `fts-rewrite` — Turkish query rewritten to English catalogue keywords (rewrites precomputed once,
   stored in the query set, so the bench stays LLM-free at run time).
2. SQ-03: option B, multilingual-e5-base int8 (small if RAM tight) on onnxruntime-node, own table keyed by (model, revision), RRF with FTS.
3. SQ-04: SigLIP vision via the worker, gated on the vendor-photo licence decision.
4. Paid APIs only if e5 fails the bench.

## Owner decisions (Ulaş)
- Vendor-photo embedding rights clause, or accept ABO-only photo search.
- Live vector backfill go.
- RAM/CPU budget on the VPS (e5-base int8 ~0.3 GB; SigLIP in worker ~0.6 GB).
- Is any third-party embedding API acceptable (privacy)?
- User photo processing + consent wording.
