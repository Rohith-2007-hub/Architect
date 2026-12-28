"""
furniture_assets.py — multi-part beveled architectural furniture & fixture
library built natively in Blender Python (bpy + bmesh) with clean outward
normals, metric UVs, realistic modern Indian residential proportions, and
strict adherence to each item's 2D footprint bounds.

Coordinate helper:
  glTF/Three.js world (X, Y_up, Z_south) -> Blender (X, -Z_south, Y_up)
"""

import math
import bpy
import bmesh


def g2b(x: float, y_up: float, z_south: float):
    """Convert Three.js/glTF Y-up coordinates into Blender Z-up coordinates."""
    return (x, -z_south, y_up)


def link_obj(obj, collection):
    if obj.users == 0:  # freshly created: nothing to look up (this runs for every part)
        collection.objects.link(obj)
        return obj
    if obj.name not in collection.objects:
        collection.objects.link(obj)
    for col in list(obj.users_collection):
        if col != collection:
            col.objects.unlink(obj)
    return obj


def _assign_box_uvs(bm, uv_scale: float = 1.0):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
            elif ax >= ay:
                loop[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)
            else:
                loop[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)


def _assign_cyl_uvs(bm, radius: float, depth: float):
    uv_layer = bm.loops.layers.uv.verify()
    inv_d = 1.0 / max(depth, 0.05)
    circ = max(2.0 * math.pi * max(radius, 0.01), 0.1)
    for f in bm.faces:
        if abs(f.normal.z) > 0.7:
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x, co.y)
        else:
            for loop in f.loops:
                co = loop.vert.co
                u = (math.atan2(co.y, co.x) / (2.0 * math.pi) + 0.5) * circ
                v = (co.z + depth * 0.5) * inv_d * depth
                loop[uv_layer].uv = (u, v)


def _assign_sphere_uvs(bm):
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            r = max(co.length, 1e-5)
            u = math.atan2(co.y, co.x) / (2.0 * math.pi) + 0.5
            v = math.acos(max(-1.0, min(1.0, co.z / r))) / math.pi
            loop[uv_layer].uv = (u, v)


def make_beveled_box(name, size_xyz, loc_b, mat, col, bevel_width=0.015, segments=2, parent=None, smooth=None):
    """Create a clean beveled box mesh centered at loc_b (Blender Z-up) with outward normals."""
    sx, sy, sz = size_xyz
    if sx <= 0.004 or sy <= 0.004 or sz <= 0.004:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= sx
        v.co.y *= sy
        v.co.z *= sz
    bw = min(bevel_width, sx * 0.24, sy * 0.24, sz * 0.24)
    if bw > 0.0018 and segments > 0:
        bmesh.ops.bevel(
            bm, geom=list(bm.edges), offset=bw, segments=segments,
            affect="EDGES", clamp_overlap=True
        )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_box_uvs(bm, 1.0)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    use_sm = (segments >= 2 and bw >= 0.016) if smooth is None else bool(smooth)
    for p in mesh.polygons:
        p.use_smooth = use_sm
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc_b
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return link_obj(obj, col)


def make_cylinder(name, radius, depth, loc_b, mat, col, verts=16, rot_euler=(0, 0, 0), parent=None):
    if radius <= 0.002 or depth <= 0.002:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=verts,
        radius1=radius, radius2=radius, depth=depth
    )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_cyl_uvs(bm, radius, depth)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = abs(p.normal.z) < 0.85
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc_b
    obj.rotation_euler = rot_euler
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return link_obj(obj, col)


def _make_tapered_cyl(name, r_bottom, r_top, depth, loc_b, mat, col, verts=10, rot_euler=(0, 0, 0), parent=None):
    if max(r_bottom, r_top) <= 0.002 or depth <= 0.002:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=verts,
        radius1=r_bottom, radius2=r_top, depth=depth
    )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_cyl_uvs(bm, max(r_bottom, r_top), depth)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = abs(p.normal.z) < 0.85
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc_b
    obj.rotation_euler = rot_euler
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return link_obj(obj, col)


def make_uv_sphere(name, radius, loc_b, mat, col, scale=(1, 1, 1), segs=12, rings=8, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius)
    for v in bm.verts:
        v.co.x *= scale[0]
        v.co.y *= scale[1]
        v.co.z *= scale[2]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    _assign_sphere_uvs(bm)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc_b
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return link_obj(obj, col)


def make_empty_group(name, loc_b, col, parent=None, extras=None):
    empty = bpy.data.objects.new(name, None)
    empty.location = loc_b
    if parent is not None:
        empty.parent = parent
    if extras:
        for k, v in extras.items():
            empty[k] = v
    return link_obj(empty, col)


def _facing_yaw_blender(facing: str, default_side: str = "north") -> float:
    """Return Blender Z-rotation so local -Y (South in glTF +Z) points toward `facing`."""
    dir_map = {
        "south": 0.0,
        "east": math.pi / 2,
        "north": math.pi,
        "west": -math.pi / 2,
    }
    if facing in dir_map:
        return dir_map[facing]
    opp = {"north": "south", "south": "north", "east": "west", "west": "east"}
    return dir_map.get(opp.get(default_side, "north"), 0.0)


def _local_dims_for_rot(w_m: float, d_m: float, rot_z: float):
    """Map world (w_x, d_z) into furniture local (width_x, depth_y) before rotation."""
    if abs(math.sin(rot_z)) > 0.7:
        return d_m, w_m
    return w_m, d_m


_BUILDERS = {
    "sofa": "sofa", "wardrobe": "wardrobe", "coffee_table": "coffee_table", "side_table": "side_table",
    "dining_table": "dining", "sink": "sink", "fridge": "fridge", "wc": "wc", "washbasin": "washbasin", "basin": "washbasin",
    "shower": "shower", "pooja_altar": "pooja_altar", "altar": "pooja_altar", "washing_machine": "washing_machine",
    "washer": "washing_machine", "dressing_table": "dressing_table",
}


def _local_cuts(item, cx_m, cz_m, rot_z):
    """Hob and sink positions on a worktop, turned into the worktop's own axes."""
    out = []
    c, s = math.cos(-rot_z), math.sin(-rot_z)
    from luxury_furniture import sink_cut
    for o in item.get("onTop") or ():
        b = o["bounds"]
        dx, dy = float(b["cxM"]) - cx_m, -(float(b["czM"]) - cz_m)
        x, y = dx * c - dy * s, dx * s + dy * c
        w, d = _local_dims_for_rot(max(0.18, float(b["wM"])), max(0.18, float(b["dM"])), rot_z)
        if o["kind"] == "sink":
            hw, hd, oy = sink_cut(w, d)
            out.append((x - hw, x + hw, y + oy - hd, y + oy + hd, "sink"))
        else:
            out.append((x - w / 2, x + w / 2, y - d / 2, y + d / 2, "stove"))
    return out


def build_furniture_item(item: dict, base_elev_m: float, mats: dict, col, parent=None, idx: int = 0, has_window_behind: bool = False):
    """Build one detailed Blender furniture/fixture object aligned strictly with 2D bounds."""
    b = item.get("bounds")
    if not b:
        return None
    kind = item.get("kind", "box")
    w_m = max(0.18, float(b["wM"]))
    d_m = max(0.18, float(b["dM"]))
    cx_m = float(b["cxM"])
    cz_m = float(b["czM"])
    safe_id = str(item.get("id") or f"{kind}_{idx}").replace(" ", "_")
    facing = item.get("facing")
    side = item.get("side")
    if not facing and not side:
        for suf in ("east", "west", "north", "south"):
            if safe_id.lower().endswith(f"_{suf}"):
                side = suf
                break
    rot_z = _facing_yaw_blender(facing, side or "north")
    lw, ld = _local_dims_for_rot(w_m, d_m, rot_z)
    win_behind = bool(has_window_behind or item.get("hasWindowBehind"))

    root = make_empty_group(
        f"furn_{safe_id}",
        g2b(cx_m, base_elev_m + 0.026, cz_m),
        col,
        parent=parent,
        extras={"furnitureKind": kind, "roomId": str(item.get("roomId") or "")},
    )
    root.rotation_euler = (0, 0, rot_z)

    import luxury_furniture as lf
    if kind == "bed":
        lf.bed(root, lw, ld, mats, col, bool(item.get("isMaster")))
    elif kind == "tv_unit":
        lf.tv_unit(root, lw, ld, mats, col, bool(item.get("needsStandPanel")))
    elif kind in ("kitchen_counter", "counter"):
        lf.kitchen_counter(root, lw, ld, mats, col, win_behind, _local_cuts(item, cx_m, cz_m, rot_z))
    elif kind == "stove":
        lf.stove(root, lw, ld, mats, col, win_behind)
    elif kind in _BUILDERS:
        getattr(lf, _BUILDERS[kind])(root, lw, ld, mats, col)
    else:
        make_beveled_box(f"{root.name}_box", (lw, ld, 0.72), (0, 0, 0.36), mats["wood_oak"], col, 0.015, 1, root, smooth=False)
    return root


def build_ceiling_fan(name: str, cx_m: float, ceil_y_m: float, cz_m: float, room_min_span_m: float, mats: dict, col, parent=None):
    """Build sleek modern 3-blade ceiling fan with rotatable rotor pivot tagged for Three.js."""
    root = make_empty_group(name, g2b(cx_m, ceil_y_m, cz_m), col, parent=parent)
    _make_tapered_cyl(f"{name}_canopy", 0.048, 0.078, 0.06, (0, 0, -0.03), mats["window_frame"], col, 12, parent=root)
    make_cylinder(f"{name}_rod", 0.013, 0.28, (0, 0, -0.17), mats["window_frame"], col, 8, parent=root)

    rotor = make_empty_group(
        f"fan_rotor_{name}", (0, 0, -0.31), col, parent=root,
        extras={"interactableKind": "fan_rotor"}
    )
    make_cylinder(f"{name}_hub", 0.115, 0.062, (0, 0, 0), mats["wood_walnut"], col, 16, parent=rotor)
    make_cylinder(f"{name}_ring", 0.120, 0.014, (0, 0, -0.024), mats["brass"], col, 16, parent=rotor)
    make_cylinder(f"{name}_cap", 0.042, 0.016, (0, 0, -0.036), mats["brass"], col, 12, parent=rotor)
    blade_len = max(0.46, min(0.68, room_min_span_m * 0.20))
    for i in range(3):
        ang = (i * 2.0 * math.pi) / 3.0
        br = make_beveled_box(
            f"{name}_brk{i}", (0.12, 0.045, 0.012),
            (math.cos(ang) * 0.11, math.sin(ang) * 0.11, 0.008),
            mats["brass"], col, 0.003, 1, rotor, smooth=False
        )
        if br:
            br.rotation_euler = (0, 0, ang)
        bl = make_beveled_box(
            f"{name}_blade{i}", (blade_len, 0.135, 0.012),
            (math.cos(ang) * (blade_len / 2 + 0.09), math.sin(ang) * (blade_len / 2 + 0.09), 0),
            mats["wood_walnut"], col, 0.005, 1, rotor, smooth=False
        )
        if bl:
            bl.rotation_euler = (0.07, 0, ang)
    return root


def build_vehicle(v: dict, mats: dict, col, idx: int = 0):
    b = v["bounds"]
    horiz = b["wM"] >= b["dM"]
    vlen = b["wM"] if horiz else b["dM"]
    vwid = b["dM"] if horiz else b["wM"]
    root = make_empty_group(f"vehicle_{v['kind']}_{idx}", g2b(b["cxM"], 0.06, b["czM"]), col)
    if not horiz:
        root.rotation_euler = (0, 0, math.pi / 2)

    if v["kind"] == "car":
        from exterior import car
        car(root, vlen, vwid, mats, col)
    else:
        make_beveled_box(f"{root.name}_body", (vlen * 0.76, 0.28, 0.36), (-vlen * 0.03, 0, 0.52), mats["car_body"], col, 0.045, 2, root, smooth=True)
        make_beveled_box(f"{root.name}_seat", (vlen * 0.40, 0.24, 0.11), (-vlen * 0.10, 0, 0.76), mats["car_wheel"], col, 0.03, 2, root, smooth=True)
        make_cylinder(f"{root.name}_stem", 0.032, 0.56, (vlen * 0.27, 0, 0.76), mats["car_body"], col, 8, (0, -0.18, 0), root)
        make_cylinder(f"{root.name}_hbar", 0.016, 0.54, (vlen * 0.24, 0, 1.02), mats["chrome"], col, 8, (math.pi / 2, 0, 0), root)
        make_beveled_box(f"{root.name}_hl", (0.04, 0.13, 0.09), (vlen * 0.30, 0, 0.96), mats["lamp_glow"], col, 0.012, 1, root, smooth=True)
        for sx in (-1, 1):
            make_cylinder(f"{root.name}_w_{sx}", 0.25, 0.10, (sx * vlen * 0.31, 0, 0.25), mats["car_wheel"], col, 14, (math.pi / 2, 0, 0), root)
            make_cylinder(f"{root.name}_rim_{sx}", 0.13, 0.114, (sx * vlen * 0.31, 0, 0.25), mats["chrome"], col, 10, (math.pi / 2, 0, 0), root)
    return root


def build_tree(name: str, x_m: float, z_m: float, mats: dict, col):
    root = make_empty_group(name, g2b(x_m, 0.0, z_m), col)
    # Tapered organic bark trunk + flared root base + angled primary branches
    _make_tapered_cyl(f"{name}_root", 0.17, 0.11, 0.38, (0, 0, 0.19), mats["bark"], col, 10, parent=root)
    _make_tapered_cyl(f"{name}_trunk", 0.11, 0.072, 1.65, (0, 0, 1.15), mats["bark"], col, 10, parent=root)
    br1 = _make_tapered_cyl(f"{name}_br1", 0.055, 0.028, 0.85, (0.22, 0.14, 1.88), mats["bark"], col, 8, (0.38, 0.48, 0.2), root)
    br2 = _make_tapered_cyl(f"{name}_br2", 0.052, 0.026, 0.80, (-0.20, -0.16, 1.94), mats["bark"], col, 8, (-0.36, -0.46, 0.1), root)
    # Rich multi-layered organic canopy clusters
    clusters = [
        (0.0, 0.0, 2.55, 0.78, (1.10, 1.04, 0.82), mats["foliage_dark"]),
        (0.46, 0.28, 2.18, 0.56, (1.06, 0.96, 0.80), mats["foliage_light"]),
        (-0.44, -0.26, 2.24, 0.60, (1.02, 1.08, 0.82), mats["foliage_dark"]),
        (0.24, -0.42, 2.42, 0.52, (1.04, 0.98, 0.84), mats["foliage_light"]),
        (-0.28, 0.40, 2.52, 0.50, (0.98, 1.06, 0.86), mats["foliage_light"]),
        (0.12, 0.18, 2.86, 0.52, (1.10, 1.02, 0.78), mats["foliage_light"]),
        (-0.18, -0.10, 2.74, 0.46, (1.02, 0.95, 0.82), mats["foliage_dark"]),
    ]
    from foliage import build_leaf_cloud
    # Dark inner mass stops light leaking through; leaf cards give the real silhouette.
    for i, (ox, oy, oz, rad, scl, _mat) in enumerate(clusters):
        make_uv_sphere(f"{name}_c{i}", rad * 0.74, (ox, oy, oz), mats["foliage_dark"], col, scl, 8, 6, root)
    seed = sum(map(ord, name))
    shells = [c[:4] for c in clusters]
    build_leaf_cloud(f"{name}_leafA", shells, 1150, 0.135, mats["foliage_dark"], col, root, seed)
    build_leaf_cloud(f"{name}_leafB", shells, 1150, 0.12, mats["foliage_light"], col, root, seed + 9)
    return root


def build_shrub_planter(name: str, x_m: float, z_m: float, mats: dict, col, dark=False):
    root = make_empty_group(name, g2b(x_m, 0.0, z_m), col)
    # Architectural concrete planter with recessed coping rim & soil bed
    make_beveled_box(f"{name}_box", (0.72, 0.72, 0.24), (0, 0, 0.12), mats["planter_box"], col, 0.014, 1, root, smooth=False)
    make_beveled_box(f"{name}_rim", (0.74, 0.74, 0.036), (0, 0, 0.255), mats["planter_box"], col, 0.008, 1, root, smooth=False)
    make_beveled_box(f"{name}_soil", (0.62, 0.62, 0.020), (0, 0, 0.268), mats["bark"], col, 0.004, 1, root, smooth=False)
    # Layered organic foliage tufts
    m_main = mats["foliage_dark" if dark else "foliage_light"]
    m_acc = mats["foliage_light" if dark else "foliage_dark"]
    for i, (ox, oy, oz, rad, mat) in enumerate([
        (0.0, 0.0, 0.44, 0.26, m_main),
        (0.18, 0.12, 0.37, 0.18, m_acc),
        (-0.17, -0.11, 0.39, 0.19, m_acc),
        (0.12, -0.15, 0.36, 0.16, m_main),
    ]):
        make_uv_sphere(f"{name}_b{i}", rad * 0.78, (ox, oy, oz), mats["foliage_dark"], col, (1.06, 0.98, 0.82), 8, 5, root)
    from foliage import build_leaf_cloud
    shells = [(0.0, 0.0, 0.44, 0.27), (0.18, 0.12, 0.37, 0.19), (-0.17, -0.11, 0.39, 0.20), (0.12, -0.15, 0.36, 0.17)]
    build_leaf_cloud(f"{name}_leafA", shells, 170, 0.08, m_main, col, root, sum(map(ord, name)))
    build_leaf_cloud(f"{name}_leafB", shells, 170, 0.075, m_acc, col, root, sum(map(ord, name)) + 5)
    return root
