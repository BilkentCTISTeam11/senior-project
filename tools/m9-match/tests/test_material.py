import numpy as np

from m9_match.material import MATERIALS, MaterialClassifier, material_conflict

from conftest import StubBackend


def onehot(i, dim=8):
    v = np.zeros(dim, dtype=np.float32)
    v[i] = 1
    return v


class AxisBackend(StubBackend):
    def embed_texts(self, texts):
        return np.stack([onehot(i) for i in range(len(texts))])


def test_probabilities_follow_text_tower():
    clf = MaterialClassifier(AxisBackend())
    probs = clf.probabilities(np.stack([onehot(0), onehot(2)]))
    assert probs.shape == (2, len(MATERIALS)) and np.allclose(probs.sum(1), 1)
    assert clf.top1(probs[0])[0] == "wood" and clf.top1(probs[1])[0] == "fabric"
    assert clf.top1(probs[0])[1] > 0.99


def p(mat, conf):
    v = np.full(len(MATERIALS), (1 - conf) / (len(MATERIALS) - 1))
    v[MATERIALS.index(mat)] = conf
    return v


def test_conflict_needs_both_confident_and_different():
    assert material_conflict(p("wood", 0.9), p("metal", 0.8))["veto"]
    assert not material_conflict(p("wood", 0.9), p("wood", 0.8))["veto"]
    assert not material_conflict(p("wood", 0.5), p("metal", 0.9))["veto"]
    assert not material_conflict(p("wood", 0.9), p("metal", 0.59))["veto"]


def test_products_materials_override():
    r = material_conflict(p("fabric", 0.9), p("fabric", 0.9), product_override=["wood", "metal"])
    assert r["veto"] and r["source"] == "products.materials"
    assert not material_conflict(p("wood", 0.9), p("fabric", 0.9), product_override=["wood"])["veto"]
    # unknown override names are ignored -> falls back to zero-shot
    assert material_conflict(p("wood", 0.9), p("wood", 0.9), product_override=["marmara"])["source"] == "zero_shot"
