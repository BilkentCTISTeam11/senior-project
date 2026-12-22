"""Downloads the SAM 2.1 checkpoint (Apache-2.0, not gated) once into the mounted directory and checks its sha256."""
from __future__ import annotations

import hashlib
import os
import sys
import urllib.request

from . import core


def main() -> int:
    target = os.environ.get('PERCEPTION_CHECKPOINT', f'/models/{core.MODEL_NAME}.pt')
    part = f'{target}.part'
    digest = hashlib.sha256()
    with urllib.request.urlopen(core.MODEL_URL, timeout=60) as source, open(part, 'wb') as out:  # noqa: S310 (a fixed https URL)
        for block in iter(lambda: source.read(1 << 20), b''):
            digest.update(block)
            out.write(block)
    if digest.hexdigest() != core.MODEL_SHA256:
        os.unlink(part)
        print('sha256 differs; nothing kept', file=sys.stderr)
        return 1
    os.replace(part, target)
    print(f'{core.MODEL_NAME} ready')
    return 0


if __name__ == '__main__':
    sys.exit(main())
