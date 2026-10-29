"""Class and extraction configuration; no private inputs at import time."""

import json
import os
from pathlib import Path


def load_config(private):
    configured = os.environ.get('RENODA_CLASSES_CONFIG')
    path = private.path(configured) if configured else Path(__file__).with_name('classes.json')
    config = json.loads(path.read_text())
    classes = config['classes']
    if not classes or len(set(classes)) != len(classes) or any(
        not isinstance(c, str) or not c.replace('_', '').isalnum() for c in classes
    ):
        raise ValueError('InvalidClasses')
    prompts = config.get('prompts', [c.replace('_', ' ') for c in classes])
    if len(prompts) != len(classes):
        raise ValueError('InvalidPrompts')
    config['prompts'] = prompts
    config['groups'] = [list(range(i, min(i + 6, len(classes)))) for i in range(0, len(classes), 6)]
    return config
