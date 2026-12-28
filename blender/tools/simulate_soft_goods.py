"""
simulate_soft_goods.py — one-off developer tool (never runs for a customer).

Real cloth simulations (inflated pillows and cushions, a duvet and a throw falling over a
mattress) frozen into assets/models/soft_goods.npz. The house builder only scales them.

  blender -b --factory-startup -P blender/tools/simulate_soft_goods.py -- <out.npz> [name ...]

Naming pieces re-simulates only those and keeps the rest of the file.
"""
import math
import sys

import bpy
import bmesh
import numpy as np

OUT, *ONLY = sys.argv[sys.argv.index("--") + 1:]
data = dict(np.load(OUT)) if ONLY else {}


def reset(frames):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = 1, frames
    return sc


def add(name, verts, faces, uvs=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def closed_sheet(w, d, h, nx, ny, nz):
    """Subdivided closed box: UVs come from the flat cut pattern."""
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.verify()
    cache = {}

    def vert(i, j, k):
        key = (i, j, k)
        if key not in cache:
            cache[key] = bm.verts.new(((i / nx - 0.5) * w, (j / ny - 0.5) * d, (k / nz - 0.5) * h))
        return cache[key]

    def quad(ids, uv):
        f = bm.faces.new([vert(*c) for c in ids])
        for lp, t in zip(f.loops, uv):
            lp[uvl].uv = t
    for k in (0, nz):
        for i in range(nx):
            for j in range(ny):
                q = [(i, j, k), (i + 1, j, k), (i + 1, j + 1, k), (i, j + 1, k)]
                quad(q if k else q[::-1], [(c[0] / nx * w, c[1] / ny * d) for c in (q if k else q[::-1])])
    for k in range(nz):
        for i in range(nx):
            for j, s in ((0, 1), (ny, -1)):
                q = [(i, j, k), (i + 1, j, k), (i + 1, j, k + 1), (i, j, k + 1)][::s]
                quad(q, [(c[0] / nx * w, c[2] / nz * h) for c in q])
        for j in range(ny):
            for i, s in ((0, -1), (nx, 1)):
                q = [(i, j, k), (i, j + 1, k), (i, j + 1, k + 1), (i, j, k + 1)][::s]
                quad(q, [(c[1] / ny * d, c[2] / nz * h) for c in q])
    me = bpy.data.meshes.new("s")
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("s", me)
    bpy.context.scene.collection.objects.link(ob)
    # Ordered outline of each face: the builder lays the piped seam exactly along it.
    ij = [(i, 0) for i in range(nx)] + [(nx, j) for j in range(ny)] + [(i, ny) for i in range(nx, 0, -1)] + [(0, j) for j in range(ny, 0, -1)]
    order = {key: n for n, key in enumerate(cache)}
    ob["rings"] = [[order[(i, j, k)] for i, j in ij] for k in (0, nz)]
    return ob


def cloth(ob, mass=0.3, stiff=15, bend=0.5, pressure=None, shrink=0.0, quality=8, collide=False):
    m = ob.modifiers.new("Cloth", "CLOTH")
    s = m.settings
    s.quality, s.mass = quality, mass
    s.tension_stiffness = s.compression_stiffness = s.shear_stiffness = stiff
    s.bending_stiffness = bend
    s.shrink_min = shrink
    s.air_damping = 2.0
    if pressure is not None:
        s.use_pressure = True
        s.uniform_pressure_force = pressure
        s.effector_weights.gravity = 0.0
    m.collision_settings.use_collision = collide
    m.collision_settings.distance_min = 0.006
    m.collision_settings.use_self_collision = False
    return m


def run(ob, frames):
    sc = bpy.context.scene
    for f in range(1, frames + 1):
        sc.frame_set(f)
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = bpy.data.meshes.new_from_object(ev)
    return me


def store(name, me, centre=True, rings=None):
    if rings is not None:
        data[f"{name}_rings"] = np.array([list(r) for r in rings], np.int32)
    v = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get("co", v)
    v = v.reshape(-1, 3)
    if centre:
        lo, hi = v.min(0), v.max(0)
        v = v - (lo + hi) / 2
    li = np.empty(len(me.loops), np.int32)
    me.loops.foreach_get("vertex_index", li)
    ls = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("loop_start", ls)
    uv = np.empty(len(me.loops) * 2, np.float32)
    me.uv_layers[0].uv.foreach_get("vector", uv)
    data[f"{name}_v"], data[f"{name}_l"], data[f"{name}_s"], data[f"{name}_uv"] = v, li, ls, uv.reshape(-1, 2)
    print("SOFT", name, len(v), "verts", len(ls), "faces", np.round(v.max(0) - v.min(0), 3).tolist(), flush=True)


def pillow(name, w, d, nx, ny, pressure, seed, sag=0.0):
    if ONLY and name not in ONLY:
        return
    reset(45)
    ob = closed_sheet(w, d, 0.02, nx, ny, 1)
    rng = np.random.default_rng(seed)
    for v in ob.data.vertices:  # tiny asymmetry gives natural, uneven folds
        v.co.z += float(rng.normal(0, 0.0025))
    cloth(ob, stiff=12, bend=0.25, pressure=pressure, shrink=0.0)
    me = run(ob, 45)
    if sag:  # filling settles towards the bottom edge
        for v in me.vertices:
            t = v.co.y / d
            v.co.z *= 1.0 - sag * t * 1.6
    store(name, me, rings=ob["rings"])


pillow("pillow_a", 0.70, 0.48, 26, 18, 7.0, 1)
pillow("pillow_b", 0.70, 0.48, 26, 18, 6.0, 2)
pillow("cushion_a", 0.50, 0.50, 20, 20, 8.0, 3, 0.22)
pillow("cushion_b", 0.50, 0.50, 20, 20, 7.0, 4, 0.30)
pillow("lumbar", 0.60, 0.34, 22, 13, 8.0, 5, 0.18)


def box_cushion(name, w, d, h, nx, ny, nz, pressure, seed):
    if ONLY and name not in ONLY:
        return
    reset(30)
    ob = closed_sheet(w, d, h, nx, ny, nz)
    rng = np.random.default_rng(seed)
    for v in ob.data.vertices:
        v.co.z += float(rng.normal(0, 0.002))
    m = cloth(ob, stiff=40, bend=1.5, pressure=pressure)
    # The piped seams (top and bottom outline) stretch far less than the panels.
    vg = ob.vertex_groups.new(name="seam")
    seam = [v.index for v in ob.data.vertices if abs(abs(v.co.z) - h / 2) < 0.012 and (abs(abs(v.co.x) - w / 2) < 1e-3 or abs(abs(v.co.y) - d / 2) < 1e-3)]
    vg.add(seam, 0.55, "ADD")
    m.settings.vertex_group_mass = "seam"
    store(name, run(ob, 30), rings=ob["rings"])


box_cushion("seat_a", 0.70, 0.62, 0.15, 16, 14, 4, 5.0, 11)
box_cushion("seat_b", 0.70, 0.62, 0.15, 16, 14, 4, 4.2, 12)
box_cushion("back_a", 0.70, 0.44, 0.15, 16, 11, 4, 7.0, 13)
box_cushion("back_b", 0.70, 0.44, 0.15, 16, 11, 4, 6.0, 14)


def drape(name, w, d, nx, ny, mw, md, mh, frames, seed, y_shift=0.0, ripple=0.0, bend=0.6, ease=0.0):
    """Sheet falling over a rounded mattress; it is stored relative to the mattress top."""
    if ONLY and name not in ONLY:
        return
    reset(frames)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= mw
        v.co.y *= md
        v.co.z = v.co.z * mh - mh / 2
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.05, segments=4, affect="EDGES")
    me = bpy.data.meshes.new("m")
    bm.to_mesh(me)
    bm.free()
    mat = bpy.data.objects.new("m", me)
    bpy.context.scene.collection.objects.link(mat)
    mat.modifiers.new("Collision", "COLLISION")
    mat.collision.thickness_outer = 0.01
    mat.collision.cloth_friction = 40
    # Floor of the bed frame: the hem rests on it.
    fl = add("f", [(-3, -3, -mh), (3, -3, -mh), (3, 3, -mh), (-3, 3, -mh)], [(0, 1, 2, 3)])
    fl.modifiers.new("Collision", "COLLISION")
    rng = np.random.default_rng(seed)
    ph = rng.random(6) * 6.28
    verts, faces, uvs = [], [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            x, y = (i / nx - 0.5) * w, (j / ny - 0.5) * d + y_shift
            z = 0.05 + ripple * (math.sin(x * 9 + ph[0] + y * 3) + 0.7 * math.sin(y * 13 + ph[1] - x * 4) + 0.5 * math.sin((x + y) * 17 + ph[2]))
            verts.append((x, y, z))
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            faces.append((a, a + 1, a + nx + 2, a + nx + 1))
    ob = add("d", verts, faces)
    uvl = ob.data.uv_layers.new(name="UVMap")
    for lp in ob.data.loops:
        i, j = lp.vertex_index % (nx + 1), lp.vertex_index // (nx + 1)
        uvl.uv[lp.index].vector = (i / nx * w, j / ny * d)
    cloth(ob, mass=0.5, stiff=18, bend=bend, collide=True, quality=6, shrink=-ease)
    store(name, run(ob, frames), centre=False)


# Quilt over the lower two thirds of a 1.70 x 1.95 mattress, and a throw across the foot.
drape("duvet", 2.16, 1.52, 64, 46, 1.70, 1.95, 0.24, 46, 21, y_shift=-0.36, ripple=0.022, bend=0.35, ease=0.07)
drape("throw", 2.10, 0.56, 56, 16, 1.72, 1.97, 0.24, 46, 22, y_shift=-0.52, ripple=0.022, bend=0.25, ease=0.08)
np.savez_compressed(OUT, **data)
print("DONE", flush=True)
