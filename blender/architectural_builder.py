"""
architectural_builder.py — builds complete, architecturally accurate, PBR-textured
modern Indian residential houses inside Blender 5.x strictly from `plan.json`
metric geometry produced by `floorPlanDataAdapter.js`.

Preserves:
  - True North = -Z in glTF/Three.js (Blender +Y)
  - Exact building footprint, room dimensions, wall thicknesses & openings
  - Zero coplanar z-fighting via disjoint union slabs/tiles & explicit layer gaps
  - Real hinged door pivots (`door_pivot_*`) & operable sliding window sashes (`win_sash_*`)
  - Cleanly organized Blender Collections (`HOUSE/SITE`, `EXTERIOR`, `GROUND_FLOOR`, ...)
  - Automatic roof water tank REMOVED unless `scene_data.get("includeWaterTank")` is truthy
"""

import math
import bpy
import bmesh
from mathutils import Vector

from material_library import floor_mat_for_room, tile_span_for_room
from exterior import RAIL_BASE_H, balcony_rail, gate_lantern, planting_beds, porch_lights
from finishes import apply_facade, apply_wall_finishes, build_cove_panel, drape_reach, drapes_reach_floor, room_face_specs
from luxury_furniture import add_curtains
from room_styling import build_extras, build_pendants
from shapes import box as fine_box, lathe, tube
from furniture_assets import (
    g2b,
    link_obj,
    make_beveled_box,
    make_cylinder,
    make_empty_group,
    build_furniture_item,
    build_ceiling_fan,
    build_vehicle,
    build_tree,
    build_shrub_planter,
)

FAN_ROOM_TYPES = {"living", "family_lounge", "drawing", "dining", "master_bedroom", "other_bedroom"}
WOOD_MATS = {"Mat_Door_Frame", "Mat_Door_Panel", "Mat_Main_Door_Panel", "Mat_Wood_Walnut", "Mat_Wood_Oak"}
SKIRTING_H = 0.095
SKIRTING_T = 0.014
TILE_TOP_OFFSET = 0.025  # furniture_assets rests at base_elev_m + 0.026


def get_or_make_collection(name: str, parent=None):
    if name in bpy.data.collections:
        return bpy.data.collections[name]
    col = bpy.data.collections.new(name)
    if parent is None:
        bpy.context.scene.collection.children.link(col)
    else:
        parent.children.link(col)
    return col


def _assign_box_uvs(bm, uv_scale_m: float = 1.0, origin_b=(0.0, 0.0, 0.0)):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    uv_layer = bm.loops.layers.uv.verify()
    inv_u = 1.0 / max(0.05, uv_scale_m)
    ox, oy, oz = origin_b
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            wx, wy, wz = co.x + ox, co.y + oy, co.z + oz
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (wx * inv_u, wy * inv_u)
            elif ax >= ay:
                loop[uv_layer].uv = (wy * inv_u, wz * inv_u)
            else:
                loop[uv_layer].uv = (wx * inv_u, wz * inv_u)


def make_uv_box(name, w_m, h_m, d_m, cx_m, cy_m, cz_m, mat, col, uv_scale_m=1.0, parent=None, bevel=0.0, extras=None):
    """Create a box defined in glTF Y-up dimensions & center (x, y_up, z_south) with seamless world-space metric UVs and outward normals."""
    if w_m <= 0.003 or h_m <= 0.003 or d_m <= 0.003:
        return None
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    # Blender local: x = w_m, y = d_m, z = h_m
    for v in bm.verts:
        v.co.x *= w_m
        v.co.y *= d_m
        v.co.z *= h_m
    if bevel > 0.002:
        bw = min(bevel, w_m * 0.2, d_m * 0.2, h_m * 0.2)
        if bw > 0.002:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bw, segments=1, affect="EDGES", clamp_overlap=True)
    loc = g2b(cx_m, cy_m, cz_m)
    _assign_box_uvs(bm, uv_scale_m, origin_b=loc)
    if mat.name in WOOD_MATS:  # grain follows the length of the board
        uvl = bm.loops.layers.uv.active
        for f in bm.faces:
            ax = max(range(3), key=lambda i: abs(f.normal[i]))
            if (ax != 2 and h_m > (d_m if ax == 0 else w_m)) or (ax == 2 and d_m > w_m):
                for lp in f.loops:
                    lp[uvl].uv = lp[uvl].uv.yx
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    if extras:
        for k, v in extras.items():
            obj[k] = v
    return link_obj(obj, col)


def make_inclined_slab(name, p0_g, p1_g, width_m, thick_m, is_z, mat, col, uv_scale_m=1.4, parent=None):
    """Create a solid inclined RCC waist slab in glTF coords spanning top-edge endpoints p0_g -> p1_g."""
    x0, y0, z0 = p0_g
    x1, y1, z1 = p1_g
    hw = width_m * 0.5
    if is_z:
        # Extruded along X (width_m)
        verts_g = [
            (x0 - hw, y0, z0),
            (x0 + hw, y0, z0),
            (x1 + hw, y1, z1),
            (x1 - hw, y1, z1),
            (x0 - hw, y0 - thick_m, z0),
            (x0 + hw, y0 - thick_m, z0),
            (x1 + hw, y1 - thick_m, z1),
            (x1 - hw, y1 - thick_m, z1),
        ]
    else:
        # Extruded along Z (width_m)
        verts_g = [
            (x0, y0, z0 - hw),
            (x0, y0, z0 + hw),
            (x1, y1, z1 + hw),
            (x1, y1, z1 - hw),
            (x0, y0 - thick_m, z0 - hw),
            (x0, y0 - thick_m, z0 + hw),
            (x1, y1 - thick_m, z1 + hw),
            (x1, y1 - thick_m, z1 - hw),
        ]
    bm = bmesh.new()
    vs = [bm.verts.new(g2b(*pt)) for pt in verts_g]
    faces = [
        (vs[0], vs[1], vs[2], vs[3]),  # top
        (vs[7], vs[6], vs[5], vs[4]),  # bottom
        (vs[0], vs[4], vs[5], vs[1]),  # start cap
        (vs[3], vs[2], vs[6], vs[7]),  # end cap
        (vs[0], vs[3], vs[7], vs[4]),  # side A
        (vs[1], vs[5], vs[6], vs[2]),  # side B
    ]
    for fverts in faces:
        bm.faces.new(fverts)
    _assign_box_uvs(bm, uv_scale_m)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    if parent is not None:
        obj.parent = parent
    return link_obj(obj, col)


def _unique_coords(vals, tol=0.005):
    s = sorted(vals)
    out = []
    for v in s:
        if not out or v - out[-1] > tol:
            out.append(v)
    return out


def _subtract_intervals(lo, hi, cov, min_keep=0.04):
    clean = sorted([(max(lo, a), min(hi, b)) for a, b in cov if min(hi, b) - max(lo, a) > 0.005])
    res = []
    cur = lo
    for a, b in clean:
        if a > cur + 0.005:
            res.append((cur, a))
        cur = max(cur, b)
    if hi > cur + 0.005:
        res.append((cur, hi))
    return [(a, b) for a, b in res if b - a >= min_keep]


def _merge_spans(spans, tol=0.015):
    if not spans:
        return []
    ss = sorted(spans)
    merged = [[ss[0][0], ss[0][1]]]
    for a, b in ss[1:]:
        if a <= merged[-1][1] + tol:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(a, b) for a, b in merged]


def disjoint_union_rects(raw_rects):
    """Merge possibly overlapping 2D rects into strictly disjoint rectangles (zero z-fighting!)."""
    plates = [r for r in raw_rects if r and r["maxXM"] - r["minXM"] > 0.005 and r["maxZM"] - r["minZM"] > 0.005]
    if not plates:
        return []
    xs = _unique_coords([v for p in plates for v in (p["minXM"], p["maxXM"])])
    zs = _unique_coords([v for p in plates for v in (p["minZM"], p["maxZM"])])
    nx, nz = len(xs) - 1, len(zs) - 1
    if nx <= 0 or nz <= 0:
        return []
    filled = [
        [any(p["minXM"] <= (xs[ix] + xs[ix + 1]) / 2 <= p["maxXM"] and p["minZM"] <= (zs[iz] + zs[iz + 1]) / 2 <= p["maxZM"] for p in plates) for ix in range(nx)]
        for iz in range(nz)
    ]
    used = [[False] * nx for _ in range(nz)]
    out = []
    for iz in range(nz):
        for ix in range(nx):
            if not filled[iz][ix] or used[iz][ix]:
                continue
            xe = ix + 1
            while xe < nx and filled[iz][xe] and not used[iz][xe]:
                xe += 1
            ze = iz + 1
            while ze < nz and all(filled[ze][k] and not used[ze][k] for k in range(ix, xe)):
                ze += 1
            for r in range(iz, ze):
                for c in range(ix, xe):
                    used[r][c] = True
            out.append({
                "minXM": xs[ix], "maxXM": xs[xe], "minZM": zs[iz], "maxZM": zs[ze],
                "wM": xs[xe] - xs[ix], "dM": zs[ze] - zs[iz],
                "cxM": (xs[ix] + xs[xe]) / 2, "czM": (zs[iz] + zs[ze]) / 2,
            })
    return out


def _clamp_plate(b, pad, plot_bounds):
    x0, x1 = b["minXM"] - pad, b["maxXM"] + pad
    z0, z1 = b["minZM"] - pad, b["maxZM"] + pad
    if plot_bounds:
        x0 = max(x0, plot_bounds["minXM"])
        x1 = min(x1, plot_bounds["maxXM"])
        z0 = max(z0, plot_bounds["minZM"])
        z1 = min(z1, plot_bounds["maxZM"])
    return {
        "minXM": x0, "maxXM": x1, "minZM": z0, "maxZM": z1,
        "wM": max(0.05, x1 - x0), "dM": max(0.05, z1 - z0),
        "cxM": (x0 + x1) / 2, "czM": (z0 + z1) / 2,
    }


def _resolve_skirting_sides(wall, floor_parts_by_id):
    """Determine which face(s) ('neg', 'pos') of a non-parapet wall face an enclosed room."""
    if wall.get("isParapet"):
        return ()
    is_h = wall["orientation"] == "h"
    kind = wall.get("kind", "")
    side = wall.get("side")
    r_ids = wall.get("roomIds") or []

    def _is_enclosed(rid):
        tp = floor_parts_by_id.get(rid)
        return tp is not None and tp != "open_terrace"

    if kind == "external":
        if r_ids and not any(_is_enclosed(rid) for rid in r_ids):
            return ()
        # Interior face is opposite the exterior side
        if is_h:
            return ("pos",) if side == "north" else (("neg",) if side == "south" else ())
        return ("pos",) if side == "west" else (("neg",) if side == "east" else ())

    if kind == "terrace_boundary":
        return ()

    # Internal wall: check side of each linked room part relative to wall center
    b = wall["bounds"]
    w_mid = b["czM"] if is_h else b["cxM"]
    neg_enc = False
    pos_enc = False
    matched_any = False
    for rid in r_ids:
        info = floor_parts_by_id.get(f"__bounds__{rid}")
        tp = floor_parts_by_id.get(rid)
        if not info or tp is None:
            continue
        matched_any = True
        r_mid = info["czM"] if is_h else info["cxM"]
        if r_mid < w_mid:
            if tp != "open_terrace":
                neg_enc = True
        else:
            if tp != "open_terrace":
                pos_enc = True
    if not matched_any:
        return ("neg", "pos")
    out = []
    if neg_enc:
        out.append("neg")
    if pos_enc:
        out.append("pos")
    return tuple(out)


def _build_wall_and_openings(
    wall,
    base_elev_m,
    mats,
    col,
    colliders,
    doors_meta,
    windows_meta,
    floor_index,
    parent=None,
    id_prefix="",
    skirting_sides=(),
    allow_curtain=True,
    face_specs=(),
):
    b = wall["bounds"]
    is_h = wall["orientation"] == "h"
    length_m = b["wM"] if is_h else b["dM"]
    thick_m = b["dM"] if is_h else b["wM"]
    wall_h = float(wall["heightM"])
    is_parapet = bool(wall.get("isParapet"))
    is_ext = wall["kind"] in ("external", "terrace_boundary")
    mat = mats["parapet"] if is_parapet else (mats["wall_exterior"] if is_ext else mats["wall_interior"])
    uv_scale = 2.6 if is_ext else 2.4
    wid = f"{id_prefix}{wall['id']}"
    # Balcony edges on upper floors: low kerb with a glass railing up to the same planned height.
    skin = thick_m + (0.004 if is_parapet else 0.0)  # stands clear of the terrace tile edge below it
    railed = is_parapet and floor_index > 0 and wall_h > 0.75

    def push_seg(u0, u1, v0, v1, solid=True, tag="seg"):
        seg_len, seg_h = u1 - u0, v1 - v0
        if seg_len <= 0.004 or seg_h <= 0.004:
            return
        u_mid = (u0 + u1) / 2
        y_mid = base_elev_m + (v0 + v1) / 2
        if railed and tag in ("full", "pier"):
            seg_h = RAIL_BASE_H
            y_mid = base_elev_m + seg_h / 2
            start = b["minXM"] if is_h else b["minZM"]
            line = b["czM"] if is_h else b["cxM"]
            cw, cd = (seg_len + 0.004, thick_m + 0.056) if is_h else (thick_m + 0.056, seg_len + 0.004)
            make_uv_box(f"{wid}_kcap_{u0:.2f}", cw, 0.065, cd, start + u_mid if is_h else line, base_elev_m + seg_h + 0.0335, line if is_h else start + u_mid, mats["compound_cap"], col, 1.0, parent, bevel=0.006)
            balcony_rail(f"{wid}_rail_{u0:.2f}", make_uv_box, is_h, line, start + u0, start + u1, base_elev_m, wall_h, mats, col, parent)
        if is_h:
            cx = b["minXM"] + u_mid
            make_uv_box(f"{wid}_{tag}_{u0:.2f}_{v0:.2f}", seg_len, seg_h, skin, cx, y_mid, b["czM"], mat, col, uv_scale, parent)
            if solid and v0 < 1.8 and v1 > 0.3 and colliders is not None:
                colliders.append({
                    "minX": round(b["minXM"] + u0, 4), "maxX": round(b["minXM"] + u1, 4),
                    "minZ": round(b["minZM"], 4), "maxZ": round(b["maxZM"], 4),
                    "minY": round(base_elev_m + v0, 4), "maxY": round(base_elev_m + v1, 4),
                    "floorIndex": floor_index,
                })
        else:
            cz = b["minZM"] + u_mid
            make_uv_box(f"{wid}_{tag}_{u0:.2f}_{v0:.2f}", skin, seg_h, seg_len, b["cxM"], y_mid, cz, mat, col, uv_scale, parent)
            if solid and v0 < 1.8 and v1 > 0.3 and colliders is not None:
                colliders.append({
                    "minX": round(b["minXM"], 4), "maxX": round(b["maxXM"], 4),
                    "minZ": round(b["minZM"] + u0, 4), "maxZ": round(b["minZM"] + u1, 4),
                    "minY": round(base_elev_m + v0, 4), "maxY": round(base_elev_m + v1, 4),
                    "floorIndex": floor_index,
                })

    ops = sorted(
        [
            {
                **op,
                "u0": max(0.0, min(length_m, float(op["localStartM"]))),
                "u1": max(0.0, min(length_m, float(op["localEndM"]))),
            }
            for op in (wall.get("openings") or [])
            if float(op["localEndM"]) - float(op["localStartM"]) > 0.05
        ],
        key=lambda o: o["u0"],
    )

    if not ops:
        push_seg(0.0, length_m, 0.0, wall_h, True, "full")
    else:
        cursor = 0.0
        for op in ops:
            if op["u0"] > cursor + 0.005:
                push_seg(cursor, op["u0"], 0.0, wall_h, True, "pier")
            if float(op.get("sillM", 0)) > 0.01:
                push_seg(op["u0"], op["u1"], 0.0, min(float(op["sillM"]), wall_h), True, "sill")
            top_y = min(wall_h, float(op.get("sillM", 0)) + float(op.get("heightM", wall_h)))
            if top_y < wall_h - 0.01:
                push_seg(op["u0"], op["u1"], top_y, wall_h, False, "lint")
            cursor = max(cursor, op["u1"])
        if cursor < length_m - 0.005:
            push_seg(cursor, length_m, 0.0, wall_h, True, "pier")

    no_skirt = apply_wall_finishes(wall, face_specs, base_elev_m, mats, col, parent, make_uv_box, id_prefix)

    # Crisp interior baseboard skirting (0.095m tall subtle band above floor tile)
    if skirting_sides and not is_parapet:
        floor_cuts = [(op["u0"] - 0.012, op["u1"] + 0.012) for op in ops if float(op.get("sillM", 0)) < 0.14]
        sk_y = base_elev_m + TILE_TOP_OFFSET + 0.001 + SKIRTING_H * 0.5
        for side_tag in skirting_sides:
            s_sign = -1.0 if side_tag == "neg" else 1.0
            sk_spans = _subtract_intervals(0.0, length_m, sorted(floor_cuts + no_skirt[side_tag]), min_keep=0.06)
            for idx_s, (u0, u1) in enumerate(sk_spans):
                seg_l = u1 - u0
                u_mid = (u0 + u1) * 0.5
                if is_h:
                    make_uv_box(
                        f"{wid}_sk_{side_tag}_{idx_s}",
                        seg_l, SKIRTING_H, SKIRTING_T,
                        b["minXM"] + u_mid, sk_y, b["czM"] + s_sign * (thick_m * 0.5 + SKIRTING_T * 0.5 + 0.001),
                        mats["skirting_int"], col, 1.4, parent,
                    )
                else:
                    make_uv_box(
                        f"{wid}_sk_{side_tag}_{idx_s}",
                        SKIRTING_T, SKIRTING_H, seg_l,
                        b["cxM"] + s_sign * (thick_m * 0.5 + SKIRTING_T * 0.5 + 0.001), sk_y, b["minZM"] + u_mid,
                        mats["skirting_int"], col, 1.4, parent,
                    )

    # A junction seal can form an outer corner, so its two end faces need skirting as well.
    if str(wall["id"]).startswith("int_seal_"):
        sk_y = base_elev_m + TILE_TOP_OFFSET + 0.001 + SKIRTING_H * 0.5
        off = SKIRTING_T * 0.5 + 0.001
        for e_sign, edge in ((-1.0, b["minXM"] if is_h else b["minZM"]), (1.0, b["maxXM"] if is_h else b["maxZM"])):
            pos = edge + e_sign * off
            if is_h:
                make_uv_box(f"{wid}_ske{e_sign:.0f}", SKIRTING_T, SKIRTING_H, thick_m, pos, sk_y, b["czM"], mats["skirting_int"], col, 1.4, parent)
            else:
                make_uv_box(f"{wid}_ske{e_sign:.0f}", thick_m, SKIRTING_H, SKIRTING_T, b["cxM"], sk_y, pos, mats["skirting_int"], col, 1.4, parent)

    # Coping cap on parapet walls (separated +1mm to prevent coplanar z-fighting)
    if railed:
        pass  # each kerb segment already has its own cap
    elif is_parapet:
        cap_y = base_elev_m + wall_h + 0.001 + 0.0325
        if is_h:
            make_uv_box(f"{wid}_cap", length_m + 0.02, 0.065, thick_m + 0.056, b["cxM"], cap_y, b["czM"], mats["compound_cap"], col, 1.0, parent, bevel=0.006)
        else:
            make_uv_box(f"{wid}_cap", thick_m + 0.056, 0.065, length_m + 0.02, b["cxM"], cap_y, b["czM"], mats["compound_cap"], col, 1.0, parent, bevel=0.006)
    elif is_ext:
        # Subtle modern horizontal facade cornice reveal band at top slab height
        band_y = base_elev_m + wall_h - 0.061  # closes against the slab edge above it
        if is_h:
            make_uv_box(f"{wid}_band", length_m + 0.028, 0.13, thick_m + 0.028, b["cxM"], band_y, b["czM"], mats["wall_trim"], col, 1.2, parent)
        else:
            make_uv_box(f"{wid}_band", thick_m + 0.028, 0.13, length_m + 0.028, b["cxM"], band_y, b["czM"], mats["wall_trim"], col, 1.2, parent)

    # Openings (doors, arches, windows, vents)
    for op in (wall.get("openings") or []):
        kind = op.get("kind")
        if kind == "open_arch":
            _build_arch(op, thick_m, base_elev_m, is_parapet, mats, col, parent, wid)
            if op.get("hasSteps"):  # from the ground up to a sit-out
                out_s = -1 if op.get("side") in ("north", "west") else 1
                _build_entrance_steps(wid, "gap", is_h, out_s, float(op["widthM"]) - 0.5, thick_m, base_elev_m, float(op["cxM"]), float(op["czM"]), mats, col, parent)
        elif kind in ("window", "ventilator"):
            _build_window(op, thick_m, base_elev_m, is_ext, wall.get("side"), floor_index, mats, col, windows_meta, parent, wid, allow_curtain=allow_curtain, drape_floor=drapes_reach_floor(wall, op, face_specs), reach=drape_reach(wall, op, face_specs))
        else:
            _build_door(op, thick_m, base_elev_m, floor_index, mats, col, doors_meta, parent, wid)


def _build_arch(op, thick_m, base_elev_m, is_parapet, mats, col, parent, prefix):
    h = float(op["heightM"])
    w = float(op["widthM"])
    cx, cz = float(op["cxM"]), float(op["czM"])
    jt = 0.05
    jamb_h = h if is_parapet else max(0.2, h - jt - 0.002)
    jamb_y = base_elev_m + jamb_h * 0.5
    if op["orientation"] == "h":
        make_uv_box(f"{prefix}_archL", jt, jamb_h, thick_m + 0.026, cx - w / 2 + jt / 2, jamb_y, cz, mats["wall_trim"], col, 1.0, parent)
        make_uv_box(f"{prefix}_archR", jt, jamb_h, thick_m + 0.026, cx + w / 2 - jt / 2, jamb_y, cz, mats["wall_trim"], col, 1.0, parent)
        if not is_parapet:
            make_uv_box(f"{prefix}_archT", w, jt, thick_m + 0.028, cx, base_elev_m + h - jt / 2, cz, mats["wall_trim"], col, 1.0, parent)
    else:
        make_uv_box(f"{prefix}_archL", thick_m + 0.026, jamb_h, jt, cx, jamb_y, cz - w / 2 + jt / 2, mats["wall_trim"], col, 1.0, parent)
        make_uv_box(f"{prefix}_archR", thick_m + 0.026, jamb_h, jt, cx, jamb_y, cz + w / 2 - jt / 2, mats["wall_trim"], col, 1.0, parent)
        if not is_parapet:
            make_uv_box(f"{prefix}_archT", thick_m + 0.028, jt, w, cx, base_elev_m + h - jt / 2, cz, mats["wall_trim"], col, 1.0, parent)


def _build_entrance_steps(prefix, did, is_h, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent):
    """Non-overlapping granite-capped welcome steps flush against the plinth."""
    n_steps = max(2, min(4, int(round(base_elev_m / 0.155))))
    riser_h = base_elev_m / n_steps
    step_d = 0.34
    tread_t = 0.032
    for s in range(1, n_steps):
        top_y = base_elev_m - s * riser_h
        if top_y <= 0.06:
            break
        # Strictly sequential non-overlapping horizontal spans outward from wall exterior face
        d0 = thick_m * 0.5 + (s - 1) * step_d
        d_mid = d0 + step_d * 0.5
        sw = w + 0.38 + s * 0.14
        body_h = max(0.04, top_y - tread_t - 0.002)
        if is_h:
            scz = cz + ext_s * d_mid
            make_uv_box(f"{prefix}_{did}_stR{s}", sw, body_h, step_d - 0.002, cx, body_h * 0.5, scz, mats["stair_riser"], col, 1.2, parent)
            make_uv_box(f"{prefix}_{did}_stT{s}", sw + 0.03, tread_t, step_d + 0.022, cx, top_y - tread_t * 0.5, cz + ext_s * (d_mid + 0.011), mats["window_sill"], col, 1.0, parent, bevel=0.005)
        else:
            scx = cx + ext_s * d_mid
            make_uv_box(f"{prefix}_{did}_stR{s}", step_d - 0.002, body_h, sw, scx, body_h * 0.5, cz, mats["stair_riser"], col, 1.2, parent)
            make_uv_box(f"{prefix}_{did}_stT{s}", step_d + 0.022, tread_t, sw + 0.03, cx + ext_s * (d_mid + 0.011), top_y - tread_t * 0.5, cz, mats["window_sill"], col, 1.0, parent, bevel=0.005)


def _build_entry_canopy(prefix, did, is_h, ext_s, w, h, thick_m, base_elev_m, cx, cz, depth, mats, col, parent):
    """Modern residential entrance canopy with warm teak soffit & dark edge fascia."""
    can_y = base_elev_m + h + 0.14
    can_w = w + 0.72
    can_thick = 0.085
    if is_h:
        can_cz = cz + ext_s * (thick_m * 0.5 + depth * 0.5 + 0.002)
        make_uv_box(f"{prefix}_{did}_canopy", can_w, can_thick, depth, cx, can_y, can_cz, mats["wall_trim"], col, 1.2, parent, bevel=0.008)
        make_uv_box(f"{prefix}_{did}_can_lip", can_w + 0.02, 0.028, 0.03, cx, can_y - can_thick * 0.5 + 0.014, cz + ext_s * (thick_m * 0.5 + depth + 0.01), mats["compound_cap"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{did}_can_sof", can_w - 0.12, 0.018, depth - 0.10, cx, can_y - can_thick * 0.5 - 0.010, can_cz - ext_s * 0.01, mats["wood_walnut"], col, 1.2, parent)
    else:
        can_cx = cx + ext_s * (thick_m * 0.5 + depth * 0.5 + 0.002)
        make_uv_box(f"{prefix}_{did}_canopy", depth, can_thick, can_w, can_cx, can_y, cz, mats["wall_trim"], col, 1.2, parent, bevel=0.008)
        make_uv_box(f"{prefix}_{did}_can_lip", 0.03, 0.028, can_w + 0.02, cx + ext_s * (thick_m * 0.5 + depth + 0.01), can_y - can_thick * 0.5 + 0.014, cz, mats["compound_cap"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{did}_can_sof", depth - 0.10, 0.018, can_w - 0.12, can_cx - ext_s * 0.01, can_y - can_thick * 0.5 - 0.010, cz, mats["wood_walnut"], col, 1.2, parent)


def _door_leaf(n, s, yaw, w, t, h, panel_mat, grand, mats, col, pivot):
    """Hinged leaf with raised mouldings, lever or pull bar, and hinges. X runs from the hinge."""
    g = make_empty_group(f"{n}_lf", (0, 0, 0), col, pivot)
    g.rotation_euler = (0, 0, yaw)
    fine_box(f"{n}_leaf", (w, t, h), (s * w / 2, 0, h / 2), panel_mat, col, g, 0.003, 2, None, "z")
    frame = mats["door_frame"]
    if grand:
        # Vertical grooved planks with slim brass inlays.
        for i in range(1, 5):
            for y in (-1, 1):
                fine_box(f"{n}_in{i}{y}", (0.006, 0.004, h - 0.20), (s * w * i / 5, y * (t / 2 + 0.001), h / 2), mats["brass"], col, g, 0)
        for y in (-1, 1):
            x = s * (w - 0.10)
            tube(f"{n}_pull{y}", [(x, y * (t / 2 + 0.050), 0.62), (x, y * (t / 2 + 0.050), 1.52)], 0.013, mats["brass"], col, g, sides=12)
            for z in (0.74, 1.40):
                tube(f"{n}_ps{y}{z}", [(x, y * t / 2, z), (x, y * (t / 2 + 0.050), z)], 0.008, mats["brass"], col, g, sides=8)
            lathe(f"{n}_lk{y}", [(0.024, 0), (0.022, 0.008), (0.001, 0.009)], mats["brass"], col, g, (x, y * t / 2, 1.62), 18, rot=(-y * math.pi / 2, 0, 0))
    else:
        m, d = 0.024, 0.011
        for k, (z0, z1) in enumerate(((0.16, h * 0.40), (h * 0.46, h - 0.14))):
            x0, x1 = 0.12, w - 0.12
            for y in (-1, 1):
                yy = y * (t / 2 + d / 2 - 0.001)
                for j, (sz, c) in enumerate((((x1 - x0, d, m), ((x0 + x1) / 2, z0)), ((x1 - x0, d, m), ((x0 + x1) / 2, z1)), ((m, d, z1 - z0), (x0, (z0 + z1) / 2)), ((m, d, z1 - z0), (x1, (z0 + z1) / 2)))):
                    fine_box(f"{n}_mo{k}{y}{j}", sz, (s * c[0], yy, c[1]), frame, col, g, 0.004, 2)
        for y in (-1, 1):
            x = s * (w - 0.065)
            lathe(f"{n}_rs{y}", [(0.025, 0), (0.024, 0.007), (0.010, 0.009), (0.009, 0.042)], mats["brass"], col, g, (x, y * t / 2, 0.98), 18, rot=(-y * math.pi / 2, 0, 0))
            yy = y * (t / 2 + 0.044)
            tube(f"{n}_lv{y}", [(x + s * 0.008, yy, 0.98), (x - s * 0.06, yy, 0.98), (x - s * 0.125, yy, 0.976)], 0.0085, mats["brass"], col, g, sides=8)
    for z in (0.20, h / 2, h - 0.20):
        tube(f"{n}_hg{z:.2f}", [(s * 0.002, t / 2 + 0.004, z - 0.045), (s * 0.002, t / 2 + 0.004, z + 0.045)], 0.006, mats["brass"], col, g, sides=8)


def _build_door(op, thick_m, base_elev_m, floor_index, mats, col, doors_meta, parent, prefix):
    is_h = op["orientation"] == "h"
    is_main = op.get("kind") == "main_door" or bool(op.get("isMainEntrance"))
    is_upper_main = bool(op.get("isMainUpperEntry")) and not is_main
    is_entry = is_main or is_upper_main or bool(op.get("isRearDoor")) or bool(op.get("isStairAccess"))
    w = float(op["widthM"])
    h = float(op["heightM"])
    cx, cz = float(op["cxM"]), float(op["czM"])
    f_t = 0.075 if (is_main or is_upper_main) else 0.055
    head_h = 0.095 if (is_main or is_upper_main) else f_t
    f_d = thick_m + (0.075 if (is_main or is_upper_main) else 0.036)
    jamb_h = max(0.3, h - head_h - 0.002)
    jamb_y = base_elev_m + jamb_h * 0.5
    panel_mat = mats["main_door_panel"] if (is_main or is_upper_main) else mats["door_panel"]
    frame_mat = mats["door_frame"]
    sill_mat = mats["window_sill"]
    did = op.get("id") or f"door_{floor_index}_{cx:.2f}_{cz:.2f}"
    if floor_index:  # plan ids restart on every floor; the viewer finds the moving part by name
        did = f"f{floor_index}_{did}"

    # Fixed frame (non-overlapping jambs beneath head rail), casing & threshold
    if is_h:
        make_uv_box(f"{prefix}_{did}_fL", f_t, jamb_h, f_d, cx - w / 2 + f_t / 2, jamb_y, cz, frame_mat, col, 1.0, parent)
        make_uv_box(f"{prefix}_{did}_fR", f_t, jamb_h, f_d, cx + w / 2 - f_t / 2, jamb_y, cz, frame_mat, col, 1.0, parent)
        head_w = w + (0.14 if is_main or is_upper_main else 0.06)
        make_uv_box(f"{prefix}_{did}_fT", head_w, head_h, f_d + (0.03 if is_main or is_upper_main else 0.012), cx, base_elev_m + h - head_h * 0.5, cz, frame_mat, col, 1.0, parent, bevel=0.005)
        if is_main or is_upper_main:
            # Subtle proud architrave trim flanking main doorway
            for sx in (-1, 1):
                make_uv_box(f"{prefix}_{did}_cas{sx}", 0.045, jamb_h, f_d + 0.018, cx + sx * (w / 2 + 0.024), jamb_y, cz, frame_mat, col, 1.0, parent)
        if is_main:
            ext_s = -1 if op.get("side") == "north" else 1
            make_uv_box(f"{prefix}_{did}_thr", w + 0.24, 0.038, thick_m + 0.16, cx, base_elev_m + 0.019, cz, sill_mat, col, 1.0, parent, bevel=0.004)
            _build_entrance_steps(prefix, did, True, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent)
            _build_entry_canopy(prefix, did, True, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.72, mats, col, parent)
        elif is_upper_main:
            ext_s = -1 if op.get("swingDir") == "south" else 1
            make_uv_box(f"{prefix}_{did}_thr", w + 0.22, 0.036, thick_m + 0.14, cx, base_elev_m + 0.018, cz, sill_mat, col, 1.0, parent, bevel=0.004)
            _build_entry_canopy(prefix, did, True, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.60, mats, col, parent)
        elif is_entry:
            make_uv_box(f"{prefix}_{did}_thr", w + 0.04, 0.032, thick_m + 0.08, cx, base_elev_m + 0.016, cz, sill_mat, col, 1.0, parent)
    else:
        make_uv_box(f"{prefix}_{did}_fL", f_d, jamb_h, f_t, cx, jamb_y, cz - w / 2 + f_t / 2, frame_mat, col, 1.0, parent)
        make_uv_box(f"{prefix}_{did}_fR", f_d, jamb_h, f_t, cx, jamb_y, cz + w / 2 - f_t / 2, frame_mat, col, 1.0, parent)
        head_w = w + (0.14 if is_main or is_upper_main else 0.06)
        make_uv_box(f"{prefix}_{did}_fT", f_d + (0.03 if is_main or is_upper_main else 0.012), head_h, head_w, cx, base_elev_m + h - head_h * 0.5, cz, frame_mat, col, 1.0, parent, bevel=0.005)
        if is_main or is_upper_main:
            for sz in (-1, 1):
                make_uv_box(f"{prefix}_{did}_cas{sz}", f_d + 0.018, jamb_h, 0.045, cx, jamb_y, cz + sz * (w / 2 + 0.024), frame_mat, col, 1.0, parent)
        if is_main:
            ext_s = -1 if op.get("side") == "west" else 1
            make_uv_box(f"{prefix}_{did}_thr", thick_m + 0.16, 0.038, w + 0.24, cx, base_elev_m + 0.019, cz, sill_mat, col, 1.0, parent, bevel=0.004)
            _build_entrance_steps(prefix, did, False, ext_s, w, thick_m, base_elev_m, cx, cz, mats, col, parent)
            _build_entry_canopy(prefix, did, False, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.72, mats, col, parent)
        elif is_upper_main:
            ext_s = -1 if op.get("swingDir") == "east" else 1
            make_uv_box(f"{prefix}_{did}_thr", thick_m + 0.14, 0.036, w + 0.22, cx, base_elev_m + 0.018, cz, sill_mat, col, 1.0, parent, bevel=0.004)
            _build_entry_canopy(prefix, did, False, ext_s, w, h, thick_m, base_elev_m, cx, cz, 0.60, mats, col, parent)
        elif is_entry:
            make_uv_box(f"{prefix}_{did}_thr", thick_m + 0.08, 0.032, w + 0.04, cx, base_elev_m + 0.016, cz, sill_mat, col, 1.0, parent)

    # Hinged door pivot (placed strictly at actual hinge corner!)
    leaf_w = max(0.25, w - 2 * f_t - 0.008)
    leaf_clear_bot = 0.040 if is_entry else 0.028
    leaf_h = max(0.4, h - head_h - leaf_clear_bot - 0.008)
    leaf_t = 0.048
    hinge_start = op.get("hinge", "start") != "end"
    swing_dir = op.get("swingDir")
    label = "Main Door" if is_main else ("Upper Entry Door" if is_upper_main else ("Back Door" if op.get("isRearDoor") else "Door"))

    if is_h:
        hx = cx - leaf_w / 2 if hinge_start else cx + leaf_w / 2
        hz = cz
        dir_sign = 1 if hinge_start else -1
        swing_sign = -1 if swing_dir == "north" else 1
        open_angle = float(dir_sign * swing_sign * (-1.38))
        pivot = make_empty_group(
            f"door_pivot_{did}",
            g2b(hx, base_elev_m + leaf_clear_bot, hz),
            col,
            parent=parent,
            extras={
                "interactableKind": "door",
                "doorId": did,
                "label": label,
                "closedAngle": 0.0,
                "openAngle": round(open_angle, 4),
                "floorIndex": int(floor_index),
            },
        )
        _door_leaf(f"{prefix}_{did}", dir_sign, 0.0, leaf_w, leaf_t, leaf_h, panel_mat, is_main or is_upper_main, mats, col, pivot)
        collider = {
            "minX": round(cx - w / 2, 4), "maxX": round(cx + w / 2, 4),
            "minZ": round(cz - thick_m / 2 - 0.04, 4), "maxZ": round(cz + thick_m / 2 + 0.04, 4),
            "minY": round(base_elev_m, 4), "maxY": round(base_elev_m + h, 4),
            "floorIndex": int(floor_index),
        }
    else:
        hx = cx
        hz = cz - leaf_w / 2 if hinge_start else cz + leaf_w / 2
        dir_sign = 1 if hinge_start else -1
        swing_sign = -1 if swing_dir == "west" else 1
        open_angle = float(dir_sign * swing_sign * 1.38)
        pivot = make_empty_group(
            f"door_pivot_{did}",
            g2b(hx, base_elev_m + leaf_clear_bot, hz),
            col,
            parent=parent,
            extras={
                "interactableKind": "door",
                "doorId": did,
                "label": label,
                "closedAngle": 0.0,
                "openAngle": round(open_angle, 4),
                "floorIndex": int(floor_index),
            },
        )
        # In Blender Z-up, glTF +Z maps to Blender -Y!
        _door_leaf(f"{prefix}_{did}", dir_sign, -math.pi / 2, leaf_w, leaf_t, leaf_h, panel_mat, is_main or is_upper_main, mats, col, pivot)
        collider = {
            "minX": round(cx - thick_m / 2 - 0.04, 4), "maxX": round(cx + thick_m / 2 + 0.04, 4),
            "minZ": round(cz - w / 2, 4), "maxZ": round(cz + w / 2, 4),
            "minY": round(base_elev_m, 4), "maxY": round(base_elev_m + h, 4),
            "floorIndex": int(floor_index),
        }

    if doors_meta is not None:
        doors_meta.append({
            "id": did,
            "nodeName": f"door_pivot_{did}",
            "label": label,
            "closedAngle": 0.0,
            "openAngle": round(open_angle, 4),
            "worldCenter": {"x": round(cx, 4), "y": round(base_elev_m + h * 0.5, 4), "z": round(cz, 4)},
            "floorIndex": int(floor_index),
            "collider": collider,
        })


def _build_curtains(prefix, wid, is_h, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, to_floor, reach):
    """Rod with sheer and pleated drapes; full length where nothing stands below the window."""
    off = thick_m * 0.5 + 0.090
    gx, gz = (cx, cz - ext_s * off) if is_h else (cx - ext_s * off, cz)
    g = make_empty_group(f"{prefix}_{wid}_cset", g2b(gx, base_elev_m, gz), col, parent)
    # Local +Y points at the wall, so local +X runs against the plan axis on south and west walls.
    wall_dir = Vector(g2b(0, 0, ext_s) if is_h else g2b(ext_s, 0, 0))
    g.rotation_euler = (0, 0, math.atan2(-wall_dir.x, wall_dir.y))
    sill = y0 - base_elev_m
    top = sill + h + 0.15
    drop = top - 0.050 if to_floor else h + 0.36
    add_curtains(f"{prefix}_{wid}", w, top, drop, mats, col, g, seed=int(abs(cx * 31 + cz * 17)), reach=reach[::-1] if (ext_s > 0) == is_h else reach)


def _build_window(op, thick_m, base_elev_m, is_ext, wall_side, floor_index, mats, col, windows_meta, parent, prefix, allow_curtain=True, drape_floor=False, reach=(9.0, 9.0)):
    is_h = op["orientation"] == "h"
    is_vent = op.get("kind") == "ventilator"
    w = float(op["widthM"])
    h = float(op["heightM"])
    y0 = base_elev_m + float(op.get("sillM", 0))
    y_mid = y0 + h * 0.5
    cx, cz = float(op["cxM"]), float(op["czM"])
    f_t = 0.042 if is_vent else 0.056
    f_d = min(thick_m - 0.01, 0.15)
    jamb_h = max(0.08, h - 2 * f_t - 0.002)
    wid = op.get("id") or f"win_{floor_index}_{cx:.2f}_{cz:.2f}"
    if floor_index:  # plan ids restart on every floor; the viewer finds the moving part by name
        wid = f"f{floor_index}_{wid}"
    ext_s = (-1 if wall_side == "north" else 1) if is_h else (-1 if wall_side == "west" else 1)
    sash_t = 0.030
    sash_d = 0.034
    track_off = 0.024

    if is_h:
        # Projecting granite sill (inset cleanly from frame bottom to avoid z-fighting)
        make_uv_box(f"{prefix}_{wid}_sill", w + 0.16, 0.044, thick_m + 0.13, cx, y0 + 0.018, cz, mats["window_sill"], col, 1.0, parent, bevel=0.005)
        if is_ext and not is_vent and wall_side:
            # Sunshade chajja + slim dark drip fascia + subtle vertical surround reveal
            ch_z = cz + ext_s * (thick_m * 0.5 + 0.18)
            make_uv_box(f"{prefix}_{wid}_chajja", w + 0.30, 0.062, 0.36, cx, y0 + h + 0.065, ch_z, mats["wall_trim"], col, 1.1, parent, bevel=0.006)
            make_uv_box(f"{prefix}_{wid}_ch_lip", w + 0.31, 0.024, 0.026, cx, y0 + h + 0.028, cz + ext_s * (thick_m * 0.5 + 0.35), mats["compound_cap"], col, 1.0, parent)
            for sx in (-1, 1):
                make_uv_box(f"{prefix}_{wid}_rev{sx}", 0.042, h + 0.06, 0.032, cx + sx * (w * 0.5 + 0.022), y_mid + 0.02, cz + ext_s * (thick_m * 0.5 + 0.015), mats["wall_trim"], col, 1.0, parent)
        # Outer fixed window frame (non-overlapping corners)
        make_uv_box(f"{prefix}_{wid}_fT", w, f_t, f_d, cx, y0 + h - f_t * 0.5, cz, mats["window_frame"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{wid}_fB", w, f_t, f_d, cx, y0 + f_t * 0.5 + 0.041, cz, mats["window_frame"], col, 1.0, parent)
        inner_bot = y0 + f_t + 0.041
        inner_h = max(0.06, (y0 + h - f_t) - inner_bot)
        inner_mid = (inner_bot + y0 + h - f_t) * 0.5
        make_uv_box(f"{prefix}_{wid}_fL", f_t, inner_h, f_d, cx - w / 2 + f_t / 2, inner_mid, cz, mats["window_frame"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{wid}_fR", f_t, inner_h, f_d, cx + w / 2 - f_t / 2, inner_mid, cz, mats["window_frame"], col, 1.0, parent)
        if is_vent:
            for si in range(1, 4):
                make_uv_box(f"{prefix}_{wid}_sl{si}", max(0.08, w - 2 * f_t - 0.004), 0.022, 0.075, cx, inner_bot + inner_h * si / 4.0, cz + 0.022, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_vg", max(0.08, w - 2 * f_t - 0.008), max(0.08, inner_h - 0.008), 0.014, cx, inner_mid, cz - 0.022, mats["glass"], col, 1.0, parent)
        else:
            half_w = max(0.18, (w - 2 * f_t - 0.004) * 0.5)
            pane_h = max(0.18, inner_h - 0.004)
            # Fixed sash (complete 4-sided frame + inset glass pane -> zero overlap!)
            fx_c = cx - half_w * 0.5
            fz_t = cz - track_off
            make_uv_box(f"{prefix}_{wid}_fixt", half_w, sash_t, sash_d, fx_c, inner_mid + pane_h * 0.5 - sash_t * 0.5, fz_t, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixb", half_w, sash_t, sash_d, fx_c, inner_mid - pane_h * 0.5 + sash_t * 0.5, fz_t, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixl", sash_t, pane_h - 2 * sash_t - 0.002, sash_d, fx_c - half_w * 0.5 + sash_t * 0.5, inner_mid, fz_t, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixm", sash_t, pane_h - 2 * sash_t - 0.002, sash_d, fx_c + half_w * 0.5 - sash_t * 0.5, inner_mid, fz_t, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixg", max(0.08, half_w - 2 * sash_t - 0.004), max(0.08, pane_h - 2 * sash_t - 0.004), 0.014, fx_c, inner_mid, fz_t, mats["glass"], col, 1.0, parent)
            # Operable sliding sash (complete 4-sided frame + inset glass pane)
            slide_dist = round(-half_w * 0.88, 4)
            sash_name = f"win_sash_{wid}"
            sash = make_empty_group(
                sash_name,
                g2b(cx + half_w * 0.5, inner_mid, cz + track_off),
                col,
                parent=parent,
                extras={"interactableKind": "window", "windowId": wid, "axis": "x", "slideDist": slide_dist},
            )
            make_beveled_box(f"{sash_name}_g", (max(0.08, half_w - 2 * sash_t - 0.004), 0.014, max(0.08, pane_h - 2 * sash_t - 0.004)), (0, 0, 0), mats["glass"], col, 0.0, 0, sash)
            make_beveled_box(f"{sash_name}_tp", (half_w, sash_d, sash_t), (0, 0, pane_h * 0.5 - sash_t * 0.5), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_bt", (half_w, sash_d, sash_t), (0, 0, -pane_h * 0.5 + sash_t * 0.5), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_st", (sash_t, sash_d, pane_h - 2 * sash_t - 0.002), (-half_w * 0.5 + sash_t * 0.5, 0, 0), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_sr", (sash_t, sash_d, pane_h - 2 * sash_t - 0.002), (half_w * 0.5 - sash_t * 0.5, 0, 0), mats["window_frame"], col, 0.002, 1, sash)
            if windows_meta is not None:
                windows_meta.append({
                    "id": wid, "nodeName": sash_name, "axis": "x",
                    "slideDist": slide_dist, "basePos": round(cx + half_w * 0.5, 4), "floorIndex": int(floor_index),
                })
            if is_ext and allow_curtain and wall_side and w >= 1.05:
                _build_curtains(prefix, wid, True, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, drape_floor, reach)
    else:
        make_uv_box(f"{prefix}_{wid}_sill", thick_m + 0.13, 0.044, w + 0.16, cx, y0 + 0.018, cz, mats["window_sill"], col, 1.0, parent, bevel=0.005)
        if is_ext and not is_vent and wall_side:
            ch_x = cx + ext_s * (thick_m * 0.5 + 0.18)
            make_uv_box(f"{prefix}_{wid}_chajja", 0.36, 0.062, w + 0.30, ch_x, y0 + h + 0.065, cz, mats["wall_trim"], col, 1.1, parent, bevel=0.006)
            make_uv_box(f"{prefix}_{wid}_ch_lip", 0.026, 0.024, w + 0.31, cx + ext_s * (thick_m * 0.5 + 0.35), y0 + h + 0.028, cz, mats["compound_cap"], col, 1.0, parent)
            for sz in (-1, 1):
                make_uv_box(f"{prefix}_{wid}_rev{sz}", 0.032, h + 0.06, 0.042, cx + ext_s * (thick_m * 0.5 + 0.015), y_mid + 0.02, cz + sz * (w * 0.5 + 0.022), mats["wall_trim"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{wid}_fT", f_d, f_t, w, cx, y0 + h - f_t * 0.5, cz, mats["window_frame"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{wid}_fB", f_d, f_t, w, cx, y0 + f_t * 0.5 + 0.041, cz, mats["window_frame"], col, 1.0, parent)
        inner_bot = y0 + f_t + 0.041
        inner_h = max(0.06, (y0 + h - f_t) - inner_bot)
        inner_mid = (inner_bot + y0 + h - f_t) * 0.5
        make_uv_box(f"{prefix}_{wid}_fL", f_d, inner_h, f_t, cx, inner_mid, cz - w / 2 + f_t / 2, mats["window_frame"], col, 1.0, parent)
        make_uv_box(f"{prefix}_{wid}_fR", f_d, inner_h, f_t, cx, inner_mid, cz + w / 2 - f_t / 2, mats["window_frame"], col, 1.0, parent)
        if is_vent:
            for si in range(1, 4):
                make_uv_box(f"{prefix}_{wid}_sl{si}", 0.075, 0.022, max(0.08, w - 2 * f_t - 0.004), cx + 0.022, inner_bot + inner_h * si / 4.0, cz, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_vg", 0.014, max(0.08, inner_h - 0.008), max(0.08, w - 2 * f_t - 0.008), cx - 0.022, inner_mid, cz, mats["glass"], col, 1.0, parent)
        else:
            half_w = max(0.18, (w - 2 * f_t - 0.004) * 0.5)
            pane_h = max(0.18, inner_h - 0.004)
            fz_c = cz - half_w * 0.5
            fx_t = cx - track_off
            make_uv_box(f"{prefix}_{wid}_fixt", sash_d, sash_t, half_w, fx_t, inner_mid + pane_h * 0.5 - sash_t * 0.5, fz_c, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixb", sash_d, sash_t, half_w, fx_t, inner_mid - pane_h * 0.5 + sash_t * 0.5, fz_c, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixl", sash_d, pane_h - 2 * sash_t - 0.002, sash_t, fx_t, inner_mid, fz_c - half_w * 0.5 + sash_t * 0.5, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixm", sash_d, pane_h - 2 * sash_t - 0.002, sash_t, fx_t, inner_mid, fz_c + half_w * 0.5 - sash_t * 0.5, mats["window_frame"], col, 1.0, parent)
            make_uv_box(f"{prefix}_{wid}_fixg", 0.014, max(0.08, pane_h - 2 * sash_t - 0.004), max(0.08, half_w - 2 * sash_t - 0.004), fx_t, inner_mid, fz_c, mats["glass"], col, 1.0, parent)
            slide_dist = round(-half_w * 0.88, 4)
            sash_name = f"win_sash_{wid}"
            sash = make_empty_group(
                sash_name,
                g2b(cx + track_off, inner_mid, cz + half_w * 0.5),
                col,
                parent=parent,
                extras={"interactableKind": "window", "windowId": wid, "axis": "z", "slideDist": slide_dist},
            )
            make_beveled_box(f"{sash_name}_g", (0.014, max(0.08, half_w - 2 * sash_t - 0.004), max(0.08, pane_h - 2 * sash_t - 0.004)), (0, 0, 0), mats["glass"], col, 0.0, 0, sash)
            make_beveled_box(f"{sash_name}_tp", (sash_d, half_w, sash_t), (0, 0, pane_h * 0.5 - sash_t * 0.5), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_bt", (sash_d, half_w, sash_t), (0, 0, -pane_h * 0.5 + sash_t * 0.5), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_st", (sash_d, sash_t, pane_h - 2 * sash_t - 0.002), (0, half_w * 0.5 - sash_t * 0.5, 0), mats["window_frame"], col, 0.002, 1, sash)
            make_beveled_box(f"{sash_name}_sr", (sash_d, sash_t, pane_h - 2 * sash_t - 0.002), (0, -half_w * 0.5 + sash_t * 0.5, 0), mats["window_frame"], col, 0.002, 1, sash)
            if windows_meta is not None:
                windows_meta.append({
                    "id": wid, "nodeName": sash_name, "axis": "z",
                    "slideDist": slide_dist, "basePos": round(cz + half_w * 0.5, 4), "floorIndex": int(floor_index),
                })
            if is_ext and allow_curtain and wall_side and w >= 1.05:
                _build_curtains(prefix, wid, False, ext_s, w, h, thick_m, y0, base_elev_m, cx, cz, mats, col, parent, drape_floor, reach)


def _build_union_roof_parapets(plates, p_h, p_t, y_base, cutouts, mats, col, colliders, floor_index, parent):
    if not plates:
        return
    xs = _unique_coords([v for p in plates for v in (p["minXM"], p["maxXM"])])
    zs = _unique_coords([v for p in plates for v in (p["minZM"], p["maxZM"])])
    nx, nz = len(xs) - 1, len(zs) - 1
    if nx <= 0 or nz <= 0:
        return
    filled = [
        [any(p["minXM"] <= (xs[ix] + xs[ix + 1]) / 2 <= p["maxXM"] and p["minZM"] <= (zs[iz] + zs[iz + 1]) / 2 <= p["maxZM"] for p in plates) for ix in range(nx)]
        for iz in range(nz)
    ]
    edge_buckets = {}

    def push_e(side, coord, a, b):
        key = f"{side}:{coord:.3f}"
        edge_buckets.setdefault(key, {"side": side, "coord": coord, "spans": []})["spans"].append((a, b))

    for iz in range(nz):
        for ix in range(nx):
            if not filled[iz][ix]:
                continue
            if iz == 0 or not filled[iz - 1][ix]:
                push_e("north", zs[iz], xs[ix], xs[ix + 1])
            if iz == nz - 1 or not filled[iz + 1][ix]:
                push_e("south", zs[iz + 1], xs[ix], xs[ix + 1])
            if ix == 0 or not filled[iz][ix - 1]:
                push_e("west", xs[ix], zs[iz], zs[iz + 1])
            if ix == nx - 1 or not filled[iz][ix + 1]:
                push_e("east", xs[ix + 1], zs[iz], zs[iz + 1])

    def cut_cov(side, coord, is_h):
        cov = []
        for c in cutouts:
            if not c:
                continue
            if side == "north":
                hit = abs(c["maxZM"] - coord) <= 0.08 or (c["minZM"] <= coord + 0.06 and c["maxZM"] >= coord - 0.06)
            elif side == "south":
                hit = abs(c["minZM"] - coord) <= 0.08 or (c["minZM"] <= coord + 0.06 and c["maxZM"] >= coord - 0.06)
            elif side == "west":
                hit = abs(c["maxXM"] - coord) <= 0.08 or (c["minXM"] <= coord + 0.06 and c["maxXM"] >= coord - 0.06)
            else:
                hit = abs(c["minXM"] - coord) <= 0.08 or (c["minXM"] <= coord + 0.06 and c["maxXM"] >= coord - 0.06)
            if hit:
                cov.append((c["minXM"] - 0.04, c["maxXM"] + 0.04) if is_h else (c["minZM"] - 0.04, c["maxZM"] + 0.04))
        return cov

    cap_oh = 0.028  # overhang on each side -> p_t + 0.056
    cap_h = 0.065
    par_y = y_base + 0.002 + p_h * 0.5
    cap_y = y_base + 0.002 + p_h + 0.001 + cap_h * 0.5
    h_bands = []
    h_cap_bands = []
    idx = 0
    for e in edge_buckets.values():
        if e["side"] not in ("north", "south"):
            continue
        cov = cut_cov(e["side"], e["coord"], True)
        cz = e["coord"] + p_t / 2 if e["side"] == "north" else e["coord"] - p_t / 2
        for s0, s1 in _merge_spans(e["spans"]):
            for a, b in _subtract_intervals(s0, s1, cov, min_keep=0.06):
                idx += 1
                make_uv_box(f"roof_par_f{floor_index}_{idx}", b - a, p_h, p_t, (a + b) / 2, par_y, cz, mats["parapet"], col, 2.4, parent)
                make_uv_box(f"roof_cap_f{floor_index}_{idx}", b - a + 2 * cap_oh, cap_h, p_t + 2 * cap_oh, (a + b) / 2, cap_y, cz, mats["compound_cap"], col, 1.0, parent, bevel=0.006)
                h_bands.append((a - 0.001, b + 0.001, cz - p_t / 2 - 0.001, cz + p_t / 2 + 0.001))
                h_cap_bands.append((a - cap_oh - 0.001, b + cap_oh + 0.001, cz - p_t / 2 - cap_oh - 0.001, cz + p_t / 2 + cap_oh + 0.001))
                colliders.append({"minX": round(a, 4), "maxX": round(b, 4), "minZ": round(cz - p_t / 2, 4), "maxZ": round(cz + p_t / 2, 4), "minY": round(y_base, 4), "maxY": round(y_base + p_h, 4), "floorIndex": floor_index})

    for e in edge_buckets.values():
        if e["side"] not in ("west", "east"):
            continue
        cx = e["coord"] + p_t / 2 if e["side"] == "west" else e["coord"] - p_t / 2
        cov_wall = list(cut_cov(e["side"], e["coord"], False))
        cov_cap = list(cut_cov(e["side"], e["coord"], False))
        for bx0, bx1, bz0, bz1 in h_bands:
            if cx + p_t / 2 > bx0 and cx - p_t / 2 < bx1:
                cov_wall.append((bz0, bz1))
        for bx0, bx1, bz0, bz1 in h_cap_bands:
            if cx + p_t / 2 + cap_oh > bx0 and cx - p_t / 2 - cap_oh < bx1:
                cov_cap.append((bz0, bz1))
        for s0, s1 in _merge_spans(e["spans"]):
            for a, b in _subtract_intervals(s0, s1, cov_wall, min_keep=0.06):
                idx += 1
                make_uv_box(f"roof_par_f{floor_index}_{idx}", p_t, p_h, b - a, cx, par_y, (a + b) / 2, mats["parapet"], col, 2.4, parent)
                colliders.append({"minX": round(cx - p_t / 2, 4), "maxX": round(cx + p_t / 2, 4), "minZ": round(a, 4), "maxZ": round(b, 4), "minY": round(y_base, 4), "maxY": round(y_base + p_h, 4), "floorIndex": floor_index})
            for a, b in _subtract_intervals(s0, s1, cov_cap, min_keep=0.04):
                idx += 1
                make_uv_box(f"roof_cap_f{floor_index}_{idx}", p_t + 2 * cap_oh, cap_h, b - a, cx, cap_y, (a + b) / 2, mats["compound_cap"], col, 1.0, parent, bevel=0.006)


def _add_rail_bar(name, p0_b, p1_b, radius, mat, col, parent):
    v0 = Vector(p0_b)
    v1 = Vector(p1_b)
    diff = v1 - v0
    length = diff.length
    if length < 0.05:
        return
    mid = (v0 + v1) * 0.5
    obj = make_cylinder(name, radius, length, tuple(mid), mat, col, 10, parent=parent)
    obj.rotation_mode = "QUATERNION"
    obj.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(diff.normalized())


def _build_tower_wall(w, mats, col, colliders, parent):
    """One storey of a closed side of the stair tower: solid wall, tall glass for daylight, way in at the bottom."""
    b = w["bounds"]
    is_h = w["orientation"] == "h"
    length = b["wM"] if is_h else b["dM"]
    thick = b["dM"] if is_h else b["wM"]
    start = b["minXM"] if is_h else b["minZM"]
    line = b["czM"] if is_h else b["cxM"]
    wid = w["id"]
    y0, y1 = float(w["y0M"]), float(w["y1M"])
    door, glass = w.get("door"), w.get("glass")

    def put(tag, u0, u1, v0, v1, t, mat, uv=1.0, bevel=0.0, off=0.0):
        if u1 - u0 < 0.004 or v1 - v0 < 0.004:
            return
        mid, y = start + (u0 + u1) / 2, (v0 + v1) / 2
        if is_h:
            make_uv_box(f"{wid}_{tag}", u1 - u0, v1 - v0, t, mid, y, line + off, mat, col, uv, parent, bevel=bevel)
        else:
            make_uv_box(f"{wid}_{tag}", t, v1 - v0, u1 - u0, line + off, y, mid, mat, col, uv, parent, bevel=bevel)

    holes = sorted([h for h in (door, glass) if h], key=lambda h: h["localStartM"])
    at = 0.0
    for i, h in enumerate(holes):
        u0, u1 = float(h["localStartM"]), float(h["localEndM"])
        put(f"w{i}", at, u0, y0, y1, thick, mats["wall_exterior"], 2.6)
        put(f"b{i}", u0, u1, y0, float(h["y0M"]), thick, mats["wall_exterior"], 2.6)
        put(f"t{i}", u0, u1, float(h["y1M"]), y1, thick, mats["wall_exterior"], 2.6)
        at = u1
    put("wz", at, length, y0, y1, thick, mats["wall_exterior"], 2.6)

    if glass:
        u0, u1, v0, v1 = (float(glass[k]) for k in ("localStartM", "localEndM", "y0M", "y1M"))
        f, d = 0.05, thick + 0.03
        put("fl", u0, u0 + f, v0, v1, d, mats["window_frame"])
        put("fr", u1 - f, u1, v0, v1, d, mats["window_frame"])
        rows = max(2, int(round((v1 - v0) / 1.05)))
        cols = max(1, int(round((u1 - u0) / 0.62)))
        for r in range(rows + 1):
            y = min(max(v0 + (v1 - v0) * r / rows, v0 + f / 2), v1 - f / 2)
            put(f"fh{r}", u0 + f, u1 - f, y - f / 2, y + f / 2, d - 0.012, mats["window_frame"])
        for c in range(1, cols):
            u = u0 + (u1 - u0) * c / cols
            put(f"fv{c}", u - 0.018, u + 0.018, v0 + f, v1 - f, d - 0.024, mats["window_frame"])
        put("glass", u0 + f, u1 - f, v0 + f, v1 - f, 0.012, mats["balcony_glass"])
    if door:
        u0, u1, v1 = float(door["localStartM"]), float(door["localEndM"]), float(door["y1M"])
        put("dl", u0 - 0.07, u0, 0.0, v1 + 0.07, thick + 0.04, mats["stone_clad"], 1.5)
        put("dr", u1, min(length, u1 + 0.07), 0.0, v1 + 0.07, thick + 0.04, mats["stone_clad"], 1.5)
        put("dt", u0, u1, v1, v1 + 0.07, thick + 0.04, mats["stone_clad"], 1.5)

    spans = [(0.0, length)] if not door else [(0.0, float(door["localStartM"])), (float(door["localEndM"]), length)]
    for u0, u1 in spans:
        if u1 - u0 > 0.05:
            lo, hi = start + u0, start + u1
            colliders.append({
                "minX": round(lo if is_h else b["minXM"], 4), "maxX": round(hi if is_h else b["maxXM"], 4),
                "minZ": round(b["minZM"] if is_h else lo, 4), "maxZ": round(b["maxZM"] if is_h else hi, 4),
                "minY": round(y0, 4), "maxY": round(y1, 4), "floorIndex": int(w["floorIndex"]),
            })


def _build_steel_steps(rs, mats, col, parent, colliders, stair_walk_zones):
    """Plain painted steel steps up to the roof: open treads between two side plates, with handrails."""
    b = rs["bounds"]
    direction = rs["direction"]
    is_z = direction in ("north", "south")
    up = 1.0 if direction in ("south", "east") else -1.0
    y0, y1 = float(rs["baseM"]), float(rs["topM"])
    n = int(rs["treads"])
    lo, hi = (b["minZM"], b["maxZM"]) if is_z else (b["minXM"], b["maxXM"])
    first, last = (lo, hi) if up > 0 else (hi, lo)
    line = b["cxM"] if is_z else b["czM"]
    wide = b["wM"] if is_z else b["dM"]
    steel, rail = mats["gate_metal"], mats["railing"]

    def spot(u, v, y):
        return (v, y, u) if is_z else (u, y, v)

    def plate(tag, u0, u1, v0, v1, ya, yb, mat=steel, bevel=0.0):
        x, y, z = spot((u0 + u1) / 2, (v0 + v1) / 2, (ya + yb) / 2)
        su, sv = abs(u1 - u0), abs(v1 - v0)
        make_uv_box(f"roof_steps_{tag}", sv if is_z else su, yb - ya, su if is_z else sv, x, y, z, mat, col, 1.0, parent, bevel=bevel)

    def rod(tag, p, q, r):
        _add_rail_bar(f"roof_steps_{tag}", g2b(*p), g2b(*q), r, rail, col, parent)

    going = (hi - lo) / n
    rise = (y1 - y0) / n
    edges = (line - wide / 2 + 0.02, line + wide / 2 - 0.02)
    for si in range(n):
        u = first + up * (si + 0.5) * going
        top = y0 + (si + 1) * rise
        plate(f"tr{si}", u - 0.12, u + 0.12, line - wide / 2 + 0.03, line + wide / 2 - 0.03, top - 0.028, top, steel, 0.004)
    for k, v in enumerate(edges):
        make_inclined_slab(f"roof_steps_side{k}", spot(first, v, y0 + 0.02), spot(last, v, y1 - 0.06), 0.022, 0.17, is_z, steel, col, 1.0, parent)
        for h, r, tag in ((0.92, 0.019, "hr"), (0.48, 0.010, "mr")):
            rod(f"{tag}{k}", spot(first, v, y0 + rise + h), spot(last, v, y1 + h), r)
        for p_i in range(4):
            t = p_i / 3.0
            u, y = first + (last - first) * t, y0 + rise + (y1 - y0 - rise) * t
            rod(f"ps{k}{p_i}", spot(u, v, y - 0.05), spot(u, v, y + 0.92), 0.014)
    zone = {"minX": round(b["minXM"], 4), "maxX": round(b["maxXM"], 4), "minZ": round(b["minZM"], 4), "maxZ": round(b["maxZM"], 4)}
    stair_walk_zones.append({**zone, "yStart": round(y0, 4), "yEnd": round(y1, 4), "direction": direction})

    pf = rs.get("platform")
    if pf:
        p0, p1 = (pf["minZM"], pf["maxZM"]) if is_z else (pf["minXM"], pf["maxXM"])
        v0, v1 = (pf["minXM"], pf["maxXM"]) if is_z else (pf["minZM"], pf["maxZM"])
        plate("deck", p0, p1, v0 + 0.004, v1, y1 - 0.045, y1 - 0.002, steel, 0.004)
        # The roof lies on the side of the platform that the steps stand away from.
        roof_v = v0 if rs.get("roofSide") in ("north", "west") else v1
        far_v = v1 if roof_v == v0 else v0
        end_u = p1 if up > 0 else p0
        inset = 0.03 if far_v > roof_v else -0.03
        for k, u in enumerate((p0 + 0.04, p1 - 0.04)):
            rod(f"leg{k}", spot(u, far_v - inset, y0), spot(u, far_v - inset, y1 + 0.92), 0.022)
        rod("leg2", spot(end_u - up * 0.04, roof_v + inset * 2, y1 - 0.05), spot(end_u - up * 0.04, roof_v + inset * 2, y1 + 0.92), 0.016)
        for h, r, tag in ((0.92, 0.019, "ph"), (0.48, 0.010, "pm")):
            rod(f"{tag}a", spot(p0 + 0.04, far_v - inset, y1 + h), spot(p1 - 0.04, far_v - inset, y1 + h), r)
            rod(f"{tag}b", spot(end_u - up * 0.04, far_v - inset, y1 + h), spot(end_u - up * 0.04, roof_v + inset * 2, y1 + h), r)
        zone = {"minX": round(pf["minXM"], 4), "maxX": round(pf["maxXM"], 4), "minZ": round(pf["minZM"], 4), "maxZ": round(pf["maxZM"], 4)}
        stair_walk_zones.append({**zone, "yStart": round(y1, 4), "yEnd": round(y1, 4), "direction": "flat"})


def _build_external_staircase(es, floor_to_floor_m, mats, col, colliders, stair_walk_zones):
    if not es:
        return
    stair_root = make_empty_group("external_staircase", (0, 0, 0), col)
    ob = es["outerBounds"]
    wt = max(0.18, float(es.get("wallThicknessM") or 0.18))
    n_floors = max(1, int(es.get("floorCount") or 1))
    tiers = max(1, int(es.get("flightTiers") or 1))  # the top floor has no flight above it
    base_y = float(es["baseElevM"])
    tower = es.get("towerWalls") or []

    for ti in range(max(tiers, n_floors)):
        tg = make_empty_group(f"ext_stair_tier_{ti}", (0, 0, 0), col, stair_root)
        y0 = base_y + ti * floor_to_floor_m
        y_mid = y0 + floor_to_floor_m * 0.5
        y_top = y0 + floor_to_floor_m

        walls = [w for w in tower if int(w["floorIndex"]) == ti]
        for w in walls:
            _build_tower_wall(w, mats, col, colliders, tg)
        # Concrete columns in the corners that no wall stands in, up to the underside of the roof.
        c_bot = 0.222 if ti == 0 else y0
        c_top = y_top - (0.1524 if ti == n_floors - 1 else 0.0)
        for cx_m, cz_m, tag in [
            (ob["minXM"] + wt / 2, ob["minZM"] + wt / 2, "nw"),
            (ob["maxXM"] - wt / 2, ob["minZM"] + wt / 2, "ne"),
            (ob["minXM"] + wt / 2, ob["maxZM"] - wt / 2, "sw"),
            (ob["maxXM"] - wt / 2, ob["maxZM"] - wt / 2, "se"),
        ]:
            if any(w["bounds"]["minXM"] - 0.03 < cx_m < w["bounds"]["maxXM"] + 0.03 and w["bounds"]["minZM"] - 0.03 < cz_m < w["bounds"]["maxZM"] + 0.03 for w in walls):
                continue
            if ti == 0:
                make_uv_box(f"stair_pad_{tag}", wt + 0.07, 0.22, wt + 0.07, cx_m, 0.11, cz_m, mats["plinth"], col, 1.0, tg)
            make_uv_box(f"stair_col_{ti}_{tag}", wt, c_top - c_bot, wt, cx_m, (c_bot + c_top) * 0.5, cz_m, mats["wall_exterior"], col, 1.8, tg)

        flights = es.get("flights", []) if ti == 0 else (es.get("upperFlights") or es.get("flights", []))
        landings = es.get("landings", []) if ti == 0 else (es.get("upperLandings") or es.get("landings", []))
        ul = es.get("upperLandingBounds")
        if ti >= tiers:
            # Railing where the steps would go on up: here the well is open to the floor below.
            f0 = flights[0] if flights else None
            if ti == tiers and ul and f0:
                fb, d = f0["bounds"], f0["direction"]
                if d in ("north", "south"):
                    edge = fb["minZM"] if d == "south" else fb["maxZM"]
                    near = min(abs(edge - ul["minZM"]), abs(edge - ul["maxZM"])) < 0.12
                    p, q = (fb["minXM"] + 0.03, y0, edge), (fb["maxXM"] - 0.03, y0, edge)
                else:
                    edge = fb["minXM"] if d == "east" else fb["maxXM"]
                    near = min(abs(edge - ul["minXM"]), abs(edge - ul["maxXM"])) < 0.12
                    p, q = (edge, y0, fb["minZM"] + 0.03), (edge, y0, fb["maxZM"] - 0.03)
                if near and not es.get("stepsInWell"):
                    for h_off, rad, tag in ((0.92, 0.023, "h"), (0.50, 0.012, "m"), (0.17, 0.012, "b")):
                        _add_rail_bar(f"well_{tag}", g2b(p[0], y0 + h_off, p[2]), g2b(q[0], y0 + h_off, q[2]), rad, mats["railing"], col, tg)
                    for p_i in range(5):
                        t = p_i / 4.0
                        make_cylinder(f"well_p{p_i}", 0.016, 0.94, g2b(p[0] + (q[0] - p[0]) * t, y0 + 0.45, p[2] + (q[2] - p[2]) * t), mats["railing"], col, 8, parent=tg)
                    colliders.append({
                        "minX": round(min(p[0], q[0]) - 0.03, 4), "maxX": round(max(p[0], q[0]) + 0.03, 4),
                        "minZ": round(min(p[2], q[2]) - 0.03, 4), "maxZ": round(max(p[2], q[2]) + 0.03, 4),
                        "minY": round(y0 + 0.1, 4), "maxY": round(y0 + 0.95, 4), "floorIndex": ti,
                    })
            continue

        for fi, fl in enumerate(flights):
            fb = fl["bounds"]
            direction = fl["direction"]
            steps = max(5, int(fl.get("treads") or 8))
            f_start_y = y0 if fi == 0 else y_mid
            f_end_y = f_start_y + floor_to_floor_m * 0.5
            rise = (floor_to_floor_m * 0.5) / steps
            is_z = direction in ("north", "south")
            span = fb["dM"] if is_z else fb["wM"]
            tread_d = span / steps

            # Solid inclined RCC waist slab / soffit stringer supporting every step cleanly
            if direction == "south":
                p0_w = (fb["cxM"], f_start_y - 0.036, fb["minZM"])
                p1_w = (fb["cxM"], f_end_y - 0.036, fb["maxZM"])
                w_slab = fb["wM"] - 0.03
            elif direction == "north":
                p0_w = (fb["cxM"], f_start_y - 0.036, fb["maxZM"])
                p1_w = (fb["cxM"], f_end_y - 0.036, fb["minZM"])
                w_slab = fb["wM"] - 0.03
            elif direction == "east":
                p0_w = (fb["minXM"], f_start_y - 0.036, fb["czM"])
                p1_w = (fb["maxXM"], f_end_y - 0.036, fb["czM"])
                w_slab = fb["dM"] - 0.03
            else:
                p0_w = (fb["maxXM"], f_start_y - 0.036, fb["czM"])
                p1_w = (fb["minXM"], f_end_y - 0.036, fb["czM"])
                w_slab = fb["dM"] - 0.03
            make_inclined_slab(f"st_waist_{ti}_{fi}", p0_w, p1_w, w_slab, 0.16, is_z, mats["wall_exterior"], col, 1.5, tg)

            for si in range(steps):
                s_top = f_start_y + (si + 1) * rise
                r_bot = f_start_y + si * rise - 0.045
                r_top = s_top - 0.032
                h_riser = max(0.03, r_top - r_bot)
                y_r = (r_bot + r_top) * 0.5
                if direction == "south":
                    cz_s = fb["minZM"] + (si + 0.5) * tread_d
                    make_uv_box(f"st_{ti}_{fi}_{si}", fb["wM"], h_riser, tread_d - 0.002, fb["cxM"], y_r, cz_s, mats["stair_riser"], col, 1.0, tg)
                    make_uv_box(f"strd_{ti}_{fi}_{si}", fb["wM"] + 0.006, 0.030, tread_d + 0.018, fb["cxM"], s_top - 0.015, cz_s - 0.009, mats["stair_tread"], col, 1.0, tg, bevel=0.004)
                elif direction == "north":
                    cz_s = fb["maxZM"] - (si + 0.5) * tread_d
                    make_uv_box(f"st_{ti}_{fi}_{si}", fb["wM"], h_riser, tread_d - 0.002, fb["cxM"], y_r, cz_s, mats["stair_riser"], col, 1.0, tg)
                    make_uv_box(f"strd_{ti}_{fi}_{si}", fb["wM"] + 0.006, 0.030, tread_d + 0.018, fb["cxM"], s_top - 0.015, cz_s + 0.009, mats["stair_tread"], col, 1.0, tg, bevel=0.004)
                elif direction == "east":
                    cx_s = fb["minXM"] + (si + 0.5) * tread_d
                    make_uv_box(f"st_{ti}_{fi}_{si}", tread_d - 0.002, h_riser, fb["dM"], cx_s, y_r, fb["czM"], mats["stair_riser"], col, 1.0, tg)
                    make_uv_box(f"strd_{ti}_{fi}_{si}", tread_d + 0.018, 0.030, fb["dM"] + 0.006, cx_s - 0.009, s_top - 0.015, fb["czM"], mats["stair_tread"], col, 1.0, tg, bevel=0.004)
                else:
                    cx_s = fb["maxXM"] - (si + 0.5) * tread_d
                    make_uv_box(f"st_{ti}_{fi}_{si}", tread_d - 0.002, h_riser, fb["dM"], cx_s, y_r, fb["czM"], mats["stair_riser"], col, 1.0, tg)
                    make_uv_box(f"strd_{ti}_{fi}_{si}", tread_d + 0.018, 0.030, fb["dM"] + 0.006, cx_s + 0.009, s_top - 0.015, fb["czM"], mats["stair_tread"], col, 1.0, tg, bevel=0.004)

            # Brushed steel balustrade (top handrail + mid-rail + bottom shoe rail + evenly spaced stanchions)
            rail_h = 0.92
            n_posts = max(4, min(7, int(round(span / 0.58)) + 1))
            if is_z:
                rx = fb["maxXM"] - 0.05 if fi == 0 else fb["minXM"] + 0.05
                start_z = fb["minZM"] if direction == "south" else fb["maxZM"]
                end_z = fb["maxZM"] if direction == "south" else fb["minZM"]
                for p_i in range(n_posts):
                    t = p_i / max(1, n_posts - 1)
                    pz = start_z + (end_z - start_z) * t
                    py_base = f_start_y + (f_end_y - f_start_y) * t - 0.04
                    post_h = rail_h + 0.04
                    make_cylinder(f"bal_{ti}_{fi}_{p_i}", 0.016, post_h, g2b(rx, py_base + post_h * 0.5, pz), mats["railing"], col, 8, parent=tg)
                for h_off, rad, tag in ((rail_h, 0.023, "hr"), (rail_h * 0.54, 0.012, "mr"), (rail_h * 0.18, 0.012, "br")):
                    _add_rail_bar(f"{tag}_{ti}_{fi}", g2b(rx, f_start_y + h_off, start_z), g2b(rx, f_end_y + h_off, end_z), rad, mats["railing"], col, tg)
            else:
                rz = fb["maxZM"] - 0.05 if fi == 0 else fb["minZM"] + 0.05
                start_x = fb["minXM"] if direction == "east" else fb["maxXM"]
                end_x = fb["maxXM"] if direction == "east" else fb["minXM"]
                for p_i in range(n_posts):
                    t = p_i / max(1, n_posts - 1)
                    px = start_x + (end_x - start_x) * t
                    py_base = f_start_y + (f_end_y - f_start_y) * t - 0.04
                    post_h = rail_h + 0.04
                    make_cylinder(f"bal_{ti}_{fi}_{p_i}", 0.016, post_h, g2b(px, py_base + post_h * 0.5, rz), mats["railing"], col, 8, parent=tg)
                for h_off, rad, tag in ((rail_h, 0.023, "hr"), (rail_h * 0.54, 0.012, "mr"), (rail_h * 0.18, 0.012, "br")):
                    _add_rail_bar(f"{tag}_{ti}_{fi}", g2b(start_x, f_start_y + h_off, rz), g2b(end_x, f_end_y + h_off, rz), rad, mats["railing"], col, tg)

            stair_walk_zones.append({
                "minX": round(fb["minXM"], 4), "maxX": round(fb["maxXM"], 4),
                "minZ": round(fb["minZM"], 4), "maxZ": round(fb["maxZM"], 4),
                "yStart": round(f_start_y, 4), "yEnd": round(f_end_y, 4),
                "direction": direction,
            })

        # Intermediate landing slab with clean fascia trim
        for li, ld in enumerate(landings):
            make_uv_box(f"st_land_{ti}_{li}", ld["wM"], 0.18, ld["dM"], ld["cxM"], y_mid - 0.092, ld["czM"], mats["wall_exterior"], col, 1.4, tg)
            make_uv_box(f"st_land_cap_{ti}_{li}", ld["wM"] + 0.02, 0.028, ld["dM"] + 0.02, ld["cxM"], y_mid - 0.014, ld["czM"], mats["stair_tread"], col, 1.0, tg, bevel=0.004)
            stair_walk_zones.append({
                "minX": round(ld["minXM"], 4), "maxX": round(ld["maxXM"], 4),
                "minZ": round(ld["minZM"], 4), "maxZ": round(ld["maxZM"], 4),
                "yStart": round(y_mid, 4), "yEnd": round(y_mid, 4),
                "direction": "flat",
            })

        # Upper arrival landing slab
        if ul:
            make_uv_box(f"st_ul_{ti}", ul["wM"], 0.18, ul["dM"], ul["cxM"], y_top - 0.092, ul["czM"], mats["wall_exterior"], col, 1.4, tg)
            make_uv_box(f"st_ul_cap_{ti}", ul["wM"] + 0.02, 0.028, ul["dM"] + 0.02, ul["cxM"], y_top - 0.014, ul["czM"], mats["stair_tread"], col, 1.0, tg, bevel=0.004)
            stair_walk_zones.append({
                "minX": round(ul["minXM"], 4), "maxX": round(ul["maxXM"], 4),
                "minZ": round(ul["minZM"], 4), "maxZ": round(ul["maxZM"], 4),
                "yStart": round(y_top, 4), "yEnd": round(y_top, 4),
                "direction": "flat",
            })


def _build_floor_tiles(floor_data, y_top, mats, col, parent):
    tile_t = 0.024
    tile_cy = y_top + 0.001 + tile_t * 0.5  # top strictly at y_top + 0.025!
    candidates = []
    for p in floor_data.get("parts", []):
        b = p["bounds"]
        candidates.append({
            "minXM": b["minXM"], "maxXM": b["maxXM"],
            "minZM": b["minZM"], "maxZM": b["maxZM"],
            "type": p["type"], "mg": p.get("mergeGroup"),
        })
    for tb in floor_data.get("terraceBridges", []):
        b = tb["bounds"]
        candidates.append({
            "minXM": b["minXM"], "maxXM": b["maxXM"],
            "minZM": b["minZM"], "maxZM": b["maxZM"],
            "type": "open_terrace", "mg": None,
        })
    for b in floor_data.get("passageDecks") or []:
        candidates.append({"minXM": b["minXM"], "maxXM": b["maxXM"], "minZM": b["minZM"], "maxZM": b["maxZM"], "type": "open_terrace", "mg": None})
    open_plan = {"living", "dining", "family_lounge", "passage"}

    seam_fills = []
    for i in range(len(candidates)):
        for j in range(i + 1, len(candidates)):
            a, b = candidates[i], candidates[j]
            same_open = a["type"] in open_plan and b["type"] in open_plan
            # Kitchens open onto these areas too; a kept wall simply hides the strip under it.
            same_open = same_open or (a["type"] == "kitchen" and b["type"] in open_plan) or (b["type"] == "kitchen" and a["type"] in open_plan)
            same = same_open or (a["type"] == "open_terrace" and b["type"] == "open_terrace") or (a["mg"] and b["mg"] and a["mg"] == b["mg"])
            if not same:
                continue
            fill_tp = "living" if same_open else a["type"]
            ovz = min(a["maxZM"], b["maxZM"]) - max(a["minZM"], b["minZM"])
            ovx = min(a["maxXM"], b["maxXM"]) - max(a["minXM"], b["minXM"])
            gx = max(a["minXM"] - b["maxXM"], b["minXM"] - a["maxXM"], 0)
            gz = max(a["minZM"] - b["maxZM"], b["minZM"] - a["maxZM"], 0)
            if ovz > 0.02 and 0.002 < gx <= 0.25:
                seam_fills.append({"minXM": min(a["maxXM"], b["maxXM"]), "maxXM": max(a["minXM"], b["minXM"]), "minZM": max(a["minZM"], b["minZM"]), "maxZM": min(a["maxZM"], b["maxZM"]), "type": fill_tp})
            elif ovx > 0.02 and 0.002 < gz <= 0.25:
                seam_fills.append({"minXM": max(a["minXM"], b["minXM"]), "maxXM": min(a["maxXM"], b["maxXM"]), "minZM": min(a["maxZM"], b["maxZM"]), "maxZM": max(a["minZM"], b["minZM"]), "type": fill_tp})

    # Fill threshold strips cleanly across internal open_arch & door openings so floor tiles never show a concrete slot!
    for w in floor_data.get("walls", []):
        if w.get("kind") != "internal":
            continue
        wb = w["bounds"]
        for op in (w.get("openings") or []):
            if op.get("kind") not in ("open_arch", "door"):
                continue
            if w["orientation"] == "h":
                op_minx = float(op["cxM"]) - float(op["widthM"]) * 0.5
                op_maxx = float(op["cxM"]) + float(op["widthM"]) * 0.5
                # Prefer living/dining marble or adjacent room type
                tp = "living"
                for rid in (w.get("roomIds") or []):
                    cand = next((p["type"] for p in floor_data.get("parts", []) if p["id"] == rid), None)
                    if cand and cand != "open_terrace":
                        tp = cand
                        if cand in ("living", "family_lounge", "drawing"):
                            break
                seam_fills.append({"minXM": op_minx, "maxXM": op_maxx, "minZM": wb["minZM"] - 0.002, "maxZM": wb["maxZM"] + 0.002, "type": tp})
            else:
                op_minz = float(op["czM"]) - float(op["widthM"]) * 0.5
                op_maxz = float(op["czM"]) + float(op["widthM"]) * 0.5
                tp = "living"
                for rid in (w.get("roomIds") or []):
                    cand = next((p["type"] for p in floor_data.get("parts", []) if p["id"] == rid), None)
                    if cand and cand != "open_terrace":
                        tp = cand
                        if cand in ("living", "family_lounge", "drawing"):
                            break
                seam_fills.append({"minXM": wb["minXM"] - 0.002, "maxXM": wb["maxXM"] + 0.002, "minZM": op_minz, "maxZM": op_maxz, "type": tp})

    all_tiles = []
    for t in candidates + seam_fills:
        eff_tp = "living" if t["type"] in open_plan else t["type"]
        all_tiles.append({**t, "type": eff_tp})
    if not all_tiles:
        return
    xs = _unique_coords([v for t in all_tiles for v in (t["minXM"], t["maxXM"])])
    zs = _unique_coords([v for t in all_tiles for v in (t["minZM"], t["maxZM"])])
    nx, nz = len(xs) - 1, len(zs) - 1
    if nx <= 0 or nz <= 0:
        return
    grid = [
        [next((t["type"] for t in all_tiles if t["minXM"] <= (xs[ix] + xs[ix + 1]) / 2 <= t["maxXM"] and t["minZM"] <= (zs[iz] + zs[iz + 1]) / 2 <= t["maxZM"]), None) for ix in range(nx)]
        for iz in range(nz)
    ]
    # Wall-thickness squares where open-plan areas meet belong to no room: extend the
    # neighbouring floor into them so no bare slab shows.
    for iz in range(nz):
        for ix in range(nx):
            if grid[iz][ix] or xs[ix + 1] - xs[ix] > 0.25 or zs[iz + 1] - zs[iz] > 0.25:
                continue
            near = [grid[j][i] for j, i in ((iz, ix - 1), (iz, ix + 1), (iz - 1, ix), (iz + 1, ix))
                    if 0 <= j < nz and 0 <= i < nx and grid[j][i] and grid[j][i] != "open_terrace"]
            if len(near) >= 2:
                grid[iz][ix] = "living" if "living" in near else near[0]
    used = [[False] * nx for _ in range(nz)]
    fi = floor_data["floorIndex"]
    idx = 0
    for iz in range(nz):
        for ix in range(nx):
            tp = grid[iz][ix]
            if not tp or used[iz][ix]:
                continue
            xe = ix + 1
            while xe < nx and grid[iz][xe] == tp and not used[iz][xe]:
                xe += 1
            ze = iz + 1
            while ze < nz and all(grid[ze][k] == tp and not used[ze][k] for k in range(ix, xe)):
                ze += 1
            for r in range(iz, ze):
                for c in range(ix, xe):
                    used[r][c] = True
            idx += 1
            make_uv_box(
                f"tile_f{fi}_{idx}_{tp}",
                xs[xe] - xs[ix], tile_t, zs[ze] - zs[iz],
                (xs[ix] + xs[xe]) / 2, tile_cy, (zs[iz] + zs[ze]) / 2,
                floor_mat_for_room(tp, mats), col, tile_span_for_room(tp), parent,
            )


def _build_slatted_gate(side, idx, is_h, c0, c1, gh, fixed, mats, site_col, comp_root):
    """Modern slatted steel residential gate with frame stiles, rails, and crisp vertical bars."""
    span = (c1 - c0) * 0.94
    mid = (c0 + c1) * 0.5
    bot_y = 0.08
    top_y = bot_y + gh
    mid_y = (bot_y + top_y) * 0.5
    frame_t = 0.048
    bar_w = 0.024
    n_bars = max(5, min(14, int(round(span / 0.16))))
    if is_h:
        make_uv_box(f"gate_fT_{side}_{idx}", span, frame_t, 0.046, mid, top_y - frame_t * 0.5, fixed, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fB_{side}_{idx}", span, frame_t, 0.046, mid, bot_y + frame_t * 0.5, fixed, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fL_{side}_{idx}", frame_t, gh - 2 * frame_t - 0.002, 0.046, mid - span * 0.5 + frame_t * 0.5, mid_y, fixed, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fR_{side}_{idx}", frame_t, gh - 2 * frame_t - 0.002, 0.046, mid + span * 0.5 - frame_t * 0.5, mid_y, fixed, mats["gate_metal"], site_col, 1.0, comp_root)
        inner_s = span - 2 * frame_t
        for bi in range(1, n_bars):
            bx = (mid - inner_s * 0.5) + inner_s * (bi / n_bars)
            make_uv_box(f"gate_b_{side}_{idx}_{bi}", bar_w, gh - 2 * frame_t - 0.002, 0.026, bx, mid_y, fixed, mats["gate_metal"], site_col, 1.0, comp_root)
    else:
        make_uv_box(f"gate_fT_{side}_{idx}", 0.046, frame_t, span, fixed, top_y - frame_t * 0.5, mid, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fB_{side}_{idx}", 0.046, frame_t, span, fixed, bot_y + frame_t * 0.5, mid, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fL_{side}_{idx}", 0.046, gh - 2 * frame_t - 0.002, frame_t, fixed, mid_y, mid - span * 0.5 + frame_t * 0.5, mats["gate_metal"], site_col, 1.0, comp_root)
        make_uv_box(f"gate_fR_{side}_{idx}", 0.046, gh - 2 * frame_t - 0.002, frame_t, fixed, mid_y, mid + span * 0.5 - frame_t * 0.5, mats["gate_metal"], site_col, 1.0, comp_root)
        inner_s = span - 2 * frame_t
        for bi in range(1, n_bars):
            bz = (mid - inner_s * 0.5) + inner_s * (bi / n_bars)
            make_uv_box(f"gate_b_{side}_{idx}_{bi}", 0.026, gh - 2 * frame_t - 0.002, bar_w, fixed, mid_y, bz, mats["gate_metal"], site_col, 1.0, comp_root)


def _setup_sky_and_lighting(facing, env, pb, light_col):
    """Build rich daylight vertical sky gradient + balanced front-3/4 architectural sunlight."""
    world = bpy.context.scene.world
    if world is None:
        world = bpy.data.worlds.new("SkyWorld")
        bpy.context.scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    out.location = (760, 0)
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.location = (560, 0)
    lp = nt.nodes.new("ShaderNodeLightPath")
    lp.location = (260, 260)

    # Vivid blue sky gradient strictly for camera rays so interiors/floors/shadows never tint blue!
    bg_cam = nt.nodes.new("ShaderNodeBackground")
    bg_cam.location = (310, 60)
    bg_cam.inputs["Strength"].default_value = 0.96

    # Balanced warm-neutral daylight bounce for diffuse/glossy/shadow irradiance
    bg_light = nt.nodes.new("ShaderNodeBackground")
    bg_light.location = (310, -140)
    bg_light.inputs["Color"].default_value = (0.94, 0.93, 0.90, 1.0)
    bg_light.inputs["Strength"].default_value = 0.46

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-520, 60)
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep.location = (-320, 60)
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.location = (-140, 60)
    mr.clamp = True
    mr.inputs["From Min"].default_value = -0.02
    mr.inputs["From Max"].default_value = 0.36
    mr.inputs["To Min"].default_value = 0.0
    mr.inputs["To Max"].default_value = 1.0

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.location = (70, 60)
    elems = ramp.color_ramp.elements
    elems[0].position = 0.0
    elems[0].color = (0.86, 0.87, 0.85, 1.0)  # warm sunlit horizon mist
    elems[1].position = 1.0
    elems[1].color = (0.14, 0.40, 0.80, 1.0)  # rich zenith daylight blue
    e1 = elems.new(0.18)
    e1.color = (0.68, 0.82, 0.96, 1.0)        # crisp pale sky horizon
    e2 = elems.new(0.52)
    e2.color = (0.28, 0.56, 0.88, 1.0)        # vivid clear sky mid-blue

    nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg_cam.inputs["Color"])
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
    nt.links.new(bg_light.outputs["Background"], mix.inputs[1])
    nt.links.new(bg_cam.outputs["Background"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])

    # Cross-lighting sun directed onto front facade & right elevation for sculptural shadows
    front_v = {"north": (0, -1), "south": (0, 1), "east": (1, 0), "west": (-1, 0)}.get(facing, (0, 1))
    right_v = (-front_v[1], front_v[0])
    sun_dir_g = Vector((
        front_v[0] * 0.62 + right_v[0] * 0.72,
        0.74,  # ~36° solar elevation -> rich architectural relief, never flat top-down
        front_v[1] * 0.62 + right_v[1] * 0.72,
    )).normalized()
    sun_pos_g = Vector((pb["cxM"], env["totalHeightM"] * 0.4, pb["czM"])) + sun_dir_g * 40.0
    sun_target_b = Vector(g2b(pb["cxM"], env["totalHeightM"] * 0.35, pb["czM"]))

    sun_data = bpy.data.lights.new("Sun_Key", type="SUN")
    sun_data.energy = 4.35
    sun_data.angle = math.radians(1.9)
    sun_data.color = (1.0, 0.93, 0.82)
    sun_obj = bpy.data.objects.new("Sun_Key", sun_data)
    sun_obj.location = g2b(sun_pos_g.x, sun_pos_g.y, sun_pos_g.z)
    sun_obj.rotation_euler = (sun_target_b - sun_obj.location).to_track_quat("-Z", "Y").to_euler()
    link_obj(sun_obj, light_col)


def _compute_hero_camera_pose(pb, env, es, pk, facing, lens_mm=34.0, aspect=1.6):
    """Compute a low-drone 3/4 exterior architectural angle framing 100% of plot, house, car, staircase & roof."""
    ob = env["outerBounds"]
    min_x = min(pb["minXM"], ob["minXM"])
    max_x = max(pb["maxXM"], ob["maxXM"])
    min_z = min(pb["minZM"], ob["minZM"])
    max_z = max(pb["maxZM"], ob["maxZM"])
    if env.get("frontWingOuterBounds"):
        fw = env["frontWingOuterBounds"]
        min_x, max_x = min(min_x, fw["minXM"]), max(max_x, fw["maxXM"])
        min_z, max_z = min(min_z, fw["minZM"]), max(max_z, fw["maxZM"])
    if es and es.get("outerBounds"):
        sb = es["outerBounds"]
        min_x, max_x = min(min_x, sb["minXM"]), max(max_x, sb["maxXM"])
        min_z, max_z = min(min_z, sb["minZM"]), max(max_z, sb["maxZM"])
    total_h = float(env["totalHeightM"])
    if es and es.get("tiers"):
        total_h = max(total_h, float(es.get("tiers", 1)) * 3.2 + 2.75)

    cx = (min_x + max_x) * 0.5
    cz = (min_z + max_z) * 0.5
    target_g = Vector((cx, total_h * 0.46, cz))

    front_v = {"north": (0, -1), "south": (0, 1), "east": (1, 0), "west": (-1, 0)}.get(facing, (0, 1))
    right_v = (-front_v[1], front_v[0])
    # Favor the side containing parking bay / portico so car, columns & main entrance read prominently
    side_sign = 1.0
    if pk and pk.get("bayBounds"):
        bb = pk["bayBounds"]
        bay_dot = (bb["cxM"] - cx) * right_v[0] + (bb["czM"] - cz) * right_v[1]
        if bay_dot < -0.5:
            side_sign = -1.0

    # Attractive lower 3/4 exterior angle (~13° elevation, horizon & daylight sky visible!)
    elev_rad = math.radians(13.0)
    horiz_dir = Vector((
        front_v[0] * 1.0 + right_v[0] * side_sign * 0.72,
        0.0,
        front_v[1] * 1.0 + right_v[1] * side_sign * 0.72,
    )).normalized()
    view_dir_g = Vector((
        horiz_dir.x * math.cos(elev_rad),
        math.sin(elev_rad),
        horiz_dir.z * math.cos(elev_rad),
    )).normalized()

    # Exact bounding-box projection fit so zero cropping occurs on any plot or floor count
    sensor_w = 36.0
    tan_hfov = (sensor_w * 0.5) / lens_mm
    tan_vfov = tan_hfov / aspect
    world_up_g = Vector((0.0, 1.0, 0.0))
    cam_fwd_g = -view_dir_g
    cam_right_g = cam_fwd_g.cross(world_up_g).normalized()
    cam_up_g = cam_right_g.cross(cam_fwd_g).normalized()

    corners = [
        Vector((x, y, z)) - target_g
        for x in (min_x - 0.5, max_x + 0.5)
        for y in (-0.1, total_h + 0.35)
        for z in (min_z - 0.5, max_z + 0.5)
    ]
    pad = 1.13
    dist = 14.0
    for c in corners:
        rx = abs(c.dot(cam_right_g)) * pad
        ry = abs(c.dot(cam_up_g)) * pad
        rz = c.dot(view_dir_g)
        dist = max(dist, rz + rx / tan_hfov, rz + ry / tan_vfov)

    cam_g = target_g + view_dir_g * dist
    return cam_g, target_g


def _build_column_and_cap(prefix, cx, cz, base_y, top_y, mats, col, parent, col_w=0.2286):
    """Architectural RCC column (plinth pad + shaft + capital) spanning cleanly [base_y, top_y]."""
    total_h = top_y - base_y
    if total_h < 0.6:
        return
    pad_h = min(0.18, total_h * 0.12)
    cap_h = min(0.12, total_h * 0.10)
    pcap_h = 0.028
    shaft_bot = base_y + pad_h + pcap_h + 0.002
    shaft_top = top_y - cap_h - 0.002
    if shaft_top - shaft_bot < 0.25:
        make_uv_box(f"{prefix}_sh", col_w, total_h - 0.002, col_w, cx, base_y + total_h * 0.5, cz, mats["wall_exterior"], col, 1.8, parent)
        return
    make_uv_box(f"{prefix}_pad", col_w + 0.07, pad_h, col_w + 0.07, cx, base_y + pad_h * 0.5, cz, mats["plinth"], col, 1.2, parent)
    make_uv_box(f"{prefix}_pcap", col_w + 0.10, pcap_h, col_w + 0.10, cx, base_y + pad_h + pcap_h * 0.5 + 0.001, cz, mats["skirting"], col, 1.0, parent, bevel=0.004)
    make_uv_box(f"{prefix}_sh", col_w, shaft_top - shaft_bot, col_w, cx, (shaft_bot + shaft_top) * 0.5, cz, mats["wall_exterior"], col, 1.8, parent)
    make_uv_box(f"{prefix}_cap", col_w + 0.06, cap_h, col_w + 0.06, cx, shaft_top + 0.002 + cap_h * 0.5, cz, mats["wall_trim"], col, 1.0, parent, bevel=0.005)


def _front_slab_plates(env, level):
    """Front terrace slab at floor `level` (0 = plinth has none; upper ones reach the compound wall side)."""
    fcs = env.get("frontCeilingSlab") or {}
    if level < 1:
        return []
    return fcs.get("upperOuterBoundsList") or fcs.get("outerBoundsList") or []


def _add_upper_slab_supports(fl, prev_fl, slab_in, slab_bot, pb, env, mats, fl_col, parent, colliders, resting=(), vehicles=()):
    """Emit structural perimeter drop-beams & columns under any upper slab overhang >= 0.90m past `prev_fl`'s enclosed footprint."""
    fi = fl["floorIndex"]
    prev_fi = prev_fl["floorIndex"]
    prev_y = float(prev_fl["baseElevM"])

    curr_rects = disjoint_union_rects(slab_in)
    if not curr_rects:
        return
    sup_in = [_clamp_plate(p["bounds"], 0.25, pb) for p in prev_fl.get("parts", []) if p["type"] != "open_terrace"]
    # The front slab stands on the porch columns, which repeat on every floor.
    sup_in.extend(_front_slab_plates(env, fi))
    sup_in.extend(resting)
    sup_rects = disjoint_union_rects(sup_in)

    xs = _unique_coords([v for p in curr_rects + sup_rects for v in (p["minXM"], p["maxXM"])])
    zs = _unique_coords([v for p in curr_rects + sup_rects for v in (p["minZM"], p["maxZM"])])
    nx, nz = len(xs) - 1, len(zs) - 1
    if nx <= 0 or nz <= 0:
        return

    def _in_any(rects, x, z):
        return any(r["minXM"] <= x <= r["maxXM"] and r["minZM"] <= z <= r["maxZM"] for r in rects)

    is_curr = [[_in_any(curr_rects, (xs[ix] + xs[ix + 1]) * 0.5, (zs[iz] + zs[iz + 1]) * 0.5) for ix in range(nx)] for iz in range(nz)]
    is_sup = [[_in_any(sup_rects, (xs[ix] + xs[ix + 1]) * 0.5, (zs[iz] + zs[iz + 1]) * 0.5) for ix in range(nx)] for iz in range(nz)]
    is_unsup = [[is_curr[iz][ix] and not is_sup[iz][ix] for ix in range(nx)] for iz in range(nz)]

    # Connected components of unsupported cells; only add structural supports when overhang depth >= 0.90m
    comp_id = [[-1] * nx for _ in range(nz)]
    keep_comp = set()
    cid = 0
    for iz in range(nz):
        for ix in range(nx):
            if not is_unsup[iz][ix] or comp_id[iz][ix] >= 0:
                continue
            stack = [(ix, iz)]
            comp_id[iz][ix] = cid
            cells = []
            while stack:
                cx_i, cz_i = stack.pop()
                cells.append((cx_i, cz_i))
                for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx_i, nz_i = cx_i + dx, cz_i + dz
                    if 0 <= nx_i < nx and 0 <= nz_i < nz and is_unsup[nz_i][nx_i] and comp_id[nz_i][nx_i] < 0:
                        comp_id[nz_i][nx_i] = cid
                        stack.append((nx_i, nz_i))
            # Measure max distance from any supported edge along X/Z
            min_x = min(xs[a] for a, _ in cells)
            max_x = max(xs[a + 1] for a, _ in cells)
            min_z = min(zs[b] for _, b in cells)
            max_z = max(zs[b + 1] for _, b in cells)
            sup_xs = [((xs[a] + xs[a + 1]) * 0.5, (zs[b] + zs[b + 1]) * 0.5) for b in range(nz) for a in range(nx) if is_sup[b][a]]
            max_depth = 0.0
            if not sup_xs:
                max_depth = max(max_x - min_x, max_z - min_z)
            else:
                # Sample cell corners & centers against nearest supported cell
                for a, b in cells:
                    for px, pz in ((xs[a], zs[b]), (xs[a + 1], zs[b]), (xs[a], zs[b + 1]), (xs[a + 1], zs[b + 1])):
                        d_near = min(max(abs(px - sx), abs(pz - sz)) for sx, sz in sup_xs)
                        if d_near > max_depth:
                            max_depth = d_near
            if max_depth >= 0.90 and min(max_x - min_x, max_z - min_z) >= 0.85:
                keep_comp.add(cid)
            cid += 1

    if not keep_comp:
        return

    # Collect outer perimeter edges of supported-needing unsupported components (edges bordering empty air)
    edge_buckets = {}

    def push_e(side, coord, a, b):
        key = f"{side}:{coord:.3f}"
        edge_buckets.setdefault(key, {"side": side, "coord": coord, "spans": []})["spans"].append((a, b))

    for iz in range(nz):
        for ix in range(nx):
            if comp_id[iz][ix] not in keep_comp:
                continue
            if iz == 0 or not is_curr[iz - 1][ix]:
                push_e("north", zs[iz], xs[ix], xs[ix + 1])
            if iz == nz - 1 or not is_curr[iz + 1][ix]:
                push_e("south", zs[iz + 1], xs[ix], xs[ix + 1])
            if ix == 0 or not is_curr[iz][ix - 1]:
                push_e("west", xs[ix], zs[iz], zs[iz + 1])
            if ix == nx - 1 or not is_curr[iz][ix + 1]:
                push_e("east", xs[ix + 1], zs[iz], zs[iz + 1])

    inset = 0.255  # keeps 0.23m column strictly inside F1 terrace bounds & clear of exterior parapet walls!
    beam_h = 0.18
    beam_w = 0.20
    beam_y = slab_bot - beam_h * 0.5 - 0.002
    col_top_y = slab_bot - beam_h - 0.004
    col_w = 0.2286

    # Build inset beam segments and collect column anchor candidates
    col_pts = []
    beam_idx = 0
    for e in edge_buckets.values():
        side = e["side"]
        coord = e["coord"]
        is_h = side in ("north", "south")
        line_c = (coord + inset) if side in ("north", "west") else (coord - inset)
        for s0, s1 in _merge_spans(e["spans"], tol=0.05):
            if s1 - s0 < 0.35:
                continue
            # Inset outer corners along edge so beam ends align neatly over corner columns
            u0 = s0 + (inset if not _in_any(sup_rects, s0 - 0.05 if is_h else line_c, line_c if is_h else s0 - 0.05) else 0.0)
            u1 = s1 - (inset if not _in_any(sup_rects, s1 + 0.05 if is_h else line_c, line_c if is_h else s1 + 0.05) else 0.0)
            if u1 - u0 < 0.25:
                continue
            beam_idx += 1
            if is_h:
                make_uv_box(f"ubeam_f{fi}_{beam_idx}", u1 - u0 + beam_w, beam_h, beam_w, (u0 + u1) * 0.5, beam_y, line_c, mats["wall_exterior"], fl_col, 1.8, parent)
            else:
                make_uv_box(f"ubeam_f{fi}_{beam_idx}", beam_w, beam_h, u1 - u0 + beam_w, line_c, beam_y, (u0 + u1) * 0.5, mats["wall_exterior"], fl_col, 1.8, parent)
            # Sample endpoints + evenly spaced intermediate bays <= 4.0m
            span_len = u1 - u0
            n_bays = max(1, int(math.ceil(span_len / 4.0)))
            for bi in range(n_bays + 1):
                u = u0 + span_len * (bi / n_bays)
                pt = (u, line_c) if is_h else (line_c, u)
                col_pts.append((pt[0], pt[1], is_h, u0, u1))

    # Deduplicate columns within 0.85m, skip points resting on enclosed prev_fl support, nudge clear of walls
    prev_terraces = [p["bounds"] for p in prev_fl.get("parts", []) if p["type"] == "open_terrace"]
    prev_enclosed = [p["bounds"] for p in prev_fl.get("parts", []) if p["type"] != "open_terrace"]
    prev_walls = prev_fl.get("walls") or []
    decks = prev_fl.get("passageDecks") or []

    placed = []
    for raw_x, raw_z, is_h, beam_u0, beam_u1 in col_pts:
        # Skip if already sitting on/adjacent to prev_fl enclosed bearing wall
        if any(r["minXM"] - 0.30 <= raw_x <= r["maxXM"] + 0.30 and r["minZM"] - 0.30 <= raw_z <= r["maxZM"] + 0.30 for r in prev_enclosed):
            continue
        # No column at the mouth of the side passage: the house wall beside it carries the beam there
        if any(d["minXM"] - 0.12 <= raw_x <= d["maxXM"] + 0.12 and d["minZM"] - 0.12 <= raw_z <= d["maxZM"] + 0.12 for d in decks) and any(r["minXM"] - 0.95 <= raw_x <= r["maxXM"] + 0.95 and r["minZM"] - 0.95 <= raw_z <= r["maxZM"] + 0.95 for r in prev_enclosed):
            continue
        cx_c, cz_c = raw_x, raw_z
        # Nudge slightly along beam axis if colliding with a thin terrace divider wall/stub
        for w in prev_walls:
            wb = w.get("bounds")
            if not wb:
                continue
            if wb["minXM"] - 0.14 <= cx_c <= wb["maxXM"] + 0.14 and wb["minZM"] - 0.14 <= cz_c <= wb["maxZM"] + 0.14:
                if is_h:
                    cx_c += 0.28 if cx_c < pb["cxM"] else -0.28
                else:
                    cz_c += 0.28 if cz_c < pb["czM"] else -0.28
        # A parked vehicle keeps its place: the column moves along its beam to the nearer side, or the wall carries the beam
        is_blocked = False
        for v in vehicles:
            vb = v["bounds"]
            if not (vb["minXM"] - 0.30 < cx_c < vb["maxXM"] + 0.30 and vb["minZM"] - 0.30 < cz_c < vb["maxZM"] + 0.30):
                continue
            at = cx_c if is_h else cz_c
            lo = (vb["minXM"] if is_h else vb["minZM"]) - 0.32
            hi = (vb["maxXM"] if is_h else vb["maxZM"]) + 0.32
            spots = [u for u in (lo, hi) if beam_u0 <= u <= beam_u1]
            if not spots:
                is_blocked = True
                break
            best = spots[0]
            for u in spots:
                if abs(u - at) < abs(best - at):
                    best = u
            if is_h:
                cx_c = best
            else:
                cz_c = best
        if is_blocked:
            continue
        if any((cx_c - px) ** 2 + (cz_c - pz) ** 2 < 0.85 ** 2 for px, pz in placed):
            continue
        placed.append((cx_c, cz_c))
        on_terrace = any(t["minXM"] - 0.16 <= cx_c <= t["maxXM"] + 0.16 and t["minZM"] - 0.16 <= cz_c <= t["maxZM"] + 0.16 for t in prev_terraces)
        base_y = (prev_y + TILE_TOP_OFFSET + 0.001) if on_terrace else 0.002
        _build_column_and_cap(f"ucol_f{fi}_{len(placed)}", cx_c, cz_c, base_y, col_top_y, mats, fl_col, parent, col_w=col_w)
        colliders.append({
            "minX": round(cx_c - col_w * 0.5, 4), "maxX": round(cx_c + col_w * 0.5, 4),
            "minZ": round(cz_c - col_w * 0.5, 4), "maxZ": round(cz_c + col_w * 0.5, 4),
            "minY": round(base_y, 4), "maxY": round(slab_bot, 4),
            "floorIndex": prev_fi,
        })


def _build_passage(fl, prev_fl, y_top, slab_bot, mats, col, slab_parent, wall_parent, colliders):
    """Solid wall on the outer edge of the open passage, in line with the compound wall below, and its columns."""
    fi = fl["floorIndex"]
    cap_oh = 0.026
    for w in fl.get("upperCompoundWalls") or []:
        b, h = w["bounds"], float(w["heightM"])
        is_h = w["orientation"] == "h"
        y = y_top - 0.002
        make_uv_box(f"pw_f{fi}_{w['id']}", b["wM"], h, b["dM"], b["cxM"], y + h / 2, b["czM"], mats["compound_wall"], col, 2.8, wall_parent)
        make_uv_box(f"pw_f{fi}_{w['id']}_cap", b["wM"] + (0.0 if is_h else 2 * cap_oh), 0.068, b["dM"] + (2 * cap_oh if is_h else 0.0), b["cxM"], y + h + 0.036, b["czM"], mats["compound_cap"], col, 1.0, wall_parent, bevel=0.006)
        colliders.append({"minX": round(b["minXM"], 4), "maxX": round(b["maxXM"], 4), "minZ": round(b["minZM"], 4), "maxZ": round(b["maxZM"], 4), "minY": round(y_top, 4), "maxY": round(y_top + h, 4), "floorIndex": fi})
    below = float(prev_fl["baseElevM"])
    for ci, c in enumerate(fl.get("passageColumns") or []):
        on_deck = bool(prev_fl.get("passageSlabs"))
        base = below + TILE_TOP_OFFSET + 0.001 if on_deck else 0.002
        _build_column_and_cap(f"pwcol_f{fi}_{ci}", c["cxM"], c["czM"], base, slab_bot - 0.024, mats, col, slab_parent, col_w=c["wM"])
        colliders.append({"minX": round(c["minXM"], 4), "maxX": round(c["maxXM"], 4), "minZ": round(c["minZM"], 4), "maxZ": round(c["maxZM"], 4), "minY": round(base, 4), "maxY": round(slab_bot, 4), "floorIndex": prev_fl["floorIndex"]})


def _prepare_furniture_item(item: dict, room: dict, walls: list) -> dict:
    """Return a shallow item copy enriched with `hasWindowBehind` and room-facing inference when missing."""
    b = item.get("bounds")
    if not b:
        return item
    out = dict(item)
    kind = str(out.get("kind") or "")
    # 1. Detect window overlapping wall directly behind kitchen counter / stove so upper cabinets / hood never cross glass
    has_win = False
    if kind in ("counter", "kitchen_counter", "stove"):
        for w in walls or []:
            wb = w.get("bounds")
            if not wb:
                continue
            is_h = w.get("orientation") == "h"
            for op in (w.get("openings") or []):
                if op.get("kind") != "window":
                    continue
                sill = float(op.get("sillM", 0))
                top = sill + float(op.get("heightM", 0))
                if sill > 2.2 or top < 0.9:
                    continue
                ow = float(op.get("widthM", 0))
                if is_h:
                    op_lo, op_hi = float(op["cxM"]) - ow * 0.5, float(op["cxM"]) + ow * 0.5
                    ov = min(b["maxXM"], op_hi) - max(b["minXM"], op_lo)
                    perp = min(abs(wb["minZM"] - b["maxZM"]), abs(b["minZM"] - wb["maxZM"]))
                else:
                    op_lo, op_hi = float(op["czM"]) - ow * 0.5, float(op["czM"]) + ow * 0.5
                    ov = min(b["maxZM"], op_hi) - max(b["minZM"], op_lo)
                    perp = min(abs(wb["minXM"] - b["maxXM"]), abs(b["minXM"] - wb["maxXM"]))
                if ov >= 0.15 and perp <= 0.45:
                    has_win = True
                    break
            if has_win:
                break
    if has_win:
        out["hasWindowBehind"] = True

    # 2. Infer room-facing front when `facing` is missing so shaker doors/vanities/WCs/fridges never face a wall
    infer_kinds = {
        "counter", "kitchen_counter", "sink", "fridge", "wc",
        "basin", "washbasin", "washer", "washing_machine",
        "wardrobe", "altar", "pooja_altar",
    }
    if not out.get("facing") and kind in infer_kinds and room.get("bbox"):
        rb = room["bbox"]
        d_north = abs(b["minZM"] - rb["minZM"])
        d_south = abs(rb["maxZM"] - b["maxZM"])
        d_west = abs(b["minXM"] - rb["minXM"])
        d_east = abs(rb["maxXM"] - b["maxXM"])
        # For elongated wall units (counters, wardrobes), prefer backing along their long axis
        if kind in ("counter", "kitchen_counter", "wardrobe") and abs(b["wM"] - b["dM"]) > 0.25:
            if b["dM"] > b["wM"]:
                out["facing"] = "east" if d_west <= d_east else "west"
            else:
                out["facing"] = "south" if d_north <= d_south else "north"
        else:
            nearest = min(
                (d_north, "south"),
                (d_south, "north"),
                (d_west, "east"),
                (d_east, "west"),
                key=lambda x: x[0],
            )
            out["facing"] = nearest[1]
    return out


def build_house_scene(scene_data: dict, mats: dict) -> dict:
    """Build complete multi-floor Blender scene matching `scene_data` identically."""
    root_col = get_or_make_collection("HOUSE")
    site_col = get_or_make_collection("SITE", root_col)
    ext_col = get_or_make_collection("EXTERIOR", root_col)
    stair_col = get_or_make_collection("STAIRCASE", root_col)
    furn_col = get_or_make_collection("FURNITURE", root_col)
    light_col = get_or_make_collection("LIGHTING", root_col)
    cam_col = get_or_make_collection("CAMERAS", root_col)

    colliders = []
    doors_meta = []
    windows_meta = []
    stair_walk_zones = []
    floor_groups = {}

    plot = scene_data["plot"]
    pb = plot["bounds"]
    rb = plot["roadBounds"]
    env = scene_data["envelope"]
    facing = scene_data["facing"]
    include_water_tank = bool(scene_data.get("includeWaterTank"))

    # 1. SITE: Expanded surround ground, paved neighborhood apron, lawn, extended road, compound wall, gates, landscaping
    site_root = make_empty_group("site_and_plot", (0, 0, 0), site_col)
    g_sz = max(pb["wM"], pb["dM"]) * 7.5
    make_uv_box("ground_outside", g_sz, 0.10, g_sz, pb["cxM"], -0.13, pb["czM"], mats["ground_outside"], site_col, 11.0, site_root)

    # Extended asphalt road so it flows naturally past the house rather than ending as a tiny black strip
    road_h = rb["wM"] >= rb["dM"]
    ext_r_len = max(rb["wM"] if road_h else rb["dM"], g_sz * 0.92)
    r_w = ext_r_len if road_h else rb["wM"]
    r_d = rb["dM"] if road_h else ext_r_len
    make_uv_box("road_asphalt", r_w, 0.07, r_d, rb["cxM"], -0.06, rb["czM"], mats["road"], site_col, 3.6, site_root)
    n_dash = max(9, int(round(ext_r_len / 5.2)))
    for i in range(n_dash):
        t = (i + 0.5) / n_dash - 0.5
        if road_h:
            make_uv_box(f"road_dash_{i}", 2.2, 0.012, 0.14, rb["cxM"] + t * ext_r_len * 0.94, -0.016, rb["czM"], mats["road_line"], site_col, 1.0, site_root)
        else:
            make_uv_box(f"road_dash_{i}", 0.14, 0.012, 2.2, rb["cxM"], -0.016, rb["czM"] + t * ext_r_len * 0.94, mats["road_line"], site_col, 1.0, site_root)

    # Gentle paved apron/walkway bordering non-road sides of compound wall (top=-0.015, no overlap w/ road or plot_lawn)
    ap_w = 1.20
    tuck = 0.04  # paving runs in under the compound wall, so no grass shows in the joint
    ap_h = 0.062
    ap_y = -0.015 - ap_h * 0.5
    if facing != "north":
        make_uv_box("site_apron_n", pb["wM"] + 2 * ap_w, ap_h, ap_w, pb["cxM"], ap_y, pb["minZM"] - ap_w * 0.5 + tuck, mats["ped_path"], site_col, 1.8, site_root)
    if facing != "south":
        make_uv_box("site_apron_s", pb["wM"] + 2 * ap_w, ap_h, ap_w, pb["cxM"], ap_y, pb["maxZM"] + ap_w * 0.5 - tuck, mats["ped_path"], site_col, 1.8, site_root)
    z0_side = pb["minZM"] - (0.0 if facing == "north" else -tuck)
    z1_side = pb["maxZM"] + (0.0 if facing == "south" else -tuck)
    if facing != "west":
        make_uv_box("site_apron_w", ap_w, ap_h, z1_side - z0_side, pb["minXM"] - ap_w * 0.5 + tuck, ap_y, (z0_side + z1_side) * 0.5, mats["ped_path"], site_col, 1.8, site_root)
    if facing != "east":
        make_uv_box("site_apron_e", ap_w, ap_h, z1_side - z0_side, pb["maxXM"] + ap_w * 0.5 - tuck, ap_y, (z0_side + z1_side) * 0.5, mats["ped_path"], site_col, 1.8, site_root)

    # Crisp plot lawn (top = +0.012, strictly above road_asphalt -0.025 and aprons -0.015)
    lawn_in = float(plot.get("compoundWallThicknessM") or 0.1524)  # ends under the compound wall, not flush with its face
    make_uv_box("plot_lawn", pb["wM"] - 1.3 * lawn_in, 0.087, pb["dM"] - 1.3 * lawn_in, pb["cxM"], -0.0315, pb["czM"], mats["lawn"], site_col, 3.0, site_root)

    # Compound wall (zero corner overlap!) + piers + modern slatted steel gates
    comp_root = make_empty_group("compound_walls", (0, 0, 0), site_col)
    ct = float(plot.get("compoundWallThicknessM") or 0.1524)
    ch = float(plot.get("compoundWallHeightM") or 1.524)
    pk = scene_data.get("parking")
    gates = [g for g in [(pk or {}).get("gateBounds"), (pk or {}).get("pedGateBounds")] if g]
    cap_oh = 0.026

    def emit_comp_edge(side, is_h, fixed, u0, u1, trim_caps=False):
        cuts = []
        for g in gates:
            gf = g["czM"] if is_h else g["cxM"]
            if abs(gf - fixed) <= 0.65:
                cuts.append((g["minXM"], g["maxXM"]) if is_h else (g["minZM"], g["maxZM"]))
        pier_cuts = [(c0 - 0.082, c1 + 0.082) for c0, c1 in cuts if c1 - c0 >= 0.5]
        segs = _subtract_intervals(u0, u1, pier_cuts, min_keep=0.06)
        cap_u0 = u0 + (cap_oh - 0.004 if trim_caps else 0.0)
        cap_u1 = u1 - (cap_oh - 0.004 if trim_caps else 0.0)
        cap_segs = _subtract_intervals(cap_u0, cap_u1, pier_cuts, min_keep=0.04)
        road_side = side == facing
        for idx, (s0, s1) in enumerate(segs):
            if road_side and s1 - s0 > 0.3:  # split-stone cladding on the street face
                out = -1 if side in ("north", "west") else 1
                face = fixed + out * (ct / 2 + 0.009)
                if is_h:
                    make_uv_box(f"cw_clad_{idx}", s1 - s0 - 0.004, ch - 0.02, 0.018, (s0 + s1) / 2, (ch - 0.02) / 2, face, mats["stone_clad"], site_col, 1.5, comp_root)
                else:
                    make_uv_box(f"cw_clad_{idx}", 0.018, ch - 0.02, s1 - s0 - 0.004, face, (ch - 0.02) / 2, (s0 + s1) / 2, mats["stone_clad"], site_col, 1.5, comp_root)
            if is_h:
                make_uv_box(f"cw_{side}_{idx}", s1 - s0, ch, ct, (s0 + s1) / 2, ch / 2, fixed, mats["compound_wall"], site_col, 2.8, comp_root)
                colliders.append({"minX": round(s0, 4), "maxX": round(s1, 4), "minZ": round(fixed - ct / 2, 4), "maxZ": round(fixed + ct / 2, 4), "minY": 0, "maxY": round(ch, 4), "floorIndex": 0})
            else:
                make_uv_box(f"cw_{side}_{idx}", ct, ch, s1 - s0, fixed, ch / 2, (s0 + s1) / 2, mats["compound_wall"], site_col, 2.8, comp_root)
                colliders.append({"minX": round(fixed - ct / 2, 4), "maxX": round(fixed + ct / 2, 4), "minZ": round(s0, 4), "maxZ": round(s1, 4), "minY": 0, "maxY": round(ch, 4), "floorIndex": 0})
        for idx, (s0, s1) in enumerate(cap_segs):
            if is_h:
                make_uv_box(f"cw_{side}_cap_{idx}", s1 - s0, 0.068, ct + 2 * cap_oh, (s0 + s1) / 2, ch + 0.036, fixed, mats["compound_cap"], site_col, 1.0, comp_root, bevel=0.006)
            else:
                make_uv_box(f"cw_{side}_cap_{idx}", ct + 2 * cap_oh, 0.068, s1 - s0, fixed, ch + 0.036, (s0 + s1) / 2, mats["compound_cap"], site_col, 1.0, comp_root, bevel=0.006)
        for idx, (c0, c1) in enumerate(cuts):
            if c1 - c0 < 0.5:
                continue
            gh = min(ch * 0.84, 1.32)
            pier_h = ch + 0.16
            if is_h:
                for ptag, px in (("pA", c0), ("pB", c1)):
                    make_uv_box(f"gate_{ptag}_{side}_{idx}", 0.16, pier_h, ct + 0.09, px, pier_h * 0.5, fixed, mats["stone_clad"], site_col, 1.5, comp_root)
                    make_uv_box(f"gate_{ptag}_cap_{side}_{idx}", 0.22, 0.055, ct + 0.15, px, pier_h + 0.029, fixed, mats["compound_cap"], site_col, 1.0, comp_root, bevel=0.005)
            else:
                for ptag, pz in (("pA", c0), ("pB", c1)):
                    make_uv_box(f"gate_{ptag}_{side}_{idx}", ct + 0.09, pier_h, 0.16, fixed, pier_h * 0.5, pz, mats["stone_clad"], site_col, 1.5, comp_root)
                    make_uv_box(f"gate_{ptag}_cap_{side}_{idx}", ct + 0.15, 0.055, 0.22, fixed, pier_h + 0.029, pz, mats["compound_cap"], site_col, 1.0, comp_root, bevel=0.005)
            for ptag, pu in (("pA", c0), ("pB", c1)):
                gate_lantern(f"gate_lamp_{ptag}_{side}_{idx}", pu if is_h else fixed, pier_h + 0.058, fixed if is_h else pu, mats, site_col, comp_root)
            _build_slatted_gate(side, idx, is_h, c0, c1, gh, fixed, mats, site_col, comp_root)

    emit_comp_edge("north", True, pb["minZM"] + ct / 2, pb["minXM"], pb["maxXM"], trim_caps=False)
    emit_comp_edge("south", True, pb["maxZM"] - ct / 2, pb["minXM"], pb["maxXM"], trim_caps=False)
    emit_comp_edge("west", False, pb["minXM"] + ct / 2, pb["minZM"] + ct - 0.001, pb["maxZM"] - ct + 0.001, trim_caps=True)  # 1 mm lap: no hairline at the corners
    emit_comp_edge("east", False, pb["maxXM"] - ct / 2, pb["minZM"] + ct - 0.001, pb["maxZM"] - ct + 0.001, trim_caps=True)  # 1 mm lap: no hairline at the corners

    # Parking bay (top = 0.058), pedestrian path (top = 0.072), & vehicles (base = 0.060)
    if pk:
        bb = pk["bayBounds"]
        if bb:
            make_uv_box("parking_paving", bb["wM"], 0.078, bb["dM"], bb["cxM"], 0.019, bb["czM"], mats["paving"], site_col, 2.0, site_root)
        if pk.get("pedestrianPath"):
            pp = pk["pedestrianPath"]
            make_uv_box("pedestrian_path", pp["wM"], 0.092, pp["dM"], pp["cxM"], 0.026, pp["czM"], mats["ped_path"], site_col, 1.6, site_root)
        for vi, v in enumerate(pk.get("vehicles") or []):
            build_vehicle(v, mats, site_col, vi)

    # Rear outdoor corner washroom (Options 1 & 3 — non-overlapping walls, coping, vent & door)
    rbath = scene_data.get("rearCornerBath")
    if rbath and rbath.get("bounds"):
        b = rbath["bounds"]
        rh, rt = 2.45, 0.15
        base_top = 0.14
        make_uv_box("rbath_base", b["wM"], base_top, b["dM"], b["cxM"], base_top * 0.5, b["czM"], mats["plinth"], site_col, 1.0, site_root)
        make_uv_box("rbath_wN", b["wM"], rh, rt, b["cxM"], base_top + 0.001 + rh * 0.5, b["minZM"] + rt * 0.5, mats["wall_exterior"], site_col, 2.2, site_root)
        make_uv_box("rbath_wS", b["wM"], rh, rt, b["cxM"], base_top + 0.001 + rh * 0.5, b["maxZM"] - rt * 0.5, mats["wall_exterior"], site_col, 2.2, site_root)
        inner_d = max(0.1, b["dM"] - 2 * rt - 0.002)
        make_uv_box("rbath_wW", rt, rh, inner_d, b["minXM"] + rt * 0.5, base_top + 0.001 + rh * 0.5, b["czM"], mats["wall_exterior"], site_col, 2.2, site_root)
        make_uv_box("rbath_wE", rt, rh, inner_d, b["maxXM"] - rt * 0.5, base_top + 0.001 + rh * 0.5, b["czM"], mats["wall_exterior"], site_col, 2.2, site_root)
        make_uv_box("rbath_roof", b["wM"] + 0.16, 0.13, b["dM"] + 0.16, b["cxM"], base_top + rh + 0.068, b["czM"], mats["roof"], site_col, 1.6, site_root)
        make_uv_box("rbath_fascia", b["wM"] + 0.19, 0.055, b["dM"] + 0.19, b["cxM"], base_top + rh + 0.162, b["czM"], mats["compound_cap"], site_col, 1.0, site_root, bevel=0.005)
        # Inward-facing door panel accent
        in_z_sign = 1.0 if b["czM"] < pb["czM"] else -1.0
        d_z = (b["maxZM"] + 0.012) if in_z_sign > 0 else (b["minZM"] - 0.012)
        make_uv_box("rbath_door", min(0.75, b["wM"] * 0.55), 1.98, 0.032, b["cxM"], base_top + 1.00, d_z, mats["door_panel"], site_col, 1.0, site_root)

    # Landscaping: corner planters + roadside avenue trees placed strictly outside the paved sidewalk apron
    to_off = 2.95
    tree_spots = {
        "north": [(pb["minXM"] - to_off, pb["minZM"] + 1.0), (pb["maxXM"] + to_off, pb["minZM"] + 1.0)],
        "south": [(pb["minXM"] - to_off, pb["maxZM"] - 1.0), (pb["maxXM"] + to_off, pb["maxZM"] - 1.0)],
        "east": [(pb["maxXM"] - 1.0, pb["minZM"] - to_off), (pb["maxXM"] - 1.0, pb["maxZM"] + to_off)],
        "west": [(pb["minXM"] + 1.0, pb["minZM"] - to_off), (pb["minXM"] + 1.0, pb["maxZM"] + to_off)],
    }.get(facing, [])
    for ti, (tx, tz) in enumerate(tree_spots):
        build_tree(f"tree_{ti}", tx, tz, mats, site_col)

    ob_env = env["outerBounds"]
    pk_box = (pk or {}).get("bayBounds")
    rb_box = (rbath or {}).get("bounds")
    planters = []
    for ci, (cx_p, cz_p) in enumerate([
        (pb["minXM"] + 0.58, pb["minZM"] + 0.58),
        (pb["maxXM"] - 0.58, pb["minZM"] + 0.58),
        (pb["minXM"] + 0.58, pb["maxZM"] - 0.58),
        (pb["maxXM"] - 0.58, pb["maxZM"] - 0.58),
    ]):
        def hits_box(bx, pad):
            return bx and bx["minXM"] - pad <= cx_p <= bx["maxXM"] + pad and bx["minZM"] - pad <= cz_p <= bx["maxZM"] + pad
        if hits_box(pk_box, 0.9) or hits_box(rb_box, 0.8) or hits_box(ob_env, 0.55):
            continue
        # Nothing grows under the passage of the floor above, or where the steel steps stand.
        if any(hits_box(sl, 0.3) for fl in scene_data["floors"] for sl in fl.get("passageSlabs") or []) or hits_box((scene_data.get("roofSteps") or {}).get("bounds"), 0.6):
            continue
        build_shrub_planter(f"shrub_{ci}", cx_p, cz_p, mats, site_col, dark=(ci % 2 == 0))
        planters.append({"minXM": cx_p - 0.4, "maxXM": cx_p + 0.4, "minZM": cz_p - 0.4, "maxZM": cz_p + 0.4})

    keep = [bx for bx in (pk_box, (pk or {}).get("pedestrianPath"), rb_box, ob_env, env.get("frontWingOuterBounds"), (scene_data.get("externalStair") or {}).get("bounds"), *gates, *planters) if bx]
    keep += [c["bounds"] for c in (env.get("frontCeilingSlab") or {}).get("columns") or []]
    # Leave room to walk in through each gate.
    keep += [{"minXM": g["minXM"] - (0 if facing in ("north", "south") else 1.6), "maxXM": g["maxXM"] + (0 if facing in ("north", "south") else 1.6), "minZM": g["minZM"] - (1.6 if facing in ("north", "south") else 0), "maxZM": g["maxZM"] + (1.6 if facing in ("north", "south") else 0)} for g in gates]
    planting_beds(pb, ct, facing, keep, mats, site_col, site_root)

    # 2. Plinth under Ground Floor + crisp drip coping edge (NO coplanar overlap w/ slab_f0!)
    plinth_h = float(env["plinthHeightM"])
    plinth_root = make_empty_group("building_plinth", (0, 0, 0), ext_col)
    plinth_plates = [ob_env]
    if env.get("frontWingOuterBounds"):
        plinth_plates.append(env["frontWingOuterBounds"])
    # A house drawn by hand can have any outline.
    if env.get("footprintBounds"):
        plinth_plates = env["footprintBounds"]
    drip_bot = plinth_h - 0.072
    drip_h = 0.040
    base_plinth_h = max(0.08, drip_bot + 0.018)
    for ui, u in enumerate(disjoint_union_rects(plinth_plates)):
        make_uv_box(f"plinth_{ui}", u["wM"] + 0.14, base_plinth_h, u["dM"] + 0.14, u["cxM"], -0.02 + base_plinth_h * 0.5, u["czM"], mats["plinth"], ext_col, 1.8, plinth_root)
        make_uv_box(f"plinth_drip_{ui}", u["wM"] + 0.21, drip_h, u["dM"] + 0.21, u["cxM"], drip_bot + drip_h * 0.5, u["czM"], mats["skirting"], ext_col, 1.6, plinth_root, bevel=0.005)

    # 3. External attached staircase spanning all floors (solid waist slabs + proper balustrade)
    ftf_m = float(scene_data["floors"][0].get("floorToFloorM") or 3.048)
    es = scene_data.get("externalStair")
    _build_external_staircase(es, ftf_m, mats, stair_col, colliders, stair_walk_zones)

    # 4. Floors (Ground, First, Second)
    for fl in scene_data["floors"]:
        fi = fl["floorIndex"]
        fname = {0: "GROUND_FLOOR", 1: "FIRST_FLOOR", 2: "SECOND_FLOOR"}.get(fi, f"FLOOR_{fi}")
        fl_col = get_or_make_collection(fname, root_col)
        fl_root = make_empty_group(f"floor_{fi}", (0, 0, 0), fl_col, extras={"floorIndex": fi})
        floor_groups[fi] = fl_root

        slab_grp = make_empty_group(f"slab_f{fi}", (0, 0, 0), fl_col, fl_root)
        surf_grp = make_empty_group(f"surfaces_f{fi}", (0, 0, 0), fl_col, fl_root)
        walls_grp = make_empty_group(f"walls_f{fi}", (0, 0, 0), fl_col, fl_root)
        furn_grp = make_empty_group(f"furniture_f{fi}", (0, 0, 0), fl_col, fl_root)
        ceil_grp = make_empty_group(f"ceiling_f{fi}", (0, 0, 0), fl_col, fl_root)
        roof_grp = make_empty_group(f"roof_f{fi}", (0, 0, 0), fl_col, fl_root)

        y_top = float(fl["baseElevM"])
        slab_t = float(fl["slabThicknessM"])
        clear_h = float(fl["clearWallHeightM"])
        y_ceil = y_top + clear_h
        is_top = bool(fl.get("isTopFloor"))

        # Map floor part IDs to types & bounds for accurate interior skirting faces
        floor_parts_map = {}
        for p in fl.get("parts", []):
            floor_parts_map[p["id"]] = p["type"]
            floor_parts_map[f"__bounds__{p['id']}"] = p["bounds"]

        # Structural slab (disjoint union with crisp separation from plinth, ceilings & floor tiles!)
        if fi > 0:
            slab_in = []
            for p in fl.get("parts", []):
                if p.get("isFrontSlabTerrace"):
                    continue
                slab_in.append(_clamp_plate(p["bounds"], 0.125, pb))
            slab_in.extend(_front_slab_plates(env, fi))
            for tb in fl.get("terraceBridges", []):
                slab_in.append(_clamp_plate(tb["bounds"], 0.02, None))
            s_h = max(0.05, slab_t - 0.004)
            s_cy = y_top - 0.002 - s_h * 0.5
            slab_bot = y_top - 0.002 - s_h
            around = [_clamp_plate(r, 0.125, pb) for r in fl.get("passageSlabs") or []]
            for ui, u in enumerate(disjoint_union_rects(slab_in + around)):
                make_uv_box(f"slab_f{fi}_{ui}", u["wM"], s_h, u["dM"], u["cxM"], s_cy, u["czM"], mats["slab"], fl_col, 2.2, slab_grp)
            if fi >= 1:
                _add_upper_slab_supports(fl, scene_data["floors"][fi - 1], slab_in, slab_bot, pb, env, mats, fl_col, slab_grp, colliders,
                                         vehicles=((scene_data.get("parking") or {}).get("vehicles") or []) if fi == 1 else [])
                _build_passage(fl, scene_data["floors"][fi - 1], y_top, slab_bot, mats, fl_col, slab_grp, walls_grp, colliders)
        else:
            s_h = 0.028
            s_cy = y_top - 0.002 - s_h * 0.5
            for ui, u in enumerate(disjoint_union_rects(plinth_plates)):
                make_uv_box(f"slab_f0_{ui}", max(0.1, u["wM"] - 0.004), s_h, max(0.1, u["dM"] - 0.004), u["cxM"], s_cy, u["czM"], mats["slab"], fl_col, 2.2, slab_grp)

        # Room tiles/wood (disjoint grid -> zero overlap, seamless merged wings!)
        _build_floor_tiles(fl, y_top, mats, fl_col, surf_grp)

        # Walls, openings, and interior baseboard skirting (no cloth curtains in kitchens/baths!)
        face_specs = room_face_specs(fl.get("rooms", []))
        no_curtain_types = {"kitchen", "utility", "attached_bath", "common_bath", "open_terrace"}
        for w in fl.get("walls", []):
            sk_sides = _resolve_skirting_sides(w, floor_parts_map)
            w_types = [floor_parts_map.get(rid) for rid in (w.get("roomIds") or [])]
            allow_cur = not any(tp in no_curtain_types for tp in w_types if tp)
            _build_wall_and_openings(w, y_top, mats, fl_col, colliders, doors_meta, windows_meta, fi, walls_grp, skirting_sides=sk_sides, allow_curtain=allow_cur, face_specs=face_specs)
            apply_facade(w, facing, y_top, mats, fl_col, walls_grp, make_uv_box, face_specs)

        # Corner pillars sealing perpendicular wall joins + matching continuous exterior facade cornice band
        for pi, cp in enumerate(fl.get("cornerPillars") or []):
            make_uv_box(f"cpil_f{fi}_{pi}", cp["wM"], clear_h, cp["dM"], cp["cxM"], y_top + clear_h * 0.5, cp["czM"], mats["wall_exterior"], fl_col, 2.4, walls_grp)
            make_uv_box(f"cpil_band_f{fi}_{pi}", cp["wM"] + 0.028, 0.13, cp["dM"] + 0.028, cp["cxM"], y_top + clear_h - 0.061, cp["czM"], mats["wall_trim"], fl_col, 1.2, walls_grp)
        for pi, cp in enumerate(fl.get("parapetCornerPillars") or []):
            ph = float(fl["parapetHeightM"])
            make_uv_box(f"pcpil_f{fi}_{pi}", cp["wM"], ph, cp["dM"], cp["cxM"], y_top + ph * 0.5, cp["czM"], mats["parapet"], fl_col, 2.4, walls_grp)
            make_uv_box(f"pcpil_cap_f{fi}_{pi}", cp["wM"] + 0.056, 0.065, cp["dM"] + 0.056, cp["cxM"], y_top + ph + 0.0335, cp["czM"], mats["compound_cap"], fl_col, 1.0, walls_grp, bevel=0.006)

        # Porch columns under the front slab of every floor + structural perimeter beam soffit
        fcs = env.get("frontCeilingSlab") or {}
        front_outers = (fcs.get("outerBoundsList") or []) if fi == 0 else _front_slab_plates(env, fi + 1)
        if fcs.get("columns"):
            ped_top = 0.22
            cap_h = 0.12
            ceil_bot = y_ceil - 0.024
            cap_bot = ceil_bot - cap_h - 0.002
            shaft_h = max(0.5, cap_bot - (ped_top + 0.032))
            for ci, pc in enumerate(env["frontCeilingSlab"]["columns"]):
                b = pc["bounds"]
                if fi > 0:
                    # Rises through the terrace parapet; 6 mm proud of it on each side so faces never coincide.
                    c_bot = y_top + 0.026
                    make_uv_box(f"pcol_sh_f{fi}_{ci}", b["wM"] + 0.012, cap_bot - c_bot, b["dM"] + 0.012, b["cxM"], (c_bot + cap_bot) * 0.5, b["czM"], mats["wall_exterior"], fl_col, 1.8, walls_grp)
                    make_uv_box(f"pcol_cap_f{fi}_{ci}", b["wM"] + 0.06, cap_h, b["dM"] + 0.06, b["cxM"], cap_bot + cap_h * 0.5, b["czM"], mats["wall_trim"], fl_col, 1.0, walls_grp, bevel=0.006)
                    colliders.append({"minX": round(b["minXM"], 4), "maxX": round(b["maxXM"], 4), "minZ": round(b["minZM"], 4), "maxZ": round(b["maxZM"], 4), "minY": round(y_top, 4), "maxY": round(y_ceil, 4), "floorIndex": fi})
                    continue
                make_uv_box(f"pcol_ped_{ci}", b["wM"] + 0.08, ped_top, b["dM"] + 0.08, b["cxM"], ped_top * 0.5, b["czM"], mats["plinth"], fl_col, 1.2, walls_grp)
                make_uv_box(f"pcol_pcap_{ci}", b["wM"] + 0.11, 0.03, b["dM"] + 0.11, b["cxM"], ped_top + 0.016, b["czM"], mats["skirting"], fl_col, 1.0, walls_grp, bevel=0.004)
                make_uv_box(f"pcol_sh_{ci}", b["wM"], shaft_h, b["dM"], b["cxM"], ped_top + 0.032 + shaft_h * 0.5, b["czM"], mats["wall_exterior"], fl_col, 1.8, walls_grp)
                make_uv_box(f"pcol_cap_{ci}", b["wM"] + 0.06, cap_h, b["dM"] + 0.06, b["cxM"], cap_bot + cap_h * 0.5, b["czM"], mats["wall_trim"], fl_col, 1.0, walls_grp, bevel=0.006)
                colliders.append({"minX": round(b["minXM"], 4), "maxX": round(b["maxXM"], 4), "minZ": round(b["minZM"], 4), "maxZ": round(b["maxZM"], 4), "minY": 0, "maxY": round(y_ceil, 4), "floorIndex": 0})
            for bi, fb in enumerate(front_outers):
                porch_lights(f"porch_lt_f{fi}_{bi}", fb, ceil_bot, [p["bounds"] for p in fl.get("parts", []) if p["type"] != "open_terrace"] + [c["bounds"] for c in fcs["columns"]], mats, fl_col, walls_grp)
            # Crisp structural drop-beams connecting the porch columns under the extended slab
            if front_outers:
                beam_h = 0.16
                beam_w = 0.20
                beam_y = ceil_bot - beam_h * 0.5 - 0.002
                for bi, fb in enumerate(front_outers):
                    if facing == "south":
                        make_uv_box(f"pbeam_f_{bi}", fb["wM"], beam_h, beam_w, fb["cxM"], beam_y, fb["maxZM"] - beam_w * 0.5, mats["wall_exterior"], fl_col, 1.8, walls_grp)
                    elif facing == "north":
                        make_uv_box(f"pbeam_f_{bi}", fb["wM"], beam_h, beam_w, fb["cxM"], beam_y, fb["minZM"] + beam_w * 0.5, mats["wall_exterior"], fl_col, 1.8, walls_grp)
                    elif facing == "east":
                        make_uv_box(f"pbeam_f_{bi}", beam_w, beam_h, fb["dM"], fb["maxXM"] - beam_w * 0.5, beam_y, fb["czM"], mats["wall_exterior"], fl_col, 1.8, walls_grp)
                    elif facing == "west":
                        make_uv_box(f"pbeam_f_{bi}", beam_w, beam_h, fb["dM"], fb["minXM"] + beam_w * 0.5, beam_y, fb["czM"], mats["wall_exterior"], fl_col, 1.8, walls_grp)

        # Room furniture & ceiling fans
        fl_walls = fl.get("walls") or []
        for rm in fl.get("rooms", []):
            rm_walls = rm.get("walls") or fl_walls
            for idx, item in enumerate(rm.get("furniture") or []):
                build_furniture_item(_prepare_furniture_item(item, rm, rm_walls), y_top, mats, furn_col, furn_grp, idx)
            build_extras(rm, y_top, mats, furn_col, furn_grp)
            build_cove_panel(rm, y_ceil, mats, fl_col, ceil_grp, make_uv_box)
            fan_at = None
            if rm.get("type") in FAN_ROOM_TYPES and rm.get("hasCeiling"):
                prim = next((p for p in rm["parts"] if not p.get("isExtension")), rm["parts"][0])
                min_span = min(prim["bounds"]["wM"], prim["bounds"]["dM"])
                if min_span >= 2.05:
                    fan_at = (prim["bounds"]["cxM"], prim["bounds"]["czM"])
                    build_ceiling_fan(f"fan_{rm['id']}", prim["bounds"]["cxM"], y_ceil - 0.025, prim["bounds"]["czM"], min_span, mats, fl_col, ceil_grp)
            build_pendants(rm, y_top, y_ceil, mats, fl_col, ceil_grp, fan_at)

        # Ceiling planes & top-floor roof slab + continuous union parapet (water tank strictly OPT-IN!)
        ceil_in = [_clamp_plate(p["bounds"], 0.12 if p.get("mergeGroup") else 0.11, pb) for p in fl.get("parts", []) if p["type"] != "open_terrace"]
        # One plain roof over the whole house, its front balcony and the stairs (computed in the adapter).
        roof_in = [_clamp_plate(r, 0.003, pb) for r in fl.get("roofPlates") or []] if is_top else []
        ceil_in.extend(roof_in if is_top else front_outers)
        if not is_top:
            ceil_in.extend(scene_data["floors"][fi + 1].get("passageSlabs") or [])
        for ui, u in enumerate(disjoint_union_rects(ceil_in)):
            make_uv_box(f"ceil_f{fi}_{ui}", u["wM"], 0.022, u["dM"], u["cxM"], y_ceil - 0.013, u["czM"], mats["ceiling"], fl_col, 2.2, ceil_grp)
        if is_top:
            roof_h = max(0.05, slab_t - 0.002)
            roof_cy = y_ceil + 0.002 + roof_h * 0.5
            # Plain slab with a thin tiled top, so the tile pattern never shows as a dotted line on the edge.
            for ui, u in enumerate(disjoint_union_rects(roof_in)):
                make_uv_box(f"roof_f{fi}_{ui}", u["wM"], roof_h - 0.012, u["dM"], u["cxM"], roof_cy - 0.006, u["czM"], mats["wall_trim"], fl_col, 2.2, roof_grp)
            for ui, u in enumerate(disjoint_union_rects(roof_in)):
                make_uv_box(f"roof_tile_f{fi}_{ui}", u["wM"], 0.012, u["dM"], u["cxM"], roof_cy + roof_h * 0.5 - 0.006, u["czM"], mats["roof"], fl_col, 2.2, roof_grp)
            if roof_in:
                # Where no wall stands under the roof edge, a beam on columns carries it.
                _add_upper_slab_supports({"floorIndex": fi + 1}, fl, roof_in, y_ceil - 0.024, pb, env, mats, fl_col, walls_grp, colliders, [es["outerBounds"]] if es else [])
                # Only the way in from the steps is open; the rest of the edge has a low wall.
                _build_union_roof_parapets(roof_in, 0.85, 0.15, y_ceil + slab_t, [fl["roofGate"]] if fl.get("roofGate") else [], mats, fl_col, colliders, fi, roof_grp)
                # Overhead water tank ONLY when explicitly requested via scene_data["includeWaterTank"]!
                if include_water_tank and fl.get("enclosedSlabs"):
                    tslab = sorted(fl["enclosedSlabs"], key=lambda s: (s["minZM"], s["minXM"]))[0]
                    tk_x, tk_z, tk_y = tslab["minXM"] + 0.85, tslab["minZM"] + 0.85, y_ceil + slab_t + 0.002
                    make_cylinder(f"water_tank_f{fi}", 0.54, 1.02, g2b(tk_x, tk_y + 0.51, tk_z), mats["water_tank"], fl_col, 24, parent=roof_grp)
                    for rb_h in (0.28, 0.58, 0.86):
                        make_cylinder(f"water_tank_rib_f{fi}_{rb_h:.2f}", 0.565, 0.045, g2b(tk_x, tk_y + rb_h, tk_z), mats["water_tank"], fl_col, 24, parent=roof_grp)
                    make_cylinder(f"water_tank_lid_f{fi}", 0.24, 0.08, g2b(tk_x, tk_y + 1.06, tk_z), mats["compound_cap"], fl_col, 16, parent=roof_grp)

        steps = scene_data.get("roofSteps")
        if steps and int(steps["floorIndex"]) == fi:
            _build_steel_steps(steps, mats, fl_col, walls_grp, colliders, stair_walk_zones)

    # 5. LIGHTING (Daylight vertical sky gradient + balanced cross-lit sun)
    _setup_sky_and_lighting(facing, env, pb, light_col)

    # 6. Hero Architectural Camera (low 3/4 exterior angle framing 100% of plot, gate, car, stair & roof)
    cam_g, target_g = _compute_hero_camera_pose(pb, env, es, pk, facing, lens_mm=34.0, aspect=1.6)
    cam_data = bpy.data.cameras.new("Hero_Camera")
    cam_data.lens = 34.0
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.2
    cam_data.clip_end = 300.0
    cam_obj = bpy.data.objects.new("Hero_Camera", cam_data)
    cam_obj.location = g2b(cam_g.x, cam_g.y, cam_g.z)
    direction = Vector(g2b(target_g.x, target_g.y, target_g.z)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    link_obj(cam_obj, cam_col)
    bpy.context.scene.camera = cam_obj

    return {
        "colliders": colliders,
        "doors": doors_meta,
        "windows": windows_meta,
        "stairWalkZones": stair_walk_zones,
        "floorGroups": floor_groups,
    }


def _resolve_isolated_room_skirting_sides(wall, room):
    """Emit baseboard skirting strictly on the interior face(s) of a standalone room wall."""
    if wall.get("isParapet") or room.get("type") == "open_terrace":
        return ()
    is_h = wall["orientation"] == "h"
    b = wall["bounds"]
    w_mid = b["czM"] if is_h else b["cxM"]
    neg_hit = False
    pos_hit = False
    for p in room.get("parts") or []:
        pb_m = p["bounds"]
        r_mid = pb_m["czM"] if is_h else pb_m["cxM"]
        # Check perpendicular proximity and overlap along wall span
        if is_h:
            if min(pb_m["maxXM"], b["maxXM"]) - max(pb_m["minXM"], b["minXM"]) < 0.05:
                continue
            gap = min(abs(pb_m["minZM"] - b["maxZM"]), abs(b["minZM"] - pb_m["maxZM"]))
            if gap > 0.35:
                continue
        else:
            if min(pb_m["maxZM"], b["maxZM"]) - max(pb_m["minZM"], b["minZM"]) < 0.05:
                continue
            gap = min(abs(pb_m["minXM"] - b["maxXM"]), abs(b["minXM"] - pb_m["maxXM"]))
            if gap > 0.35:
                continue
        if r_mid < w_mid:
            neg_hit = True
        else:
            pos_hit = True
    out = []
    if neg_hit:
        out.append("neg")
    if pos_hit:
        out.append("pos")
    return tuple(out)


def build_isolated_room_scene(room: dict, mats: dict, col) -> dict:
    """Build one standalone room centered at local (0, 0, 0) with floor at y=0
    using the EXACT same wall/opening/skirting/furniture/material builders as the complete house."""
    off_x = -float(room["bbox"]["cxM"])
    off_z = -float(room["bbox"]["czM"])
    off_y = -float(room["baseElevM"])

    root = make_empty_group(f"isolated_room_{room['id']}", g2b(off_x, off_y, off_z), col)
    floor_grp = make_empty_group("room_floor", (0, 0, 0), col, root)
    walls_grp = make_empty_group("room_walls", (0, 0, 0), col, root)
    furn_grp = make_empty_group("room_furniture", (0, 0, 0), col, root)
    ceil_grp = make_empty_group("room_ceiling", (0, 0, 0), col, root)

    y_top = float(room["baseElevM"])
    for p in room["parts"]:
        b = p["bounds"]
        make_uv_box(f"rm_sub_{p['id']}", b["wM"] + 0.16, 0.14, b["dM"] + 0.16, b["cxM"], y_top - 0.072, b["czM"], mats["slab"], col, 1.8, floor_grp)
        make_uv_box(f"rm_tile_{p['id']}", b["wM"] + 0.04, 0.024, b["dM"] + 0.04, b["cxM"], y_top + 0.013, b["czM"], floor_mat_for_room(room["type"], mats), col, tile_span_for_room(room["type"]), floor_grp)

    wall_entries = []
    doors_meta = []
    windows_meta = []
    face_specs = room_face_specs([room])
    no_curtain_room = room.get("type") in {"kitchen", "utility", "attached_bath", "common_bath", "open_terrace"}
    for w in room.get("walls", []):
        wg = make_empty_group(f"rm_wall_{w['id']}", (0, 0, 0), col, walls_grp, extras={
            "wallId": w["id"],
            "isParapet": bool(w.get("isParapet")),
            "relCx": round(float(w["bounds"]["cxM"]) + off_x, 4),
            "relCz": round(float(w["bounds"]["czM"]) + off_z, 4),
        })
        sk_sides = _resolve_isolated_room_skirting_sides(w, room)
        _build_wall_and_openings(w, y_top, mats, col, None, doors_meta, windows_meta, int(room["floorIndex"]), wg, id_prefix="rm_", skirting_sides=sk_sides, allow_curtain=not no_curtain_room, face_specs=face_specs)
        wall_entries.append({
            "nodeName": wg.name,
            "isParapet": bool(w.get("isParapet")),
            "cx": round(float(w["bounds"]["cxM"]) + off_x, 4),
            "cz": round(float(w["bounds"]["czM"]) + off_z, 4),
        })

    rm_walls = room.get("walls") or []
    for idx, item in enumerate(room.get("furniture") or []):
        build_furniture_item(_prepare_furniture_item(item, room, rm_walls), y_top, mats, col, furn_grp, idx)
    build_extras(room, y_top, mats, col, furn_grp)

    if room.get("hasCeiling"):
        y_ceil = y_top + float(room["wallHeightM"])
        for p in room["parts"]:
            b = p["bounds"]
            make_uv_box(f"rm_ceil_{p['id']}", b["wM"] + 0.22, 0.06, b["dM"] + 0.22, b["cxM"], y_ceil + 0.022, b["czM"], mats["ceiling"], col, 1.8, ceil_grp)
        build_cove_panel(room, y_ceil, mats, col, ceil_grp, make_uv_box, "rm_")
        fan_at = None
        if room["type"] in FAN_ROOM_TYPES:
            prim = next((p for p in room["parts"] if not p.get("isExtension")), room["parts"][0])
            min_span = min(prim["bounds"]["wM"], prim["bounds"]["dM"])
            if min_span >= 2.05:
                fan_at = (prim["bounds"]["cxM"], prim["bounds"]["czM"])
                build_ceiling_fan(f"fan_{room['id']}", prim["bounds"]["cxM"], y_ceil - 0.025, prim["bounds"]["czM"], min_span, mats, col, ceil_grp)
        build_pendants(room, y_top, y_ceil, mats, col, ceil_grp, fan_at, "rm_")

    prim = next((p for p in room["parts"] if not p.get("isExtension")), room["parts"][0])
    return {
        "wallEntries": wall_entries,
        "doors": doors_meta,
        "windows": windows_meta,
        "interiorAnchor": {
            "x": round(float(prim["bounds"]["cxM"]) + off_x, 4),
            "y": 1.62,
            "z": round(float(prim["bounds"]["czM"]) + off_z, 4),
        },
    }
