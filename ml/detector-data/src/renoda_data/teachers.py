"""Offline teachers only. No caption tasks, remote image loading, or raw-output logging."""
import contextlib
import gc
import io
import json
import re
import time
import warnings

import torch
from PIL import Image, ImageDraw
from transformers import (
    AutoModelForZeroShotObjectDetection,
    AutoProcessor,
    Florence2ForConditionalGeneration,
)
from transformers.utils import logging

from .pipeline import choose_device

logging.set_verbosity_error()
torch.set_num_threads(8)


def canonical(label, prompts, classes):
    def normalized(value):
        text = re.sub(r'[^a-z0-9 ]', ' ', value.lower()).strip()
        return re.sub(r'\s+', ' ', text)

    text = normalized(label)
    matches = [c for p, c in zip(prompts, classes)
               if text in (normalized(p), 'a ' + normalized(p), 'a photo of a ' + normalized(p))]
    return matches[0] if len(matches) == 1 else None


def boxes_from_result(result, label_lookup, model, width, height):
    boxes = result['boxes'].detach().cpu().tolist()
    scores = result['scores'].detach().cpu().tolist()
    labels = result.get('text_labels', result.get('labels'))
    if isinstance(labels, torch.Tensor):
        labels = labels.detach().cpu().tolist()
    detections = []
    for box, score, label in zip(boxes, scores, labels):
        category = label_lookup(label)
        if category is None:
            continue
        x1, y1, x2, y2 = box
        box = [max(0, min(width, x1)), max(0, min(height, y1)),
               max(0, min(width, x2)), max(0, min(height, y2))]
        if box[2] > box[0] and box[3] > box[1]:
            detections.append({'class': category, 'box': [round(v, 2) for v in box],
                               'score': round(score, 5), 'teacher': model})
    return detections


def infer(name, processor, model, image, config, device):
    detections = []
    for group in config['groups']:
        prompts = [config['prompts'][i] for i in group]
        classes = [config['classes'][i] for i in group]
        if name == 'dino':
            text = '. '.join(prompts) + '.'
            inputs = processor(images=image, text=text, return_tensors='pt').to(device)
            outputs = model(**inputs)
            result = processor.post_process_grounded_object_detection(
                outputs, inputs.input_ids, threshold=config['teacher_thresholds']['dino'],
                text_threshold=config['teacher_thresholds']['dino_text'], target_sizes=[image.size[::-1]])[0]
            detections += boxes_from_result(result, lambda label: canonical(label, prompts, classes), name, *image.size)
        elif name == 'owl':
            inputs = processor(images=image, text=[['a photo of a ' + p for p in prompts]], return_tensors='pt').to(device)
            outputs = model(**inputs)
            result = processor.post_process_object_detection(
                outputs, threshold=config['teacher_thresholds']['owl'], target_sizes=[image.size[::-1]])[0]
            detections += boxes_from_result(result, lambda label: classes[int(label)], name, *image.size)
        else:
            # Only provided class names are grounded; raw text is discarded and never printed/persisted.
            task = '<CAPTION_TO_PHRASE_GROUNDING>'
            inputs = processor(images=image, text=task + '. '.join(prompts) + '.', return_tensors='pt')
            inputs = {key: value.to(device=device, dtype=model.dtype if value.is_floating_point() else value.dtype)
                      for key, value in inputs.items()}
            generated = model.generate(**inputs, max_new_tokens=512, num_beams=1, do_sample=False)
            text = processor.batch_decode(generated, skip_special_tokens=False)[0]
            result = processor.post_process_generation(text, task=task, image_size=image.size)[task]
            for box, label in zip(result.get('bboxes', []), result.get('labels', [])):
                category = canonical(label, prompts, classes)
                if category is None:
                    continue
                x1, y1, x2, y2 = box
                box = [max(0, min(image.width, x1)), max(0, min(image.height, y1)),
                       max(0, min(image.width, x2)), max(0, min(image.height, y2))]
                if box[2] > box[0] and box[3] > box[1]:
                    detections.append({'class': category, 'box': [round(v, 2) for v in box],
                                       'score': None, 'teacher': name})
            del text, generated, result
    return detections


def run_teacher(private, root, name, config, models, *, output=None, frame_ids=None):
    """Run one teacher over the home's frames; `output`/`frame_ids` let callers keep the home's files untouched."""
    device = choose_device(torch)
    print(json.dumps({'stage': 'loading', 'teacher': name, 'device': device}), flush=True)
    path = models / name
    if path.is_symlink() or not path.is_dir():
        raise ValueError('ModelsFetchRequired')
    processor = AutoProcessor.from_pretrained(path, local_files_only=True)
    model_class = Florence2ForConditionalGeneration if name == 'florence' else AutoModelForZeroShotObjectDetection
    dtype = torch.float16 if name == 'florence' and device in ('mps', 'cuda') else torch.float32
    model = model_class.from_pretrained(path, local_files_only=True, dtype=dtype).to(device).eval()
    # Synthetic warm-up does not involve home pixels.
    synthetic = Image.new('RGB', (640, 480), '#dddddd')
    draw = ImageDraw.Draw(synthetic)
    draw.rectangle((50, 60, 200, 400), fill='#5599cc')
    fallback_ops = set()

    def run(image):
        # Suppress raw library output; retain only names of fallback operators.
        out = io.StringIO()
        with contextlib.redirect_stderr(out), contextlib.redirect_stdout(out), warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            with torch.inference_mode():
                detections = infer(name, processor, model, image, config, device)
            if device == 'mps':
                torch.mps.synchronize()
        for warning in caught:
            message = str(warning.message)
            if 'fallback' in message.lower() or 'fall back' in message.lower():
                ops = re.findall(r'aten::[A-Za-z0-9_.]+', message)
                for op in ops:
                    fallback_ops.add(op)
                    print(json.dumps({'stage': 'cpu_fallback', 'teacher': name, 'op': op}), flush=True)
        return detections

    run(synthetic)
    manifest = private.read_json(root / 'frames.json')
    output_path = private.path(output or root / f'teacher-{name}.json')
    # A fresh run avoids silently reusing predictions from a different model revision.
    state = {'teacher': name, 'device': device, 'precision': str(dtype), 'frames': {},
             'timings_s': [], 'classes': config['classes']}
    frames = [f for f in manifest['frames'] if frame_ids is None or f['id'] in frame_ids]
    total = len(frames)
    for frame in frames:
        if frame['id'] in state['frames']:
            continue
        image = Image.open(private.path(root / 'frames' / frame['file'])).convert('RGB')
        if device == 'mps':
            torch.mps.synchronize()
        started = time.perf_counter()
        boxes = run(image)
        elapsed = time.perf_counter() - started
        state['frames'][frame['id']] = boxes
        state['timings_s'].append(elapsed)
        state['cpu_fallback_ops'] = sorted(fallback_ops)
        private.write_json(output_path, state)
        image.close()
        completed = sum(f['id'] in state['frames'] for f in frames)
        if completed % 10 == 0 or completed == total:
            print(json.dumps({'stage': 'progress', 'teacher': name, 'completed': completed,
                              'total': total, 'last_frame_s': round(elapsed, 3)}), flush=True)
    private.write_json(output_path, state)
    run = None
    model = None
    processor = None
    gc.collect()
    if device == 'mps':
        torch.mps.empty_cache()


# Values can contain tensors or generated home text; only emit the exception type in cli.py.
