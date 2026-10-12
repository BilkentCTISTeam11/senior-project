"""Download public weights/metadata only. This module never reads private inputs."""

import contextlib
import io
import json
import os
from pathlib import Path

IDS = {
    'dino': 'IDEA-Research/grounding-dino-base',
    'owl': 'google/owlv2-base-patch16-ensemble',
    'florence': 'florence-community/Florence-2-large',
}


def model_root():
    return Path.home() / 'renoda' / 'models'


def fetch():
    # This is the sole command allowed to reach the network; import HF after enabling it.
    os.environ['HF_HUB_OFFLINE'] = '0'
    os.environ['TRANSFORMERS_OFFLINE'] = '0'
    os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
    from huggingface_hub import HfApi, snapshot_download

    root = model_root()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if root.is_symlink():
        raise ValueError('SymlinkModels')
    records = {}
    for name, repo in IDS.items():
        destination = root / name
        if destination.is_symlink():
            raise ValueError('SymlinkModel')
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            info = HfApi().model_info(repo)
            snapshot_download(repo, revision=info.sha, local_dir=destination,
                allow_patterns=['*.json', '*.safetensors', '*.txt', '*.model', '*.md', 'LICENSE*'],
                ignore_patterns=['onnx/*', 'coreml/*', 'tflite/*'], max_workers=4)
        records[name] = {'id': repo, 'revision': info.sha, 'path': str(destination)}
        temp = root / 'model-revisions.json.tmp'
        temp.write_text(json.dumps(records, indent=2))
        temp.replace(root / 'model-revisions.json')
    return {'models': {name: record['revision'] for name, record in records.items()}}
