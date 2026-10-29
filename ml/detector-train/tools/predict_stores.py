"""Run a finished YOLOX run on store keyframes and store numeric predictions (prelabel comparison).

Runs on ai-server with the training venv:

  ~/renoda/detector-train/.venv/bin/python predict_stores.py RUN_ID [CODES...]

Without CODES it predicts every store that the run's export did not train on. Reads only
frames.json and the keyframe images; never touches labels, prelabels or review state.
Writes ~/renoda-veri/predictions/<RUN_ID>/<CODE>.json with numbers only:
  {"frames": {frame_id: [[class_index, score, x1, y1, x2, y2], ...]}, "classes": [...], ...}
Boxes are xyxy in original frame pixels, score = objectness x class (the run's obj_cls).
"""

import argparse
import datetime
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np

PRIVATE = Path('~/renoda-veri').expanduser()
TEST_CONF = 0.05
NMS_IOU = 0.65
MAX_DETECTIONS = 300


def pid_alive(path):
    try:
        os.kill(int(path.read_text().strip()), 0)
        return True
    except (OSError, ValueError):
        return False


def letterbox(image, size):
    """Same mapping as renoda_train.data.letterbox: integer resize, 114 bottom/right."""
    height, width = size
    source_h, source_w = image.shape[:2]
    ratio = min(height / source_h, width / source_w)
    new_h, new_w = max(1, int(source_h * ratio)), max(1, int(source_w * ratio))
    canvas = np.full((height, width, 3), 114, dtype=np.uint8)
    canvas[:new_h, :new_w] = cv2.resize(image, (new_w, new_h))
    return canvas.transpose(2, 0, 1).astype(np.float32), (new_w / source_w, new_h / source_h)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('run_id')
    parser.add_argument('codes', nargs='*')
    parser.add_argument('--batch', type=int, default=16)
    args = parser.parse_args()

    root = PRIVATE / 'runs' / args.run_id
    if not root.is_dir() or not args.run_id.replace('-', '').replace('_', '').isalnum():
        sys.exit('run not found')
    if (root / '.active').exists() and pid_alive(root / '.active'):
        sys.exit('run is still active')
    contract = json.loads((root / 'model.json').read_text())
    if contract.get('chosen_score') != 'obj_cls':
        sys.exit('unsupported score definition')
    classes = contract['classes']
    size = tuple(contract['input_size'])
    ledger = [json.loads(line) for line in (PRIVATE / 'ledger' / 'runs.jsonl').read_text().splitlines() if line.strip()]
    rows = [row for row in ledger if row.get('run_id') == args.run_id]
    if len(rows) != 1:
        sys.exit('run ledger row missing')
    export = json.loads((PRIVATE / 'exports' / rows[0]['export'] / 'export.json').read_text())
    trained = set(export['codes']['train']) | set(export['codes']['val'])

    homes = PRIVATE / 'homes'
    if args.codes:
        codes = args.codes
        overlap = sorted(set(codes) & trained)
        if overlap:
            sys.exit(f'these stores were used by the run export: {overlap}')
    else:
        codes = sorted(p.name for p in homes.iterdir()
                       if p.name.startswith('M') and (p / 'frames.json').is_file() and p.name not in trained)

    import torch
    from torchvision.ops import batched_nms
    from renoda_train.exp import build_experiment

    state = torch.load(root / 'checkpoint.pt', map_location='cpu', weights_only=False)
    if [c['name'] for c in state['contract']['categories']] != classes:
        sys.exit('checkpoint and model.json class lists differ')
    model = build_experiment(len(classes), input_size=size).get_model()
    model.load_state_dict(state['ema'])
    model = model.cuda().eval()
    model.head.decode_in_inference = True

    out_dir = PRIVATE / 'predictions' / args.run_id
    out_dir.mkdir(parents=True, exist_ok=True, mode=0o750)
    totals = dict(stores=0, frames=0, detections=0)
    for code in codes:
        home = homes / code
        manifest = json.loads((home / 'frames.json').read_text())
        meta = {f['id']: f for f in manifest['frames']}
        frames_dir = home / 'frames'
        result = {}
        keys = list(manifest['keyframes'])
        for start in range(0, len(keys), args.batch):
            batch, scales, sizes, ids = [], [], [], []
            for frame_id in keys[start:start + args.batch]:
                info = meta[frame_id]
                path = frames_dir / info['file']
                if path.parent != frames_dir:
                    sys.exit('frame path outside the store')
                image = cv2.imread(str(path), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
                if image is None or image.shape[:2] != (info['height'], info['width']):
                    sys.exit(f'{code}: frame decode mismatch')
                tensor, scale = letterbox(image, size)
                batch.append(tensor)
                scales.append(scale)
                sizes.append((info['width'], info['height']))
                ids.append(frame_id)
            with torch.inference_mode():
                raw = model(torch.from_numpy(np.stack(batch)).cuda()).float()
            scale_t = torch.tensor(scales, device=raw.device)
            size_t = torch.tensor(sizes, device=raw.device, dtype=raw.dtype)
            half = raw[..., 2:4] / 2
            lower = ((raw[..., :2] - half) / scale_t[:, None]).clamp(min=0)
            upper = torch.minimum((raw[..., :2] + half) / scale_t[:, None], size_t[:, None])
            boxes = torch.cat((lower, upper), dim=-1)
            scores = raw[..., 4:5] * raw[..., 5:]
            for index, frame_id in enumerate(ids):
                anchor, cls = torch.nonzero(scores[index] >= TEST_CONF, as_tuple=True)
                kept_boxes, kept_scores = boxes[index][anchor], scores[index][anchor, cls]
                valid = (kept_boxes[:, 2] > kept_boxes[:, 0]) & (kept_boxes[:, 3] > kept_boxes[:, 1])
                kept_boxes, kept_scores, cls = kept_boxes[valid], kept_scores[valid], cls[valid]
                keep = batched_nms(kept_boxes, kept_scores, cls, NMS_IOU)[:MAX_DETECTIONS]
                rows = [[int(c), round(float(s), 4), *[round(float(v), 1) for v in b]]
                        for b, s, c in zip(kept_boxes[keep].tolist(), kept_scores[keep].tolist(), cls[keep].tolist())]
                result[frame_id] = rows
                totals['detections'] += len(rows)
        payload = dict(run_id=args.run_id, code=code, classes=classes, test_conf=TEST_CONF, nms_iou=NMS_IOU,
                       created_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
                       frames=result)
        target = out_dir / f'{code}.json'
        temporary = target.with_suffix('.json.tmp')
        temporary.write_text(json.dumps(payload, separators=(',', ':')))
        os.replace(temporary, target)
        totals['stores'] += 1
        totals['frames'] += len(result)
    print(json.dumps(dict(run_id=args.run_id, **totals, out=str(out_dir))))


if __name__ == '__main__':
    main()
