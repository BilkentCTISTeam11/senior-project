"""A05c clock-only object mask, Telea inpaint, final-GLB pixel verification and x4 QA."""
import argparse
import copy
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import platform
import struct

import cv2
import numpy as np
import PIL
from PIL import Image, ImageDraw

SID = 'abo-B076VG6LF3'
GLB_SHA = 'c74a4381f7cae9af3ed3866739f92997c8842eb9d6e362c4e769df365708d8f4'
IMAGE_SHA = ('3ebd9cbe649b3c19eea15c392a61317f6332c0a129bc753a5dbc56a36b581a2e',
             '99c61baa6a67befa76da692d2de4a5ef962c4efd0fc321f138f4ba5966dd73bf')
RECT = [886, 318, 1092, 385]
GUARD = [854, 286, 1124, 417]
VERSION = 'a05c-clock-object-telea-v1'
MAX_BYTES = 5 * 1024**2


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def need(ok, code):
    if not ok:
        raise ValueError(code)


def helpers():
    spec = importlib.util.spec_from_file_location('a05c_existing_mask_tools', Path(__file__).with_name('inpaint-fridge-magnet.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def safe(path, *, exists=True):
    path = Path(path)
    need(path.is_absolute() and '..' not in path.parts and not any(c in str(path) for c in ('\n', '\r', ',')), 'UNSAFE_PATH')
    need(all(not p.is_symlink() for p in (path, *path.parents)), 'SYMLINK_PATH')
    if exists:
        need(path.resolve(strict=True) == path, 'PATH_RESOLUTION')
    return path


def read(path):
    path = safe(path)
    need(path.is_file() and path.stat().st_size <= MAX_BYTES, 'SOURCE_SIZE')
    with path.open('rb') as stream:
        raw = stream.read(MAX_BYTES + 1)
    need(len(raw) <= MAX_BYTES, 'SOURCE_SIZE')
    return raw


def glb(raw):
    need(len(raw) >= 28 and struct.unpack_from('<III', raw) == (0x46546c67, 2, len(raw)), 'GLB_HEADER')
    n, kind = struct.unpack_from('<II', raw, 12)
    need(n % 4 == 0 and kind == 0x4e4f534a and 28+n <= len(raw), 'JSON_CHUNK')
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'DUPLICATE_JSON_KEY')
            result[key] = value
        return result
    doc = json.loads(raw[20:20+n], object_pairs_hook=pairs)
    size, kind = struct.unpack_from('<II', raw, 20+n)
    need(kind == 0x004e4942 and size % 4 == 0 and 28+n+size == len(raw), 'BIN_CHUNK')
    return doc, raw[28+n:]


def image_bytes(doc, binary, index):
    image = doc['images'][index]
    view = doc['bufferViews'][image['bufferView']]
    start, size = view.get('byteOffset', 0), view['byteLength']
    need('uri' not in image and view['buffer'] == 0 and type(start) is int and type(size) is int
         and 0 <= start < start+size <= min(len(binary), doc['buffers'][0]['byteLength']), 'IMAGE_RANGE')
    return binary[start:start+size]


def source(raw):
    need(sha(raw) == GLB_SHA, 'CLOCK_GLB_PIN')
    doc, binary = glb(raw)
    need(len(doc['images']) == 2 and all(i['mimeType'] == 'image/webp' for i in doc['images']), 'TWO_WEBP_IMAGES')
    need(doc['materials'][0]['pbrMetallicRoughness']['baseColorTexture']['index'] == 0
         and doc['textures'][0]['extensions']['EXT_texture_webp']['source'] == 1, 'CLOCK_BASE_COLOR_BINDING')
    images = [image_bytes(doc, binary, i) for i in range(2)]
    need(tuple(sha(b) for b in images) == IMAGE_SHA, 'CLOCK_IMAGE_PINS')
    decoded = []
    for raw_image in images:
        im = Image.open(io.BytesIO(raw_image))
        need(im.format == 'WEBP' and im.mode == 'RGB' and im.size == (2048, 2048)
             and not any(im.info.get(k) for k in ('icc_profile', 'exif', 'xmp')), 'CLOCK_TEXTURE_CONTRACT')
        decoded.append(np.array(im))
    return doc, binary, images, decoded


def glyph_mask(before, rect=RECT, guard=GUARD):
    need(before.dtype == np.uint8 and before.ndim == 3 and before.shape[2] == 3, 'RGB_CONTRACT')
    a05b = helpers()
    outer = a05b.a05.mask_for(before.shape, [rect])
    search = a05b.a05.mask_for(before.shape, [guard])
    need(not np.any(outer & ~search), 'GUARD_MUST_ENCLOSE_APPROVAL')
    hsv = cv2.cvtColor(before, cv2.COLOR_RGB2HSV)
    # Search BEFORE clipping: a crossing or disconnected neighbouring glyph must
    # stop the run, rather than disappear through clipping or component filtering.
    core = search & (hsv[:, :, 2] >= 160) & (hsv[:, :, 1] <= 105)
    if np.any(core & ~outer):
        raise ValueError('GLYPH_OUTSIDE_APPROVED_RECTANGLE: ' + str(a05b.bbox(core & ~outer)))
    need(core.any(), 'NO_GLYPH')
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    dilated = cv2.dilate(core.astype(np.uint8), kernel).astype(bool)
    mask = dilated & outer
    need(mask.any() and not np.any(mask & ~outer), 'MASK_BOUNDS')
    return mask, dict(core_pixels=int(core.sum()), core_bbox=a05b.bbox(core),
                      mask_pixels=int(mask.sum()), mask_bbox=a05b.bbox(mask), rect=list(rect), search_guard=list(guard),
                      glyph_pixels_outside_rectangle=0, thresholds=dict(opencv_HSV_V_min=160, opencv_HSV_S_max=105),
                      dilation=dict(radius_px=2, kernel='5x5 ellipse', clipped_to_approved_rectangle=True),
                      inpaint=dict(algorithm='OpenCV Telea', radius_px=3),
                      scope='Local brand-band guard; unrelated clock numerals are not brand glyphs. No OCR or whole-image brand classifier.')


def encode_image(array, fmt):
    out = io.BytesIO()
    options = dict(lossless=True, quality=100, method=6, exact=True) if fmt == 'WEBP' else {}
    Image.fromarray(array).save(out, format=fmt, **options)
    return out.getvalue()


def prepare(raw):
    _, _, images, arrays = source(raw)
    mask, details = glyph_mask(arrays[1])  # Failure occurs before any output is created.
    a05b = helpers()
    after = a05b.inpaint(arrays[1], mask)  # Existing A05b Telea, not a rectangle/median fill.
    edited = encode_image(after, 'WEBP')
    saved = np.array(Image.open(io.BytesIO(edited)))
    diff = a05b.mask_diff(arrays[1], saved, mask)
    outer = a05b.a05.masked_diff(arrays[1], saved, [RECT])
    need(not diff['outside_changed_pixels'] and not outer['outside_changed_pixels'] and diff['inside_changed_pixels'] > 0, 'SAVED_PIXEL_DIFF')
    need(np.array_equal(saved, after), 'LOSSLESS_WEBP_REQUIRED')
    mask_raw = encode_image(mask.astype(np.uint8)*255, 'PNG')
    need(np.array_equal(np.array(Image.open(io.BytesIO(mask_raw))), mask.astype(np.uint8)*255), 'MASK_READBACK')
    rows = []
    for index, data in enumerate((images[0], edited)):
        rows.append(dict(index=index, source_sha256=IMAGE_SHA[index], output_sha256=sha(data),
                         source_bytes=len(images[index]), output_bytes=len(data), dimensions=[2048, 2048], mode='RGB',
                         regions=[dict(id='CLOCK-BRAND', rect=RECT)] if index == 1 else [],
                         diff=diff if index == 1 else a05b.a05.masked_diff(arrays[0], arrays[0], []),
                         encoding='lossless VP8L WebP; decoded outside-mask pixels exact' if index == 1 else 'unchanged original bytes'))
    rows[1].update(mask_sha256=sha(mask_raw), mask_pixels=details['mask_pixels'], mask_details=details, outer_rectangle_diff=outer)
    report = dict(version=VERSION, source_id=SID, input_sha256=GLB_SHA,
                  modification='brand mark removed from texture', licence='CC BY 4.0', author='Amazon.com',
                  licence_url='https://creativecommons.org/licenses/by/4.0/',
                  tool_sha256=sha(Path(__file__).read_bytes()), images=rows,
                  versions=dict(python=platform.python_version(), opencv=cv2.__version__, numpy=np.__version__, pillow=PIL.__version__),
                  visual_pass=False, import_ready=False)
    return dict(original_images=images, edited_images=[images[0], edited], mask=mask_raw, report=report)


def write_new(path, raw):
    safe(path, exists=False)
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        import os
        os.fsync(stream.fileno())


def stage(source_path, output, prepared=None):
    source_path, output = safe(source_path), safe(output, exists=False)
    need(not output.exists() and output.parent.is_dir()
         and not output.is_relative_to(source_path.parent) and not source_path.is_relative_to(output), 'FRESH_OUTPUT_REQUIRED')
    raw = read(source_path)
    need(sha(raw) == GLB_SHA, 'CLOCK_GLB_PIN')
    prepared = prepared or prepare(raw)
    need(sha(read(source_path)) == GLB_SHA, 'SOURCE_CHANGED')
    output.mkdir(mode=0o700)
    for label in ('extract', 'edited'):
        (output/label).mkdir()
    for index in range(2):
        write_new(output/'extract'/f'image-{index}.webp', prepared['original_images'][index])
        write_new(output/'edited'/f'image-{index}.webp', prepared['edited_images'][index])
    write_new(output/'object-mask.png', prepared['mask'])
    report = copy.deepcopy(prepared['report'])
    for row in report['images']:
        row['file'] = str(output/'edited'/f"image-{row['index']}.webp")
    report['images'][1]['mask_file'] = str(output/'object-mask.png')
    write_new(output/'texture-report.json', (json.dumps(report, indent=2)+'\n').encode())
    need(sha(read(source_path)) == GLB_SHA, 'SOURCE_CHANGED')
    return report


def verify_final(source_path, final_path, texture_root):
    original, final = read(source_path), read(final_path)
    ja, ba, source_images, before = source(original)
    jb, bb = glb(final)
    report = json.loads(read(texture_root/'texture-report.json'))
    mask, details = glyph_mask(before[1])
    mask_raw = read(texture_root/'object-mask.png')
    need(sha(mask_raw) == report['images'][1]['mask_sha256']
         and np.array_equal(np.array(Image.open(io.BytesIO(mask_raw))), mask.astype(np.uint8)*255), 'FINAL_MASK_CHAIN')
    images = [image_bytes(jb, bb, i) for i in range(2)]
    need(images[0] == source_images[0], 'UNCHANGED_MR_BYTES')
    need(sha(images[1]) == report['images'][1]['output_sha256']
         and images[1] == read(texture_root/'edited/image-1.webp'), 'FINAL_IMAGE_CHAIN')
    for image in images:
        decoded = Image.open(io.BytesIO(image))
        need(decoded.format == 'WEBP' and decoded.mode == 'RGB' and decoded.size == (2048, 2048), 'FINAL_IMAGE_CONTRACT')
    a05b = helpers()
    after = np.array(Image.open(io.BytesIO(images[1])))
    diff = a05b.mask_diff(before[1], after, mask)
    outer = a05b.a05.masked_diff(before[1], after, [RECT])
    need(not diff['outside_changed_pixels'] and not outer['outside_changed_pixels'] and diff['inside_changed_pixels'] > 0, 'FINAL_EMBEDDED_PIXEL_DIFF')
    normal = copy.deepcopy(jb)
    vi = ja['images'][1]['bufferView']
    old = ja['bufferViews'][vi]
    for key in ('byteOffset', 'byteLength'):
        normal['bufferViews'][vi][key] = old[key]
    normal['buffers'][0]['byteLength'] = ja['buffers'][0]['byteLength']
    prefix = bytearray(ba)
    prefix[old['byteOffset']:old['byteOffset']+old['byteLength']] = bytes(old['byteLength'])
    need(normal == ja and bytes(prefix) == bb[:len(prefix)], 'FINAL_RAW_JSON_BIN_PREFIX')
    need(sha(read(source_path)) == GLB_SHA, 'SOURCE_CHANGED')
    return dict(source_id=SID, source_sha256=GLB_SHA, output_sha256=sha(final),
                rect=RECT, mask_pixels=details['mask_pixels'], mask_sha256=sha(mask_raw),
                embedded_masked_diff=diff, outer_rectangle_diff=outer, unchanged_image0_sha256=sha(images[0]),
                raw_json_pass=True, physical_bin_prefix_pass=True, modification='brand mark removed from texture',
                licence='CC BY 4.0', author='Amazon.com', visual_pass=False, import_ready=False)


def qa(texture_root, render_dir, output):
    report = json.loads(read(texture_root/'texture-report.json'))
    source_image = read(texture_root/'extract/image-1.webp')
    edited = read(texture_root/'edited/image-1.webp')
    mask_raw = read(texture_root/'object-mask.png')
    need(sha(source_image) == IMAGE_SHA[1] and sha(edited) == report['images'][1]['output_sha256']
         and sha(mask_raw) == report['images'][1]['mask_sha256'], 'QA_TEXTURE_CHAIN')
    a, b = np.array(Image.open(io.BytesIO(source_image))), np.array(Image.open(io.BytesIO(edited)))
    mask = np.array(Image.open(io.BytesIO(mask_raw)))
    delta = np.minimum(np.abs(a.astype(np.int16)-b.astype(np.int16))*8, 255).astype(np.uint8)
    box = (870, 302, 1108, 401)
    crop_width, crop_height = (box[2]-box[0])*4, (box[3]-box[1])*4
    sheet = Image.new('RGB', (crop_width*2, (crop_height+35)*2+690), '#eeeeee')
    draw = ImageDraw.Draw(sheet)
    for index, (label, pixels) in enumerate((('BEFORE x4', a), ('AFTER x4', b),
                                           ('OBJECT MASK x4', np.repeat(mask[:, :, None], 3, axis=2)), ('ABS DIFF x8 / crop x4', delta))):
        x, y = (index % 2)*crop_width, (index // 2)*(crop_height+35)
        draw.text((x+10, y+5), label, fill='black')
        sheet.paste(Image.fromarray(pixels).crop(box).resize((crop_width, crop_height), Image.Resampling.NEAREST), (x, y+30))
    receipt = json.loads(read(render_dir/'receipt.json'))
    need(receipt.get('source_id') == SID and receipt.get('terminal') is True and receipt.get('status') == 'evidence_only'
         and len(receipt.get('views', [])) == 3, 'QA_THREE_VIEWS')
    for index, view in enumerate(receipt['views']):
        path = safe(render_dir/Path(view['path']).name)
        raw = read(path)
        need(sha(raw) == view['sha256'], 'QA_VIEW_HASH')
        im = Image.open(io.BytesIO(raw)).convert('RGB')
        im.thumbnail((620, 620))
        x = index*630
        sheet.paste(im, (x, (crop_height+35)*2+35))
    data = io.BytesIO()
    sheet.save(data, format='PNG')
    write_new(output, data.getvalue())
    evidence = dict(path=str(output), sha256=sha(data.getvalue()), crop_scale=4, render_views=3,
                    rect=RECT, mask_pixels=report['images'][1]['mask_pixels'], visual_pass=False, import_ready=False)
    write_new(output.with_suffix('.json'), (json.dumps(evidence, indent=2)+'\n').encode())
    return evidence


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source', required=True, type=Path)
    p.add_argument('--output', required=True, type=Path)
    args = p.parse_args()
    print(json.dumps(stage(args.source, args.output)))
