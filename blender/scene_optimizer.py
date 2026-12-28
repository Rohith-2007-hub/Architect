"""
scene_optimizer.py — prepares the finished architectural scene for real-time use.

  1. Joins static meshes that share a parent group + material (thousands of draw
     calls -> a few hundred) while keeping every node the viewer animates or
     toggles (floors, roofs, ceilings, furniture, door pivots, sashes, fans).
  2. Subdivides large faces so light_baker.py has enough points to store soft light.

Runs after `house.blend` is saved, so the native project keeps its editable parts.
"""

import math
import re

import bpy
import bmesh
from mathutils import Matrix, Vector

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
SITE_FLAT_RE = re.compile(r"^(ground_outside|road_asphalt|road_dash)", re.I)
DENSIFY_MATS = re.compile(
    r"^Mat_(Wall_|Parapet|Compound_Wall|Concrete_Slab|Ceiling_White|Roof_Tile|Floor_|Lawn_Grass|Paving|Pedestrian|"
    r"Accent_|Tile_Wall|Stone_Clad|Facade_Wood|Skirting_Lacquer|Ceiling_Trim|Kitchen_|Table_Marble|Slab_White|Cove_Panel|Plinth|Skirting_Granite|Stair_|Compound_Cap|Balcony_Kerb)"
)
GRID_M = 0.25
GRID_FLOOR_M = 0.16
GRID_OUTDOOR_M = 0.50
OUTDOOR_MATS = re.compile(r"^Mat_(Wall_Exterior|Wall_Trim|Parapet|Compound_Wall|Roof_Tile|Lawn_Grass|Paving|Pedestrian|Concrete_Slab|Stair_|Compound_Cap)")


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
    # `Object.children` scans the whole scene on every call, so parents are collected once.
    parents = {o.parent.name for o in bpy.context.scene.objects if o.parent}
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or obj.name in parents or not obj.data.polygons:
            continue
        mat = obj.data.materials[0].name if obj.data.materials else "none"
        anchor = _anchor(obj, dynamic)
        # Large site planes stay separate: they are not subdivided.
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
        parents = {o.parent.name for o in bpy.context.scene.objects if o.parent}
        for obj in list(bpy.context.scene.objects):
            if obj.type == "EMPTY" and obj.name not in parents and obj.name not in dynamic and not ANCHOR_RE.match(obj.name):
                bpy.data.objects.remove(obj, do_unlink=True)
                changed = True
    bpy.context.view_layer.update()


def _densify(obj, grid, origin):
    """Cut large faces on a shared world grid so baked light has enough resolution."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    inv = obj.matrix_world.inverted()
    pts = [obj.matrix_world @ v.co for v in bm.verts]
    rot = inv.to_3x3()
    for ax in range(3):
        o = origin[ax]
        lo, hi = min(p[ax] for p in pts), max(p[ax] for p in pts)
        normal = Vector([1.0 if i == ax else 0.0 for i in range(3)])
        k = math.ceil((lo + o + 0.02) / grid)
        while k * grid - o < hi - 0.02:
            co = Vector([k * grid - o if i == ax else 0.0 for i in range(3)])
            bmesh.ops.bisect_plane(
                bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=0.0008,
                plane_co=inv @ co, plane_no=(rot @ normal).normalized(),
            )
            k += 1
    bm.to_mesh(obj.data)
    bm.free()


def _grid_for(mat):
    if OUTDOOR_MATS.match(mat):
        return GRID_OUTDOOR_M
    return GRID_FLOOR_M if mat.startswith("Mat_Floor_") else GRID_M


def optimize_scene(doors=(), windows=(), origin=(0.0, 0.0, 0.0)):
    """Join and subdivide; `origin` keeps a room's grid aligned with the whole house."""
    dynamic = [m["nodeName"] for m in list(doors) + list(windows) if m.get("nodeName")]
    join_static_meshes(dynamic)
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or "flat" in obj.name[:8]:
            continue
        mat = obj.data.materials[0].name if obj.data.materials else ""
        if DENSIFY_MATS.match(mat) and not _is_moving(obj.parent, set(dynamic)):
            _densify(obj, _grid_for(mat), origin)
    return dynamic
