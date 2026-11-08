"""CV2-16g contact sheet of a generator output directory (owner approval sheet; not a pinned output).

    blender -b --factory-startup -P contact_sheet.py -- --dir OUT --out contact.webp [--image studio.webp] [--cols 6] [--tile 384]

Tiles every `<assetId>/<image>` in assetId order (rows by look, columns by width and hand for the G1a set). No third-party inputs.
"""
import argparse
import os
import sys

import bpy
import numpy as np


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--image", default="studio.webp")
    ap.add_argument("--cols", type=int, default=6)
    ap.add_argument("--tile", type=int, default=384)
    args = ap.parse_args(argv)
    ids = sorted(d for d in os.listdir(args.dir) if os.path.exists(os.path.join(args.dir, d, args.image)))
    rows = (len(ids) + args.cols - 1) // args.cols
    t = args.tile
    sheet = np.ones((rows * t, args.cols * t, 4), dtype=np.float32)
    for n, aid in enumerate(ids):
        img = bpy.data.images.load(os.path.join(args.dir, aid, args.image))
        img.colorspace_settings.name = "Non-Color"
        w, h = img.size
        arr = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(arr)
        arr = arr.reshape(h, w, 4)
        f = w // t
        small = arr[: t * f, : t * f].reshape(t, f, t, f, 4).mean(axis=(1, 3))
        r, c = divmod(n, args.cols)
        y0 = (rows - 1 - r) * t  # image rows are bottom-up
        sheet[y0 : y0 + t, c * t : (c + 1) * t] = small
        bpy.data.images.remove(img)
    out = bpy.data.images.new("sheet", args.cols * t, rows * t, alpha=False, float_buffer=False, is_data=True)
    out.pixels.foreach_set(sheet.reshape(-1))
    scene = bpy.context.scene  # save_render with explicit scene settings works the same on 4.2 and 5.x
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.quality = 86
    scene.view_settings.view_transform = "Raw"
    out.save_render(filepath=args.out, scene=scene)
    print("contact", args.out, len(ids))


main(sys.argv[sys.argv.index("--") + 1 :])
