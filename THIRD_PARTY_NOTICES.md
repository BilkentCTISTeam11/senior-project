# Third-party notices

The repository has no earlier third-party notice file; the catalogue credits (models, photos, textures) live in the app's
"Licences and credits" screen and the catalogue API. This file records software and data that the apps use but the catalogue
credits do not cover. Keep it in step with `apps/mobile/src/capture/detectorCredits.ts`.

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
