"""
glb_compact.py — shrinks an exported GLB in place without changing how it looks.

Normals become 16-bit and baked light 8-bit integers (KHR_mesh_quantization, read natively by
Three.js), which makes the download and the graphics memory about a quarter smaller.
"""

import json
import struct

import numpy as np

FLOAT, BYTE, UBYTE, SHORT, USHORT = 5126, 5120, 5121, 5122, 5123


def _read(j, blob, i, dtype, comps):
    a = j["accessors"][i]
    v = j["bufferViews"][a["bufferView"]]
    if v.get("byteStride", 0) not in (0, np.dtype(dtype).itemsize * comps):
        return None
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.frombuffer(blob, dtype, a["count"] * comps, start).reshape(-1, comps)


def compact(path):
    raw = open(path, "rb").read()
    n = struct.unpack_from("<I", raw, 12)[0]
    j = json.loads(raw[20:20 + n])
    blob = raw[28 + n:]
    use = {}
    for m in j.get("meshes", []):
        for p in m["primitives"]:
            for k, i in p["attributes"].items():
                use.setdefault(i, k)
    shared = {}
    for a in j["accessors"]:
        shared[a.get("bufferView")] = shared.get(a.get("bufferView"), 0) + 1
    new = {}
    for i, kind in use.items():
        a = j["accessors"][i]
        if shared.get(a.get("bufferView")) != 1:
            continue
        if kind == "NORMAL" and a["componentType"] == FLOAT:
            src = _read(j, blob, i, "<f4", 3)
            if src is None:
                continue
            out = np.zeros((len(src), 4), "<i2")
            out[:, :3] = np.round(np.clip(src, -1, 1) * 32767)
            a.update(componentType=SHORT, normalized=True)
        elif kind == "COLOR_0" and a["componentType"] == USHORT:
            comps = 4 if a["type"] == "VEC4" else 3
            v = j["bufferViews"][a["bufferView"]]
            if v.get("byteStride", 8) != 8:
                continue
            src = np.frombuffer(blob, "<u2", a["count"] * 4, v.get("byteOffset", 0)).reshape(-1, 4) if comps == 4 or v.get("byteStride") == 8 else None
            if src is None:
                continue
            out = np.full((len(src), 4), 255, "u1")
            out[:, :3] = (src[:, :3].astype(np.uint32) + 128) // 257
            a.update(componentType=UBYTE, normalized=True, type="VEC4")
        else:
            continue
        a.pop("min", None)
        a.pop("max", None)
        new[a["bufferView"]] = (out.tobytes(), out.strides[0])
    images = {im["bufferView"]: im for im in j.get("images", []) if "bufferView" in im}
    parts, at = [], 0
    for k, v in enumerate(j["bufferViews"]):
        if k in new:
            data, v["byteStride"] = new[k]
        else:
            data = blob[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]
        if k in images:  # the label must match the file that was embedded
            images[k]["mimeType"] = "image/jpeg" if data[:2] == b"\xff\xd8" else "image/png"
        v["byteOffset"], v["byteLength"] = at, len(data)
        pad = -len(data) % 4
        parts += [data, b"\0" * pad]
        at += len(data) + pad
    j["buffers"][0]["byteLength"] = at
    if new:
        for key in ("extensionsUsed", "extensionsRequired"):
            j[key] = sorted(set(j.get(key, [])) | {"KHR_mesh_quantization"})
    head = json.dumps(j, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sIIII", b"glTF", 2, 28 + len(head) + at, len(head), 0x4E4F534A))
        f.write(head)
        f.write(struct.pack("<II", at, 0x004E4942))
        f.writelines(parts)
