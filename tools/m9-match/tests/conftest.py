import io

import numpy as np
import pytest
from PIL import Image


@pytest.fixture(autouse=True)
def data_home(tmp_path, monkeypatch):
    monkeypatch.setenv("M9_MATCH_DATA", str(tmp_path / "m9data"))
    return tmp_path / "m9data"


def solid_jpeg(rgb=(200, 30, 30), size=(64, 64), bg=(255, 255, 255), inset=16) -> bytes:
    im = Image.new("RGB", size, bg)
    im.paste(Image.new("RGB", (size[0] - 2 * inset, size[1] - 2 * inset), rgb), (inset, inset))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=95)
    return buf.getvalue()


class StubBackend:
    """Deterministic fake embedder: no torch, no weights."""

    key = "stub"
    model_id = "stub/model"
    revision = "rev0"
    dim = 8
    device = "cpu"
    licence = "Apache-2.0"

    def __init__(self):
        self.calls = 0

    def load(self):
        pass

    def version(self):
        return f"{self.model_id}@{self.revision}"

    def embed_images(self, images):
        self.calls += len(images)
        out = []
        for im in images:
            a = np.asarray(im.convert("RGB").resize((4, 4)), dtype=np.float32).reshape(-1)
            v = np.array([a[i::8].mean() for i in range(8)], dtype=np.float32) + 1e-3
            out.append(v / np.linalg.norm(v))
        return np.stack(out)

    def embed_texts(self, texts):
        rng = np.random.RandomState(1)
        base = rng.randn(len(texts), self.dim).astype(np.float32)
        return base / np.linalg.norm(base, axis=1, keepdims=True)
