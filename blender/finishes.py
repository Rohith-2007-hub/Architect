"""
finishes.py — surface finishes applied on top of the exact plan geometry.

Nothing here changes a room, wall or opening: every finish is a thin layer on an
existing wall face or ceiling (tiles, paint accents, TV panel, cove panel, facade).
"""

OPPOSITE = {"north": "south", "south": "north", "east": "west", "west": "east"}
BATH_TYPES = {"attached_bath", "common_bath"}
COVE_TYPES = {"living", "drawing", "family_lounge", "master_bedroom", "other_bedroom"}
TILE_T = 0.009
PAINT_T = 0.004


def _wall_side_of_item(bounds, room_box):
    d = {
        "north": abs(bounds["minZM"] - room_box["minZM"]), "south": abs(room_box["maxZM"] - bounds["maxZM"]),
        "west": abs(bounds["minXM"] - room_box["minXM"]), "east": abs(room_box["maxXM"] - bounds["maxXM"]),
    }
    long_x = bounds["wM"] >= bounds["dM"]
    return min(("north", "south") if long_x else ("west", "east"), key=lambda s: d[s])


def room_face_specs(rooms):
    """Flatten rooms into part rectangles annotated with their finish data."""
    specs = []
    for rm in rooms:
        accents, panel, counters = {}, None, []
        for it in rm.get("furniture") or []:
            b, kind = it.get("bounds"), it.get("kind")
            if not b:
                continue
            if kind == "bed" and it.get("facing") in OPPOSITE:
                accents[OPPOSITE[it["facing"]]] = "accent_master" if rm["type"] == "master_bedroom" else "accent_bedroom"
            elif kind == "tv_unit" and rm["type"] in ("living", "drawing", "family_lounge"):
                panel = (_wall_side_of_item(b, rm["bbox"]), b)
            elif kind in ("counter", "kitchen_counter", "stove", "sink"):
                counters.append(b)
        for p in rm.get("parts") or []:
            specs.append({"type": rm["type"], "b": p["bounds"], "accents": accents, "panel": panel, "counters": counters})
    return specs


def wall_faces(wall, specs):
    """Which room (and finish spec) lies on each face of the wall, as spans along it."""
    b = wall["bounds"]
    is_h = wall["orientation"] == "h"
    lo, hi = ("minXM", "maxXM") if is_h else ("minZM", "maxZM")
    p_lo, p_hi = ("minZM", "maxZM") if is_h else ("minXM", "maxXM")
    faces = []
    for s in specs:
        r = s["b"]
        u0, u1 = max(b[lo], r[lo]) - b[lo], min(b[hi], r[hi]) - b[lo]
        if u1 - u0 < 0.08:
            continue
        # The wall sits on this side *of the room*.
        if abs(r[p_lo] - b[p_hi]) < 0.17:
            faces.append((1, "north" if is_h else "west", u0, u1, s))
        elif abs(b[p_lo] - r[p_hi]) < 0.17:
            faces.append((-1, "south" if is_h else "east", u0, u1, s))
    return faces


def _rects_minus_openings(u0, u1, v0, v1, openings, pad=0.0):
    """Split a wall rectangle around its openings."""
    out, cur = [], u0
    ops = sorted(
        (max(u0, float(o["localStartM"]) - pad), min(u1, float(o["localEndM"]) + pad), float(o.get("sillM", 0)),
         float(o.get("sillM", 0)) + float(o.get("heightM", 9))) for o in openings
    )
    for a, c, s0, s1 in ops:
        if c - a < 0.01 or s0 >= v1 or s1 <= v0:
            continue
        if a > cur + 0.01:
            out.append((cur, a, v0, v1))
        if s0 > v0 + 0.01:
            out.append((a, c, v0, min(s0, v1)))
        if s1 < v1 - 0.01:
            out.append((a, c, s1, v1))
        cur = max(cur, c)
    if cur < u1 - 0.01:
        out.append((cur, u1, v0, v1))
    return out


def _panel(make_box, name, wall, sign, base, rect, t, mat, col, parent, uv):
    u0, u1, v0, v1 = rect
    b = wall["bounds"]
    um, vm = (u0 + u1) / 2, base + (v0 + v1) / 2
    if wall["orientation"] == "h":
        z = (b["maxZM"] if sign > 0 else b["minZM"]) + sign * (t / 2 + 0.0005)
        make_box(name, u1 - u0, v1 - v0, t, b["minXM"] + um, vm, z, mat, col, uv, parent)
    else:
        x = (b["maxXM"] if sign > 0 else b["minXM"]) + sign * (t / 2 + 0.0005)
        make_box(name, t, v1 - v0, u1 - u0, x, vm, b["minZM"] + um, mat, col, uv, parent)


def apply_wall_finishes(wall, specs, base, mats, col, parent, make_box, prefix=""):
    """Tile / paint / panel the room-facing sides. Returns spans that need no skirting."""
    if wall.get("isParapet"):
        return {"neg": [], "pos": []}
    ops = wall.get("openings") or []
    h = float(wall["heightM"])
    b = wall["bounds"]
    axis0 = b["minXM"] if wall["orientation"] == "h" else b["minZM"]
    no_skirt = {"neg": [], "pos": []}
    for fi, (sign, side, u0, u1, s) in enumerate(wall_faces(wall, specs)):
        tag = f"{prefix}{wall['id']}_fin{fi}"
        key = "pos" if sign > 0 else "neg"
        if s["type"] in BATH_TYPES:
            for i, r in enumerate(_rects_minus_openings(u0, u1, 0.026, min(2.13, h - 0.05), ops)):
                _panel(make_box, f"{tag}_t{i}", wall, sign, base, r, TILE_T, mats["wall_tile"], col, parent, 1.2)
            no_skirt[key].append((u0, u1))
            continue
        lo, hi, p_lo, p_hi = ("minXM", "maxXM", "minZM", "maxZM") if wall["orientation"] == "h" else ("minZM", "maxZM", "minXM", "maxXM")
        if s["counters"]:
            face = b[p_hi] if sign > 0 else b[p_lo]
            spans = sorted((max(u0, c[lo] - axis0), min(u1, c[hi] - axis0)) for c in s["counters"]
                           if abs((c[p_lo] if sign > 0 else c[p_hi]) - face) < 0.2)
            merged = []
            for a, c in spans:
                if c - a < 0.05:
                    continue
                if merged and a <= merged[-1][1] + 0.05:
                    merged[-1][1] = max(merged[-1][1], c)
                else:
                    merged.append([a, c])
            for k, (a, c) in enumerate(merged):
                for i, r in enumerate(_rects_minus_openings(a, c, 0.88, 1.52, ops)):
                    _panel(make_box, f"{tag}_k{k}_{i}", wall, sign, base, r, TILE_T, mats["backsplash"], col, parent, 0.8)
        if side in s["accents"]:
            for i, r in enumerate(_rects_minus_openings(u0, u1, 0.026, h - 0.024, ops)):
                _panel(make_box, f"{tag}_a{i}", wall, sign, base, r, PAINT_T, mats[s["accents"][side]], col, parent, 2.4)
        if s["panel"] and s["panel"][0] == side:
            tb = s["panel"][1]
            a, c = max(u0, tb[lo] - axis0 - 0.22), min(u1, tb[hi] - axis0 + 0.22)
            if c - a > 0.8 and not any(float(o["localStartM"]) < c and float(o["localEndM"]) > a for o in ops):
                top = min(2.55, h - 0.12)
                _panel(make_box, f"{tag}_pb", wall, sign, base, (a, c, 0.12, top), 0.012, mats["wood_walnut"], col, parent, 1.0)
                n = max(8, int((c - a) / 0.052))
                pitch = (c - a) / n
                for i in range(n):
                    um = a + (i + 0.5) * pitch
                    _panel(make_box, f"{tag}_ps{i}", wall, sign, base, (um - pitch * 0.31, um + pitch * 0.31, 0.12, top), 0.028, mats["wood_oak"], col, parent, 1.0)
    return no_skirt


def build_cove_panel(room, y_ceil, mats, col, parent, make_box, prefix=""):
    """Floating gypsum panel with a warm concealed strip and flush downlights."""
    if room["type"] not in COVE_TYPES or not room.get("hasCeiling"):
        return
    prim = next((p for p in room["parts"] if not p.get("isExtension")), room["parts"][0])["bounds"]
    if min(prim["wM"], prim["dM"]) < 2.7:
        return
    w, d = prim["wM"] - 1.0, prim["dM"] - 1.0
    cx, cz, n = prim["cxM"], prim["czM"], f"{prefix}cove_{room['id']}"
    make_box(f"{n}_panel", w, 0.05, d, cx, y_ceil - 0.105, cz, mats["ceiling"], col, 2.2, parent, bevel=0.006)
    make_box(f"{n}_core", w - 0.24, 0.054, d - 0.24, cx, y_ceil - 0.053, cz, mats["cove_glow"], col, 1.0, parent)
    for sx in (-1, 1):
        for sz in (-1, 1):
            x, z = cx + sx * (w / 2 - 0.32), cz + sz * (d / 2 - 0.32)
            make_box(f"{n}_dr{sx}{sz}", 0.11, 0.008, 0.11, x, y_ceil - 0.133, z, mats["ceramic"], col, 1.0, parent)
            make_box(f"{n}_dl{sx}{sz}", 0.075, 0.006, 0.075, x, y_ceil - 0.139, z, mats["lamp_glow"], col, 1.0, parent)


def apply_facade(wall, facing, base, mats, col, parent, make_box, specs=()):
    """Stone at the main entrance and a timber band between upper-floor windows, front face only."""
    if wall.get("isParapet"):
        return
    sign = 1 if facing in ("south", "east") else -1
    if wall.get("kind") == "terrace_boundary":
        # No compass side in the plan: it is a front wall when the terrace lies on its road side.
        if wall["orientation"] != ("h" if facing in ("north", "south") else "v"):
            return
        if not any(s["type"] == "open_terrace" and sg == sign for sg, _, _, _, s in wall_faces(wall, specs)):
            return
    elif wall.get("kind") != "external" or wall.get("side") != facing:
        return
    b = wall["bounds"]
    length = b["wM"] if wall["orientation"] == "h" else b["dM"]
    ops = wall.get("openings") or []
    h = float(wall["heightM"]) - 0.16
    main = next((o for o in ops if o.get("isMainEntrance") or o.get("isMainUpperEntry") or o.get("isTerraceDoor")), None)
    if main:
        u0, u1 = max(0.0, float(main["localStartM"]) - 0.75), min(length, float(main["localEndM"]) + 0.75)
        for i, r in enumerate(_rects_minus_openings(u0, u1, 0.0, h, ops)):
            _panel(make_box, f"{wall['id']}_stone{i}", wall, sign, base, r, 0.022, mats["stone_clad"], col, parent, 1.5)
        spans = [(0.0, u0), (u1, length)]
    else:
        spans = [(0.0, length)]
    wins = [o for o in ops if o.get("kind") == "window"]
    if wins:
        v0 = min(float(o["sillM"]) for o in wins)
        v1 = max(float(o["sillM"]) + float(o["heightM"]) for o in wins)
        for si, (a, c) in enumerate(spans):
            if c - a < 0.5 or not any(float(o["localStartM"]) < c and float(o["localEndM"]) > a for o in wins):
                continue
            for i, r in enumerate(_rects_minus_openings(a, c, v0, v1, ops)):
                _panel(make_box, f"{wall['id']}_hpl{si}_{i}", wall, sign, base, r, 0.016, mats["facade_wood"], col, parent, 1.6)
