"""One-shot: download stabilityai/stable-fast-3d at the pinned revision into the mounted Hugging Face cache.

The model is gated on Hugging Face (Stability AI Community License: accept it on the model page and register at
stability.ai/community-license). The token comes from the environment (HF_TOKEN) of this one-shot container only; it is never written
to the image, the cache's config or a log, and the long-running service runs offline without it.
"""
import os
import sys

from . import core


def main() -> int:
    if not os.environ.get('HF_TOKEN'):
        print('HF_TOKEN is not set: the SF3D weights are gated', file=sys.stderr)
        return 2
    from huggingface_hub import snapshot_download
    try:
        path = snapshot_download(core.MODEL_REPO, revision=core.MODEL_REVISION, allow_patterns=['config.yaml', 'model.safetensors', 'LICENSE.md'],
                                 token=os.environ['HF_TOKEN'])
    except Exception as err:  # a 401/403 here means the licence was not accepted for this token
        print(f'download failed: {type(err).__name__} (gated model: has the licence been accepted for this token?)', file=sys.stderr)
        return 1
    print(f'{core.MODEL_REPO}@{core.MODEL_REVISION} ready in the cache ({os.path.basename(path)})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
