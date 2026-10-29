"""Convert a finished YOLOX run checkpoint to a Core ML package (M8-01b).

Runs on ai-server with the separate conversion venv (coremltools + the training venv's
packages). Reads only the run's model.json and checkpoint; never opens frames or exports.

  ~/renoda/coreml-venv/bin/python export_coreml.py RUN_ID [--checkpoint checkpoint.pt]

Writes ~/renoda-veri/coreml/<RUN_ID>/:
  RenodaDetector.mlpackage  image (BGR, 0-255, 640x640 letterboxed bottom-right with 114)
                            -> boxes [1,A,4] cx,cy,w,h in input pixels,
                               scores [1,A,C] objectness x class probability
  labels.json               class names in output order
  parity.npz / parity.json  synthetic-input torch reference (numbers only) for the Mac check
"""

import argparse
import datetime
import hashlib
import json
import os
import sys
from pathlib import Path

import numpy as np

PRIVATE = Path('~/renoda-veri').expanduser()
PARITY_SEED = 20261020


def synthetic_image(size):
    """Deterministic BGR uint8 test pattern: noise plus flat blocks and gradients.

    Not real data. The Mac parity check rebuilds it from the same seed."""
    height, width = size
    rng = np.random.RandomState(PARITY_SEED)
    image = rng.randint(0, 256, (height, width, 3)).astype(np.uint8)
    ramp = np.linspace(0, 255, width, dtype=np.float32)
    image[: height // 4] = ramp[None, :, None].astype(np.uint8)
    image[height // 2: height // 2 + 96, width // 4: width // 4 + 160] = (40, 90, 200)
    image[height - 140: height - 20, width - 220: width - 40] = (230, 230, 230)
    return image


def pid_alive(path):
    try:
        pid = int(path.read_text().strip())
        os.kill(pid, 0)
        return True
    except (OSError, ValueError):
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('run_id')
    parser.add_argument('--checkpoint', default='checkpoint.pt')
    parser.add_argument('--out-name', default=None, help='output folder name (default: run id)')
    args = parser.parse_args()

    if not args.run_id.replace('-', '').replace('_', '').isalnum():
        sys.exit('invalid run id')
    root = PRIVATE / 'runs' / args.run_id
    if not root.is_dir():
        sys.exit('run not found')
    if (root / '.active').exists() and pid_alive(root / '.active'):
        sys.exit('run is still active; convert after it finishes')
    status = json.loads((root / 'status.json').read_text())
    contract = json.loads((root / 'model.json').read_text())
    if contract.get('chosen_score') != 'obj_cls':
        sys.exit('unsupported score definition')
    if (contract['input_color'], contract['input_range'], contract['normalization']) != ('BGR', [0, 255], 'none'):
        sys.exit('unsupported input contract')
    if contract['letterbox'] != {'padding_value': 114, 'padding': 'bottom-right'}:
        sys.exit('unsupported letterbox contract')
    classes = contract['classes']
    size = tuple(contract['input_size'])

    import torch
    from renoda_train.exp import build_experiment

    state = torch.load(root / args.checkpoint, map_location='cpu', weights_only=False)
    if [c['name'] for c in state['contract']['categories']] != classes:
        sys.exit('checkpoint and model.json class lists differ')
    experiment = build_experiment(len(classes), input_size=size)
    model = experiment.get_model()
    model.load_state_dict(state['ema'])
    model.eval()
    model.head.decode_in_inference = True

    class Deploy(torch.nn.Module):
        def __init__(self, inner):
            super().__init__()
            self.inner = inner

        def forward(self, image):
            out = self.inner(image)
            return out[..., :4], out[..., 4:5] * out[..., 5:]

    deploy = Deploy(model).eval()
    pattern = synthetic_image(size)
    tensor = torch.from_numpy(pattern.transpose(2, 0, 1).astype(np.float32))[None]
    with torch.inference_mode():
        eager_boxes, eager_scores = deploy(tensor)
    with torch.no_grad():
        traced = torch.jit.trace(deploy, torch.rand(1, 3, *size) * 255)
        traced_boxes, traced_scores = traced(tensor)
    trace_gap = max(float((eager_boxes - traced_boxes).abs().max()),
                    float((eager_scores - traced_scores).abs().max()))
    if trace_gap > 1e-3:
        sys.exit(f'trace differs from eager model: {trace_gap}')

    import coremltools as ct

    mlmodel = ct.convert(
        traced,
        inputs=[ct.ImageType(name='image', shape=(1, 3, *size), scale=1.0,
                             color_layout=ct.colorlayout.BGR)],
        outputs=[ct.TensorType(name='boxes'), ct.TensorType(name='scores')],
        convert_to='mlprogram',
        compute_precision=ct.precision.FLOAT16,
        minimum_deployment_target=ct.target.iOS17,
    )
    labels = json.dumps(classes, separators=(',', ':'))
    mlmodel.author = 'Renoda'
    mlmodel.license = 'Internal test build. Not for distribution.'
    mlmodel.short_description = (
        f'Renoda YOLOX-S room-object detector, {len(classes)} classes, run {args.run_id}.')
    mlmodel.input_description['image'] = (
        f'BGR 0-255, {size[1]}x{size[0]}, aspect-preserving resize, bottom/right padding with 114.')
    mlmodel.output_description['boxes'] = 'cx, cy, w, h in input pixels.'
    mlmodel.output_description['scores'] = 'objectness x class probability, columns follow labels.'
    meta = mlmodel.user_defined_metadata
    meta['labels'] = labels
    meta['class_order_sha256'] = hashlib.sha256(labels.encode()).hexdigest()
    meta['run_id'] = args.run_id
    meta['checkpoint'] = args.checkpoint
    meta['epoch'] = str(state.get('epoch'))
    meta['run_state'] = str(status.get('state'))
    meta['input_size'] = f'{size[1]}x{size[0]}'
    meta['letterbox'] = 'bottom-right, padding 114'
    meta['score'] = 'obj_cls'
    meta['converted_at'] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds')
    meta['coremltools'] = ct.__version__
    meta['torch'] = torch.__version__

    out = PRIVATE / 'coreml' / (args.out_name or args.run_id)
    out.mkdir(parents=True, exist_ok=True, mode=0o750)
    package = out / 'RenodaDetector.mlpackage'
    if package.exists():
        sys.exit('output exists; choose another --out-name')
    mlmodel.save(str(package))
    (out / 'labels.json').write_text(labels + '\n')
    np.savez_compressed(out / 'parity.npz', boxes=eager_boxes.numpy()[0], scores=eager_scores.numpy()[0])
    top = eager_scores[0].max(dim=1)
    order = torch.argsort(top.values, descending=True)[:20]
    summary = dict(
        seed=PARITY_SEED, input_size=list(size), classes=len(classes), anchors=int(eager_boxes.shape[1]),
        trace_gap=trace_gap, max_score=float(top.values.max()),
        top=[dict(anchor=int(i), cls=int(top.indices[i]), score=float(top.values[i]),
                  box=[round(float(v), 3) for v in eager_boxes[0, i]]) for i in order],
        run_id=args.run_id, epoch=state.get('epoch'), run_state=status.get('state'))
    (out / 'parity.json').write_text(json.dumps(summary, indent=1) + '\n')
    total = sum(f.stat().st_size for f in package.rglob('*') if f.is_file())
    print(json.dumps(dict(package=str(package), bytes=total, classes=len(classes),
                          anchors=summary['anchors'], trace_gap=trace_gap,
                          epoch=state.get('epoch'), run_state=status.get('state'))))


if __name__ == '__main__':
    main()
