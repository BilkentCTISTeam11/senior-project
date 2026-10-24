"""A03 read-only GLB evidence. Run with pinned Blender --background --python.
No model saves/exports. A terminal receipt is evidence, never visual acceptance.
"""
import argparse
import contextlib
import hashlib
import importlib
import io
import itertools
import json
import math
import os
from pathlib import Path
import re
import struct
import sys
import tempfile
import uuid

VERSION = 'a03-render-evidence-e3-v1'
BLENDER_IMAGE = 'sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163'
WORKER_IMAGE = 'sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac'
WORKER_SHA = '0efd1ec832c868d8e6a4fd46c619946291c0bfdc0d7998293e6548db31b6b5a9'
MAX_BYTES = 128 * 1024**2
TRANSPORT = 'EXT_meshopt_compression'
ALLOWED = {'KHR_mesh_quantization', 'EXT_texture_webp', 'KHR_texture_transform', 'KHR_lights_punctual',
           'KHR_materials_unlit', 'KHR_materials_pbrSpecularGlossiness', 'KHR_materials_clearcoat',
           'KHR_materials_emissive_strength', 'KHR_materials_transmission', 'KHR_materials_specular',
           'KHR_materials_sheen', 'KHR_materials_ior', 'KHR_materials_volume',
           'KHR_materials_anisotropy', 'KHR_materials_iridescence'}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_file(file, maximum=MAX_BYTES):
    file = Path(file)
    require(file.is_file() and file.stat().st_size <= maximum, 'MISSING_OR_OVERSIZE_FILE')
    with file.open('rb') as stream:
        data = stream.read(maximum + 1)
    require(len(data) <= maximum, 'OVERSIZE_FILE')
    return data


def strict_json(data):
    def invalid(value):
        raise ValueError('NONFINITE_JSON')
    def number(value):
        result = float(value)
        require(math.isfinite(result), 'NONFINITE_JSON')
        return result
    return json.loads(data, parse_constant=invalid, parse_float=number)


def glb(data):
    require(len(data) >= 20 and struct.unpack_from('<III', data) == (0x46546C67, 2, len(data)), 'INVALID_GLB')
    offset, document, binary = 12, None, None
    while offset < len(data):
        require(offset + 8 <= len(data), 'INVALID_CHUNK')
        length, kind = struct.unpack_from('<II', data, offset)
        offset += 8
        require(length % 4 == 0 and offset + length <= len(data), 'INVALID_CHUNK')
        chunk = data[offset:offset + length]
        offset += length
        if kind == 0x4E4F534A and document is None and binary is None:
            document = strict_json(chunk)
        elif kind == 0x004E4942 and document is not None and binary is None:
            binary = chunk
        else:
            raise ValueError('UNSUPPORTED_CHUNK')
    require(document and binary is not None and document.get('asset', {}).get('version') == '2.0', 'INVALID_GLB_JSON')
    require(document.get('buffers') and all(not b.get('uri') for b in document['buffers']), 'EXTERNAL_BUFFER')
    require(all(not i.get('uri') for i in document.get('images', [])), 'EXTERNAL_IMAGE')
    require(not document.get('skins') and not document.get('animations'), 'NONSTATIC_MODEL')
    require(len(document.get('scenes', [])) == 1 and document.get('scene') == 0, 'AMBIGUOUS_SCENES')
    return document, binary


def extension_inventory(document):
    names = set(document.get('extensionsUsed', [])) | set(document.get('extensionsRequired', []))
    def visit(value):
        if isinstance(value, dict):
            names.update(value.get('extensions', {}))
            for item in value.values():
                visit(item)
        elif isinstance(value, list):
            for item in value:
                visit(item)
    visit(document)
    require(names <= set(document.get('extensionsUsed', [])), 'UNDECLARED_EXTENSION')
    return names


def bounds_contract(bounds):
    return (isinstance(bounds, dict) and all(isinstance(bounds.get(k), list) and len(bounds[k]) == 3
            and all(type(x) in (int, float) and math.isfinite(x) for x in bounds[k]) for k in ('min', 'max'))
            and all(bounds['max'][i] > bounds['min'][i] for i in range(3)))


def equal_bounds(actual, expected):
    require(bounds_contract(actual) and bounds_contract(expected), 'INVALID_BOUNDS')
    for i in range(3):
        tolerance = max(1e-5, (expected['max'][i] - expected['min'][i]) * 1e-4)
        for side in ('min', 'max'):
            require(abs(actual[side][i] - expected[side][i]) <= tolerance, 'IMPORTED_BOUNDS_MISMATCH')


def disjoint(out, files):
    for file in files:
        root = Path(file).resolve().parent
        require(out != root and not out.is_relative_to(root) and not root.is_relative_to(out), 'INPUT_OUTPUT_OVERLAP')


def verify_inputs(row, input_file, output):
    require(row.get('schema_version') == 1 and isinstance(row.get('source_id'), str)
            and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}', row['source_id']), 'INPUT_ID')
    require(row.get('blender_image_digest') == BLENDER_IMAGE, 'BLENDER_IMAGE_PIN')
    require(type(row.get('expected_triangle_count')) is int and row['expected_triangle_count'] > 0, 'EXPECTED_TRIANGLES')
    require(bounds_contract(row.get('expected_bounds')), 'EXPECTED_BOUNDS')
    require(Path(row.get('source_path', '')).is_absolute() and re.fullmatch(r'[a-f0-9]{64}', row.get('input_sha256', '')), 'SOURCE_CONTRACT')
    source = Path(row['source_path']).resolve(strict=True)
    original = read_file(source)
    require(digest(original) == row['input_sha256'], 'SOURCE_HASH')
    source_document, _ = glb(original)
    original_extensions = extension_inventory(source_document)
    require(original_extensions <= ALLOWED | {TRANSPORT}, 'UNSUPPORTED_SOURCE_EXTENSION')
    render_file, render_bytes, bridge = source, original, None
    guarded = [source, input_file, __file__]
    if row.get('decoder_receipt'):
        reference = row['decoder_receipt']
        require(Path(reference['path']).is_absolute(), 'DECODER_RECEIPT_PATH')
        receipt_file = Path(reference['path']).resolve(strict=True)
        receipt_bytes = read_file(receipt_file)
        require(digest(receipt_bytes) == reference['sha256'], 'DECODER_RECEIPT_HASH')
        bridge = strict_json(receipt_bytes)
        require(bridge.get('schema_version') == 1 and bridge.get('kind') == 'meshopt_evidence_bridge'
                and bridge.get('recipe_version') == 'a03-meshopt-evidence-v1'
                and bridge.get('status') == 'evidence_only' and bridge.get('terminal') is True
                and bridge.get('source_id') == row['source_id'] and bridge.get('visual_pass') is False
                and bridge.get('import_ready') is False, 'DECODER_RECEIPT_CONTRACT')
        require(bridge['source']['sha256'] == row['input_sha256'] and Path(bridge['source']['path']).resolve(strict=True) == source
                and bridge['source']['bytes'] == len(original) and bridge.get('source_hash_unchanged') is True, 'DECODER_SOURCE_CHAIN')
        require(bridge.get('removed_extensions') == [TRANSPORT] and TRANSPORT in original_extensions
                and set(bridge.get('source_extensions', [])) == original_extensions, 'DECODER_EXTENSION_CHAIN')
        require(bridge['runtime']['imageId'] == WORKER_IMAGE and bridge['runtime']['workerSha256'] == WORKER_SHA
                and re.fullmatch(r'[a-f0-9]{64}', bridge.get('tool_sha256', '')), 'DECODER_RUNTIME_PIN')
        require(re.fullmatch(r'[a-f0-9]{64}', bridge['comparison'].get('canonical_sha256', '')), 'DECODER_CANONICAL_EVIDENCE')
        for key in ('source', 'intermediate'):
            metric = bridge['comparison'][key]
            require(metric['triangles'] == row['expected_triangle_count'], 'DECODER_TRIANGLE_CHAIN')
            equal_bounds(metric['bounds'], row['expected_bounds'])
        render_file = Path(bridge['intermediate']['path']).resolve(strict=True)
        require(render_file.parent == receipt_file.parent and render_file.name == 'evidence-only.glb', 'DECODER_OUTPUT_PATH')
        render_bytes = read_file(render_file)
        require(digest(render_bytes) == bridge['intermediate']['sha256'] and len(render_bytes) == bridge['intermediate']['bytes'], 'DECODER_INTERMEDIATE_HASH')
        guarded += [receipt_file, render_file]
    else:
        require(TRANSPORT not in original_extensions, 'MESHOPT_REQUIRES_VERIFIED_BRIDGE')
    document, binary = glb(render_bytes)
    retained = extension_inventory(document)
    require(retained <= ALLOWED and retained == original_extensions - ({TRANSPORT} if bridge else set()), 'UNSUPPORTED_OR_LOST_EXTENSION')
    if bridge:
        require({x['name'] for x in bridge['comparison']['retained_extensions']} == retained, 'RETAINED_EXTENSION_CHAIN')
    disjoint(output, guarded)
    return source, original, render_file, render_bytes, document, binary, bridge


def image_bytes(document, binary, image):
    require(type(image.get('bufferView')) is int and image.get('mimeType') in ('image/png', 'image/jpeg', 'image/webp'), 'IMAGE_CONTRACT')
    view = document['bufferViews'][image['bufferView']]
    start, length = view.get('byteOffset', 0), view['byteLength']
    require(view.get('buffer', 0) == 0 and type(start) is int and type(length) is int and start >= 0 and length > 0 and start + length <= len(binary), 'IMAGE_BUFFER')
    return binary[start:start + length]


def decoded_image(bpy, image):
    import numpy as np
    width, height = image.size[:]
    require(width > 0 and height > 0, 'IMAGE_SIZE')
    pixels = np.empty(len(image.pixels), dtype=np.float32)
    require(pixels.size > 0 and pixels.size % (width * height) == 0
            and pixels.size // (width * height) in (1, 2, 3, 4), 'MISSING_IMAGE_PIXELS')
    image.pixels.foreach_get(pixels)
    require(bool(np.isfinite(pixels).all()), 'NONFINITE_IMAGE_PIXELS')
    return {'width': width, 'height': height, 'channels': image.channels,
            'pixel_components': int(pixels.size // (width * height)),
            'decoded_pixel_sha256': digest(pixels.tobytes())}


class ImportLog:
    def __init__(self):
        self.records = []
    def info(self, message, *args, **kwargs):
        self.records.append(('INFO', str(message)))
    debug = info
    profile = info
    def warning(self, message, *args, **kwargs):
        self.records.append(('WARNING', str(message)))
    def error(self, message, *args, **kwargs):
        self.records.append(('ERROR', str(message)))
    critical = error


def shader_snapshot(material):
    """Record defaults, links, textures and nested groups, without changing shaders."""
    seen, trees = {}, []
    def value(v):
        if isinstance(v, (str, bool, int)) or v is None:
            return v
        if isinstance(v, float):
            require(math.isfinite(v), 'NONFINITE_SHADER_VALUE')
            return v
        if hasattr(v, 'name_full'):
            return {'datablock': v.name_full}
        try:
            return [value(x) for x in v]
        except TypeError:
            raise ValueError('UNSUPPORTED_SHADER_VALUE')
    def tree_snapshot(tree):
        pointer = tree.as_pointer()
        if pointer in seen:
            return seen[pointer]
        index = len(trees)
        seen[pointer] = index
        nodes = list(tree.nodes)
        snapshot = {'nodes': [], 'links': []}
        trees.append(snapshot)
        for node in nodes:
            item = {'type': node.bl_idname, 'name': node.name,
                    'inputs': [{'name': socket.name, 'identifier': socket.identifier,
                                'default': value(socket.default_value) if hasattr(socket, 'default_value') else None}
                               for socket in node.inputs]}
            for key in ('operation', 'blend_type', 'interpolation', 'extension', 'uv_map'):
                if hasattr(node, key):
                    item[key] = value(getattr(node, key))
            if node.type == 'TEX_IMAGE':
                require(node.image is not None, 'EMPTY_IMAGE_SHADER')
                item['image'] = node.image.name
            if node.type == 'GROUP':
                require(node.node_tree is not None, 'EMPTY_SHADER_GROUP')
                item['group'] = tree_snapshot(node.node_tree)
            snapshot['nodes'].append(item)
        snapshot['links'] = [{'from': [nodes.index(link.from_node), link.from_socket.identifier],
                              'to': [nodes.index(link.to_node), link.to_socket.identifier]} for link in tree.links]
        return index
    tree_snapshot(material.node_tree)
    return trees


MATERIAL_CACHE_TYPES = {'blender_mat': 'Material', 'blender_nodetree': 'ShaderNodeTree'}


def material_payload_json(value):
    try:
        return json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':'))
    except (TypeError, ValueError):
        raise ValueError('MATERIAL_EXTENSION_DATA_LOSS') from None


def freeze_material_extensions(document, materials):
    """Freeze exact JSON before Blender.create can attach runtime RNA caches."""
    raw_materials = document.get('materials', [])
    require(len(materials) == len(raw_materials), 'MATERIAL_EXTENSION_DATA_LOSS')
    def reject_reserved(value):
        if isinstance(value, dict):
            require(not set(value).intersection(MATERIAL_CACHE_TYPES), 'RESERVED_SOURCE_MATERIAL_CACHE_KEY')
            for child in value.values():
                reject_reserved(child)
        elif isinstance(value, list):
            for child in value:
                reject_reserved(child)
    frozen = []
    for raw, parsed in zip(raw_materials, materials):
        source = raw.get('extensions', {})
        require(isinstance(source, dict), 'MATERIAL_EXTENSION_DATA_LOSS')
        require(all(name in ALLOWED and name.startswith('KHR_materials_') and isinstance(payload, dict)
                    for name, payload in source.items()), 'MATERIAL_EXTENSION_BOUNDARY')
        reject_reserved(source)
        actual = parsed.extensions if parsed.extensions is not None else {}
        require(isinstance(actual, dict) and material_payload_json(actual) == material_payload_json(source),
                'MATERIAL_EXTENSION_DATA_LOSS')
        frozen.append(strict_json(material_payload_json(source)))
    return frozen


def compare_material_extensions(frozen, materials, bpy_types):
    """Allow only newly attached, genuinely typed RNA caches at one boundary."""
    require(len(materials) == len(frozen), 'MATERIAL_EXTENSION_DATA_LOSS')
    evidence = []
    for source, parsed in zip(frozen, materials):
        actual = parsed.extensions if parsed.extensions is not None else {}
        require(isinstance(actual, dict) and set(actual) == set(source), 'MATERIAL_EXTENSION_DATA_LOSS')
        caches = []
        for extension, payload in actual.items():
            require(isinstance(payload, dict), 'MATERIAL_EXTENSION_DATA_LOSS')
            added = set(payload) - set(source[extension])
            require(added <= set(MATERIAL_CACHE_TYPES), 'MATERIAL_EXTENSION_DATA_LOSS')
            # Never recurse with a key mask: nested texture/factor dictionaries
            # and every original source property remain exact JSON comparisons.
            content = {key: value for key, value in payload.items() if key not in added}
            require(material_payload_json(content) == material_payload_json(source[extension]),
                    'MATERIAL_EXTENSION_DATA_LOSS')
            for key in sorted(added):
                type_name = MATERIAL_CACHE_TYPES[key]
                value = payload[key]
                require(isinstance(value, getattr(bpy_types, type_name))
                        and getattr(getattr(value, 'bl_rna', None), 'identifier', None) == type_name,
                        'MATERIAL_CACHE_TYPE_MISMATCH')
                caches.append({'extension': extension, 'key': key, 'rna_type': type_name})
        evidence.append(caches)
    return evidence


def import_document(bpy, file, document, binary):
    import addon_utils
    if not addon_utils.check('io_scene_gltf2')[1]:
        require(addon_utils.enable('io_scene_gltf2', default_set=False, persistent=False) is not None, 'BUILTIN_GLTF_ADDON_UNAVAILABLE')
    import io_scene_gltf2
    from io_scene_gltf2.io.imp.gltf2_io_gltf import glTFImporter
    try:
        from io_scene_gltf2.blender.imp.gltf2_blender_gltf import BlenderGlTF
    except ImportError:
        from io_scene_gltf2.blender.imp.blender_gltf import BlenderGlTF
    # Use actual installed operator defaults; no guessed material reconstruction.
    settings = {p.identifier: p.default for p in bpy.ops.import_scene.gltf.get_rna_type().properties if hasattr(p, 'default')}
    settings.update(import_user_extensions=[], import_pack_images=True, merge_vertices=False,
                    import_shading='NORMALS', import_webp_texture=True, loglevel=10)
    importer = glTFImporter(str(file), settings)
    managed = set(importer.extensions_managed)
    require(extension_inventory(document) <= managed, 'PINNED_IMPORTER_EXTENSION_UNSUPPORTED')
    if callable(getattr(importer.log, 'flush', None)):
        importer.log.flush()
    log = ImportLog()
    importer.log = log
    messages = io.StringIO()
    with contextlib.redirect_stdout(messages), contextlib.redirect_stderr(messages):
        importer.read()
        importer.checks()
        frozen_extensions = freeze_material_extensions(document, importer.data.materials or [])
        BlenderGlTF.create(importer)
        cache_evidence = compare_material_extensions(frozen_extensions, importer.data.materials or [], bpy.types)
    require(not any(level in ('WARNING', 'ERROR') for level, _ in log.records), 'IMPORT_WARNING_OR_ERROR')
    require(not re.search(r'\b(warning|error|unsupported|missing|failed)\b', messages.getvalue(), re.I), 'IMPORT_DIAGNOSTIC_FAILURE')
    images = []
    for index, raw in enumerate(document.get('images', [])):
        data = image_bytes(document, binary, raw)
        name = getattr(importer.data.images[index], 'blender_image_name', None)
        require(name and name in bpy.data.images, 'IMPORTED_IMAGE_MISSING')
        actual = bpy.data.images[name]
        require(actual.packed_file and digest(actual.packed_file.data) == digest(data), 'IMPORTED_IMAGE_BYTES_CHANGED')
        # Independently decode the exact embedded bytes; compare actual importer
        # image dimensions against the image decoder, not declared metadata.
        suffix = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp'}[raw['mimeType']]
        with tempfile.NamedTemporaryFile(suffix=suffix) as temporary:
            temporary.write(data)
            temporary.flush()
            check = bpy.data.images.load(temporary.name, check_existing=False)
            expected = decoded_image(bpy, check)
            bpy.data.images.remove(check)
        evidence = decoded_image(bpy, actual)
        require((evidence['width'], evidence['height']) == (expected['width'], expected['height']), 'IMPORTED_IMAGE_DIMENSIONS')
        images.append({'index': index, 'name': name, 'mime': raw['mimeType'], 'sha256': digest(data), **evidence})
    materials = []
    for index, raw in enumerate(document.get('materials', [])):
        imported = importer.data.materials[index]
        mapping = getattr(imported, 'blender_material', None)
        require(mapping, 'IMPORTED_MATERIAL_MISSING')
        variants = []
        for name in sorted(set(mapping.values())):
            material = bpy.data.materials.get(name)
            require(material and material.use_nodes and material.node_tree, 'MATERIAL_SUBSTITUTION')
            nodes = list(material.node_tree.nodes)
            require(any(n.type == 'OUTPUT_MATERIAL' for n in nodes) and material.node_tree.links, 'MISSING_MATERIAL_SHADER')
            variants.append({'name': name, 'node_types': sorted(n.bl_idname for n in nodes),
                             'image_nodes': sorted(n.image.name for n in nodes if n.type == 'TEX_IMAGE' and n.image),
                             'links': len(material.node_tree.links), 'shader_snapshot': shader_snapshot(material)})
        materials.append({'index': index, 'source_material': raw, 'extensions': raw.get('extensions', {}), 'shader_evidence': variants,
                          'runtime_cache_evidence': cache_evidence[index]})
    # Every referenced texture image must occur in some imported material shader;
    # unused or unmapped data is quarantined, not silently treated as imported.
    used_image_names = {name for mat in materials for variant in mat['shader_evidence'] for name in variant['image_nodes']}
    for texture in document.get('textures', []):
        index = texture.get('extensions', {}).get('EXT_texture_webp', {}).get('source', texture.get('source'))
        require(type(index) is int and 0 <= index < len(images) and images[index]['name'] in used_image_names, 'TEXTURE_NOT_IN_IMPORTED_SHADER')
    return {'extensions_supported': sorted(managed), 'images': images, 'materials': materials, 'log': log.records}


def evaluated_geometry(bpy):
    from mathutils import Vector
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points, triangles = [], 0
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH':
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        try:
            mesh.calc_loop_triangles()
            triangles += len(mesh.loop_triangles)
            for vertex in mesh.vertices:
                xyz = evaluated.matrix_world @ vertex.co
                require(all(math.isfinite(x) for x in xyz), 'NONFINITE_WORLD_POSITION')
                points.append(tuple(xyz))
        finally:
            evaluated.to_mesh_clear()
    require(points and triangles > 0, 'NO_IMPORTED_MESH')
    bounds = {k: [operation(v[i] for v in points) for i in range(3)] for k, operation in [('min', min), ('max', max)]}
    require(bounds_contract(bounds), 'DEGENERATE_WORLD_BOUNDS')
    return bounds, triangles



def source_duplicate_faces(document, binary):
    """Independently count exact duplicate index triples, never geometric degeneracy."""
    reason = 'E3_SOURCE_TOPOLOGY_UNSUPPORTED'
    def integer(value, minimum=0):
        require(type(value) is int and value >= minimum, reason)
        return value
    try:
        require(len(document['meshes']) == 1 and len(document['meshes'][0]['primitives']) == 1, reason)
        require(not document['meshes'][0].get('weights'), reason)
        nodes = document['nodes']
        mesh_nodes = [i for i, node in enumerate(nodes) if 'mesh' in node]
        require(len(mesh_nodes) == 1 and type(nodes[mesh_nodes[0]]['mesh']) is int
                and nodes[mesh_nodes[0]]['mesh'] == 0, reason)
        require(len(document['scenes']) == 1 and type(document['scene']) is int and document['scene'] == 0, reason)
        pending = list(document['scenes'][0]['nodes'])
        seen = set()
        while pending:
            index = integer(pending.pop())
            require(index < len(nodes) and index not in seen, reason)
            seen.add(index)
            node = nodes[index]
            require('skin' not in node and not node.get('weights') and
                    'EXT_mesh_gpu_instancing' not in node.get('extensions', {}), reason)
            pending.extend(node.get('children', []))
        require(mesh_nodes[0] in seen, reason)
        primitive = document['meshes'][0]['primitives'][0]
        require(type(primitive.get('mode', 4)) is int and primitive.get('mode', 4) == 4
                and not primitive.get('targets'), reason)
        accessors = document['accessors']
        position_index = integer(primitive['attributes']['POSITION'])
        position = accessors[position_index]
        require(position['type'] == 'VEC3' and 'sparse' not in position, reason)
        vertex_count = integer(position['count'], 1)
        indices_index = integer(primitive['indices'])
        indices = accessors[indices_index]
        require(indices['type'] == 'SCALAR' and type(indices['componentType']) is int
                and indices['componentType'] in (5121, 5123, 5125)
                and indices.get('normalized', False) is False and 'sparse' not in indices, reason)
        count = integer(indices['count'], 3)
        require(count % 3 == 0, reason)
        view = document['bufferViews'][integer(indices['bufferView'])]
        require(integer(view.get('buffer', 0)) == 0 and 'byteStride' not in view
                and not view.get('extensions'), reason)
        require(len(document['buffers']) == 1 and not document['buffers'][0].get('uri'), reason)
        buffer_size = integer(document['buffers'][0]['byteLength'], 1)
        require(buffer_size <= len(binary) <= buffer_size + 3, reason)
        view_offset = integer(view.get('byteOffset', 0))
        view_size = integer(view['byteLength'], 1)
        accessor_offset = integer(indices.get('byteOffset', 0))
        code, width = {5121: ('B', 1), 5123: ('H', 2), 5125: ('I', 4)}[indices['componentType']]
        require(view_offset + view_size <= buffer_size and view_offset % width == 0
                and accessor_offset % width == 0 and accessor_offset + count * width <= view_size, reason)
        offset = view_offset + accessor_offset
        faces, used = set(), set()
        for i in range(0, count, 3):
            triangle = struct.unpack_from('<' + code * 3, binary, offset + i * width)
            require(all(index < vertex_count for index in triangle) and len(set(triangle)) == 3, reason)
            faces.add(tuple(sorted(triangle)))
            used.update(triangle)
        # The pinned importer builds vertices from sorted unique *indices* per
        # primitive with merge_vertices=False. Positions/UVs never define identity.
        ranks = {index: rank for rank, index in enumerate(sorted(used))}
        topology = sorted(tuple(ranks[index] for index in face) for face in faces)
        return {'source_triangle_count': count // 3, 'source_duplicate_face_count': count // 3 - len(faces),
                'source_unique_triangle_count': len(faces), 'source_position_count': vertex_count,
                'import_vertex_count': len(used), 'topology': topology}
    except (KeyError, IndexError, TypeError, struct.error, AttributeError):
        raise ValueError(reason) from None


def evaluated_triangle_topology(bpy):
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    require(len(objects) == 1, 'E3_EVALUATED_TOPOLOGY_MISMATCH')
    evaluated = objects[0].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = evaluated.to_mesh()
    try:
        mesh.calc_loop_triangles()
        return len(mesh.vertices), [tuple(sorted(triangle.vertices)) for triangle in mesh.loop_triangles]
    finally:
        evaluated.to_mesh_clear()


def triangle_count_evidence(document, binary, expected, actual, evaluated_topology):
    require(type(expected) is int and type(actual) is int and expected > 0 and actual > 0,
            'IMPORTED_TRIANGLES_MISMATCH')
    if actual == expected:
        return {'policy': 'exact', 'worker_expected_triangle_count': expected,
                'predicted_triangle_count': expected, 'evaluated_triangle_count': actual}
    proof = source_duplicate_faces(document, binary)
    duplicates = proof['source_duplicate_face_count']
    predicted = proof['source_triangle_count'] - duplicates
    require(proof['source_triangle_count'] == expected and duplicates > 0 and predicted == actual,
            'IMPORTED_TRIANGLES_MISMATCH')
    vertices, faces = evaluated_topology()
    require(type(vertices) is int and vertices == proof['import_vertex_count']
            and len(faces) == actual and all(len(face) == 3 and all(type(v) is int for v in face) for face in faces),
            'E3_EVALUATED_TOPOLOGY_MISMATCH')
    actual_topology = sorted(tuple(sorted(face)) for face in faces)
    require(actual_topology == proof['topology'], 'E3_EVALUATED_TOPOLOGY_MISMATCH')
    source_digest = digest(json.dumps(proof['topology'], separators=(',', ':')).encode())
    actual_digest = digest(json.dumps(actual_topology, separators=(',', ':')).encode())
    return {'policy': 'source_duplicate_index_faces_v1', 'canonicalization': 'unordered_vertex_index_triples',
            'worker_expected_triangle_count': expected,
            'source_triangle_count': proof['source_triangle_count'], 'source_duplicate_face_count': duplicates,
            'predicted_triangle_count': predicted, 'evaluated_triangle_count': actual,
            'source_position_count': proof['source_position_count'], 'import_vertex_count': vertices,
            'source_topology_sha256': source_digest, 'evaluated_topology_sha256': actual_digest}


def setup_camera(bpy, bounds, direction, label):
    from mathutils import Vector
    corners = [Vector(v) for v in itertools.product(*zip(bounds['min'], bounds['max']))]
    centre = (Vector(bounds['min']) + Vector(bounds['max'])) / 2
    extent = (Vector(bounds['max']) - Vector(bounds['min'])).length
    vector = Vector(direction).normalized()
    position = centre + vector * extent * 3
    camera_data = bpy.data.cameras.new('evidence-' + label)
    camera = bpy.data.objects.new(camera_data.name, camera_data)
    bpy.context.scene.collection.objects.link(camera)
    camera.location = position
    camera.rotation_euler = (centre - position).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.view_layer.update()
    inverse = camera.matrix_world.inverted()
    projected = [inverse @ point for point in corners]
    # Camera looks along -Z. Use all 8 corners, including complete depth range.
    max_x, max_y = max(abs(p.x) for p in projected), max(abs(p.y) for p in projected)
    depths = [-p.z for p in projected]
    camera_data.type = 'ORTHO'
    camera_data.ortho_scale = 2 * max(max_x, max_y) * 1.15
    padding = max(extent * .1, 1e-4)
    camera_data.clip_start = max(1e-6, min(depths) - padding)
    camera_data.clip_end = max(depths) + padding
    require(camera_data.clip_start < min(depths) and camera_data.clip_end > max(depths), 'CAMERA_CLIPPING')
    scene = bpy.context.scene
    scene.camera = camera
    from bpy_extras.object_utils import world_to_camera_view
    normalized = [world_to_camera_view(scene, camera, p) for p in corners]
    require(all(.001 < p.x < .999 and .001 < p.y < .999 and camera_data.clip_start < p.z < camera_data.clip_end for p in normalized), 'CAMERA_FIT')
    return {'label': label, 'coordinate_direction': list(direction), 'position': list(position), 'target': list(centre),
            'projection': 'ORTHO', 'ortho_scale': camera_data.ortho_scale, 'clip_start': camera_data.clip_start,
            'clip_end': camera_data.clip_end, 'projected_corners': [list(p) for p in normalized]}


def lighting(bpy, bounds):
    from mathutils import Vector
    scene = bpy.context.scene
    world = bpy.data.worlds.new('evidence-neutral-world')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (.2, .2, .2, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = .7
    scene.world = world
    centre = (Vector(bounds['min']) + Vector(bounds['max'])) / 2
    extent = (Vector(bounds['max']) - Vector(bounds['min'])).length
    for index, direction in enumerate(((3, -4, 5), (-4, -1, 3), (1, 4, 4))):
        data = bpy.data.lights.new('evidence-area-' + str(index), 'AREA')
        data.energy, data.shape, data.size = 300 * extent * extent, 'DISK', extent * 2
        obj = bpy.data.objects.new(data.name, data)
        scene.collection.objects.link(obj)
        obj.location = centre + Vector(direction).normalized() * extent * 3
        obj.rotation_euler = (centre - obj.location).to_track_quat('-Z', 'Y').to_euler()


def atomic_json(file, value):
    data = (json.dumps(value, sort_keys=True, allow_nan=False, indent=2) + '\n').encode()
    temporary = file.with_name('.receipt-' + uuid.uuid4().hex + '.tmp')
    with temporary.open('xb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.link(temporary, file)
    finally:
        temporary.unlink()


def main():
    import bpy
    require(tuple(bpy.app.version) == (4, 2, 3), 'BLENDER_VERSION_REQUIRES_4_2_3')
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    input_file, output = Path(args.input).resolve(strict=True), Path(args.output).resolve()
    row = strict_json(read_file(input_file))
    source, original, render_file, render_bytes, document, binary, bridge = verify_inputs(row, input_file, output)
    output.mkdir()  # Exclusive: never resume a partial directory.
    # Start empty and leave every imported model datablock/transform unchanged.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.scale_length = 1
    imported = import_document(bpy, render_file, document, binary)
    excluded = []
    for obj in scene.objects:
        if obj.type in ('CAMERA', 'LIGHT'):
            excluded.append({'name': obj.name, 'type': obj.type})
            obj.hide_render = True
    bounds, triangles = evaluated_geometry(bpy)
    expected = row['expected_bounds']
    mapped = {'min': [expected['min'][0], -expected['max'][2], expected['min'][1]],
              'max': [expected['max'][0], -expected['min'][2], expected['max'][1]]}
    triangle_evidence = triangle_count_evidence(document, binary, row['expected_triangle_count'], triangles,
                                                lambda: evaluated_triangle_topology(bpy))
    equal_bounds(bounds, mapped)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 2
    scene.render.resolution_x = scene.render.resolution_y = 1000
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.film_transparent = False
    lighting(bpy, bounds)
    views = []
    for label, direction in [('coordinate-plus-Z-front', (0, -1, 0)),
                             ('coordinate-front-right', (1, -1, 1)), ('coordinate-rear-left', (-1, 1, 1))]:
        view = setup_camera(bpy, bounds, direction, label)
        temporary = output / ('.' + label + '-' + uuid.uuid4().hex + '.png')
        scene.render.filepath = str(temporary)
        bpy.ops.render.render(write_still=True)
        data = read_file(temporary)
        image = bpy.data.images.load(str(temporary), check_existing=False)
        evidence = decoded_image(bpy, image)
        bpy.data.images.remove(image)
        require(evidence['width'] >= 1000 and evidence['height'] >= 1000 and data.startswith(b'\x89PNG\r\n\x1a\n'), 'PNG_READBACK')
        file = output / (label + '.png')
        os.link(temporary, file)
        temporary.unlink()
        require(digest(read_file(file)) == digest(data), 'PUBLISHED_PNG_HASH')
        views.append({**view, **evidence, 'path': str(file), 'bytes': len(data), 'sha256': digest(data)})
    for material in imported['materials']:
        for variant in material['shader_evidence']:
            require(shader_snapshot(bpy.data.materials[variant['name']]) == variant['shader_snapshot'], 'IMPORTED_MATERIAL_CHANGED')
    # Source and bridge chain revalidated after all renders, not only at startup.
    verify_inputs(row, input_file, output)
    require(digest(read_file(source)) == digest(original) and digest(read_file(render_file)) == digest(render_bytes), 'SOURCE_CHANGED')
    receipt = {'schema_version': 1, 'kind': 'final_glb_visual_evidence', 'recipe_version': VERSION,
               'source_id': row['source_id'], 'source': {'path': str(source), 'sha256': digest(original)},
               'render_input': {'path': str(render_file), 'sha256': digest(render_bytes)},
               'decoder_receipt': row.get('decoder_receipt'), 'decoder_comparison_sha256': bridge['comparison']['canonical_sha256'] if bridge else None,
               'blender_image_digest': row['blender_image_digest'], 'blender_version': bpy.app.version_string,
               'renderer_sha256': digest(read_file(__file__)), 'source_extensions': sorted(extension_inventory(glb(original)[0])),
               'render_extensions': sorted(extension_inventory(document)), 'expected_bounds_gltf': expected,
               'world_bounds_blender': bounds, 'expected_triangle_count': row['expected_triangle_count'], 'actual_triangle_count': triangles,
               'triangle_count_evidence': triangle_evidence,
               'import_evidence': imported, 'excluded_imported_cameras_lights': excluded, 'views': views,
               'terminal': True, 'status': 'evidence_only', 'source_hash_unchanged': True,
               'visual_pass': False, 'import_ready': False}
    atomic_json(output / 'receipt.json', receipt)
    print(json.dumps({'source_id': row['source_id'], 'status': 'evidence_only', 'views': len(views)}))


if __name__ == '__main__':
    main()
