# Third-party notices

The repository has no earlier third-party notice file; the catalogue credits (models, photos, textures) live in the app's
"Licences and credits" screen and the catalogue API. This file records software and data that the apps use but the catalogue
credits do not cover. Keep it in step with `apps/mobile/src/capture/detectorCredits.ts`.

## Open catalogue data (GENEL-16)

The app also names this per product and on its "Licences and credits" screen; it stands here because the repository and the landing pages hold files
made from it (`packages/catalog-manifest/data`, `apps/landing/public/shots`).

- **Amazon Berkeley Objects (ABO)** (3D models, product photos and listing data of the vendor "Renoda Açık Katalog"): **Amazon.com**, licensed under
  **CC BY 4.0** (https://creativecommons.org/licenses/by/4.0/); https://amazon-berkeley-objects.s3.amazonaws.com/index.html. Dataset built by
  Matthieu Guillaumin, Thomas Dideriksen, Kenan Deng, Himanshu Arora, Arnab Dhua, Xi (Brian) Zhang, Tomas Yago-Vicente (Amazon.com), Jasmine Collins,
  Shubham Goel and Jitendra Malik (UC Berkeley). Changed: model origin moved, triangles and textures reduced, mobile versions made; photos resized and
  encoded again; brand words removed from names. Amazon does not endorse Renoda, and the licence gives no right to trademarks. Rights per file kind and
  open questions: `docs/legal/abo-display-only.md`.

## Room detector model (M9-1g)

The on-device room detector (`yolox-final-2026-11-all60-full-pretrained-v1`, downloaded only to accounts with the detector) is a
YOLOX-S network initialised from the public COCO-pretrained YOLOX-S weights and trained on our own labelled data.

- **YOLOX** (code and the COCO-pretrained starting weights `yolox_s.pth`, release `0.1.1rc0`): Megvii Technology / Megvii-BaseDetection,
  licensed under the **Apache License 2.0**. Source and licence text: https://github.com/Megvii-BaseDetection/YOLOX (file `LICENSE`).
  The licence text must accompany any redistribution of the weights.
- **COCO 2017 annotations**: COCO Consortium, licensed under **CC BY 4.0** (https://creativecommons.org/licenses/by/4.0/);
  https://cocodataset.org. The model was changed (retrained and re-exported to Core ML).
- **Not covered by the above:** COCO *images* are Flickr content under per-image licences. Their rights must be settled before
  the model is marked `CLEARED` (see `docs/tasks/mobile/M9-1g-detector-model-swap.md` section 9).

## Web display font (AI-30 O10)

The web app bundles the variable display font Bricolage Grotesque (`apps/web/src/styles.css`, `--font-display`) through the npm package
`@fontsource-variable/bricolage-grotesque@5.3.0`.

- **Bricolage Grotesque**: Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage), licensed under
  the **SIL Open Font License, Version 1.1** (http://scripts.sil.org/OFL; https://openfontlicense.org). The font files are served unmodified
  as packaged by Fontsource. The licence text is the `LICENSE` file of the npm package and must accompany any redistribution of the font.

## Plan sheet PDF font and writer (PRO-V1-4)

The web app's PDF plan sheet (`apps/web/src/rooms/planPdf.ts`) embeds a subset of Liberation Sans Regular in each PDF it writes. The font file is
loaded only when a PDF is exported.

- **Liberation Sans Regular 2.1** (`apps/web/src/assets/fonts/LiberationSans-Regular.ttf`, unmodified, from Debian `fonts-liberation` 1:2.1.5):
  Digitized data copyright (c) 2010 Google Corporation with Reserved Font Arimo, Tinos and Cousine; Copyright (c) 2012 Red Hat, Inc. with Reserved
  Font Name Liberation. Licensed under the **SIL Open Font License, Version 1.1**; the licence text is `apps/web/src/assets/fonts/LICENSE-LiberationSans.txt`
  and must accompany any redistribution of the font. It is Arial-metric, which the plan's text clipping (`planTextMetrics`) relies on.
- **pdf-lib** 1.17.1: MIT licence, Copyright (c) 2019 Andrew Dillon (npm package).
- **@pdf-lib/fontkit** 1.1.1: MIT licence (npm package; pdf-lib's fork of fontkit by Devon Govett).

## Landing site fonts (LP-01)

The public landing pages (`apps/landing`) bundle Bricolage Grotesque (as above) and the variable text font Inter through the npm package
`@fontsource-variable/inter@5.3.0`, self-hosted with the site (no request to a font host).

- **Inter**: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter), licensed under the **SIL Open Font License, Version 1.1**
  (https://openfontlicense.org). The font files are served unmodified as packaged by Fontsource. The licence text is the `LICENSE` file of the npm
  package and must accompany any redistribution of the font.
- **Landing brand marks** (`apps/landing/public/brand/`): Renoda's own wordmark and icon, from the owner (2026-12-08).

## Scan-to-editor matcher image embedder (M9-4 P1b)

The matcher (`apps/worker/src/room-match`, the `matcher` compose service) embeds catalogue photos and the crops of a scanned object with the vision
tower of SigLIP 2 base and compares them. The weights are not in the repository or the image: the operator mounts one ONNX file and pins its sha256.

- **SigLIP 2 base** (`google/siglip2-base-patch16-224`, revision `75de2d55ec2d0b4efc50b3e9ad70dba96a7b2fa2`): Google, licensed under the
  **Apache License 2.0** (https://huggingface.co/google/siglip2-base-patch16-224, model card licence field). The vision tower with its projection head
  was exported unchanged to ONNX fp32 (opset 17, `pixel_values` to `image_embeds`, 768-d); the file's sha256 is in `infra/.env.matcher.example`.
  The licence text must accompany any redistribution of the file.
- **ONNX Runtime for Node** (`onnxruntime-node` 1.31.1, CPU execution provider only): Microsoft, licensed under the **MIT License**
  (https://github.com/microsoft/onnxruntime). Its install script (which only fetches optional CUDA libraries) is disabled in `pnpm-workspace.yaml`.
- Not covered here: whether catalogue product photos (ABO, vendor photos) may be used as embedding inputs is a separate per-source licence question
  (spec `docs/tasks/mobile/M9-4-scan-to-editor-matcher-worker.md` section 6), answered with catalog-v2 before the vectors are written on live.

## Room-scan SF3D preview service (RS-05, staging only)

The staging GPU service `apps/gpu-sf3d` runs Stable Fast 3D to give scanned objects a free local preview or fallback model. It is not part of the
production stack. Neither the weights nor any token are in the repository or the image: a one-shot job downloads the gated weights into a mounted cache.

- **Stable Fast 3D** (model `stabilityai/stable-fast-3d`, revision `f0c9a8ffd62cb1bbc8a7a53c9f87a0be1b6be778`; code `Stability-AI/stable-fast-3d`
  at `ff21fc491b4dc5314bf6734c7c0dabd86b5f5bb2`): Stability AI, licensed under the **Stability AI Community License** (free for commercial use under
  USD 1M annual revenue with registration at https://stability.ai/community-license; enterprise licence above). Used unmodified; Renoda's code crops the
  input to the object mask and rotates the exported mesh to undo the camera pitch (`apps/gpu-sf3d/NOTICE`). Before production use the licence requires
  the licence copy and notice with any distribution and **"Powered by Stability AI"** on a related website, UI or documentation page.
- Sub-models that SF3D loads by name, downloaded into the same cache and used unmodified: **DINOv2 large** (`facebook/dinov2-large`, revision
  `47b73eefe95e8d44ec3623f8890bd894b6ea2d6c`, Apache License 2.0) and the **OpenCLIP ViT-B-32 LAION-2B** weights
  (`laion/CLIP-ViT-B-32-laion2B-s34B-b79K`, revision `1a25a446712ba5ee05982a381eed697ef9b435cf`, MIT License).
- Python dependencies of the image (installed at build time, not vendored): PyTorch (BSD-3-Clause), transformers, huggingface_hub, safetensors,
  tokenizers, timm, ftfy (Apache-2.0), trimesh, rembg, onnxruntime, open_clip_torch, einops, jaxtyping, gpytoolbox (MIT), pynanoinstantmeshes, omegaconf
  (BSD), numpy, Pillow (BSD-style/HPND).
## Product-mask service (OC-30 step 6, staging only)

The service `apps/gpu-perception` separates a product from its background in vendor photos. It is not part of the shipped web or mobile app.

- **Segment Anything Model 2.1** (checkpoint `sam2.1_hiera_large.pt`, sha256 `2647878d5dfa5098f2f8649825738a9345572bae2d4350a2468587ece47dd318`; code
  `facebookresearch/sam2` at `2b90b9f5ceec907a1c18123530e92e794ad901a4`): Meta Platforms, Inc. and affiliates, **Apache License 2.0** for code and weights,
  checked on the project page and the model card on 2026-12-21. Used unmodified; the demo code, its fonts and the CUDA extension are not used
  (`apps/gpu-perception/NOTICE`).

## Server-side programs (GPL, separate processes)

Command-line programs run by the worker or a sidecar container as separate processes; never linked into our code and never
shipped to users' devices or browsers.

- **Sculta / forma** (v0.4.6, release tarball `forma-linux-x86_64-musl.tar.gz` sha256
  28716daf052b2cbb61773b75af420fb7f5ccf04e3617fb230baa583d2966fcd4, binary sha256
  e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b): wrong-nebula, **GNU General Public License v3.0 or later**
  (https://github.com/wrong-nebula/sculta). Unmodified upstream binary pinned by sha256, run in the `sculpt` sidecar
  (`infra/docker/sculpt.Dockerfile`, OC-17). The binary tarball, the source tarball of tag v0.4.6 (sha256
  66a0a325c7e7391ad8e2dfd92cc96bfec973f6e72e68e56cc74ff317089afb79), the licence and the language text `spec-0.4.6.txt` are kept
  in `infra/vendor/forma/` (`SOURCE.md` lists every sha); in the image the licence is at `/opt/forma/LICENSE`, beside the
  binary and its source tarball.
- **Blender** (5.2.2, linux-x64 tarball sha256 84098912789dc450e95697c4184fb8a90acbe5111c2ba4aede3fecb57806a168): Blender
  Foundation, **GNU General Public License v2.0 or later** (https://www.blender.org/about/license/). Unmodified upstream build
  downloaded and checked by sha256 in `infra/docker/blender.Dockerfile`; runs in its own container. Corresponding source: the
  upstream v5.2.2 tag.
- **Python** (Debian bookworm's `python3`, 3.11): Python Software Foundation License, in the `sculpt` sidecar only, to run the
  sidecar's runner and the DETAILED engine's model-written Python as separate processes. The test stack's sandbox images
  (`python:3.12-slim`, `busybox`, OC-17 local mode) are test tooling only and never shipped.

## Polygon operations (scene engine)

The scene engine bundles these packages into its build, so the web app, the mobile app and the API carry them.

- **polygon-clipping** 0.15.7, **patched**: MIT licence, Copyright (c) 2018 Mike Fogel, Copyright (c) 2016 Alexander Milevski
  (npm package, https://github.com/mfogel/polygon-clipping; the licence text is its `LICENSE.md` and must accompany any redistribution).
  `patches/polygon-clipping@0.15.7.patch` adds a step limit to both builds the engine uses
  (`dist/polygon-clipping.cjs.js`, `dist/polygon-clipping.esm.js`). pnpm applies it at install; the version is pinned.
- **splaytree** 3.2.3 (MIT licence, Alexander Milevski) and **robust-predicates** 3.0.3 (The Unlicense, public domain), dependencies of polygon-clipping.
