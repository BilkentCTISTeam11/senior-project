"""Export loading and axis-aligned augmentation; mask metadata never leaves a sample.

Samples contain BGR HWC uint8 images (raw), or CHW float32 images (transformed),
targets N x 5 (class, xyxy), zones Z x (4+C) (xyxy, exhaustive indicators),
and ignores I x 5 (xyxy, class; -1 means all classes). Coordinates remain pixels.
"""

import hashlib
import json
import math
import re
from pathlib import Path

import cv2
import numpy as np
import torch
from renoda_data.privacy import PrivacyError
from torch.utils.data import Dataset, Sampler


def _array(rows, columns):
    result = np.asarray(rows, dtype=np.float32).reshape(-1, columns)
    if not np.isfinite(result).all():
        raise ValueError('InvalidCoordinates')
    return result


def _copy(sample):
    return {key: value.copy() if isinstance(value, np.ndarray) else value
            for key, value in sample.items()}


def _safe_public(path, root):
    path, root = Path(path), Path(root).expanduser().absolute()
    if not path.is_absolute() or not path.is_relative_to(root):
        raise PrivacyError('OutsidePublicRoot')
    if any(p.is_symlink() for p in (path, *path.parents)):
        raise PrivacyError('SymlinkPath')
    if not path.is_file() or not root.is_dir():
        raise PrivacyError('MissingPublicImage')
    if not path.resolve().is_relative_to(root.resolve()):
        raise PrivacyError('OutsidePublicRoot')
    return path


def _rect(value):
    if len(value) != 4:
        raise ValueError('InvalidRectangle')
    result = np.asarray(value, dtype=np.float32)
    if not np.isfinite(result).all() or result[2] <= result[0] or result[3] <= result[1]:
        raise ValueError('InvalidRectangle')
    return result.tolist()


class ExportDataset(Dataset):
    """Load guarded COCO + extensions. Evaluation returns unaugmented raw samples.

    ``public_root`` explicitly selects the public images directory; its default is
    the existing data-tool location. ``max_labels=None`` means no label cap.
    ``transform`` can replace train_transform and accepts (sample, input_size).
    ``payload`` (in-memory COCO dict, never written) replaces the annotation file's contents; the path is
    still required and guarded, and every image goes through the same source checks.
    """

    def __init__(self, private, annotation_path, *, training=True, allow_eval=False,
                 input_size=(640, 640), mosaic=False, seed=0, transform=None,
                 max_labels=None, public_root='~/renoda/data/public/images', payload=None):
        self.private = private
        self.annotation_path = private.path(annotation_path)
        relative = self.annotation_path.relative_to(private.root)
        if not relative.parts or relative.parts[0] not in ('exports', 'eval'):
            raise PrivacyError('ExportPathRequired')
        if relative.parts[0] == 'eval' and (training or not allow_eval):
            raise PrivacyError('EvaluationForbidden')
        self.training, self.allow_eval = training, allow_eval
        self._commons_train_dir = None  # set once, on the first commons-train image
        self.input_size = _size(input_size)
        self.mosaic = bool(mosaic)
        self.seed, self.epoch = seed, 0
        self.transform, self.max_labels = transform, max_labels
        self.public_root = public_root
        if payload is None:
            payload = json.loads(self.annotation_path.read_text())
        self.coco = payload
        categories = payload['categories']
        self.categories = categories
        self.category_ids = [c['id'] for c in categories]
        if (not categories or len(set(self.category_ids)) != len(categories)
                or any(type(c) is not int or c < 1 for c in self.category_ids)):
            raise ValueError('InvalidCategories')
        self.category_map = {value: index for index, value in enumerate(self.category_ids)}
        self.num_classes = len(categories)
        self.images = payload['images']
        if len({i['id'] for i in self.images}) != len(self.images):
            raise ValueError('DuplicateImage')
        image_ids = {i['id'] for i in self.images}
        self.annotations = {image_id: [] for image_id in image_ids}
        for annotation in payload['annotations']:
            if annotation['image_id'] not in self.annotations:
                raise ValueError('UnknownAnnotationImage')
            if annotation['category_id'] not in self.category_map:
                raise ValueError('UnknownCategory')
            self.annotations[annotation['image_id']].append(annotation)
        # Validate every source before a loader worker decodes any pixels.
        for image in self.images:
            self._image_path(image)
            if any(type(image[k]) is not int or image[k] <= 0 for k in ('width', 'height')):
                raise ValueError('InvalidImageSize')
            if any(c not in self.category_map for c in image['exhaustive_category_ids']):
                raise ValueError('UnknownCategory')

    def _image_path(self, image):
        candidate = Path(image['file_name'])
        if not candidate.is_absolute():
            raise PrivacyError('AbsoluteImageRequired')
        if image['source'] == 'owner':
            path = self.private.path(candidate)
            relative = path.relative_to(self.private.root)
            if 'eval' in relative.parts and (self.training or not self.allow_eval):
                raise PrivacyError('EvaluationForbidden')
            if not path.is_file():
                raise PrivacyError('MissingOwnerImage')
            return path
        if image['source'] == 'commons':
            # Commons holdout images are evaluation-only, and only inside their own eval/<name>/images.
            relative = self.annotation_path.relative_to(self.private.root)
            if self.training or not self.allow_eval or relative.parts[0] != 'eval':
                raise PrivacyError('EvaluationForbidden')
            path = self.private.path(candidate)
            if path.parent != self.private.path(self.annotation_path.parent / 'images') or not path.is_file():
                raise PrivacyError('CommonsImageOutsideHoldout')
            return path
        if image['source'] == 'commons-train':
            return self._commons_train_path(candidate)
        if image['source'] not in ('openimages', 'lvis'):
            raise ValueError('UnknownImageSource')
        return _safe_public(candidate, self.public_root)

    def _declare_commons_train(self):
        """Validate the Commons TRAIN declaration ONCE and return the only allowed image folder.

        Allowed only for training, from exports/<x>/train.json whose export.json names the frozen set, records
        the labels.json sha256 of private/public-labelled/<name> (and, if present, the sha256 of train.json).
        """
        relative = self.annotation_path.relative_to(self.private.root)
        if (not self.training or len(relative.parts) != 3 or relative.parts[0] != 'exports'
                or relative.parts[2] != 'train.json'):
            raise PrivacyError('CommonsTrainForbidden')
        try:
            declared = json.loads((self.annotation_path.parent / 'export.json').read_text())['commons_train']
            name, labels_sha = declared['name'], declared['labels_sha256']
            if (not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', name)
                    or not isinstance(labels_sha, str)):
                raise ValueError
            folder = self.private.path(self.private.root / 'public-labelled' / name)
            if hashlib.sha256((folder / 'labels.json').read_bytes()).hexdigest() != labels_sha:
                raise ValueError
            train_sha = json.loads((self.annotation_path.parent / 'export.json').read_text()).get('train_sha256')
            if train_sha is not None and hashlib.sha256(self.annotation_path.read_bytes()).hexdigest() != train_sha:
                raise ValueError
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            raise PrivacyError('CommonsTrainNotDeclared') from None
        return self.private.path(folder / 'images')

    def _commons_train_path(self, candidate):
        if self._commons_train_dir is None:
            self._commons_train_dir = self._declare_commons_train()
        path = self.private.path(candidate)
        if path.parent != self._commons_train_dir or not path.is_file():
            raise PrivacyError('CommonsTrainImageOutsideLabelled')
        return path

    def __len__(self):
        return len(self.images)

    def set_epoch(self, epoch):
        self.epoch = int(epoch)

    def raw(self, index):
        metadata = self.images[index]
        image = cv2.imread(str(self._image_path(metadata)),
                           cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if image is None or image.shape[:2] != (metadata['height'], metadata['width']):
            raise ValueError('DecodedImageShapeMismatch')
        targets, ignores = [], []
        for annotation in self.annotations[metadata['id']]:
            x, y, w, h = annotation['bbox']
            box = _rect([x, y, x + w, y + h])
            category = self.category_map[annotation['category_id']]
            if annotation.get('iscrowd', 0):
                ignores.append([*box, category])
            else:
                targets.append([category, *box])
        for region in metadata['ignore_regions']:
            category = region['category_id']
            if category is not None and category not in self.category_map:
                raise ValueError('UnknownCategory')
            ignores.append([*_rect(region['bbox']),
                            -1 if category is None else self.category_map[category]])
        exhaustive = [float(c in metadata['exhaustive_category_ids']) for c in self.category_ids]
        return dict(image=image, targets=_array(targets, 5),
                    zones=_array([[0, 0, metadata['width'], metadata['height'], *exhaustive]],
                                 4 + self.num_classes),
                    ignores=_array(ignores, 5), image_id=metadata['id'],
                    original_size=(metadata['height'], metadata['width']), ratio=1.0)

    def __getitem__(self, index):
        sample = self.raw(index)
        if not self.training:
            return sample
        # Per-index/per-epoch streams do not depend on worker scheduling.
        rng = np.random.default_rng(np.random.SeedSequence([self.seed, self.epoch, index]))
        if self.mosaic and len(self):
            indices = [index, *rng.integers(0, len(self), size=3).tolist()]
            sample = mosaic_samples([sample, *(self.raw(i) for i in indices[1:])],
                                    self.input_size, rng=rng, max_labels=self.max_labels)
        if self.transform is not None:
            return self.transform(sample, self.input_size)
        return train_transform(sample, self.input_size, rng=rng, max_labels=self.max_labels)


def _size(size):
    size = tuple(size)
    if len(size) != 2 or any(type(v) is not int or v <= 0 for v in size):
        raise ValueError('InvalidInputSize')
    return size


def _geometry(sample, sx, sy, dx, dy, bounds, *, max_labels=None):
    """Transform and tile-clip all rectangles, retaining dropped boxes as ignores."""
    result = _copy(sample)
    left, top, right, bottom = bounds

    def transform(rows, start=0):
        rows = rows.copy()
        rects = rows[:, start:start + 4]
        rects[:, [0, 2]] = rects[:, [0, 2]] * sx + dx
        rects[:, [1, 3]] = rects[:, [1, 3]] * sy + dy
        areas = np.maximum(0, rects[:, 2] - rects[:, 0]) * np.maximum(0, rects[:, 3] - rects[:, 1])
        rects[:, [0, 2]] = np.clip(rects[:, [0, 2]], left, right)
        rects[:, [1, 3]] = np.clip(rects[:, [1, 3]], top, bottom)
        return rows, areas

    targets, original_areas = transform(sample['targets'], 1)
    wh = targets[:, 3:5] - targets[:, 1:3]
    area = np.maximum(0, wh[:, 0]) * np.maximum(0, wh[:, 1])
    visible = np.divide(area, original_areas, out=np.zeros_like(area), where=original_areas > 0)
    keep = (wh > 2).all(axis=1) & (visible >= .25)
    if max_labels is not None:
        if type(max_labels) is not int or max_labels < 0:
            raise ValueError('InvalidLabelCap')
        keep[np.flatnonzero(keep)[max_labels:]] = False
    dropped = targets[(~keep) & (area > 0)]
    result['targets'] = targets[keep]
    ignores, _ = transform(sample['ignores'])
    ignores = np.concatenate((ignores, dropped[:, [1, 2, 3, 4, 0]]))
    result['ignores'] = ignores[(ignores[:, 2] > ignores[:, 0]) & (ignores[:, 3] > ignores[:, 1])]
    zones, _ = transform(sample['zones'])
    result['zones'] = zones[(zones[:, 2] > zones[:, 0]) & (zones[:, 3] > zones[:, 1])]
    return result


def letterbox(sample, input_size):
    """Aspect-preserving resize, 114 bottom/right padding, CHW float32 BGR."""
    height, width = _size(input_size)
    source_h, source_w = sample['image'].shape[:2]
    ratio = min(height / source_h, width / source_w)
    new_h, new_w = max(1, int(source_h * ratio)), max(1, int(source_w * ratio))
    # OpenCV's integer output shape determines the actual coordinate mapping.
    result = _geometry(sample, new_w / source_w, new_h / source_h, 0, 0,
                       (0, 0, new_w, new_h))
    image = np.full((height, width, 3), 114, dtype=np.uint8)
    image[:new_h, :new_w] = cv2.resize(sample['image'], (new_w, new_h))
    result['image'] = np.ascontiguousarray(image.transpose(2, 0, 1), dtype=np.float32)
    result['ratio'] = ratio
    result['scale_xy'] = (new_w / source_w, new_h / source_h)
    return result


def train_transform(sample, input_size, *, flip_probability=.5, hsv=True,
                    rng=None, max_labels=None):
    """Flip/HSV including empty samples, then letterbox; no fixed label cap."""
    rng = np.random.default_rng() if rng is None else rng
    result = _copy(sample)
    if rng.random() < flip_probability:
        width = result['image'].shape[1]
        result['image'] = result['image'][:, ::-1].copy()
        for name, start in (('targets', 1), ('zones', 0), ('ignores', 0)):
            boxes = result[name][:, start:start + 4]
            boxes[:, [0, 2]] = width - boxes[:, [2, 0]]
    if hsv:
        image = cv2.cvtColor(result['image'], cv2.COLOR_BGR2HSV).astype(np.float32)
        gains = rng.uniform(-1, 1, 3) * np.array([5, 30, 30])
        image[:, :, 0] = (image[:, :, 0] + gains[0]) % 180
        image[:, :, 1:] = np.clip(image[:, :, 1:] + gains[1:], 0, 255)
        result['image'] = cv2.cvtColor(image.astype(np.uint8), cv2.COLOR_HSV2BGR)
    height, width = result['image'].shape[:2]
    result = _geometry(result, 1, 1, 0, 0, (0, 0, width, height), max_labels=max_labels)
    return letterbox(result, input_size)


def mosaic_samples(samples, input_size, *, rng=None, max_labels=None):
    """Four randomly scaled tiles, anchored around a translated mosaic centre.

    Every rectangle is clipped to its own visible tile, including before the final
    crop. Areas outside tile zones remain ineligible for background negatives.
    """
    if len(samples) != 4:
        raise ValueError('FourMosaicSamplesRequired')
    rng = np.random.default_rng() if rng is None else rng
    height, width = _size(input_size)
    cy, cx = int(rng.uniform(.25, .75) * height), int(rng.uniform(.25, .75) * width)
    canvas = np.full((height, width, 3), 114, dtype=np.uint8)
    parts = []
    for i, sample in enumerate(samples):
        sh, sw = sample['image'].shape[:2]
        scale = min(height / sh, width / sw) * float(rng.uniform(.5, 1.5))
        rh, rw = max(1, int(sh * scale)), max(1, int(sw * scale))
        x, y = (cx - rw if i % 2 == 0 else cx), (cy - rh if i < 2 else cy)
        left, top, right, bottom = max(0, x), max(0, y), min(width, x + rw), min(height, y + rh)
        if right <= left or bottom <= top:
            continue
        resized = cv2.resize(sample['image'], (rw, rh))
        canvas[top:bottom, left:right] = resized[top-y:bottom-y, left-x:right-x]
        parts.append(_geometry(sample, rw / sw, rh / sh, x, y, (left, top, right, bottom)))
    result = _copy(samples[0])
    result['image'] = canvas
    result['image_ids'] = [sample['image_id'] for sample in samples]
    for name in ('targets', 'zones', 'ignores'):
        result[name] = np.concatenate([part[name] for part in parts])
    return _geometry(result, 1, 1, 0, 0, (0, 0, width, height), max_labels=max_labels)


def collate(batch):
    """Per-batch padding; counts delimit all padding, including masks."""
    if not batch:
        raise ValueError('EmptyBatch')
    result = {'images': torch.from_numpy(np.stack([s['image'] for s in batch])).float(),
              'image_ids': [s['image_id'] for s in batch]}
    if result['images'].ndim != 4 or result['images'].shape[1] != 3:
        raise ValueError('TransformedImagesRequired')
    for name, count_name in (('targets', 'target_counts'), ('zones', 'zone_counts'),
                             ('ignores', 'ignore_counts')):
        counts = [len(s[name]) for s in batch]
        padded = torch.zeros((len(batch), max(counts), batch[0][name].shape[1]), dtype=torch.float32)
        for index, sample in enumerate(batch):
            padded[index, :counts[index]] = torch.from_numpy(sample[name])
        result[name] = padded
        result[count_name] = torch.tensor(counts, dtype=torch.long)
    return result


def dynamic_rescale_batch(batch, size):
    """Return a multiscale batch with float32 pixel-coordinate metadata."""
    height, width = _size(size)
    old_h, old_w = batch['images'].shape[-2:]
    result = dict(batch)
    result['images'] = torch.nn.functional.interpolate(batch['images'].float(), size=(height, width),
                                                      mode='bilinear', align_corners=False)
    for name, start in (('targets', 1), ('zones', 0), ('ignores', 0)):
        result[name] = batch[name].float().clone()
        result[name][..., start:start + 4] *= result[name].new_tensor(
            [width / old_w, height / old_h, width / old_w, height / old_h])
    return result


class RepeatFactorSampler(Sampler):
    """LVIS image-frequency repeat factors, deterministic stochastic rounding."""

    def __init__(self, dataset, threshold=.001, seed=0):
        if not math.isfinite(threshold) or threshold <= 0 or not len(dataset):
            raise ValueError('InvalidRepeatSampling')
        self.seed, self.epoch = seed, 0
        image_classes = [set(a['category_id'] for a in dataset.annotations[i['id']]
                             if not a.get('iscrowd', 0)) for i in dataset.images]
        frequency = {c: sum(c in cs for cs in image_classes) / len(dataset)
                     for c in dataset.category_ids}
        self.repeat_factors = np.asarray([
            max([1.0, *(math.sqrt(threshold / frequency[c]) for c in classes)])
            for classes in image_classes], dtype=np.float64)
        self.stats = {'images': len(dataset), 'expected_samples': float(self.repeat_factors.sum()),
                      'max_repeat': float(self.repeat_factors.max())}

    def set_epoch(self, epoch):
        self.epoch = int(epoch)

    def _indices(self):
        rng = np.random.default_rng(np.random.SeedSequence([self.seed, self.epoch]))
        whole = np.floor(self.repeat_factors).astype(int)
        repeats = whole + (rng.random(len(whole)) < self.repeat_factors - whole)
        indices = np.repeat(np.arange(len(whole)), repeats)
        rng.shuffle(indices)
        self.stats['sampled_images'] = len(indices)
        return indices.tolist()

    def __iter__(self):
        return iter(self._indices())

    def __len__(self):
        return len(self._indices())
