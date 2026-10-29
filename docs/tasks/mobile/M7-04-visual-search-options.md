# M7-04 — Visual search: options for the team to decide

Status: **decided by the product owner on 2026-10-09: the recommendation below.**
1. Option A (open model in our worker), chosen after the measurement in `M7-04a-visual-search-measurement.md`.
2. The query photo stays on our servers and is never stored; only the event is logged.
3. All signed-in users can search, with a limit of 30 searches per user per day.
4. V27 applies from day one: vendors over their visual-search quota are left out of results.

Feature: FR-REC-09. A customer takes or picks a photo of a piece of furniture, and the app lists similar products from
the catalogue. Image-to-image search. Text search already exists.

## What already exists (verified on `feature/mobile-m7`)
- **Database:**
  - Postgres 16 with **pgvector**: `infra/docker/postgres.Dockerfile` is `FROM pgvector/pgvector:pg16`, and the
    production image is the same.
  - `ProductImage.embedding vector(512)` and `embeddingModelVersion` exist, empty ("Second Increment").
  - 512 dimensions matches CLIP ViT-B/32. Any other size needs a one-line migration, which is cheap because the
    column is empty.
- **Plans (V27):** `PlanDefinition.visualSearchQuota` is the number of visual searches per month that may return a
  vendor's products (`null` = unlimited).
  - Usage is counted from `InteractionEvent` rows of type `VISUAL_SEARCH` that have a `productId`
    (`apps/api/src/vendor/quota-usage.ts`).
  - The search must therefore **leave out vendors that are over their quota** and log one event per returned product.
- **Admin costs (A18/A26):**
  - `cost.visualSearchPer1000` (a unit price the team enters);
  - the monthly count of `VISUAL_SEARCH` events in the cost screen.
- **Worker:** a BullMQ pipeline already handles product images and 3D assets, so it is the natural place to
  compute catalogue embeddings.
- **Mobile:** the search screen left a camera slot for M7 (M1-02).

## The decisions
1. **Which model makes the embeddings**, and where does it run? See the options below.
2. **Privacy of the query photo:**
   - the photo can show the inside of the user's home;
   - recommended: process it in memory, never store it, and log only the event;
   - with an external API, the photo leaves our servers, which is a KVKK cross-border transfer, so the privacy text
     must say so.
3. **What can be searched:** active products that are not taken down, from approved vendors under their quota. One
   embedding per product image (the best match per product wins).
4. **Who can use it:**
   - everyone signed in, or Premium only (like room capture);
   - a per-user daily limit against abuse (recommended: 30 per day).

## Options for decision 1

| | A. Open model in our worker | B. Google Vertex AI multimodal embeddings | C. Cohere Embed v4 / Voyage multimodal |
|---|---|---|---|
| Model | OpenCLIP ViT-B/32 (512-d) or SigLIP 2 B/16 (768-d) | `multimodalembedding@001`, dimension 128 / 256 / **512** / 1408 | Embed v4 (256–1536-d); voyage-multimodal-3.x |
| Fits `vector(512)` | CLIP: yes. SigLIP 2: migration to 768 | yes (`dimension=512`) | Cohere: yes (512). Voyage: check |
| Cost per 1000 images | none per call; CPU time on our server | about **$0.10** | Cohere about $0.76 at 512 px; Voyage about $0.03–0.60 depending on size |
| Example: 10k catalogue images plus 10k searches a month | $0 (CPU) | about $1 once, plus $1 a month | about $8–15 once, plus about the same each month |
| Query photo leaves our servers | **no** | yes (Google) | yes (US provider) |
| New dependency or account | npm `@huggingface/transformers` (ONNX runtime) in the worker, plus model files (~150–350 MB) | GCP project, service account, billing | API key, billing |
| Latency per query | to be measured; a B-size model on the server CPU is expected to take tens to a few hundred ms | network round trip plus the API | network round trip plus the API |
| Ops burden | model files in the worker image; more RAM (CON-10 single server) | key rotation, quota, outage handling | key rotation, outage handling |
| Furniture quality | CLIP is good for "same kind of object"; SigLIP 2 is usually better | good general model | good general models |

Prices are from public pricing pages and summaries as of October 2026. They change, so check them again before you
decide.

## Recommendation
Option **A**, chosen after a one-day measurement:
- No photo of a user's home leaves our servers, so there is no KVKK transfer and no third-party account.
- There is no per-search cost. The admin cost screen stays at 0 unless we enter a CPU cost.
- The schema already has 512 dimensions; CLIP B/32 fits with no migration.

Measure before building, using the seed catalogue and about 30 query photos taken with the phones (chairs, sofas,
tables and lamps, in real rooms):
- recall@5 for CLIP B/32, SigLIP 2 B/16 and, as a reference, Vertex at 512-d;
- CPU time per image in the worker container.

Take SigLIP 2 if it clearly wins (worth one migration). Take Vertex only if both open models are clearly worse.

## Outline once decided (for the next spec)
- **Worker:** an `embed-image` job for each product image (new and backfill). It writes `embedding` and
  `embeddingModelVersion`. Changing the model means re-embedding: run the backfill per model version.
- **API:** `POST /search/visual` (multipart photo, at most 5 MB, JPEG/PNG/HEIC converted).
  - It embeds in the API process or through a short worker RPC.
  - It runs `ORDER BY embedding <=> $1 LIMIT 40` over eligible products (HNSW index, cosine) and groups by product.
  - It applies the quota filter (V27) and logs `VISUAL_SEARCH` events.
  - Rate limit per user.
- **Mobile:** a camera/gallery button in search, a crop step, and results in the existing result list. tr/en,
  accessibility.
- **Web:** optional, later.

## Questions for the team
1. Option A, B or C? Is the one-day measurement acceptable before choosing?
2. Must the query photo stay on our servers (KVKK)?
3. Everyone signed in, or Premium only? What daily limit?
4. Do we enforce V27 (leave out vendors over their visual-search quota) from day one?

Sources:
- [Eden AI: best multimodal embeddings APIs 2026](https://www.edenai.co/post/best-multimodal-embeddings-apis)
- [Voyage AI pricing](https://docs.voyageai.com/docs/pricing)
- [Vertex AI multimodal embedding cost](https://www.getmaxim.ai/bifrost/llm-cost-calculator/provider/vertex_ai/model/multimodalembedding)
- [Vertex AI: lower embedding dimension](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/samples/generativeaionvertexai-embeddings-specify-lower-dimension)
- [Cohere embedding cost](https://embeddingcost.com/cohere)
- [Transformers.js](https://github.com/xenova/transformers.js/)
