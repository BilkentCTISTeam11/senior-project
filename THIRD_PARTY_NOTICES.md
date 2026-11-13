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

## Web display font (AI-30 O10)

The web app bundles the variable display font Bricolage Grotesque (`apps/web/src/styles.css`, `--font-display`) through the npm package
`@fontsource-variable/bricolage-grotesque@5.3.0`.

- **Bricolage Grotesque**: Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage), licensed under
  the **SIL Open Font License, Version 1.1** (http://scripts.sil.org/OFL; https://openfontlicense.org). The font files are served unmodified
  as packaged by Fontsource. The licence text is the `LICENSE` file of the npm package and must accompany any redistribution of the font.
