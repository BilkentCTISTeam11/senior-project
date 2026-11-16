"""Package a converted detector for the app's model download (M9-1a §5). Mac only, standard library only.

  python3 make_model_bundle.py MODEL_DIR/RenodaDetector.mlpackage --version m42-2026-10-30 \
      --training-export EXPORT_ID --out-dir OUT [--labels labels.json] [--parity parity.json] [--compute-units cpuAndGPU]

MODEL_DIR is a folder export_coreml.py wrote: RenodaDetector.mlpackage, labels.json and parity.json (labels and parity default
to the package's siblings). Never point it at anything under ~/renoda-veri on the Mac; copy the export out with the owner's
permission first.

Writes, refusing to overwrite:
  OUT/<version>.aar   Apple Archive of the package (`aa archive`), top-level entry `RenodaDetector.mlpackage`, directories
                      and regular files only, without owners, modes, times or extended attributes
  OUT/model.json      the sidecar apps/api/src/scripts/detector-register.ts reads:
                      version, archiveSha256, bytes, classOrderSha256, labels, runId, trainingExport, epoch, contract and, only with
                      --compute-units (M9-1g), computeUnits: the Core ML compute units the phone must load this model with

The labels, class order digest, run id and epoch come from the model's own metadata (model.mlmodel, user_defined_metadata,
written by export_coreml.py) and must agree with labels.json and parity.json; nothing is re-derived from the sidecar inputs
alone. The package must also fit the phone's unpack caps (§6.3): at most 200 entries, 64 MB per file, 128 MB in total, and an
archive of at most 64 MB.
"""

import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

PACKAGE_NAME = 'RenodaDetector.mlpackage'
SPEC_PATH = Path('Data') / 'com.apple.CoreML' / 'model.mlmodel'
VERSION = re.compile(r'^[a-z0-9][a-z0-9.-]{0,63}$')
SHA256 = re.compile(r'^[0-9a-f]{64}$')
PRINTABLE = re.compile(r'^[\x20-\x7e]+$')
# Always used with fullmatch(): in Python `$` also matches before a trailing newline.
LABEL = re.compile(r'^[\x20-\x7e]{1,64}$')
MAX_ENTRIES = 200
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_TOTAL_BYTES = 128 * 1024 * 1024
MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
# Only what the phone reads (TYP, PAT, DAT): no owner, mode, flags, times, extended attributes or ACLs.
# M9-1g: MLComputeUnits names the registry, the API and the phone accept (apps/api/src/capture/detector-registry.ts).
COMPUTE_UNITS = ('all', 'cpuAndGPU', 'cpuOnly', 'cpuAndNeuralEngine')
AA_EXCLUDED_FIELDS = 'uid,gid,mod,flg,mtm,btm,ctm,xat,acl'


class BundleError(Exception):
    pass


# ---- minimal protobuf reader (Core ML Model -> description(2) -> metadata(100) -> userDefined(100) map) ----

def _varint(buf, pos):
    result = shift = 0
    while True:
        if pos >= len(buf) or shift > 63:
            raise BundleError('model.mlmodel: truncated varint')
        byte = buf[pos]
        pos += 1
        result |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return result, pos
        shift += 7


def _fields(buf):
    """Yields (field number, wire type, value) of one message; value is bytes for length-delimited fields."""
    pos = 0
    while pos < len(buf):
        key, pos = _varint(buf, pos)
        number, wire = key >> 3, key & 7
        if wire == 0:
            value, pos = _varint(buf, pos)
        elif wire in (1, 5):
            width = 8 if wire == 1 else 4
            if pos + width > len(buf):
                raise BundleError('model.mlmodel: truncated field')
            value, pos = buf[pos:pos + width], pos + width
        elif wire == 2:
            size, pos = _varint(buf, pos)
            if pos + size > len(buf):
                raise BundleError('model.mlmodel: truncated field')
            value, pos = buf[pos:pos + size], pos + size
        else:
            raise BundleError(f'model.mlmodel: unsupported wire type {wire}')
        yield number, wire, value


def _message(buf, number):
    found = None
    for field, wire, value in _fields(buf):
        if field == number and wire == 2:
            found = value  # protobuf: the last occurrence wins
    return found


def user_defined_metadata(spec_bytes):
    description = _message(spec_bytes, 2)
    metadata = _message(description, 100) if description is not None else None
    if metadata is None:
        raise BundleError('model.mlmodel has no metadata')
    result = {}
    for field, wire, value in _fields(metadata):
        if field != 100 or wire != 2:
            continue
        entry = dict((n, v) for n, w, v in _fields(value) if w == 2)
        try:
            result[entry.get(1, b'').decode('utf-8')] = entry.get(2, b'').decode('utf-8')
        except UnicodeDecodeError as error:
            raise BundleError('model.mlmodel: metadata is not UTF-8') from error
    return result


# ---- checks ----

def check_package(package):
    if package.name != PACKAGE_NAME or package.is_symlink() or not package.is_dir():
        raise BundleError(f'expected a {PACKAGE_NAME} directory, got {package}')
    entries = total = 0
    for root, dirs, files in os.walk(package):
        for name in dirs + files:
            path = Path(root) / name
            mode = os.lstat(path).st_mode
            entries += 1
            if stat.S_ISREG(mode):
                size = os.lstat(path).st_size
                if size > MAX_FILE_BYTES:
                    raise BundleError(f'{path}: {size} bytes; the phone accepts at most {MAX_FILE_BYTES} per file')
                total += size
            elif not stat.S_ISDIR(mode):
                raise BundleError(f'{path}: only directories and regular files may be archived (no links or devices)')
            if name == '.DS_Store':
                raise BundleError(f'{path}: remove Finder files before packaging')
    if entries + 1 > MAX_ENTRIES:
        raise BundleError(f'{entries + 1} entries; the phone accepts at most {MAX_ENTRIES}')
    if total > MAX_TOTAL_BYTES:
        raise BundleError(f'{total} bytes in total; the phone accepts at most {MAX_TOTAL_BYTES}')
    if not (package / 'Manifest.json').is_file() or not (package / SPEC_PATH).is_file():
        raise BundleError(f'{package}: Manifest.json or {SPEC_PATH} is missing')


def read_inputs(package, labels_path, parity_path):
    meta = user_defined_metadata((package / SPEC_PATH).read_bytes())
    for key in ('labels', 'class_order_sha256', 'run_id', 'epoch', 'input_size', 'letterbox', 'score'):
        if not meta.get(key):
            raise BundleError(f'model metadata has no {key}; was the package written by export_coreml.py?')
    labels_text = meta['labels']
    labels = json.loads(labels_text)
    if not isinstance(labels, list) or not labels or len(labels) > 1000:
        raise BundleError('model metadata labels must be a non-empty list of at most 1000 names')
    if not all(isinstance(label, str) and LABEL.fullmatch(label) for label in labels) or len(set(labels)) != len(labels):
        raise BundleError('labels must be unique names of 1-64 printable ASCII characters')
    # export_coreml.py: json.dumps(classes, separators=(',', ':')) is both the stored labels string and the digest input.
    compact = json.dumps(labels, separators=(',', ':'))
    if compact != labels_text:
        raise BundleError('model metadata labels are not in the compact form export_coreml.py writes')
    class_order = hashlib.sha256(compact.encode()).hexdigest()
    if meta['class_order_sha256'] != class_order or not SHA256.fullmatch(class_order):
        raise BundleError('model metadata class_order_sha256 is not the sha256 of its labels')
    if labels_path.read_text(encoding='utf-8').strip() != labels_text:
        raise BundleError(f'{labels_path} differs from the labels in the model metadata')

    parity = json.loads(parity_path.read_text(encoding='utf-8'))
    run_id = meta['run_id']
    if not PRINTABLE.fullmatch(run_id) or len(run_id) > 200:
        raise BundleError('run id must be 1-200 printable ASCII characters')
    if parity.get('run_id') != run_id:
        raise BundleError(f'{parity_path} run_id {parity.get("run_id")!r} differs from the model metadata {run_id!r}')
    if not re.fullmatch(r'[0-9]{1,9}', meta['epoch']):
        raise BundleError(f'model metadata epoch {meta["epoch"]!r} is not a number')
    epoch = int(meta['epoch'])
    if parity.get('epoch') != epoch:
        raise BundleError(f'{parity_path} epoch {parity.get("epoch")!r} differs from the model metadata {epoch}')
    if parity.get('classes') != len(labels):
        raise BundleError(f'{parity_path} has {parity.get("classes")} classes, the model {len(labels)}')
    contract = {
        'input_size': meta['input_size'],
        'letterbox': meta['letterbox'],
        'score': meta['score'],
        'boxes': '[1,A,4] cx,cy,w,h in input pixels',
        'scores': '[1,A,C] objectness x class probability',
        'anchors': parity.get('anchors'),
        'classes': len(labels),
    }
    return {'labels': labels, 'classOrderSha256': class_order, 'runId': run_id, 'epoch': epoch, 'contract': contract}


def archive(package, out_path):
    subprocess.run(
        ['aa', 'archive', '-d', str(package.parent), '-subdir', PACKAGE_NAME, '-include-type', 'df',
         '-exclude-field', AA_EXCLUDED_FIELDS, '-o', str(out_path)],
        check=True, stdin=subprocess.DEVNULL)
    listing = subprocess.run(['aa', 'list', '-i', str(out_path), '-list-format', 'json'],
                             check=True, capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout
    entries = json.loads(listing)
    if not entries or (entries[0].get('TYP'), entries[0].get('PAT')) != ('D', PACKAGE_NAME):
        raise BundleError(f'the archive does not start with the {PACKAGE_NAME} directory')
    for entry in entries:
        kind, path = entry.get('TYP'), entry.get('PAT', '')
        parts = path.split('/')
        if kind not in ('D', 'F') or parts[0] != PACKAGE_NAME or any(p in ('', '.', '..') for p in parts):
            raise BundleError(f'unexpected archive entry: {entry}')
    if len(entries) > MAX_ENTRIES:
        raise BundleError(f'the archive has {len(entries)} entries; the phone accepts at most {MAX_ENTRIES}')


def make_bundle(package, labels_path, parity_path, version, training_export, out_dir, compute_units=None):
    if not VERSION.fullmatch(version):
        raise BundleError(f'--version must match {VERSION.pattern}')
    if not PRINTABLE.fullmatch(training_export) or len(training_export.strip()) == 0 or len(training_export) > 500:
        raise BundleError('--training-export must be 1-500 printable ASCII characters')
    if compute_units is not None and compute_units not in COMPUTE_UNITS:
        raise BundleError(f'--compute-units must be one of {", ".join(COMPUTE_UNITS)}')
    if package.expanduser().is_symlink():
        raise BundleError(f'{package} is a symbolic link; pass the package directory itself')
    package = package.expanduser().resolve()
    check_package(package)
    inputs = read_inputs(package, labels_path.expanduser(), parity_path.expanduser())
    out_dir = out_dir.expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    archive_path = out_dir / f'{version}.aar'
    sidecar_path = out_dir / 'model.json'
    for path in (archive_path, sidecar_path):
        if path.exists():
            raise BundleError(f'{path} exists; choose another --out-dir')
    try:
        archive(package, archive_path)
    except BaseException:
        archive_path.unlink(missing_ok=True)
        raise
    data = archive_path.read_bytes()
    if len(data) > MAX_ARCHIVE_BYTES:
        archive_path.unlink()
        raise BundleError(f'the archive is {len(data)} bytes; the phone accepts at most {MAX_ARCHIVE_BYTES}')
    sidecar = {
        'version': version,
        'archiveSha256': hashlib.sha256(data).hexdigest(),
        'bytes': len(data),
        'classOrderSha256': inputs['classOrderSha256'],
        'labels': inputs['labels'],
        'runId': inputs['runId'],
        'trainingExport': training_export.strip(),
        'epoch': inputs['epoch'],
        'contract': inputs['contract'],
    }
    if compute_units is not None:
        sidecar['computeUnits'] = compute_units
    try:
        with open(sidecar_path, 'x', encoding='utf-8') as handle:  # exclusive: never overwrites
            handle.write(json.dumps(sidecar, indent=1) + '\n')
    except BaseException:
        archive_path.unlink(missing_ok=True)
        raise
    return archive_path, sidecar_path, sidecar


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('package', type=Path, help=f'the {PACKAGE_NAME} directory export_coreml.py wrote')
    parser.add_argument('--version', required=True, help=f'registry version, {VERSION.pattern}')
    parser.add_argument('--training-export', required=True, help='which training export the weights came from')
    parser.add_argument('--out-dir', required=True, type=Path)
    parser.add_argument('--labels', type=Path, help='default: labels.json next to the package')
    parser.add_argument('--parity', type=Path, help='default: parity.json next to the package')
    parser.add_argument('--compute-units', choices=COMPUTE_UNITS,
                        help='Core ML compute units the phone must use for this model (default: not set, the phone default)')
    args = parser.parse_args(argv)
    try:
        archive_path, sidecar_path, sidecar = make_bundle(
            args.package, args.labels or args.package.parent / 'labels.json', args.parity or args.package.parent / 'parity.json',
            args.version, args.training_export, args.out_dir, args.compute_units)
    except (BundleError, OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'make_model_bundle: {error}', file=sys.stderr)
        return 1
    print(json.dumps({'archive': str(archive_path), 'sidecar': str(sidecar_path), 'version': sidecar['version'],
                      'bytes': sidecar['bytes'], 'archiveSha256': sidecar['archiveSha256'],
                      'classes': len(sidecar['labels']), 'runId': sidecar['runId'], 'epoch': sidecar['epoch']}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
