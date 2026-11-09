"""LVIS category -> our capture key (packages/scene-schema CAPTURE_CATEGORY_SLUG keys and apps/mobile detectorClasses). Pure.

Only furniture / decor / household categories that a captured room can contain are listed; everything else in LVIS (animals, food,
vehicles, weapons, clothes, ...) is dropped. One LVIS name maps to exactly one capture key. A few keys have no catalogue slug (decor.clock,
decor.vase): the trial scores them by key equality. There is no LVIS class for rugs, TV stands or picture frames: rugs come from
`runner_(carpet)`, TV stands are reachable only through cabinet/dresser (compat), picture frames through `painting`."""
from __future__ import annotations

LVIS_TO_CAPTURE: dict[str, str] = {
    # seating
    "sofa": "seating.sofa", "loveseat": "seating.sofa", "sofa_bed": "seating.sofa_bed", "futon": "seating.sofa_bed",
    "armchair": "seating.armchair", "rocking_chair": "seating.armchair", "recliner": "seating.recliner", "chaise_longue": "seating.lounge_chair",
    "chair": "seating.chair", "folding_chair": "seating.chair", "stool": "seating.stool", "music_stool": "seating.stool", "footstool": "seating.stool",
    "ottoman": "seating.pouf", "beanbag": "seating.pouf", "bench": "seating.bench",
    # tables
    "table": "tables", "dining_table": "tables.dining", "kitchen_table": "tables.dining", "coffee_table": "tables.coffee", "desk": "office.desk",
    # storage
    "bookcase": "storage.bookcase", "cabinet": "storage.cabinet", "cupboard": "storage.cabinet", "file_cabinet": "storage.cabinet",
    "armoire": "storage.wardrobe", "wardrobe": "storage.wardrobe", "dresser": "storage.chest_of_drawers",
    # beds
    "bed": "beds.bed", "bunk_bed": "kids.bunk_bed", "headboard": "beds.headboard", "crib": "kids.crib",
    # lighting
    "chandelier": "lighting.chandelier", "lamp": "lighting.table_lamp", "table_lamp": "lighting.table_lamp", "spotlight": "lighting.spotlight",
    # decor
    "mirror": "decor.mirror", "painting": "decor.wall_art", "vase": "decor.vase", "flowerpot": "decor.plant",
    "clock": "decor.clock", "wall_clock": "decor.clock",
    # textiles
    "curtain": "textiles.curtain", "runner_(carpet)": "textiles.runner", "cushion": "textiles.cushion", "pillow": "textiles.cushion",
    # electronics / appliances / climate / bathroom
    "television_set": "electronics.television", "refrigerator": "appliances.refrigerator", "dishwasher": "appliances.dishwasher",
    "oven": "appliances.oven", "cooker": "appliances.range", "stove": "appliances.hob", "microwave_oven": "appliances.microwave",
    "automatic_washer": "appliances.washing_machine", "air_conditioner": "climate.air_conditioner", "radiator": "climate.radiator",
    "heater": "climate.heater", "water_heater": "climate.water_heater", "toilet": "bathroom.toilet", "bathtub": "bathroom.bathtub",
    "washbasin": "bathroom.basin", "water_cooler": "utilities.water_dispenser", "coatrack": "entrance.coat_rack", "towel_rack": "bathroom.towel_rail",
}

# Pairs the catalogue COMPAT table cannot express (lamps are one LVIS class for floor and table lamps; runners are rugs).
EXTRA_COMPAT: dict[str, dict[str, float]] = {
    "lighting.floor_lamp": {"lighting.table_lamp": 0.8},
    "lighting.table_lamp": {"lighting.floor_lamp": 0.8},
    "textiles.rug": {"textiles.runner": 0.9},
    "storage.tv_unit": {"storage.cabinet": 0.6, "storage.chest_of_drawers": 0.5},
    "storage.sideboard": {"storage.cabinet": 0.6, "storage.chest_of_drawers": 0.6},
    "seating.chair": {"seating.stool": 0.4},
    "seating.armchair": {"seating.recliner": 0.9, "seating.lounge_chair": 0.9},
    "tables.dining": {"tables": 0.7},
    "tables.coffee": {"tables": 0.7},
    "tables.side": {"tables": 0.7},
    "tables.console": {"tables": 0.5},
}
# catalogue slugs that are the same shelf for compat purposes
SLUG_ALIASES: dict[str, tuple[str, ...]] = {"depolama": ("dolap",), "dolap": ("depolama",)}


def capture_key_for(lvis_name: str) -> str | None:
    return LVIS_TO_CAPTURE.get(lvis_name)


def split_by_category(lvis: dict[str, list[str]]) -> dict[str, dict]:
    """{uid: {"lvis": [names], "capture": key}} for the kept categories. A uid listed under two kept LVIS names keeps both names and the
    capture key of the first (alphabetical) name, so a uid never appears twice."""
    out: dict[str, dict] = {}
    for name in sorted(lvis):
        key = capture_key_for(name)
        if key is None:
            continue
        for uid in lvis[name]:
            e = out.setdefault(uid, {"lvis": [], "capture": key})
            e["lvis"].append(name)
    return out


def compat(obj_category: str, cand_key: str, catalogue_compat: dict[str, float], slug_for_key) -> float:
    """Compatibility 0..1 of an Objaverse candidate (capture key `cand_key`) with a captured object of category `obj_category`.
    `catalogue_compat` is objects.compat_for(obj_category) ({catalogue slug: weight}); `slug_for_key` maps a capture key to its slug."""
    if cand_key == obj_category:
        return 1.0
    best = EXTRA_COMPAT.get(obj_category, {}).get(cand_key, 0.0)
    slug = slug_for_key(cand_key)
    if slug:
        for s in (slug, *SLUG_ALIASES.get(slug, ())):
            best = max(best, catalogue_compat.get(s, 0.0))
    # same group prefix at a lower weight is NOT compatible: a stool is not a chair; only the tables above are explicit
    return best
