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


def _build_sofa(root, lw, ld, mats, col):
    leg_h = 0.10
    frame_h = 0.16
    cush_h = 0.16
    back_t = min(0.16, ld * 0.22)
    arm_w = min(0.14, lw * 0.095)
    # Tapered walnut legs with brass ferrule tips
    for sx in (-1, 1):
        for sy in (-1, 1):
            lx = sx * (lw / 2 - 0.10)
            ly = sy * (ld / 2 - 0.10)
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.016, 0.028, leg_h, (lx, ly, leg_h / 2), mats["wood_walnut"], col, 8, parent=root)
            _make_tapered_cyl(f"{root.name}_fer_{sx}_{sy}", 0.016, 0.018, 0.026, (lx, ly, 0.013), mats["brass"], col, 8, parent=root)
    # Slim recessed oak/walnut plinth rail under seat deck
    make_beveled_box(f"{root.name}_plinth", (lw - 0.03, ld - 0.03, 0.055), (0, 0, leg_h + 0.027), mats["wood_walnut"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_deck", (lw - 0.02, ld - 0.02, frame_h - 0.05), (0, 0, leg_h + 0.055 + (frame_h - 0.05) / 2), mats["sofa_fabric"], col, 0.022, 2, root, smooth=True)
    # Slightly reclined upholstered backrest shell (kept strictly inside ld)
    bk = make_beveled_box(f"{root.name}_back", (lw, back_t, 0.48), (0, ld / 2 - back_t / 2 - 0.018, leg_h + frame_h + 0.23), mats["sofa_fabric"], col, 0.040, 2, root, smooth=True)
    if bk:
        bk.rotation_euler = (-0.05, 0, 0)
    # Sculpted sloped two-tier armrests (capped strictly inside lw x ld)
    for side_s in (-1, 1):
        ax = side_s * (lw / 2 - arm_w / 2)
        make_beveled_box(f"{root.name}_arm{side_s}", (arm_w, ld - 0.02, 0.30), (ax, -0.01, leg_h + frame_h + 0.14), mats["sofa_fabric"], col, 0.038, 2, root, smooth=True)
        make_beveled_box(f"{root.name}_armpad{side_s}", (arm_w, ld * 0.72, 0.065), (ax, -0.06, leg_h + frame_h + 0.295), mats["sofa_fabric"], col, 0.026, 2, root, smooth=True)
    # Plush segmented seat & angled back cushions
    n_seats = max(2, min(4, int(round(lw / 0.68))))
    inner_w = max(0.4, lw - 2 * arm_w - 0.01)
    sw = inner_w / n_seats
    seat_d = max(0.32, ld - back_t - 0.02)
    for i in range(n_seats):
        cx = -inner_w / 2 + (i + 0.5) * sw
        make_beveled_box(f"{root.name}_seat{i}", (sw - 0.022, seat_d, cush_h), (cx, -back_t / 2 - 0.01, leg_h + frame_h + cush_h / 2 - 0.01), mats["sofa_fabric"], col, 0.048, 2, root, smooth=True)
        bc = make_beveled_box(f"{root.name}_bcush{i}", (sw - 0.026, 0.14, 0.36), (cx, ld / 2 - back_t - 0.065, leg_h + frame_h + cush_h + 0.15), mats["sofa_fabric"], col, 0.046, 2, root, smooth=True)
        if bc:
            bc.rotation_euler = (-0.16, 0, 0)
    # Warm accent throw pillows nestled at arms
    if lw >= 1.35:
        pw = min(0.34, inner_w * 0.22)
        for side_s in (-1, 1):
            p = make_beveled_box(f"{root.name}_pil{side_s}", (pw, 0.095, 0.31), (side_s * (inner_w / 2 - pw * 0.58), ld / 2 - back_t - 0.16, leg_h + frame_h + cush_h + 0.13), mats["sofa_cushion"], col, 0.036, 2, root, smooth=True)
            if p:
                p.rotation_euler = (-0.22, side_s * 0.08, side_s * 0.36)
    # Subtle accent lumbar cushion tucked cleanly inside inner corner (replaces blocky throw flap)
    if lw >= 1.75:
        lp = make_beveled_box(f"{root.name}_lumbar", (min(0.44, inner_w * 0.26), 0.10, 0.22), (0, ld / 2 - back_t - 0.18, leg_h + frame_h + cush_h + 0.10), mats["bed_duvet"], col, 0.036, 2, root, smooth=True)
        if lp:
            lp.rotation_euler = (-0.20, 0, 0)


def _build_bed(root, lw, ld, mats, col):
    leg_h = 0.09
    base_h = 0.21
    matt_h = 0.22
    hb_t = 0.09
    # Tapered walnut legs recessed slightly
    for sx in (-1, 1):
        for sy in (-1, 1):
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.019, 0.030, leg_h, (sx * (lw / 2 - 0.11), sy * (ld / 2 - 0.11), leg_h / 2), mats["wood_walnut"], col, 8, parent=root)
    # Platform frame base (strictly inside lw x ld)
    make_beveled_box(f"{root.name}_frame", (lw, ld - 0.01, base_h), (0, -0.005, leg_h + base_h / 2), mats["wood_walnut"], col, 0.018, 1, root, smooth=False)
    # Tall framed walnut headboard with vertical slatted wings & tufted center panel
    hb_h = 1.06
    make_beveled_box(f"{root.name}_hb_back", (lw, hb_t, hb_h), (0, ld / 2 - hb_t / 2, hb_h / 2 + 0.08), mats["wood_walnut"], col, 0.016, 1, root, smooth=False)
    n_slats = 4
    slat_w = 0.04
    for s_side in (-1, 1):
        for si in range(n_slats):
            sx_pos = s_side * (lw / 2 - 0.055 - si * 0.06)
            if abs(sx_pos) > lw * 0.36:
                make_beveled_box(f"{root.name}_slat_{s_side}_{si}", (slat_w, 0.022, hb_h - 0.18), (sx_pos, ld / 2 - hb_t - 0.01, hb_h / 2 + 0.08), mats["door_panel"], col, 0.005, 1, root, smooth=False)
    pad_w = max(0.42, lw * 0.68)
    n_pads = 2 if pad_w >= 0.9 else 1
    pw_seg = pad_w / n_pads
    for pi in range(n_pads):
        px = -pad_w / 2 + (pi + 0.5) * pw_seg
        make_beveled_box(f"{root.name}_hb_pad{pi}", (pw_seg - 0.02, 0.048, 0.56), (px, ld / 2 - hb_t - 0.022, 0.78), mats["sofa_fabric"], col, 0.022, 2, root, smooth=True)
    # Crisp mattress
    matt_d = max(0.6, ld - hb_t - 0.08)
    matt_cy = -hb_t / 2 - 0.01
    top_matt = leg_h + base_h + matt_h
    make_beveled_box(f"{root.name}_matt", (lw - 0.06, matt_d, matt_h), (0, matt_cy, leg_h + base_h + matt_h / 2), mats["bed_sheet"], col, 0.036, 2, root, smooth=True)
    # Plush duvet covering lower 64% with turned-back crisp sheet collar
    duv_d = matt_d * 0.64
    duv_cy = matt_cy - matt_d / 2 + duv_d / 2 + 0.005
    make_beveled_box(f"{root.name}_duvet", (lw - 0.02, duv_d, 0.062), (0, duv_cy, top_matt + 0.015), mats["bed_duvet"], col, 0.026, 2, root, smooth=True)
    # Folded white sheet flap turned back at head of duvet
    make_beveled_box(f"{root.name}_fold", (lw - 0.015, 0.19, 0.048), (0, duv_cy + duv_d / 2 + 0.04, top_matt + 0.024), mats["bed_sheet"], col, 0.020, 2, root, smooth=True)
    # Woven accent throw runner across foot of bed
    make_beveled_box(f"{root.name}_runner", (lw - 0.005, 0.36, 0.028), (0, -ld / 2 + 0.28, top_matt + 0.048), mats["sofa_cushion"], col, 0.012, 1, root, smooth=True)
    # Two plump sleeping pillows (+X rotation lifts +Y headboard edge cleanly) + tilted accent cushions
    pw = min(0.60, (lw - 0.24) / 2)
    pil_y = ld / 2 - hb_t - 0.26
    for sx in (-1, 1):
        p = make_beveled_box(f"{root.name}_pil{sx}", (pw, 0.36, 0.13), (sx * (pw / 2 + 0.03), pil_y, top_matt + 0.085), mats["bed_pillow"], col, 0.044, 2, root, smooth=True)
        if p:
            p.rotation_euler = (0.14, 0, 0)
    if lw >= 1.35:
        apw = min(0.36, pw * 0.68)
        for sx in (-1, 1):
            ap = make_beveled_box(f"{root.name}_apil{sx}", (apw, 0.10, 0.23), (sx * (pw * 0.56), pil_y - 0.24, top_matt + 0.125), mats["sofa_cushion"], col, 0.034, 2, root, smooth=True)
            if ap:
                ap.rotation_euler = (-0.18, 0, 0)


def _build_wardrobe(root, lw, ld, mats, col):
    h = 2.15
    door_t = 0.026
    hdl_pad = 0.032
    carc_d = max(0.24, ld - door_t - hdl_pad)
    carc_cy = (door_t + hdl_pad) / 2
    # Base recessed plinth toe-kick & main carcass
    make_beveled_box(f"{root.name}_toe", (lw - 0.02, carc_d - 0.03, 0.08), (0, carc_cy + 0.015, 0.04), mats["wood_walnut"], col, 0.006, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_carcass", (lw, carc_d, h - 0.14), (0, carc_cy, 0.08 + (h - 0.14) / 2), mats["wood_walnut"], col, 0.008, 1, root, smooth=False)
    # Subtle crown cornice trim (strictly inside lw x ld)
    make_beveled_box(f"{root.name}_crown", (lw, ld - 0.01, 0.06), (0, 0.005, h - 0.03), mats["wood_walnut"], col, 0.008, 1, root, smooth=False)
    # Recessed shaker doors with perimeter frame rails & sleek brass bar handles
    n_doors = max(2, min(4, int(round(lw / 0.52))))
    dw = (lw - 0.03) / n_doors
    door_y = carc_cy - carc_d / 2 - door_t / 2
    dh = h - 0.18
    dz = 0.09 + dh / 2
    rail = min(0.055, dw * 0.14)
    for i in range(n_doors):
        cx = -(lw - 0.03) / 2 + (i + 0.5) * dw
        # Inset center panel
        make_beveled_box(f"{root.name}_dpnl{i}", (dw - 0.016, door_t * 0.65, dh - 0.02), (cx, door_y + 0.005, dz), mats["wardrobe"], col, 0.004, 1, root, smooth=False)
        # Raised shaker perimeter rails & stiles
        make_beveled_box(f"{root.name}_dstL{i}", (rail, door_t, dh), (cx - (dw - 0.016) / 2 + rail / 2, door_y, dz), mats["wardrobe"], col, 0.005, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_dstR{i}", (rail, door_t, dh), (cx + (dw - 0.016) / 2 - rail / 2, door_y, dz), mats["wardrobe"], col, 0.005, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_drlT{i}", (dw - 0.016, door_t, rail), (cx, door_y, dz + dh / 2 - rail / 2), mats["wardrobe"], col, 0.005, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_drlB{i}", (dw - 0.016, door_t, rail), (cx, door_y, dz - dh / 2 + rail / 2), mats["wardrobe"], col, 0.005, 1, root, smooth=False)
        # Sleek vertical brass pull handle
        hx = cx + (dw * 0.34 if i % 2 == 0 else -dw * 0.34)
        make_cylinder(f"{root.name}_hdl{i}", 0.007, 0.28, (hx, door_y - door_t / 2 - 0.016, 1.06), mats["brass"], col, 8, parent=root)


def _build_tv_unit(root, lw, ld, mats, col, needs_stand=False):
    leg_h = 0.09
    cred_h = 0.38
    top_t = 0.032
    front_pad = 0.034
    cred_d = max(0.22, ld - front_pad)
    cred_cy = front_pad / 2
    # Tapered dark walnut legs
    for sx in (-1, 1):
        for sy in (-1, 1):
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.013, 0.022, leg_h, (sx * (lw / 2 - 0.09), cred_cy + sy * (cred_d / 2 - 0.07), leg_h / 2), mats["wood_walnut"], col, 8, parent=root)
    # Main console cabinet + marble top slab
    make_beveled_box(f"{root.name}_cred", (lw - 0.01, cred_d, cred_h), (0, cred_cy, leg_h + cred_h / 2), mats["wood_walnut"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_top", (lw, cred_d + 0.01, top_t), (0, cred_cy - 0.005, leg_h + cred_h + top_t / 2), mats["floor_living"], col, 0.008, 1, root, smooth=False)
    # Fluted slatted oak door fronts & slim brass edge pulls
    n_doors = max(2, min(4, int(round(lw / 0.45))))
    pw = (lw - 0.03) / n_doors
    door_y = cred_cy - cred_d / 2 - 0.008
    for i in range(n_doors):
        cx = -(lw - 0.03) / 2 + (i + 0.5) * pw
        make_beveled_box(f"{root.name}_pan{i}", (pw - 0.014, 0.016, cred_h - 0.06), (cx, door_y, leg_h + cred_h / 2), mats["door_panel"], col, 0.004, 1, root, smooth=False)
        for fi in (-1, 0, 1):
            make_beveled_box(f"{root.name}_flute{i}_{fi}", (0.018, 0.010, cred_h - 0.14), (cx + fi * (pw * 0.24), door_y - 0.009, leg_h + cred_h / 2 - 0.025), mats["wood_oak"], col, 0.003, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_pull{i}", (0.068, 0.012, 0.010), (cx, door_y - 0.014, leg_h + cred_h - 0.048), mats["brass"], col, 0.002, 1, root, smooth=False)
    top_y = leg_h + cred_h + top_t
    # Optional slatted architectural backing panel when freestanding
    if needs_stand:
        bk_y = ld / 2 - 0.025
        make_beveled_box(f"{root.name}_panel_back", (lw, 0.038, 1.44), (0, bk_y, top_y + 0.72), mats["wood_walnut"], col, 0.008, 1, root, smooth=False)
        n_ribs = max(4, min(8, int(round(lw / 0.18))))
        for ri in range(n_ribs):
            rx = -lw / 2 + 0.09 + (ri / max(1, n_ribs - 1)) * (lw - 0.18)
            make_beveled_box(f"{root.name}_brib{ri}", (0.032, 0.016, 1.38), (rx, bk_y - 0.022, top_y + 0.72), mats["wood_oak"], col, 0.004, 1, root, smooth=False)
    # Sleek ultra-thin bezel TV screen & matte black soundbar
    tv_w = min(1.48, lw * 0.84)
    tv_h = tv_w * 0.56
    tv_y = ld / 2 - 0.095
    make_beveled_box(f"{root.name}_tv_base", (min(0.42, tv_w * 0.36), 0.14, 0.020), (0, tv_y, top_y + 0.010), mats["appliance_black"], col, 0.005, 1, root, smooth=False)
    make_cylinder(f"{root.name}_tv_stem", 0.018, 0.12, (0, tv_y, top_y + 0.068), mats["appliance_black"], col, 10, parent=root)
    make_beveled_box(f"{root.name}_tv_bezel", (tv_w, 0.036, tv_h), (0, tv_y, top_y + 0.12 + tv_h / 2), mats["appliance_black"], col, 0.006, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_tv_scr", (tv_w - 0.028, 0.010, tv_h - 0.028), (0, tv_y - 0.018, top_y + 0.12 + tv_h / 2), mats["tv_screen"], col, 0.002, 1, root, smooth=False)
    sb_w = min(tv_w * 0.72, lw * 0.62)
    make_beveled_box(f"{root.name}_sbar", (sb_w, 0.075, 0.048), (0, cred_cy - cred_d / 2 + 0.075, top_y + 0.024), mats["appliance_black"], col, 0.010, 1, root, smooth=False)


def _build_coffee_table(root, lw, ld, mats, col):
    th = 0.42
    # Splayed slim tapered walnut legs with brass feet
    for sx in (-1, 1):
        for sy in (-1, 1):
            lx = sx * (lw / 2 - 0.10)
            ly = sy * (ld / 2 - 0.09)
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.015, 0.026, th - 0.042, (lx, ly, (th - 0.042) / 2), mats["wood_walnut"], col, 8, parent=root)
            _make_tapered_cyl(f"{root.name}_fer_{sx}_{sy}", 0.015, 0.017, 0.028, (lx, ly, 0.014), mats["brass"], col, 8, parent=root)
    # Lower slatted oak magazine shelf
    sh_y = 0.14
    n_slats = 4 if ld >= 0.55 else 3
    sh_w = max(0.3, lw - 0.18)
    sh_d = max(0.24, ld - 0.18)
    sl_step = sh_d / n_slats
    for si in range(n_slats):
        sy_pos = -sh_d / 2 + (si + 0.5) * sl_step
        make_beveled_box(f"{root.name}_slat{si}", (sh_w, sl_step * 0.68, 0.020), (0, sy_pos, sh_y), mats["wood_oak"], col, 0.005, 1, root, smooth=False)
    # Framed walnut tabletop with honed crema marble inset slab
    make_beveled_box(f"{root.name}_apron", (lw - 0.08, ld - 0.08, 0.032), (0, 0, th - 0.052), mats["wood_walnut"], col, 0.006, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_top", (lw, ld, 0.038), (0, 0, th - 0.019), mats["wood_walnut"], col, 0.014, 2, root, smooth=False)
    make_beveled_box(f"{root.name}_inlay", (max(0.18, lw - 0.09), max(0.14, ld - 0.09), 0.010), (0, 0, th + 0.003), mats["floor_living"], col, 0.003, 1, root, smooth=False)
    # Minimalist decor tray + ceramic vase + warm brass sphere
    tr_w = min(0.34, lw * 0.42)
    tr_d = min(0.22, ld * 0.42)
    if tr_w >= 0.18 and tr_d >= 0.14:
        make_beveled_box(f"{root.name}_tray", (tr_w, tr_d, 0.020), (0.04, 0, th + 0.018), mats["wood_oak"], col, 0.006, 1, root, smooth=False)
        _make_tapered_cyl(f"{root.name}_vase", 0.038, 0.022, 0.15, (0.08, 0.01, th + 0.102), mats["ceramic"], col, 12, parent=root)
        make_uv_sphere(f"{root.name}_orb", 0.034, (-0.03, -0.02, th + 0.058), mats["brass"], col, (1, 1, 0.92), 10, 8, root)


def _build_side_table(root, lw, ld, mats, col):
    h = 0.52
    leg_h = 0.14
    front_pad = 0.038
    bd = max(0.22, ld - front_pad)
    bcy = front_pad / 2
    for sx in (-1, 1):
        for sy in (-1, 1):
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.013, 0.021, leg_h, (sx * (lw / 2 - 0.06), bcy + sy * (bd / 2 - 0.06), leg_h / 2), mats["wood_walnut"], col, 8, parent=root)
    body_h = h - leg_h - 0.026
    make_beveled_box(f"{root.name}_body", (lw, bd, body_h), (0, bcy, leg_h + body_h / 2), mats["wood_walnut"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_top", (lw, bd + 0.01, 0.026), (0, bcy - 0.005, h - 0.013), mats["floor_living"], col, 0.008, 1, root, smooth=False)
    # Recessed shaker drawer & brass knob (strictly inside ld)
    dr_y = bcy - bd / 2 - 0.009
    make_beveled_box(f"{root.name}_drw", (lw - 0.05, 0.016, 0.13), (0, dr_y, h - 0.12), mats["wardrobe"], col, 0.005, 1, root, smooth=False)
    make_cylinder(f"{root.name}_knob", 0.012, 0.016, (0, dr_y - 0.014, h - 0.12), mats["brass"], col, 8, (math.pi / 2, 0, 0), root)
    # Sculpted ceramic bedside lamp with brass stem & warm linen shade
    lrad = min(0.062, min(lw, ld) * 0.18)
    srad = min(0.115, min(lw, ld) * 0.30)
    make_uv_sphere(f"{root.name}_lbase", lrad, (0, bcy, h + lrad * 1.1), mats["ceramic"], col, (1, 1, 1.25), 12, 8, root)
    make_cylinder(f"{root.name}_lneck", 0.009, 0.08, (0, bcy, h + lrad * 2.1 + 0.02), mats["brass"], col, 8, parent=root)
    _make_tapered_cyl(f"{root.name}_lshade", srad, srad * 0.72, 0.17, (0, bcy, h + lrad * 2.1 + 0.12), mats["lamp_glow"], col, 14, parent=root)


def _build_dining(root, lw, ld, mats, col):
    th = 0.76
    long_x = lw >= ld
    # Reserve crisp clearance on long sides so chairs sit STRICTLY inside lw x ld!
    if long_x:
        tw = max(0.85, min(lw * 0.74, lw - 0.24))
        td = max(0.68, min(ld * 0.56, ld - 0.88))
    else:
        tw = max(0.68, min(lw * 0.56, lw - 0.88))
        td = max(0.85, min(ld * 0.74, ld - 0.24))
    # Table apron & tapered chamfered walnut legs
    make_beveled_box(f"{root.name}_apron", (tw - 0.16, td - 0.16, 0.065), (0, 0, th - 0.072), mats["wood_walnut"], col, 0.006, 1, root, smooth=False)
    for sx in (-1, 1):
        for sy in (-1, 1):
            _make_tapered_cyl(f"{root.name}_leg_{sx}_{sy}", 0.020, 0.036, th - 0.044, (sx * (tw / 2 - 0.11), sy * (td / 2 - 0.11), (th - 0.044) / 2), mats["wood_walnut"], col, 10, parent=root)
    # Chamfered thick solid walnut/oak tabletop
    make_beveled_box(f"{root.name}_top", (tw, td, 0.044), (0, 0, th - 0.022), mats["wood_walnut"], col, 0.016, 2, root, smooth=False)
    # Minimalist centerpiece ceramic bowl with accent spheres
    bowl_r = min(0.14, min(tw, td) * 0.16)
    _make_tapered_cyl(f"{root.name}_bowl", bowl_r * 0.58, bowl_r, 0.065, (0, 0, th + 0.032), mats["ceramic"], col, 14, parent=root)
    make_uv_sphere(f"{root.name}_c_orb1", 0.028, (0.026, 0.012, th + 0.068), mats["brass"], col, (1, 1, 0.9), 8, 6, root)
    make_uv_sphere(f"{root.name}_c_orb2", 0.025, (-0.028, -0.015, th + 0.065), mats["foliage_dark"], col, (1, 1, 0.9), 8, 6, root)
    # Contoured chairs tucked neatly within lw x ld bounds
    ch_d = 0.39
    ch_off = 0.21
    n_side = 2 if max(tw, td) < 1.55 else 3
    for s in (-1, 1):
        for i in range(n_side):
            frac = ((i + 0.5) / n_side) - 0.5
            if long_x:
                cx = frac * (tw - 0.18)
                cy = max(-(ld / 2 - ch_d / 2 - 0.01), min(ld / 2 - ch_d / 2 - 0.01, s * (td / 2 + ch_off)))
                rot = 0.0 if s > 0 else math.pi
            else:
                cx = max(-(lw / 2 - ch_d / 2 - 0.01), min(lw / 2 - ch_d / 2 - 0.01, s * (tw / 2 + ch_off)))
                cy = frac * (td - 0.18)
                rot = math.pi / 2 if s > 0 else -math.pi / 2
            cg = make_empty_group(f"{root.name}_ch_{s}_{i}", (cx, cy, 0), col, root)
            cg.rotation_euler = (0, 0, rot)
            for lx in (-0.155, 0.155):
                for ly in (-0.155, 0.155):
                    _make_tapered_cyl(f"{cg.name}_l_{lx}_{ly}", 0.011, 0.018, 0.44, (lx, ly, 0.22), mats["wood_walnut"], col, 8, parent=cg)
            make_beveled_box(f"{cg.name}_seat", (0.40, ch_d, 0.052), (0, 0, 0.46), mats["sofa_cushion"], col, 0.020, 2, cg, smooth=True)
            # Slightly angled backrest posts + contoured horizontal backrest slat (-X tilts top toward +Y back)
            for sx_b in (-0.155, 0.155):
                make_cylinder(f"{cg.name}_bp{sx_b}", 0.013, 0.39, (sx_b, ch_d / 2 - 0.02, 0.65), mats["wood_walnut"], col, 8, (-0.10, 0, 0), cg)
            br = make_beveled_box(f"{cg.name}_back", (0.40, 0.036, 0.16), (0, ch_d / 2 - 0.002, 0.78), mats["wood_walnut"], col, 0.014, 2, cg, smooth=True)
            if br:
                br.rotation_euler = (-0.10, 0, 0)


def _build_kitchen_counter(root, lw, ld, mats, col, has_window_behind=False):
    ch = 0.86
    front_pad = 0.040
    base_d = max(0.28, ld - front_pad)
    base_cy = front_pad / 2
    # Recessed toe-kick plinth & base carcass
    make_beveled_box(f"{root.name}_toe", (lw - 0.02, base_d - 0.06, 0.09), (0, base_cy + 0.03, 0.045), mats["plinth"], col, 0.003, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_base", (lw - 0.01, base_d, ch - 0.13), (0, base_cy, 0.09 + (ch - 0.13) / 2), mats["cabinet_lower"], col, 0.006, 1, root, smooth=False)
    # Recessed shaker modular lower doors & slim brass pulls
    n_cabs = max(2, min(6, int(round(lw / 0.56))))
    cw = (lw - 0.03) / n_cabs
    door_y = base_cy - base_d / 2 - 0.010
    dh = ch - 0.19
    dz = 0.10 + dh / 2
    rail = min(0.045, cw * 0.14)
    for i in range(n_cabs):
        cx = -(lw - 0.03) / 2 + (i + 0.5) * cw
        make_beveled_box(f"{root.name}_cab{i}", (cw - 0.014, 0.016, dh), (cx, door_y + 0.004, dz), mats["cabinet_lower"], col, 0.004, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_cbt{i}", (cw - 0.014, 0.022, rail), (cx, door_y, dz + dh / 2 - rail / 2), mats["cabinet_lower"], col, 0.004, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_cbb{i}", (cw - 0.014, 0.022, rail), (cx, door_y, dz - dh / 2 + rail / 2), mats["cabinet_lower"], col, 0.004, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_bar{i}", (cw * 0.36, 0.014, 0.010), (cx, door_y - 0.016, ch - 0.17), mats["brass"], col, 0.003, 1, root, smooth=False)
    # Honed dark granite countertop flush within lw x ld + slim rear backsplash lip
    make_beveled_box(f"{root.name}_top", (lw, ld, 0.042), (0, 0, ch - 0.021), mats["countertop"], col, 0.007, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_bsplash", (lw, 0.022, 0.08), (0, ld / 2 - 0.011, ch + 0.04), mats["countertop"], col, 0.004, 1, root, smooth=False)
    # Overhead matte ivory shaker modular wall cabinets (omitted when crossing a window!)
    if not has_window_behind:
        oh_d = min(0.35, ld * 0.58)
        oh_y = ld / 2 - oh_d / 2
        make_beveled_box(f"{root.name}_upper", (lw - 0.01, oh_d, 0.66), (0, oh_y, 1.74), mats["cabinet_upper"], col, 0.006, 1, root, smooth=False)
        for i in range(n_cabs):
            cx = -(lw - 0.03) / 2 + (i + 0.5) * cw
            make_beveled_box(f"{root.name}_ud{i}", (cw - 0.016, 0.020, 0.60), (cx, oh_y - oh_d / 2 - 0.008, 1.74), mats["cabinet_upper"], col, 0.005, 1, root, smooth=False)
            make_beveled_box(f"{root.name}_ub{i}", (cw * 0.28, 0.012, 0.009), (cx, oh_y - oh_d / 2 - 0.020, 1.48), mats["brass"], col, 0.002, 1, root, smooth=False)


def _build_stove(root, lw, ld, mats, col, has_window_behind=False):
    # Sleek toughened black glass 4-burner hob
    make_beveled_box(f"{root.name}_hob", (lw * 0.94, ld * 0.88, 0.032), (0, 0, 0.876), mats["appliance_black"], col, 0.006, 1, root, smooth=False)
    for sx in (-1, 1):
        for sy in (-1, 1):
            bx = sx * lw * 0.22
            by = sy * ld * 0.19
            br = min(lw, ld) * 0.13
            make_cylinder(f"{root.name}_grate_{sx}_{sy}", br * 1.18, 0.014, (bx, by, 0.899), mats["appliance_black"], col, 12, parent=root)
            make_cylinder(f"{root.name}_burn_{sx}_{sy}", br * 0.68, 0.018, (bx, by, 0.909), mats["brass"], col, 12, parent=root)
    # Minimal front control knobs
    for ki in range(4):
        kx = -lw * 0.27 + ki * (lw * 0.18)
        make_cylinder(f"{root.name}_knob{ki}", 0.014, 0.016, (kx, -ld * 0.36, 0.899), mats["steel"], col, 8, parent=root)
    # Sleek chimney hood & flue (omitted when stove sits in front of a window!)
    if not has_window_behind:
        hood_y = ld * 0.04
        make_beveled_box(f"{root.name}_hood_base", (lw * 0.92, ld * 0.72, 0.065), (0, hood_y, 1.595), mats["steel"], col, 0.008, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_hood_trim", (lw * 0.92, 0.022, 0.065), (0, hood_y - ld * 0.36, 1.595), mats["appliance_black"], col, 0.004, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_hood_neck", (lw * 0.56, ld * 0.44, 0.16), (0, ld / 2 - ld * 0.24, 1.70), mats["steel"], col, 0.008, 1, root, smooth=False)
        make_beveled_box(f"{root.name}_flue", (min(0.26, lw * 0.36), min(0.22, ld * 0.36), 0.92), (0, ld / 2 - 0.12, 2.22), mats["steel"], col, 0.006, 1, root, smooth=False)


def _build_sink(root, lw, ld, mats, col):
    # Brushed steel rim + recessed dark inner bowl + drain disc
    bw = lw * 0.86
    bd = ld * 0.78
    make_beveled_box(f"{root.name}_rim", (bw, bd, 0.022), (0, 0, 0.871), mats["steel"], col, 0.008, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_well", (bw - 0.06, bd - 0.08, 0.010), (0, -0.01, 0.878), mats["appliance_black"], col, 0.004, 1, root, smooth=False)
    make_cylinder(f"{root.name}_drain", 0.032, 0.008, (0, 0.0, 0.884), mats["chrome"], col, 12, parent=root)
    # Multi-segment curved chrome gooseneck faucet + lever handle
    fy = ld * 0.30
    make_cylinder(f"{root.name}_fbase", 0.022, 0.04, (0, fy, 0.89), mats["chrome"], col, 10, parent=root)
    make_cylinder(f"{root.name}_fstem", 0.011, 0.22, (0, fy, 1.01), mats["chrome"], col, 10, parent=root)
    arc1 = make_cylinder(f"{root.name}_farc1", 0.011, 0.11, (0, fy - 0.045, 1.13), mats["chrome"], col, 10, (0.92, 0, 0), root)
    arc2 = make_cylinder(f"{root.name}_farc2", 0.011, 0.10, (0, fy - 0.125, 1.135), mats["chrome"], col, 10, (math.pi / 2 + 0.55, 0, 0), root)
    make_cylinder(f"{root.name}_ftip", 0.013, 0.036, (0, fy - 0.165, 1.095), mats["chrome"], col, 10, parent=root)
    make_beveled_box(f"{root.name}_flev", (0.055, 0.012, 0.012), (0.04, fy, 0.94), mats["chrome"], col, 0.003, 1, root, smooth=False)


def _build_fridge(root, lw, ld, mats, col):
    h = 1.78
    front_pad = 0.042
    bd = max(0.32, ld - front_pad)
    bcy = front_pad / 2
    make_beveled_box(f"{root.name}_body", (lw, bd, h - 0.04), (0, bcy, 0.04 + (h - 0.04) / 2), mats["steel"], col, 0.016, 2, root, smooth=False)
    make_beveled_box(f"{root.name}_toe", (lw - 0.04, bd - 0.04, 0.04), (0, bcy + 0.02, 0.02), mats["appliance_black"], col, 0.003, 1, root, smooth=False)
    # Recessed door panel seams (French-door top / freezer bottom!)
    fy = bcy - bd / 2 - 0.003
    make_beveled_box(f"{root.name}_hsplit", (lw - 0.01, 0.012, 0.014), (0, fy, h * 0.36), mats["appliance_black"], col, 0.002, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_vsplit", (0.012, 0.012, h * 0.61), (0, fy, h * 0.675), mats["appliance_black"], col, 0.002, 1, root, smooth=False)
    # Dual vertical chrome French-door handles + horizontal freezer pull
    make_cylinder(f"{root.name}_hL", 0.010, 0.42, (-0.048, fy - 0.022, h * 0.62), mats["chrome"], col, 8, parent=root)
    make_cylinder(f"{root.name}_hR", 0.010, 0.42, (0.048, fy - 0.022, h * 0.62), mats["chrome"], col, 8, parent=root)
    make_cylinder(f"{root.name}_hf", 0.010, min(0.46, lw * 0.68), (0, fy - 0.022, h * 0.30), mats["chrome"], col, 8, (0, math.pi / 2, 0), root)


def _build_wc(root, lw, ld, mats, col):
    cw = min(lw, 0.38)
    make_beveled_box(f"{root.name}_cistern", (cw, 0.17, 0.44), (0, ld / 2 - 0.095, 0.61), mats["ceramic"], col, 0.026, 2, root, smooth=True)
    make_beveled_box(f"{root.name}_clid", (cw + 0.008, 0.18, 0.028), (0, ld / 2 - 0.095, 0.84), mats["ceramic"], col, 0.010, 1, root, smooth=True)
    make_beveled_box(f"{root.name}_btn", (0.064, 0.036, 0.012), (0, ld / 2 - 0.095, 0.858), mats["chrome"], col, 0.004, 1, root, smooth=False)
    # Tapered sculptural pedestal & rounded ceramic bowl
    _make_tapered_cyl(f"{root.name}_ped", 0.12, 0.155, 0.36, (0, -0.04, 0.18), mats["ceramic"], col, 14, parent=root)
    make_uv_sphere(f"{root.name}_bowl", 0.195, (0, -0.08, 0.36), mats["ceramic"], col, (0.86, 1.15, 0.56), 14, 8, root)
    make_uv_sphere(f"{root.name}_seat", 0.185, (0, -0.08, 0.43), mats["ceramic"], col, (0.86, 1.12, 0.10), 14, 6, root)
    for sx in (-0.07, 0.07):
        make_cylinder(f"{root.name}_hinge{sx}", 0.012, 0.026, (sx, 0.08, 0.445), mats["chrome"], col, 8, (0, math.pi / 2, 0), root)


def _build_washbasin(root, lw, ld, mats, col):
    # Floating walnut vanity cabinet with recessed drawer & brass handle
    van_d = max(0.24, ld - 0.032)
    make_beveled_box(f"{root.name}_van", (lw - 0.01, van_d, 0.44), (0, 0.016, 0.58), mats["wood_walnut"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_vdrw", (lw - 0.05, 0.016, 0.18), (0, 0.016 - van_d / 2 - 0.004, 0.68), mats["door_panel"], col, 0.005, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_vhdl", (min(0.20, lw * 0.38), 0.012, 0.010), (0, 0.016 - van_d / 2 - 0.014, 0.72), mats["brass"], col, 0.003, 1, root, smooth=False)
    # Honed crema stone countertop + sculpted ceramic vessel basin
    make_beveled_box(f"{root.name}_cnt", (lw, ld, 0.040), (0, 0, 0.82), mats["floor_living"], col, 0.009, 1, root, smooth=False)
    br = min(0.18, min(lw, ld) * 0.34)
    _make_tapered_cyl(f"{root.name}_bowl", br * 0.74, br, 0.11, (0, -0.02, 0.895), mats["ceramic"], col, 16, parent=root)
    make_cylinder(f"{root.name}_bwell", br * 0.80, 0.014, (0, -0.02, 0.946), mats["floor_bath"], col, 14, parent=root)
    make_cylinder(f"{root.name}_drain", 0.022, 0.010, (0, -0.02, 0.953), mats["chrome"], col, 10, parent=root)
    # Sleek chrome mixer faucet
    fy = ld / 2 - 0.075
    make_cylinder(f"{root.name}_fstem", 0.012, 0.21, (0, fy, 0.945), mats["chrome"], col, 10, parent=root)
    make_beveled_box(f"{root.name}_fsp", (0.018, 0.12, 0.016), (0, fy - 0.055, 1.045), mats["chrome"], col, 0.004, 1, root, smooth=False)
    # Architectural brass-framed vanity mirror
    mw = min(lw * 0.90, 0.88)
    make_beveled_box(f"{root.name}_mframe", (mw, 0.024, 0.72), (0, ld / 2 - 0.018, 1.44), mats["brass"], col, 0.006, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_mirror", (mw - 0.044, 0.010, 0.676), (0, ld / 2 - 0.030, 1.44), mats["mirror"], col, 0.002, 1, root, smooth=False)


def _build_shower(root, lw, ld, mats, col):
    # Slim anti-slip ceramic tray with linear brushed-steel drain slot
    make_beveled_box(f"{root.name}_tray", (lw, ld, 0.055), (0, 0, 0.0275), mats["ceramic"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_drain", (min(0.46, lw * 0.56), 0.055, 0.008), (0, ld / 2 - 0.14, 0.056), mats["steel"], col, 0.002, 1, root, smooth=False)
    # Frameless clear tempered glass partition + chrome clamps & stabilizer bar
    gw = lw * 0.64
    gx = -lw * 0.18
    gy = -ld / 2 + 0.022
    make_beveled_box(f"{root.name}_glass", (gw, 0.014, 1.98), (gx, gy, 1.04), mats["shower_glass"], col, 0.002, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_gbot", (gw, 0.026, 0.026), (gx, gy, 0.068), mats["chrome"], col, 0.003, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_gbar", (gw, 0.022, 0.022), (gx, gy, 2.02), mats["chrome"], col, 0.003, 1, root, smooth=False)
    # Chrome thermostatic rail + hand shower + overhead wide rain shower
    make_cylinder(f"{root.name}_rod", 0.012, 1.24, (0, ld / 2 - 0.06, 1.48), mats["chrome"], col, 10, parent=root)
    make_beveled_box(f"{root.name}_mix", (0.20, 0.06, 0.045), (0, ld / 2 - 0.06, 1.04), mats["chrome"], col, 0.008, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_arm", (0.020, 0.24, 0.020), (0, ld / 2 - 0.17, 2.09), mats["chrome"], col, 0.004, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_head", (0.22, 0.22, 0.018), (0, ld / 2 - 0.28, 2.075), mats["chrome"], col, 0.004, 1, root, smooth=False)


def _build_pooja_altar(root, lw, ld, mats, col):
    # Stepped carved teak altar platform (strictly inside lw x ld!)
    make_beveled_box(f"{root.name}_plinth", (lw, ld, 0.12), (0, 0, 0.06), mats["pooja_accent"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_cab", (lw * 0.94, ld * 0.88, 0.66), (0, 0.015, 0.45), mats["pooja_accent"], col, 0.012, 1, root, smooth=False)
    # Recessed lower shaker cabinet doors with brass knobs
    cd_y = -ld * 0.44 - 0.008
    for sx in (-1, 1):
        make_beveled_box(f"{root.name}_pdr{sx}", (lw * 0.42, 0.016, 0.50), (sx * lw * 0.225, cd_y, 0.45), mats["door_panel"], col, 0.004, 1, root, smooth=False)
        make_cylinder(f"{root.name}_pkb{sx}", 0.011, 0.016, (sx * lw * 0.055, cd_y - 0.012, 0.50), mats["brass"], col, 8, (math.pi / 2, 0, 0), root)
    # Honed warm Makrana marble altar platform
    make_beveled_box(f"{root.name}_top", (lw, ld, 0.045), (0, 0, 0.802), mats["floor_pooja"], col, 0.009, 1, root, smooth=False)
    # Carved vertical slatted back jali panel
    make_beveled_box(f"{root.name}_back", (lw * 0.92, 0.042, 1.12), (0, ld / 2 - 0.032, 1.38), mats["pooja_accent"], col, 0.008, 1, root, smooth=False)
    n_slats = 5
    for si in range(n_slats):
        rx = -(lw * 0.34) + si * ((lw * 0.68) / (n_slats - 1))
        make_beveled_box(f"{root.name}_jali{si}", (0.022, 0.018, 0.98), (rx, ld / 2 - 0.058, 1.38), mats["brass"], col, 0.003, 1, root, smooth=False)
    # Slender turned corner pillars with base & capital rings
    for sx in (-1, 1):
        px = sx * (lw * 0.40)
        py = -ld * 0.32
        make_cylinder(f"{root.name}_pbase{sx}", 0.044, 0.06, (px, py, 0.855), mats["pooja_accent"], col, 10, parent=root)
        _make_tapered_cyl(f"{root.name}_pil{sx}", 0.030, 0.024, 0.96, (px, py, 1.365), mats["pooja_accent"], col, 12, parent=root)
        make_cylinder(f"{root.name}_pcap{sx}", 0.042, 0.05, (px, py, 1.87), mats["brass"], col, 10, parent=root)
    # Stepped canopy cornice + subtle arched top pediment (strictly inside lw x ld)
    make_beveled_box(f"{root.name}_crown1", (lw * 0.99, ld * 0.92, 0.07), (0, 0, 1.93), mats["pooja_accent"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_crown2", (lw * 0.78, ld * 0.74, 0.065), (0, 0.01, 1.995), mats["pooja_accent"], col, 0.010, 1, root, smooth=False)
    make_beveled_box(f"{root.name}_crown3", (lw * 0.44, ld * 0.48, 0.065), (0, 0.01, 2.058), mats["pooja_accent"], col, 0.012, 1, root, smooth=False)
    make_uv_sphere(f"{root.name}_kalash", 0.042, (0, 0.01, 2.13), mats["brass"], col, (1, 1, 1.25), 10, 8, root)
    # Brass diya lamp & small hanging temple bell
    make_cylinder(f"{root.name}_diya_b", 0.048, 0.018, (0, -0.06, 0.834), mats["brass"], col, 12, parent=root)
    _make_tapered_cyl(f"{root.name}_diya", 0.016, 0.052, 0.048, (0, -0.06, 0.866), mats["brass"], col, 12, parent=root)
    make_cylinder(f"{root.name}_bchain", 0.005, 0.14, (0, -0.04, 1.83), mats["brass"], col, 6, parent=root)
    _make_tapered_cyl(f"{root.name}_bell", 0.044, 0.014, 0.075, (0, -0.04, 1.74), mats["brass"], col, 12, parent=root)


def _build_washing_machine(root, lw, ld, mats, col):
    h = 0.85
    front_pad = 0.040
    bd = max(0.32, ld - front_pad)
    bcy = front_pad / 2
    fy = bcy - bd / 2
    make_beveled_box(f"{root.name}_body", (lw, bd, h), (0, bcy, h / 2), mats["ceramic"], col, 0.018, 2, root, smooth=False)
    # Dark control strip + chrome rotary dial + detergent drawer seam
    make_beveled_box(f"{root.name}_ctrl", (lw - 0.02, 0.016, 0.13), (0, fy - 0.005, h - 0.095), mats["appliance_black"], col, 0.004, 1, root, smooth=False)
    make_cylinder(f"{root.name}_dial", 0.028, 0.020, (0, fy - 0.016, h - 0.095), mats["chrome"], col, 12, (math.pi / 2, 0, 0), root)
    make_beveled_box(f"{root.name}_det", (lw * 0.28, 0.012, 0.085), (-lw * 0.30, fy - 0.010, h - 0.095), mats["ceramic"], col, 0.003, 1, root, smooth=False)
    # Front glass drum bezel
    dr = min(0.185, min(lw, h) * 0.31)
    make_cylinder(f"{root.name}_ring", dr, 0.032, (0, fy - 0.014, 0.40), mats["chrome"], col, 18, (math.pi / 2, 0, 0), root)
    make_cylinder(f"{root.name}_drum", dr * 0.80, 0.020, (0, fy - 0.024, 0.40), mats["car_glass"], col, 16, (math.pi / 2, 0, 0), root)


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

    if kind == "sofa":
        _build_sofa(root, lw, ld, mats, col)
    elif kind == "bed":
        _build_bed(root, lw, ld, mats, col)
    elif kind == "wardrobe":
        _build_wardrobe(root, lw, ld, mats, col)
    elif kind == "tv_unit":
        _build_tv_unit(root, lw, ld, mats, col, bool(item.get("needsStandPanel")))
    elif kind == "coffee_table":
        _build_coffee_table(root, lw, ld, mats, col)
    elif kind == "side_table":
        _build_side_table(root, lw, ld, mats, col)
    elif kind == "dining_table":
        _build_dining(root, lw, ld, mats, col)
    elif kind in ("kitchen_counter", "counter"):
        _build_kitchen_counter(root, lw, ld, mats, col, win_behind)
    elif kind == "stove":
        _build_stove(root, lw, ld, mats, col, win_behind)
    elif kind == "sink":
        _build_sink(root, lw, ld, mats, col)
    elif kind == "fridge":
        _build_fridge(root, lw, ld, mats, col)
    elif kind == "wc":
        _build_wc(root, lw, ld, mats, col)
    elif kind in ("washbasin", "basin"):
        _build_washbasin(root, lw, ld, mats, col)
    elif kind == "shower":
        _build_shower(root, lw, ld, mats, col)
    elif kind in ("pooja_altar", "altar"):
        _build_pooja_altar(root, lw, ld, mats, col)
    elif kind in ("washing_machine", "washer"):
        _build_washing_machine(root, lw, ld, mats, col)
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
        # Lower sculpted body + bumpers
        make_beveled_box(f"{root.name}_body", (vlen * 0.90, vwid * 0.86, 0.50), (0, 0, 0.48), mats["car_body"], col, 0.075, 2, root, smooth=True)
        make_beveled_box(f"{root.name}_bmpF", (0.14, vwid * 0.84, 0.18), (vlen * 0.44, 0, 0.30), mats["appliance_black"], col, 0.035, 1, root, smooth=True)
        make_beveled_box(f"{root.name}_bmpR", (0.14, vwid * 0.84, 0.18), (-vlen * 0.44, 0, 0.30), mats["appliance_black"], col, 0.035, 1, root, smooth=True)
        # Greenhouse cabin + metallic roof cap + side mirrors
        make_beveled_box(f"{root.name}_cabin", (vlen * 0.54, vwid * 0.76, 0.48), (-vlen * 0.04, 0, 0.96), mats["car_glass"], col, 0.065, 2, root, smooth=True)
        make_beveled_box(f"{root.name}_roof", (vlen * 0.42, vwid * 0.73, 0.075), (-vlen * 0.05, 0, 1.23), mats["car_body"], col, 0.028, 2, root, smooth=True)
        for sy in (-1, 1):
            make_beveled_box(f"{root.name}_mir{sy}", (0.12, 0.09, 0.07), (vlen * 0.16, sy * vwid * 0.44, 0.82), mats["car_body"], col, 0.02, 1, root, smooth=True)
            make_beveled_box(f"{root.name}_hl{sy}", (0.045, 0.28, 0.10), (vlen * 0.45, sy * vwid * 0.28, 0.56), mats["lamp_glow"], col, 0.015, 1, root, smooth=True)
            make_beveled_box(f"{root.name}_tl{sy}", (0.045, 0.26, 0.09), (-vlen * 0.45, sy * vwid * 0.29, 0.58), mats["sofa_cushion"], col, 0.012, 1, root, smooth=False)
        for sx in (-1, 1):
            for sy in (-1, 1):
                make_cylinder(f"{root.name}_w_{sx}_{sy}", 0.29, 0.18, (sx * vlen * 0.29, sy * vwid * 0.43, 0.29), mats["car_wheel"], col, 14, (math.pi / 2, 0, 0), root)
                make_cylinder(f"{root.name}_rim_{sx}_{sy}", 0.17, 0.196, (sx * vlen * 0.29, sy * vwid * 0.43, 0.29), mats["chrome"], col, 12, (math.pi / 2, 0, 0), root)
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
