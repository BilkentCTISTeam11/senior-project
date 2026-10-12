"""Numeric-only consensus and additive migration. Never reads images or regenerates owner boxes."""

import copy


def add_pending(labels, fused, classes, tag):
    result = copy.deepcopy(labels)
    result['taxonomy_version'] = tag
    for key, boxes in fused.items():
        frame = result['frames'][key]
        if tag in frame.get('applied_class_additions', []):
            continue
        # Keep all existing boxes, including owner edits/deletions, and all reviewed flags unchanged.
        existing_pending = frame.setdefault('pending_boxes', [])
        identifiers = {b['id'] for b in frame['boxes'] + existing_pending}
        for i, box in enumerate(boxes):
            identifier = f'{key}-{tag}-b{i:04d}'
            if identifier in identifiers:
                raise ValueError('IDCollision')
            existing_pending.append(dict(box, id=identifier, instance_id=None, ignore=False,
                                         accepted=False, origin='teacher', provenance=[], addition=tag))
            identifiers.add(identifier)
        pending_classes = frame.setdefault('pending_classes', [])
        pending_classes.extend(c for c in classes if c not in pending_classes)
        frame.setdefault('applied_class_additions', []).append(tag)
    return result

