"""CPU, synthetic loss contract tests against a minimal dev-only YOLOX API."""

import math
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import torch
import torch.nn.functional as F

from renoda_train.exp import PROFILES, build_experiment, load_yolox
from renoda_train.head import make_head_class


class FakeHead(torch.nn.Module):
    """Only API shape/assignment fixture, not a vendored YOLOX implementation."""

    def __init__(self, num_classes=3, *args, **kwargs):
        super().__init__()
        self.num_classes = num_classes
        self.use_l1 = False
        self.iou_loss = lambda prediction, target: (prediction - target).square().sum(-1)
        self.l1_loss = torch.nn.L1Loss(reduction="none")
        self.assignments_seen = []

    def get_assignments(self, batch_idx, num_gt, total_num_anchors,
                        gt_bboxes_per_image, gt_classes, bboxes_preds_per_image,
                        expanded_strides, x_shifts, y_shifts, cls_preds, bbox_preds,
                        obj_preds, labels, imgs):
        self.assignments_seen.append(gt_bboxes_per_image.clone())
        centres = torch.stack(((x_shifts[0] + .5) * expanded_strides[0],
                               (y_shifts[0] + .5) * expanded_strides[0]), -1)
        chosen = {}
        for gt_index, gt in enumerate(gt_bboxes_per_image):
            distance = (centres - gt[:2]).abs()
            candidates = (distance < 1.5 * expanded_strides[0, :, None]).all(-1)
            for anchor in distance.square().sum(-1).argsort().tolist():
                if candidates[anchor] and anchor not in chosen:
                    chosen[anchor] = gt_index
                    break
        fg = torch.tensor([anchor in chosen for anchor in range(total_num_anchors)])
        indices = torch.tensor([chosen[anchor] for anchor in sorted(chosen)], dtype=torch.long)
        return gt_classes[indices], fg, torch.full((len(indices),), .75), indices, len(indices)

    def get_l1_target(self, target, gt, stride, x_shifts, y_shifts):
        target[:, :2] = gt[:, :2] / stride[:, None] - torch.stack((x_shifts, y_shifts), -1)
        target[:, 2:] = torch.log(gt[:, 2:] / stride[:, None] + 1e-8)
        return target


def batch(classes=3, exhaustive=None, ignores=(), targets=None):
    if exhaustive is None:
        exhaustive = [1] * classes
    if targets is None:
        targets = [[0, 0, 0, 8, 8]]
    labels = torch.tensor(targets, dtype=torch.float32).reshape(1, -1, 5)
    return dict(
        labels=labels,
        zones=torch.tensor([[[0, 0, 32, 8, *exhaustive]]], dtype=torch.float32),
        zone_counts=torch.tensor([1]),
        ignores=torch.tensor(ignores, dtype=torch.float32).reshape(1, -1, 5),
        ignore_counts=torch.tensor([len(ignores)]), target_counts=torch.tensor([len(targets)]))


def loss(head, metadata, outputs=None):
    head.set_mask_metadata(metadata)
    if outputs is None:
        outputs = torch.zeros((1, 4, 5 + head.num_classes), requires_grad=True)
    strides = [torch.full((1, 4), 8.)]
    shifts = [torch.arange(4).reshape(1, 4).float()]
    zero_y = [torch.zeros(1, 4)]
    values = head.get_losses(None, shifts, zero_y, strides, metadata["labels"],
                             outputs, [torch.zeros(1, 4, 4, requires_grad=True)],
                             outputs.dtype)
    return values, outputs


def test_all_exhaustive_matches_original_terms_plus_background():
    """Original YOLOX BCE/IoU arithmetic oracle; assignment API is synthetic."""
    head = make_head_class(FakeHead)(3)
    values, outputs = loss(head, batch())
    obj_target = torch.tensor([[[1.], [0.], [0.], [0.]]])
    original_obj = F.binary_cross_entropy_with_logits(outputs[..., 4:5], obj_target, reduction="sum")
    original_cls = F.binary_cross_entropy_with_logits(
        outputs[0, :1, 5:], torch.tensor([[.75, 0., 0.]]), reduction="sum")
    original_iou = (outputs[0, 0, :4] - torch.tensor([4., 4., 8., 8.])).square().sum()
    background = F.binary_cross_entropy_with_logits(
        outputs[0, 1:, 5:], torch.zeros(3, 3), reduction="sum") / 3
    assert torch.equal(values[1], 5 * original_iou)
    assert torch.equal(values[2], original_obj)
    torch.testing.assert_close(values[3], original_cls)
    torch.testing.assert_close(values[0], 5 * original_iou + original_obj + original_cls + background)
    torch.testing.assert_close(head.last_loss_stats["loss_bg"], background)
    assert values[5] == 1
    assert head.last_loss_stats["masked_obj_fraction"] == 0


def test_partial_zone_masked_nan_logits_have_exact_zero_gradients():
    head = make_head_class(FakeHead)(3)
    outputs = torch.zeros(1, 4, 8)
    outputs[0, 1:, 4] = float("nan")
    outputs[0, :, 6:] = float("nan")
    outputs.requires_grad_()
    values, outputs = loss(head, batch(exhaustive=[1, 0, 0]), outputs)
    assert torch.isfinite(values[0])
    values[0].backward()
    assert torch.equal(outputs.grad[0, 1:, 4], torch.zeros(3))
    assert torch.equal(outputs.grad[0, :, 6:], torch.zeros(4, 2))
    assert torch.isfinite(outputs.grad).all()
    assert outputs.grad[0, 0, 5] != 0
    assert outputs.grad[0, 1:, 5].count_nonzero() == 3


def test_foreground_positive_always_wins_over_null_ignore():
    head = make_head_class(FakeHead)(3)
    values, outputs = loss(head, batch(exhaustive=[0, 0, 0], ignores=[[0, 0, 32, 8, -1]]))
    values[0].backward()
    assert outputs.grad[0, 0, 4] != 0
    assert outputs.grad[0, 0, 5] != 0
    assert outputs.grad[0, 0, 6:].count_nonzero() == 0
    assert outputs.grad[0, 1:, 4:].count_nonzero() == 0


def test_class_specific_ignore_masks_fg_negative_and_all_background_classes():
    head = make_head_class(FakeHead)(3)
    values, outputs = loss(head, batch(ignores=[[0, 0, 32, 8, 1]]))
    values[0].backward()
    assert outputs.grad[0, 0, 6] == 0
    assert outputs.grad[0, 0, 7] != 0
    assert outputs.grad[0, 1:, 4:].count_nonzero() == 0


def test_unassigned_anchors_inside_gt_are_not_class_background_negatives():
    head = make_head_class(FakeHead)(3)
    values, outputs = loss(head, batch(targets=[[0, 0, 0, 24, 8]]))
    values[0].backward()
    # Centre x=12 is matched; x=4 and x=20 are inside the real box too.
    assert outputs.grad[0, 0, 5] == 0
    assert outputs.grad[0, 2, 5] == 0
    assert outputs.grad[0, 3, 5] != 0
    assert outputs.grad[0, 0, 6] != 0


def test_anchor_centres_and_xyxy_conversion_reach_assignment_unchanged():
    head = make_head_class(FakeHead)(3)
    loss(head, batch(targets=[[2, 16, 0, 24, 8]]))
    assert torch.equal(head.assignments_seen[0], torch.tensor([[20., 4., 8., 8.]]))
    assert head.last_loss_stats["num_fg"] == 1


def test_empty_labels_padding_and_missing_zones_are_finite():
    head = make_head_class(FakeHead)(3)
    data = batch(targets=[])
    data["zone_counts"][0] = 0
    values, outputs = loss(head, data)
    assert torch.isfinite(values[0])
    assert values[0] == 0
    values[0].backward()
    assert outputs.grad.count_nonzero() == 0


@pytest.mark.parametrize('num_classes', [48, 58, 61])
def test_zone_membership_and_independent_class_bits(num_classes):
    head = make_head_class(FakeHead)(num_classes)
    data = batch(num_classes, targets=[], exhaustive=[0] * (num_classes - 1) + [1])
    data["zones"][0, 0, 2] = 16
    values, outputs = loss(head, data)
    values[0].backward()
    assert outputs.grad[0, :2, 5 + num_classes - 1].count_nonzero() == 2
    assert outputs.grad[0, :, 5:5 + num_classes - 1].count_nonzero() == 0
    assert outputs.grad[0, 2:].count_nonzero() == 0


def test_three_bit_zone_teaches_nothing_about_the_other_85_classes():
    """A Commons TRAIN image (exhaustive [86,87,88] only): no class loss, no objectness background, for classes 1-85."""
    head = make_head_class(FakeHead)(88)
    scope = [0] * 85 + [1, 1, 1]
    for targets in ([], [[85, 0, 0, 8, 8]]):
        values, outputs = loss(head, batch(88, targets=targets, exhaustive=scope))
        values[0].backward()
        assert outputs.grad[..., 5:5 + 85].count_nonzero() == 0
        assert outputs.grad[..., 5 + 85:].count_nonzero() > 0
        if not targets:
            assert outputs.grad[..., 4].count_nonzero() == 0  # no objectness negatives either


def test_explicit_counts_ignore_padded_targets_and_regions():
    head = make_head_class(FakeHead)(3)
    data = batch()
    data["labels"] = torch.cat([data["labels"], torch.ones(1, 75, 5)], 1)
    data["ignores"] = torch.tensor([[[0, 0, 32, 8, -1]]], dtype=torch.float32)
    values, outputs = loss(head, data)
    values[0].backward()
    assert head.last_loss_stats["num_fg"] == 1
    assert outputs.grad[0, 1:, 4].count_nonzero() == 3


def test_l1_and_configurable_background_scale():
    head = make_head_class(FakeHead)(3, bg_cls_weight=0)
    head.use_l1 = True
    values, _ = loss(head, batch())
    assert head.last_loss_stats["loss_bg"] == 0
    assert values[4] > 0


def test_metadata_required_for_every_forward_and_targets_stay_float32():
    head = make_head_class(FakeHead)(3)
    data = batch()
    loss(head, data)
    with pytest.raises(RuntimeError, match="metadata"):
        head.get_losses(None, [], [], [], data["labels"], torch.zeros(1, 4, 8), [], torch.float32)
    data["labels"] = data["labels"].half()
    with pytest.raises(ValueError, match="float32"):
        loss(head, data)


def test_wrong_zone_format_refused():
    data = batch()
    data["zones"] = torch.zeros(1, 1, 5)
    with pytest.raises(ValueError, match="one exhaustive bit"):
        loss(make_head_class(FakeHead)(3), data)


@pytest.mark.parametrize("weight", [-1, float("nan"), float("inf")])
def test_invalid_background_weight_refused(weight):
    with pytest.raises(ValueError, match="finite and nonnegative"):
        make_head_class(FakeHead)(3, bg_cls_weight=weight)


def test_masks_cannot_be_half_precision_and_counts_cannot_exceed_padding():
    data = batch()
    data["zones"] = data["zones"].half()
    with pytest.raises(ValueError, match="float32"):
        loss(make_head_class(FakeHead)(3), data)
    data = batch()
    data["target_counts"][0] = 2
    with pytest.raises(ValueError, match="counts"):
        loss(make_head_class(FakeHead)(3), data)


def test_profiles_and_pinned_checkout_guard(monkeypatch, tmp_path):
    assert PROFILES["pilot"]["epochs"] == 40
    assert PROFILES["full"]["wall_clock_hours"] == 40
    monkeypatch.setenv("RENODA_YOLOX_ROOT", str(tmp_path))
    with patch("renoda_train.exp.subprocess.check_output", return_value="badcommit"):
        with pytest.raises(RuntimeError, match="pinned revision"):
            load_yolox()
    with pytest.raises(ValueError, match="profile"):
        build_experiment(3, profile="unknown")


@pytest.mark.parametrize('num_classes', [48, 58, 61])
def test_build_experiment_uses_random_yolox_s_and_original_optimizer_scheduler(num_classes):
    class BaseExp:
        act = "silu"

        def get_optimizer(self, batch_size):
            return ("original optimizer", batch_size)

        def get_lr_scheduler(self, lr, iters_per_epoch):
            return ("original scheduler", lr, iters_per_epoch)

    class Head(FakeHead):
        def initialize_biases(self, probability):
            self.bias_probability = probability

    class Model(torch.nn.Module):
        def __init__(self, backbone, head):
            super().__init__()
            self.backbone, self.head = backbone, head

    modules = {"yolox.exp": SimpleNamespace(Exp=BaseExp), "yolox.models": SimpleNamespace(
        YOLOPAFPN=lambda depth, width, **kwargs: torch.nn.Identity(), YOLOXHead=Head, YOLOX=Model)}
    with patch("renoda_train.exp.load_yolox"), patch(
            "renoda_train.exp.importlib.import_module", side_effect=modules.__getitem__):
        experiment = build_experiment(num_classes)
        model = experiment.get_model()
    assert model is experiment.get_model()
    assert experiment.depth == .33 and experiment.width == .5
    assert model.head.num_classes == num_classes
    assert model.head.bg_cls_weight == 1 / num_classes
    assert model.head.bias_probability == .01
    assert experiment.get_optimizer(24) == ("original optimizer", 24)
    assert experiment.get_lr_scheduler(.001, 100) == ("original scheduler", .001, 100)


@pytest.mark.skipif(not torch.cuda.is_available() or not Path(os.environ.get(
    "RENODA_YOLOX_ROOT", "~/renoda/YOLOX")).expanduser().is_dir(),
    reason="requires owner's pinned YOLOX checkout and CUDA; orchestrator smoke test")
def test_real_yolox_cuda_loss_adapter():
    experiment = build_experiment(3)
    head = experiment.get_model().head.cuda()
    data = {key: value.cuda() for key, value in batch().items()}
    head.set_mask_metadata(data)
    # Actual full-model feature dimensions and real SimOTA are exercised on server.
    image = torch.zeros(1, 3, 64, 64, device="cuda")
    output = experiment.get_model().cuda()(image, data["labels"])
    assert math.isfinite(float(output["total_loss"]))
