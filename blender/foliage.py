"""foliage.py — light-weight leaf-card canopies (real leaf silhouettes, ~2k triangles a tree)."""

import math
import random

import bpy
import bmesh
from mathutils import Matrix, Vector

from furniture_assets import link_obj


def build_leaf_cloud(name, clusters, n_leaves, leaf, mat, col, parent, seed=1):
    """clusters: [(x, y, z, radius)]. Leaves sit on the shells and lean outwards."""
    rng = random.Random(seed)
    total = sum(c[3] ** 2 for c in clusters)
    bm = bmesh.new()
    for cx, cy, cz, rad in clusters:
        for _ in range(max(6, int(n_leaves * rad * rad / total))):
            z = rng.uniform(-0.75, 1.0)
            a = rng.uniform(0, math.tau)
            s = math.sqrt(1 - z * z)
            out = Vector((s * math.cos(a), s * math.sin(a), z))
            pos = Vector((cx, cy, cz)) + out * rad * rng.uniform(0.72, 1.06)
            n = (out + Vector((rng.uniform(-.7, .7), rng.uniform(-.7, .7), rng.uniform(-.2, .8)))).normalized()
            m = Matrix.Translation(pos) @ n.to_track_quat("Z", "Y").to_matrix().to_4x4() @ Matrix.Rotation(rng.uniform(0, math.tau), 4, "Z")
            l, w = leaf * rng.uniform(0.75, 1.25), leaf * rng.uniform(0.32, 0.5)
            quad = [(-l / 2, 0, 0), (0, -w / 2, leaf * 0.07), (l / 2, 0, -leaf * 0.05), (0, w / 2, leaf * 0.07)]
            bm.faces.new([bm.verts.new(m @ Vector(q)) for q in quad])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    obj.parent = parent
    return link_obj(obj, col)
