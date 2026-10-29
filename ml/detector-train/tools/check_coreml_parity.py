"""Mac-side check that a converted RenodaDetector.mlpackage matches the torch reference (M8-01b).

  python check_coreml_parity.py MODEL_DIR    # folder with RenodaDetector.mlpackage + parity.npz

Uses only the synthetic test pattern from export_coreml.py; no real images.
"""

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from export_coreml import synthetic_image  # noqa: E402

STRONG_SCORE = 0.25


def iou(a, b):
    """IoU of matching rows of two cx,cy,w,h arrays."""
    a1, a2 = a[:, :2] - a[:, 2:] / 2, a[:, :2] + a[:, 2:] / 2
    b1, b2 = b[:, :2] - b[:, 2:] / 2, b[:, :2] + b[:, 2:] / 2
    inter = np.clip(np.minimum(a2, b2) - np.maximum(a1, b1), 0, None).prod(axis=1)
    return inter / (a[:, 2:].prod(axis=1) + b[:, 2:].prod(axis=1) - inter + 1e-9)


def main():
    folder = Path(sys.argv[1]).expanduser()
    import coremltools as ct
    from PIL import Image

    reference = np.load(folder / 'parity.npz')
    labels = json.loads((folder / 'labels.json').read_text())
    results = {}
    for units in ('ALL', 'CPU_AND_GPU', 'CPU_ONLY'):
        model = ct.models.MLModel(str(folder / 'RenodaDetector.mlpackage'),
                                  compute_units=getattr(ct.ComputeUnit, units))
        meta = model.user_defined_metadata
        if json.loads(meta['labels']) != labels:
            sys.exit('labels.json and model metadata differ')
        size = tuple(int(v) for v in meta['input_size'].split('x'))[::-1]
        pattern = synthetic_image(size)  # BGR
        image = Image.fromarray(np.ascontiguousarray(pattern[..., ::-1]))  # PIL wants RGB
        out = model.predict({'image': image})
        boxes, scores = out['boxes'][0], out['scores'][0]
        ref_boxes, ref_scores = reference['boxes'], reference['scores']
        if boxes.shape != ref_boxes.shape or scores.shape != ref_scores.shape:
            sys.exit(f'shape mismatch {boxes.shape} {scores.shape}')
        # FP16 on the Neural Engine drifts on near-zero-score anchors (exp() of large box
        # logits); only anchors a detector would keep are judged.
        strong = ref_scores.max(axis=1) >= STRONG_SCORE
        if not strong.any():
            sys.exit('reference has no strong anchors; parity is not testable')
        overlap = iou(boxes[strong], ref_boxes[strong])
        results[units] = dict(
            strong_anchors=int(strong.sum()),
            iou_p1=float(np.percentile(overlap, 1)), iou_median=float(np.median(overlap)),
            score_gap_max=float(np.abs(scores[strong] - ref_scores[strong]).max()),
            class_agreement=float((scores[strong].argmax(1) == ref_scores[strong].argmax(1)).mean()),
        )
    ok = all(r['iou_p1'] >= 0.9 and r['score_gap_max'] <= 0.08 and r['class_agreement'] >= 0.95
             for r in results.values())
    print(json.dumps(dict(ok=ok, classes=len(labels), **results), indent=1))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
