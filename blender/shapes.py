"""
shapes.py — geometry helpers for detailed furniture: softly bevelled joinery with directed
wood grain, turned and lofted forms, tubes, pleated cloth, and pre-simulated soft goods.

All helpers work in the local frame of a furniture root (Blender Z-up, metres).
"""

import math
import os
import zlib

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

from furniture_assets import link_obj

MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "models")
_soft = None
GRAIN_MATS = ("walnut", "teak", "oak", "wood")


def _finish(name, me, loc, mat, col, parent, rot=None):
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    ob.location = loc
    if rot:
        ob.rotation_euler = rot
    if parent is not None:
        ob.parent = parent
    return link_obj(ob, col)


def mesh_from_arrays(name, verts, loops, starts, uvs=None, smooth=True):
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", np.asarray(verts, np.float32).ravel())
    me.loops.add(len(loops))
    me.loops.foreach_set("vertex_index", np.asarray(loops, np.int32))
    me.polygons.add(len(starts))
    me.polygons.foreach_set("loop_start", np.asarray(starts, np.int32))
    if uvs is not None:
        me.uv_layers.new(name="UVMap").uv.foreach_set("vector", np.asarray(uvs, np.float32).ravel())
    me.update(calc_edges=True)
    me.polygons.foreach_set("use_smooth", np.full(len(starts), bool(smooth)))
    return me


def box(name, size, loc, mat, col, parent, bevel=0.004, seg=1, rot=None, grain=None):
    """Bevelled box: broad faces stay flat, edges catch the light. Grain follows the longest side."""
    if min(size) <= 0.0015:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
    flat = set()
    bw = min(bevel, min(size) * 0.46)
    if bw > 0.0008 and seg > 0:
        res = bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bw, segments=seg, affect="EDGES", clamp_overlap=True)
        flat = set(res["faces"])
    bm.normal_update()
    uvl = bm.loops.layers.uv.verify()
    long_ax = {"x": 0, "y": 1, "z": 2}.get(grain, max(range(3), key=lambda i: size[i]))
    seed = zlib.crc32(name.encode())
    ou, ov = (seed % 977) / 977 * 1.7, (seed // 977 % 991) / 991 * 1.7  # every board shows other grain
    for f in bm.faces:
        f.smooth = f in flat
        n = max(range(3), key=lambda i: abs(f.normal[i]))
        axes = [i for i in range(3) if i != n]
        if axes[1] == long_ax:
            axes.reverse()
        for lp in f.loops:
            c = lp.vert.co
            lp[uvl].uv = (c[axes[0]] + ou, c[axes[1]] + ov)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return _finish(name, me, loc, mat, col, parent, rot)


def _grid_faces(rows, cols, closed):
    loops, n = [], cols
    for j in range(rows - 1):
        for i in range(cols if closed else cols - 1):
            k = (i + 1) % n
            loops += [j * n + i, j * n + k, (j + 1) * n + k, (j + 1) * n + i]
    return loops


def loft(name, rings, mat, col, parent, loc=(0, 0, 0), cap_bottom=True, cap_top=True, smooth=True, rot=None, solid=None):
    """Skin a stack of closed rings (each a list of (x, y, z), bottom to top, counter-clockwise)."""
    rows, n = len(rings), len(rings[0])
    verts = [p for r in rings for p in r]
    loops = _grid_faces(rows, n, True)
    starts = list(range(0, len(loops), 4))
    uv, acc = [], [0.0]
    for a, b in zip(rings, rings[1:]):
        acc.append(acc[-1] + (Vector(b[0]) - Vector(a[0])).length)
    peri = [0.0]
    big = max(rings, key=lambda r: max(p[0] for p in r))
    for i in range(n):
        peri.append(peri[-1] + (Vector(big[(i + 1) % n]) - Vector(big[i])).length)
    for j in range(rows - 1):
        for i in range(n):
            uv += [(peri[i], acc[j]), (peri[i + 1], acc[j]), (peri[i + 1], acc[j + 1]), (peri[i], acc[j + 1])]
    flat_from = len(starts)
    for do, idx in ((cap_bottom, list(range(n))[::-1]), (cap_top, [(rows - 1) * n + i for i in range(n)])):
        if do:
            starts.append(len(loops))
            loops += idx
            uv += [(verts[i][0], verts[i][1]) for i in idx]
    if solid or (solid is None and cap_bottom and cap_top):
        # Closed bodies always face outwards, whichever way their rings were drawn.
        v = np.asarray(verts, np.float64)
        a, b, c, d = (v[loops[k:flat_from * 4:4]] for k in range(4))
        if float((np.cross(a, b) * c).sum() + (np.cross(a, c) * d).sum()) < 0:
            ends = starts[1:] + [len(loops)]
            order = [i for s0, e0 in zip(starts, ends) for i in range(e0 - 1, s0 - 1, -1)]
            loops, uv = [loops[i] for i in order], [uv[i] for i in order]
    me = mesh_from_arrays(name, verts, loops, starts, uv, smooth)
    for p in list(me.polygons)[flat_from:]:
        p.use_smooth = False
    return _finish(name, me, loc, mat, col, parent, rot)


def lathe(name, profile, mat, col, parent, loc=(0, 0, 0), segs=20, scale=(1, 1), rot=None, cap_top=False, cap_bottom=True):
    """Turned object from a (radius, height) profile."""
    rings = [[(max(r, 1e-4) * math.cos(i * math.tau / segs) * scale[0], max(r, 1e-4) * math.sin(i * math.tau / segs) * scale[1], z)
              for i in range(segs)] for r, z in profile]
    return loft(name, rings, mat, col, parent, loc, cap_bottom, cap_top, True, rot)


def oval(rx, ry, z, n=28, power=2.0, cx=0.0, cy=0.0):
    """Superellipse ring; power 2 is an ellipse, 4+ a soft rectangle."""
    out = []
    for i in range(n):
        a = i * math.tau / n
        c, s = math.cos(a), math.sin(a)
        out.append((cx + rx * math.copysign(abs(c) ** (2 / power), c), cy + ry * math.copysign(abs(s) ** (2 / power), s), z))
    return out


def slab(name, w, d, t, loc, mat, col, parent, power=9.0, edge=0.006, n=44):
    """Stone or wood top with softly rounded corners and eased edges."""
    e = min(edge, t * 0.45)
    rings = [oval(w / 2 - e, d / 2 - e, -t / 2, n, power), oval(w / 2, d / 2, -t / 2 + e, n, power),
             oval(w / 2, d / 2, t / 2 - e, n, power), oval(w / 2 - e, d / 2 - e, t / 2, n, power)]
    return loft(name, rings, mat, col, parent, loc)


def tube(name, pts, radius, mat, col, parent, loc=(0, 0, 0), sides=6, closed=False, rot=None):
    pts = [Vector(p) for p in pts]
    n = len(pts)
    ref = Vector((0.013, 0.017, 1.0))
    rings = []
    for i, p in enumerate(pts):
        a = pts[i - 1] if (i or closed) else p
        b = pts[(i + 1) % n] if (i < n - 1 or closed) else p
        t = (b - a).normalized()
        if abs(t.dot(ref)) > 0.97:
            ref = Vector((1.0, 0.021, 0.0))
        s = t.cross(ref).normalized()
        u = s.cross(t)
        ref = u
        rings.append([tuple(p + (s * math.cos(k * math.tau / sides) + u * math.sin(k * math.tau / sides)) * -radius) for k in range(sides)])
    if closed:
        rings.append(rings[0])
    return loft(name, rings, mat, col, parent, loc, not closed, not closed, True, rot, True)


def arc(centre, radius, a0, a1, steps, plane="yz"):
    out = []
    for i in range(steps + 1):
        a = a0 + (a1 - a0) * i / steps
        c, s = radius * math.cos(a), radius * math.sin(a)
        out.append({"yz": (centre[0], centre[1] + c, centre[2] + s), "xz": (centre[0] + c, centre[1], centre[2] + s),
                    "xy": (centre[0] + c, centre[1] + s, centre[2])}[plane])
    return out


# ---- Pre-simulated cloth -----------------------------------------------------------------
def _soft_data():
    global _soft
    if _soft is None:
        path = os.path.join(MODELS_DIR, "soft_goods.npz")
        _soft = dict(np.load(path)) if os.path.exists(path) else {}
    return _soft


def soft(name, kind, size, loc, mat, col, parent, rot=None, piping=None, pipe_r=0.005, flip=False):
    """Pillow / cushion scaled to `size` (width, depth, thickness). `piping` adds the sewn cord."""
    d = _soft_data()
    if f"{kind}_v" not in d:
        return box(name, size, loc, mat, col, parent, min(size) * 0.3, 3, rot)
    v = d[f"{kind}_v"].copy()
    ext = v.max(0) - v.min(0)
    k = np.array(size, np.float32) / ext
    v *= k
    loops, uv = d[f"{kind}_l"], d[f"{kind}_uv"]
    if flip:  # mirrored copy, so a pair never looks cloned
        v[:, 0] *= -1
        loops = loops.reshape(-1, 4)[:, ::-1].ravel()
        uv = uv.reshape(-1, 4, 2)[:, ::-1].reshape(-1, 2)
    me = mesh_from_arrays(name, v, loops, d[f"{kind}_s"], uv * k[:2].mean())
    ob = _finish(name, me, loc, mat, col, parent, rot)
    if piping is not None and f"{kind}_rings" in d:
        for ri, ring in enumerate(d[f"{kind}_rings"][-1:] if kind[:4] in ("pill", "cush", "lumb") else d[f"{kind}_rings"]):
            tube(f"{name}_pipe{ri}", [tuple(p) for p in v[ring]], pipe_r, piping, col, parent, loc, 5, True, rot)
    return ob


def bedding(name, kind, mattress, limit, top_z, mat, col, parent, lift=0.004, hem=0.24, y0=0.0):
    """Simulated quilt / throw fitted over a mattress (w, d); folds never leave `limit` (w, d)."""
    d = _soft_data()
    if f"{kind}_v" not in d:
        return box(name, (limit[0] - 0.01, mattress[1] * 0.6, 0.05), (0, y0 - mattress[1] * 0.18, top_z + 0.03), mat, col, parent, 0.02, 2)
    v = d[f"{kind}_v"].copy()
    sim = (1.70, 1.95) if kind == "duvet" else (1.72, 1.97)
    for ax in (0, 1):
        half, out, lim = sim[ax] / 2, mattress[ax] / 2, limit[ax] / 2
        a = np.abs(v[:, ax])
        over = np.maximum(a - half, 0)
        room = max(0.004, lim - out)
        v[:, ax] = np.sign(v[:, ax]) * np.where(a <= half, a * out / half, out + room * over / max(float(over.max()), 1e-4))
    drop = v[:, 2] < 0
    v[drop, 2] *= hem / 0.24
    v[:, 1] += y0
    v[:, 2] += top_z + lift
    me = mesh_from_arrays(name, v, d[f"{kind}_l"], d[f"{kind}_s"], d[f"{kind}_uv"])
    return _finish(name, me, (0, 0, 0), mat, col, parent)


def curtain(name, width, height, folds, depth, mat, col, parent, loc, rot=None, seed=0, gather=0.0):
    """Hanging cloth with uneven natural pleats, tight at the rod and fuller at the hem."""
    rng = np.random.default_rng(seed + 7)
    per = 8
    nx, nz = folds * per, 7
    amp = rng.uniform(0.75, 1.15, folds + 2)
    ph = rng.uniform(-0.5, 0.5, folds + 2)
    verts, uv = [], []
    for k in range(nz + 1):
        t = k / nz  # 0 at the top
        pinch = 1.0 - gather * math.exp(-((t - 0.56) / 0.12) ** 2)
        for i in range(nx + 1):
            u = i / nx * folds
            j = min(int(u), folds)
            a = amp[j] * (1 - u % 1) + amp[j + 1] * (u % 1)
            wob = ph[j] * (1 - u % 1) + ph[j + 1] * (u % 1)
            y = depth * a * (0.72 + 0.28 * t) * math.sin(u * math.tau + wob * t * 1.4)
            x = (i / nx - 0.5) * width * pinch * (0.97 + 0.03 * t) + 0.25 * depth * t * math.sin(u * 2.1 + ph[0] * 5)
            verts.append((x, y, -t * height))
            uv.append((i / nx * width * 2.0, -t * height))
    n = nx + 1
    loops = []
    for k in range(nz):
        for i in range(nx):
            loops += [(k + 1) * n + i, (k + 1) * n + i + 1, k * n + i + 1, k * n + i]
    me = mesh_from_arrays(name, verts, loops, range(0, len(loops), 4), [uv[i] for i in loops])
    return _finish(name, me, loc, mat, col, parent, rot)


# ---- Scanned decor -----------------------------------------------------------------------
def decor(name, kind, loc, col, parent, height=None, rot_z=0.0, rot=None):
    """Instance of a scanned object from assets/models/decor.blend (shared mesh and maps)."""
    key = f"decor_{kind}"
    me = bpy.data.meshes.get(key)
    if me is None:
        path = os.path.join(MODELS_DIR, "decor.blend")
        if not os.path.exists(path):
            return None
        with bpy.data.libraries.load(path, link=False) as (src, dst):
            dst.meshes = [m for m in src.meshes if m.startswith("decor_")]
        for m in dst.meshes:
            m.use_fake_user = True
        me = bpy.data.meshes.get(key)
        if me is None:
            return None
    ob = bpy.data.objects.new(name, me)
    if height:
        ob.scale = (height / max(v.co.z for v in me.vertices),) * 3
    ob.location = loc
    ob.rotation_euler = rot or (0, 0, rot_z)
    if parent is not None:
        ob.parent = parent
    return link_obj(ob, col)
