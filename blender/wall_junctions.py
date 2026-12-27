"""
wall_junctions.py — closes the wall-thickness-sized voids left where interior walls meet.

The 2D engine describes interior walls as separate segments that stop at the crossing
wall, leaving a small square with neither wall nor room in it. Each such square touching
two or more walls becomes a wall piece; room sizes and openings are never touched.
"""

MAX_VOID_M = 0.25


def _uniq(vals, tol=0.004):
    out = []
    for v in sorted(vals):
        if not out or v - out[-1] > tol:
            out.append(v)
    return out


def _find_voids(floor):
    walls = [w for w in floor.get("walls", []) if not w.get("isParapet")]
    solid = [w["bounds"] for w in walls] + [
        {"minXM": c["cxM"] - c["wM"] / 2, "maxXM": c["cxM"] + c["wM"] / 2, "minZM": c["czM"] - c["dM"] / 2, "maxZM": c["czM"] + c["dM"] / 2}
        for c in floor.get("cornerPillars") or []
    ]
    parts = [p["bounds"] for p in floor.get("parts", [])]
    every = solid + parts
    if not every:
        return []
    xs = _uniq([v for b in every for v in (b["minXM"], b["maxXM"])])
    zs = _uniq([v for b in every for v in (b["minZM"], b["maxZM"])])

    def hit(rects, x, z):
        return any(r["minXM"] < x < r["maxXM"] and r["minZM"] < z < r["maxZM"] for r in rects)

    voids = []
    for x0, x1 in zip(xs, xs[1:]):
        if x1 - x0 > MAX_VOID_M:
            continue
        for z0, z1 in zip(zs, zs[1:]):
            if z1 - z0 > MAX_VOID_M:
                continue
            cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
            if hit(every, cx, cz):
                continue
            e = 0.02
            w, ea = hit(solid, x0 - e, cz), hit(solid, x1 + e, cz)
            n, s = hit(solid, cx, z0 - e), hit(solid, cx, z1 + e)
            if w + ea + n + s >= 2:
                voids.append((x0, x1, z0, z1, "h" if (w or ea) and not (n and s and not (w and ea)) else "v"))
    return voids


def seal_wall_junctions(scene_data):
    """Append seal pieces to each floor and to every room they border. Returns how many."""
    total = 0
    for fl in scene_data.get("floors", []):
        for i, (x0, x1, z0, z1, orient) in enumerate(_find_voids(fl)):
            piece = {
                "id": f"int_seal_f{fl['floorIndex']}_{i}", "kind": "internal", "orientation": orient, "isParapet": False,
                "side": None, "roomIds": [], "openings": [], "heightM": fl["clearWallHeightM"],
                "bounds": {"minXM": x0, "maxXM": x1, "minZM": z0, "maxZM": z1, "cxM": (x0 + x1) / 2,
                           "czM": (z0 + z1) / 2, "wM": x1 - x0, "dM": z1 - z0},
            }
            fl["walls"].append(piece)
            total += 1
            for rm in fl.get("rooms", []):
                if any(p["bounds"]["minXM"] - 0.13 < x1 and p["bounds"]["maxXM"] + 0.13 > x0 and
                       p["bounds"]["minZM"] - 0.13 < z1 and p["bounds"]["maxZM"] + 0.13 > z0 for p in rm.get("parts", [])):
                    if rm.get("walls") is not None and rm["walls"] is not fl["walls"]:
                        rm["walls"].append(piece)
    return total
