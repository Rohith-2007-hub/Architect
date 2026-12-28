"""
pack_web_models.py — one-off developer tool (never runs for a customer).

Writes the scanned decor (decor.blend) and the pre-simulated cloth (soft_goods.npz) in a form a
browser can read directly, for the houses that are built on the visitor's own device:

  assets/models/web/models.bin   u32 header length, JSON header, then 16-bit / 8-bit arrays
  assets/models/web/*.jpg        the decor's texture maps

  blender -b --factory-startup -P blender/tools/pack_web_models.py
"""
import json
import os
import struct

import bpy
import numpy as np

MODELS = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "assets", "models")
OUT = os.path.join(MODELS, "web")
os.makedirs(OUT, exist_ok=True)
head, blob = {"soft": {}, "decor": {}, "materials": {}}, bytearray()


def put(a):
    a = np.ascontiguousarray(a)
    while len(blob) % 4:
        blob.append(0)
    at = len(blob)
    blob.extend(a.tobytes())
    return {"at": at, "n": int(a.size), "t": {"uint16": "u16", "int8": "i8"}[a.dtype.name]}


def packed(a):
    """Positions or map coordinates as 16-bit steps between their smallest and largest value."""
    lo, hi = a.min(0), a.max(0)
    span = np.maximum(hi - lo, 1e-9)
    return {**put(np.round((a - lo) / span * 65535).astype(np.uint16)), "lo": lo.tolist(), "span": span.tolist()}


soft = np.load(os.path.join(MODELS, "soft_goods.npz"))
for key in soft.files:
    kind, part = key.rsplit("_", 1)
    entry = head["soft"].setdefault(kind, {})
    if part in ("v", "uv"):
        entry[part] = packed(soft[key].astype(np.float64))
    elif part == "l":
        entry["l"] = put(soft[key].astype(np.uint16))
    elif part == "rings":
        entry["rings"] = soft[key].tolist()
    elif part == "s":
        assert (np.diff(soft[key]) == 4).all(), key  # every face has four corners

with bpy.data.libraries.load(os.path.join(MODELS, "decor.blend")) as (src, dst):
    dst.meshes = [m for m in src.meshes if m.startswith("decor_") and m != "decor_art"]
for me in dst.meshes:
    me.calc_loop_triangles()
    L = len(me.loops)
    vi, nr, uv, co = np.empty(L, np.int32), np.empty(L * 3, np.float32), np.empty(L * 2, np.float32), np.empty(len(me.vertices) * 3, np.float32)
    me.loops.foreach_get("vertex_index", vi)
    me.corner_normals.foreach_get("vector", nr)
    me.uv_layers[0].uv.foreach_get("vector", uv)
    me.vertices.foreach_get("co", co)
    tri = np.empty(len(me.loop_triangles) * 3, np.int32)
    me.loop_triangles.foreach_get("loops", tri)
    nq = np.round(nr.reshape(-1, 3) * 127).astype(np.int8)
    rows = np.concatenate([vi[:, None], nq, np.round(uv.reshape(-1, 2) * 8192).astype(np.int64)], 1)
    _, first, back = np.unique(rows, axis=0, return_index=True, return_inverse=True)
    mat = me.materials[0]
    head["decor"][me.name[6:]] = {
        "p": packed(co.reshape(-1, 3)[vi[first]].astype(np.float64)), "n": put(nq[first]), "uv": packed(uv.reshape(-1, 2)[first].astype(np.float64)),
        "i": put(back.ravel()[tri].astype(np.uint16)), "mat": mat.name,
    }
    nodes = mat.node_tree.nodes
    bsdf = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")

    def image_behind(socket):
        while socket.is_linked:
            node = socket.links[0].from_node
            if node.type == "TEX_IMAGE":
                return node.image
            socket = next((s for s in node.inputs if s.is_linked), None)
            if socket is None:
                break
        return None

    maps = {}
    for slot, name in (("albedo", "Base Color"), ("rough", "Roughness"), ("normal", "Normal")):
        img = image_behind(bsdf.inputs[name])
        data = bytes(img.packed_file.data)
        assert data[:2] == b"\xff\xd8", img.name
        file = f"{me.name[6:]}_{slot}.jpg"
        with open(os.path.join(OUT, file), "wb") as f:
            f.write(data)
        maps[slot] = f"/assets/models/web/{file}"
    # The same rule the glTF exporter applies: a wired metal input counts unless it is multiplied by zero.
    metal = bsdf.inputs["Metallic"]
    value = metal.default_value
    if metal.is_linked:
        node = metal.links[0].from_node
        value = 1.0 if node.type != "MATH" else next((s.default_value for s in node.inputs[:2] if not s.is_linked), 1.0)
    head["materials"][mat.name] = {"maps": maps, "metallic": round(float(value), 3)}

# Average colour of every picture (linear light), so bounced light takes on the colour of the floor and walls.
TEXTURES = os.path.normpath(os.path.join(OUT, "..", "..", "textures"))
pictures = {f"/assets/textures/{f}": os.path.join(TEXTURES, f) for f in os.listdir(TEXTURES)}
pictures.update({f"/assets/textures/hd/{f}": os.path.join(TEXTURES, "hd", f) for f in os.listdir(os.path.join(TEXTURES, "hd"))})
pictures.update({m["maps"]["albedo"]: os.path.join(OUT, os.path.basename(m["maps"]["albedo"])) for m in head["materials"].values()})
head["tones"] = {}
for url, path in sorted(pictures.items()):
    if not url.endswith("_albedo.jpg"):
        continue
    im = bpy.data.images.load(path)
    px = np.empty(im.size[0] * im.size[1] * im.channels, np.float32)
    im.pixels.foreach_get(px)
    srgb = px.reshape(-1, im.channels)[::97, :3]
    lin = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4).mean(axis=0)
    head["tones"][url] = [round(float(c), 4) for c in lin]
    bpy.data.images.remove(im)

text = json.dumps(head, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
with open(os.path.join(OUT, "models.bin"), "wb") as f:
    f.write(struct.pack("<I", len(text)) + text + bytes(blob))
print("PACKED", len(blob), "bytes;", {k: v["metallic"] for k, v in head["materials"].items()})
