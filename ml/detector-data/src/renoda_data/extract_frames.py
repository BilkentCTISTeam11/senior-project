"""Local-only pixel processing. Logs contain counts/scalar metadata only."""
import math

import av
import cv2
import numpy as np
from PIL import Image


def rotate(rgb, degrees):
    # PyAV's display matrix rotation is counter-clockwise.
    quarters = degrees / 90
    if abs(quarters - round(quarters)) > 0.01:
        raise ValueError('UnsupportedRotation')
    return np.ascontiguousarray(np.rot90(rgb, round(quarters)))


def extract_video(private, home, video, config, prefix, dropped, video_sha256, scratch_root):
    video = private.path(video)
    av.logging.set_level(av.logging.PANIC)
    demuxer = {'.mov': 'mov', '.mp4': 'mov', '.m4v': 'mov', '.mkv': 'matroska', '.avi': 'avi'}.get(video.suffix.lower())
    if demuxer is None:
        raise ValueError('UnsupportedVideo')
    container = av.open(str(video), format=demuxer, options={'protocol_whitelist': 'file'})
    try:
        stream = container.streams.video[0]
        duration = float(stream.duration * stream.time_base) if stream.duration else container.duration / av.time_base
        if not math.isfinite(duration) or duration <= 0:
            raise ValueError('InvalidDuration')
        stride = duration / config['target_frames']
        metadata = {'duration_s': duration, 'fps': float(stream.average_rate),
                    'source_bytes': video.stat().st_size, 'sample_stride_s': stride,
                    'oversample_stride_s': stride / 4, 'long_side_px': config['long_side_px'],
                    'color_trc': int(stream.codec_context.color_trc),
                    'colorspace': int(stream.codec_context.colorspace),
                    'hdr_note': 'PyAV RGB conversion, no dedicated HDR tone mapping; HDR/HLG may appear washed out.'}
        start = float(stream.start_time * stream.time_base) if stream.start_time else 0
        candidates = {}
        next_sample = 0.0
        rotations = set()
        for frame in container.decode(stream):
            t = float(frame.time or 0) - start
            if t + 1e-7 < next_sample:
                continue
            next_sample = t + stride / 4
            rotation = int(frame.rotation)
            rotations.add(rotation)
            # Downscale with swscale before creating the RGB ndarray, then orient it.
            ratio = min(1, config['long_side_px'] / max(frame.width, frame.height))
            scaled = frame.reformat(width=round(frame.width * ratio), height=round(frame.height * ratio), format='rgb24')
            rgb = rotate(scaled.to_ndarray(), rotation)
            gray = cv2.cvtColor(cv2.resize(rgb, (320, 180)), cv2.COLOR_RGB2GRAY)
            sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
            small = cv2.resize(gray, (9, 8))
            dhash = small[:, 1:] > small[:, :-1]
            slot = min(config['target_frames'] - 1, max(0, math.floor(t / stride)))
            best = candidates.get(slot)
            if best is None or sharpness > best['sharpness']:
                scratch = private.path(private.mkdir(scratch_root, prefix) / f'{slot}.png')
                with private.atomic_file(scratch, binary=True) as file:
                    Image.fromarray(rgb).save(file, format='PNG')
                candidates[slot] = {'scratch': scratch, 'gray': gray, 'dhash': dhash,
                                    'sharpness': sharpness, 'time_s': round(t, 4), 'rotation': rotation}
    finally:
        container.close()
    frames = []
    previous = None
    blurry = duplicates = 0
    for slot, candidate in sorted(candidates.items()):
        if candidate['sharpness'] < config['blur_laplacian_threshold']:
            blurry += 1
            continue
        if previous is not None:
            mae = float(np.abs(candidate['gray'].astype(float) - previous['gray']).mean())
            bits = int(np.count_nonzero(candidate['dhash'] != previous['dhash']))
            if mae < config['near_duplicate_mae_threshold'] and bits < config['near_duplicate_dhash_bits']:
                duplicates += 1
                continue
        frame_id = f'{prefix}-t{round(candidate["time_s"] * 1000):012d}'
        if any(row['frame_id'] == frame_id or (row.get('video_sha256') == video_sha256
               and abs(candidate['time_s'] - row['time_s']) <= stride) for row in dropped):
            continue
        path = private.path(home / 'frames' / (frame_id + '.jpg'))
        with Image.open(candidate['scratch']) as image:
            with private.atomic_file(path, binary=True) as file:
                image.save(file, format='JPEG', quality=92)
            width, height = image.size
        frames.append({'id': frame_id, 'file': path.name, 'time_s': candidate['time_s'],
                       'width': width, 'height': height, 'video_sha256': video_sha256,
                       'sharpness': round(candidate['sharpness'], 3)})
        previous = candidate
    metadata.update({'rotations_applied': sorted(rotations), 'frames_selected': len(frames),
                     'blurry_skipped': blurry, 'near_duplicates_skipped': duplicates})
    for candidate in candidates.values():
        candidate['scratch'].unlink(missing_ok=True)
    # All filtered candidates survive until the one global time-stratified selection.
    return {'metadata': metadata, 'frames': frames}
