"""
room_styling.py — finishing touches chosen from each room's real free space.

The plan's own furniture is never moved or resized. Extras (rug, second bedside table,
dressing table, accent chairs, lamp, plants, art) are added only where they clear every
wall opening, every planned item and a walking path; otherwise they are simply left out.
"""

import math

from furniture_assets import _facing_yaw_blender, _local_dims_for_rot, g2b, make_empty_group
from luxury_furniture import pendants
from shapes import _finish, box, decor, lathe, loft, mesh_from_arrays, slab, soft, tube

DOORS = ("door", "main_door", "open_arch")
PI = math.pi


def _rect(cx, cz, w, d):
    return {"minXM": cx - w / 2, "maxXM": cx + w / 2, "minZM": cz - d / 2, "maxZM": cz + d / 2, "cxM": cx, "czM": cz, "wM": w, "dM": d}


def _hit(a, b, pad=0.0):
    return (min(a["maxXM"], b["maxXM"]) - max(a["minXM"], b["minXM"]) > -pad
            and min(a["maxZM"], b["maxZM"]) - max(a["minZM"], b["minZM"]) > -pad)


def _inside(r, parts, inset=0.02):
    return any(p["minXM"] + inset <= r["minXM"] and r["maxXM"] <= p["maxXM"] - inset
               and p["minZM"] + inset <= r["minZM"] and r["maxZM"] <= p["maxZM"] - inset for p in parts)


class Room:
    def __init__(self, rm, walls):
        self.rm = rm
        self.parts = [p["bounds"] for p in rm["parts"]]
        self.prim = next((p for p in rm["parts"] if not p.get("isExtension")), rm["parts"][0])["bounds"]
        self.items = [f for f in rm.get("furniture") or [] if f.get("bounds")]
        self.taken = [f["bounds"] for f in self.items]
        self.doors, self.spans = [], []
        for w in walls:
            wb, is_h = w["bounds"], w["orientation"] == "h"
            if not any(_hit(wb, p, 0.17) for p in self.parts):
                continue
            for op in w.get("openings") or []:
                if op.get("kind") in DOORS or op.get("isMainEntrance"):
                    ow = float(op["widthM"]) + 0.16
                    self.doors.append(_rect(float(op["cxM"]), float(op["czM"]), ow if is_h else 1.9, 1.9 if is_h else ow))
            self.spans += self._wall_faces(w)

    def _wall_faces(self, w):
        """Opening-free stretches of wall seen from inside: (side, plane, u0, u1)."""
        wb, is_h, out = w["bounds"], w["orientation"] == "h", []
        if w.get("isParapet"):
            return out
        lo, hi, pl, ph = ("minXM", "maxXM", "minZM", "maxZM") if is_h else ("minZM", "maxZM", "minXM", "maxXM")
        for p in self.parts:
            u0, u1 = max(wb[lo], p[lo]), min(wb[hi], p[hi])
            if u1 - u0 < 0.4:
                continue
            if abs(p[pl] - wb[ph]) < 0.17:
                side, plane = "north" if is_h else "west", wb[ph]
            elif abs(wb[pl] - p[ph]) < 0.17:
                side, plane = "south" if is_h else "east", wb[pl]
            else:
                continue
            cuts = sorted((float(o["cxM" if is_h else "czM"]) - float(o["widthM"]) / 2 - 0.10, float(o["cxM" if is_h else "czM"]) + float(o["widthM"]) / 2 + 0.10) for o in w.get("openings") or [])
            cur = u0
            for a, b in cuts + [(u1, u1)]:
                if min(a, u1) - cur > 0.4:
                    out.append((side, plane, cur, min(a, u1)))
                cur = max(cur, b)
        return out

    def free(self, r, pad=0.04):
        return (_inside(r, self.parts) and not any(_hit(r, t, pad) for t in self.taken) and not any(_hit(r, d) for d in self.doors))

    def on_wall(self, side, u0, u1, near=None):
        """Wall plane if [u0, u1] on that side is one solid stretch (within 0.5 m of `near`), else None."""
        for s, plane, a, b in self.spans:
            if s == side and a <= u0 + 0.01 and b >= u1 - 0.01 and (near is None or abs(plane - near) < 0.5):
                return plane
        return None

    def add(self, kind, r, facing, **kw):
        self.taken.append(r)
        self.rm.setdefault("extras", []).append({"kind": kind, "bounds": r, "facing": facing, **kw})


OPP = {"north": "south", "south": "north", "east": "west", "west": "east"}
VEC = {"north": (0, -1), "south": (0, 1), "east": (1, 0), "west": (-1, 0)}


def _front(item):
    """Compass direction the item's front faces."""
    return item.get("facing") or OPP.get(item.get("side") or "north", "south")


def _style_bedroom(R):
    bed = next((i for i in R.items if i["kind"] == "bed"), None)
    if not bed:
        return
    bed["isMaster"] = R.rm["type"] == "master_bedroom"
    b, f = bed["bounds"], _front(bed)
    vx, vz = VEC[f]
    along_z = vz != 0
    # Bedside table on the other side when only one was planned.
    st = [i for i in R.items if i["kind"] == "side_table"]
    if len(st) == 1:
        s = st[0]["bounds"]
        r = _rect(2 * b["cxM"] - s["cxM"], s["czM"], s["wM"], s["dM"]) if along_z else _rect(s["cxM"], 2 * b["czM"] - s["czM"], s["wM"], s["dM"])
        if R.free(r, 0.0):
            R.add("side_table", r, f)
    for t in st:
        t["facing"] = t.get("facing") or f
    # Rug under the lower part of the bed, clipped to the free floor.
    bw, bl = (b["wM"], b["dM"]) if along_z else (b["dM"], b["wM"])
    want = _rect(b["cxM"] + vx * 0.42, b["czM"] + vz * 0.42, *((bw + 1.05, bl * 0.86) if along_z else (bl * 0.86, bw + 1.05)))
    _add_rug(R, want, [i for i in R.items if i is not bed])
    # Dressing table on a clear stretch of wall with standing room in front.
    best = None
    for side, plane, a, c in R.spans:
        for w in (1.05, 0.90):
            if c - a < w + 0.06:
                continue
            for k in range(9):
                u = a + 0.03 + w / 2 + (c - a - w - 0.06) * k / 8
                nx, nz = VEC[OPP[side]]
                d = 0.42
                p = plane + (nx + nz) * (d / 2 + 0.025)
                hor = side in ("north", "south")
                r = _rect(u, p, w, d) if hor else _rect(p, u, d, w)
                stand = _rect(r["cxM"] + nx * 0.62, r["czM"] + nz * 0.62, w * 0.9 if hor else 0.75, 0.75 if hor else w * 0.9)
                if R.free(r) and _inside(stand, R.parts, 0) and not any(_hit(stand, t) for t in R.taken):
                    score = w * 2 - abs(k - 4) * 0.02 + (0.4 if side != OPP[f] else 0.0)
                    if best is None or score > best[0]:
                        best = (score, r, OPP[side])
    if best:
        R.add("dressing_table", best[1], best[2])
    _corner_plants(R, 1, "calathea")
    _wall_art(R, f, b["cxM"] if along_z else b["czM"], 2)


def _style_lounge(R):
    sofas = [i for i in R.items if i["kind"] == "sofa"]
    table = next((i for i in R.items if i["kind"] == "coffee_table"), None)
    if sofas:
        s = sofas[0]
        b, f = s["bounds"], _front(s)
        vx, vz = VEC[f]
        along_z = vz != 0
        sw, sd = (b["wM"], b["dM"]) if along_z else (b["dM"], b["wM"])
        t = table["bounds"] if table else _rect(b["cxM"] + vx * (sd / 2 + 0.75), b["czM"] + vz * (sd / 2 + 0.75), 0.1, 0.1)
        rw, rd = sw + 0.95, 2.05
        c = sd / 2 - 0.30 + rd / 2
        want = _rect(b["cxM"] + vx * c, b["czM"] + vz * c, *((rw, rd) if along_z else (rd, rw)))
        _add_rug(R, want, [i for i in R.items if i["kind"] not in ("sofa", "coffee_table")])
        # A pair of accent chairs facing the table, one on each side.
        th = (t["wM"] if along_z else t["dM"]) / 2
        for k in (-1, 1):
            off = k * (max(th, sw / 2 - 0.25) + 0.58)
            for push in (0.12, 0.35, 0.6):
                cx = t["cxM"] + (off if along_z else 0) + vx * push
                cz = t["czM"] + (0 if along_z else off) + vz * push
                r = _rect(cx, cz, 0.78, 0.78)
                if R.free(r, 0.10):
                    face = (("west" if k > 0 else "east") if along_z else ("north" if k > 0 else "south"))
                    R.add("armchair", r, face, yaw=0.22 * k * (vx + vz) * (-1 if along_z else 1))
                    break
        for k in (1, -1):
            off = k * (sw / 2 + 0.24)
            r = _rect(b["cxM"] + (off if along_z else 0) - vx * (sd / 2 - 0.24), b["czM"] + (0 if along_z else off) - vz * (sd / 2 - 0.24), 0.34, 0.34)
            u = b["cxM"] if along_z else b["czM"]
            if R.free(r, 0.02) and R.on_wall(OPP[f], u - 0.3, u + 0.3, r["czM"] if along_z else r["cxM"]) is not None:  # never in the middle of the hall
                R.add("floor_lamp", r, f)
                break
        _wall_art(R, f, b["cxM"] if along_z else b["czM"], 3, near=b)
    _consoles(R)
    _corner_plants(R, 2, "calathea")


def _consoles(R):
    """Console with art above on the longest bare walls (one or two, by room size)."""
    left = 2 if R.rm["bbox"]["wM"] * R.rm["bbox"]["dM"] > 30 else 1
    tv = [_front(i) for i in R.items if i["kind"] == "tv_unit"]
    for side, plane, a, c in sorted(R.spans, key=lambda s: s[2] - s[3]):
        if not left or c - a < 2.1:
            return
        if OPP[side] in tv:
            continue
        hor, (nx, nz) = side in ("north", "south"), VEC[OPP[side]]
        u, d, w = (a + c) / 2, 0.36, 1.30
        p = plane + (nx + nz) * (d / 2 + 0.025)
        r = _rect(u, p, w, d) if hor else _rect(p, u, d, w)
        path = _rect(r["cxM"] + nx * 0.68, r["czM"] + nz * 0.68, w if hor else 0.9, 0.9 if hor else w)
        if R.free(r, 0.10) and not any(_hit(path, t) for t in R.taken):
            R.add("console", r, OPP[side])
            for k in (-1, 0, 1) if c - a > 2.6 else (-0.5, 0.5):
                q = _rect(u + k * 0.68, plane, 0.59, 0.02) if hor else _rect(plane, u + k * 0.68, 0.02, 0.59)
                if not any(e["kind"] == "art" and _hit(e["bounds"], q, 0.05) for e in R.rm["extras"]):
                    R.rm["extras"].append({"kind": "art", "bounds": q, "facing": OPP[side]})
            left -= 1


def _add_rug(R, want, avoid):
    """Largest rug near the wanted place that touches no other furniture."""
    part = max(R.parts, key=lambda p: max(0, min(p["maxXM"], want["maxXM"]) - max(p["minXM"], want["minXM"])) * max(0, min(p["maxZM"], want["maxZM"]) - max(p["minZM"], want["minZM"])))
    x0, x1 = max(want["minXM"], part["minXM"] + 0.12), min(want["maxXM"], part["maxXM"] - 0.12)
    z0, z1 = max(want["minZM"], part["minZM"] + 0.12), min(want["maxZM"], part["maxZM"] - 0.12)
    for i in avoid:
        b = i["bounds"]
        if not _hit(_rect((x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0), b, 0.03):
            continue
        cuts = [(b["maxXM"] + 0.05 - x0, "x0"), (x1 - b["minXM"] + 0.05, "x1"), (b["maxZM"] + 0.05 - z0, "z0"), (z1 - b["minZM"] + 0.05, "z1")]
        k = min(cuts)[1]
        if k == "x0": x0 = b["maxXM"] + 0.05
        elif k == "x1": x1 = b["minXM"] - 0.05
        elif k == "z0": z0 = b["maxZM"] + 0.05
        else: z1 = b["minZM"] - 0.05
    if x1 - x0 > 1.1 and z1 - z0 > 0.9:
        R.rm.setdefault("extras", []).append({"kind": "rug", "bounds": _rect((x0 + x1) / 2, (z0 + z1) / 2, x1 - x0, z1 - z0), "facing": "south"})


def _corner_plants(R, count, plant):
    p = max(R.parts, key=lambda q: q["wM"] * q["dM"])
    for sx, sz in ((1, 1), (-1, -1), (1, -1), (-1, 1)):
        if not count:
            return
        r = _rect(p["cxM"] + sx * (p["wM"] / 2 - 0.44), p["czM"] + sz * (p["dM"] / 2 - 0.44), 0.50, 0.50)
        corner = (R.on_wall("east" if sx > 0 else "west", r["minZM"], r["maxZM"], r["cxM"]) is not None
                  and R.on_wall("south" if sz > 0 else "north", r["minXM"], r["maxXM"], r["czM"]) is not None)
        if corner and R.free(r, 0.06):
            R.add("plant", r, "south", plant=plant)
            count -= 1


def _wall_art(R, front, u, count, near=None):
    """Framed prints behind a sofa, or opposite a bed, on a solid stretch of wall."""
    side = OPP[front] if near else front
    pitch = 0.66
    half = pitch * count / 2
    plane = R.on_wall(side, u - half, u + half)
    if plane is None:
        return
    hor = side in ("north", "south")
    band = _rect(u, plane, 2 * half, 0.5) if hor else _rect(plane, u, 0.5, 2 * half)
    if any(i["kind"] in ("wardrobe", "tv_unit", "altar", "fridge") and _hit(i["bounds"], band) for i in R.items):
        return
    if any(e["kind"] == "dressing_table" and _hit(e["bounds"], band) for e in R.rm.get("extras", [])):
        return
    for i in range(count):
        c = u + (i - (count - 1) / 2) * pitch
        r = _rect(c, plane, 0.59, 0.02) if hor else _rect(plane, c, 0.02, 0.59)
        R.rm.setdefault("extras", []).append({"kind": "art", "bounds": r, "facing": OPP[side]})


def style_rooms(scene):
    """Adds `extras` to every room, and tells worktops which hob / sink they carry."""
    for fl in scene["floors"]:
        for rm in fl.get("rooms", []):
            rm["extras"] = []
            items = rm.get("furniture") or []
            for c in items:
                if c["kind"] in ("counter", "kitchen_counter"):
                    c["onTop"] = [{"kind": o["kind"], "bounds": o["bounds"]} for o in items if o["kind"] in ("sink", "stove")
                                  and c["bounds"]["minXM"] - 0.05 <= o["bounds"]["cxM"] <= c["bounds"]["maxXM"] + 0.05 and c["bounds"]["minZM"] - 0.05 <= o["bounds"]["czM"] <= c["bounds"]["maxZM"] + 0.05]
            R = Room(rm, rm.get("walls") or fl.get("walls") or [])
            if rm["type"] in ("master_bedroom", "other_bedroom"):
                _style_bedroom(R)
            elif rm["type"] in ("living", "drawing", "family_lounge"):
                _style_lounge(R)
            elif rm["type"] == "dining":
                _corner_plants(R, 1, "anthurium")


# ---- Builders ----------------------------------------------------------------------------
def _plant(root, plant, mats, col):
    n = root.name
    lathe(f"{n}_pot", [(0.125, 0.0), (0.135, 0.01), (0.175, 0.20), (0.185, 0.34), (0.180, 0.36), (0.168, 0.36), (0.165, 0.325), (0.001, 0.325)], mats["ceramic"], col, root, segs=30)
    lathe(f"{n}_soil", [(0.166, 0.328), (0.10, 0.336), (0.001, 0.340)], mats["bark"], col, root, segs=18, cap_bottom=False)
    decor(f"{n}_leaf", plant, (0, 0, 0.33), col, root, 0.56 if plant == "calathea" else 0.35, 0.8)


def _armchair(root, mats, col):
    n = root.name
    w = 0.72
    for sx in (-1, 1):
        for sy in (-1, 1):
            lathe(f"{n}_l{sx}{sy}", [(0.010, 0), (0.017, 0.20)], mats["wood_walnut"], col, root, (sx * 0.26, sy * 0.24, 0), 8)
    # One-piece curved tub shell, open at the front.
    rings = []
    for z, k, th in ((0.19, 0.90, 0.05), (0.22, 0.97, 0.075), (0.42, 1.0, 0.085), (0.60, 1.03, 0.080), (0.68, 1.04, 0.062), (0.705, 1.03, 0.030)):
        outer, inner = [], []
        for i in range(23):
            a = -0.62 + (PI + 1.24) * i / 22
            dip = 1.0 - 0.32 * max(0.0, -math.sin(a)) if z > 0.5 else 1.0
            zz = 0.42 + (z - 0.42) * (dip if z > 0.42 else 1)
            outer.append((w / 2 * k * math.cos(a) * 0.96, w / 2 * k * math.sin(a) * 0.94 - 0.01, zz))
            inner.append(((w / 2 * k - th) * math.cos(a) * 0.96, (w / 2 * k - th) * math.sin(a) * 0.94 - 0.01, zz))
        rings.append(outer + inner[::-1])
    loft(f"{n}_shell", rings, mats["leather_tan"], col, root)
    lathe(f"{n}_base", [(0.29, 0.19), (0.31, 0.21), (0.31, 0.30)], mats["leather_tan"], col, root, (0, -0.01, 0), 28, cap_top=True)
    soft(f"{n}_seat", "seat_a", (0.56, 0.60, 0.17), (0, -0.035, 0.36), mats["leather_tan"], col, root, None, mats["leather_tan"], 0.0045)
    soft(f"{n}_cush", "lumbar", (0.44, 0.28, 0.13), (0, 0.150, 0.55), mats["cushion_cream"], col, root, (1.25, 0, 0), mats["cushion_cream"], 0.003)


def _floor_lamp(root, mats, col):
    n = root.name
    lathe(f"{n}_b", [(0.145, 0), (0.145, 0.012), (0.018, 0.022)], mats["brass"], col, root, segs=28)
    tube(f"{n}_s", [(0, 0, 0.02), (0, 0, 1.42)], 0.008, mats["brass"], col, root, sides=8)
    lathe(f"{n}_bulb", [(0.012, 0.0), (0.032, 0.035), (0.022, 0.065), (0.001, 0.075)], mats["lamp_glow"], col, root, (0, 0, 1.40), 10)
    lathe(f"{n}_sh", [(0.165, 0), (0.135, 0.26)], mats["lamp_shade"], col, root, (0, 0, 1.33), 30, cap_bottom=False)


def build_extras(room, y_top, mats, col, parent, off=(0, 0)):
    import luxury_furniture as lf
    for i, e in enumerate(room.get("extras") or []):
        b, kind = e["bounds"], e["kind"]
        rot = _facing_yaw_blender(e["facing"])
        root = make_empty_group(f"extra_{room['id']}_{kind}_{i}", g2b(b["cxM"], y_top + 0.026, b["czM"]), col, parent, {"furnitureKind": kind, "roomId": room["id"]})
        root.rotation_euler = (0, 0, rot + e.get("yaw", 0.0))
        lw, ld = _local_dims_for_rot(b["wM"], b["dM"], rot)
        n = root.name
        if kind == "rug":
            slab(f"{n}_bd", lw, ld, 0.009, (0, 0, 0.0045), mats["rug_border"], col, root, 40, 0.003, 44)
            slab(f"{n}_in", lw - 0.16, ld - 0.16, 0.011, (0, 0, 0.0055), mats["rug"], col, root, 40, 0.004, 44)
        elif kind == "plant":
            _plant(root, e["plant"], mats, col)
        elif kind == "armchair":
            _armchair(root, mats, col)
        elif kind == "floor_lamp":
            _floor_lamp(root, mats, col)
        elif kind == "art":
            decor(f"{n}_f", "frame", (0, -0.016, 1.33), col, root)
            w, h, z, y = 0.257, 0.382, 1.33 + 0.4205, -0.0175
            me = mesh_from_arrays(f"{n}_a", [(-w, y, z - h), (w, y, z - h), (w, y, z + h), (-w, y, z + h)], [0, 1, 2, 3], [0], [(0, 0), (1, 0), (1, 1), (0, 1)], False)
            _finish(f"{n}_a", me, (0, 0, 0), mats[f"art_{i % 3}"], col, root)
        elif kind == "side_table":
            lf.side_table(root, lw, ld, mats, col)
        elif kind == "console":
            lf.console(root, lw, ld, mats, col)
        elif kind == "dressing_table":
            lf.dressing_table(root, lw, ld, mats, col)


def build_pendants(room, y_top, y_ceil, mats, col, parent, fan_at=None, prefix=""):
    """Pendants over the dining table, unless a fan already hangs there."""
    t = next((f["bounds"] for f in room.get("furniture") or [] if f["kind"] == "dining_table"), None)
    if not t or not room.get("hasCeiling"):
        return
    along_x = t["wM"] >= t["dM"]
    spread = max(t["wM"], t["dM"]) * 0.27
    if fan_at and math.hypot(fan_at[0] - t["cxM"], fan_at[1] - t["czM"]) < 0.95 + spread:
        return
    x, y, z = g2b(t["cxM"], y_top + 0.026, t["czM"])
    pendants(f"{prefix}pend_{room['id']}", x, y, y_ceil - 0.024, z + 0.76, spread, along_x, mats, col, parent)
