"""Colour features: CIELAB, CIEDE2000, background removal, dominant colour, lightness class (spec B1.2).

Pure numpy/Pillow, no scikit. Thresholds are starting values to be calibrated in round 1.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict

import numpy as np

# D65 reference white, sRGB (IEC 61966-2-1)
_WHITE = np.array([0.95047, 1.0, 1.08883])
_M = np.array(
    [
        [0.4124564, 0.3575761, 0.1804375],
        [0.2126729, 0.7151522, 0.0721750],
        [0.0193339, 0.1191920, 0.9503041],
    ]
)

ACHROMATIC_CHROMA = 10.0
COLOUR_VETO_DE = 15.0
LIGHTNESS_CLASSES = ("black", "dark_grey", "light_grey", "white")
# upper L* bounds of black / dark_grey / light_grey (white above); starting values
LIGHTNESS_BOUNDS = (25.0, 55.0, 82.0)
BG_THRESHOLD = 10.0  # CIELAB distance to the border colour below which a border-connected pixel is background (configurable)
BG_RING = 2  # border ring width in work pixels
BG_RING_AGREEMENT = 0.5  # share of the ring that must agree with its median for the background estimate to be trusted
MIN_FOREGROUND = 0.15
FG_BG_DE = 5.0  # dominant foreground colour closer than this (dE2000) to the background -> low confidence
WORK_SIZE = 160


def srgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """rgb: (..., 3) uint8 or float in 0-255 -> (..., 3) Lab."""
    c = np.asarray(rgb, dtype=np.float64) / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = lin @ _M.T / _WHITE
    eps, kappa = 216 / 24389, 24389 / 27
    f = np.where(xyz > eps, np.cbrt(xyz), (kappa * xyz + 16) / 116)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], axis=-1)


def lab_to_srgb(lab: np.ndarray) -> np.ndarray:
    lab = np.asarray(lab, dtype=np.float64)
    fy = (lab[..., 0] + 16) / 116
    fx = fy + lab[..., 1] / 500
    fz = fy - lab[..., 2] / 200
    eps, kappa = 216 / 24389, 24389 / 27
    xr = np.where(fx**3 > eps, fx**3, (116 * fx - 16) / kappa)
    yr = np.where(lab[..., 0] > kappa * eps, fy**3, lab[..., 0] / kappa)
    zr = np.where(fz**3 > eps, fz**3, (116 * fz - 16) / kappa)
    xyz = np.stack([xr, yr, zr], axis=-1) * _WHITE
    lin = xyz @ np.linalg.inv(_M).T
    lin = np.clip(lin, 0, 1)
    c = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - 0.055)
    return np.clip(np.rint(c * 255), 0, 255).astype(np.uint8)


def hex_to_rgb(hex_str: str) -> tuple[int, int, int]:
    h = hex_str.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    if len(h) != 6:
        raise ValueError(f"bad hex colour {hex_str!r}")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def rgb_to_hex(rgb) -> str:
    r, g, b = (int(v) for v in rgb)
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_to_lab(hex_str: str) -> np.ndarray:
    return srgb_to_lab(np.array(hex_to_rgb(hex_str)))


def delta_e2000(lab1, lab2) -> np.ndarray | float:
    """CIEDE2000 (Sharma, Wu, Dalal 2005); broadcasts over leading dimensions."""
    l1, a1, b1 = (np.asarray(lab1, dtype=np.float64)[..., i] for i in range(3))
    l2, a2, b2 = (np.asarray(lab2, dtype=np.float64)[..., i] for i in range(3))
    c1, c2 = np.hypot(a1, b1), np.hypot(a2, b2)
    cbar7 = ((c1 + c2) / 2) ** 7
    g = 0.5 * (1 - np.sqrt(cbar7 / (cbar7 + 25.0**7)))
    a1p, a2p = (1 + g) * a1, (1 + g) * a2
    c1p, c2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dlp = l2 - l1
    dcp = c2p - c1p
    dh = h2p - h1p
    dh = np.where(dh > 180, dh - 360, np.where(dh < -180, dh + 360, dh))
    dh = np.where(c1p * c2p == 0, 0.0, dh)
    dhp = 2 * np.sqrt(c1p * c2p) * np.sin(np.radians(dh) / 2)
    lbar = (l1 + l2) / 2
    cbarp = (c1p + c2p) / 2
    hsum = h1p + h2p
    hbar = np.where(
        c1p * c2p == 0,
        hsum,
        np.where(np.abs(h1p - h2p) <= 180, hsum / 2, np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2)),
    )
    t = (
        1
        - 0.17 * np.cos(np.radians(hbar - 30))
        + 0.24 * np.cos(np.radians(2 * hbar))
        + 0.32 * np.cos(np.radians(3 * hbar + 6))
        - 0.20 * np.cos(np.radians(4 * hbar - 63))
    )
    dtheta = 30 * np.exp(-(((hbar - 275) / 25) ** 2))
    rc = 2 * np.sqrt(cbarp**7 / (cbarp**7 + 25.0**7))
    sl = 1 + 0.015 * (lbar - 50) ** 2 / np.sqrt(20 + (lbar - 50) ** 2)
    sc = 1 + 0.045 * cbarp
    sh = 1 + 0.015 * cbarp * t
    rt = -np.sin(np.radians(2 * dtheta)) * rc
    de = np.sqrt((dlp / sl) ** 2 + (dcp / sc) ** 2 + (dhp / sh) ** 2 + rt * (dcp / sc) * (dhp / sh))
    return de if np.ndim(de) else float(de)


def lightness_class(L: float) -> str:
    for name, bound in zip(LIGHTNESS_CLASSES, LIGHTNESS_BOUNDS):
        if L < bound:
            return name
    return LIGHTNESS_CLASSES[-1]


def lightness_compatible(a: str, b: str) -> bool:
    """Same or adjacent class."""
    return abs(LIGHTNESS_CLASSES.index(a) - LIGHTNESS_CLASSES.index(b)) <= 1


def _prepare(img, size: int = WORK_SIZE):
    """PIL image -> (rgb float array (h, w, 3), alpha-or-None bool mask)."""
    from PIL import Image

    im = img if isinstance(img, Image.Image) else Image.fromarray(np.asarray(img))
    alpha = None
    if im.mode in ("RGBA", "LA") or "transparency" in im.info:
        rgba = im.convert("RGBA")
        alpha = np.asarray(rgba.resize(_fit(rgba.size, size), Image.BILINEAR))[..., 3] > 128
        im = rgba
    rgb = im.convert("RGB")
    rgb = rgb.resize(_fit(rgb.size, size), Image.BILINEAR)
    return np.asarray(rgb, dtype=np.float64), alpha


def _fit(wh: tuple[int, int], size: int) -> tuple[int, int]:
    w, h = wh
    s = size / max(w, h)
    return max(1, round(w * s)), max(1, round(h * s))


def _border_connected(candidate: np.ndarray) -> np.ndarray:
    """Pixels of `candidate` 4-connected to the image border (iterative flood fill, no scipy)."""
    seed = np.zeros_like(candidate)
    seed[0, :], seed[-1, :], seed[:, 0], seed[:, -1] = True, True, True, True
    mask = seed & candidate
    while True:
        grown = mask.copy()
        grown[1:, :] |= mask[:-1, :]
        grown[:-1, :] |= mask[1:, :]
        grown[:, 1:] |= mask[:, :-1]
        grown[:, :-1] |= mask[:, 1:]
        grown &= candidate
        if np.array_equal(grown, mask):
            return mask
        mask = grown


@dataclass
class Foreground:
    rgb: np.ndarray
    mask: np.ndarray
    background_fraction: float
    background_lab: np.ndarray | None
    low_confidence: bool
    reason: str


def _ring(shape: tuple[int, int], width: int) -> np.ndarray:
    ring = np.zeros(shape, dtype=bool)
    ring[:width, :], ring[-width:, :], ring[:, :width], ring[:, -width:] = True, True, True, True
    return ring


def foreground_mask(img, size: int = WORK_SIZE, bg_threshold: float = BG_THRESHOLD) -> Foreground:
    """Separate product from background.

    Alpha is used when present. Otherwise the background colour is the median of the border ring (not a fixed white), and the
    pixels within `bg_threshold` (CIELAB distance) of it that are 4-connected to the border are background. Low confidence (and the
    whole image as foreground) when the ring does not agree on one colour, or when less than 15 % would remain.
    """
    rgb, alpha = _prepare(img, size)
    h, w, _ = rgb.shape
    lab = srgb_to_lab(rgb)
    bg_lab = None
    reason = ""
    if alpha is not None and not alpha.all():
        fg = alpha
    else:
        ring = _ring((h, w), min(BG_RING, max(1, min(h, w) // 2)))
        ring_lab = lab[ring]
        bg_lab = np.median(ring_lab, axis=0)
        near_ring = np.linalg.norm(ring_lab - bg_lab, axis=1) <= bg_threshold
        if near_ring.mean() < BG_RING_AGREEMENT:
            fg = np.ones((h, w), dtype=bool)
            reason = "border is not a uniform background"
        else:
            candidate = np.linalg.norm(lab - bg_lab, axis=-1) <= bg_threshold
            fg = ~_border_connected(candidate)
    low = bool(reason)
    if fg.mean() < MIN_FOREGROUND:
        fg = np.ones_like(fg)
        low = True
        reason = reason or "foreground below 15 %: product looks like its background"
    return Foreground(rgb, fg, float(1.0 - fg.mean()), bg_lab, low, reason)


def _kmeans(points: np.ndarray, k: int, iters: int = 25, seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.RandomState(seed)
    n = len(points)
    k = min(k, n)
    centres = [points[rng.randint(n)]]
    for _ in range(1, k):  # k-means++ seeding
        d2 = np.min(((points[:, None, :] - np.array(centres)[None]) ** 2).sum(-1), axis=1)
        total = d2.sum()
        if total <= 0:
            break
        centres.append(points[rng.choice(n, p=d2 / total)])
    centres = np.array(centres)
    labels = np.zeros(n, dtype=int)
    for _ in range(iters):
        d = ((points[:, None, :] - centres[None]) ** 2).sum(-1)
        labels = d.argmin(axis=1)
        new = np.array([points[labels == j].mean(axis=0) if np.any(labels == j) else centres[j] for j in range(len(centres))])
        if np.allclose(new, centres, atol=1e-3):
            centres = new
            break
        centres = new
    return centres, labels


@dataclass
class DominantColour:
    lab: tuple[float, float, float]
    hex: str
    chroma: float
    achromatic: bool
    lightness_class: str
    share: float  # share of the foreground in the largest cluster
    background_fraction: float
    clusters: list[tuple[float, float, float, float]]  # L, a, b, share
    low_confidence: bool = False
    low_confidence_reason: str = ""
    background_lab: tuple[float, float, float] | None = None

    def to_json(self) -> dict:
        return asdict(self)


def dominant_colour(img, k: int = 3, max_points: int = 4000, seed: int = 0, bg_threshold: float = BG_THRESHOLD) -> DominantColour:
    f = foreground_mask(img, bg_threshold=bg_threshold)
    rgb, fg, bgf = f.rgb, f.mask, f.background_fraction
    pts = srgb_to_lab(rgb[fg])
    if len(pts) > max_points:
        pts = pts[np.random.RandomState(seed).choice(len(pts), max_points, replace=False)]
    centres, labels = _kmeans(pts, k, seed=seed)
    counts = np.bincount(labels, minlength=len(centres)).astype(float)
    shares = counts / counts.sum()
    order = np.argsort(-shares)
    top = centres[order[0]]
    chroma = float(np.hypot(top[1], top[2]))
    low, why = f.low_confidence, f.reason
    if f.background_lab is not None and not low and float(delta_e2000(top, f.background_lab)) < FG_BG_DE:
        low, why = True, "foreground colour within dE 5 of the background"
    return DominantColour(
        lab=tuple(float(x) for x in top),
        hex=rgb_to_hex(lab_to_srgb(top)),
        chroma=chroma,
        achromatic=chroma < ACHROMATIC_CHROMA,
        lightness_class=lightness_class(float(top[0])),
        share=float(shares[order[0]]),
        background_fraction=bgf,
        clusters=[(*(float(x) for x in centres[i]), float(shares[i])) for i in order],
        low_confidence=low,
        low_confidence_reason=why,
        background_lab=None if f.background_lab is None else tuple(float(x) for x in f.background_lab),
    )


def colour_compare(object_hex: str, product: DominantColour, veto_de: float = COLOUR_VETO_DE) -> dict:
    """Object `colorHex` versus a product's dominant colour. One value (dE2000), or a lightness class when either side is achromatic."""
    obj_lab = hex_to_lab(object_hex)
    obj_chroma = float(np.hypot(obj_lab[1], obj_lab[2]))
    obj_class = lightness_class(float(obj_lab[0]))
    de = float(delta_e2000(obj_lab, np.array(product.lab)))
    if obj_chroma < ACHROMATIC_CHROMA or product.achromatic:
        ok = lightness_compatible(obj_class, product.lightness_class)
        return {"mode": "lightness_class", "product_low_confidence": product.low_confidence, "dE2000": de, "object_class": obj_class, "product_class": product.lightness_class, "veto": not ok}
    return {"mode": "dE2000", "product_low_confidence": product.low_confidence, "dE2000": de, "veto": de > veto_de}
