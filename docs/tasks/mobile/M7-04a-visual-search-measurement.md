# M7-04a — Visual search: measure two open models before building

Status: open

Read `docs/tasks/mobile/M7-04-visual-search-options.md`. The owner decided on 2026-10-09:
- an open model running in our worker;
- the query photo never leaves our servers.

This task only **measures**. It decides between OpenCLIP/CLIP ViT-B/32 (512-d) and SigLIP 2 B/16 (768-d). It adds
nothing to the app.

## Rules
- **Work outside the repo**, in `/tmp/keyif-vs-eval/`, as its own small npm project (`npm init -y`; install
  `@huggingface/transformers` there).
  - The monorepo's `package.json` files and `pnpm-lock.yaml` must not change.
  - Model downloads from the Hugging Face Hub are allowed, only into `/tmp/keyif-vs-eval/models`. Use official
    ONNX exports, e.g. `Xenova/clip-vit-base-patch32` and an `onnx-community` SigLIP 2 base export. If there is no
    working SigLIP 2 export, say so and use the closest SigLIP base export.
- **Read only:**
  - the seed catalogue: `seed/catalog.json`, `seed/assets/images/*.jpg`;
  - the query photos in `~/Desktop/keyif-visual-queries/<categorySlug>/*.jpg|*.jpeg|*.png|*.heic`, if that folder
    exists. HEIC: convert to JPEG with `sips` into `/tmp/keyif-vs-eval/queries/`.
- No database, no storage, no servers. Do not commit.

## What to measure
1. **Gallery:** embed every seed product image with each model. There are 29 products in 17 categories (slugs in
   `catalog.json`). L2-normalise; use cosine similarity.
2. **Query sets:**
   - **Owner photos** (if the folder exists): each photo is labelled by its folder name, which is a category slug.
   - **Synthetic queries** (always): for every seed image, make 3 variants. Make them with `sharp`, which the
     eval project may install:
     - a random 60–80% crop;
     - the same crop with brightness ±25% and a 5–10° rotation;
     - the image composited small (40% of the width) onto a plain room-like background (a beige wall over a grey floor
       gradient).
   - Exclude the source image itself from its synthetic queries' results.
3. **Metrics per model and per query set:**
   - **category hit@1** and **hit@5** (the top 1 / any of the top 5 results is in the query's category);
   - **MRR** of the first same-category result;
   - for synthetic queries also **product hit@5** (the source product in the top 5).
4. **Speed:** in the eval container, on this Mac CPU:
   - model load time;
   - median and p95 milliseconds per image embedding (batch 1, after 3 warm-up runs);
   - process RSS after loading.
5. **Docker/Linux check:** if `docker` is available, repeat the speed numbers for the better model inside
   `node:24-slim` (`linux/amd64` and native arm64 if possible), because production is the single CON-10 server. If
   Docker is not available, say so.

## Report
Write `docs/tasks/mobile/M7-04a-results.md` with:
- the versions of everything used;
- a table of the metrics per model and query set;
- the speed table;
- 5 example queries per model with their top 5 (product slugs), the clearest wins and failures;
- a recommendation that applies these rules:
  - SigLIP 2 if its category hit@5 on owner photos (or on synthetic queries if there are no owner photos) is at least
    5 points better, or it is clearly better on the room-background set;
  - otherwise CLIP B/32 (no migration, smaller).

Also put the exact eval script in `/tmp/keyif-vs-eval/eval.mjs`, and copy it into the results doc as an appendix, so
the numbers can be reproduced.
