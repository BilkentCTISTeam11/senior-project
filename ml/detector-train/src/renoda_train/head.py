"""YOLOX loss adapter. No YOLOX import occurs until the experiment is built."""

import inspect
import math

import torch
import torch.nn.functional as F


def _inside(centres, boxes):
    return ((centres[:, None] >= boxes[None, :, :2])
            & (centres[:, None] < boxes[None, :, 2:4])).all(-1)


def make_head_class(base):
    """Subclass the installed, pinned YOLOXHead without modifying its assignment."""

    class IgnoreAwareYOLOXHead(base):
        def __init__(self, *args, bg_cls_weight=None, **kwargs):
            super().__init__(*args, **kwargs)
            self.bg_cls_weight = (1 / self.num_classes if bg_cls_weight is None
                                  else bg_cls_weight)
            if not math.isfinite(self.bg_cls_weight) or self.bg_cls_weight < 0:
                raise ValueError("background classification weight must be finite and nonnegative")
            self._mask_metadata = None
            self.last_loss_stats = {}

        def set_mask_metadata(self, batch):
            self._mask_metadata = {key: batch[key] for key in (
                "zones", "zone_counts", "ignores", "ignore_counts", "target_counts")}
            for key in ("zones", "ignores"):
                if batch[key].dtype != torch.float32:
                    raise ValueError("mask metadata must remain float32")

        def _masks(self, centres, labels, fg_masks, device):
            meta = self._mask_metadata
            if meta is None:
                raise RuntimeError("mask metadata must be set for each training batch")
            object_masks, class_masks, background_masks = [], [], []
            for index, foreground in enumerate(fg_masks):
                zones = meta["zones"][index, :int(meta["zone_counts"][index])].to(device)
                ignores = meta["ignores"][index, :int(meta["ignore_counts"][index])].to(device)
                if zones.shape[-1] != 4 + self.num_classes:
                    raise ValueError("zones must carry one exhaustive bit per class")
                in_zones = _inside(centres, zones[:, :4])
                exhaustive = (in_zones[:, :, None]
                              & zones[None, :, 4:].bool()).any(1)
                fully_exhaustive = (in_zones & zones[:, 4:].bool().all(-1)).any(1)
                in_ignores = _inside(centres, ignores[:, :4])
                any_ignore = in_ignores.any(1)
                ignored_classes = (in_ignores[:, :, None] & (
                    (ignores[None, :, 4:5] == -1)
                    | (ignores[None, :, 4:5]
                       == torch.arange(self.num_classes, device=device)))).any(1)
                # An assigned real box wins over ignores (spec rule 1 first sentence).
                object_masks.append(foreground | (fully_exhaustive & ~any_ignore))
                # A null/all-class ignore also masks every non-target FG class;
                # intentionally stricter than rule 2's class-specific wording.
                class_masks.append(exhaustive & ~ignored_classes)
                targets = labels[index, :int(meta["target_counts"][index])]
                gt_interior = torch.zeros_like(exhaustive)
                if len(targets):
                    in_targets = _inside(centres, targets[:, 1:5])
                    classes = F.one_hot(targets[:, 0].long(), self.num_classes).bool()
                    gt_interior = (in_targets[:, :, None] & classes[None]).any(1)
                background_masks.append(exhaustive & ~gt_interior
                                        & (~foreground & ~any_ignore)[:, None])
            return (torch.stack(object_masks), torch.stack(class_masks),
                    torch.stack(background_masks))

        def get_losses(self, imgs, x_shifts, y_shifts, expanded_strides, labels,
                       outputs, origin_preds, dtype):
            meta = self._mask_metadata
            if meta is None or len(meta["target_counts"]) != len(labels):
                raise RuntimeError("mask metadata missing or batch size mismatch")
            if labels.dtype != torch.float32:
                raise ValueError("targets must remain float32")
            for tensor_name, count_name in (("zones", "zone_counts"),
                                            ("ignores", "ignore_counts"),
                                            (None, "target_counts")):
                tensor = labels if tensor_name is None else meta[tensor_name]
                counts = meta[count_name]
                if (len(tensor) != len(labels) or len(counts) != len(labels)
                        or bool(((counts < 0) | (counts > tensor.shape[1])
                                 | (counts != counts.long())).any())):
                    raise ValueError("invalid mask metadata counts")
            # Dataset labels are class + xyxy; only the assignment view is cxcywh.
            assignment_labels = labels.clone()
            assignment_labels[..., 1:3] = (labels[..., 1:3] + labels[..., 3:5]) / 2
            assignment_labels[..., 3:5] = labels[..., 3:5] - labels[..., 1:3]
            bbox_preds, obj_preds, cls_preds = outputs[..., :4], outputs[..., 4:5], outputs[..., 5:]
            strides = torch.cat(expanded_strides, 1)
            xs, ys = torch.cat(x_shifts, 1), torch.cat(y_shifts, 1)
            centres = torch.stack(((xs[0] + .5) * strides[0],
                                   (ys[0] + .5) * strides[0]), -1).float()
            total_anchors = outputs.shape[1]
            cls_targets, reg_targets, obj_targets, fg_masks, l1_targets = [], [], [], [], []
            matched_onehots = []
            num_fg, num_gts = 0, 0
            for batch_idx in range(len(labels)):
                num_gt = int(meta["target_counts"][batch_idx])
                num_gts += num_gt
                gt = assignment_labels[batch_idx, :num_gt]
                if num_gt == 0:
                    fg = torch.zeros(total_anchors, dtype=torch.bool, device=outputs.device)
                    cls_target = outputs.new_zeros((0, self.num_classes))
                    onehot = torch.zeros((0, self.num_classes), dtype=torch.bool, device=outputs.device)
                    reg_target = outputs.new_zeros((0, 4))
                    l1_target = outputs.new_zeros((0, 4))
                else:
                    arguments = dict(
                        batch_idx=batch_idx, num_gt=num_gt, total_num_anchors=total_anchors,
                        gt_bboxes_per_image=gt[:, 1:5], gt_classes=gt[:, 0],
                        bboxes_preds_per_image=bbox_preds[batch_idx], expanded_strides=strides,
                        x_shifts=xs, y_shifts=ys, cls_preds=cls_preds, bbox_preds=bbox_preds,
                        obj_preds=obj_preds, labels=assignment_labels, imgs=imgs)
                    parameters = inspect.signature(self.get_assignments).parameters
                    arguments = {key: value for key, value in arguments.items() if key in parameters}
                    matched_classes, fg, ious, matched_gt, count = self.get_assignments(**arguments)
                    num_fg += count
                    onehot = F.one_hot(matched_classes.long(), self.num_classes).bool()
                    cls_target = onehot * ious[:, None]
                    reg_target = gt[matched_gt, 1:5]
                    l1_target = outputs.new_zeros((int(count), 4))
                    if self.use_l1:
                        l1_target = self.get_l1_target(l1_target, reg_target, strides[0, fg],
                                                       x_shifts=xs[0, fg], y_shifts=ys[0, fg])
                cls_targets.append(cls_target)
                matched_onehots.append(onehot)
                reg_targets.append(reg_target)
                obj_targets.append(fg[:, None].to(dtype=outputs.dtype))
                fg_masks.append(fg)
                l1_targets.append(l1_target)
            object_mask, class_mask, background_mask = self._masks(
                centres, labels, fg_masks, outputs.device)
            foreground = torch.stack(fg_masks)
            flat_foreground = foreground.reshape(-1)
            cls_target = torch.cat(cls_targets).to(outputs.dtype)
            # Positives always contribute, including zero-IoU matches.
            fg_class_mask = class_mask[foreground] | torch.cat(matched_onehots)
            normalizer = max(float(num_fg), 1.0)
            safe_obj = torch.where(object_mask[..., None], obj_preds, 0.)
            loss_obj = F.binary_cross_entropy_with_logits(
                safe_obj, torch.stack(obj_targets), reduction="none")
            loss_obj = torch.where(object_mask[..., None], loss_obj, 0.).sum() / normalizer
            safe_fg_cls = torch.where(fg_class_mask, cls_preds[foreground], 0.)
            loss_cls = F.binary_cross_entropy_with_logits(safe_fg_cls, cls_target, reduction="none")
            loss_cls = torch.where(fg_class_mask, loss_cls, 0.).sum() / normalizer
            safe_bg_cls = torch.where(background_mask, cls_preds, 0.)
            loss_bg = F.binary_cross_entropy_with_logits(
                safe_bg_cls, torch.zeros_like(safe_bg_cls), reduction="none")
            loss_bg = self.bg_cls_weight * torch.where(background_mask, loss_bg, 0.).sum() / normalizer
            loss_iou = self.iou_loss(bbox_preds.reshape(-1, 4)[flat_foreground],
                                     torch.cat(reg_targets)).sum() / normalizer
            loss_l1 = outputs.new_zeros(())
            if self.use_l1:
                loss_l1 = self.l1_loss(torch.cat(origin_preds, 1).reshape(-1, 4)[flat_foreground],
                                       torch.cat(l1_targets)).sum() / normalizer
            visible_classes = background_mask.clone()
            visible_classes[foreground] = fg_class_mask
            self.last_loss_stats = dict(
                loss_bg=loss_bg.detach(), num_fg=float(num_fg),
                masked_obj_fraction=(~object_mask).float().mean().detach(),
                masked_cls_fraction=(~visible_classes).float().mean().detach())
            self._mask_metadata = None
            return (5 * loss_iou + loss_obj + loss_cls + loss_bg + loss_l1,
                    5 * loss_iou, loss_obj, loss_cls, loss_l1,
                    float(num_fg) / max(num_gts, 1))

    return IgnoreAwareYOLOXHead
