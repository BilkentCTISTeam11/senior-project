"""One-shot: download the SF3D weights (pinned revision) and its two sub-models into the mounted Hugging Face cache.

stabilityai/stable-fast-3d is gated (Stability AI Community License: accept it on the model page and register at
stability.ai/community-license). Its constructor also loads facebook/dinov2-large (Apache-2.0) and the open_clip weights
laion/CLIP-ViT-B-32-laion2B-s34B-b79K (MIT) by name, so the offline service needs those in the cache too (core.SUB_MODELS).
The token comes from the environment (HF_TOKEN) of this one-shot container only; it is never written to the image, the cache's config
or a log, and the long-running service runs offline without it.
"""
import os
import sys

from . import core


def main() -> int:
    if not os.environ.get('HF_TOKEN'):
        print('HF_TOKEN is not set: the SF3D weights are gated', file=sys.stderr)
        return 2
    from huggingface_hub import snapshot_download
    token = os.environ['HF_TOKEN']
    try:
        snapshot_download(core.MODEL_REPO, revision=core.MODEL_REVISION, allow_patterns=['config.yaml', 'model.safetensors', 'LICENSE.md'], token=token)
        for repo, pinned, files in core.SUB_MODELS:
            # The sub-models are loaded by name ("main"), so "main" is what must be cached; it must still be the commit the bench ran.
            path = snapshot_download(repo, revision='main', allow_patterns=files, token=token)
            if os.path.basename(path.rstrip('/')) != pinned:
                print(f'{repo}: main is now {os.path.basename(path)}, not the pinned {pinned}; re-run the bench comparison and re-pin', file=sys.stderr)
                return 3
    except PermissionError:
        print('the cache directory is not writable by this container (see compose.staging.yml: fetch-weights user)', file=sys.stderr)
        return 4
    except Exception as err:  # a 401/403 means the licence was not accepted for this token
        print(f'download failed: {type(err).__name__} (gated model: has the licence been accepted for this token?)', file=sys.stderr)
        return 1
    print(f'{core.MODEL_REPO}@{core.MODEL_REVISION} and its sub-models are ready in the cache')
    return 0


if __name__ == '__main__':
    sys.exit(main())
