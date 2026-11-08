"""Zero-shot material probabilities over a fixed list through a backend's text tower (spec B1.3). Veto only when both sides are
confident (>= 0.6) and differ. Works with any backend that has embed_texts (SigLIP 2); tests inject a stub."""
from __future__ import annotations

import numpy as np

from .embed import l2_normalise

MATERIALS = ("wood", "metal", "fabric", "leather", "glass", "stone", "plastic")
TEMPLATE = "a photo of a piece of furniture made of {m}"
CONFIDENT = 0.6
DEFAULT_SCALE = 100.0  # softmax temperature on cosine; a calibration knob


class MaterialClassifier:
    def __init__(self, backend, scale: float = DEFAULT_SCALE, materials=MATERIALS, template: str = TEMPLATE):
        self.materials = tuple(materials)
        self.scale = scale
        self.text = l2_normalise(backend.embed_texts([template.format(m=m) for m in self.materials]))

    def probabilities(self, image_embeddings: np.ndarray) -> np.ndarray:
        """(n, dim) image embeddings -> (n, n_materials) softmax probabilities."""
        logits = self.scale * (l2_normalise(image_embeddings) @ self.text.T)
        logits -= logits.max(axis=1, keepdims=True)
        p = np.exp(logits)
        return p / p.sum(axis=1, keepdims=True)

    def mean_probabilities(self, image_embeddings: np.ndarray) -> np.ndarray:
        return self.probabilities(image_embeddings).mean(axis=0)

    def top1(self, probs: np.ndarray) -> tuple[str, float]:
        i = int(np.argmax(probs))
        return self.materials[i], float(probs[i])


def material_conflict(crops_probs, product_probs, materials=MATERIALS, product_override: list[str] | None = None, confident: float = CONFIDENT) -> dict:
    """crops_probs / product_probs: mean probability vectors. `product_override` (products.materials, canonical names) replaces
    the product's zero-shot result. Veto MATERIAL_CONFLICT only when both top-1 are confident and differ."""
    ci = int(np.argmax(crops_probs))
    crop_top, crop_p = materials[ci], float(crops_probs[ci])
    if product_override:
        prod_set = {m for m in product_override if m in materials}
        if prod_set:
            veto = crop_p >= confident and crop_top not in prod_set
            return {"veto": veto, "source": "products.materials", "crop": (crop_top, crop_p), "product": sorted(prod_set)}
    pi = int(np.argmax(product_probs))
    prod_top, prod_p = materials[pi], float(product_probs[pi])
    veto = crop_p >= confident and prod_p >= confident and crop_top != prod_top
    return {"veto": veto, "source": "zero_shot", "crop": (crop_top, crop_p), "product": (prod_top, prod_p)}
