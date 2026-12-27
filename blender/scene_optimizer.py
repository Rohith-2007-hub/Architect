"""
scene_optimizer.py — prepares the finished architectural scene for real-time use.

  1. Joins static meshes that share a parent group + material (thousands of draw
     calls -> a few hundred) while keeping every node the viewer animates or
     toggles (floors, roofs, ceilings, furniture, door pivots, sashes, fans).
  2. Bakes ambient occlusion into a vertex colour layer (exported as COLOR_0), so
     contact shadows cost nothing at runtime and look the same on phones.

Runs after `house.blend` is saved, so the native project keeps its editable parts.
"""

import math
import re

import bpy
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ANCHOR_RE = re.compile(
    r"^(floor_\d+|(slab|surfaces|walls|furniture|ceiling|roof)_f\d+|ext_stair_tier_\d+|site_and_plot|"
    r"compound_walls|building_plinth|fan_rotor_.*|door_pivot_.*|win_sash_.*|rm_wall_.*|"
    r"room_(floor|walls|furniture|ceiling)|isolated_room_.*)$"
)
MOVING_RE = re.compile(r"^(fan_rotor_|door_pivot_|win_sash_|rm_door_pivot_|rm_win_sash_)")
# Large thin receivers that must never cast sun shadows (mirrors gltfHouseLoader.js).
NO_CAST_RE = re.compile(
    r"^(ground_outside|plot_lawn|road_asphalt|road_dash_\d+|parking_paving|pedestrian_path|.*apron.*|"
    r"tile_f\d+_.*|rm_tile_.*|slab_f0_.*|rm_sub_.*|ceil_f\d+_.*|rm_ceil_.*|.*_cur-?\d+)$", re.I
)
AO_SKIP_MATS = re.compile(r"glass|foliage|leaf|curtain|glow|mirror", re.I)
SITE_FLAT_RE = re.compile(r"^(ground_outside|road_asphalt|road_dash)", re.I)
DENSIFY_MATS = re.compile(
    r"^Mat_(Wall_|Parapet|Compound_Wall|Concrete_Slab|Ceiling_White|Roof_Tile|Floor_|Lawn_Grass|Paving|Pedestrian|"
    r"Accent_|Tile_Wall|Stone_Clad|Facade_Wood)"
)
GRID_M = 0.36
GRID_OUTDOOR_M = 0.80
OUTDOOR_MATS = re.compile(r"^Mat_(Wall_Exterior|Wall_Trim|Parapet|Compound_Wall|Roof_Tile|Lawn_Grass|Paving|Pedestrian|Concrete_Slab)")
AO_DIST_M = 0.95


def _hemisphere(n):
    """Cosine-weighted Fibonacci directions around +Z (fixed set -> noise-free, repeatable)."""
    out = []
    for i in range(n):
        r = math.sqrt((i + 0.5) / n)
        a = i * 2.399963229728653
        out.append(Vector((r * math.cos(a), r * math.sin(a), math.sqrt(max(0.0, 1 - r * r)))))
    return out


def _anchor(obj, dynamic):
    p = obj.parent
    while p is not None:
        if p.name in dynamic or ANCHOR_RE.match(p.name):
            return p
        if p.parent is None:
            return p
        p = p.parent
    return None


def _is_moving(anchor, dynamic):
    return anchor is not None and (anchor.name in dynamic or bool(MOVING_RE.match(anchor.name)))


def join_static_meshes(dynamic_names=()):
    dynamic = set(dynamic_names)
    bpy.context.view_layer.update()
    groups = {}
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or obj.children or not obj.data.polygons:
            continue
        mat = obj.data.materials[0].name if obj.data.materials else "none"
        anchor = _anchor(obj, dynamic)
        # Large site planes stay separate: they are neither subdivided nor AO-baked.
        site = "flat" if SITE_FLAT_RE.match(obj.name) else ""
        nocast = bool(NO_CAST_RE.match(obj.name))
        groups.setdefault((anchor.name if anchor else "", mat, nocast, site), []).append(obj)

    scene_col = bpy.context.scene.collection
    stale = []
    for (aname, mat, nocast, site), objs in groups.items():
        anchor = bpy.data.objects.get(aname) if aname else None
        inv = anchor.matrix_world.inverted() if anchor else Matrix.Identity(4)
        # One bmesh per group: bpy.ops.object.join re-evaluates the whole scene on every call.
        bm = bmesh.new()
        for o in objs:
            start = len(bm.verts)
            bm.from_mesh(o.data)
            bm.verts.ensure_lookup_table()
            m = inv @ o.matrix_world
            for i in range(start, len(bm.verts)):
                bm.verts[i].co = m @ bm.verts[i].co
        bm.normal_update()
        # "nc_" = receives but never casts shadows.
        name = f"{'nc_' if nocast else 'm_'}{site}{aname}__{mat}"[:60]
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(objs[0].data.materials[0] if objs[0].data.materials else None)
        merged = bpy.data.objects.new(name, me)
        (objs[0].users_collection[0] if objs[0].users_collection else scene_col).objects.link(merged)
        merged.parent = anchor
        stale.extend(objs)
    bpy.data.batch_remove(stale)
    # Drop empties that no longer lead anywhere (keeps every anchor).
    changed = True
    while changed:
        changed = False
        for obj in list(bpy.context.scene.objects):
            if obj.type == "EMPTY" and not obj.children and obj.name not in dynamic and not ANCHOR_RE.match(obj.name):
                bpy.data.objects.remove(obj, do_unlink=True)
                changed = True
    bpy.context.view_layer.update()


def _densify(obj, grid):
    """Cut large faces on a shared world grid so vertex AO has enough resolution."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    inv = obj.matrix_world.inverted()
    pts = [obj.matrix_world @ v.co for v in bm.verts]
    rot = inv.to_3x3()
    for ax in range(3):
        lo, hi = min(p[ax] for p in pts), max(p[ax] for p in pts)
        normal = Vector([1.0 if i == ax else 0.0 for i in range(3)])
        k = math.ceil((lo + 0.02) / grid)
        while k * grid < hi - 0.02:
            co = Vector([k * grid if i == ax else 0.0 for i in range(3)])
            bmesh.ops.bisect_plane(
                bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=0.0008,
                plane_co=inv @ co, plane_no=(rot @ normal).normalized(),
            )
            k += 1
    bm.to_mesh(obj.data)
    bm.free()


def _collect_bvh(meshes):
    verts, polys = [], []
    for obj in meshes:
        mw, base = obj.matrix_world, len(verts)
        verts.extend(mw @ v.co for v in obj.data.vertices)
        polys.extend([base + i for i in p.vertices] for p in obj.data.polygons)
    return BVHTree.FromPolygons(verts, polys) if polys else None


def _bake(obj, bvh, dirs, strength):
    me = obj.data
    mw = obj.matrix_world
    nm = mw.to_3x3().inverted().transposed()
    vpos = [mw @ v.co for v in me.vertices]
    vnor = [(nm @ v.normal).normalized() for v in me.vertices]
    cols = [1.0] * (len(me.loops) * 4)
    cache = {}
    n_rays = len(dirs)
    ray = bvh.ray_cast
    for poly in me.polygons:
        fn = (nm @ poly.normal).normalized()
        centre = mw @ poly.center
        vals = []
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            n = vnor[vi] if poly.use_smooth else fn
            key = (vi, round(n.x, 1), round(n.y, 1), round(n.z, 1))
            ao = cache.get(key)
            if ao is None:
                p = vpos[vi]
                to_c = centre - p
                dist = to_c.length
                if dist > 1e-6:
                    p = p + to_c * (min(0.02, dist * 0.3) / dist)
                p = p + n * 0.006
                q = n.to_track_quat("Z", "Y")
                occ, inside = 0.0, 0
                for d in dirs:
                    dw = q @ d
                    _, hn, _, hd = ray(p, dw, AO_DIST_M)
                    if hd is not None:
                        if hn.dot(dw) > 0:
                            inside += 1
                        occ += 1.0 - hd / AO_DIST_M
                if inside > n_rays * 0.35:
                    ao = -1.0  # buried in another solid: borrow from neighbours below
                else:
                    ao = max(0.34, 1.0 - strength * occ / n_rays)
                    cache[key] = ao
            vals.append(ao)
        good = [v for v in vals if v >= 0]
        fallback = sum(good) / len(good) if good else 0.8
        for li, v in zip(poly.loop_indices, vals):
            c = v if v >= 0 else fallback
            cols[li * 4] = cols[li * 4 + 1] = cols[li * 4 + 2] = c
    layer = me.color_attributes.new(name="AO", type="BYTE_COLOR", domain="CORNER")
    layer.data.foreach_set("color", cols)
    me.color_attributes.active_color = layer
    me.color_attributes.render_color_index = me.color_attributes.active_color_index


def bake_vertex_ao(dynamic_names=()):
    dynamic = set(dynamic_names)
    solid = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or "flat" in obj.name[:8]:
            continue
        mat = obj.data.materials[0].name if obj.data.materials else ""
        if AO_SKIP_MATS.search(mat):
            continue
        moving = _is_moving(obj.parent, dynamic)
        solid.append((obj, mat, moving))
    for obj, mat, moving in solid:
        if not moving and DENSIFY_MATS.match(mat):
            _densify(obj, GRID_OUTDOOR_M if OUTDOOR_MATS.match(mat) else GRID_M)
    bvh = _collect_bvh([o for o, _, moving in solid if not moving])
    if bvh is None:
        return
    fine, coarse = _hemisphere(18), _hemisphere(8)
    for obj, mat, moving in solid:
        if not moving:  # a baked shadow must not travel with a door or fan
            _bake(obj, bvh, fine if DENSIFY_MATS.match(mat) and not OUTDOOR_MATS.match(mat) else coarse, 0.86)


def optimize_scene(doors=(), windows=()):
    dynamic = [m["nodeName"] for m in list(doors) + list(windows) if m.get("nodeName")]
    join_static_meshes(dynamic)
    bake_vertex_ao(dynamic)
