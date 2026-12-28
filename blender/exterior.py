"""exterior.py — balcony railings, porch lights, gate lanterns, planting beds and the parked car.

Everything follows the plan's own outlines: heights, wall lines and openings stay as given.
"""

import math

from furniture_assets import g2b, make_empty_group
from shapes import box, lathe, loft, oval, tube

RAIL_BASE_H = 0.40  # solid kerb below the balcony glass


def balcony_rail(name, make_box, is_h, line, u0, u1, y0, height, mats, col, parent):
    """Toughened glass between slim posts under a steel handrail, on top of the solid kerb."""
    n = max(1, int(round((u1 - u0) / 1.15)))
    lo, hi = y0 + RAIL_BASE_H + 0.068, y0 + height
    pitch = (u1 - u0) / n

    def put(tag, u, w, y, h, t, mat, bevel=0.0):
        if is_h:
            make_box(f"{name}_{tag}", w, h, t, u, y, line, mat, col, 1.0, parent, bevel=bevel)
        else:
            make_box(f"{name}_{tag}", t, h, w, line, y, u, mat, col, 1.0, parent, bevel=bevel)

    for i in range(n + 1):
        u = min(max(u0 + i * pitch, u0 + 0.022), u1 - 0.022)
        put(f"post{i}", u, 0.032, (lo + hi) / 2, hi - lo, 0.032, mats["railing"])
    for i in range(n):
        put(f"gl{i}", u0 + (i + 0.5) * pitch, pitch - 0.075, (lo + hi) / 2 - 0.01, hi - lo - 0.11, 0.010, mats["balcony_glass"])
    put("hand", (u0 + u1) / 2, u1 - u0, hi + 0.018, 0.036, 0.062, mats["railing"], 0.008)


def porch_lights(name, plate, y_soffit, avoid, mats, col, parent):
    """Recessed spots in the soffit of a balcony or porch slab."""
    from finishes import _downlight
    w, d = plate["wM"], plate["dM"]
    if min(w, d) < 0.9:
        return
    nx, nz = max(1, min(4, round(w / 2.3))), max(1, min(3, round(d / 2.3)))
    for i in range(nx):
        for j in range(nz):
            x, z = plate["minXM"] + w * (i + 0.5) / nx, plate["minZM"] + d * (j + 0.5) / nz
            if not any(b["minXM"] - 0.2 < x < b["maxXM"] + 0.2 and b["minZM"] - 0.2 < z < b["maxZM"] + 0.2 for b in avoid):
                _downlight(f"{name}_{i}{j}", x, y_soffit, z, mats, col, parent)


def gate_lantern(name, x, y, z, mats, col, parent):
    root = make_empty_group(name, g2b(x, y, z), col, parent)
    box(f"{name}_b", (0.10, 0.10, 0.018), (0, 0, 0.009), mats["railing"], col, root)
    box(f"{name}_g", (0.066, 0.066, 0.13), (0, 0, 0.083), mats["cove_glow"], col, root, 0.004, 1)
    for sx in (-1, 1):
        for sy in (-1, 1):
            box(f"{name}_p{sx}{sy}", (0.010, 0.010, 0.13), (sx * 0.043, sy * 0.043, 0.083), mats["railing"], col, root, 0)
    box(f"{name}_t", (0.12, 0.12, 0.016), (0, 0, 0.156), mats["railing"], col, root)


def planting_beds(pb, wall_t, facing, avoid, mats, col, parent):
    """A low hedge just inside the road-side compound wall, wherever nothing needs the space."""
    from foliage import build_leaf_cloud
    is_h = facing in ("north", "south")
    lo, hi = (pb["minXM"], pb["maxXM"]) if is_h else (pb["minZM"], pb["maxZM"])
    edge = {"north": pb["minZM"] + wall_t, "south": pb["maxZM"] - wall_t, "west": pb["minXM"] + wall_t, "east": pb["maxXM"] - wall_t}[facing]
    inward = 1 if facing in ("north", "west") else -1
    depth, step = 0.40, 0.42
    p0, p1 = sorted((edge + inward * 0.012, edge + inward * (0.012 + depth)))

    def clear(u):
        a, b = u - step / 2, u + step / 2
        for r in avoid:
            ru0, ru1, rp0, rp1 = (r["minXM"], r["maxXM"], r["minZM"], r["maxZM"]) if is_h else (r["minZM"], r["maxZM"], r["minXM"], r["maxXM"])
            if ru0 - 0.10 < b and ru1 + 0.10 > a and rp0 - 0.05 < p1 and rp1 + 0.05 > p0:
                return False
        return True

    u, run, runs = lo + wall_t + 0.25 + step / 2, [], []
    while u < hi - wall_t - 0.25 - step / 2:
        if clear(u):
            run.append(u)
        elif run:
            runs.append(run)
            run = []
        u += step
    runs = [r for r in runs + [run] if len(r) >= 2]
    total = 0
    for ri, r in enumerate(runs):
        r = r[:max(0, 26 - total)]
        if len(r) < 2:
            break
        total += len(r)
        mid, ln, pc = (r[0] + r[-1]) / 2, r[-1] - r[0] + step, (p0 + p1) / 2
        root = make_empty_group(f"hedge_{ri}", g2b(mid, 0.012, pc) if is_h else g2b(pc, 0.012, mid), col, parent)
        root.rotation_euler = (0, 0, 0 if is_h else math.pi / 2)
        n = root.name
        for s in (-1, 1):
            box(f"{n}_k{s}", (ln, 0.045, 0.13), (0, s * (depth / 2 - 0.022), 0.065), mats["compound_cap"], col, root, 0.006, 1)
            box(f"{n}_e{s}", (0.045, depth - 0.09, 0.13), (s * (ln / 2 - 0.022), 0, 0.065), mats["compound_cap"], col, root, 0.006, 1)
        box(f"{n}_soil", (ln - 0.09, depth - 0.09, 0.09), (0, 0, 0.055), mats["bark"], col, root, 0)
        shells = []
        for i in range(len(r)):
            x = -ln / 2 + step * (i + 0.5)
            k = 1 + 0.12 * math.sin(i * 2.3 + ri)
            shells.append((x, 0.0, 0.31 + 0.03 * math.sin(i * 1.7), 0.20 * k))
            loft(f"{n}_c{i}", [oval(0.19 * a, 0.13 * a, z, 10) for a, z in ((0.7, 0.10), (1.0, 0.24), (0.9, 0.36), (0.4, 0.44))], mats["foliage_dark"], col, root, (x, 0, 0))
        build_leaf_cloud(f"{n}_leafA", shells, 85 * len(r), 0.075, mats["foliage_dark"], col, root, 11 + ri)
        build_leaf_cloud(f"{n}_leafB", shells, 85 * len(r), 0.068, mats["foliage_light"], col, root, 31 + ri)


def car(root, length, width, mats, col):
    """Compact SUV: lofted body, tapered glasshouse, alloy wheels. +X is the front."""
    n, L, W = root.name, length * 0.465, width * 0.43
    paint, dark = mats["car_body"], mats["appliance_black"]

    def section(x, w, z0, z1):
        ring = []
        for i in range(28):
            a = math.tau * i / 28
            c, s = math.cos(a), math.sin(a)
            y = math.copysign(abs(c) ** 0.42, c)
            z = math.copysign(abs(s) ** 0.50, s)
            zz = (z0 + z1) / 2 + z * (z1 - z0) / 2
            shoulder = 1.0 - 0.10 * max(0.0, (zz - 0.72) / 0.35) ** 1.5 - 0.05 * max(0.0, (0.42 - zz) / 0.2)
            ring.append((x * L, y * w * W * shoulder, zz))
        return ring

    loft(f"{n}_body", [section(*s) for s in (
        (-1.00, 0.80, 0.46, 0.84), (-0.985, 0.90, 0.36, 0.96), (-0.93, 0.965, 0.28, 1.02), (-0.70, 1.0, 0.25, 1.04), (-0.20, 1.0, 0.24, 1.03),
        (0.30, 1.0, 0.24, 1.02), (0.46, 0.995, 0.24, 1.00), (0.70, 0.98, 0.25, 0.95), (0.88, 0.94, 0.28, 0.88), (0.965, 0.87, 0.33, 0.79), (1.00, 0.76, 0.42, 0.68))],
        paint, col, root)

    def plan_ring(x0, x1, w, z, p=5.0):
        cx, rx = (x0 + x1) / 2 * L, (x1 - x0) / 2 * L
        return [(cx + x, y, z) for x, y, _ in oval(rx, w * W, 0, 36, p)]

    loft(f"{n}_cabin", [plan_ring(-0.955, 0.47, 0.87, 0.96), plan_ring(-0.90, 0.33, 0.84, 1.14), plan_ring(-0.82, 0.12, 0.765, 1.44)], mats["car_glass"], col, root)
    loft(f"{n}_roof", [plan_ring(-0.835, 0.135, 0.775, 1.435), plan_ring(-0.84, 0.11, 0.775, 1.47), plan_ring(-0.78, 0.03, 0.70, 1.505)], paint, col, root)
    glass = [plan_ring(-0.955, 0.47, 0.87, 0.96), plan_ring(-0.90, 0.33, 0.84, 1.14), plan_ring(-0.82, 0.12, 0.765, 1.44)]
    for s in (-1, 1):
        # Pillars run up the glass itself: the same corner of each outline.
        for k, (i, r) in enumerate(((5, 0.030), (9, 0.026), (11, 0.026), (14, 0.042))):
            tube(f"{n}_pl{k}{s}", [ring[i if s > 0 else -i] for ring in glass], r, paint if k in (0, 3) else dark, col, root, sides=8)
        tube(f"{n}_rack{s}", [(-0.74 * L, s * 0.62 * W, 1.49), (-0.70 * L, s * 0.62 * W, 1.535), (-0.02 * L, s * 0.62 * W, 1.535), (0.02 * L, s * 0.62 * W, 1.49)], 0.012, mats["chrome"], col, root, sides=8)
        for x in (-0.60, -0.23, 0.33):  # door shut lines
            box(f"{n}_dl{x}{s}", (0.006, 0.006, 0.56), (x * L, s * W * 0.992, 0.66), dark, col, root, 0)
        for x in (-0.50, -0.12):
            box(f"{n}_dh{x}{s}", (0.17, 0.028, 0.024), (x * L, s * W * 0.985, 0.88), mats["chrome"], col, root, 0.008, 2)
        box(f"{n}_sill{s}", (1.05 * L, 0.05, 0.10), (0, s * W * 0.955, 0.285), dark, col, root, 0.015, 2)
        box(f"{n}_mira{s}", (0.05, 0.16, 0.03), (0.30 * L, s * W * 0.90, 1.02), dark, col, root, 0.008, 2)
        box(f"{n}_mir{s}", (0.10, 0.17, 0.12), (0.30 * L, s * (W * 0.90 + 0.13), 1.06), paint, col, root, 0.03, 3)
        box(f"{n}_hl{s}", (0.10, 0.34, 0.075), (0.945 * L, s * W * 0.62, 0.755), mats["headlamp"], col, root, 0.022, 3, (0, 0, -s * 0.32))
        box(f"{n}_fog{s}", (0.05, 0.16, 0.05), (0.955 * L, s * W * 0.62, 0.44), dark, col, root, 0.012, 2, (0, 0, -s * 0.25))
        box(f"{n}_tl{s}", (0.05, 0.32, 0.11), (-0.985 * L, s * W * 0.66, 0.86), mats["tail_lamp"], col, root, 0.018, 2, (0, 0, s * 0.12))
        for x in (-0.62, 0.62):
            at = (x * L, s * (W - 0.10), 0.335)
            side = (-s * math.pi / 2, 0, 0)  # lathe axis points outwards
            lathe(f"{n}_ar{x}{s}", [(0.395, 0.0), (0.395, 0.098), (0.345, 0.108), (0.340, 0.02)], dark, col, root, at, 28, rot=side)
            lathe(f"{n}_ty{x}{s}", [(0.20, 0.006), (0.315, 0.006), (0.332, 0.03), (0.332, 0.105), (0.315, 0.128), (0.225, 0.128), (0.215, 0.095)], mats["car_wheel"], col, root, at, 28, rot=side, cap_bottom=False)
            lathe(f"{n}_rm{x}{s}", [(0.215, 0.05), (0.222, 0.118), (0.210, 0.122), (0.200, 0.06), (0.001, 0.055)], dark, col, root, at, 24, rot=side, cap_bottom=False)
            for q in range(5):
                a = q * math.tau / 5
                box(f"{n}_sp{x}{s}{q}", (0.185, 0.020, 0.046), (at[0] + math.cos(a) * 0.108, at[1] + s * 0.104, at[2] + math.sin(a) * 0.108), mats["chrome"], col, root, 0.006, 2, (0, -a, 0))
            lathe(f"{n}_hb{x}{s}", [(0.040, 0.09), (0.036, 0.120), (0.001, 0.124)], mats["chrome"], col, root, at, 14, rot=side)
    box(f"{n}_gr", (0.05, 1.0 * W, 0.13), (0.985 * L, 0, 0.62), dark, col, root, 0.02, 2)
    for z in (0.585, 0.62, 0.655):
        box(f"{n}_gb{z}", (0.055, 0.96 * W, 0.010), (0.99 * L, 0, z), mats["chrome"], col, root, 0.003, 1)
    box(f"{n}_pf", (0.02, 0.44, 0.10), (1.005 * L, 0, 0.47), mats["ceramic"], col, root, 0.004, 1)
    box(f"{n}_pr", (0.02, 0.44, 0.10), (-1.005 * L, 0, 0.66), mats["ceramic"], col, root, 0.004, 1)
