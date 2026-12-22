"""Pure-Python editable CAD/3D exporters for validated HomePlanner floor plans.

Generates:
- Layered, editable SVG (plot boundary, rooms, walls, doors, windows, labels, dimensions)
- ASCII DXF R2000 (AC1015) with separate layers (PLOT, WALLS, ROOMS, DOORS, WINDOWS, TEXT)
- Wavefront OBJ 3D model (metres, Y-up: extruded walls, slabs, doors, windows, stairs)
- glTF 2.0 (.gltf) JSON with embedded base64 binary buffer & PBR materials
"""

from __future__ import annotations

import base64
import json
import struct
from typing import Any, Dict, List, Tuple
import xml.sax.saxutils as sax

FT_TO_M = 0.3048
WALL_HEIGHT_FT = 9.5
FLOOR_TO_FLOOR_FT = 10.0
SLAB_THICKNESS_FT = 0.5
EXT_WALL_T_FT = 0.75
INT_WALL_T_FT = 0.375


def _room_fill(rtype: str) -> str:
    t = rtype.lower()
    if "bed" in t:
        return "#eef2ff"
    if "kitchen" in t:
        return "#fef3c7"
    if "bath" in t or "toilet" in t:
        return "#e0f2fe"
    if "living" in t or "drawing" in t:
        return "#f0fdf4"
    if "dining" in t:
        return "#ecfdf5"
    if "pooja" in t:
        return "#fff7ed"
    if "stair" in t:
        return "#f3f4f6"
    if "parking" in t:
        return "#f1f5f9"
    return "#f8fafc"


def export_editable_svg(candidate: Dict[str, Any], floor_idx: int = 0) -> str:
    """Export a single floor as a clean, layered, CAD-editable SVG."""
    geom = candidate.get("geometry") or {}
    inp = candidate.get("input") or {}
    floors = candidate.get("floors") or []
    fl = floors[min(floor_idx, len(floors) - 1)] if floors else {"rooms": [], "walls": [], "openings": []}

    plot_w = float(geom.get("plotW") or inp.get("plotWidthFt") or inp.get("plotWidth") or 30.0)
    plot_h = float(geom.get("plotH") or inp.get("plotLengthFt") or inp.get("plotLength") or 40.0)
    scale = 20.0  # px per ft
    pad = 48.0
    svg_w = plot_w * scale + pad * 2
    svg_h = plot_h * scale + pad * 2

    def sx(x: float) -> float:
        return pad + x * scale

    def sy(y: float) -> float:
        return pad + y * scale

    room_svg = []
    label_svg = []
    for r in fl.get("rooms") or []:
        rx, ry, rw, rh = float(r.get("x", 0)), float(r.get("y", 0)), float(r.get("w", 0)), float(r.get("h", 0))
        if rw <= 0 or rh <= 0:
            continue
        rid = sax.escape(str(r.get("id") or r.get("type") or "room"))
        rname = sax.escape(str(r.get("name") or r.get("type") or "Room"))
        fill = _room_fill(str(r.get("type") or ""))
        room_svg.append(
            f'    <rect id="room-{rid}" x="{sx(rx):.1f}" y="{sy(ry):.1f}" '
            f'width="{rw * scale:.1f}" height="{rh * scale:.1f}" '
            f'fill="{fill}" stroke="#94a3b8" stroke-width="1" />'
        )
        cx, cy = sx(rx + rw / 2), sy(ry + rh / 2)
        label_svg.append(
            f'    <text x="{cx:.1f}" y="{cy - 4:.1f}" text-anchor="middle" font-size="11" '
            f'font-family="Arial, sans-serif" fill="#0f172a">{rname}</text>'
        )
        label_svg.append(
            f'    <text x="{cx:.1f}" y="{cy + 10:.1f}" text-anchor="middle" font-size="9" '
            f'font-family="Arial, sans-serif" fill="#475569">{rw:.1f} × {rh:.1f} ft</text>'
        )

    wall_svg = []
    for idx, w in enumerate(fl.get("walls") or []):
        x0, y0, x1, y1 = float(w.get("x0", 0)), float(w.get("y0", 0)), float(w.get("x1", 0)), float(w.get("y1", 0))
        t = float(w.get("thickness") or (EXT_WALL_T_FT if w.get("kind") == "external" else INT_WALL_T_FT))
        if w.get("orientation") == "h":
            wy = y0 - t if w.get("side") == "north" else y0
            wall_svg.append(
                f'    <rect id="wall-{idx}" x="{sx(x0):.1f}" y="{sy(wy):.1f}" '
                f'width="{max(2.0, (x1 - x0) * scale):.1f}" height="{max(2.0, t * scale):.1f}" fill="#1e293b" />'
            )
        else:
            wx = x0 - t if w.get("side") == "west" else x0
            wall_svg.append(
                f'    <rect id="wall-{idx}" x="{sx(wx):.1f}" y="{sy(y0):.1f}" '
                f'width="{max(2.0, t * scale):.1f}" height="{max(2.0, (y1 - y0) * scale):.1f}" fill="#1e293b" />'
            )

    door_svg = []
    win_svg = []
    for idx, op in enumerate(fl.get("openings") or []):
        ox, oy = float(op.get("x", 0)), float(op.get("y", 0))
        ox2, oy2 = float(op.get("xEnd", ox)), float(op.get("yEnd", oy))
        kind = str(op.get("kind") or op.get("type") or "").lower()
        if "window" in kind or "vent" in kind:
            win_svg.append(
                f'    <line id="win-{idx}" x1="{sx(ox):.1f}" y1="{sy(oy):.1f}" '
                f'x2="{sx(ox2):.1f}" y2="{sy(oy2):.1f}" stroke="#0284c7" stroke-width="5" />'
            )
        else:
            door_svg.append(
                f'    <line id="door-{idx}" x1="{sx(ox):.1f}" y1="{sy(oy):.1f}" '
                f'x2="{sx(ox2):.1f}" y2="{sy(oy2):.1f}" stroke="#b45309" stroke-width="4" />'
            )

    # Overall dimension lines
    dim_svg = [
        f'    <line x1="{sx(0):.1f}" y1="{sy(0) - 22:.1f}" x2="{sx(plot_w):.1f}" y2="{sy(0) - 22:.1f}" stroke="#334155" stroke-width="1" />',
        f'    <text x="{sx(plot_w / 2):.1f}" y="{sy(0) - 27:.1f}" text-anchor="middle" font-size="11" font-family="Arial, sans-serif" fill="#0f172a">{plot_w:.1f} ft</text>',
        f'    <line x1="{sx(0) - 22:.1f}" y1="{sy(0):.1f}" x2="{sx(0) - 22:.1f}" y2="{sy(plot_h):.1f}" stroke="#334155" stroke-width="1" />',
        f'    <text x="{sx(0) - 28:.1f}" y="{sy(plot_h / 2):.1f}" text-anchor="middle" font-size="11" font-family="Arial, sans-serif" fill="#0f172a" transform="rotate(-90 {sx(0) - 28:.1f} {sy(plot_h / 2):.1f})">{plot_h:.1f} ft</text>',
    ]

    return "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {svg_w:.0f} {svg_h:.0f}" width="{svg_w:.0f}" height="{svg_h:.0f}">',
        f'  <title>{sax.escape(fl.get("name") or f"Floor {floor_idx}")}</title>',
        f'  <rect x="0" y="0" width="{svg_w:.0f}" height="{svg_h:.0f}" fill="#ffffff" />',
        '  <g id="plot-boundary" data-layer="plot">',
        f'    <rect x="{sx(0):.1f}" y="{sy(0):.1f}" width="{plot_w * scale:.1f}" height="{plot_h * scale:.1f}" fill="none" stroke="#0f172a" stroke-width="2" stroke-dasharray="6,4" />',
        '  </g>',
        '  <g id="rooms" data-layer="rooms">',
        *room_svg,
        '  </g>',
        '  <g id="walls" data-layer="walls">',
        *wall_svg,
        '  </g>',
        '  <g id="doors" data-layer="doors">',
        *door_svg,
        '  </g>',
        '  <g id="windows" data-layer="windows">',
        *win_svg,
        '  </g>',
        '  <g id="labels" data-layer="labels">',
        *label_svg,
        '  </g>',
        '  <g id="dimensions" data-layer="dimensions">',
        *dim_svg,
        '  </g>',
        '</svg>',
    ])


def export_dxf(candidate: Dict[str, Any], floor_idx: int = 0) -> str:
    """Export a single floor as valid ASCII DXF (AutoCAD R2000 / AC1015) in feet."""
    geom = candidate.get("geometry") or {}
    inp = candidate.get("input") or {}
    floors = candidate.get("floors") or []
    fl = floors[min(floor_idx, len(floors) - 1)] if floors else {"rooms": [], "walls": [], "openings": []}

    plot_w = float(geom.get("plotW") or inp.get("plotWidthFt") or inp.get("plotWidth") or 30.0)
    plot_h = float(geom.get("plotH") or inp.get("plotLengthFt") or inp.get("plotLength") or 40.0)

    out: List[str] = [
        "0", "SECTION", "2", "HEADER",
        "9", "$ACADVER", "1", "AC1015",
        "9", "$INSUNITS", "70", "2",  # Feet
        "0", "ENDSEC",
        "0", "SECTION", "2", "ENTITIES",
    ]

    def add_line(layer: str, x1: float, y1: float, x2: float, y2: float):
        # Flip Y so North is +Y in CAD coordinates
        out.extend([
            "0", "LINE", "8", layer,
            "10", f"{x1:.4f}", "20", f"{plot_h - y1:.4f}", "30", "0.0",
            "11", f"{x2:.4f}", "21", f"{plot_h - y2:.4f}", "31", "0.0",
        ])

    def add_rect(layer: str, x: float, y: float, w: float, h: float):
        add_line(layer, x, y, x + w, y)
        add_line(layer, x + w, y, x + w, y + h)
        add_line(layer, x + w, y + h, x, y + h)
        add_line(layer, x, y + h, x, y)

    def add_text(layer: str, x: float, y: float, text: str, height: float = 0.65):
        clean = str(text).replace("\n", " ").replace("×", "x")
        out.extend([
            "0", "TEXT", "8", layer,
            "10", f"{x:.4f}", "20", f"{plot_h - y:.4f}", "30", "0.0",
            "40", f"{height:.3f}",
            "1", clean,
        ])

    add_rect("PLOT", 0.0, 0.0, plot_w, plot_h)

    for r in fl.get("rooms") or []:
        rx, ry, rw, rh = float(r.get("x", 0)), float(r.get("y", 0)), float(r.get("w", 0)), float(r.get("h", 0))
        if rw <= 0 or rh <= 0:
            continue
        add_rect("ROOMS", rx, ry, rw, rh)
        add_text("TEXT", rx + rw * 0.15, ry + rh * 0.5, f"{r.get('name', 'Room')} ({rw:.1f}x{rh:.1f}')")

    for w in fl.get("walls") or []:
        add_line("WALLS", float(w.get("x0", 0)), float(w.get("y0", 0)), float(w.get("x1", 0)), float(w.get("y1", 0)))

    for op in fl.get("openings") or []:
        kind = str(op.get("kind") or op.get("type") or "").lower()
        layer = "WINDOWS" if ("window" in kind or "vent" in kind) else "DOORS"
        add_line(layer, float(op.get("x", 0)), float(op.get("y", 0)), float(op.get("xEnd", op.get("x", 0))), float(op.get("yEnd", op.get("y", 0))))

    out.extend(["0", "ENDSEC", "0", "EOF"])
    return "\n".join(out) + "\n"


def _box_mesh(x0: float, y0: float, z0: float, x1: float, y1: float, z1: float) -> Tuple[List[Tuple[float, float, float]], List[Tuple[float, float, float]], List[Tuple[int, int, int]]]:
    """Axis-aligned box returning (vertices, normals, triangles) in right-handed Y-up."""
    faces = [
        # (normal, 4 corners CCW)
        ((0, 0, 1), [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]),
        ((0, 0, -1), [(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)]),
        ((1, 0, 0), [(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)]),
        ((-1, 0, 0), [(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)]),
        ((0, 1, 0), [(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)]),
        ((0, -1, 0), [(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)]),
    ]
    verts: List[Tuple[float, float, float]] = []
    norms: List[Tuple[float, float, float]] = []
    tris: List[Tuple[int, int, int]] = []
    for n, cs in faces:
        base = len(verts)
        verts.extend(cs)
        norms.extend([n] * 4)
        tris.append((base, base + 1, base + 2))
        tris.append((base, base + 2, base + 3))
    return verts, norms, tris


def _collect_3d_boxes(candidate: Dict[str, Any]) -> Dict[str, List[Tuple[float, float, float, float, float, float]]]:
    """Convert 2D multi-floor candidate into grouped 3D boxes in metres (Y-up)."""
    groups: Dict[str, List[Tuple[float, float, float, float, float, float]]] = {
        "slabs": [],
        "walls": [],
        "doors": [],
        "windows": [],
        "stairs": [],
    }
    floors = candidate.get("floors") or []

    for f_idx, fl in enumerate(floors):
        base_y = f_idx * FLOOR_TO_FLOOR_FT * FT_TO_M
        slab_h = SLAB_THICKNESS_FT * FT_TO_M
        wall_h = WALL_HEIGHT_FT * FT_TO_M

        env = fl.get("envelope")
        if env and env.get("w") and env.get("h"):
            ex, ez = float(env["x"]) * FT_TO_M, float(env["y"]) * FT_TO_M
            ew, ed = float(env["w"]) * FT_TO_M, float(env["h"]) * FT_TO_M
            groups["slabs"].append((ex, base_y, ez, ex + ew, base_y + slab_h, ez + ed))

        # Extrude walls
        for w in fl.get("walls") or []:
            x0, z0 = float(w.get("x0", 0)), float(w.get("y0", 0))
            x1, z1 = float(w.get("x1", 0)), float(w.get("y1", 0))
            t = float(w.get("thickness") or (EXT_WALL_T_FT if w.get("kind") == "external" else INT_WALL_T_FT))
            if w.get("orientation") == "h":
                if w.get("side") == "north":
                    z0, z1 = z0 - t, z0
                else:
                    z1 = z0 + t
            else:
                if w.get("side") == "west":
                    x0, x1 = x0 - t, x0
                else:
                    x1 = x0 + t
            groups["walls"].append((
                x0 * FT_TO_M, base_y + slab_h, z0 * FT_TO_M,
                x1 * FT_TO_M, base_y + slab_h + wall_h, z1 * FT_TO_M,
            ))

        # Openings (doors / windows)
        for op in fl.get("openings") or []:
            ox, oz = float(op.get("x", 0)), float(op.get("y", 0))
            ox2, oz2 = float(op.get("xEnd", ox)), float(op.get("yEnd", oz))
            kind = str(op.get("kind") or op.get("type") or "").lower()
            pad = 0.08
            if abs(ox2 - ox) >= abs(oz2 - oz):
                bx0, bx1 = min(ox, ox2) * FT_TO_M, max(ox, ox2) * FT_TO_M
                bz0, bz1 = oz * FT_TO_M - pad, oz * FT_TO_M + pad
            else:
                bx0, bx1 = ox * FT_TO_M - pad, ox * FT_TO_M + pad
                bz0, bz1 = min(oz, oz2) * FT_TO_M, max(oz, oz2) * FT_TO_M
            if "window" in kind or "vent" in kind:
                groups["windows"].append((bx0, base_y + slab_h + 0.9, bz0, bx1, base_y + slab_h + 2.2, bz1))
            else:
                groups["doors"].append((bx0, base_y + slab_h, bz0, bx1, base_y + slab_h + 2.13, bz1))

    # External staircase if present
    ext = candidate.get("externalStaircase")
    if ext and ext.get("rect") and len(floors) > 1:
        r = ext["rect"]
        sx0, sz0 = float(r["x"]) * FT_TO_M, float(r["y"]) * FT_TO_M
        sx1, sz1 = (float(r["x"]) + float(r["w"])) * FT_TO_M, (float(r["y"]) + float(r["h"])) * FT_TO_M
        total_h = (len(floors) - 1) * FLOOR_TO_FLOOR_FT * FT_TO_M
        steps = 12
        for i in range(steps):
            frac = i / steps
            sy0 = frac * total_h
            sy1 = sy0 + (total_h / steps)
            sz_step0 = sz0 + frac * (sz1 - sz0)
            sz_step1 = sz0 + (frac + 1 / steps) * (sz1 - sz0)
            groups["stairs"].append((sx0, sy0, sz_step0, sx1, sy1, sz_step1))

    return groups


def export_obj(candidate: Dict[str, Any]) -> str:
    """Export multi-floor 3D Wavefront OBJ model (metres, Y-up)."""
    groups = _collect_3d_boxes(candidate)
    lines = ["# HomePlanner 3D Export (metres, right-handed Y-up)"]
    v_offset = 1
    for name, boxes in groups.items():
        if not boxes:
            continue
        lines.append(f"o {name}")
        for b in boxes:
            verts, norms, tris = _box_mesh(*b)
            for vx, vy, vz in verts:
                lines.append(f"v {vx:.4f} {vy:.4f} {vz:.4f}")
            for nx, ny, nz in norms:
                lines.append(f"vn {nx:.2f} {ny:.2f} {nz:.2f}")
            for a, b_i, c in tris:
                ia, ib, ic = a + v_offset, b_i + v_offset, c + v_offset
                lines.append(f"f {ia}//{ia} {ib}//{ib} {ic}//{ic}")
            v_offset += len(verts)
    return "\n".join(lines) + "\n"


def export_gltf(candidate: Dict[str, Any]) -> str:
    """Export multi-floor 3D glTF 2.0 JSON with embedded base64 binary buffer."""
    groups = _collect_3d_boxes(candidate)
    colors = {
        "slabs": [0.85, 0.86, 0.88, 1.0],
        "walls": [0.93, 0.92, 0.89, 1.0],
        "doors": [0.55, 0.35, 0.18, 1.0],
        "windows": [0.55, 0.78, 0.95, 0.75],
        "stairs": [0.72, 0.74, 0.78, 1.0],
    }

    bin_chunks = bytearray()
    buffer_views: List[Dict[str, Any]] = []
    accessors: List[Dict[str, Any]] = []
    materials: List[Dict[str, Any]] = []
    meshes: List[Dict[str, Any]] = []
    nodes: List[Dict[str, Any]] = []

    def append_bytes(raw: bytes, target: int) -> int:
        # 4-byte alignment
        while len(bin_chunks) % 4 != 0:
            bin_chunks.append(0)
        offset = len(bin_chunks)
        bin_chunks.extend(raw)
        bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(raw), "target": target})
        return bv_idx

    for g_name, boxes in groups.items():
        if not boxes:
            continue
        all_v: List[float] = []
        all_n: List[float] = []
        all_i: List[int] = []
        min_v = [float("inf")] * 3
        max_v = [float("-inf")] * 3

        for b in boxes:
            verts, norms, tris = _box_mesh(*b)
            base = len(all_v) // 3
            for vx, vy, vz in verts:
                all_v.extend([vx, vy, vz])
                min_v = [min(min_v[0], vx), min(min_v[1], vy), min(min_v[2], vz)]
                max_v = [max(max_v[0], vx), max(max_v[1], vy), max(max_v[2], vz)]
            for nx, ny, nz in norms:
                all_n.extend([nx, ny, nz])
            for a, bi, c in tris:
                all_i.extend([base + a, base + bi, base + c])

        pos_bv = append_bytes(struct.pack(f"<{len(all_v)}f", *all_v), 34962)
        nrm_bv = append_bytes(struct.pack(f"<{len(all_n)}f", *all_n), 34962)
        idx_bv = append_bytes(struct.pack(f"<{len(all_i)}I", *all_i), 34963)

        pos_acc = len(accessors)
        accessors.append({
            "bufferView": pos_bv,
            "componentType": 5126,
            "count": len(all_v) // 3,
            "type": "VEC3",
            "min": [round(v, 4) for v in min_v],
            "max": [round(v, 4) for v in max_v],
        })
        nrm_acc = len(accessors)
        accessors.append({
            "bufferView": nrm_bv,
            "componentType": 5126,
            "count": len(all_n) // 3,
            "type": "VEC3",
        })
        idx_acc = len(accessors)
        accessors.append({
            "bufferView": idx_bv,
            "componentType": 5125,
            "count": len(all_i),
            "type": "SCALAR",
        })

        mat_idx = len(materials)
        col = colors.get(g_name, [0.8, 0.8, 0.8, 1.0])
        materials.append({
            "name": g_name,
            "pbrMetallicRoughness": {"baseColorFactor": col, "metallicFactor": 0.05, "roughnessFactor": 0.85},
            **({"alphaMode": "BLEND"} if col[3] < 1.0 else {}),
        })

        mesh_idx = len(meshes)
        meshes.append({
            "name": g_name,
            "primitives": [{
                "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc},
                "indices": idx_acc,
                "material": mat_idx,
            }],
        })
        nodes.append({"name": g_name, "mesh": mesh_idx})

    b64 = base64.b64encode(bytes(bin_chunks)).decode("ascii")
    gltf = {
        "asset": {"version": "2.0", "generator": "HomePlanner CAD/3D Exporter"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "buffers": [{"byteLength": len(bin_chunks), "uri": f"data:application/octet-stream;base64,{b64}"}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    return json.dumps(gltf, indent=2)
