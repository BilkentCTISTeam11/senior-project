/**
 * M9-1g: third-party credits for the on-device room detector model (yolox-final-2026-11-all60-full-pretrained-v1). The model is
 * a YOLOX-S detector initialised from the public COCO-pretrained weights and trained on our own labelled data. Shown on the credits
 * screen to everyone (owner review 2026-11-10), not only to accounts with the detector. Provenance and the open licence questions: docs/tasks/mobile/M9-1g-detector-model-swap.md.
 */
export interface DetectorModelCredit {
  id: 'yolox' | 'coco';
  author: string;
  licenceName: string;
  licenceUrl: string;
  sourceUrl: string;
}
export const DETECTOR_MODEL_CREDITS: readonly DetectorModelCredit[] = [
  {
    id: 'yolox',
    author: 'Megvii Technology, YOLOX',
    licenceName: 'Apache-2.0',
    licenceUrl: 'https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE',
    sourceUrl: 'https://github.com/Megvii-BaseDetection/YOLOX',
  },
  {
    id: 'coco',
    author: 'COCO Consortium, COCO 2017 annotations',
    licenceName: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://cocodataset.org',
  },
];
