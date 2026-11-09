"""Pinned local YOLOX-S experiment; no downloader; optional pinned pretrained init (sha256-verified local file)."""

import importlib
import os
import subprocess
import sys
from pathlib import Path

from .head import make_head_class

PINNED_YOLOX_COMMIT = "6ddff48"
PROFILES = {
    "pilot": dict(epochs=40, batch_size=24, warmup_epochs=3, no_aug_epochs=5,
                  eval_interval=5, wall_clock_hours=3, workers=12,
                  multiscale_range=0, basic_lr_per_img=0.01 / 64),
    "full": dict(epochs=150, batch_size=24, warmup_epochs=3, no_aug_epochs=5,
                 eval_interval=5, wall_clock_hours=40, workers=12,
                 multiscale_range=3, basic_lr_per_img=0.01 / 64),
}


def load_yolox():
    """Load only the owner's existing checkout and verify its pinned revision."""
    root = Path(os.environ.get("RENODA_YOLOX_ROOT", "~/renoda/YOLOX")).expanduser().resolve()
    try:
        commit = subprocess.check_output(
            ["git", "-C", str(root), "rev-parse", "HEAD"], stderr=subprocess.DEVNULL,
            text=True).strip()
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RuntimeError("pinned local YOLOX checkout is unavailable") from exc
    if not commit.startswith(PINNED_YOLOX_COMMIT):
        raise RuntimeError("local YOLOX checkout does not match the pinned revision")
    if not (root / "yolox" / "__init__.py").is_file():
        raise RuntimeError("local YOLOX package is unavailable")
    sys.path.insert(0, str(root))
    module = importlib.import_module("yolox")
    if not Path(module.__file__).resolve().is_relative_to(root):
        raise RuntimeError("YOLOX was already imported from a different source")
    return module


def model_ema(model, decay=0.9998):
    load_yolox()
    return importlib.import_module("yolox.utils").ModelEMA(model, decay=decay)


def build_experiment(num_classes, profile="pilot", input_size=(640, 640), bg_cls_weight=None):
    if profile not in PROFILES:
        raise ValueError("unknown training profile")
    if num_classes <= 0:
        raise ValueError("num_classes must be positive")
    load_yolox()
    base = importlib.import_module("yolox.exp").Exp
    models = importlib.import_module("yolox.models")
    import torch

    class Experiment(base):
        def __init__(self):
            super().__init__()
            settings = PROFILES[profile]
            self.depth, self.width = 0.33, 0.50
            self.num_classes = num_classes
            self.input_size = tuple(input_size)
            self.test_size = tuple(input_size)
            self.max_epoch = settings["epochs"]
            self.warmup_epochs = settings["warmup_epochs"]
            self.no_aug_epochs = settings["no_aug_epochs"]
            self.eval_interval = settings["eval_interval"]
            self.basic_lr_per_img = settings["basic_lr_per_img"]
            self.data_num_workers = settings["workers"]
            self.multiscale_range = settings["multiscale_range"]
            self.momentum = 0.9
            self.weight_decay = 5e-4
            self.scheduler = "yoloxwarmcos"
            self.warmup_lr = 0.0
            self.min_lr_ratio = 0.05
            self.ema = True
            self.mixup_prob = 0.0
            self.enable_mixup = False
            self.degrees = self.shear = 0.0
            self.profile = dict(settings)

        def get_model(self):
            if not hasattr(self, "model"):
                channels = [256, 512, 1024]
                backbone = models.YOLOPAFPN(self.depth, self.width, in_channels=channels,
                                          act=self.act)
                head = make_head_class(models.YOLOXHead)(
                    self.num_classes, self.width, in_channels=channels,
                    act=self.act, bg_cls_weight=bg_cls_weight)
                self.model = models.YOLOX(backbone, head)
                for module in self.model.modules():
                    if isinstance(module, torch.nn.BatchNorm2d):
                        module.eps, module.momentum = 1e-3, 0.03
                self.model.head.initialize_biases(1e-2)
            return self.model

    return Experiment()
